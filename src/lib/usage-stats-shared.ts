/**
 * 用量统计的纯函数层：客户端组件与 Node 端聚合共用。
 *
 * 这里不引入任何 Node 专用模块（fs / path / os），可安全打进浏览器 bundle。
 * 所有时间桶都按本地时区计算；所有除法都做 0 保护，绝不产出 NaN / Infinity。
 */
import type {
	UsageBreakdownRow,
	UsageBucket,
	UsageDayActivity,
	UsageRangeKey,
	UsageStatsPayload,
	UsageTotals,
} from "@/lib/contracts/kettu-refresh";

export const USAGE_RANGE_KEYS: readonly UsageRangeKey[] = ["1", "7", "30", "90", "365", "all"];
export const USAGE_RANGE_DAYS: Record<"1" | "7" | "30" | "90" | "365", number> = { "1": 1, "7": 7, "30": 30, "90": 90, "365": 365 };
export const DEFAULT_USAGE_RANGE: UsageRangeKey = "30";
/** 相邻两条 assistant 记录间隔小于 5 分钟才计入活跃时长。 */
export const ACTIVE_SESSION_GAP_MS = 5 * 60 * 1000;
export const ACTIVITY_DAYS = 366;
export const HOUR_DISTRIBUTION_DAYS = 30;
export const MONTH_BUCKET_THRESHOLD_DAYS = 92;
/** 极端时间戳 / 自定义跨度的保护上限：窗口最多约 10 年（3660 天），避免生成海量桶。 */
export const MAX_USAGE_RANGE_DAYS = 3660;
/** 可信的会话记录时间戳范围（按本地日历日）：Pi 会话日志不会早于 2000 年，也不会晚于 2100 年。 */
export const MIN_USAGE_TIMESTAMP = new Date(2000, 0, 1, 0, 0, 0, 0).getTime();
export const MAX_USAGE_TIMESTAMP = new Date(2100, 0, 2, 0, 0, 0, 0).getTime();
/** 时间戳是否落在合理范围（有限正数且在 2000–2100 年之间）。 */
export function isPlausibleTimestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= MIN_USAGE_TIMESTAMP && value <= MAX_USAGE_TIMESTAMP;
}
export const USAGE_CSV_BOM = "\uFEFF";
export const USAGE_CSV_HEADERS = ["时间(ISO)", "模型", "提供方", "工作区", "输入token", "输出token", "缓存读取", "缓存写入", "总token", "费用USD"] as const;
export const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

export type CompactLang = "zh" | "zh-Hant" | "en" | "ja" | "ru";
export type UsageGranularity = NonNullable<UsageStatsPayload["granularity"]>;

/** 从 Pi 会话 JSONL 中提取出的一条紧凑用量记录。 */
export interface UsageRecord {
	ts: number;
	model: string;
	provider: string;
	cwd: string;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning: number;
	cost: number;
	hasCost: boolean;
	/** 总 token：优先 usage.totalTokens，缺失时为 input+output+cacheRead+cacheWrite。 */
	tokens: number;
}

/** 带自定义日期时 payload 顶层附加的标记（契约文件由共享层维护，这里用交叉类型扩展）。 */
export type UsageStatsPayloadWithCustom = UsageStatsPayload & { isCustomRange?: boolean };

/* ────────────────────────────── 数值与格式化 ────────────────────────────── */

function safeNumber(value: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function clamp01(value: number): number {
	const v = safeNumber(value);
	return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function pad2(value: number): string {
	return value < 10 ? `0${value}` : `${value}`;
}

function trimFixed(value: string): string {
	return value.includes(".") ? value.replace(/\.?0+$/, "") : value;
}

export function formatInteger(value: number): string {
	return Math.round(safeNumber(value)).toLocaleString("en-US");
}

/** 中文 `X.XX亿` / `X.X万`（去尾零）；英文 `K/M/B` 紧凑格式；日/俄回落英文。 */
export function formatCompactNumber(value: number, lang: CompactLang = "zh"): string {
	const v = safeNumber(value);
	const abs = Math.abs(v);
	const sign = v < 0 ? "-" : "";
	if (lang === "zh" || lang === "zh-Hant" || lang === "ja") {
		const yi = lang === "zh" ? "亿" : "億";
		const wan = lang === "zh-Hant" ? "萬" : "万";
		if (abs >= 1e8) return `${sign}${trimFixed((abs / 1e8).toFixed(2))}${yi}`;
		if (abs >= 1e4) return `${sign}${trimFixed((abs / 1e4).toFixed(1))}${wan}`;
		return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
	}
	if (abs >= 1e9) return `${sign}${trimFixed((abs / 1e9).toFixed(2))}B`;
	if (abs >= 1e6) return `${sign}${trimFixed((abs / 1e6).toFixed(2))}M`;
	if (abs >= 1e3) return `${sign}${trimFixed((abs / 1e3).toFixed(1))}K`;
	return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
}

export function formatDecimal(value: number, digits = 1): string {
	return trimFixed(safeNumber(value).toFixed(Math.max(0, Math.min(10, digits))));
}

/** 金额：常规保留 2 位；小于 1 美分时保留 4 位，避免把极小费用显示成 $0.00。 */
export function formatUsd(value: number): string {
	const v = safeNumber(value);
	const abs = Math.abs(v);
	const sign = v < 0 ? "-" : "";
	if (abs === 0) return "$0.00";
	if (abs < 0.01) {
		if (abs < 0.0001) return `${sign}$<0.0001`;
		return `${sign}$${trimFixed(abs.toFixed(4))}`;
	}
	return `${sign}$${abs.toFixed(2)}`;
}

/** 同比百分比文本（如 `+12%` / `-8%` / `0%`）；上期为 0 或非法时返回 null。 */
export function formatChangePercent(current: number, previous: number): string | null {
	if (typeof current !== "number" || !Number.isFinite(current) || typeof previous !== "number" || !Number.isFinite(previous)) return null;
	if (!(previous > 0)) return null;
	const pct = ((current - previous) / previous) * 100;
	if (!Number.isFinite(pct)) return null;
	const rounded = Math.round(pct);
	if (rounded === 0) return "0%";
	return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

/** 0–1 的占比转为 0–100 整数，越界与非法值都夹紧。 */
export function shareToPercent(share: number): number {
	return Math.round(clamp01(share) * 100);
}

/** 缓存命中率（0–100）：cacheRead / (cacheRead + input + cacheWrite)，分母为 0 时为 0。 */
export function cacheHitRatePercent(cacheRead: number, input: number, cacheWrite: number): number {
	const read = Math.max(0, safeNumber(cacheRead));
	const base = read + Math.max(0, safeNumber(input)) + Math.max(0, safeNumber(cacheWrite));
	if (base <= 0) return 0;
	return clamp01(read / base) * 100;
}

/** 解析 resetAt：ISO 字符串、ms 时间戳或秒时间戳；无效返回 null。 */
export function parseResetAt(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) return value > 1e12 ? value : value * 1000;
	if (typeof value === "string" && value.trim()) {
		const trimmed = value.trim();
		if (/^\d+$/.test(trimmed)) {
			const num = Number(trimmed);
			if (!Number.isFinite(num) || num <= 0) return null;
			return num > 1e12 ? num : num * 1000;
		}
		const parsed = Date.parse(trimmed);
		return Number.isFinite(parsed) ? parsed : null;
	}
	return null;
}

/** 重置倒计时拆成小时与分钟；已到期时 expired = true。 */
export function formatCountdownParts(ms: number): { hours: number; minutes: number; totalMs: number; expired: boolean } {
	const value = safeNumber(ms);
	if (value <= 0) return { hours: 0, minutes: 0, totalMs: 0, expired: true };
	return {
		hours: Math.floor(value / 3_600_000),
		minutes: Math.floor((value % 3_600_000) / 60_000),
		totalMs: value,
		expired: false,
	};
}

/* ────────────────────────────── 本地日期工具 ────────────────────────────── */

/** 本地时区当日 00:00:00.000。 */
export function localDayStart(ts: number): number {
	const d = new Date(ts);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** 从本地日零点平移若干个自然日（保持本地零点，自动跨月/跨年/夏令时）。 */
export function shiftLocalDays(dayStart: number, days: number): number {
	const d = new Date(dayStart);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

/** 两个时间戳所在本地自然日相差的天数（to 的日期 - from 的日期）。 */
export function calendarDaysBetween(fromTs: number, toTs: number): number {
	const a = new Date(fromTs);
	const b = new Date(toTs);
	const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
	const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
	return Math.round((utcB - utcA) / 86_400_000);
}

export function localDateKey(ts: number): string {
	const d = new Date(ts);
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function localMonthKey(ts: number): string {
	const d = new Date(ts);
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function localHour(ts: number): number {
	return new Date(ts).getHours();
}

/** 校验并解析 `YYYY-MM-DD` 为本地时区的当日 00:00 或 23:59:59.999；无效日期（如 2/30）返回 null。 */
export function makeLocalDayTs(dateKey: string, endOfDay = false): number | null {
	if (typeof dateKey !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
	const [y, m, d] = dateKey.split("-").map(Number);
	const dt = endOfDay ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d, 0, 0, 0, 0);
	if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
	return dt.getTime();
}

export function isValidDateKey(value: unknown): value is string {
	return typeof value === "string" && makeLocalDayTs(value, false) !== null;
}

/** 归一 range 参数：非法一律回落为 "30"。 */
export function normalizeUsageRange(value: unknown): UsageRangeKey {
	return typeof value === "string" && (USAGE_RANGE_KEYS as readonly string[]).includes(value) ? (value as UsageRangeKey) : DEFAULT_USAGE_RANGE;
}

export function dateKeyToMonthDay(dateKey: string): string {
	const parts = dateKey.split("-");
	const month = Number(parts[1]);
	const day = Number(parts[2]);
	if (!Number.isFinite(month) || !Number.isFinite(day)) return dateKey;
	return `${month}/${day}`;
}

export function dateKeyToZh(dateKey: string): string {
	const parts = dateKey.split("-");
	const month = Number(parts[1]);
	const day = Number(parts[2]);
	if (!Number.isFinite(month) || !Number.isFinite(day)) return dateKey;
	return `${month}月${day}日`;
}

export function monthKeyToLabel(monthKey: string): string {
	const parts = monthKey.split("-");
	const year = Number(parts[0]);
	const month = Number(parts[1]);
	if (!Number.isFinite(year) || !Number.isFinite(month)) return monthKey;
	return `${year}/${month}`;
}

export function hourBucketLabel(hour: number): string {
	return `${hour}时`;
}

/** 把中文小时标签按界面语言本地化：`14时` → zh-Hant / ja `14時`、en・ru `14:00`。 */
export function localizeHourLabel(label: string, lang: CompactLang): string {
	if (!label || label === "-" || label === "—") return label;
	if (lang === "zh") return label;
	if (lang === "zh-Hant" || lang === "ja") return label.replace(/(\d+)时/g, "$1時");
	return label.replace(/(\d+)时/g, (_match, hour: string) => `${Number(hour)}:00`);
}

/** 当前窗口的简短日期区间文本（工具栏右侧小字）。 */
export function describeUsageWindow(
	payload: Pick<UsageStatsPayload, "range" | "customFrom" | "customTo" | "buckets">,
	lang: CompactLang = "zh",
): string {
	const zhStyle = lang === "zh" || lang === "zh-Hant" || lang === "ja";
	const zhJoin = lang === "zh-Hant" ? "至" : "~";
	const dayText = (key: string) => (zhStyle ? dateKeyToZh(key) : dateKeyToMonthDay(key));
	if (payload.customFrom && payload.customTo) {
		const a = makeLocalDayTs(payload.customFrom, false);
		const b = makeLocalDayTs(payload.customTo, false);
		if (a !== null && b !== null) {
			return `${dayText(localDateKey(a))} ${zhJoin} ${dayText(localDateKey(b))}`;
		}
	}
	const buckets = payload.buckets;
	if (buckets.length === 0) return "";
	const first = buckets[0]!;
	const last = buckets[buckets.length - 1]!;
	const isMonth = /^\d{4}-\d{2}$/.test(first.key);
	if (isMonth) return first.label === last.label ? first.label : `${first.label} – ${last.label}`;
	const firstKey = first.key.slice(0, 10);
	const lastKey = last.key.slice(0, 10);
	if (firstKey === lastKey) return dayText(firstKey);
	return `${dayText(firstKey)} – ${dayText(lastKey)}`;
}

/* ────────────────────────────── 窗口与分桶 ────────────────────────────── */

export interface UsageBucketSlot {
	key: string;
	label: string;
	/** 桶起点（含），本地时间 ms。 */
	start: number;
	/** 桶终点（含）。 */
	end: number;
}

export interface UsageWindowPlan {
	/** 当前窗口起点（含）。 */
	from: number;
	/** 当前窗口终点（含）。 */
	to: number;
	previousFrom: number | null;
	previousTo: number | null;
	granularity: UsageGranularity;
	buckets: UsageBucketSlot[];
	previousBuckets: UsageBucketSlot[];
	totalDaysWindow: number;
	isCustom: boolean;
}

export interface PlanUsageWindowInput {
	range: UsageRangeKey;
	now: number;
	earliestTs?: number | null;
	customFrom?: string | null;
	customTo?: string | null;
}

function makeDaySlots(startDay: number, count: number, clampEnd?: number): UsageBucketSlot[] {
	const slots: UsageBucketSlot[] = [];
	for (let i = 0; i < count; i += 1) {
		const start = shiftLocalDays(startDay, i);
		const naturalEnd = shiftLocalDays(startDay, i + 1) - 1;
		const end = clampEnd !== undefined && i === count - 1 ? Math.min(naturalEnd, clampEnd) : naturalEnd;
		const key = localDateKey(start);
		slots.push({ key, label: dateKeyToMonthDay(key), start, end });
	}
	return slots;
}

function makeHourSlots(dayStart: number, lastHour: number): UsageBucketSlot[] {
	const d = new Date(dayStart);
	const slots: UsageBucketSlot[] = [];
	for (let h = 0; h <= lastHour; h += 1) {
		const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, 0, 0, 0).getTime();
		const end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h + 1, 0, 0, 0).getTime() - 1;
		slots.push({ key: `${localDateKey(dayStart)}-${pad2(h)}`, label: hourBucketLabel(h), start, end });
	}
	return slots;
}

function makeMonthSlots(firstMonthTs: number, lastMonthTs: number): UsageBucketSlot[] {
	const first = new Date(firstMonthTs);
	const last = new Date(lastMonthTs);
	const slots: UsageBucketSlot[] = [];
	let year = first.getFullYear();
	let month = first.getMonth();
	const endYear = last.getFullYear();
	const endMonth = last.getMonth();
	while (year < endYear || (year === endYear && month <= endMonth)) {
		const start = new Date(year, month, 1, 0, 0, 0, 0).getTime();
		const end = new Date(year, month + 1, 1, 0, 0, 0, 0).getTime() - 1;
		const key = localMonthKey(start);
		slots.push({ key, label: monthKeyToLabel(key), start, end });
		month += 1;
		if (month > 11) {
			month = 0;
			year += 1;
		}
	}
	return slots;
}

function makeWeekSlots(fromDay: number, dayCount: number, to: number): UsageBucketSlot[] {
	const slots: UsageBucketSlot[] = [];
	for (let offset = 0; offset < dayCount; offset += 7) {
		const start = shiftLocalDays(fromDay, offset);
		const naturalEnd = shiftLocalDays(fromDay, offset + 7) - 1;
		const key = localDateKey(start);
		slots.push({ key, label: dateKeyToMonthDay(key), start, end: Math.min(naturalEnd, to) });
	}
	return slots;
}

/** 按 range / 自定义日期 / 最早记录规划当前窗口、上期窗口与桶。 */
export function planUsageWindow(input: PlanUsageWindowInput): UsageWindowPlan {
	const now = input.now;
	const todayStart = localDayStart(now);
	const range = normalizeUsageRange(input.range);
	const fromTs = input.customFrom ? makeLocalDayTs(input.customFrom, false) : null;
	const toTs = input.customTo ? makeLocalDayTs(input.customTo, true) : null;
	if (fromTs !== null && toTs !== null && fromTs <= toTs) {
		const toDay = localDayStart(toTs);
		let fromDay = localDayStart(fromTs);
		let dayCount = calendarDaysBetween(fromDay, toTs) + 1;
		if (!Number.isFinite(dayCount) || dayCount < 1) dayCount = 1;
		// 极端跨度（如 1970 → 2100）只保留最近 MAX_USAGE_RANGE_DAYS 天，周桶数量有上限。
		if (dayCount > MAX_USAGE_RANGE_DAYS) {
			fromDay = shiftLocalDays(toDay, -(MAX_USAGE_RANGE_DAYS - 1));
			dayCount = calendarDaysBetween(fromDay, toTs) + 1;
		}
		const granularity: UsageGranularity = dayCount <= MONTH_BUCKET_THRESHOLD_DAYS ? "day" : "week";
		const buckets = granularity === "day" ? makeDaySlots(fromDay, dayCount, toTs) : makeWeekSlots(fromDay, dayCount, toTs);
		return {
			from: fromDay,
			to: toTs,
			previousFrom: null,
			previousTo: null,
			granularity,
			buckets,
			previousBuckets: [],
			totalDaysWindow: dayCount,
			isCustom: true,
		};
	}
	if (range === "all") {
		let fromDay: number;
		const earliest = typeof input.earliestTs === "number" && Number.isFinite(input.earliestTs) && input.earliestTs > 0 ? input.earliestTs : null;
		if (earliest !== null) {
			const earliestDay = localDayStart(Math.min(earliest, todayStart));
			const earliestSpan = calendarDaysBetween(earliestDay, todayStart) + 1;
			// 极端最早时间戳（如脏数据落在 1970 年）只回溯 MAX_USAGE_RANGE_DAYS 天，月桶数量有上限。
			fromDay = !Number.isFinite(earliestSpan) || earliestSpan > MAX_USAGE_RANGE_DAYS ? shiftLocalDays(todayStart, -(MAX_USAGE_RANGE_DAYS - 1)) : earliestDay;
		} else {
			fromDay = shiftLocalDays(todayStart, -29);
		}
		if (!Number.isFinite(fromDay) || fromDay > todayStart) fromDay = todayStart;
		const rawSpan = calendarDaysBetween(fromDay, todayStart) + 1;
		const span = Math.max(1, Math.min(MAX_USAGE_RANGE_DAYS, Number.isFinite(rawSpan) ? rawSpan : 1));
		const granularity: UsageGranularity = span <= MONTH_BUCKET_THRESHOLD_DAYS ? "day" : "month";
		const buckets = granularity === "day" ? makeDaySlots(fromDay, span) : makeMonthSlots(fromDay, todayStart);
		return {
			from: fromDay,
			to: now,
			previousFrom: null,
			previousTo: null,
			granularity,
			buckets,
			previousBuckets: [],
			totalDaysWindow: span,
			isCustom: false,
		};
	}
	if (range === "1") {
		const currentHour = localHour(now);
		const yesterdayStart = shiftLocalDays(todayStart, -1);
		const previousTo = now - 86_400_000;
		return {
			from: todayStart,
			to: now,
			previousFrom: yesterdayStart,
			previousTo,
			granularity: "hour",
			buckets: makeHourSlots(todayStart, currentHour),
			previousBuckets: makeHourSlots(yesterdayStart, currentHour),
			totalDaysWindow: 1,
			isCustom: false,
		};
	}
	const days = USAGE_RANGE_DAYS[range];
	const startDay = shiftLocalDays(todayStart, -(days - 1));
	const previousStartDay = shiftLocalDays(startDay, -days);
	return {
		from: startDay,
		to: now,
		previousFrom: previousStartDay,
		previousTo: startDay - 1,
		granularity: "day",
		buckets: makeDaySlots(startDay, days),
		previousBuckets: makeDaySlots(previousStartDay, days, startDay - 1),
		totalDaysWindow: days,
		isCustom: false,
	};
}

/* ────────────────────────────── 记录聚合 ────────────────────────────── */

export function emptyTotals(): UsageTotals {
	return { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0, cost: 0, unpricedTokens: 0, activeMs: 0 };
}

/** 从已按时间升序排好、且已落在窗口内的记录累加总计（含活跃时长）。 */
export function computeTotalsFromWindow(sortedWindowRecords: readonly UsageRecord[]): UsageTotals {
	const totals = emptyTotals();
	let previousTs: number | null = null;
	for (const rec of sortedWindowRecords) {
		totals.tokens += rec.tokens;
		totals.input += rec.input;
		totals.output += rec.output;
		totals.cacheRead += rec.cacheRead;
		totals.cacheWrite += rec.cacheWrite;
		totals.reasoning += rec.reasoning;
		totals.requests += 1;
		if (rec.hasCost) totals.cost += rec.cost;
		else totals.unpricedTokens += rec.tokens;
		if (previousTs !== null) {
			const gap = rec.ts - previousTs;
			if (gap >= 0 && gap < ACTIVE_SESSION_GAP_MS) totals.activeMs += gap;
		}
		previousTs = rec.ts;
	}
	return totals;
}

/** 日志扫描已按时间排序。二分寻找闭区间边界，同一毫秒的多条记录都保留。 */
export function recordsInSortedWindow(records: readonly UsageRecord[], from: number, to: number): UsageRecord[] {
	function bound(timestamp: number, upper: boolean) {
		let lo = 0;
		let hi = records.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			const ts = records[mid]!.ts;
			if (ts < timestamp || (upper && ts === timestamp)) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}
	return records.slice(bound(from, false), bound(to, true));
}

/** 在 [from, to] 内累加总 token（不做排序，只求合计）。 */
export function sumTokensInRange(records: readonly UsageRecord[], from: number, to: number): number {
	let sum = 0;
	for (const rec of records) {
		if (rec.ts >= from && rec.ts <= to) sum += rec.tokens;
	}
	return sum;
}

function findSlotIndex(ts: number, slots: readonly UsageBucketSlot[]): number {
	let lo = 0;
	let hi = slots.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const slot = slots[mid]!;
		if (ts < slot.start) hi = mid - 1;
		else if (ts > slot.end) lo = mid + 1;
		else return mid;
	}
	return -1;
}

function emptyBucket(slot: UsageBucketSlot): UsageBucket {
	return { key: slot.key, label: slot.label, tokens: 0, requests: 0, cost: 0, cacheRead: 0, input: 0, output: 0 };
}

/** 把 [from, to] 内的记录累加到预先生成的桶里（桶外的记录忽略）。 */
export function buildUsageBuckets(
	records: readonly UsageRecord[], from: number, to: number, slots: readonly UsageBucketSlot[],
	rankedModels: readonly UsageBreakdownRow[] = [],
): UsageBucket[] {
	const buckets = slots.map(emptyBucket);
	if (slots.length === 0) return buckets;
	// 只为主趋势图保留最常用的三种模型，避免响应大小随模型数无限增长。
	const series = rankedModels.length > 1 ? rankedModels.slice(0, 3) : [];
	const indices = new Map(series.map((model, index) => [model.key, index]));
	for (const rec of records) {
		if (rec.ts < from || rec.ts > to) continue;
		const index = findSlotIndex(rec.ts, slots);
		if (index < 0) continue;
		const bucket = buckets[index]!;
		bucket.tokens += rec.tokens;
		bucket.requests += 1;
		if (rec.hasCost) bucket.cost += rec.cost;
		else bucket.unpricedTokens = (bucket.unpricedTokens ?? 0) + rec.tokens;
		bucket.cacheRead += rec.cacheRead;
		if (rec.cacheWrite) bucket.cacheWrite = (bucket.cacheWrite ?? 0) + rec.cacheWrite;
		bucket.input += rec.input;
		bucket.output += rec.output;
		if (series.length) {
			const values = bucket.modelTokens ??= series.map(() => 0);
			const model = indices.get(rec.model.trim() || "-");
			if (model !== undefined) values[model] = values[model]! + rec.tokens;
		}
	}
	return buckets;
}

export function buildBreakdownByModel(windowRecords: readonly UsageRecord[], totalTokens: number): UsageBreakdownRow[] {
	const groups = new Map<string, Omit<UsageBreakdownRow, "share">>();
	for (const rec of windowRecords) {
		const key = rec.model.trim() || "-";
		let row = groups.get(key);
		if (!row) {
			row = { key, label: key, tokens: 0, requests: 0, cost: 0 };
			groups.set(key, row);
		}
		row.tokens += rec.tokens;
		row.requests += 1;
		if (rec.hasCost) row.cost += rec.cost;
		else row.unpricedTokens = (row.unpricedTokens ?? 0) + rec.tokens;
	}
	const denom = totalTokens > 0 ? totalTokens : 0;
	return [...groups.values()]
		.map((row) => ({ ...row, share: denom > 0 ? row.tokens / denom : 0 }))
		.sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));
}

/** 图例和明细共用短名。不同来源的同名模型保留前缀，统计键和导出原文不变。 */
export function usageModelLabels(rows: readonly UsageBreakdownRow[]): Map<string, string> {
	const labels = new Map<string, string>();
	const counts = new Map<string, number>();
	for (const row of rows) {
		const tail = row.label.slice(row.label.lastIndexOf("/") + 1).trim() || row.label;
		labels.set(row.key, tail);
		counts.set(tail, (counts.get(tail) ?? 0) + 1);
	}
	for (const row of rows) {
		if (counts.get(labels.get(row.key)!) !== 1) labels.set(row.key, row.label);
	}
	return labels;
}

/** 取路径最后一段；同时兼容 Windows 反斜杠与 POSIX 斜杠。 */
export function pathBasename(cwd: string): string {
	const trimmed = cwd.trim();
	if (!trimmed) return "-";
	const stripped = trimmed.replace(/[\\/]+$/, "");
	if (!stripped) return trimmed;
	if (/^[A-Za-z]:$/.test(stripped)) return stripped;
	const parts = stripped.split(/[\\/]+/).filter(Boolean);
	return parts.length > 0 ? parts[parts.length - 1]! : trimmed;
}

export function buildBreakdownByProject(windowRecords: readonly UsageRecord[], totalTokens: number): UsageBreakdownRow[] {
	const groups = new Map<string, Omit<UsageBreakdownRow, "share">>();
	for (const rec of windowRecords) {
		const key = rec.cwd ?? "";
		let row = groups.get(key);
		if (!row) {
			row = { key, label: pathBasename(key), tokens: 0, requests: 0, cost: 0 };
			groups.set(key, row);
		}
		row.tokens += rec.tokens;
		row.requests += 1;
		if (rec.hasCost) row.cost += rec.cost;
		else row.unpricedTokens = (row.unpricedTokens ?? 0) + rec.tokens;
	}
	const denom = totalTokens > 0 ? totalTokens : 0;
	return [...groups.values()]
		.map((row) => ({ ...row, share: denom > 0 ? row.tokens / denom : 0 }))
		.sort((a, b) => b.tokens - a.tokens || a.key.localeCompare(b.key));
}

/** 固定 4 项类型明细：缓存读取、输入、输出、缓存写入；占比按这四项之和计算。 */
export function buildBreakdownByType(windowRecords: readonly UsageRecord[]): UsageBreakdownRow[] {
	let cacheRead = 0;
	let input = 0;
	let output = 0;
	let cacheWrite = 0;
	for (const rec of windowRecords) {
		cacheRead += rec.cacheRead;
		input += rec.input;
		output += rec.output;
		cacheWrite += rec.cacheWrite;
	}
	const total = cacheRead + input + output + cacheWrite;
	const share = (value: number) => (total > 0 ? value / total : 0);
	const requests = windowRecords.length;
	return [
		{ key: "cacheRead", label: "缓存读取", tokens: cacheRead, requests, cost: 0, share: share(cacheRead) },
		{ key: "input", label: "输入", tokens: input, requests, cost: 0, share: share(input) },
		{ key: "output", label: "输出", tokens: output, requests, cost: 0, share: share(output) },
		{ key: "cacheWrite", label: "缓存写入", tokens: cacheWrite, requests, cost: 0, share: share(cacheWrite) },
	];
}

/** 近 366 天（含今天）的每日活动；level 按当日 token 占近一年单日最大值分档。 */
export function buildActivityDaily(records: readonly UsageRecord[], now: number): UsageDayActivity[] {
	const todayStart = localDayStart(now);
	const start = shiftLocalDays(todayStart, -(ACTIVITY_DAYS - 1));
	const byDate = new Map<string, { tokens: number; requests: number; cost: number }>();
	for (const rec of records) {
		if (rec.ts < start || rec.ts > now) continue;
		const key = localDateKey(rec.ts);
		let agg = byDate.get(key);
		if (!agg) {
			agg = { tokens: 0, requests: 0, cost: 0 };
			byDate.set(key, agg);
		}
		agg.tokens += rec.tokens;
		agg.requests += 1;
		if (rec.hasCost) agg.cost += rec.cost;
	}
	const days: UsageDayActivity[] = [];
	let maxTokens = 0;
	for (let i = 0; i < ACTIVITY_DAYS; i += 1) {
		const key = localDateKey(shiftLocalDays(start, i));
		const agg = byDate.get(key);
		const tokens = agg?.tokens ?? 0;
		if (tokens > maxTokens) maxTokens = tokens;
		days.push({ date: key, tokens, requests: agg?.requests ?? 0, cost: agg?.cost ?? 0, level: 0 });
	}
	for (const day of days) {
		if (day.tokens <= 0 || maxTokens <= 0) {
			day.level = 0;
			continue;
		}
		const ratio = day.tokens / maxTokens;
		day.level = ratio <= 0.25 ? 1 : ratio <= 0.5 ? 2 : ratio <= 0.8 ? 3 : 4;
	}
	return days;
}

/** 近 30 天（含今天）24 个小时桶。 */
export function buildHourDistribution(records: readonly UsageRecord[], now: number): UsageBucket[] {
	const from = shiftLocalDays(localDayStart(now), -(HOUR_DISTRIBUTION_DAYS - 1));
	const slots: UsageBucketSlot[] = [];
	for (let h = 0; h < 24; h += 1) {
		slots.push({ key: String(h), label: hourBucketLabel(h), start: 0, end: 0 });
	}
	const buckets = slots.map(emptyBucket);
	for (const rec of records) {
		if (rec.ts < from || rec.ts > now) continue;
		const h = localHour(rec.ts);
		const bucket = buckets[h];
		if (!bucket) continue;
		bucket.tokens += rec.tokens;
		bucket.requests += 1;
		if (rec.hasCost) bucket.cost += rec.cost;
		bucket.cacheRead += rec.cacheRead;
		bucket.input += rec.input;
		bucket.output += rec.output;
	}
	return buckets;
}

/* ────────────────────────────── 指标与排行 ────────────────────────────── */

export interface UsageStreaks {
	currentStreak: number;
	longestStreak: number;
	longestStreakRange?: string;
}

/**
 * 连续活跃天数（基于近一年的 activityDaily，tokens > 0 视为活跃）：
 * 今天活跃则从今天往回数，否则从昨天往回数；最长连续取最早出现的那一段。
 */
export function computeStreaks(activityDaily: readonly UsageDayActivity[], todayKey?: string): UsageStreaks {
	const days = activityDaily;
	if (days.length === 0) return { currentStreak: 0, longestStreak: 0 };
	let todayIndex = todayKey ? days.findIndex((d) => d.date === todayKey) : days.length - 1;
	if (todayIndex < 0) todayIndex = days.length - 1;
	let currentStreak = 0;
	let cursor = days[todayIndex] && days[todayIndex]!.tokens > 0 ? todayIndex : todayIndex - 1;
	while (cursor >= 0 && days[cursor]!.tokens > 0) {
		currentStreak += 1;
		cursor -= 1;
	}
	let longestStreak = 0;
	let longestStart = -1;
	let longestEnd = -1;
	let runStart = -1;
	for (let i = 0; i < days.length; i += 1) {
		if (days[i]!.tokens > 0) {
			if (runStart < 0) runStart = i;
			const length = i - runStart + 1;
			if (length > longestStreak) {
				longestStreak = length;
				longestStart = runStart;
				longestEnd = i;
			}
		} else {
			runStart = -1;
		}
	}
	if (longestStreak <= 0) return { currentStreak, longestStreak: 0 };
	const startLabel = dateKeyToMonthDay(days[longestStart]!.date);
	const endLabel = dateKeyToMonthDay(days[longestEnd]!.date);
	return {
		currentStreak,
		longestStreak,
		longestStreakRange: startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`,
	};
}

export function weekdayKeyOf(ts: number): WeekdayKey {
	return WEEKDAY_KEYS[new Date(ts).getDay()] ?? "sun";
}

export function computeMostActiveWeekday(windowRecords: readonly UsageRecord[]): { mostActiveWeekday: WeekdayKey; mostActiveWeekdayShare: number } {
	const sums = new Map<WeekdayKey, number>();
	let total = 0;
	for (const rec of windowRecords) {
		const key = weekdayKeyOf(rec.ts);
		sums.set(key, (sums.get(key) ?? 0) + rec.tokens);
		total += rec.tokens;
	}
	let best: WeekdayKey = "sun";
	let bestValue = -1;
	for (const key of WEEKDAY_KEYS) {
		const value = sums.get(key) ?? 0;
		if (value > bestValue) {
			bestValue = value;
			best = key;
		}
	}
	return { mostActiveWeekday: best, mostActiveWeekdayShare: total > 0 && bestValue > 0 ? bestValue / total : 0 };
}

export interface UsageHourStats {
	busiestHourLabel: string;
	busiestHourTokens: number;
	topHoursShare: number;
	topHoursRangeLabel: string;
	/** 最忙的连续 2 小时窗口的起始小时（0–23），无数据时为 null。 */
	topHoursStart: number | null;
	quietestHourLabel: string;
}

/** 24 小时分布的关键结论：最忙/最闲小时，以及 24 个长度为 2 的连续窗口（含 23→0）中 token 之和最大的一个。 */
export function computeHourStats(hourDistribution: readonly UsageBucket[]): UsageHourStats {
	const values: number[] = [];
	const labels: string[] = [];
	for (let h = 0; h < 24; h += 1) {
		const bucket = hourDistribution.find((b) => b.key === String(h));
		values.push(Math.max(0, safeNumber(bucket?.tokens ?? 0)));
		labels.push(bucket?.label ?? hourBucketLabel(h));
	}
	const total = values.reduce((sum, value) => sum + value, 0);
	let busiestTokens = 0;
	let busiestHour = -1;
	for (let h = 0; h < 24; h += 1) {
		if (values[h]! > busiestTokens) {
			busiestTokens = values[h]!;
			busiestHour = h;
		}
	}
	let quietestTokens = Infinity;
	let quietestHour = -1;
	for (let h = 0; h < 24; h += 1) {
		if (values[h]! > 0 && values[h]! < quietestTokens) {
			quietestTokens = values[h]!;
			quietestHour = h;
		}
	}
	let bestSum = 0;
	let bestStart = -1;
	for (let start = 0; start < 24; start += 1) {
		const sum = values[start]! + values[(start + 1) % 24]!;
		if (sum > bestSum) {
			bestSum = sum;
			bestStart = start;
		}
	}
	if (total <= 0 || bestSum <= 0) {
		return { busiestHourLabel: "-", busiestHourTokens: 0, topHoursShare: 0, topHoursRangeLabel: "-", topHoursStart: null, quietestHourLabel: "-" };
	}
	return {
		busiestHourLabel: busiestHour >= 0 ? labels[busiestHour]! : "-",
		busiestHourTokens: busiestTokens,
		topHoursShare: clamp01(bestSum / total),
		topHoursRangeLabel: `${labels[bestStart]!}–${labels[(bestStart + 2) % 24]!}`,
		topHoursStart: bestStart,
		quietestHourLabel: quietestHour >= 0 ? labels[quietestHour]! : "-",
	};
}

/** 当前窗口 buckets 里 token 最大的桶 label；全 0 或空时返回 "-"。 */
export function computeMostActiveLabel(buckets: readonly UsageBucket[]): string {
	let max = 0;
	let label = "-";
	for (const bucket of buckets) {
		if (bucket.tokens > max) {
			max = bucket.tokens;
			label = bucket.label;
		}
	}
	return max > 0 ? label : "-";
}

/** 平均线（每个桶的参考值）。 */
export function computeAverageLine(params: {
	range: UsageRangeKey;
	isCustom: boolean;
	last30DaysTokens: number;
	windowTokens: number;
	bucketCount: number;
}): number {
	const last30 = Math.max(0, safeNumber(params.last30DaysTokens));
	if (!params.isCustom && params.range === "1") return last30 / (HOUR_DISTRIBUTION_DAYS * 24);
	if (!params.isCustom && params.range !== "all") return last30 / HOUR_DISTRIBUTION_DAYS;
	return params.bucketCount > 0 ? Math.max(0, safeNumber(params.windowTokens)) / params.bucketCount : 0;
}

/* ────────────────────────────── CSV 与请求 URL ────────────────────────────── */

/**
 * 防止电子表格把单元格当公式解析（CSV injection）：以 = + - @、制表符或回车开头的文本前置单引号。
 * 对普通文本、日期与数字不产生任何变化。
 */
export function sanitizeCsvCell(value: string): string {
	return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export function escapeCsvField(value: string): string {
	const safe = sanitizeCsvCell(value);
	return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 生成导出 CSV（默认带 UTF-8 BOM，CRLF 换行，按时间升序）。 */
export function buildUsageCsv(records: readonly UsageRecord[], options: { bom?: boolean } = {}): string {
	const lines: string[] = [USAGE_CSV_HEADERS.map(escapeCsvField).join(",")];
	const sorted = [...records].sort((a, b) => a.ts - b.ts);
	for (const rec of sorted) {
		const fields = [
			new Date(rec.ts).toISOString(),
			rec.model,
			rec.provider,
			rec.cwd,
			String(rec.input),
			String(rec.output),
			String(rec.cacheRead),
			String(rec.cacheWrite),
			String(rec.tokens),
			(rec.hasCost ? rec.cost : 0).toFixed(6),
		];
		lines.push(fields.map(escapeCsvField).join(","));
	}
	return (options.bom === false ? "" : USAGE_CSV_BOM) + lines.join("\r\n");
}

export interface UsageApiQuery {
	range?: UsageRangeKey | string | null;
	from?: string | null;
	to?: string | null;
	format?: "csv" | "json" | null;
	force?: boolean;
}

/** 构造 /api/usage 查询串（客户端请求与导出下载共用）。 */
export function buildUsageApiUrl(query: UsageApiQuery = {}): string {
	const params = new URLSearchParams();
	const hasCustom = isValidDateKey(query.from) && isValidDateKey(query.to);
	const range = hasCustom ? "all" : normalizeUsageRange(query.range);
	params.set("range", range);
	if (hasCustom) {
		params.set("from", query.from as string);
		params.set("to", query.to as string);
	}
	if (query.format) params.set("format", query.format);
	if (query.force) params.set("force", "1");
	return `/api/usage?${params.toString()}`;
}

/** 导出文件名后缀：自定义用 `from_to`，否则用 range（如 `30d` / `all`）。 */
export function usageExportSuffix(payload: Pick<UsageStatsPayloadWithCustom, "range" | "customFrom" | "customTo" | "isCustomRange">): string {
	if (payload.customFrom && payload.customTo) return `${payload.customFrom}_${payload.customTo}`;
	return payload.range === "all" ? "all" : `${payload.range}d`;
}
