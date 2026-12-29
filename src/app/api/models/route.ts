import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import { peekSessionModelRuntime } from "@/lib/agent-manager";
import { BoundaryError, resolveSessionPath, resolveWorkspacePath } from "@/lib/path-security";
import { apiError } from "@/lib/api-error";
import { isModelDiscoveryErrorCode, modelDiscoveryFailure, publicModelDiscoveryFailure } from "@/lib/model-discovery-error";
import {
	answerLogin,
	builtinCatalogModelIds,
	cancelLogin,
	contextWindowInfo,
	CustomProvidersConflictError,
	CustomProvidersValidationError,
	discoverModels,
	listModels,
	listModelsForPiWeb,
	listWorkspaceModelsForPiWeb,
	loginState,
	providerUsage,
	readCustomProviders,
	resolveCustomModelCapabilities,
	removeApiKey,
	setApiKey,
	setEnvironmentProviderHidden,
	setModelContextWindow,
	setModelThinkingLevelMap,
	startLogin,
	thinkingProbe,
	writeCustomProviders,
} from "@/lib/models-service";
import { validateThinkingLevelMap } from "@/lib/thinking-probe";

export const dynamic = "force-dynamic";

function json(body: unknown, init: ResponseInit = {}) {
	const headers = new Headers(init.headers);
	headers.set("Cache-Control", "no-store");
	return NextResponse.json(body, { ...init, headers });
}

function publicLoginState(providerId: string) {
	const state = loginState(providerId);
	return state?.error ? { ...state, error: apiError(new Error(state.error), "认证未完成，请检查凭证或重新开始登录。").error } : state;
}

export async function GET(req: Request) {
	const params = new URL(req.url).searchParams;
	const view = params.get("view");
	const settings = view === "settings";
	const usage = view === "usage";
	const custom = settings || (!usage && params.get("custom") === "1");
	const full = custom || usage || params.get("full") === "1";
	const picker = !full && view === "picker";
	try {
		const customProviders = custom ? await readCustomProviders() : null;
		const sessionId = !full ? params.get("session") : null;
		const cwd = !full && !sessionId && params.has("cwd") ? await resolveWorkspacePath(params.get("cwd")) : null;
		const sessionPath = sessionId ? await resolveSessionPath(sessionId, { allowPending: true }) : null;
		const runtime = sessionPath ? peekSessionModelRuntime(sessionPath) : undefined;
		let sessionCwd: string | null = null;
		if (sessionPath && !runtime) {
			// Read only the JSONL header. A cold catalog lookup must not initialize
			// an AgentSession or fall back to another workspace's global providers.
			const handle = await fs.open(sessionPath, "r").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
			if (handle) {
				try {
					const buffer = Buffer.alloc(16 * 1024); const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
					const line = buffer.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0];
					const header = JSON.parse(line);
					if (header.type !== "session" || typeof header.cwd !== "string") throw new BoundaryError("invalid session header");
					sessionCwd = await resolveWorkspacePath(header.cwd);
				} finally { await handle.close(); }
			} else if (params.has("cwd")) sessionCwd = await resolveWorkspacePath(params.get("cwd"));
			else throw new BoundaryError("未落盘或不存在的会话缺少工作区信息，无法读取模型目录。");
		}
		const workspace = sessionCwd || cwd;
		const data = await (full ? listModels() : workspace ? listWorkspaceModelsForPiWeb(workspace, picker) : listModelsForPiWeb(runtime, picker));
		// Limit only the wire representation. The SDK, overrides and discovery keep the complete catalog.
		// Keep the existing custom=1 / full=1 contracts for older clients.
		const ready = picker ? new Set(data.providers.filter((p) => p.authReady).map((p) => p.id)) : null;
		const models = settings || usage ? undefined : full
			? data.models
			: (ready ? data.models.filter((m) => ready.has(m.provider)) : data.models)
				.map((m) => ({ provider: m.provider, id: m.id, name: m.name, reasoning: m.reasoning, thinkingLevels: m.thinkingLevels, contextWindow: m.contextWindow, input: m.input }));
		const providers = usage
			? data.providers.filter((p) => !p.environmentHidden)
				.map(({ id, name, authReady, authCommand, storedAuthType, usageSupported }) => ({ id, name, authReady, authCommand, storedAuthType, usageSupported }))
			: full
			? data.providers
			: (ready ? data.providers.filter((p) => ready.has(p.id)) : data.providers)
				.map((p) => ({ id: p.id, name: p.name, authReady: p.authReady, authError: p.authError, builtIn: p.builtIn, modelCount: p.modelCount }));
		// 设置页编辑内置 provider 时据此把「覆盖已有模型」写进 modelOverrides，而不是 models[]
		const catalogModelIds = customProviders ? await builtinCatalogModelIds(customProviders.content, data.models) : undefined;
		// 由 Next 的 HTTP 层统一压缩；预压缩 Response 的 Content-Encoding 会被新版适配器移除。
		// 保持 Cache-Control: no-store 避免磁盘缓存凭证态，同时通过弱协商 ETag 让客户端重连 / 资源刷新零字节跳过 330KB+ 重解析。
		const body = JSON.stringify({
			success: true,
			data: {
				providers,
				models,
				customProviders: usage ? undefined : customProviders,
				...(settings ? { thinkingProbePending: data.models.some((m) => m.thinkingProbePending) } : {}),
				...(custom ? { capabilityResolutionAvailable: true } : {}),
				...(catalogModelIds ? { catalogModelIds } : {}),
			},
		});
		const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
		if (req.headers.get("if-none-match") === etag) {
			return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-store" } });
		}
		return new Response(body, {
			status: 200,
			headers: { "Content-Type": "application/json; charset=utf-8", ETag: etag, "Cache-Control": "no-store" },
		});
	} catch (err: any) {
		return json({ success: false, ...apiError(err, "模型目录暂时无法读取，请检查配置后重试。") }, { status: err instanceof BoundaryError ? 400 : 500 });
	}
}

type ModelActionBody = {
	action:
		| "setKey"
		| "removeKey"
		| "setEnvironmentProviderHidden"
		| "saveCustomProviders"
		| "resolveCapabilities"
		| "discoverModels"
		| "providerUsage"
		| "contextWindowInfo"
		| "setContextWindow"
		| "thinkingProbe"
		| "setThinkingLevelMap"
		| "loginStart"
		| "loginState"
		| "loginAnswer"
		| "loginCancel";
	providerId?: string;
	modelId?: string;
	contextWindow?: number;
	thinkingLevelMap?: unknown;
	apiKey?: string;
	baseUrl?: string;
	api?: string;
	content?: string;
	revision?: string;
	text?: string;
	force?: boolean;
	hidden?: boolean;
	allowPrivate?: boolean;
	headers?: unknown;
};

export async function POST(req: Request) {
	let body: ModelActionBody;
	let isDiscoverModels = false;
	try {
		body = (await req.json()) as ModelActionBody;
	} catch (error) {
		if (error instanceof SyntaxError) {
			return json({ success: false, error: "请求内容不是有效的 JSON。", errorCode: "INVALID_JSON" }, { status: 400 });
		}
		return json({ success: false, ...apiError(error, "模型操作失败，请检查配置、凭据和网络后重试。") }, { status: 500 });
	}
	try {
		if (!body || typeof body !== "object" || Array.isArray(body)) {
			return json({ success: false, error: "请求内容必须是一个对象。", errorCode: "VALIDATION_ERROR" }, { status: 400 });
		}
		if (body.action === "setKey") {
			if (!body.providerId || !body.apiKey) return json({ success: false, error: "missing fields" }, { status: 400 });
			await setApiKey(body.providerId, body.apiKey, { background: true });
			return json({ success: true, data: { accepted: true, ...publicLoginState(body.providerId) } }, { status: 202 });
		}
		if (body.action === "removeKey") {
			if (!body.providerId) return json({ success: false, error: "missing providerId" }, { status: 400 });
			await removeApiKey(body.providerId);
			return json({ success: true });
		}
		if (body.action === "setEnvironmentProviderHidden") {
			if (typeof body.providerId !== "string" || !body.providerId || typeof body.hidden !== "boolean") {
				return json({ success: false, error: "invalid providerId or hidden" }, { status: 400 });
			}
			await setEnvironmentProviderHidden(body.providerId, body.hidden);
			return json({ success: true });
		}
		if (body.action === "saveCustomProviders") {
			if (typeof body.content !== "string") return json({ success: false, error: "missing content" }, { status: 400 });
			if (body.revision !== undefined && (typeof body.revision !== "string" || !/^(?:missing|[a-f0-9]{64})$/.test(body.revision))) {
				return json({ success: false, error: "invalid revision" }, { status: 400 });
			}
			await writeCustomProviders(body.content, body.revision);
			return json({ success: true, data: { requiresSessionReopen: false } });
		}
		if (body.action === "resolveCapabilities") {
			if (typeof body.revision !== "string" || !/^(?:missing|[a-f0-9]{64})$/.test(body.revision)) {
				return json({ success: false, error: "invalid revision" }, { status: 400 });
			}
			return json({ success: true, data: await resolveCustomModelCapabilities(body.revision) });
		}
		if (body.action === "discoverModels") {
			isDiscoverModels = true;
			const rawBaseUrl: unknown = body.baseUrl;
			if (typeof body.baseUrl !== "string" || !body.baseUrl.trim()) {
				const missing = rawBaseUrl === undefined || rawBaseUrl === null || (typeof rawBaseUrl === "string" && !rawBaseUrl.trim());
				const failure = modelDiscoveryFailure(missing ? "MODEL_API_URL_MISSING" : "MODEL_API_URL_INVALID");
				return json({ success: false, error: failure.error, errorCode: failure.errorCode }, { status: failure.status });
			}
			// 自定义请求头来自表单：只接受「名字与值都是字符串」的键值对，条数与长度都要设上限，
			// 否则一个超大对象会原样发给上游。名字按 HTTP 令牌字符集收窄，避免注入换行等非法字符。
			let headers: Record<string, string> | undefined;
			if (body.headers !== undefined) {
				if (!body.headers || typeof body.headers !== "object" || Array.isArray(body.headers)) {
					return json({ success: false, error: "请求头格式无效，请填写名称和值均为字符串的键值对。", errorCode: "VALIDATION_ERROR" }, { status: 400 });
				}
				const entries = Object.entries(body.headers as Record<string, unknown>);
				if (entries.length > 32) return json({ success: false, error: "请求头数量过多，最多 32 个。", errorCode: "VALIDATION_ERROR" }, { status: 400 });
				headers = {};
				for (const [name, value] of entries) {
					if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(name) || name === "__proto__") {
						return json({ success: false, error: "请求头名称无效，请使用合法的 HTTP 头名称。", errorCode: "VALIDATION_ERROR" }, { status: 400 });
					}
					if (typeof value !== "string" || value.length > 4096 || /[\r\n]/.test(value)) {
						return json({ success: false, error: "请求头值无效，请检查是否包含换行或超过 4096 个字符。", errorCode: "VALIDATION_ERROR" }, { status: 400 });
					}
					if (value) Object.defineProperty(headers, name, { value, enumerable: true, configurable: true, writable: true });
				}
			}
			const models = await discoverModels({ baseUrl: body.baseUrl, api: body.api, apiKey: body.apiKey, providerId: body.providerId, allowPrivate: body.allowPrivate === true, headers });
			return json({ success: true, data: { models } });
		}
		if (body.action === "providerUsage") {
			if (!body.providerId) return json({ success: false, error: "missing providerId" }, { status: 400 });
			const usage = await providerUsage(body.providerId, body.force === true);
			return json({ success: true, data: { usage } });
		}
		if (body.action === "contextWindowInfo" || body.action === "setContextWindow") {
			if (typeof body.providerId !== "string" || !body.providerId || typeof body.modelId !== "string" || !body.modelId) {
				return json({ success: false, error: "missing providerId or modelId" }, { status: 400 });
			}
			if (body.action === "contextWindowInfo") {
				return json({ success: true, data: await contextWindowInfo(body.providerId, body.modelId) });
			}
			if (typeof body.contextWindow !== "number") return json({ success: false, error: "missing contextWindow" }, { status: 400 });
			return json({ success: true, data: await setModelContextWindow(body.providerId, body.modelId, body.contextWindow) });
		}
		if (body.action === "thinkingProbe") {
			if (typeof body.providerId !== "string" || !body.providerId || typeof body.modelId !== "string" || !body.modelId) {
				return json({ success: false, error: "missing providerId or modelId" }, { status: 400 });
			}
			return json({ success: true, data: { report: await thinkingProbe(body.providerId, body.modelId) } });
		}
		if (body.action === "setThinkingLevelMap") {
			if (typeof body.providerId !== "string" || !body.providerId || typeof body.modelId !== "string" || !body.modelId) {
				return json({ success: false, error: "missing providerId or modelId" }, { status: 400 });
			}
			const map = validateThinkingLevelMap(body.thinkingLevelMap);
			if (!map) return json({ success: false, error: "invalid thinkingLevelMap" }, { status: 400 });
			return json({ success: true, data: await setModelThinkingLevelMap(body.providerId, body.modelId, map) });
		}
		if (body.action === "loginStart") {
			if (!body.providerId) return json({ success: false, error: "missing providerId" }, { status: 400 });
			await startLogin(body.providerId);
			return json({ success: true, data: publicLoginState(body.providerId) });
		}
		if (body.action === "loginState") {
			if (!body.providerId) return json({ success: false, error: "missing providerId" }, { status: 400 });
			return json({ success: true, data: publicLoginState(body.providerId) });
		}
		if (body.action === "loginAnswer") {
			if (!body.providerId || typeof body.text !== "string")
				return json({ success: false, error: "missing fields" }, { status: 400 });
			return json({ success: true, data: { delivered: answerLogin(body.providerId, body.text) } });
		}
		if (body.action === "loginCancel") {
			if (!body.providerId) return json({ success: false, error: "missing providerId" }, { status: 400 });
			cancelLogin(body.providerId);
			return json({ success: true });
		}
		return json({ success: false, error: "unknown action" }, { status: 400 });
	} catch (err: any) {
		const known = publicModelDiscoveryFailure(err);
		if (known) return json({ success: false, error: known.error, errorCode: known.errorCode }, { status: known.status });
		if (isDiscoverModels) {
			return json({ success: false, error: "模型操作失败，请检查配置、凭据和网络后重试。", errorCode: "REQUEST_FAILED" }, { status: 500 });
		}
		const status = err instanceof CustomProvidersConflictError ? 409
			: err instanceof CustomProvidersValidationError || err instanceof BoundaryError ? 400 : 500;
		const failure = err instanceof CustomProvidersConflictError
			? { error: "模型配置已被其他修改更新，请重新载入后保存。", errorCode: "CONFIG_CHANGED" }
			: apiError(
				err instanceof SyntaxError || isModelDiscoveryErrorCode(err && typeof err === "object" ? (err as { code?: unknown }).code : undefined)
					? { code: "REQUEST_FAILED" }
					: err,
				"模型操作失败，请检查配置、凭据和网络后重试。",
				status === 400,
			);
		return json({ success: false, ...failure }, { status });
	}
}
