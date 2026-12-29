/**
 * 用量页「套餐额度」卡的纯逻辑层：只探测真正返回 quota 窗口的订阅制提供方。
 *
 * 规则与设置页一致并收窄（src/lib/models-service.ts usageProbeFor / ModelsSection）：
 * - 白名单只含 quota 分支：openai-codex、anthropic、kimi-coding、github-copilot、opencode-go、zai、zai-coding-cn；
 * - 严格排除 xai（探测会发一次可能计费的请求）与所有只返回余额的 API 提供方（deepseek / openrouter / moonshotai /
 *   moonshotai-cn / vercel-ai-gateway）；
 * - 自动/手动探测条件为 authReady === true && !authCommand，不把 authTypes 当作「已登录」依据；
 * - 「已登录订阅」只认服务端凭证状态 storedAuthType === "oauth"（仅用于排序/展示，不决定是否探测）。
 */
import { clientFetch } from "@/lib/client-fetch";
import { quotaWindowKind, type ProviderUsage, type QuotaUsage, type QuotaWindow } from "@/lib/provider-usage";
import { fill, type UsageDict } from "@/i18n-usage";
import { formatCountdownParts, parseResetAt } from "@/lib/usage-stats-shared";

/** quota 分支白名单（对应 models-service usageProbeFor 中返回 QuotaUsage 的 7 个提供方）。 */
export const QUOTA_PROVIDER_IDS = ["openai-codex", "anthropic", "kimi-coding", "github-copilot", "opencode-go", "zai", "zai-coding-cn"] as const;
export type QuotaProviderId = (typeof QUOTA_PROVIDER_IDS)[number];

const QUOTA_PROVIDER_ORDER = new Map<string, number>(QUOTA_PROVIDER_IDS.map((id, index) => [id, index]));
/** 同时最多探测的提供方数量（不限制可探测提供方总数，避免串行等待过长）。 */
export const QUOTA_PROBE_CONCURRENCY = 3;

export interface QuotaProviderLike {
	id: string;
	name?: string;
	authReady?: boolean;
	authConfigured?: boolean;
	authCommand?: boolean;
	usageSupported?: boolean;
	environmentHidden?: boolean;
	storedAuthType?: "api_key" | "oauth";
	authTypes?: string[];
}

export interface QuotaProviderTarget {
	providerId: string;
	providerName: string;
	/** 满足 authReady && !authCommand 才会发探测请求；不满足时只展示「未配置 / 命令凭证」。 */
	eligible: boolean;
	blockedReason?: "not-ready" | "auth-command";
	/** auth.json 里存的确实是 OAuth 凭证（服务端凭证状态，不是 authTypes 能力表）。 */
	oauthStored: boolean;
}

export type QuotaProviderStatus = "quota" | "error" | "unconfigured";

export interface QuotaProviderState {
	providerId: string;
	providerName: string;
	oauthStored: boolean;
	status: QuotaProviderStatus;
	usage: QuotaUsage | null;
	windows: QuotaWindow[];
	error?: string;
}

/** 从 /api/models 的提供方列表里挑出 quota 白名单提供方，并排好展示顺序。 */
export function selectQuotaProviderTargets(providers: readonly QuotaProviderLike[]): QuotaProviderTarget[] {
	const seen = new Set<string>();
	const collected: Array<QuotaProviderTarget & { order: number }> = [];
	for (const provider of providers) {
		if (!provider || typeof provider.id !== "string" || provider.environmentHidden) continue;
		const order = QUOTA_PROVIDER_ORDER.get(provider.id);
		if (order === undefined || seen.has(provider.id)) continue;
		seen.add(provider.id);
		const authCommand = provider.authCommand === true;
		const authReady = provider.authReady === true && provider.usageSupported !== false;
		const eligible = authReady && !authCommand;
		const blockedReason: QuotaProviderTarget["blockedReason"] = eligible ? undefined : authCommand ? "auth-command" : "not-ready";
		collected.push({
			providerId: provider.id,
			providerName: typeof provider.name === "string" && provider.name.trim() ? provider.name : provider.id,
			eligible,
			...(blockedReason ? { blockedReason } : {}),
			oauthStored: provider.storedAuthType === "oauth",
			order,
		});
	}
	collected.sort(
		(a, b) => Number(b.eligible) - Number(a.eligible) || Number(b.oauthStored) - Number(a.oauthStored) || a.order - b.order,
	);
	return collected.map(({ order: _order, ...target }) => target);
}

function errorState(target: QuotaProviderTarget, error: string): QuotaProviderState {
	return {
		providerId: target.providerId,
		providerName: target.providerName,
		oauthStored: target.oauthStored,
		status: "error",
		usage: null,
		windows: [],
		error,
	};
}

function unconfiguredState(target: QuotaProviderTarget): QuotaProviderState {
	return {
		providerId: target.providerId,
		providerName: target.providerName,
		oauthStored: target.oauthStored,
		status: "unconfigured",
		usage: null,
		windows: [],
	};
}

export type QuotaFetch = (input: RequestInfo | URL, init?: RequestInit & { timeoutMs?: number }) => Promise<Response>;

async function probeQuotaTarget(target: QuotaProviderTarget, options: { force: boolean; signal?: AbortSignal; fetchImpl?: QuotaFetch }): Promise<QuotaProviderState> {
	const fetchFn = options.fetchImpl ?? clientFetch;
	let response: Response;
	try {
		response = await fetchFn("/api/models", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action: "providerUsage", providerId: target.providerId, force: options.force }),
			timeoutMs: 20_000,
			signal: options.signal,
		});
	} catch (error) {
		if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
		return errorState(target, "request-failed");
	}
	if (options.signal?.aborted) {
		throw Object.assign(new Error("aborted"), { name: "AbortError" });
	}
	const json = (await response.json().catch(() => null)) as { success?: boolean; data?: { usage?: ProviderUsage | null } } | null;
	if (!response.ok || !json || json.success === false) return errorState(target, "request-failed");
	const usage = json.data?.usage ?? null;
	// 服务端未返回额度（例如该提供方只存了 API key、没有订阅 OAuth 凭证）：属于未配置订阅，不是读取失败。
	if (!usage) return unconfiguredState(target);
	if (usage.kind !== "quota") return errorState(target, "not-quota");
	const windows = Array.isArray(usage.windows) ? usage.windows.filter((item): item is QuotaWindow => Boolean(item) && typeof item === "object") : [];
	if (windows.length === 0) return errorState(target, "no-windows");
	const quota: QuotaUsage = { ...usage, windows };
	return {
		providerId: target.providerId,
		providerName: target.providerName,
		oauthStored: target.oauthStored,
		status: "quota",
		usage: quota,
		windows,
	};
}

export interface QuotaProbeOptions {
	force: boolean;
	signal?: AbortSignal;
	concurrency?: number;
	fetchImpl?: QuotaFetch;
	onResult?: (state: QuotaProviderState) => void;
}

export interface QuotaProbeRunResult {
	states: QuotaProviderState[];
	aborted: boolean;
}

/**
 * 并发探测全部可探测目标（上限 concurrency，默认 3）：逐个完成即通过 onResult 回调，便于快的结果先展示。
 * 未配置 / 命令凭证的目标不发请求，直接给出 unconfigured 状态；取消时返回已收到的结果并标记 aborted。
 */
export async function runQuotaProbes(targets: readonly QuotaProviderTarget[], options: QuotaProbeOptions): Promise<QuotaProbeRunResult> {
	const results: Array<QuotaProviderState | undefined> = new Array(targets.length);
	const pending: number[] = [];
	for (let index = 0; index < targets.length; index += 1) {
		const target = targets[index]!;
		if (target.eligible) {
			pending.push(index);
		} else {
			results[index] = unconfiguredState(target);
		}
	}
	let aborted = Boolean(options.signal?.aborted);
	if (pending.length === 0 || aborted) {
		return { states: results.filter((state): state is QuotaProviderState => Boolean(state)), aborted };
	}
	const concurrency = Math.max(1, Math.min(Math.floor(options.concurrency ?? QUOTA_PROBE_CONCURRENCY) || QUOTA_PROBE_CONCURRENCY, pending.length));
	let cursor = 0;
	const worker = async (): Promise<void> => {
		while (!aborted) {
			if (options.signal?.aborted) {
				aborted = true;
				break;
			}
			const next = cursor;
			cursor += 1;
			if (next >= pending.length) break;
			const index = pending[next]!;
			const target = targets[index]!;
			try {
				const state = await probeQuotaTarget(target, options);
				results[index] = state;
				if (!options.signal?.aborted) options.onResult?.(state);
			} catch (error) {
				if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
					aborted = true;
					break;
				}
				const state = errorState(target, "request-failed");
				results[index] = state;
				options.onResult?.(state);
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, () => worker()));
	return { states: results.filter((state): state is QuotaProviderState => Boolean(state)), aborted: Boolean(options.signal?.aborted) || aborted };
}

/* ────────────────────────────── 窗口展示辅助 ────────────────────────────── */

const WINDOW_NAME_KEYS: Record<string, keyof UsageDict> = {
	rolling: "uPlanWindowRolling",
	chat: "uPlanWindowChat",
	completions: "uPlanWindowCompletions",
	premium: "uPlanWindowPremium",
	mcp: "uPlanWindowMcp",
	codeReview: "uPlanWindowCodeReview",
};

const WINDOW_VARIANT_KEYS: Record<string, keyof UsageDict> = {
	opus: "uPlanVariantOpus",
	code: "uPlanVariantCode",
};

function titleCase(value: string): string {
	return value.length === 0 ? value : value[0]!.toUpperCase() + value.slice(1);
}

/** 单个额度窗口的标题：窗口长度（周限/月限/N 小时/N 天）+ 名称 + 变体。 */
export function quotaWindowHeading(window: QuotaWindow, t: UsageDict): string {
	const parts: string[] = [];
	if (typeof window.limitWindowSeconds === "number" && Number.isFinite(window.limitWindowSeconds) && window.limitWindowSeconds > 0) {
		const kind = quotaWindowKind(window.limitWindowSeconds);
		if (kind === "weekly") parts.push(t.uPlanWindowWeekly);
		else if (kind === "monthly") parts.push(t.uPlanWindowMonthly);
		else if (kind === "hours") parts.push(fill(t.uPlanWindowHours, { n: Math.max(1, Math.round(window.limitWindowSeconds / 3600)) }));
		else parts.push(fill(t.uPlanWindowDays, { n: Math.max(1, Math.round(window.limitWindowSeconds / 86_400)) }));
	}
	if (window.name) {
		const nameKey = WINDOW_NAME_KEYS[window.name];
		parts.push(nameKey ? t[nameKey] : titleCase(window.name));
	}
	let heading = parts.join(" · ");
	if (window.variant) {
		const variantKey = WINDOW_VARIANT_KEYS[window.variant];
		const variantLabel = variantKey ? t[variantKey] : titleCase(window.variant);
		heading = heading ? `${heading} (${variantLabel})` : variantLabel;
	}
	return heading || t.uPlanWindowDefault;
}

export interface QuotaWindowSummary {
	total: number;
	exhausted: number;
	lowestRemaining: number;
}

/** 汇总一组窗口：总数、已用完（remainingPercent <= 0）个数、最低剩余百分比。 */
export function summarizeQuotaWindows(windows: readonly QuotaWindow[]): QuotaWindowSummary {
	let exhausted = 0;
	let lowest = 100;
	for (const window of windows) {
		const pct = typeof window.remainingPercent === "number" && Number.isFinite(window.remainingPercent) ? window.remainingPercent : 0;
		if (pct <= 0) exhausted += 1;
		if (pct < lowest) lowest = pct;
	}
	return { total: windows.length, exhausted, lowestRemaining: windows.length > 0 ? lowest : 0 };
}

/** 最近一个尚未到期的重置时刻（ms）；没有则返回 null。 */
export function nearestUpcomingReset(windows: readonly QuotaWindow[], nowMs: number): number | null {
	let best: number | null = null;
	for (const window of windows) {
		const at = parseResetAt(window.resetAt);
		if (at !== null && at > nowMs && (best === null || at < best)) best = at;
	}
	return best;
}

/** 重置倒计时文案：<24h 用「X 小时 Y 分后重置」，≥24h 用「X 天 Y 小时后重置」，到期显示「即将重置」。 */
export function formatPlanResetCountdown(resetAt: number, nowMs: number, t: UsageDict): string {
	const parts = formatCountdownParts(resetAt - nowMs);
	if (parts.expired) return t.uPlanResetSoon;
	if (parts.hours >= 24) return fill(t.uPlanResetInDays, { days: Math.floor(parts.hours / 24), hours: parts.hours % 24 });
	return fill(t.uPlanResetIn, { hours: parts.hours, minutes: parts.minutes });
}

/** 剩余百分比夹紧到 0–100，非有限值按 0 处理。 */
export function clampQuotaPercent(value: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(100, value));
}
