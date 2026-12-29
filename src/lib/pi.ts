/**
 * pi SDK 单例与共享资源：ModelRuntime、SettingsManager、DefaultResourceLoader、PackageManager。
 * 全部走 @earendil-works/pi-coding-agent 公开导出面，pi 零改动。
 */
import path from "node:path";
import fs from "node:fs";
import { JsoncSettingsStorage, readJsoncSettingsObjectSync } from "./jsonc-settings-storage";
import {
	type ModelRuntime as PiModelRuntime,
	type SettingsManager,
	type InlineExtension,
	DefaultPackageManager,
	DefaultResourceLoader,
	ProjectTrustStore,
	SessionManager,
	SettingsManager as SettingsManagerClass,
	createAgentSession,
	createCodemodeExtension,
	createMcpExtension,
	createToolSearchExtension,
	hasTrustRequiringProjectResources,
	loadProjectContextFiles,
	migrateSessionEntries,
	parseSessionEntries,
} from "@earendil-works/pi-coding-agent";
import { encodeSessionId, decodeSessionId, isSessionId, getAgentDir } from "./agent-paths";

import { modelFilesFingerprint, reloadStoredCredentials } from "./model-files";
import { WEB_MODELS_FILE } from "./environment-providers";
import { invalidateJsonFile } from "./agent-config";
import { refreshSessionModelRuntimes } from "./session-model-runtime";
import { createPiWebModelRuntime } from "./model-runtime-safe";
import { securePackageManager } from "./package-manager-safe";
import { repairImportedAssistantUsage } from "./session-import/usage";

export { createAgentSession, getAgentDir, loadProjectContextFiles, SessionManager };

// Child tools inherit these defaults; Node itself already decodes source and JSON as UTF-8.
process.env.PYTHONUTF8 ??= "1";
process.env.PYTHONIOENCODING ??= "utf-8";

let modelRuntimePromise: Promise<PiModelRuntime> | null = null;
let modelRuntimeRefresh: Promise<void> | null = null;
/** 共享运行时每创建一次、每刷新结束一次就加一：模型列表缓存据此作废（见 models-service） */
let modelRuntimeGeneration = 0;
/** Include Web-only visibility in availability refreshes, not the thinking probe cache key. */
const runtimeFingerprint = () => modelFilesFingerprint(getAgentDir(), [WEB_MODELS_FILE]);
let modelFilesSeen: string | null = null;

export function getModelRuntime(): Promise<PiModelRuntime> {
	if (!modelRuntimePromise) {
		modelFilesSeen = runtimeFingerprint();
		modelRuntimeGeneration += 1;
		modelRuntimePromise = createPiWebModelRuntime().catch((err) => {
			modelRuntimePromise = null;
			throw err;
		});
	}
	return modelRuntimePromise;
}

export function modelRuntimeVersion(): number {
	return modelRuntimeGeneration;
}

/**
 * models.json 落盘后调用：就地刷新公共目录及每个会话的 ModelRuntime。
 * 持久化配置和凭据共享，扩展注册的 provider 只保留在所属会话中。
 * 只读本地配置不联网；刷新失败才退回整体重建。手改的 auth.json 也在这里重读（SDK 的存储会缓存它）。
 */
export async function refreshModelRuntime(): Promise<void> {
	if (modelRuntimeRefresh) {
		// Another waiter can begin the next revision as the previous one settles.
		// Follow that handoff instead of treating its in-flight work as applied.
		do { await modelRuntimeRefresh; } while (modelRuntimeRefresh);
		// A settings save may arrive after the current refresh already read its
		// files. That save must wait for its own revision, not just the older work.
		if (runtimeFingerprint() === modelFilesSeen) return;
		return refreshModelRuntime();
	}
	const pending = modelRuntimePromise;
	if (!pending) return;
	// Capture the revision before reading, but publish it only after all runtimes
	// have applied it. A write during this refresh remains detectable afterwards.
	const refreshingFiles = runtimeFingerprint();
	const refresh = (async () => {
		try {
			const runtime = await pending;
			reloadStoredCredentials(runtime);
			await runtime.refresh({ allowNetwork: false });
			await refreshSessionModelRuntimes(runtime);
			modelFilesSeen = refreshingFiles;
		} catch (error) {
			if (modelRuntimePromise === pending) modelRuntimePromise = null;
			modelFilesSeen = null;
			throw error;
		} finally {
			// Failure also invalidates data cached from the discarded runtime.
			modelRuntimeGeneration += 1;
		}
	})();
	modelRuntimeRefresh = refresh;
	try { await refresh; }
	finally { if (modelRuntimeRefresh === refresh) modelRuntimeRefresh = null; }
}

/** 读目录前只检查文件指纹，有变化才刷新。 */
export async function refreshModelRuntimeIfFilesChanged(): Promise<boolean> {
	// A different workspace may already be refreshing this same credential store.
	// Do not read its new generation until that refresh has actually completed.
	while (modelRuntimeRefresh) await modelRuntimeRefresh;
	if (!modelRuntimePromise) return false;
	if (runtimeFingerprint() === modelFilesSeen) return false;
	await refreshModelRuntime();
	return true;
}

const settingsCache = new Map<string, SettingsManager>();
/** 缓存键 → 原始目录。键在 Windows 上是小写的，不能拿它当目录交给 SDK 或算资源指纹 */
const settingsCwds = new Map<string, string>();
const settingsFingerprints = new WeakMap<SettingsManager, string>();
const settingsRefreshJobs = new Map<string, Promise<boolean>>();

/**
 * 缓存容量上限（L4）：`settingsCache` / `loaderCache` / `packageManagerCache` 都按工作区
 * 长期保留，工作区一多就只增不减。默认 512 远大于正常使用规模，超限只淘汰最早插入的
 * 条目（运行中的会话持有自己的实例引用，不受缓存淘汰影响）；env 可收紧。
 */
function piCacheMaxEntries(): number {
	const raw = Number(process.env.PIWEB_PI_CACHE_MAX);
	return Number.isSafeInteger(raw) && raw > 0 ? raw : 512;
}

/** 把 SettingsManager 缓存写下并保持两个同键缓存同步（settingsCwds 不能残留孤儿键）。 */
function rememberSettingsManager(key: string, sm: SettingsManager, cwd: string): void {
	settingsCache.set(key, sm);
	settingsCwds.set(key, cwd);
	const max = piCacheMaxEntries();
	for (const oldest of settingsCache.keys()) {
		if (settingsCache.size <= max) break;
		settingsCache.delete(oldest);
		settingsCwds.delete(oldest);
	}
}


// ---------- 项目信任（与 pi 终端同一份 ~/.pi/agent/trust.json） ----------

let trustStore: { agentDir: string; store: ProjectTrustStore } | null = null;
/** 跟着 agentDir 走：readTrustFile 每次按当前 agentDir 读，写也必须落在同一份 trust.json */
function getTrustStore(): ProjectTrustStore {
	const agentDir = getAgentDir();
	if (trustStore?.agentDir !== agentDir) trustStore = { agentDir, store: new ProjectTrustStore(agentDir) };
	return trustStore.store;
}

export type ProjectTrustState = {
	/** 该目录是否含有需要信任才能加载的项目资源（.pi/settings.json、.pi/extensions、.pi/skills、.agents/skills） */
	required: boolean;
	/** 本次会不会按受信任加载 */
	trusted: boolean;
	/** 结论来源：无需信任 / trust.json 里记住的决定 / settings.json 的 defaultProjectTrust / 还没决定（按不信任处理） */
	source: "not-required" | "remembered" | "default-always" | "default-never" | "undecided";
};

/**
 * 交给 SDK 信任存储的目录写法：Windows 上取真实大小写。
 *
 * SDK 用 JS 版 realpathSync 规范化 trust.json 的键，它在 Windows 上**保留输入的大小写**
 * （`d:\aiapp\piweb` 原样返回，只有 .native 才给 `D:\AIApp\PiWeb`），再按字符串精确匹配。
 * 同一个目录写进去和查出来的大小写只要不一样，记住的决定就查不到。
 */
function trustPath(cwd: string): string {
	const resolved = path.resolve(cwd);
	try {
		return process.platform === "win32" ? fs.realpathSync.native(resolved) : fs.realpathSync(resolved);
	} catch {
		return resolved;
	}
}

/** trust.json 的解析结果按文件修订缓存：resolveProjectTrust 在指纹、资源清单、快照里被频繁调用 */
interface TrustFile {
	revision: string;
	/** 原样的键 */
	keys: string[];
	/** 折叠后的键（Windows 小写）→ 决定 */
	decisions: Map<string, boolean>;
}
let trustFileCache: TrustFile | null = null;
const foldTrustKey = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);

/** 读不懂（被写了一半、格式不对）返回 null，调用方退回 SDK 加锁读 */
function readTrustFile(): TrustFile | null {
	const file = path.join(getAgentDir(), "trust.json");
	let revision: string;
	try {
		const stat = fs.statSync(file);
		revision = `${file}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
	} catch {
		return { revision: "missing", keys: [], decisions: new Map() }; // 还没有 trust.json：什么都没记住
	}
	if (trustFileCache?.revision === revision) return trustFileCache;
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as unknown;
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
		const decisions = new Map<string, boolean>();
		for (const [key, value] of Object.entries(parsed)) {
			if (value === true || value === false) decisions.set(foldTrustKey(key), value);
			else if (value !== null) return null; // SDK 认定为坏文件，交给它报错
		}
		trustFileCache = { revision, keys: Object.keys(parsed), decisions };
		return trustFileCache;
	} catch {
		return null;
	}
}

/**
 * 记住的信任决定：与 SDK 一样从该目录逐级往上找最近的一条，但 Windows 上不分大小写
 * （pi 终端写进去的键是当时 shell 里 cwd 的写法，大小写不一定是真实的）。
 * 不走 SDK 的 get()：它每次都同步加文件锁、失败还会自旋等待。读不懂时再退回 SDK。
 */
function rememberedProjectTrust(cwd: string): boolean | null {
	const trust = readTrustFile();
	if (!trust) return getTrustStore().get(trustPath(cwd));
	let current = trustPath(cwd);
	for (;;) {
		const decision = trust.decisions.get(foldTrustKey(current));
		if (decision !== undefined) return decision;
		const parent = path.dirname(current);
		if (parent === current) return null;
		current = parent;
	}
}

function readDefaultProjectTrust(): "ask" | "always" | "never" {
	// 同步读且被 getSettingsManager / 资源指纹反复调用：走统一缓存（文件没变就不重新读盘解析）
	const raw = readJsoncSettingsObjectSync(path.join(getAgentDir(), "settings.json")) as { defaultProjectTrust?: string };
	return raw.defaultProjectTrust === "always" || raw.defaultProjectTrust === "never" ? raw.defaultProjectTrust : "ask";
}

/**
 * 与 pi 终端 main.ts 同一套判定：目录里没有需要信任的项目资源 → 直接信任；
 * 否则看 trust.json 里记住的决定，再看 defaultProjectTrust；「每次询问」在 Web 里没有阻塞式弹窗，
 * 先按不信任加载，并把状态给界面显示一个可点的横幅（用户点信任后写 trust.json 再重载）。
 */
export function resolveProjectTrust(cwd: string): ProjectTrustState {
	const resolved = path.resolve(cwd);
	let required = false;
	try {
		required = hasTrustRequiringProjectResources(resolved);
	} catch {
		required = false;
	}
	if (!required) return { required: false, trusted: true, source: "not-required" };
	const remembered = rememberedProjectTrust(resolved);
	if (remembered !== null) return { required: true, trusted: remembered, source: "remembered" };
	const fallback = readDefaultProjectTrust();
	if (fallback === "always") return { required: true, trusted: true, source: "default-always" };
	if (fallback === "never") return { required: true, trusted: false, source: "default-never" };
	return { required: true, trusted: false, source: "undecided" };
}

/**
 * 记住某目录的信任决定（null = 忘记）。已缓存的 SettingsManager 就地切换信任态
 * （活跃会话、加载器、包管理器持有的都是它），随后由调用方 reloadLoader + session.reload 让扩展真正加载/卸载。
 */
export function setProjectTrust(cwd: string, decision: boolean | null): ProjectTrustState {
	const resolved = path.resolve(cwd);
	const target = trustPath(resolved);
	// 同一目录大小写不同的旧键先删掉：查找不分大小写，留着它会顶替（或在「忘记」后复活）这次的决定
	for (const key of readTrustFile()?.keys ?? []) {
		if (key !== target && foldTrustKey(key) === foldTrustKey(target)) getTrustStore().set(key, null);
	}
	getTrustStore().set(target, decision);
	trustFileCache = null; // 同一毫秒内连写两次时修订号可能不变，别读到旧缓存
	const state = resolveProjectTrust(resolved);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	const sm = settingsCache.get(key);
	if (sm) sm.setProjectTrusted(state.trusted);
	return state;
}

/** 按当前 trust.json / defaultProjectTrust 重新计算每个已缓存目录的信任态并就地写入其 SettingsManager */
export function syncProjectTrust(): void {
	trustStore = null;
	trustFileCache = null;
	for (const [key, sm] of settingsCache) {
		try {
			// 缓存键在 Windows 上是小写的，拿原始目录去算（见 settingsCwds）
			sm.setProjectTrusted(resolveProjectTrust(settingsCwds.get(key) ?? key).trusted);
		} catch {
			/* ignore */
		}
	}
}

function stampSettingsFile(file: string): string {
	try {
		const stat = fs.statSync(file, { bigint: true });
		return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	} catch {
		return "missing";
	}
}

function settingsFilesFingerprint(cwd: string): string {
	const resolved = path.resolve(cwd);
	const agentDir = getAgentDir();
	const trusted = resolveProjectTrust(resolved).trusted;
	return [
		trusted,
		stampSettingsFile(path.join(agentDir, "settings.json")),
		stampSettingsFile(path.join(resolved, ".pi", "settings.json")),
		stampSettingsFile(path.join(agentDir, "trust.json")),
	].join("\n");
}

function invalidateSettingsJsonCaches(cwd?: string): void {
	invalidateJsonFile(path.join(getAgentDir(), "settings.json"));
	if (cwd) invalidateJsonFile(path.join(path.resolve(cwd), ".pi", "settings.json"));
	else {
		for (const item of settingsCwds.values()) invalidateJsonFile(path.join(item, ".pi", "settings.json"));
	}
	trustFileCache = null;
	trustStore = null;
}

/** 每个 cwd 一个 SettingsManager（project 级发现依赖 cwd；global 级共享 agentDir），按项目信任状态创建 */
export function getSettingsManager(cwd: string): SettingsManager {
	const resolved = path.resolve(cwd);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	let sm = settingsCache.get(key);
	if (!sm) {
		const fingerprint = settingsFilesFingerprint(resolved);
		sm = SettingsManagerClass.fromStorage(new JsoncSettingsStorage(resolved, getAgentDir()), { projectTrusted: resolveProjectTrust(resolved).trusted });
		rememberSettingsManager(key, sm, resolved);
		settingsFingerprints.set(sm, fingerprint);
	}
	return sm;
}

/**
 * Check whether global/project settings.json or trust.json changed on disk for `cwd`.
 * Reloads the cached SettingsManager in-place when stale and returns whether a clean reload occurred.
 */
export async function refreshSettingsManagerIfStale(cwd: string): Promise<boolean> {
	const resolved = path.resolve(cwd);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	const pending = settingsRefreshJobs.get(key);
	if (pending) return pending;
	const job = (async () => {
		const sm = getSettingsManager(resolved);
		const before = settingsFilesFingerprint(resolved);
		if (settingsFingerprints.get(sm) === before) return false;
		invalidateSettingsJsonCaches(resolved);
		sm.setProjectTrusted(resolveProjectTrust(resolved).trusted);
		sm.drainErrors();
		await sm.reload();
		const errors = sm.drainErrors();
		if (errors.length > 0) return false;
		if (settingsFilesFingerprint(resolved) === before) settingsFingerprints.set(sm, before);
		return true;
	})();
	settingsRefreshJobs.set(key, job);
	try { return await job; }
	finally { if (settingsRefreshJobs.get(key) === job) settingsRefreshJobs.delete(key); }
}

interface LoaderEntry {
	/** 原始目录（缓存键在 Windows 上是小写的） */
	cwd: string;
	loader: DefaultResourceLoader;
	ready: Promise<void>;
	/** A rejected discovery load is retried once by the next caller, never from its own catch. */
	reloadFailed: boolean;
	/** 发现缓存的版本；每个热会话分别追踪自己已应用的版本。 */
	version: number;
	fingerprint: string;
	packageRoots: string[];
}

import { resourceFingerprint as fingerprintResources } from "./resource-fingerprint";

const loaderCache = new Map<string, LoaderEntry>();

/** 发现缓存也按工作区只增不减：超限淘汰最早插入的条目（L4）。 */
function enforceLoaderCacheLimit(): void {
	const max = piCacheMaxEntries();
	for (const oldest of loaderCache.keys()) {
		if (loaderCache.size <= max) break;
		const entry = loaderCache.get(oldest);
		loaderCache.delete(oldest);
		try {
			entry?.loader.getExtensions().runtime.invalidate();
		} catch {
			// Best effort: discovery loader may have failed before initializing extensions.
		}
	}
}

const nonInstallingManagers = new WeakSet<object>();
/** The installed SDK has no loader-level missing-source option; scope its public resolver to this loader. */
function disableImplicitPackageInstall(loader: DefaultResourceLoader): void {
	const manager = Reflect.get(loader, "packageManager") as DefaultPackageManager | undefined;
	if (!manager || typeof manager.resolve !== "function") throw new Error("The SDK resource loader cannot disable implicit package installation; use a supported SDK version.");
	securePackageManager(manager);
	if (nonInstallingManagers.has(manager)) return;
	const resolve = manager.resolve.bind(manager);
	manager.resolve = () => resolve(async () => "skip");
	nonInstallingManagers.add(manager);
}

let resourceLock: Promise<void> = Promise.resolve();
/** 资源加载/重载（含 AgentSession.reload）全局排队：SDK 的扩展模块缓存是进程级且按 cwd 切换时清空，不能交错 */
export function withResourceLock<T>(fn: () => Promise<T>): Promise<T> {
	const run = resourceLock.then(fn, fn);
	resourceLock = run.then(
		() => undefined,
		() => undefined,
	);
	return run;
}

/**
 * SDK 的内置扩展（MCP、codemode、tool_search）：pi 命令行自己会带上，SDK 使用方要自己传，
 * 不传 PiWeb 里就没有 mcp.json 配的服务器、也没有 codemode。名字与 CLI 一致（路径 `builtin:<name>`），
 * settings 里的 `-builtin:mcp` 才能停用它们。llama.cpp 那个内置扩展 SDK 没有公开导出，补不了。
 * 工厂每次加载都新建自己的状态；MCP 要等 session_start 才连服务器，只做清单的发现缓存不会拉起进程。
 */
const BUILTIN_EXTENSIONS = [
	{ name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true as const },
	{ name: "tool-search", factory: createToolSearchExtension(), replaceable: true, builtin: true as const },
	{ name: "mcp", factory: createMcpExtension(), replaceable: true, builtin: true as const },
];

function loaderKey(cwd: string): string {
	const resolved = path.resolve(cwd);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 每个热会话必须拥有自己的扩展 runtime；这里只创建，不加入发现缓存。 */
export async function createSessionResourceLoader(cwd: string, settingsOverride?: SettingsManager, sessionExtensions: InlineExtension[] = []): Promise<DefaultResourceLoader> {
	const settingsManager = settingsOverride ?? getSettingsManager(cwd);
	settingsManager.setProjectTrusted(resolveProjectTrust(cwd).trusted);
	const loader = new DefaultResourceLoader({ cwd: path.resolve(cwd), agentDir: getAgentDir(), settingsManager, extensionFactories: [...BUILTIN_EXTENSIONS, ...sessionExtensions] });
	disableImplicitPackageInstall(loader);
	const reload = loader.reload.bind(loader);
	loader.reload = async (options) => {
		settingsManager.setProjectTrusted(resolveProjectTrust(cwd).trusted);
		await reload(options);
	};
	try {
		await withResourceLock(() => loader.reload());
		return loader;
	} catch (error) {
		loader.getExtensions().runtime.invalidate();
		throw error;
	}
}

/**
 * 每 cwd 的只读发现缓存（技能/扩展/prompt 面板），绝不能传给 AgentSession。
 * SDK 缓存的是扩展工厂，DefaultResourceLoader 的 runtime 却会被 bindCore 就地绑定到会话。
 */
export function getResourceLoader(cwd: string): DefaultResourceLoader {
	const key = loaderKey(cwd);
	let entry = loaderCache.get(key);
	if (!entry) {
		const loader = new DefaultResourceLoader({ cwd: path.resolve(cwd), agentDir: getAgentDir(), settingsManager: getSettingsManager(cwd), extensionFactories: BUILTIN_EXTENSIONS });
		entry = { cwd: path.resolve(cwd), loader, ready: Promise.resolve(), reloadFailed: false, version: 0, fingerprint: "", packageRoots: [] };
		disableImplicitPackageInstall(loader);
		loaderCache.set(key, entry);
		enforceLoaderCacheLimit();
		queueLoaderReload(cwd, entry);
	}
	return entry.loader;
}

function queueLoaderReload(cwd: string, entry: LoaderEntry): Promise<void> {
	fingerprintChecks.delete(entry);
	entry.reloadFailed = false;
	const run = withResourceLock(async () => {
		getSettingsManager(cwd).setProjectTrusted(resolveProjectTrust(cwd).trusted);
		// 发现缓存从未被会话绑定；替换前释放它自己的 event-bus 订阅。
		entry.loader.getExtensions().runtime.invalidate();
		for (let attempt = 0; attempt < 2; attempt += 1) {
			invalidateSettingsJsonCaches(cwd);
			const before = resourceFingerprint(cwd);
			const beforeSettings = settingsFilesFingerprint(cwd);
			await entry.loader.reload();
			entry.packageRoots = getPackageManager(cwd).listConfiguredPackages()
				.map((pkg) => pkg.installedPath).filter((root): root is string => typeof root === "string");
			// New sources or a concurrent edit require another read. Never mark a newer
			// on-disk revision as loaded just because it was observed after reload.
			entry.fingerprint = before;
			const sm = getSettingsManager(cwd);
			if (settingsFilesFingerprint(cwd) === beforeSettings) settingsFingerprints.set(sm, beforeSettings);
			if (before === resourceFingerprint(cwd)) break;
			if (attempt === 0) entry.loader.getExtensions().runtime.invalidate();
		}
		entry.version += 1;
	});
	entry.ready = run;
	// getResourceLoader 是同步兼容接口；错误仍由 ready 的 await 方接收。
	void run.catch(() => {
		// An older queued failure must not overwrite a newer reload's state.
		if (entry.ready === run) entry.reloadFailed = true;
	});
	return run;
}

export function resourceLoaderVersion(cwd: string): number {
	return loaderCache.get(loaderKey(cwd))?.version ?? 0;
}

/** 等待某 cwd 的加载器完成发现；消费 loader 前必须 await（ensureSession / 快照 / 技能面板等）。 */
export async function resourceLoaderReady(cwd: string): Promise<void> {
	getResourceLoader(cwd);
	const entry = loaderCache.get(loaderKey(cwd));
	// 缓存超限淘汰与这次调用之间可能把条目删掉：重新创建过一次就不会再被删（容量只会继续增长到下一个上限）。
	if (entry) {
		// Clear the failure synchronously when queueing so concurrent readers join the same recovery.
		if (entry.reloadFailed) await queueLoaderReload(cwd, entry);
		else await entry.ready;
	}
}

function resourceFingerprint(cwd: string): string {
	const entry = loaderCache.get(loaderKey(cwd));
	return fingerprintResources({ cwd, agentDir: getAgentDir(), trusted: resolveProjectTrust(cwd).trusted,
		loader: entry?.loader, packageRoots: entry?.packageRoots });
}

/**
 * 资源目录里有比上次加载更新的文件（用户刚新建了 prompt / 技能 / 扩展）就重载一次。
 * 只遍历 SDK 资源发现目录并校验实际来源，不递归整个工作区；返回是否真的重载了。
 */
export function resourceLoaderIsStale(cwd: string, { fresh = false }: { fresh?: boolean } = {}): boolean {
	const entry = loaderCache.get(loaderKey(cwd));
	if (!entry || entry.reloadFailed) return true;
	const cached = fingerprintChecks.get(entry);
	if (!fresh && cached && Date.now() - cached.at < 2_000) return cached.fingerprint !== entry.fingerprint;
	const fingerprint = resourceFingerprint(cwd);
	fingerprintChecks.set(entry, { at: Date.now(), fingerprint });
	return fingerprint !== entry.fingerprint;
}

const fingerprintChecks = new WeakMap<LoaderEntry, { at: number; fingerprint: string }>();

export function invalidateResourceFingerprintCache(cwd?: string): void {
	if (cwd) {
		const entry = loaderCache.get(loaderKey(cwd));
		if (entry) fingerprintChecks.delete(entry);
		return;
	}
	for (const entry of loaderCache.values()) fingerprintChecks.delete(entry);
}

export async function refreshResourceLoaderIfStale(cwd: string, options: { fresh?: boolean } = {}): Promise<boolean> {
	await resourceLoaderReady(cwd);
	const entry = loaderCache.get(loaderKey(cwd));
	if (!entry) return false;
	if (!resourceLoaderIsStale(cwd, options)) return false;
	await reloadLoader(cwd);
	return true;
}

/** 已缓存的加载器（不存在时不创建） */
export function peekResourceLoader(cwd: string): DefaultResourceLoader | undefined {
	return loaderCache.get(loaderKey(cwd))?.loader;
}

/** 仅重载某 cwd 的发现缓存；热会话由 reloadSessionsForCwd 分别更新，不能共享 runtime。 */
export async function reloadLoader(cwd: string): Promise<void> {
	const entry = loaderCache.get(loaderKey(cwd));
	if (!entry) {
		await resourceLoaderReady(cwd);
		return;
	}
	await queueLoaderReload(cwd, entry);
}

/** 让所有已缓存的 SettingsManager 就地重新读盘（活跃会话持有的就是这些实例） */
export async function reloadSettingsManagers(): Promise<void> {
	invalidateSettingsJsonCaches();
	invalidateResourceFingerprintCache();
	const failures: unknown[] = [];
	for (const [key, sm] of settingsCache.entries()) {
		const cwd = settingsCwds.get(key) ?? key;
		// Previous diagnostics are not evidence that this reload failed.
		sm.drainErrors();
		try {
			sm.setProjectTrusted(resolveProjectTrust(cwd).trusted);
			const before = settingsFilesFingerprint(cwd);
			await sm.reload();
			const issues = sm.drainErrors();
			for (const issue of issues) failures.push(issue.error);
			if (issues.length === 0 && settingsFilesFingerprint(cwd) === before) settingsFingerprints.set(sm, before);
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length) throw new AggregateError(failures, "Some settings could not refresh; saved changes remain on disk.");
}

/** 热重载全部已缓存加载器（对应 pi 的 /reload）；就地刷新，不清缓存；返回重载过的 cwd 键 */
export async function reloadAllLoaders(): Promise<string[]> {
	// 先让 SettingsManager 重新读盘（加载器 reload 内部也会 reload 同一个实例），包缓存清掉
	const failures: unknown[] = [];
	try { await reloadSettingsManagers(); }
	catch (error) { failures.push(...(error instanceof AggregateError ? error.errors : [error])); }
	packageManagerCache.clear();
	const reloaded: string[] = [];
	for (const [key, entry] of loaderCache) {
		try {
			// 用原始目录：小写键会让资源指纹对不上（每次都多重载一轮），信任查找也会出错
			await queueLoaderReload(entry.cwd, entry);
			const extensionErrors = entry.loader.getExtensions().errors;
			if (extensionErrors.length) throw new AggregateError(extensionErrors.map((issue) => new Error(issue.error)), "Some extensions could not refresh");
			const settingsErrors = getSettingsManager(entry.cwd).drainErrors();
			if (settingsErrors.length) throw new AggregateError(settingsErrors.map((issue) => issue.error), "Some settings could not refresh");
			reloaded.push(key);
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length) throw new AggregateError(failures, `${failures.length} resource loader(s) could not refresh; saved changes remain applied.`);
	return reloaded;
}

const packageManagerCache = new Map<string, DefaultPackageManager>();

/** 包管理器缓存同样按工作区增长：超限淘汰最早插入的条目（L4）。 */
function enforcePackageManagerCacheLimit(): void {
	const max = piCacheMaxEntries();
	for (const oldest of packageManagerCache.keys()) {
		if (packageManagerCache.size <= max) break;
		packageManagerCache.delete(oldest);
	}
}

export function getPackageManager(cwd: string): DefaultPackageManager {
	const resolved = path.resolve(cwd);
	const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
	let packageManager = packageManagerCache.get(key);
	if (!packageManager) {
		packageManager = securePackageManager(new DefaultPackageManager({
			cwd: resolved,
			agentDir: getAgentDir(),
			settingsManager: getSettingsManager(resolved),
		}));
		packageManagerCache.set(key, packageManager);
		enforcePackageManagerCacheLimit();
	}
	return packageManager;
}

/** 会话 JSONL 绝对路径 ↔ URL 安全 id */
export { encodeSessionId, decodeSessionId, isSessionId };

/** 打开已有会话（不启动 agent，不修改 JSONL；未完成的末行禁止追加） */
export function openSessionManager(sessionPath: string, sessionDir?: string): SessionManager {
	if (!fs.existsSync(sessionPath)) return SessionManager.open(sessionPath, sessionDir);
	const entries = parseSessionEntries(fs.readFileSync(sessionPath, "utf8"))
		.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry));
	const header = entries[0];
	if (header?.type !== "session" || typeof header.id !== "string" || !header.id) {
		throw new Error(`Session file is not a valid Pi session: ${sessionPath}`);
	}
	migrateSessionEntries(entries);
	const cwd = typeof header.cwd === "string" && header.cwd ? header.cwd : process.cwd();
	const manager = Reflect.construct(SessionManager, [cwd, sessionDir, sessionPath, true, undefined, entries]) as SessionManager;
	const persist = manager._persist.bind(manager);
	manager._persist = (entry) => {
		const file = manager.getSessionFile();
		if (file && fs.existsSync(file)) {
			const descriptor = fs.openSync(file, "r");
			try {
				const size = fs.fstatSync(descriptor).size;
				const last = Buffer.alloc(1);
				if (size > 0 && (fs.readSync(descriptor, last, 0, 1, size - 1) !== 1 || last[0] !== 10)) {
					throw new Error("会话文件仍在写入，等待完整记录落盘后重试。");
				}
			} finally { fs.closeSync(descriptor); }
		}
		persist(entry);
	};
	// Old imports may lack assistant.usage; the SDK's request preflight dereferences
	// usage.totalTokens. Repair memory only, preserving disk IDs, branches and appended turns.
	repairImportedAssistantUsage(manager.getEntries());
	return manager;
}
