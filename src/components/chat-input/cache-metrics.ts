/**
 * 托盘「缓存命中率」纯计算模块。
 *
 * 口径与上下文弹窗（ContextMeter / ContextInspectorModal）保持一致：
 * - 复用 effective-context 的 inContextMessages 划出有效上下文（compaction 边界）；
 * - 取其中最后一条已完成的 assistant 真实 Pi 用量（跳过 error / aborted / pending）；
 * - 命中率 = cacheRead / (input + cacheRead + cacheWrite)，上游未上报缓存（二者都为 0）时保持 null
 *   （界面显示 —），cacheRead 覆盖全部输入时算 100%，其余按弹窗口径最多显示 99%；
 * - 托盘 stats.tokens 是整段会话累计值，不与最后一次请求混用。
 */
import { inContextMessages } from "@/lib/effective-context";

export interface CacheUsageLike {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export interface CacheMessageLike {
	id?: string;
	streamId?: string;
	role?: string;
	summaryKind?: string;
	firstKeptEntryId?: string;
	timestamp?: number;
	stopReason?: string;
	usage?: CacheUsageLike;
}

export interface CacheMetrics {
	/** 是否显示托盘缓存胶囊：空白新会话不占位；已有会话没上报也显示 — */
	visible: boolean;
	hasUsage: boolean;
	reported: boolean;
	hitPercent: number | null;
	cacheRead: number;
	cacheWrite: number;
	input: number;
	totalInputTokens: number;
	addedTokens: number;
}

interface CacheUsageSnapshot {
	input: number;
	cacheRead: number;
	cacheWrite: number;
}

function nonNeg(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * 消息尾部变化信号（O(1)，不遍历历史）：流式 token 只改正文，不改变信号；
 * 消息结束 / 新消息 / 压缩 / 错误中止 / 会话切换才会变化，用来决定是否重算缓存指标。
 */
export function cacheTailSignature(messages: readonly CacheMessageLike[] | null | undefined): string {
	if (!messages || messages.length === 0) return "0";
	const last = messages[messages.length - 1];
	if (!last) return String(messages.length);
	const usage = last.usage;
	return [
		messages.length,
		last.role ?? "",
		last.id ?? "",
		last.streamId ?? "",
		last.summaryKind ?? "",
		last.firstKeptEntryId ?? "",
		last.stopReason ?? "",
		last.timestamp ?? "",
		usage?.input ?? "",
		usage?.cacheRead ?? "",
		usage?.cacheWrite ?? "",
		usage?.output ?? "",
	].join("|");
}

/** 找到有效上下文中最后一条已完成 assistant 的真实 Pi 用量；没有时返回 null。 */
function findLastRealUsage(messages: CacheMessageLike[]): CacheUsageSnapshot | null {
	if (!messages || messages.length === 0) return null;
	const { messages: active, since } = inContextMessages(messages);
	for (let i = active.length - 1; i >= 0; i -= 1) {
		const message = active[i];
		if (message?.role !== "assistant") continue;
		if (message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "pending") continue;
		if (since !== undefined && (message.timestamp ?? 0) < since) continue;
		const usage = message.usage;
		if (!usage) continue;
		const input = nonNeg(usage.input);
		const cacheRead = nonNeg(usage.cacheRead);
		const cacheWrite = nonNeg(usage.cacheWrite);
		if (input + cacheRead + cacheWrite + nonNeg(usage.output) <= 0) continue;
		return { input, cacheRead, cacheWrite };
	}
	return null;
}

export function computeCacheMetrics({
	messages,
	visible = false,
}: {
	messages?: CacheMessageLike[] | null;
	visible?: boolean;
}): CacheMetrics {
	const usage = findLastRealUsage(messages ?? []);
	const input = usage?.input ?? 0;
	const cacheRead = usage?.cacheRead ?? 0;
	const cacheWrite = usage?.cacheWrite ?? 0;
	const totalInputTokens = input + cacheRead + cacheWrite;
	const reported = cacheRead > 0 || cacheWrite > 0;
	const hitPercent = !reported || totalInputTokens <= 0
		? null
		: cacheRead >= totalInputTokens
			? 100
			: Math.min(99, Math.round((cacheRead / totalInputTokens) * 100));

	return {
		visible: Boolean(visible || usage !== null),
		hasUsage: usage !== null,
		reported,
		hitPercent,
		cacheRead,
		cacheWrite,
		input,
		totalInputTokens,
		addedTokens: input + cacheWrite,
	};
}
