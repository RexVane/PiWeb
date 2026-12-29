/**
 * models-service：pi 模型目录 / 认证状态 / API key 管理 / 自定义 provider（models.json）。
 */
import fs from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { request as httpRequest, Agent as HttpAgent } from "node:http";
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import { BlockList, isIP } from "node:net";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { applyEdits, modify, getNodeValue, parseTree, printParseErrorCode, type ParseError } from "jsonc-parser";
import { filterModelsByPiScope } from "./models/model-scope";
import { invalidateJsonFilesNamed, readJsonObjectFresh, readJsonObjectSafe } from "./agent-config";
import { getAgentDir, getModelRuntime, getResourceLoader, modelRuntimeVersion, refreshModelRuntime, refreshModelRuntimeIfFilesChanged, refreshResourceLoaderIfStale, resourceLoaderReady, resourceLoaderVersion, resolveProjectTrust, withResourceLock } from "./pi";
import { modelFilesFingerprint } from "./model-files";
import { isEnvironmentHidden, saveEnvironmentVisibility, WEB_MODELS_FILE } from "./environment-providers";
import { createSessionModelRuntime, releaseSessionModelRuntime } from "./session-model-runtime";
import { getEnabledModelPatterns } from "./pi-settings";
import { refreshSessionModels, reloadSessionsForCwd } from "./agent-manager";
import { customModelGaps, withContextWindow, withThinkingLevelMap } from "./model-draft";
import { inferModelCapabilities, type OfficialModelCapabilities } from "./model-capabilities";
import { probeThinkingLevels, validateThinkingLevelMap, type ThinkingProbeReport } from "./thinking-probe";
import { modelThinkingMetadata, onThinkingCapabilitiesChanged, type ThinkingMetadata } from "./automatic-thinking";
import {
	getSupportedThinkingLevels, InMemoryCredentialStore, InMemoryModelsStore,
	type AuthInteraction, type AuthPrompt, type AuthType,
} from "@earendil-works/pi-ai";
import { withExternalSettingsLock, withSettingsWriteLock } from "./settings-write-lock";
import { replaceFileAtomically } from "./atomic-file";
import { redactSecrets } from "./secret-redaction";
import { ModelDiscoveryError } from "./model-discovery-error";
import { MONTHLY_WINDOW_SECONDS, WEEKLY_WINDOW_SECONDS, type BalanceAmount, type BalanceSpendPeriod, type BalanceUsage, type ProviderUsage, type QuotaExtraUsage, type QuotaUsage, type QuotaWindow, type XaiUsage } from "./provider-usage";
// 用量的纯类型/纯函数拆在 provider-usage（客户端安全：设置面板按值导入它们）；这里重导出，路由与测试的导入不变。
export { MONTHLY_WINDOW_SECONDS, WEEKLY_WINDOW_SECONDS, quotaWindowKind, supportsUsageProbe } from "./provider-usage";
export type { BalanceAmount, BalanceDetailKey, BalanceSpendPeriod, BalanceUsage, ProviderUsage, QuotaExtraUsage, QuotaUsage, QuotaWindow, QuotaWindowKind, XaiUsage } from "./provider-usage";
export interface ModelView {
	provider: string;
	id: string;
	name: string;
	api: string;
	baseUrl?: string;
	reasoning: boolean;
	thinkingLevels: string[];
	thinkingSource?: ThinkingMetadata["source"];
	thinkingProbePending?: boolean;
	contextWindow: number;
	input: string[];
	cost: { input: number; output: number } | null;
}

export interface ProviderView {
	id: string;
	name: string;
	baseUrl?: string;
	apiKeyLabel?: string;
	authTypes: Array<"api_key" | "oauth">;
	/** 用到的协议，用的模型最多的在前：apis[0] 是这家的默认协议（新加模型的 api、探测目录时的鉴权方式） */
	apis: string[];
	builtIn: boolean;
	authConfigured: boolean;
	authSource?: string;
	/** The environment still supplies a credential, but this provider was removed in PiWeb. */
	environmentHidden?: boolean;
	/** A subscription-only endpoint is unavailable for an API key. */
	usageSupported?: boolean;
	authReady: boolean;
	authFastPath: boolean;
	resolvedAuthSource?: string;
	authError?: string;
	/** Authentication executes a configured command; status views must not auto-probe it. */
	authCommand?: boolean;
	keyManaged: boolean;
	/** auth.json 里已存凭证的类型：OAuth 条目才有专门的删除入口与文案 */
	storedAuthType?: "api_key" | "oauth";
	modelCount: number;
}

export interface DiscoveredModel {
	id: string;
	name?: string;
	/** 端点自报的上下文窗口（各家字段名不同，见 catalogCapabilities） */
	contextWindow?: number;
	/** 端点自报的单次输出上限 */
	maxTokens?: number;
	/** 端点自报的输入模态里有 image */
	vision?: boolean;
	/**
	 * 端点自报「这是推理模型」。对应 models.json 的 `reasoning`。
	 * 不写时 pi 按 false 处理（provider-composer 的 `definition.reasoning ?? false`），
	 * 思考档位就整个消失，所以能读到就带上。
	 */
	reasoning?: boolean;
}

function positiveInt(value: unknown): number | undefined {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * 从模型目录条目里挑出「是否推理模型」。
 *
 * 各家命名不同，能读到就带上、读不到留空（不猜——猜错会让非推理模型多出思考档位，
 * 选中后上游直接 400）。已知的几种形状：
 * - `reasoning: true` / `supports_reasoning: true`：部分网关直接给布尔；
 * - `capabilities.reasoning` / `capabilities.thinking.supported`：Anthropic Messages 系的 /models；
 * - `supported_parameters` 数组里出现 reasoning 相关项：OpenRouter 系。
 */
function catalogReasoning(value: Record<string, unknown>): boolean | undefined {
	const direct = value.reasoning ?? value.supports_reasoning;
	if (typeof direct === "boolean") return direct;
	const capabilities = isRecord(value.capabilities) ? value.capabilities : undefined;
	const fromCapabilities = capabilities?.reasoning;
	if (typeof fromCapabilities === "boolean") return fromCapabilities;
	if (isRecord(fromCapabilities) && typeof fromCapabilities.supported === "boolean") return fromCapabilities.supported;
	const thinking = isRecord(capabilities?.thinking) ? capabilities.thinking : undefined;
	if (typeof thinking?.supported === "boolean") return thinking.supported;
	if (Array.isArray(value.supported_parameters)) {
		const hit = value.supported_parameters.some(
			(item) => typeof item === "string" && /^(include_)?reasoning/i.test(item.trim()),
		);
		if (hit) return true;
	}
	return undefined;
}

/**
 * 从模型目录条目里挑出能力字段。各家命名不同，能给就读、读不到就留空（不猜，缺的由体检卡片提醒用户填）：
 * - 上下文：`context_window`（本机中转）/ `context_length`（OpenRouter）/ `max_input_tokens`；
 * - 输出上限：`max_output_tokens` / `max_completion_tokens` / `top_provider.max_completion_tokens`；
 * - 视觉：`modalities.input`（本机中转）/ `architecture.input_modalities`（OpenRouter / llama.cpp）；
 * - 推理：见 catalogReasoning。
 */
export function catalogCapabilities(value: Record<string, unknown>): Pick<DiscoveredModel, "contextWindow" | "maxTokens" | "vision" | "reasoning"> {
	const architecture = isRecord(value.architecture) ? value.architecture : undefined;
	const modalities = value.modalities ?? architecture?.input_modalities ?? value.input_modalities;
	const inputList = Array.isArray(modalities)
		? modalities
		: isRecord(modalities) && Array.isArray(modalities.input)
			? modalities.input
			: undefined;
	const topProvider = isRecord(value.top_provider) ? value.top_provider : undefined;
	const capabilities = isRecord(value.capabilities) ? value.capabilities : undefined;
	const limit = isRecord(value.limit) ? value.limit : undefined;
	const contextWindow = positiveInt(value.context_window)
		?? positiveInt(value.context_length)
		?? positiveInt(value.max_input_tokens)
		?? positiveInt(architecture?.context_length)
		?? positiveInt(value.contextWindow)
		?? positiveInt(capabilities?.max_context_tokens)
		?? positiveInt(limit?.context);
	const maxTokens = positiveInt(value.max_output_tokens)
		?? positiveInt(value.max_completion_tokens)
		?? positiveInt(topProvider?.max_completion_tokens)
		?? positiveInt(value.maxTokens)
		?? positiveInt(capabilities?.max_output_tokens)
		?? positiveInt(value.max_tokens)
		?? positiveInt(limit?.output);
	const vision = inputList
		? inputList.some((item) => typeof item === "string" && /^(?:image|image\/[^/\s]+)$/i.test(item))
		: typeof value.vision === "boolean" ? value.vision : typeof capabilities?.vision === "boolean" ? capabilities.vision
			: typeof capabilities?.image_input === "boolean" ? capabilities.image_input : undefined;
	const reasoning = catalogReasoning(value);
	return {
		...(contextWindow === undefined ? {} : { contextWindow }),
		...(maxTokens === undefined ? {} : { maxTokens }),
		...(vision === undefined ? {} : { vision }),
		...(reasoning === undefined ? {} : { reasoning }),
	};
}

let builtInCatalogPromise: Promise<Map<string, Map<string, number>>> | null = null;

/** 目录短缓存：页面挂载与设置关闭都会拉一次；认证探测（每个供应商一次网络往返）不必秒级重复 */
let listCache: { at: number; value: Promise<{ providers: ProviderView[]; models: ModelView[] }> } | null = null;
const LIST_TTL_MS = 5_000;
/** 缓存是按哪一代共享运行时算的：运行时刷新过（手改文件、/reload）就整体作废 */
let listedGeneration = -1;

/**
 * 认证探测结果单独缓存：目录只活 5 秒，但「这个 provider 能不能用」在一次会话里几乎不变。
 * 设置面板每次打开都会重建目录，没有这层缓存就要为每个已配置 provider 重跑一次网络往返
 * （单次超时 5 秒），面板首屏因此抖动。
 */
const authCheckCache = new Map<string, { at: number; ready: boolean; source?: string; error?: string }>();
const AUTH_CHECK_TTL_MS = 60_000;

type ModelCatalog = { providers: ProviderView[]; models: ModelView[] };
type WorkspaceCatalogContext = {
	scope: string; cwd: string; agentDir: string; sourceAgentDir: string;
	inputs: string; resources: string; modelsVersion: number; resourcesVersion: number; epoch: number;
};
type WorkspaceCatalogEntry = { context: WorkspaceCatalogContext; at: number; bytes: number; value: ModelCatalog };
const WORKSPACE_CATALOG_LIMIT = 32;
const WORKSPACE_CATALOG_BYTES = 16 * 1024 * 1024;
const WORKSPACE_CATALOG_JOBS = 4;
const workspaceCatalogs = new Map<string, WorkspaceCatalogEntry>();
const workspaceCatalogJobs = new Map<string, Promise<WorkspaceCatalogEntry>>();
const workspaceResourceInputs = new WeakMap<object, string>();
let workspaceCatalogBytes = 0;
let workspaceCatalogEpoch = 0;
class CatalogChangedDuringRead extends Error {}

function catalogFileStamp(file: string): string {
	try {
		const stat = statSync(file, { bigint: true });
		return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
		throw error;
	}
}

function workspaceCatalogInputs(cwd: string, agentDir: string): { inputs: string; resources: string } {
	const trust = resolveProjectTrust(cwd);
	const resources = JSON.stringify([
		catalogFileStamp(path.join(agentDir, "settings.json")), catalogFileStamp(path.join(agentDir, "trust.json")),
		catalogFileStamp(path.join(cwd, ".pi", "settings.json")), trust.required, trust.trusted,
	]);
	return { resources, inputs: JSON.stringify([resources, modelFilesFingerprint(agentDir, [WEB_MODELS_FILE]), catalogFileStamp(path.join(agentDir, "models-store.json"))]) };
}

function workspaceCatalogCurrent(context: WorkspaceCatalogContext): boolean {
	return context.epoch === workspaceCatalogEpoch
		&& context.sourceAgentDir === path.resolve(getAgentDir())
		&& context.modelsVersion === modelRuntimeVersion()
		&& context.resourcesVersion === resourceLoaderVersion(context.cwd)
		&& context.inputs === workspaceCatalogInputs(context.cwd, context.agentDir).inputs;
}

function removeWorkspaceCatalog(scope: string): void {
	const previous = workspaceCatalogs.get(scope);
	if (previous) { workspaceCatalogBytes -= previous.bytes; workspaceCatalogs.delete(scope); }
}

function cacheWorkspaceCatalog(entry: WorkspaceCatalogEntry): void {
	removeWorkspaceCatalog(entry.context.scope);
	if (entry.bytes > WORKSPACE_CATALOG_BYTES) return;
	workspaceCatalogs.set(entry.context.scope, entry);
	workspaceCatalogBytes += entry.bytes;
	while (workspaceCatalogs.size > WORKSPACE_CATALOG_LIMIT || workspaceCatalogBytes > WORKSPACE_CATALOG_BYTES) {
		removeWorkspaceCatalog(workspaceCatalogs.keys().next().value!);
	}
}

/** No live runtime or credential object enters the cache; consumers cannot mutate another request's snapshot. */
function freezeCatalog(value: ModelCatalog): ModelCatalog {
	for (const model of value.models) {
		Object.freeze(model.thinkingLevels); Object.freeze(model.input);
		if (model.cost) Object.freeze(model.cost);
		Object.freeze(model);
	}
	for (const provider of value.providers) { Object.freeze(provider.authTypes); Object.freeze(provider.apis); Object.freeze(provider); }
	Object.freeze(value.models); Object.freeze(value.providers);
	return Object.freeze(value);
}

export function invalidateModelList(): void {
	listCache = null;
	authCheckCache.clear();
	usageCache.clear();
	usageJobs.clear();
	usageEpoch += 1;
	workspaceCatalogEpoch += 1;
	workspaceCatalogs.clear();
	workspaceCatalogBytes = 0;
	// 凭证/自定义 provider 变了，auth.json 的读盘缓存也要作废（按文件名作废：这里不该去解析 agent 目录）
	invalidateJsonFilesNamed("auth.json");
}

onThinkingCapabilitiesChanged(() => { listCache = null; workspaceCatalogEpoch += 1; workspaceCatalogs.clear(); workspaceCatalogBytes = 0; });

/**
 * 模型或凭据配置落盘后：作废目录缓存、就地刷新共享/会话私有 ModelRuntime，并让活动会话重加载。
 */
async function syncModelsAfterChange(): Promise<void> {
	invalidateModelList();
	try {
		await refreshModelRuntime();
		// Refresh each active session's private runtime and current model object;
		// busy sessions defer this until the current round finishes.
		await reloadSessionsForCwd();
	} finally {
		invalidateModelList();
	}
}

/** Read the unmodified SDK catalog through its public modelsPath:null option: provider ID → model ID → built-in context window. */
function getBuiltInCatalog(): Promise<Map<string, Map<string, number>>> {
	if (!builtInCatalogPromise) {
		builtInCatalogPromise = ModelRuntime.create({
			modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
			credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
		})
			.then((runtime) => new Map(runtime.getProviders().map((provider) => [
				provider.id,
				new Map(runtime.getModels(provider.id).map((model) => [model.id, Number((model as { contextWindow?: unknown }).contextWindow) || 0])),
			])))
			.catch((error) => {
				builtInCatalogPromise = null;
				throw error;
			});
	}
	return builtInCatalogPromise;
}

/**
 * 内置 provider 的目录模型 ID（provider → 排好序的 ID），给设置页的模型表单分流：与目录同 ID 的行写
 * modelOverrides（只覆盖填写的字段），新 ID 才写 models[]——同 ID 的 models[] 条目会被 SDK 按默认值整条重建。
 * 目录 = SDK 静态目录 ∪ 当前目录里不是 models.json `models[]` 定义出来的模型（远程目录缓存、OAuth / 扩展补的）。
 * content 是 readCustomProviders 读到的那份，models 是同一时刻的完整目录。
 */
export async function builtinCatalogModelIds(content: string, models: ReadonlyArray<{ provider: string; id: string }>): Promise<Record<string, string[]>> {
	const catalog = await getBuiltInCatalog();
	const defined = new Map<string, Set<string>>();
	for (const [providerId, provider] of Object.entries(parseCustomProviders(content).providers)) {
		const rows = Array.isArray(provider.models) ? provider.models : [];
		defined.set(providerId, new Set(rows.flatMap((row) => (isRecord(row) && typeof row.id === "string" ? [row.id] : []))));
	}
	const ids = new Map([...catalog].map(([providerId, modelIds]) => [providerId, new Set(modelIds.keys())]));
	for (const model of models) {
		if (!defined.get(model.provider)?.has(model.id)) ids.get(model.provider)?.add(model.id);
	}
	return Object.fromEntries([...ids].map(([providerId, modelIds]) => [providerId, [...modelIds].sort()]));
}

export async function listModels(): Promise<{
	providers: ProviderView[];
	models: ModelView[];
}> {
	// 手改过配置时先刷新共享目录，再看缓存是不是还对得上
	await refreshModelRuntimeIfFilesChanged();
	if (listedGeneration !== modelRuntimeVersion()) {
		listedGeneration = modelRuntimeVersion();
		invalidateModelList();
	}
	if (listCache && Date.now() - listCache.at < LIST_TTL_MS) return listCache.value;
	const value = listModelsUncached().catch((error) => {
		listCache = null;
		throw error;
	});
	listCache = { at: Date.now(), value };
	return value;
}

/** 对话里的模型选择器遵循 pi 的 enabledModels；设置页仍用完整目录 */
export async function listModelsForPiWeb(runtime?: ModelRuntime, readyOnly = false): Promise<{ providers: ProviderView[]; models: ModelView[] }> {
	if (runtime) await refreshModelRuntimeIfFilesChanged();
	const data = runtime ? await listModelsUncached(runtime, readyOnly) : await listModels();
	const patterns = await getEnabledModelPatterns(getAgentDir());
	return filterPiWebModelCatalog(data, patterns, runtime ?? await getModelRuntime());
}

async function filterPiWebModelCatalog(data: ModelCatalog, patterns: string[] | null, rt: ModelRuntime): Promise<ModelCatalog> {
	const hidden = new Set(data.providers.filter((p) => p.environmentHidden).map((p) => p.id));
	if (hidden.size) {
		data = {
			providers: data.providers.filter((p) => !hidden.has(p.id)),
			models: data.models.filter((m) => !hidden.has(m.provider)),
		};
	}
	if (!patterns?.length) return data;
	const safeScopeRuntime = Object.create(rt) as ModelRuntime;
	// Scope matching must not execute a credential command merely to render a picker.
	safeScopeRuntime.getAvailable = async () => rt.getAvailableSnapshot();
	const models = await filterModelsByPiScope(data.models, patterns, safeScopeRuntime);
	const counts = new Map<string, number>();
	for (const model of models) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
	return {
		models,
		providers: data.providers.map((provider) => ({ ...provider, modelCount: counts.get(provider.id) ?? 0 })),
	};
}

/** Discover the target workspace's declared providers without starting a session or MCP servers. */
export async function listWorkspaceModelsForPiWeb(cwd: string, readyOnly = false): Promise<{ providers: ProviderView[]; models: ModelView[] }> {
	const sourceAgentDir = path.resolve(getAgentDir());
	const canonical = async (value: string) => fs.realpath(path.resolve(value)).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return path.resolve(value);
		throw error;
	});
	const [canonicalCwd, agentDir] = await Promise.all([canonical(cwd), canonical(sourceAgentDir)]);
	const fold = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
	const scope = JSON.stringify([fold(agentDir), fold(canonicalCwd), readyOnly]);
	for (let attempt = 0; attempt < 3; attempt += 1) {
		let job = workspaceCatalogJobs.get(scope);
		// Bound distinct expensive builds without evicting an in-flight request and
		// starting its duplicate. Same-scope readers always join the existing work.
		while (!job && workspaceCatalogJobs.size >= WORKSPACE_CATALOG_JOBS) {
			await Promise.race([...workspaceCatalogJobs.values()].map((pending) => pending.catch(() => undefined)));
			job = workspaceCatalogJobs.get(scope);
		}
		if (!job) {
			job = readWorkspaceModelCatalog(canonicalCwd, agentDir, sourceAgentDir, scope, readyOnly);
			workspaceCatalogJobs.set(scope, job);
			const current = job;
			void job.finally(() => { if (workspaceCatalogJobs.get(scope) === current) workspaceCatalogJobs.delete(scope); }).catch(() => undefined);
		}
		try {
			const entry = await job;
			if (!workspaceCatalogCurrent(entry.context)) continue;
			cacheWorkspaceCatalog(entry);
			return entry.value;
		} catch (error) {
			if (!(error instanceof CatalogChangedDuringRead)) throw error;
		}
	}
	throw new Error("模型或工作区配置正在变更，请稍后重试。");
}

async function readWorkspaceModelCatalog(cwd: string, agentDir: string, sourceAgentDir: string, scope: string, readyOnly: boolean): Promise<WorkspaceCatalogEntry> {
	const before = workspaceCatalogInputs(cwd, agentDir);
	await resourceLoaderReady(cwd);
	const loader = getResourceLoader(cwd);
	await refreshResourceLoaderIfStale(cwd, { fresh: workspaceResourceInputs.get(loader) !== before.resources });
	workspaceResourceInputs.set(loader, before.resources);
	await refreshModelRuntimeIfFilesChanged();
	const baseline = await getModelRuntime();
	const context: WorkspaceCatalogContext = {
		scope, cwd, agentDir, sourceAgentDir, ...before, epoch: workspaceCatalogEpoch,
		modelsVersion: modelRuntimeVersion(), resourcesVersion: resourceLoaderVersion(cwd),
	};
	if (!workspaceCatalogCurrent(context)) throw new CatalogChangedDuringRead();
	const previous = workspaceCatalogs.get(scope);
	if (previous && workspaceCatalogCurrent(previous.context) && Date.now() >= previous.at && Date.now() - previous.at < LIST_TTL_MS) return previous;
	const patterns = await getEnabledModelPatterns(sourceAgentDir);
	const definitions = await withResourceLock(async () => {
		const runtime = getResourceLoader(cwd).getExtensions().runtime;
		return {
			providers: [...runtime.pendingProviderRegistrations],
			native: [...runtime.pendingNativeProviderRegistrations],
			virtual: [...runtime.pendingVirtualModelRegistrations],
		};
	});
	// Refresh once after applying the workspace declarations, including native and virtual models.
	const runtime = await createSessionModelRuntime(baseline, { refreshOnCreate: false });
	try {
		// Discovery queues registrations until a session binds them. Apply copies to
		// this private catalog; consuming the discovery queue would affect later reads.
		for (const definition of definitions.providers) {
			try { runtime.registerProvider(definition.name, definition.config); } catch { /* SDK skips invalid declarations too */ }
		}
		for (const definition of definitions.native) {
			try { runtime.registerNativeProvider(definition.provider); } catch { /* invalid declaration */ }
		}
		for (const definition of definitions.virtual) {
			try { runtime.registerVirtualModel(definition.definition); } catch { /* invalid declaration */ }
		}
		await runtime.refresh({ allowNetwork: false });
		const value = freezeCatalog(await filterPiWebModelCatalog(await listModelsUncached(runtime, readyOnly), patterns, runtime));
		if (!workspaceCatalogCurrent(context)) throw new CatalogChangedDuringRead();
		return { context, value, at: Date.now(), bytes: Buffer.byteLength(JSON.stringify(value)) };
	} finally {
		await releaseSessionModelRuntime(runtime);
	}
}

/**
 * provider 用到的协议，按用它的模型数从多到少排（同数按字母序）。apis[0] 当这家的默认协议用：
 * 以前取字母序第一个，多协议的 provider 会挑到少数派（比如大部分模型走 responses 却给新模型配上 completions）。
 */
export function apisByUsage(models: ReadonlyArray<{ api?: unknown }>): string[] {
	const counts = new Map<string, number>();
	for (const model of models) {
		const api = String(model.api ?? "");
		if (api) counts.set(api, (counts.get(api) ?? 0) + 1);
	}
	return [...counts].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0)).map(([api]) => api);
}

/** auth.json 各条目的凭证类型（顶层和 providers 两层都认）；读取失败不影响目录 */
function storedAuthTypesOf(parsed: Record<string, unknown>): Map<string, "api_key" | "oauth"> {
	const out = new Map<string, "api_key" | "oauth">();
	for (const [id, entry] of [...Object.entries(parsed), ...Object.entries(isRecord(parsed.providers) ? parsed.providers : {})]) {
		if (out.has(id) || !isRecord(entry)) continue;
		if (entry.type === "oauth") out.set(id, "oauth");
		else if ([entry.apiKey, entry.api_key, entry.key].some((v) => typeof v === "string" && v.trim())) out.set(id, "api_key");
	}
	return out;
}

async function listModelsUncached(sessionRuntime?: ModelRuntime, readyOnly = false): Promise<{
	providers: ProviderView[];
	models: ModelView[];
}> {
	const rt = sessionRuntime ?? await getModelRuntime();
	const catalogError = rt.getError?.();
	if (catalogError) throw new Error(`模型目录配置无效：${catalogError}`);
	const builtInCatalog = await getBuiltInCatalog();
	const providers = rt.getProviders() as any[];
	const commandProviderIds = new Set<string>();
	try {
		const source = await fs.readFile(path.join(getAgentDir(), "models.json"), "utf8");
		for (const [id, config] of Object.entries(parseCustomProviders(source).providers)) {
			if ([config.apiKey, ...Object.values(isRecord(config.headers) ? config.headers : {})].some((value) => typeof value === "string" && value.trim().startsWith("!"))) commandProviderIds.add(id);
		}
	} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
	const storedCredentials = await readJsonObjectSafe(path.join(getAgentDir(), "auth.json"));
	for (const [id, credential] of Object.entries(storedCredentials ?? {})) {
		if (isRecord(credential) && credential.type === "api_key" && typeof credential.key === "string" && credential.key.startsWith("!")) commandProviderIds.add(id);
	}
	const storedAuthTypes = storedAuthTypesOf(storedCredentials);
	const out: ProviderView[] = [];
	const models: ModelView[] = [];
	// 认证探测逐个 await 时，N 个已配置供应商就是 N 次串行网络往返；并发做，单个超时不拖累整体
	const checks = await Promise.all(
		providers.map(async (p) => {
			const pid = String(p.id ?? p.name ?? "");
			if (!pid) return null;
			let auth: any = null;
			try {
				auth = rt.getProviderAuthStatus(pid);
			} catch {
				auth = null;
			}
			const authFastPath = rt.hasConfiguredAuth(pid);
			let authReady = false;
			let resolvedAuthSource: string | undefined;
			let authError: string | undefined;
			const environmentHidden = isEnvironmentHidden(rt, pid);
			if (environmentHidden) {
				// Keep the source for the restore action without resolving a credential.
				resolvedAuthSource = auth?.label;
			} else if (commandProviderIds.has(pid)) {
				authReady = authFastPath;
				authError = "此提供方通过命令读取凭证；打开目录不会执行该命令，连接时再验证。";
			} else if (auth?.configured === true || authFastPath) {
				// Provider IDs can refer to different extension definitions in different sessions.
				const cached = sessionRuntime ? undefined : authCheckCache.get(pid);
				if (cached && Date.now() - cached.at < AUTH_CHECK_TTL_MS) {
					authReady = cached.ready;
					resolvedAuthSource = cached.source;
					authError = cached.error;
				} else {
					try {
						const checked = await rt.checkAuth(pid, { signal: AbortSignal.timeout(5000) });
						authReady = checked !== undefined;
						resolvedAuthSource = checked?.source;
					} catch (error) {
						authError = redactSecrets(error instanceof Error ? error.message : String(error));
					}
					if (!sessionRuntime && !authError) authCheckCache.set(pid, { at: Date.now(), ready: authReady, source: resolvedAuthSource });
				}
			}
			return { pid, p, auth, authFastPath, authReady, resolvedAuthSource, authError, environmentHidden };
		}),
	);
	for (const c of checks) {
		if (!c) continue;
		const { pid, p, auth, authFastPath, authReady, resolvedAuthSource, authError, environmentHidden } = c;
		// A live picker does not need the unconfigured providers' model objects.
		if (readyOnly && !authReady) continue;
		const list = rt.getModels(pid) as any[];
		const authTypes: Array<"api_key" | "oauth"> = [];
		if (p.auth?.apiKey) authTypes.push("api_key");
		if (p.auth?.oauth) authTypes.push("oauth");
		out.push({
			id: pid,
			name: String(p.name ?? pid),
			baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : undefined,
			apiKeyLabel: typeof p.auth?.apiKey?.name === "string" ? p.auth.apiKey.name : undefined,
			authTypes,
			apis: apisByUsage(list),
			builtIn: builtInCatalog.has(pid),
			authConfigured: auth?.configured === true,
			authSource: auth?.source,
			...(environmentHidden ? { environmentHidden: true } : {}),
			...(pid === "anthropic" ? { usageSupported: rt.isUsingOAuth(pid) } : {}),
			authReady,
			authFastPath,
			resolvedAuthSource,
			authError,
			authCommand: commandProviderIds.has(pid),
			keyManaged: auth?.source === "stored",
			storedAuthType: auth?.source === "stored" ? storedAuthTypes.get(pid) : undefined,
			modelCount: list.length,
		});
		for (const mm of list) {
			const thinking = modelThinkingMetadata(mm);
			models.push({
				provider: pid,
				id: String(mm.id),
				name: String(mm.name ?? mm.id),
				api: String(mm.api ?? ""),
				baseUrl: typeof mm.baseUrl === "string" ? mm.baseUrl : undefined,
				reasoning: mm.reasoning === true,
				thinkingLevels: [...getSupportedThinkingLevels(mm)],
				...(thinking ? { thinkingSource: thinking.source, thinkingProbePending: thinking.status === "queued" || thinking.status === "probing" } : {}),
				contextWindow: Number(mm.contextWindow ?? 0),
				input: Array.isArray(mm.input) ? mm.input.map(String) : ["text"],
				cost: mm.cost ? { input: mm.cost.input, output: mm.cost.output } : null,
			});
		}
	}
	models.sort((a, b) => a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
	return { providers: out, models };
}

/**
 * 录入 / 更新 API key（写 ~/.pi/agent/auth.json，与终端 pi 共享）。
 * 部分-provider 登录不止一步（Vertex/Bedrock 先选认证方式，Cloudflare 还要
 * account/gateway ID）：首个文本提示用调用方给的 key 应答，其余提示经
 * pendingLogin 桥接到浏览器轮询（loginState/answerLogin/cancelLogin）。
 */
export async function setApiKey(providerId: string, apiKey: string, options?: { background?: boolean }): Promise<void> {
	const pl = createPendingLogin(providerId);
	const rt = await getLoginRuntime(pl);
	if (options?.background) void runLogin(pl, rt, "api_key", apiKey).catch(() => undefined);
	else await runLogin(pl, rt, "api_key", apiKey);
}

export async function removeApiKey(providerId: string): Promise<void> {
	// A device-code login must not keep logout queued or restore credentials later.
	cancelLogin(providerId);
	const rt = await getModelRuntime();
	await rt.logout(providerId);
	await syncModelsAfterChange();
}

/** Environment discovery has no entry in auth.json to log out. Never mutate the OS environment. */
export async function setEnvironmentProviderHidden(providerId: string, hidden: boolean): Promise<void> {
	await refreshModelRuntimeIfFilesChanged();
	const runtime = await getModelRuntime();
	if (!(await getBuiltInCatalog()).has(providerId) || runtime.getProviderAuthStatus(providerId).source !== "environment") {
		throw new CustomProvidersValidationError("该提供方不再使用环境变量，请刷新模型配置。");
	}
	if (hidden) {
		const custom = await readCustomProviders();
		if (Object.hasOwn(parseCustomProviders(custom.content).providers, providerId)) throw new CustomProvidersConflictError();
	}
	await saveEnvironmentVisibility(getAgentDir(), providerId, hidden);
	invalidateModelList();
	await refreshModelRuntimeIfFilesChanged();
}

interface ConfiguredCredential {
	key: string;
	/** 来自 OAuth 令牌（部分端点只认它，部分端点不认它） */
	oauth: boolean;
	/** openai-codex：ChatGPT 账号 ID，用量端点要带 */
	accountId?: string;
	/** 认证结果自带的地址（如 Copilot 企业版），也算这家已配置的地址 */
	baseUrl?: string;
	/** SDK 解析出的自定义请求头（如 models.json 的 provider.headers） */
	headers?: Record<string, string>;
}

/**
 * 该 provider 当前生效的凭证，和 SDK 发请求时同一套解析（ModelRuntime.getAuth）：运行时 key → auth.json
 * （OAuth 快过期会先刷新并写回）→ models.json 的 apiKey（$ENV / ${ENV} / !command 照样解析）→ 环境变量。
 * 编辑表单的 key 框留空（「留空保持不变」）时的模型目录探测、各家用量探测都从这里取。
 * 拿不到或解析失败都返回 undefined：报错里可能带着命令原文，不往外带。
 */
async function configuredCredentialFor(providerId: string, options: { signal?: AbortSignal; background?: boolean } = {}): Promise<ConfiguredCredential | undefined> {
	try {
		const rt = await getModelRuntime();
		// L2：两条认证查询共用一个 20s 超时控制器——getAuth 与 checkAuth 都可能碰网络
		// （OAuth 刷新/探测），应用层必须保证整段有上限，不能只给第一条传 signal。
		const deadline = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
		const resolved = await rt.getAuth(providerId, { signal: deadline });
		const key = (resolved?.auth.apiKey ?? bearerToken(resolved?.auth.headers))?.trim();
		if (!resolved || !key) return undefined;
		const oauth = !options.background && (await rt.checkAuth(providerId, { signal: deadline }).catch(() => undefined))?.type === "oauth";
		const resolvedHeaders: Record<string, string> = {};
		for (const [name, value] of Object.entries(resolved.auth.headers ?? {})) {
			if (typeof value !== "string" || !value) continue;
			if (!resolved.auth.apiKey && name.toLowerCase() === "authorization") continue;
			Object.defineProperty(resolvedHeaders, name, { value, enumerable: true, configurable: true, writable: true });
		}
		// SDK 发 Codex 请求时也是从令牌里取账号 ID
		const accountId = oauth && providerId === "openai-codex" ? openaiAuthClaims(key)?.chatgpt_account_id : undefined;
		return {
			key,
			oauth,
			...(typeof accountId === "string" && accountId.trim() ? { accountId: accountId.trim() } : {}),
			...(resolved.auth.baseUrl ? { baseUrl: resolved.auth.baseUrl } : {}),
			...(Object.keys(resolvedHeaders).length ? { headers: resolvedHeaders } : {}),
		};
	} catch {
		return undefined;
	}
}

/** 只给请求头的认证结果（如 kimi-coding 的 OAuth）：从 Authorization: Bearer 里取令牌 */
function bearerToken(headers: Record<string, string | null> | undefined): string | undefined {
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (name.toLowerCase() === "authorization" && value) return /^Bearer\s+(\S+)/i.exec(value.trim())?.[1];
	}
	return undefined;
}

function modelsEndpoint(value: URL): URL {
	const url = new URL(value);
	const path = url.pathname.replace(/\/+$/, "");
	url.pathname = path.endsWith("/models") ? path : `${path}/models`;
	url.hash = "";
	return url;
}

export function isTrustedCredentialEndpoint(target: URL, configuredUrls: Array<string | undefined>): boolean {
	const expected = modelsEndpoint(target).href;
	return configuredUrls.some((value) => {
		if (!value) return false;
		try {
			const configured = new URL(value);
			return !configured.username && !configured.password && modelsEndpoint(configured).href === expected;
		} catch {
			return false;
		}
	});
}

const MAX_MODEL_CATALOG_BYTES = 4 * 1024 * 1024;

const blockedIpv4 = new BlockList();
for (const [address, prefix] of [
	["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
	["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
	["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
	["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blockedIpv4.addSubnet(address, prefix, "ipv4");
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const blockedIpv6 = new BlockList();
for (const [address, prefix] of [
	["2001::", 23], ["2001:db8::", 32], ["2002::", 16],
] as const) blockedIpv6.addSubnet(address, prefix, "ipv6");

export function isPublicModelDiscoveryAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 4) return !blockedIpv4.check(address, "ipv4");
	if (family === 6) return globalIpv6.check(address, "ipv6") && !blockedIpv6.check(address, "ipv6");
	return false;
}

async function requestModelCatalog(endpoint: URL, headers: Record<string, string>, signal: AbortSignal, allowPrivate = false, body?: string): Promise<Response> {
	// 显式勾选（本次允许访问本机/私网）或全局环境变量，二选一放行
	const allowed = allowPrivate || process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY === "1";
	const literalFamily = isIP(endpoint.hostname.replace(/^\[|\]$/g, ""));
	if (!allowed && literalFamily && !isPublicModelDiscoveryAddress(endpoint.hostname.replace(/^\[|\]$/g, ""))) {
		throw new ModelDiscoveryError("MODEL_DISCOVERY_PRIVATE_NETWORK");
	}
	if (!allowed && !literalFamily) {
		const addresses = await dns.lookup(endpoint.hostname, { all: true });
		if (!addresses.length || addresses.some(({ address }) => !isPublicModelDiscoveryAddress(address))) {
			throw new ModelDiscoveryError("MODEL_DISCOVERY_PRIVATE_NETWORK");
		}
	}
	return new Promise<Response>((resolve, reject) => {
		const proxyEnv = process.env.NODE_USE_ENV_PROXY === "1" ? { ...process.env } : undefined;
		const agent = endpoint.protocol === "https:" ? new HttpsAgent({ proxyEnv }) : new HttpAgent({ proxyEnv });
		// A proxy may resolve target hosts itself. Check the target before opening
		// the proxy connection too; request lookup still pins the direct connection.
		const request = (endpoint.protocol === "https:" ? httpsRequest : httpRequest)(endpoint, {
			headers,
			method: body === undefined ? "GET" : "POST",
			signal,
			agent,
			lookup: allowed ? undefined : (hostname, options, callback) => {
				void dns.lookup(hostname, { all: true }).then((addresses) => {
					const publicAddress = addresses.find(({ address }) => isPublicModelDiscoveryAddress(address));
					if (!publicAddress) {
						callback(new ModelDiscoveryError("MODEL_DISCOVERY_PRIVATE_NETWORK"), "", 0);
						return;
					}
					if (options.all) callback(null, [publicAddress]);
					else callback(null, publicAddress.address, publicAddress.family);
				}, (error) => callback(error, "", 0));
			},
		}, (response) => {
			const status = response.statusCode ?? 0;
			if (status >= 300 && status < 400) {
				response.destroy();
				reject(new ModelDiscoveryError("MODEL_DISCOVERY_REDIRECT_BLOCKED"));
				return;
			}
			const chunks: Buffer[] = [];
			let size = 0;
			const declaredSize = Number(response.headers["content-length"]);
			if (declaredSize > MAX_MODEL_CATALOG_BYTES) {
				response.destroy();
				reject(new ModelDiscoveryError("MODEL_DISCOVERY_RESPONSE_TOO_LARGE"));
				return;
			}
			response.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_MODEL_CATALOG_BYTES) {
					response.destroy();
					reject(new ModelDiscoveryError("MODEL_DISCOVERY_RESPONSE_TOO_LARGE"));
					return;
				}
				chunks.push(chunk);
			});
			response.on("error", reject);
			response.on("close", () => {
				if (!response.complete) reject(Object.assign(new Error("model catalog connection closed early"), { code: "ERR_STREAM_PREMATURE_CLOSE" }));
			});
			response.on("end", () => resolve(new Response(status === 204 || status === 205 || status === 304 ? null : Buffer.concat(chunks, size), { status })));
		});
		request.once("close", () => agent.destroy());
		request.on("error", reject);
		request.end(body);
	});
}

async function readModelCatalog(response: Response): Promise<unknown> {
	const declaredSize = Number(response.headers.get("content-length"));
	if (declaredSize > MAX_MODEL_CATALOG_BYTES) throw new ModelDiscoveryError("MODEL_DISCOVERY_RESPONSE_TOO_LARGE");
	if (!response.body) throw new ModelDiscoveryError("MODEL_DISCOVERY_EMPTY");
	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_MODEL_CATALOG_BYTES) throw new ModelDiscoveryError("MODEL_DISCOVERY_RESPONSE_TOO_LARGE");
			chunks.push(Buffer.from(value));
		}
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
	const text = Buffer.concat(chunks, size).toString("utf8").trim();
	if (!text) throw new ModelDiscoveryError("MODEL_DISCOVERY_EMPTY");
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new ModelDiscoveryError("MODEL_DISCOVERY_INVALID_JSON");
	}
}

const MAX_MODEL_CATALOG_MODELS = 500;
const CATALOG_COLLECTION_KEYS = ["data", "models", "items", "result", "list"] as const;
const NON_CHAT_MODEL_RESOURCE = /(?:^|[^a-z])(?:embed|embeddings?|images?|audio|speech|tts|asr|stt|transcri(?:be|ption)|whisper|moderation|rerank(?:er)?|video|realtime|music|voice|ocr|files?|tools?|batch|datasets?)(?:$|[^a-z])/i;

function catalogPayloadCandidates(payload: unknown, depth = 0): unknown[] {
	if (Array.isArray(payload)) return payload;
	if (!payload || typeof payload !== "object" || depth > 2) return [];
	const record = payload as Record<string, unknown>;
	for (const key of CATALOG_COLLECTION_KEYS) {
		const value = record[key];
		if (Array.isArray(value)) return value;
	}
	for (const key of CATALOG_COLLECTION_KEYS) {
		const value = record[key];
		if (!value || typeof value !== "object" || Array.isArray(value)) continue;
		const nested = catalogPayloadCandidates(value, depth + 1);
		if (nested.length) return nested;
	}
	return [];
}

function isExplicitNonChatResource(value: Record<string, unknown>): boolean {
	for (const field of ["type", "object"] as const) {
		const raw = value[field];
		if (typeof raw !== "string") continue;
		const normalized = raw.trim().replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
		if (normalized && NON_CHAT_MODEL_RESOURCE.test(normalized)) return true;
	}
	return false;
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
	for (const value of values) {
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function normalizeCatalogModel(candidate: unknown): DiscoveredModel | null {
	if (typeof candidate === "string") {
		const id = candidate.trim();
		return id ? { id } : null;
	}
	if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
	const value = candidate as Record<string, unknown>;
	if (isExplicitNonChatResource(value)) return null;
	const id = firstNonEmptyString(value.id, value.model, value.model_id, value.modelId);
	if (!id) return null;
	const name = firstNonEmptyString(value.name, value.display_name, value.displayName);
	return { id, ...(name ? { name } : {}), ...catalogCapabilities(value) };
}

function isModelDiscoveryNetworkError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const code = (error as NodeJS.ErrnoException).code;
	if (typeof code === "string" && (
		[
			"ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH",
			"EHOSTDOWN", "ENETDOWN", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL", "ESERVFAIL",
			"EPIPE", "ERR_STREAM_PREMATURE_CLOSE",
		].includes(code)
		|| /^(?:ERR_TLS_|ERR_SSL_|CERT_|SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|HOSTNAME_MISMATCH)/.test(code)
	)) return true;
	return error instanceof TypeError && /fetch|network/i.test(error.message);
}

/** Fetch a provider's conventional /models catalog without persisting credentials. */
export async function discoverModels(input: { baseUrl: string; api?: string; apiKey?: string; providerId?: string; allowPrivate?: boolean; headers?: Record<string, string>; signal?: AbortSignal; background?: boolean }): Promise<DiscoveredModel[]> {
	const rawBaseUrl = typeof input.baseUrl === "string" ? input.baseUrl.trim() : "";
	if (!rawBaseUrl) throw new ModelDiscoveryError("MODEL_API_URL_MISSING");
	let base: URL;
	try {
		base = new URL(rawBaseUrl);
	} catch {
		throw new ModelDiscoveryError("MODEL_API_URL_INVALID");
	}
	if (base.protocol !== "http:" && base.protocol !== "https:") throw new ModelDiscoveryError("MODEL_API_URL_INVALID");
	if (base.username || base.password) throw new ModelDiscoveryError("MODEL_API_URL_CREDENTIALS");
	const endpoint = modelsEndpoint(base);
	const headers: Record<string, string> = { Accept: "application/json" };
	// 表单 key 为空时回退到该 provider 已配置的凭证（编辑场景：占位符「留空保持不变」）
	const storedCredential = input.providerId ? await configuredCredentialFor(input.providerId, { signal: input.signal, background: input.background }) : undefined;
	const credential: ConfiguredCredential | undefined = input.apiKey?.trim()
		? { key: input.apiKey.trim(), oauth: false, ...(storedCredential?.headers ? { headers: storedCredential.headers } : {}), ...(storedCredential?.baseUrl ? { baseUrl: storedCredential.baseUrl } : {}) }
		: storedCredential;
	let trustedStoredEndpoint = false;
	if (input.providerId && (storedCredential || (input.headers && Object.keys(input.headers).length))) {
		const rt = await getModelRuntime();
		const provider = rt.getProviders().find((p) => p.id === input.providerId);
		const configuredUrls = [provider?.baseUrl, storedCredential?.baseUrl, ...(provider ? rt.getModels(provider.id).map((model) => model.baseUrl) : [])];
		trustedStoredEndpoint = isTrustedCredentialEndpoint(endpoint, configuredUrls);
	}
	if (credential && !input.apiKey?.trim() && !trustedStoredEndpoint) {
		throw new ModelDiscoveryError("MODEL_DISCOVERY_CREDENTIAL_ENDPOINT_MISMATCH");
	}
	if (trustedStoredEndpoint && storedCredential?.headers) {
		for (const [name, value] of Object.entries(storedCredential.headers)) {
			if (typeof value === "string" && value) headers[name] = value;
		}
	}
	// 自定义请求头可能带密钥，所以与凭证同一条规矩：只发往显式填了密钥的新地址，
	// 或该 provider 已配置过的地址。否则一个新主机名就能把用户存好的头骗走。
	if (input.headers && Object.keys(input.headers).length) {
		if (!input.apiKey?.trim() && !trustedStoredEndpoint) {
			throw new ModelDiscoveryError("MODEL_DISCOVERY_HEADER_ENDPOINT_MISMATCH");
		}
		for (const [name, value] of Object.entries(input.headers)) {
			if (typeof value === "string" && value) headers[name] = value;
		}
	}
	const apiKey = credential?.key;
	// OpenAI Codex 的模型目录由 SDK 内置（chatgpt.com 后端无公开 /models），OAuth 令牌无法用于目录探测
	if (!input.apiKey?.trim() && credential?.oauth && input.providerId === "openai-codex") {
		throw new ModelDiscoveryError("MODEL_DISCOVERY_BUILTIN_CATALOG");
	}
	const hasHeader = (target: string) => Object.keys(headers).some((k) => k.toLowerCase() === target.toLowerCase());
	if (apiKey && !(apiKey === "unused" && (hasHeader("authorization") || hasHeader("x-api-key")))) {
		if (input.api === "anthropic-messages") {
			if (!hasHeader("x-api-key")) headers["x-api-key"] = apiKey;
			// Anthropic 的 OAuth 令牌必须带 beta 头才被接受（与 SDK 发消息时一致）
			if (credential?.oauth) headers["anthropic-beta"] = "oauth-2025-04-20";
		} else {
			if (!hasHeader("authorization")) headers.Authorization = `Bearer ${apiKey}`;
		}
	}
	if (input.api === "anthropic-messages") headers["anthropic-version"] = "2023-06-01";
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 15000);
	try {
		const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;
		signal.throwIfAborted();
		const response = await requestModelCatalog(endpoint, headers, signal, input.allowPrivate === true);
		if (response.status === 401) throw new ModelDiscoveryError("MODEL_DISCOVERY_UNAUTHORIZED");
		if (response.status === 403) throw new ModelDiscoveryError("MODEL_DISCOVERY_FORBIDDEN");
		if (response.status === 404) throw new ModelDiscoveryError("MODEL_DISCOVERY_NOT_FOUND");
		if (response.status === 429) throw new ModelDiscoveryError("MODEL_DISCOVERY_RATE_LIMITED");
		if (!response.ok) {
			if (response.status === 408) throw new ModelDiscoveryError("MODEL_DISCOVERY_TIMEOUT");
			throw new ModelDiscoveryError(response.status >= 500 ? "MODEL_DISCOVERY_UPSTREAM_UNAVAILABLE" : "MODEL_DISCOVERY_REQUEST_REJECTED");
		}
		const payload = await readModelCatalog(response);
		const models: DiscoveredModel[] = [];
		const seen = new Set<string>();
		for (const candidate of catalogPayloadCandidates(payload)) {
			const model = normalizeCatalogModel(candidate);
			if (!model || seen.has(model.id)) continue;
			seen.add(model.id);
			models.push(model);
			if (models.length >= MAX_MODEL_CATALOG_MODELS) break;
		}
		if (!models.length) throw new ModelDiscoveryError("MODEL_DISCOVERY_EMPTY");
		return models;
	} catch (error) {
		if (error instanceof ModelDiscoveryError) throw error;
		const errorName = error && typeof error === "object" && typeof (error as { name?: unknown }).name === "string" ? (error as { name: string }).name : "";
		const errorCode = error && typeof error === "object" ? (error as NodeJS.ErrnoException).code : undefined;
		if (controller.signal.aborted || input.signal?.aborted || errorName === "AbortError" || errorName === "TimeoutError" || errorCode === "ABORT_ERR" || errorCode === "ETIMEDOUT") {
			throw new ModelDiscoveryError("MODEL_DISCOVERY_TIMEOUT");
		}
		if (isModelDiscoveryNetworkError(error)) throw new ModelDiscoveryError("MODEL_DISCOVERY_NETWORK_ERROR");
		throw error;
	} finally {
		clearTimeout(timeout);
	}
}

// ---------- 订阅配额 / 余额（各提供商各自的只读端点） ----------


const usageCache = new Map<string, { at: number; value: ProviderUsage | null }>();
const usageJobs = new Map<string, Promise<ProviderUsage | null>>();
let usageEpoch = 0;
const USAGE_TTL_MS = 5 * 60_000;

/**
 * 探测提供商的实时配额 / 余额。只有确实提供只读用量端点的提供商接入，
 * 没有端点的宁可留空也不做假开关。结果统一缓存 5 分钟，force 跳过缓存。
 */
export async function providerUsage(providerId: string, force = false): Promise<ProviderUsage | null> {
	const probe = usageProbeFor(providerId);
	if (!probe) return null;
	const cached = usageCache.get(providerId);
	if (!force && cached && Date.now() - cached.at < USAGE_TTL_MS) return cached.value;
	const pending = usageJobs.get(providerId);
	if (pending) return pending;
	const epoch = usageEpoch;
	const job = (async () => {
		if (isEnvironmentHidden(await getModelRuntime(), providerId)) return null;
		const value = await probe();
		if (epoch !== usageEpoch) throw Object.assign(new Error("模型凭证已更新，请重新读取用量"), { code: "CONFIG_CHANGED" });
		usageCache.set(providerId, { at: Date.now(), value });
		return value;
	})();
	usageJobs.set(providerId, job);
	try { return await job; }
	finally { if (usageJobs.get(providerId) === job) usageJobs.delete(providerId); }
}


function usageProbeFor(providerId: string): (() => Promise<ProviderUsage | null>) | null {
	switch (providerId) {
		case "xai": return probeXaiUsage;
		case "openai-codex": return probeCodexUsage;
		case "anthropic": return probeAnthropicUsage;
		case "deepseek": return probeDeepSeekBalance;
		case "openrouter": return probeOpenRouterBalance;
		case "moonshotai": return () => probeMoonshotBalance("moonshotai");
		case "moonshotai-cn": return () => probeMoonshotBalance("moonshotai-cn");
		case "kimi-coding": return probeKimiCodingUsage;
		case "github-copilot": return probeCopilotUsage;
		case "vercel-ai-gateway": return probeVercelGatewayBalance;
		case "opencode-go": return probeOpencodeUsage;
		case "zai": return () => probeZaiUsage("zai");
		case "zai-coding-cn": return () => probeZaiUsage("zai-coding-cn");
		default: return null;
	}
}

// ---------- Codex 周限（ChatGPT backend-api，只读） ----------

const CODEX_USAGE_ENDPOINT = "https://chatgpt.com/backend-api/wham/usage";
const USAGE_TIMEOUT_MS = 10_000;


/**
 * 共用的一次性只读探测：超时即放弃并取消响应体，任何失败都返回 undefined，
 * 由各调用方决定降级方式（有的回退到本地可得的套餐，有的整体留空）。
 */
async function fetchUsageJson(url: string, init: RequestInit, timeoutMs = USAGE_TIMEOUT_MS): Promise<unknown | undefined> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetch(url, { ...init, redirect: "error", signal: controller.signal });
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			throw Object.assign(new Error(`用量查询失败（HTTP ${response.status}）`), { code: response.status === 429 ? "RATE_LIMITED" : "USAGE_UNAVAILABLE" });
		}
		return await readModelCatalog(response);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "RATE_LIMITED" || code === "USAGE_UNAVAILABLE") throw error;
		throw Object.assign(new Error("用量端点暂时不可达，请稍后重试"), { code: "USAGE_UNAVAILABLE" });
	} finally {
		clearTimeout(timeout);
	}
}

/** 端点不可用时，只要本地能确定套餐就仍然给出套餐，避免整块空白。 */
function quotaWithPlanOnly(planType: string | undefined): QuotaUsage | null {
	return planType === undefined ? null : { kind: "quota", planType, windows: [], probedAt: Date.now() };
}

/** 载荷里只认对象，数组与标量一律视为无数据。 */
function asRecord(input: unknown): Record<string, any> | undefined {
	return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, any>) : undefined;
}

/** ISO 字符串 → ISO 字符串；无法解析时返回 undefined 而不是把原始值透传出去。 */
function isoOrUndefined(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const parsed = new Date(value);
	return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : undefined;
}

/** ChatGPT access token（JWT）里的 OpenAI 声明：套餐、账号 ID 都在这里 */
function openaiAuthClaims(accessToken: string): Record<string, any> | undefined {
	try {
		const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64").toString("utf8")) as unknown;
		return asRecord(asRecord(payload)?.["https://api.openai.com/auth"]);
	} catch {
		return undefined;
	}
}

/** 从 access token 的 JWT 本地读套餐声明：端点不可用时界面仍显示套餐。 */
export function planTypeFromAccessToken(accessToken: string): string | undefined {
	const value = openaiAuthClaims(accessToken)?.chatgpt_plan_type;
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * /wham/usage 载荷里只取界面需要的部分。窗口组合随套餐不同：常见是 5 小时窗 +
 * 7 天窗，有的套餐只有 7 天窗，Go 这类只有 30 天窗（secondary_window 直接是
 * null）。所以不假设窗口数量与位置，把实际给出的窗口全列出来按时长升序排列，
 * 由界面如实标注每一项的周期。字段缺失即未知，不做猜测。
 */
function codexWindowFromCandidate(raw: unknown, name?: string): QuotaWindow | null {
	const candidate = asRecord(raw);
	if (!candidate) return null;
	if (typeof candidate.limit_window_seconds !== "number" || candidate.limit_window_seconds <= 0) return null;
	if (typeof candidate.used_percent !== "number" || !Number.isFinite(candidate.used_percent)) return null;
	let resetAt: string | undefined;
	if (Number.isSafeInteger(candidate.reset_at) && candidate.reset_at > 0) {
		const reset = new Date(candidate.reset_at * 1000);
		if (Number.isFinite(reset.getTime())) resetAt = reset.toISOString();
	}
	return {
		limitWindowSeconds: candidate.limit_window_seconds,
		remainingPercent: Math.min(100, Math.max(0, Math.round(100 - candidate.used_percent))),
		...(resetAt === undefined ? {} : { resetAt }),
		...(name === undefined ? {} : { name }),
	};
}

export function parseCodexUsagePayload(value: unknown): Omit<QuotaUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	if (!root) return { windows: [] };
	const rateLimit = asRecord(root.rate_limit);
	const codeReview = asRecord(root.code_review_rate_limit);
	const baseWindows = [rateLimit?.primary_window, rateLimit?.secondary_window]
		.map((item) => codexWindowFromCandidate(item))
		.filter((w): w is QuotaWindow => Boolean(w));
	const reviewWindow = codexWindowFromCandidate(codeReview?.primary_window, "codeReview");
	const windows = [...baseWindows, ...(reviewWindow ? [reviewWindow] : [])].sort(byWindowLength);
	const plan = root.plan_type;
	const credits = asRecord(root.credits);
	let extra: QuotaExtraUsage | undefined;
	if (credits?.has_credits === true) {
		if (credits.unlimited === true) {
			extra = { kind: "credits", unlimited: true };
		} else {
			const balance = amountOrUndefined(credits.balance);
			if (balance) {
				extra = {
					kind: "credits",
					balance,
					...(credits.overage_limit_reached === true ? { limitReached: true } : {}),
				};
			}
		}
	}
	return {
		...(typeof plan === "string" && plan.trim() ? { planType: plan.trim() } : {}),
		windows,
		...(rateLimit?.limit_reached === true ? { limitReached: true } : {}),
		...(extra === undefined ? {} : { extra }),
	};
}

async function probeCodexUsage(): Promise<QuotaUsage | null> {
	const credential = await configuredCredentialFor("openai-codex");
	if (!credential) return null;
	// JWT 里的套餐声明本地可得，端点失败时用它兜底，界面不至于整块空白
	const fallbackPlan = planTypeFromAccessToken(credential.key);
	const payload = await fetchUsageJson(CODEX_USAGE_ENDPOINT, {
		headers: {
			Authorization: `Bearer ${credential.key}`,
			...(credential.accountId ? { "chatgpt-account-id": credential.accountId } : {}),
		},
	});
	if (payload === undefined) return quotaWithPlanOnly(fallbackPlan);
	const parsed = parseCodexUsagePayload(payload);
	const planType = parsed.planType ?? fallbackPlan;
	return { kind: "quota", ...parsed, ...(planType === undefined ? {} : { planType }), probedAt: Date.now() };
}

// ---------- Claude 订阅（Anthropic 只读用量端点） ----------

const ANTHROPIC_USAGE_ENDPOINT = "https://api.anthropic.com/api/oauth/usage";
/** OAuth 令牌访问该端点需要显式带上的 beta 头。 */
const ANTHROPIC_USAGE_BETA = "oauth-2025-04-20";
const HOUR_SECONDS = 60 * 60;

/**
 * /api/oauth/usage 把窗口放在 five_hour / seven_day / seven_day_opus 三个固定字段，
 * utilization 是 0-100 的「已用」百分比（同名的 anthropic-ratelimit-unified-* 响应头
 * 给的是 0-1 比例，两处口径不同）。字段缺失就是没有该窗口，不按 0 补齐。
 */
export function parseAnthropicUsagePayload(value: unknown): Omit<QuotaUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	if (!root) return { windows: [] };
	const pick = (key: string, seconds: number, variant?: string): QuotaWindow[] => {
		const entry = asRecord(root[key]);
		if (!entry || typeof entry.utilization !== "number" || !Number.isFinite(entry.utilization)) return [];
		const resetAt = isoOrUndefined(entry.resets_at);
		return [{
			limitWindowSeconds: seconds,
			remainingPercent: Math.min(100, Math.max(0, Math.round(100 - entry.utilization))),
			...(resetAt === undefined ? {} : { resetAt }),
			...(variant === undefined ? {} : { variant }),
		}];
	};
	const windows = [
		...pick("five_hour", 5 * HOUR_SECONDS),
		...pick("seven_day", WEEKLY_WINDOW_SECONDS),
		...pick("seven_day_sonnet", WEEKLY_WINDOW_SECONDS, "sonnet"),
		...pick("seven_day_opus", WEEKLY_WINDOW_SECONDS, "opus"),
	].sort(byWindowLength);
	const extraRaw = asRecord(root.extra_usage);
	let extra: QuotaExtraUsage | undefined;
	if (extraRaw?.is_enabled === true) {
		// Anthropic /api/oauth/usage 以美分（minor units）返回月上限与已用额度，需除以 100 换算为 USD
		const minorUsd = (raw: unknown): BalanceAmount | undefined =>
			typeof raw === "number" && Number.isFinite(raw) && raw >= 0
				? { amount: (raw / 100).toFixed(2), currency: "USD" }
				: undefined;
		const used = minorUsd(extraRaw.used_credits);
		const limit = minorUsd(extraRaw.monthly_limit);
		const remainingPercent = typeof extraRaw.utilization === "number" && Number.isFinite(extraRaw.utilization)
			? remainingFromUsed(extraRaw.utilization)
			: typeof extraRaw.used_credits === "number" && typeof extraRaw.monthly_limit === "number" && extraRaw.monthly_limit > 0
				? remainingFromUsed((extraRaw.used_credits / extraRaw.monthly_limit) * 100)
				: undefined;
		if (used || limit || remainingPercent !== undefined) {
			extra = {
				kind: "extra",
				...(used ? { used } : {}),
				...(limit ? { limit } : {}),
				...(remainingPercent !== undefined ? { remainingPercent } : {}),
			};
		}
	}
	return { windows, ...(extra === undefined ? {} : { extra }) };
}

async function probeAnthropicUsage(): Promise<QuotaUsage | null> {
	const credential = await configuredCredentialFor("anthropic");
	// 该端点只认订阅 OAuth 令牌；API key 走的是按量计费，没有这组窗口
	if (!credential?.oauth) return null;
	const payload = await fetchUsageJson(ANTHROPIC_USAGE_ENDPOINT, {
		headers: { Authorization: `Bearer ${credential.key}`, "anthropic-beta": ANTHROPIC_USAGE_BETA },
	});
	if (payload === undefined) return null;
	const parsed = parseAnthropicUsagePayload(payload);
	return parsed.windows.length === 0 ? null : { kind: "quota", ...parsed, probedAt: Date.now() };
}

// ---------- 余额制提供商（各家官方余额端点） ----------

/** 金额字段统一按「有限数字」校验后保留两位；其余一律视为无数据。 */
function amountOrUndefined(value: unknown, currency?: string): BalanceAmount | undefined {
	if (typeof value === "number" && Number.isFinite(value)) return { amount: value.toFixed(2), ...(currency === undefined ? {} : { currency }) };
	if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
		return { amount: Number(value).toFixed(2), ...(currency === undefined ? {} : { currency }) };
	}
	return undefined;
}

/** DeepSeek：GET /user/balance，金额是字符串，币种跟着账户（CNY 或 USD）。 */
export function parseDeepSeekBalancePayload(value: unknown): Omit<BalanceUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	const infos = Array.isArray(root?.balance_infos) ? root.balance_infos.map(asRecord).filter(Boolean) : [];
	const info = infos[0];
	if (!info) return { details: [] };
	const currency = typeof info.currency === "string" && info.currency.trim() ? info.currency.trim() : undefined;
	const details: BalanceUsage["details"] = [];
	const granted = amountOrUndefined(info.granted_balance, currency);
	if (granted) details.push({ key: "granted", ...granted });
	const toppedUp = amountOrUndefined(info.topped_up_balance, currency);
	if (toppedUp) details.push({ key: "toppedUp", ...toppedUp });
	const total = amountOrUndefined(info.total_balance, currency);
	return {
		...(total === undefined ? {} : { primary: total }),
		details,
		...(typeof root?.is_available === "boolean" ? { available: root.is_available } : {}),
	};
}

/** OpenRouter：GET /api/v1/key，额度以美元计；无上限的 key 没有 limit_remaining。 */
export function parseOpenRouterKeyPayload(value: unknown): Omit<BalanceUsage, "kind" | "probedAt"> {
	const data = asRecord(asRecord(value)?.data);
	if (!data) return { details: [] };
	const details: BalanceUsage["details"] = [];
	const limit = amountOrUndefined(data.limit, "USD");
	if (limit) details.push({ key: "limit", ...limit });
	const used = amountOrUndefined(data.usage, "USD");
	if (used) details.push({ key: "used", ...used });
	const periodEntries: Array<[BalanceSpendPeriod, unknown]> = [
		["daily", data.usage_daily],
		["weekly", data.usage_weekly],
		["monthly", data.usage_monthly],
	];
	const periodSpend = periodEntries
		.map(([period, raw]) => {
			const amt = amountOrUndefined(raw, "USD");
			return amt ? { period, ...amt } : null;
		})
		.filter((item): item is { period: BalanceSpendPeriod } & BalanceAmount => Boolean(item));
	const extra = {
		...(data.is_free_tier === true ? { isFreeTier: true } : {}),
		...(periodSpend.length > 0 ? { periodSpend } : {}),
	};
	const remaining = amountOrUndefined(data.limit_remaining, "USD");
	if (remaining) return { primary: remaining, details, ...extra };
	// 无上限时没有剩余额度可显示，退回累计已用
	return used ? { primaryKey: "used", primary: used, details, ...extra } : { details, ...extra };
}

/** Moonshot / Kimi：GET /v1/users/me/balance，国内站记 CNY、海外站记 USD，两者密钥不通用。 */
export function parseMoonshotBalancePayload(value: unknown, currency: string): Omit<BalanceUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	const data = asRecord(root?.data);
	if (!data || root?.status === false) return { details: [] };
	const details: BalanceUsage["details"] = [];
	const voucher = amountOrUndefined(data.voucher_balance, currency);
	if (voucher) details.push({ key: "voucher", ...voucher });
	const cash = amountOrUndefined(data.cash_balance, currency);
	if (cash) details.push({ key: "cash", ...cash });
	const available = amountOrUndefined(data.available_balance, currency);
	return { ...(available === undefined ? {} : { primary: available }), details };
}

const MOONSHOT_HOSTS: Record<string, { base: string; currency: string }> = {
	moonshotai: { base: "https://api.moonshot.ai", currency: "USD" },
	"moonshotai-cn": { base: "https://api.moonshot.cn", currency: "CNY" },
};

async function probeDeepSeekBalance(): Promise<BalanceUsage | null> {
	const credential = await configuredCredentialFor("deepseek");
	if (!credential) return null;
	const payload = await fetchUsageJson("https://api.deepseek.com/user/balance", {
		headers: { Authorization: `Bearer ${credential.key}` },
	});
	if (payload === undefined) return null;
	return { kind: "balance", ...parseDeepSeekBalancePayload(payload), probedAt: Date.now() };
}

async function probeOpenRouterBalance(): Promise<BalanceUsage | null> {
	const credential = await configuredCredentialFor("openrouter");
	if (!credential) return null;
	const payload = await fetchUsageJson("https://openrouter.ai/api/v1/key", {
		headers: { Authorization: `Bearer ${credential.key}` },
	});
	if (payload === undefined) return null;
	return { kind: "balance", ...parseOpenRouterKeyPayload(payload), probedAt: Date.now() };
}

async function probeMoonshotBalance(providerId: "moonshotai" | "moonshotai-cn"): Promise<BalanceUsage | null> {
	const credential = await configuredCredentialFor(providerId);
	if (!credential) return null;
	const host = MOONSHOT_HOSTS[providerId];
	const payload = await fetchUsageJson(`${host.base}/v1/users/me/balance`, {
		headers: { Authorization: `Bearer ${credential.key}` },
	});
	if (payload === undefined) return null;
	return { kind: "balance", ...parseMoonshotBalancePayload(payload, host.currency), probedAt: Date.now() };
}

// ---------- 订阅制订阅额度（Kimi Code / GitHub Copilot / OpenCode Go） ----------

/** 0-1 的 used_ratio 或 0-100 的已用百分比统一转成剩余百分比。 */
function remainingFromUsed(used: number): number {
	return Math.min(100, Math.max(0, Math.round(100 - used)));
}

/** 短周期在前；没有周期的窗口（Copilot 类别、rolling）排在最后。 */
function byWindowLength(left: QuotaWindow, right: QuotaWindow): number {
	return (left.limitWindowSeconds ?? Number.POSITIVE_INFINITY) - (right.limitWindowSeconds ?? Number.POSITIVE_INFINITY);
}

/**
 * Kimi Code：GET /coding/v1/usages。四个固定键给 used_ratio（0-1 的小数，与
 * Claude 的 0-100 口径不同）和 reset_time；月度总额度与月度代码额度周期相同，
 * 靠 variant 区分。
 */
export function parseKimiCodingUsagePayload(value: unknown): Omit<QuotaUsage, "kind" | "probedAt"> {
	const usages = asRecord(asRecord(value)?.usages);
	if (!usages) return { windows: [] };
	const pick = (key: string, seconds: number, variant?: string): QuotaWindow[] => {
		const entry = asRecord(usages[key]);
		if (!entry || typeof entry.used_ratio !== "number" || !Number.isFinite(entry.used_ratio)) return [];
		const resetAt = isoOrUndefined(entry.reset_time);
		return [{
			limitWindowSeconds: seconds,
			remainingPercent: remainingFromUsed(entry.used_ratio * 100),
			...(resetAt === undefined ? {} : { resetAt }),
			...(variant === undefined ? {} : { variant }),
		}];
	};
	const windows = [
		...pick("limit_5h", 5 * HOUR_SECONDS),
		...pick("limit_7d", WEEKLY_WINDOW_SECONDS),
		...pick("limit_month_total", MONTHLY_WINDOW_SECONDS),
		...pick("limit_month_code", MONTHLY_WINDOW_SECONDS, "code"),
	].sort(byWindowLength);
	return { windows };
}

/**
 * GitHub Copilot：GET /copilot_internal/user（VS Code 自己就用这条，未进官方
 * REST 文档）。quota_snapshots 按用途分档而不是按时间窗口，percent_remaining 是
 * 0-100 的剩余百分比；unlimited 的档位没有可跟踪的额度，跳过不占位置。
 */
export function parseCopilotUserPayload(value: unknown): Omit<QuotaUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	if (!root) return { windows: [] };
	const snapshots = asRecord(root.quota_snapshots);
	const plan = root.copilot_plan;
	const resetAt = isoOrUndefined(root.quota_reset_date);
	const names: Array<[string, string]> = [["premium_interactions", "premium"], ["chat", "chat"], ["completions", "completions"]];
	const windows = names.flatMap(([raw, name]): QuotaWindow[] => {
		const snapshot = asRecord(snapshots?.[raw]);
		if (!snapshot) return [];
		if (snapshot.has_quota === false || snapshot.unlimited === true) return [];
		if (typeof snapshot.percent_remaining !== "number" || !Number.isFinite(snapshot.percent_remaining)) return [];
		const limit = typeof snapshot.entitlement === "number" && Number.isFinite(snapshot.entitlement) && snapshot.entitlement > 0
			? snapshot.entitlement
			: undefined;
		const remRaw = typeof snapshot.quota_remaining === "number" && Number.isFinite(snapshot.quota_remaining)
			? snapshot.quota_remaining
			: typeof snapshot.remaining === "number" && Number.isFinite(snapshot.remaining)
				? snapshot.remaining
				: undefined;
		const remaining = remRaw !== undefined && remRaw >= 0 ? Math.round(remRaw) : undefined;
		const used = limit !== undefined && remaining !== undefined ? Math.max(0, limit - remaining) : undefined;
		return [{
			remainingPercent: Math.min(100, Math.max(0, Math.round(snapshot.percent_remaining))),
			...(resetAt === undefined ? {} : { resetAt }),
			name,
			...(limit === undefined ? {} : { limit }),
			...(remaining === undefined ? {} : { remaining }),
			...(used === undefined ? {} : { used }),
			...(snapshot.overage_permitted === true ? { overagePermitted: true } : {}),
		}];
	});
	return {
		...(typeof plan === "string" && plan.trim() ? { planType: plan.trim() } : {}),
		windows,
	};
}

/**
 * 智谱 / Z.AI Coding Plan：GET /api/monitor/usage/quota/limit。
 * unit=3 为小时窗（常用 5h），unit=6 为周窗，TIME_LIMIT 为工具/MCP 次数窗；
 * percentage 为已用百分比，nextResetTime 通常为毫秒时间戳。
 */
export function parseZaiQuotaPayload(value: unknown): Omit<QuotaUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	if (!root || root.success === false) return { windows: [] };
	const data = asRecord(root.data);
	if (!data) return { windows: [] };
	const plan = typeof data.level === "string" && data.level.trim() ? data.level.trim() : undefined;
	const rawLimits = Array.isArray(data.limits) ? data.limits.map(asRecord).filter(Boolean) : [];
	const windows: QuotaWindow[] = [];
	for (const entry of rawLimits) {
		if (!entry) continue;
		if (typeof entry.percentage !== "number" || !Number.isFinite(entry.percentage)) continue;
		const type = typeof entry.type === "string" ? entry.type : "";
		const unit = typeof entry.unit === "number" ? entry.unit : undefined;
		const count = typeof entry.number === "number" && Number.isFinite(entry.number) && entry.number > 0 ? entry.number : 1;
		let limitWindowSeconds: number | undefined;
		let name: string | undefined;
		if (type === "TIME_LIMIT") {
			name = "mcp";
		} else if (unit === 3) {
			limitWindowSeconds = count * HOUR_SECONDS;
		} else if (unit === 6) {
			limitWindowSeconds = count * WEEKLY_WINDOW_SECONDS;
		} else if (unit === 5) {
			limitWindowSeconds = count * MONTHLY_WINDOW_SECONDS;
		} else {
			continue;
		}
		let resetAt: string | undefined;
		if (typeof entry.nextResetTime === "number" && Number.isFinite(entry.nextResetTime) && entry.nextResetTime > 0) {
			const ms = entry.nextResetTime > 1_000_000_000_000 ? entry.nextResetTime : entry.nextResetTime * 1000;
			const dt = new Date(ms);
			if (Number.isFinite(dt.getTime())) resetAt = dt.toISOString();
		}
		const limit = typeof entry.usage === "number" && Number.isFinite(entry.usage) && entry.usage >= 0 ? entry.usage : undefined;
		const used = typeof entry.currentValue === "number" && Number.isFinite(entry.currentValue) && entry.currentValue >= 0 ? entry.currentValue : undefined;
		const remaining = typeof entry.remaining === "number" && Number.isFinite(entry.remaining) && entry.remaining >= 0 ? entry.remaining : undefined;
		windows.push({
			...(limitWindowSeconds === undefined ? {} : { limitWindowSeconds }),
			...(name === undefined ? {} : { name }),
			remainingPercent: remainingFromUsed(entry.percentage),
			...(resetAt === undefined ? {} : { resetAt }),
			...(limit === undefined ? {} : { limit }),
			...(used === undefined ? {} : { used }),
			...(remaining === undefined ? {} : { remaining }),
		});
	}
	windows.sort(byWindowLength);
	return { ...(plan === undefined ? {} : { planType: plan }), windows };
}

/** Vercel AI Gateway：GET /v1/credits，美元字符串形式的余额与累计已用。 */
export function parseVercelGatewayCreditsPayload(value: unknown): Omit<BalanceUsage, "kind" | "probedAt"> {
	const root = asRecord(value);
	if (!root) return { details: [] };
	const details: BalanceUsage["details"] = [];
	const used = amountOrUndefined(root.total_used, "USD");
	if (used) details.push({ key: "used", ...used });
	const balance = amountOrUndefined(root.balance, "USD");
	return { ...(balance === undefined ? {} : { primary: balance }), details };
}

/**
 * OpenCode Go：GET /zen/go/v1/usage。三个窗口的 percent 是「已用」百分比
 * （服务端字段名就是 usagePercent），剩余要反算。rolling 的周期服务端不返回，
 * 所以只给名字不给时长；weekly / monthly 按名字标注。
 */
export function parseOpencodeUsagePayload(value: unknown): Omit<QuotaUsage, "kind" | "probedAt"> {
	const usage = asRecord(asRecord(value)?.usage);
	if (!usage) return { windows: [] };
	const pick = (key: string, seconds?: number): QuotaWindow[] => {
		const entry = asRecord(usage[key]);
		if (!entry || typeof entry.percent !== "number" || !Number.isFinite(entry.percent)) return [];
		const resetAt = isoOrUndefined(entry.resetsAt);
		return [{
			...(seconds === undefined ? { name: key } : { limitWindowSeconds: seconds }),
			remainingPercent: remainingFromUsed(entry.percent),
			...(resetAt === undefined ? {} : { resetAt }),
		}];
	};
	const windows = [
		...pick("rolling"),
		...pick("weekly", WEEKLY_WINDOW_SECONDS),
		...pick("monthly", MONTHLY_WINDOW_SECONDS),
	].sort(byWindowLength);
	return { windows };
}

async function probeKimiCodingUsage(): Promise<QuotaUsage | null> {
	const credential = await configuredCredentialFor("kimi-coding");
	if (!credential) return null;
	const payload = await fetchUsageJson("https://api.kimi.com/coding/v1/usages", {
		headers: { Authorization: `Bearer ${credential.key}`, Accept: "application/json" },
	});
	if (payload === undefined) return null;
	const parsed = parseKimiCodingUsagePayload(payload);
	return parsed.windows.length === 0 ? null : { kind: "quota", ...parsed, probedAt: Date.now() };
}

async function probeCopilotUsage(): Promise<QuotaUsage | null> {
	const credential = await configuredCredentialFor("github-copilot");
	if (!credential?.oauth) return null;
	// 凭据本身就是 Copilot 令牌（tid=...），直接可用于这个内部端点
	const payload = await fetchUsageJson("https://api.github.com/copilot_internal/user", {
		headers: { Authorization: `Bearer ${credential.key}`, Accept: "application/json" },
	});
	if (payload === undefined) return null;
	const parsed = parseCopilotUserPayload(payload);
	return parsed.windows.length === 0 && parsed.planType === undefined ? null : { kind: "quota", ...parsed, probedAt: Date.now() };
}

async function probeVercelGatewayBalance(): Promise<BalanceUsage | null> {
	const credential = await configuredCredentialFor("vercel-ai-gateway");
	if (!credential) return null;
	const payload = await fetchUsageJson("https://ai-gateway.vercel.sh/v1/credits", {
		headers: { Authorization: `Bearer ${credential.key}` },
	});
	if (payload === undefined) return null;
	return { kind: "balance", ...parseVercelGatewayCreditsPayload(payload), probedAt: Date.now() };
}

async function probeOpencodeUsage(): Promise<QuotaUsage | null> {
	const credential = await configuredCredentialFor("opencode-go");
	if (!credential) return null;
	const payload = await fetchUsageJson("https://opencode.ai/zen/go/v1/usage", {
		headers: { Authorization: `Bearer ${credential.key}`, Accept: "application/json" },
	});
	if (payload === undefined) return null;
	const parsed = parseOpencodeUsagePayload(payload);
	return parsed.windows.length === 0 ? null : { kind: "quota", ...parsed, probedAt: Date.now() };
}

const ZAI_DEFAULT_ORIGINS: Record<"zai" | "zai-coding-cn", string> = {
	zai: "https://api.z.ai",
	"zai-coding-cn": "https://open.bigmodel.cn",
};
const ZAI_OFFICIAL_ORIGINS = new Set<string>(Object.values(ZAI_DEFAULT_ORIGINS));

async function isSafeUsageOrigin(parsed: URL): Promise<boolean> {
	if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
	if (ZAI_OFFICIAL_ORIGINS.has(parsed.origin)) return true;
	if (process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY === "1") return true;
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	const literalFamily = isIP(host);
	if (literalFamily) return isPublicModelDiscoveryAddress(host);
	try {
		const addresses = await dns.lookup(host, { all: true });
		return addresses.length > 0 && addresses.every(({ address }) => isPublicModelDiscoveryAddress(address));
	} catch {
		return false;
	}
}

async function probeZaiUsage(providerId: "zai" | "zai-coding-cn"): Promise<QuotaUsage | null> {
	const credential = await configuredCredentialFor(providerId);
	if (!credential) return null;
	let origin = ZAI_DEFAULT_ORIGINS[providerId];
	if (credential.baseUrl) {
		try {
			const parsed = new URL(credential.baseUrl);
			if (!(await isSafeUsageOrigin(parsed))) return null;
			origin = parsed.origin;
		} catch {
			return null;
		}
	}
	const payload = await fetchUsageJson(`${origin}/api/monitor/usage/quota/limit`, {
		// BigModel / Z.AI monitor 接口接收原始 Coding Plan key
		headers: { Authorization: credential.key, Accept: "application/json" },
		redirect: "error",
	});
	if (payload === undefined) return null;
	const parsed = parseZaiQuotaPayload(payload);
	return parsed.windows.length === 0 && parsed.planType === undefined
		? null
		: { kind: "quota", ...parsed, probedAt: Date.now() };
}

async function probeXaiUsage(): Promise<XaiUsage | null> {
	const credential = await configuredCredentialFor("xai");
	if (!credential) return null;
	const key = credential.key;
	let model = "";
	try {
		const rt = await getModelRuntime();
		const models = rt.getModels("xai") as any[];
		// 限额是按模型计算的：挑最新主力文本模型（grok-4.6 > 4.5 > 4.3），
		// 排除 imagine（不走对话接口）与 multi-agent（需 beta）
		const usable = models
			.map((m) => String(m.id))
			.filter((id) => !id.includes("imagine") && !id.includes("multi-agent"));
		model = ["grok-4.6", "grok-4.5", "grok-4.3"].find((want) => usable.some((id) => id === want || id.startsWith(`${want}-`))) ?? usable[0] ?? "";
	} catch {
		return null;
	}
	if (!model) return null;
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 20_000);
	try {
		const response = await fetch("https://api.x.ai/v1/chat/completions", {
			method: "POST",
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
			signal: controller.signal,
		});
		void response.body?.cancel().catch(() => {});
		const get = (name: string) => Number(response.headers.get(name) ?? NaN);
		const requestLimit = get("x-ratelimit-limit-requests");
		const requestRemaining = get("x-ratelimit-remaining-requests");
		const tokenLimit = get("x-ratelimit-limit-tokens");
		const tokenRemaining = get("x-ratelimit-remaining-tokens");
		if (![requestLimit, requestRemaining, tokenLimit, tokenRemaining].every(Number.isFinite)) return null;
		return { kind: "xai", model, requestLimit, requestRemaining, tokenLimit, tokenRemaining, probedAt: Date.now() };
	} catch {
		return null;
	} finally {
		clearTimeout(timeout);
	}
}

// ---------- OAuth 订阅登录（Claude/Codex/Copilot 等） ----------

interface PendingLogin {
	providerId: string;
	controller: AbortController;
	timeout: ReturnType<typeof setTimeout> | null;
	prompt: AuthPrompt | null;
	resolver: ((value: string) => void) | null;
	rejecter: ((err: Error) => void) | null;
	notifyLog: string[];
	done: boolean;
	error?: string;
	finishedAt?: number;
}

const pendingLogins = new Map<string, PendingLogin>();
const LOGIN_TIMEOUT_MS = 10 * 60_000;

/** 清理已完成且超过 10 分钟的登录条目，避免长期运行内存缓慢增长。 */
function purgeFinishedLogins(): void {
	const now = Date.now();
	for (const [id, pl] of pendingLogins) {
		if (pl.done && pl.finishedAt !== undefined && now - pl.finishedAt > 10 * 60_000) pendingLogins.delete(id);
	}
}

function isActiveLogin(pl: PendingLogin): boolean {
	return pendingLogins.get(pl.providerId) === pl && !pl.done && !pl.controller.signal.aborted;
}

function assertActiveLogin(pl: PendingLogin): void {
	pl.controller.signal.throwIfAborted();
	if (!isActiveLogin(pl)) throw new Error("canceled");
}

function finishLogin(pl: PendingLogin, error?: unknown): boolean {
	// Late completions/callbacks must never revive a canceled or replaced job.
	if (pendingLogins.get(pl.providerId) !== pl || pl.done) return false;
	pl.done = true;
	if (error !== undefined) pl.error = error instanceof Error ? error.message : String(error);
	pl.finishedAt = Date.now();
	if (pl.timeout) clearTimeout(pl.timeout);
	pl.timeout = null;
	pl.rejecter?.(error instanceof Error ? error : new Error(pl.error ?? "login finished"));
	pl.prompt = null;
	pl.resolver = null;
	pl.rejecter = null;
	return true;
}

function abortLogin(pl: PendingLogin, error: Error): void {
	finishLogin(pl, error);
	// Public SDK contract: abort both the device-code flow and its queued credential write.
	pl.controller.abort(error);
}

function createPendingLogin(providerId: string): PendingLogin {
	purgeFinishedLogins();
	const previous = pendingLogins.get(providerId);
	if (previous && !previous.done) abortLogin(previous, new Error("canceled"));
	const pl: PendingLogin = {
		providerId, controller: new AbortController(), timeout: null,
		prompt: null, resolver: null, rejecter: null, notifyLog: [], done: false,
	};
	pendingLogins.set(providerId, pl);
	pl.timeout = setTimeout(() => abortLogin(pl, new Error("login timed out")), LOGIN_TIMEOUT_MS);
	pl.timeout.unref?.();
	return pl;
}

async function getLoginRuntime(pl: PendingLogin): Promise<ModelRuntime> {
	try {
		const rt = await getModelRuntime();
		assertActiveLogin(pl);
		return rt;
	} catch (error) {
		finishLogin(pl, error);
		throw error;
	}
}

function promptForLogin(pl: PendingLogin, prompt: AuthPrompt): Promise<string> {
	assertActiveLogin(pl);
	const signal = prompt.signal ? AbortSignal.any([pl.controller.signal, prompt.signal]) : pl.controller.signal;
	signal.throwIfAborted();
	pl.rejecter?.(new Error("prompt replaced"));
	return new Promise<string>((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			signal.removeEventListener("abort", onAbort);
			if (pl.resolver === answer) {
				pl.prompt = null;
				pl.resolver = null;
				pl.rejecter = null;
			}
		};
		const answer = (value: string) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(value);
		};
		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(error);
		};
		const onAbort = () => fail(signal.reason instanceof Error ? signal.reason : new Error("canceled"));
		pl.prompt = prompt;
		pl.resolver = answer;
		pl.rejecter = fail;
		signal.addEventListener("abort", onAbort, { once: true });
		if (signal.aborted) onAbort();
	});
}

async function runLogin(pl: PendingLogin, rt: ModelRuntime, type: AuthType, apiKey?: string): Promise<void> {
	let firstTextAnswered = false;
	const interaction: AuthInteraction = {
		signal: pl.controller.signal,
		prompt: async (prompt) => {
			assertActiveLogin(pl);
			prompt.signal?.throwIfAborted();
			if (apiKey !== undefined && !firstTextAnswered && prompt.type !== "select") {
				firstTextAnswered = true;
				return apiKey;
			}
			return promptForLogin(pl, prompt);
		},
		notify: (event) => {
			if (!isActiveLogin(pl)) return;
			pl.notifyLog.push(typeof event === "string" ? event : JSON.stringify(event));
			if (pl.notifyLog.length > 20) pl.notifyLog.shift();
		},
	};
	try {
		assertActiveLogin(pl);
		await rt.login(pl.providerId, type, interaction);
		assertActiveLogin(pl);
		await syncModelsAfterChange();
		finishLogin(pl);
	} catch (error) {
		finishLogin(pl, error);
		throw error;
	}
}

/** 启动 OAuth 登录（后台运行，交互经 pendingLogin 桥接到浏览器轮询） */
export async function startLogin(providerId: string): Promise<void> {
	const pl = createPendingLogin(providerId);
	const rt = await getLoginRuntime(pl);
	void runLogin(pl, rt, "oauth").catch(() => undefined); // terminal errors are exposed by loginState
}

export function loginState(providerId: string): {
	prompt: { type: string; message: string; placeholder?: string; options?: Array<{ label: string; value: string }> } | null;
	notifyLog: string[];
	done: boolean;
	error?: string;
} {
	purgeFinishedLogins();
	const pl = pendingLogins.get(providerId);
	if (!pl) return { prompt: null, notifyLog: [], done: true, error: "Login session expired or was not started; start authentication again." };
	return {
		prompt: pl.prompt
			? {
					type: pl.prompt.type,
					message: pl.prompt.message,
					placeholder: "placeholder" in pl.prompt ? pl.prompt.placeholder : undefined,
					// select 型提示：answerLogin 回传 SDK 的选项 id，而不是 label。
					options: pl.prompt.type === "select"
						? pl.prompt.options.map((option) => ({ label: option.label, value: option.id }))
						: undefined,
				}
			: null,
		notifyLog: [...pl.notifyLog],
		done: pl.done,
		error: pl.error,
	};
}

export function answerLogin(providerId: string, text: string): boolean {
	const pl = pendingLogins.get(providerId);
	if (!pl || !isActiveLogin(pl) || !pl.resolver) return false;
	pl.resolver(text);
	return true;
}

export function cancelLogin(providerId: string): boolean {
	purgeFinishedLogins();
	const pl = pendingLogins.get(providerId);
	if (!pl) return false;
	if (!pl.done) abortLogin(pl, new Error("canceled"));
	return true;
}

// ---------- 自定义 provider（~/.pi/agent/models.json） ----------

function modelsJsonPath(): string {
	return path.join(getAgentDir(), "models.json");
}

interface CustomProvidersFile extends Record<string, unknown> {
	providers: Record<string, Record<string, unknown>>;
}

export class CustomProvidersValidationError extends Error {}
export class CustomProvidersConflictError extends Error {
	constructor() {
		super("models.json 已被修改，请重新加载后再保存");
	}
}

function parseCustomProviders(content: string): CustomProvidersFile {
	const errors: ParseError[] = [];
	const tree = parseTree(content.replace(/^\uFEFF/, ""), errors, { allowTrailingComma: true, allowEmptyContent: false });
	if (errors.length || !tree) {
		const first = errors[0];
		// Do not include a source excerpt: it may contain an API key.
		throw new CustomProvidersValidationError(`models.json JSONC 无效${first ? ` (${printParseErrorCode(first.error)}, offset ${first.offset})` : ""}`);
	}
	// getNodeValue uses null-prototype objects, so keys such as __proto__ round-trip as data.
	const parsed: unknown = getNodeValue(tree);
	if (!isRecord(parsed) || !isRecord(parsed.providers)) {
		throw new CustomProvidersValidationError('models.json 顶层必须是 { "providers": { ... } }');
	}
	for (const [id, provider] of Object.entries(parsed.providers)) {
		if (!isRecord(provider)) throw new CustomProvidersValidationError(`provider "${id}" 必须是对象`);
	}
	return parsed as CustomProvidersFile;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSecretProviderHeader(name: string, value: unknown): boolean {
	return /auth|cookie|token|key|secret|credential|password|passwd/i.test(name)
		|| (typeof value === "string" && (value.startsWith("!") || /^\s*(?:Bearer|Basic|Digest)\s+\S/i.test(value)));
}

function modelHeaderOwners(provider: Record<string, unknown>): Map<string, Record<string, unknown>> {
	const owners = new Map<string, Record<string, unknown>>([["provider", provider]]);
	const counts = new Map<string, number>();
	for (const model of Array.isArray(provider.models) ? provider.models : []) {
		if (isRecord(model) && typeof model.id === "string") {
			const index = counts.get(model.id) ?? 0; counts.set(model.id, index + 1);
			owners.set(`model:${model.id}:${index}`, model);
		}
	}
	for (const [id, override] of Object.entries(isRecord(provider.modelOverrides) ? provider.modelOverrides : {})) {
		if (isRecord(override)) owners.set(`override:${id}`, override);
	}
	return owners;
}

export function redactCustomProviderSecrets(content: string): { content: string; secretProviderIds: string[]; secretHeaderKeys?: Record<string, string[]> } {
	const parsed = parseCustomProviders(content);
	const secretProviderIds: string[] = [];
	const secretHeaderKeys: Record<string, string[]> = {};
	for (const [id, provider] of Object.entries(parsed.providers)) {
		let secret = false;
		if (Object.prototype.hasOwnProperty.call(provider, "apiKey")) { delete provider.apiKey; secret = true; }
		const providerSecretHeaders: string[] = [];
		for (const [ownerKey, owner] of modelHeaderOwners(provider)) {
			if (!isRecord(owner.headers)) continue;
			const headers = { ...owner.headers };
			for (const [name, value] of Object.entries(headers)) {
				if (isSecretProviderHeader(name, value)) {
					delete headers[name];
					secret = true;
					if (ownerKey === "provider") providerSecretHeaders.push(name);
				}
			}
			owner.headers = headers;
		}
		if (providerSecretHeaders.length > 0) {
			Object.defineProperty(secretHeaderKeys, id, { value: providerSecretHeaders, enumerable: true, configurable: true, writable: true });
		}
		if (secret) secretProviderIds.push(id);
	}
	return {
		content: JSON.stringify(parsed, null, 2),
		secretProviderIds,
		...(Object.keys(secretHeaderKeys).length > 0 ? { secretHeaderKeys } : {}),
	};
}

function mergeCustomProviderApiKeys(parsed: CustomProvidersFile, previous: CustomProvidersFile): void {
	for (const [id, provider] of Object.entries(parsed.providers)) {
		const previousProvider = previous.providers[id];
		const previousOwners = modelHeaderOwners(previousProvider ?? {});
		for (const [key, owner] of modelHeaderOwners(provider)) {
			const previousHeaders = previousOwners.get(key)?.headers;
			if (owner.headers === null) { delete owner.headers; continue; }
			const rawOwnerHeaders = isRecord(owner.headers) ? owner.headers : undefined;
			const headers: Record<string, unknown> = {};
			if (rawOwnerHeaders) {
				for (const [name, value] of Object.entries(rawOwnerHeaders)) {
					if (value !== null) {
						Object.defineProperty(headers, name, { value, enumerable: true, configurable: true, writable: true });
					}
				}
			}
			if (isRecord(previousHeaders)) {
				for (const [name, value] of Object.entries(previousHeaders)) {
					const explicitlymentioned = rawOwnerHeaders !== undefined && Object.prototype.hasOwnProperty.call(rawOwnerHeaders, name);
					if (!explicitlymentioned && headers[name] === undefined && isSecretProviderHeader(name, value)) {
						Object.defineProperty(headers, name, { value, enumerable: true, configurable: true, writable: true });
					}
				}
			}
			if (Object.keys(headers).length > 0) owner.headers = headers;
			else if (rawOwnerHeaders !== undefined) delete owner.headers;
		}
		// 字段缺失（包括 JSON.stringify 省略的 undefined）保留旧密钥；只有显式 null 删除。
		if (provider.apiKey === null) {
			delete provider.apiKey;
		} else if (provider.apiKey === undefined) {
			if (previousProvider && Object.prototype.hasOwnProperty.call(previousProvider, "apiKey")) {
				provider.apiKey = previousProvider.apiKey;
			}
		}
	}
}

/** 本地/回环地址的无鉴权网关（Ollama 等）：SDK 设计上必须给 apiKey 才算「已配置」；占位值 "unused" 是官方认可模式 */
function applyLocalPlaceholderKeys(parsed: CustomProvidersFile): void {
	for (const provider of Object.values(parsed.providers)) {
		if (provider.apiKey === undefined && typeof provider.baseUrl === "string"
			&& /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(provider.baseUrl.trim())) {
			provider.apiKey = "unused";
		}
	}
}

export function preserveCustomProviderApiKeys(content: string, previousContent: string): string {
	const parsed = parseCustomProviders(content);
	mergeCustomProviderApiKeys(parsed, parseCustomProviders(previousContent));
	return JSON.stringify(parsed, null, 2);
}

async function readCustomProvidersSnapshot(file: string): Promise<{ content: string | undefined; revision: string }> {
	try {
		const content = await fs.readFile(file, "utf8");
		return { content, revision: createHash("sha256").update(content).digest("hex") };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return { content: undefined, revision: "missing" };
	}
}

export async function readCustomProviders(): Promise<{ content: string; exists: boolean; secretProviderIds: string[]; secretHeaderKeys?: Record<string, string[]>; revision: string }> {
	const snapshot = await readCustomProvidersSnapshot(modelsJsonPath());
	return {
		...redactCustomProviderSecrets(snapshot.content ?? '{"providers":{}}'),
		exists: snapshot.content !== undefined,
		revision: snapshot.revision,
	};
}

let capabilityCatalog: Promise<OfficialModelCapabilities[]> | null = null;
type CapabilityResolution = { customProviders: Awaited<ReturnType<typeof readCustomProviders>>; filled: number };
const capabilityJobs = new Map<string, { at: number; value: Promise<CapabilityResolution> }>();

/** Try the configured /models endpoint, then the exact-version official catalog, before asking the user.
 * No generation probes, private-network bypass, OAuth refresh or !credential/header execution. */
export async function resolveCustomModelCapabilities(revision: string): Promise<CapabilityResolution> {
	const file = modelsJsonPath();
	const snapshot = await readCustomProvidersSnapshot(file);
	if (snapshot.revision !== revision) throw new CustomProvidersConflictError();
	const key = `${file}:${revision}:${modelFilesFingerprint(getAgentDir())}`;
	const cached = capabilityJobs.get(key);
	if (cached && Date.now() - cached.at < 60_000) return cached.value;
	const value = (async (): Promise<CapabilityResolution> => {
		const config = parseCustomProviders(snapshot.content ?? '{"providers":{}}');
		const gaps = customModelGaps(config.providers);
		if (!gaps.length) return { customProviders: await readCustomProviders(), filled: 0 };
		const officialCatalog = capabilityCatalog ??= ModelRuntime.create({ modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
			credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
		}).then((runtime) => [...runtime.getModels()]).catch((error) => { capabilityCatalog = null; throw error; });
		const catalog = await officialCatalog;
		const reported = new Map<string, DiscoveredModel[]>();
		const deadline = AbortSignal.timeout(8_000);
		const ids = [...new Set(gaps.map((gap) => gap.provider))].slice(0, 32);
		let auth: Record<string, unknown> | null = null;
		try { auth = await readJsonObjectFresh(path.join(getAgentDir(), "auth.json")); } catch { /* fail closed */ }
		const command = (value: unknown) => typeof value === "string" && value.trimStart().startsWith("!");
		const offline = /^(1|true|yes)$/i.test(process.env.PI_OFFLINE ?? "");
		// Four bounded workers share one deadline, so many unreachable gateways never delay the UI indefinitely.
		await Promise.all(Array.from({ length: Math.min(ids.length, 4) }, async () => {
			while (ids.length && !deadline.aborted && !offline) {
				const id = ids.shift()!;
				const provider = config.providers[id];
				const credential = auth?.[id] ?? (isRecord(auth?.providers) ? auth.providers[id] : undefined);
				if (!auth || (isRecord(credential) && credential.type === "oauth") || id === "openai-codex") continue;
				const declarations = [provider, ...(Array.isArray(provider.models) ? provider.models : []),
					...Object.values(isRecord(provider.modelOverrides) ? provider.modelOverrides : {})];
				if (command(isRecord(credential) ? credential.key : undefined) || declarations.some((entry) => isRecord(entry) &&
					(command(entry.apiKey) || Object.values(isRecord(entry.headers) ? entry.headers : {}).some(command)))) continue;
				if (typeof provider.baseUrl !== "string" || !provider.baseUrl.trim()) continue;
				try {
					const runtime = await getModelRuntime();
					if (runtime.getRegisteredProviderIds().includes(id) || !runtime.hasConfiguredAuth(id)) continue;
					// Don't run a stale discovery after a concurrent credential/config edit.
					if ((await readCustomProvidersSnapshot(file)).revision !== revision) continue;
					reported.set(id, await discoverModels({ providerId: id, baseUrl: provider.baseUrl,
						api: typeof provider.api === "string" ? provider.api : runtime.getModels(id)[0]?.api,
						signal: deadline, background: true }));
				} catch { /* inaccessible/missing metadata: use official data, then leave genuine gaps */ }
			}
		}));
		const result = inferModelCapabilities(config.providers, reported, catalog);
		if (result.filled) await writeCustomProviders(JSON.stringify({ ...config, providers: result.providers }), revision);
		else if ((await readCustomProvidersSnapshot(file)).revision !== revision) throw new CustomProvidersConflictError();
		return { customProviders: await readCustomProviders(), filled: result.filled };
	})();
	capabilityJobs.set(key, { at: Date.now(), value });
	while (capabilityJobs.size > 32) capabilityJobs.delete(capabilityJobs.keys().next().value!);
	try { return await value; } catch (error) { capabilityJobs.delete(key); throw error; }
}

function validateTokenLimits(parsed: CustomProvidersFile): void {
	for (const [id, provider] of Object.entries(parsed.providers)) {
		if (!id.trim()) throw new CustomProvidersValidationError("provider ID 必须是非空字符串");
		const models = Array.isArray(provider.models) ? provider.models : [];
		const overrides = isRecord(provider.modelOverrides) ? Object.values(provider.modelOverrides) : [];
		for (const model of [...models, ...overrides]) {
			if (!isRecord(model)) continue; // Full structural validation is delegated to the SDK below.
			for (const field of ["contextWindow", "maxTokens"] as const) {
				if (model[field] === undefined) continue;
				if (typeof model[field] !== "number" || !Number.isSafeInteger(model[field]) || model[field] <= 0) {
					throw new CustomProvidersValidationError(`provider "${id}" 的 ${field} 必须是正整数`);
				}
			}
		}
	}
}

async function validateStagedCustomProviders(file: string): Promise<void> {
	// Only the public SDK schema/composition contract. No auth files, network, commands,
	// model refresh, or extension/resource loading participate in configuration validation.
	const runtime = await ModelRuntime.create({
		modelsPath: file,
		credentials: new InMemoryCredentialStore(),
		modelsStore: new InMemoryModelsStore(),
		allowModelNetwork: false,
		refreshOnCreate: false,
	});
	const error = runtime.getError();
	if (error) throw new CustomProvidersValidationError(error);
}

/**
 * 校验后原子替换 models.json（调用方已持两把锁）：现有文件先过一遍 SDK 校验（坏文件不能当空文件覆盖），
 * 新内容校验通过、且期间没被别的程序改过才落盘。
 */
async function replaceCustomProvidersFile(
	file: string,
	previous: { content: string | undefined; revision: string },
	next: CustomProvidersFile,
	prepare?: (old: CustomProvidersFile) => void,
): Promise<void> {
	const old = parseCustomProviders(previous.content ?? '{"providers":{}}');
	const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
	try {
		if (previous.content !== undefined) {
			await fs.writeFile(temporary, JSON.stringify(old, null, 2), { encoding: "utf8", flag: "wx", mode: 0o600 });
			// A damaged existing config is never treated as an empty/missing file.
			await validateStagedCustomProviders(temporary);
		}
		prepare?.(old);
		validateTokenLimits(next);
		const output = previous.content === undefined ? JSON.stringify(next, null, 2) : preserveJsoncLayout(previous.content, old, next);
		await fs.writeFile(temporary, output, {
			encoding: "utf8", flag: previous.content === undefined ? "wx" : "w", mode: 0o600,
		});
		await validateStagedCustomProviders(temporary);
		// Also detect non-cooperating writers that changed the file during validation.
		await replaceFileAtomically(temporary, file, async () => {
			if ((await readCustomProvidersSnapshot(file)).revision !== previous.revision) throw new CustomProvidersConflictError();
		});
	} finally {
		await fs.rm(temporary, { force: true }).catch(() => undefined);
	}
}

/** Apply changed leaves to the original JSONC so unrelated comments/BOM survive a form save. */
function preserveJsoncLayout(original: string, before: unknown, after: unknown): string {
	const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
	let content = original.replace(/^\uFEFF/, "");
	const patch = (pathParts: Array<string | number>, value: unknown) => { content = applyEdits(content, modify(content, pathParts, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: original.includes("\r\n") ? "\r\n" : "\n" } })); };
	const walk = (oldValue: unknown, value: unknown, pathParts: Array<string | number>) => {
		if (JSON.stringify(oldValue) === JSON.stringify(value)) return;
		if (isRecord(oldValue) && isRecord(value)) {
			for (const key of Object.keys(oldValue)) if (!Object.prototype.hasOwnProperty.call(value, key)) patch([...pathParts, key], undefined);
			for (const [key, child] of Object.entries(value)) walk(oldValue[key], child, [...pathParts, key]);
		} else if (Array.isArray(oldValue) && Array.isArray(value) && oldValue.length === value.length) value.forEach((child, index) => walk(oldValue[index], child, [...pathParts, index]));
		else patch(pathParts, value);
	};
	walk(before, after, []);
	return bom + content;
}

export async function writeCustomProviders(content: string, revision?: string): Promise<void> {
	const file = modelsJsonPath();
	await withSettingsWriteLock(file, () => withExternalSettingsLock(file, async () => {
		const previous = await readCustomProvidersSnapshot(file);
		// Compare before parsing or restoring secrets; stale clients must reload, not overwrite.
		if (revision !== undefined && revision !== previous.revision) throw new CustomProvidersConflictError();
		const parsed = parseCustomProviders(content);
		await replaceCustomProvidersFile(file, previous, parsed, (old) => {
			mergeCustomProviderApiKeys(parsed, old);
			// 本地网关无 key 也得给占位值，否则 SDK 判定「未配置」→ 发消息报 No API key
			applyLocalPlaceholderKeys(parsed);
		});
	}));
	await syncModelsAfterChange();
}

export interface ContextWindowInfo {
	/** 当前生效的值（已套用 models.json） */
	contextWindow: number;
	/** pi 内置目录里的原值；不在内置目录里的模型（自定义、远程目录、扩展补的）为 null */
	builtin: number | null;
}

async function contextWindowOf(providerId: string, modelId: string): Promise<ContextWindowInfo> {
	const model = (await getModelRuntime()).getModel(providerId, modelId) as { contextWindow?: unknown } | undefined;
	if (!model) throw new CustomProvidersValidationError(`找不到模型：${providerId}/${modelId}`);
	const builtin = (await getBuiltInCatalog()).get(providerId)?.get(modelId);
	return { contextWindow: Number(model.contextWindow) || 0, builtin: builtin || null };
}

/** 上下文圆环「修改窗口」用：当前值，加内置目录原值给用户对照（只对照，不替用户决定） */
export async function contextWindowInfo(providerId: string, modelId: string): Promise<ContextWindowInfo> {
	await refreshModelRuntimeIfFilesChanged();
	return contextWindowOf(providerId, modelId);
}

/**
 * 只改一个模型的上下文窗口（写在 pi 实际取值的那一层，见 withContextWindow），与设置页共用校验和原子替换。
 * 不重载会话资源：刷新共享目录后，只给正在用这个模型的会话换上新模型对象并推一次用量，圆环当场更新。
 */
export async function setModelContextWindow(providerId: string, modelId: string, contextWindow: number): Promise<ContextWindowInfo> {
	if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) throw new CustomProvidersValidationError("contextWindow 必须是正整数");
	// 只给目录里有的模型写：未知 provider / ID 不落进配置
	await contextWindowOf(providerId, modelId);
	const file = modelsJsonPath();
	await withSettingsWriteLock(file, () => withExternalSettingsLock(file, async () => {
		const previous = await readCustomProvidersSnapshot(file);
		const parsed = parseCustomProviders(previous.content ?? '{"providers":{}}');
		const providers = withContextWindow(parsed.providers, providerId, modelId, contextWindow) as CustomProvidersFile["providers"];
		await replaceCustomProvidersFile(file, previous, { ...parsed, providers });
	}));
	await refreshModelRuntime();
	invalidateModelList();
	refreshSessionModels(providerId, modelId);
	return contextWindowOf(providerId, modelId);
}

export interface ThinkingLevelMapInfo {
	providerId: string;
	modelId: string;
	thinkingLevelMap: Record<string, string | null>;
	/** 写入后 pi 实际支持的档位（getSupportedThinkingLevels 对合并后模型的输出） */
	thinkingLevels: string[];
}

/**
 * 思考档位探测：对该 provider 已配置的端点逐档发最小请求（接受性枚举 + 行为采样 + 多上游指纹），
 * 只出报告和建议，写入由 setModelThinkingLevelMap 单独走。只支持 openai-completions：
 * 其他协议（responses / anthropic / google…）的档位参数形状不同，探测结论没有意义。
 */
export async function thinkingProbe(providerId: string, modelId: string): Promise<ThinkingProbeReport> {
	await refreshModelRuntimeIfFilesChanged();
	const rt = await getModelRuntime();
	const provider = rt.getProvider(providerId);
	if (!provider) throw new CustomProvidersValidationError(`未知 provider：${providerId}`);
	const model = rt.getModel(providerId, modelId) as { id?: string; api?: string; baseUrl?: string } | undefined;
	if (!model) throw new CustomProvidersValidationError(`未知模型：${providerId}/${modelId}`);
	if (String(model.api ?? "") !== "openai-completions") throw new CustomProvidersValidationError("档位探测目前只支持 OpenAI 兼容（openai-completions）端点");
	const credential = await configuredCredentialFor(providerId);
	if (!credential) throw new CustomProvidersValidationError("该 provider 还没有可用凭证；先保存 API key 再探测");
	const baseUrl = String((typeof model.baseUrl === "string" && model.baseUrl.trim() ? model.baseUrl : provider.baseUrl) ?? "").trim();
	if (!/^https?:\/\//.test(baseUrl)) throw new CustomProvidersValidationError("该 provider 没有 API 地址，无法探测");
	const base = new URL(baseUrl);
	if (base.username || base.password) throw new CustomProvidersValidationError("API 地址不能包含用户名或密码");
	// 与 discoverModels 同一条凭证规则：Bearer 密钥（"unused" + 自带头时除外）+ 凭证附带的请求头
	const headers: Record<string, string> = { ...(credential.headers ?? {}) };
	const hasHeader = (target: string) => Object.keys(headers).some((name) => name.toLowerCase() === target);
	if (credential.key && !(credential.key === "unused" && (hasHeader("authorization") || hasHeader("x-api-key"))) && !hasHeader("authorization")) {
		headers.Authorization = `Bearer ${credential.key}`;
	}
	return probeThinkingLevels({ baseUrl, modelId: String(model.id ?? modelId), headers, fetchImpl: async (input, init) => {
		const endpoint = new URL(String(input));
		if (endpoint.origin !== base.origin) throw new CustomProvidersValidationError("探测地址不属于该 provider");
		const signal = init?.signal ?? AbortSignal.timeout(30_000);
		return requestModelCatalog(endpoint, Object.fromEntries(new Headers(init?.headers)), signal, false, String(init?.body ?? ""));
	} });
}

/**
 * 只改一个模型的 thinkingLevelMap（与 setModelContextWindow 同一条写入路径：原子替换 + revision 冲突检测）。
 * 值已在 route 层用 validateThinkingLevelMap 校验过；这里再校一次，防止其他调用方绕过。
 */
export async function setModelThinkingLevelMap(providerId: string, modelId: string, map: Record<string, string | null>): Promise<ThinkingLevelMapInfo> {
	const normalized = validateThinkingLevelMap(map);
	if (!normalized) throw new CustomProvidersValidationError("thinkingLevelMap 的键必须是 pi 档位，值必须是非空字符串或 null");
	await refreshModelRuntimeIfFilesChanged();
	const rt = await getModelRuntime();
	if (!rt.getModel(providerId, modelId)) throw new CustomProvidersValidationError(`未知模型：${providerId}/${modelId}`);
	const file = modelsJsonPath();
	await withSettingsWriteLock(file, () => withExternalSettingsLock(file, async () => {
		const previous = await readCustomProvidersSnapshot(file);
		const parsed = parseCustomProviders(previous.content ?? '{"providers":{}}');
		const providers = withThinkingLevelMap(parsed.providers, providerId, modelId, normalized) as CustomProvidersFile["providers"];
		await replaceCustomProvidersFile(file, previous, { ...parsed, providers });
	}));
	await refreshModelRuntime();
	invalidateModelList();
	refreshSessionModels(providerId, modelId);
	const after = (await getModelRuntime()).getModel(providerId, modelId);
	return { providerId, modelId, thinkingLevelMap: normalized, thinkingLevels: [...getSupportedThinkingLevels(after as any)] };
}
