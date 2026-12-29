/**
 * 输入卡托盘「输出速度」纯计算与格式化模块。
 *
 * 口径原则（严禁伪造分段或混算无计时请求）：
 * - 主速度 / 本轮速度 / 本会话均速：均为「含首字等待的模型总速率」= 已完成请求的 outputTokens / (durationMs / 1000)。
 * - 最近一轮按轨迹中最后一个 kind === "user" 之后划界（无 user 记录时视为整段轨迹）。
 * - 只算生成（decodeRate）：仅当单次请求同时具备有效 decodeMs > 0 与 outputTokens > 0 时计算；冷读历史缺 TTFT/decode 时保持 null 并给出原因。
 * - 部分历史有缺口时：仅聚合同时具备 durationMs > 0 与 outputTokens > 0 的请求，绝不把未计时请求的 token 混入有计时请求的耗时分母。
 */
import type { TrajEntry, WebStats } from "@/lib/types";

export const MAX_SPEED_BARS = 12;

export type TurnEmptyReason =
	| "no_trajectory"
	| "no_requests_in_turn"
	| "missing_turn_timing";

export type LatestRequestReason =
	| "no_trajectory"
	| "no_completed_requests"
	| "missing_timing"
	| "cold_no_split"
	| "zero_decode";

export type SessionSpeedReason =
	| "no_session_timing"
	| "partial_summary_only";

export type TtftReason =
	| "no_ttft";

export interface SpeedBarPoint {
	seq: number;
	/** 在本轮已测速请求中的序号（1-based） */
	index: number;
	tokens: number;
	durationMs: number;
	rate: number;
	ttftMs: number | null;
	decodeMs: number | null;
	decodeRate: number | null;
	isLatest: boolean;
}

export interface TurnSpeedSummary {
	rate: number | null;
	measuredRequests: number;
	totalRequests: number;
	tokens: number;
	durationMs: number;
	bars: SpeedBarPoint[];
	reason: TurnEmptyReason | null;
}

export interface LatestRequestSpeed {
	seq: number;
	tokens: number | null;
	durationMs: number | null;
	ttftMs: number | null;
	decodeMs: number | null;
	overallRate: number | null;
	decodeRate: number | null;
	hasSplit: boolean;
	ttftShare: number;
	decodeShare: number;
	fromPreviousTurn: boolean;
	splitReason: LatestRequestReason | null;
	decodeReason: LatestRequestReason | null;
}

export interface SessionSpeedSummary {
	rate: number | null;
	requestCount: number;
	totalAssistantCount: number;
	tokens: number;
	durationMs: number;
	partial: boolean;
	reason: SessionSpeedReason | null;
	ttftMs: number | null;
	ttftCount: number;
	ttftReason: TtftReason | null;
}

export interface SpeedMetrics {
	/** 是否在托盘显示速度按钮：已有会话始终显示（缺计时显示 — tok/s），全新未开始会话隐藏 */
	visible: boolean;
	/** 托盘药丸显示的速率：优先本轮，未完成本轮时回退本会话均速，无则 null */
	pillRate: number | null;
	turn: TurnSpeedSummary;
	latest: LatestRequestSpeed | null;
	latestReason: LatestRequestReason | null;
	session: SessionSpeedSummary;
}

const CONVERSATION_KINDS = new Set<TrajEntry["kind"]>([
	"user",
	"message",
	"tool",
	"bash",
	"custom",
	"compacted",
]);

function isFiniteNonNeg(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

interface ParsedMessage {
	seq: number;
	outputTokens: number | null;
	ttftMs: number | null;
	decodeMs: number | null;
	durationMs: number | null;
	measurable: boolean;
	rate: number | null;
	decodeRate: number | null;
}

function parseCompletedMessage(entry: TrajEntry): ParsedMessage | null {
	if (entry.kind !== "message") return null;
	const completed =
		entry.tokens !== undefined ||
		entry.timing?.durationMs !== undefined ||
		entry.timing?.decodeMs !== undefined ||
		entry.detail !== undefined ||
		entry.thinking !== undefined ||
		entry.isError === true;
	if (!completed) return null;

	const outputTokens = isFiniteNonNeg(entry.tokens?.output) ? entry.tokens.output : null;
	const ttftMs = isFiniteNonNeg(entry.timing?.ttftMs) ? entry.timing.ttftMs : null;
	const decodeMs = isFiniteNonNeg(entry.timing?.decodeMs) ? entry.timing.decodeMs : null;
	const durationMs = isFinitePositive(entry.timing?.durationMs)
		? entry.timing.durationMs
		: ttftMs !== null && decodeMs !== null && ttftMs + decodeMs > 0
			? ttftMs + decodeMs
			: null;

	const measurable = outputTokens !== null && outputTokens > 0 && durationMs !== null && durationMs > 0;
	const rate = measurable ? outputTokens / (durationMs / 1000) : null;
	const decodeRate =
		decodeMs !== null && decodeMs > 0 && outputTokens !== null && outputTokens > 0
			? outputTokens / (decodeMs / 1000)
			: null;

	return {
		seq: entry.seq,
		outputTokens,
		ttftMs,
		decodeMs,
		durationMs,
		measurable,
		rate,
		decodeRate,
	};
}

function buildLatestRequestSpeed(parsed: ParsedMessage, fromPreviousTurn: boolean): LatestRequestSpeed {
	const hasSplit =
		parsed.ttftMs !== null &&
		parsed.decodeMs !== null &&
		parsed.ttftMs + parsed.decodeMs > 0;
	const splitTotal = hasSplit ? parsed.ttftMs! + parsed.decodeMs! : 0;
	const ttftShare = hasSplit ? (parsed.ttftMs! / splitTotal) * 100 : 0;
	const decodeShare = hasSplit ? (parsed.decodeMs! / splitTotal) * 100 : 0;

	let splitReason: LatestRequestReason | null = null;
	if (!hasSplit) {
		if (parsed.durationMs === null && parsed.outputTokens === null) {
			splitReason = "missing_timing";
		} else if (parsed.ttftMs === null && parsed.decodeMs === null) {
			splitReason = "cold_no_split";
		} else {
			splitReason = "missing_timing";
		}
	}

	let decodeReason: LatestRequestReason | null = null;
	if (parsed.decodeRate === null) {
		if (hasSplit && parsed.decodeMs === 0 && parsed.outputTokens !== null && parsed.outputTokens > 0) {
			decodeReason = "zero_decode";
		} else if (parsed.ttftMs === null && parsed.decodeMs === null && parsed.durationMs !== null) {
			decodeReason = "cold_no_split";
		} else {
			decodeReason = "missing_timing";
		}
	}

	return {
		seq: parsed.seq,
		tokens: parsed.outputTokens,
		durationMs: parsed.durationMs,
		ttftMs: parsed.ttftMs,
		decodeMs: parsed.decodeMs,
		overallRate: parsed.rate,
		decodeRate: parsed.decodeRate,
		hasSplit,
		ttftShare,
		decodeShare,
		fromPreviousTurn,
		splitReason,
		decodeReason,
	};
}

export function computeSpeedMetrics({
	stats,
	trajectory,
	contextVisible = false,
}: {
	stats?: WebStats | null;
	trajectory?: readonly TrajEntry[] | null;
	contextVisible?: boolean;
}): SpeedMetrics {
	const hasTrajInput = Array.isArray(trajectory);
	const entries = hasTrajInput ? trajectory : [];

	const hasStatsActivity =
		stats != null &&
		((isFiniteNonNeg(stats.assistantMessages) && stats.assistantMessages > 0) ||
			(isFiniteNonNeg(stats.userMessages) && stats.userMessages > 0) ||
			(isFiniteNonNeg(stats.totalMessages) && stats.totalMessages > 0) ||
			(isFiniteNonNeg(stats.tokens?.output) && stats.tokens.output > 0) ||
			(isFiniteNonNeg(stats.decodeTokens) && stats.decodeTokens > 0) ||
			isFinitePositive(stats.llmMs) ||
			isFinitePositive(stats.decodeMs));
	const hasTrajActivity = entries.some((entry) => CONVERSATION_KINDS.has(entry.kind));
	const visible = Boolean(contextVisible || hasStatsActivity || hasTrajActivity);

	// 1. 解析全轨迹中的已完成请求，并按最后一个 kind === "user" 划出最近一轮
	let lastUserIdx = -1;
	for (let i = entries.length - 1; i >= 0; i -= 1) {
		if (entries[i]?.kind === "user") {
			lastUserIdx = i;
			break;
		}
	}

	const allCompleted: ParsedMessage[] = [];
	const turnCompleted: ParsedMessage[] = [];
	for (let i = 0; i < entries.length; i += 1) {
		const parsed = parseCompletedMessage(entries[i]);
		if (!parsed) continue;
		allCompleted.push(parsed);
		if (lastUserIdx < 0 || i > lastUserIdx) {
			turnCompleted.push(parsed);
		}
	}

	const turnMeasurable = turnCompleted.filter((item) => item.measurable);
	const allMeasurable = allCompleted.filter((item) => item.measurable);

	// 2. 本轮统计与近 12 次柱图
	let turn: TurnSpeedSummary;
	if (!hasTrajInput || entries.length === 0) {
		turn = {
			rate: null,
			measuredRequests: 0,
			totalRequests: 0,
			tokens: 0,
			durationMs: 0,
			bars: [],
			reason: hasStatsActivity ? "no_trajectory" : "no_requests_in_turn",
		};
	} else if (turnMeasurable.length > 0) {
		const turnTokens = turnMeasurable.reduce((sum, item) => sum + item.outputTokens!, 0);
		const turnDurationMs = turnMeasurable.reduce((sum, item) => sum + item.durationMs!, 0);
		const turnRate = turnDurationMs > 0 ? turnTokens / (turnDurationMs / 1000) : null;
		const barSlice = turnMeasurable.slice(-MAX_SPEED_BARS);
		const offset = turnMeasurable.length - barSlice.length;
		const bars: SpeedBarPoint[] = barSlice.map((item, idx) => ({
			seq: item.seq,
			index: offset + idx + 1,
			tokens: item.outputTokens!,
			durationMs: item.durationMs!,
			rate: item.rate!,
			ttftMs: item.ttftMs,
			decodeMs: item.decodeMs,
			decodeRate: item.decodeRate,
			isLatest: idx === barSlice.length - 1,
		}));
		turn = {
			rate: turnRate,
			measuredRequests: turnMeasurable.length,
			totalRequests: turnCompleted.length,
			tokens: turnTokens,
			durationMs: turnDurationMs,
			bars,
			reason: null,
		};
	} else {
		turn = {
			rate: null,
			measuredRequests: 0,
			totalRequests: turnCompleted.length,
			tokens: turnCompleted.reduce((sum, item) => sum + (item.outputTokens ?? 0), 0),
			durationMs: 0,
			bars: [],
			reason: turnCompleted.length > 0 ? "missing_turn_timing" : "no_requests_in_turn",
		};
	}

	// 3. 最近一次已完成请求
	const latestParsed = turnCompleted.length > 0
		? turnCompleted[turnCompleted.length - 1]
		: allCompleted.length > 0
			? allCompleted[allCompleted.length - 1]
			: null;
	const latest = latestParsed
		? buildLatestRequestSpeed(latestParsed, turnCompleted.length === 0)
		: null;
	const latestReason: LatestRequestReason | null = latest
		? null
		: !hasTrajInput || entries.length === 0
			? (hasStatsActivity ? "no_trajectory" : "no_completed_requests")
			: "no_completed_requests";

	// 4. 全会话均速与平均等首 token（绝不把缺计时的旧消息 token 混入部分耗时分母）
	const trajSessionTokens = allMeasurable.reduce((sum, item) => sum + item.outputTokens!, 0);
	const trajSessionDurationMs = allMeasurable.reduce((sum, item) => sum + item.durationMs!, 0);
	const trajSessionRate =
		allMeasurable.length > 0 && trajSessionDurationMs > 0
			? trajSessionTokens / (trajSessionDurationMs / 1000)
			: null;

	const statsOutput = isFiniteNonNeg(stats?.tokens?.output) ? stats!.tokens.output : 0;
	const statsLlmMs = isFinitePositive(stats?.llmMs) ? stats!.llmMs : 0;
	const statsAssistants = isFiniteNonNeg(stats?.assistantMessages) ? stats!.assistantMessages : 0;
	const statsTimedSteps = isFiniteNonNeg(stats?.llmTimedSteps) ? stats!.llmTimedSteps : undefined;
	const statsDecodeSteps = isFiniteNonNeg(stats?.decodeSteps) ? stats!.decodeSteps : undefined;
	const statsDecodeTokens = isFiniteNonNeg(stats?.decodeTokens) ? stats!.decodeTokens : 0;

	let sessionRate: number | null = null;
	let sessionReqCount = 0;
	let sessionTotalAssistants = statsAssistants || allCompleted.length;
	let sessionTokens = 0;
	let sessionDurationMs = 0;
	let sessionPartial = false;
	let sessionReason: SessionSpeedReason | null = null;

	if (stats != null && statsLlmMs > 0 && statsOutput > 0) {
		if (statsTimedSteps !== undefined) {
			if (statsTimedSteps > 0 && statsAssistants > 0 && statsTimedSteps >= statsAssistants) {
				// 全量助手消息均已计时：即使 trajectory 被截断，汇总结果也完全准确
				sessionRate = statsOutput / (statsLlmMs / 1000);
				sessionReqCount = statsTimedSteps;
				sessionTotalAssistants = statsAssistants;
				sessionTokens = statsOutput;
				sessionDurationMs = statsLlmMs;
			} else if (statsTimedSteps > 0 && statsTimedSteps < statsAssistants) {
				// 部分历史缺少计时：优先用 trajectory 里严格配对的请求，或 decodeSteps 与 llmTimedSteps 一致的精确子集
				sessionTotalAssistants = statsAssistants;
				if (trajSessionRate !== null && allMeasurable.length > 0) {
					sessionRate = trajSessionRate;
					sessionReqCount = allMeasurable.length;
					sessionTokens = trajSessionTokens;
					sessionDurationMs = trajSessionDurationMs;
					sessionPartial = true;
				} else if (statsDecodeSteps !== undefined && statsDecodeSteps === statsTimedSteps && statsDecodeTokens > 0) {
					sessionRate = statsDecodeTokens / (statsLlmMs / 1000);
					sessionReqCount = statsTimedSteps;
					sessionTokens = statsDecodeTokens;
					sessionDurationMs = statsLlmMs;
					sessionPartial = true;
				} else {
					sessionReason = "partial_summary_only";
				}
			} else if (trajSessionRate !== null && allMeasurable.length > 0) {
				sessionRate = trajSessionRate;
				sessionReqCount = allMeasurable.length;
				sessionTokens = trajSessionTokens;
				sessionDurationMs = trajSessionDurationMs;
				sessionPartial = sessionTotalAssistants > allMeasurable.length;
			} else {
				sessionReason = "no_session_timing";
			}
		} else {
			// 未携带 llmTimedSteps 的汇总（兼容旧快照或测试数据）：若可见轨迹中发现未计时请求，则不混算
			if (allCompleted.length > 0 && allMeasurable.length < allCompleted.length) {
				if (trajSessionRate !== null && allMeasurable.length > 0) {
					sessionRate = trajSessionRate;
					sessionReqCount = allMeasurable.length;
					sessionTotalAssistants = Math.max(statsAssistants, allCompleted.length);
					sessionTokens = trajSessionTokens;
					sessionDurationMs = trajSessionDurationMs;
					sessionPartial = true;
				} else {
					sessionReason = "no_session_timing";
				}
			} else if (statsAssistants > 0) {
				sessionRate = statsOutput / (statsLlmMs / 1000);
				sessionReqCount = statsAssistants;
				sessionTokens = statsOutput;
				sessionDurationMs = statsLlmMs;
			} else if (trajSessionRate !== null && allMeasurable.length > 0) {
				sessionRate = trajSessionRate;
				sessionReqCount = allMeasurable.length;
				sessionTokens = trajSessionTokens;
				sessionDurationMs = trajSessionDurationMs;
			} else {
				sessionReason = "no_session_timing";
			}
		}
	} else if (trajSessionRate !== null && allMeasurable.length > 0) {
		sessionRate = trajSessionRate;
		sessionReqCount = allMeasurable.length;
		sessionTotalAssistants = Math.max(statsAssistants, allCompleted.length);
		sessionTokens = trajSessionTokens;
		sessionDurationMs = trajSessionDurationMs;
		sessionPartial = sessionTotalAssistants > allMeasurable.length;
	} else {
		sessionReason = "no_session_timing";
	}

	// 平均等首 token（stats.ttftMs 与 stats.ttftSteps 严格成对）
	let ttftMs: number | null = null;
	let ttftCount = 0;
	let ttftReason: TtftReason | null = null;
	if (stats != null && isFinitePositive(stats.ttftSteps) && isFiniteNonNeg(stats.ttftMs)) {
		ttftMs = stats.ttftMs / stats.ttftSteps;
		ttftCount = stats.ttftSteps;
	} else {
		const ttftEntries = allCompleted.filter((item) => item.ttftMs !== null);
		if (ttftEntries.length > 0) {
			ttftMs = ttftEntries.reduce((sum, item) => sum + item.ttftMs!, 0) / ttftEntries.length;
			ttftCount = ttftEntries.length;
		} else {
			ttftReason = "no_ttft";
		}
	}

	const pillRate = turn.rate ?? sessionRate;

	return {
		visible,
		pillRate,
		turn,
		latest,
		latestReason,
		session: {
			rate: sessionRate,
			requestCount: sessionReqCount,
			totalAssistantCount: sessionTotalAssistants,
			tokens: sessionTokens,
			durationMs: sessionDurationMs,
			partial: sessionPartial,
			reason: sessionReason,
			ttftMs,
			ttftCount,
			ttftReason,
		},
	};
}

/** 速度数字格式化：>= 1 四舍五入取整并带千分位；(0, 1) 保留一位小数避免显示 0；不可用为 — */
export function formatSpeedRate(rate: number | null): string {
	if (rate === null || !Number.isFinite(rate) || rate <= 0) return "—";
	if (rate < 1) return rate.toFixed(1);
	return Math.round(rate).toLocaleString("en-US");
}

/** 时长格式化：0..999ms 用 ms；1s..59.9s 用秒（整秒不带 .0）；>= 60s 用分秒 */
export function formatSpeedDuration(
	ms: number | null,
	templates: { ms: string; sec: string; min: string },
): string {
	if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
	if (ms < 1000) {
		return templates.ms.replace("{n}", String(Math.round(ms)));
	}
	if (ms < 60_000) {
		const rounded = Number((ms / 1000).toFixed(1));
		if (rounded >= 60) {
			return templates.min.replace("{m}", "1").replace("{s}", "0");
		}
		return templates.sec.replace("{n}", String(rounded));
	}
	const totalSec = Math.round(ms / 1000);
	const m = Math.floor(totalSec / 60);
	const s = totalSec % 60;
	return templates.min.replace("{m}", String(m)).replace("{s}", String(s));
}

/** 请求次数格式化（兼容俄语 1 / 2-4 / 5+ 复数规则） */
export function formatRequestCount(
	n: number,
	templates: { one: string; few: string; many: string },
): string {
	const count = Math.max(0, Math.round(n));
	const mod10 = count % 10;
	const mod100 = count % 100;
	const text = count.toLocaleString("en-US");
	if (mod10 === 1 && mod100 !== 11) return templates.one.replace("{n}", text);
	if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return templates.few.replace("{n}", text);
	return templates.many.replace("{n}", text);
}

export function formatTokenCount(
	n: number | null,
	templates: { one: string; many: string },
): string {
	if (n === null || !Number.isFinite(n) || n < 0) return "—";
	const rounded = Math.round(n);
	const text = rounded.toLocaleString("en-US");
	return (rounded === 1 ? templates.one : templates.many).replace("{n}", text);
}
