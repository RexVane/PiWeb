/**
 * Pi 用量统计（仅 Node 端）：流式扫描本机 Pi 会话日志 `getAgentDir()/sessions/**\/*.jsonl` 并按区间聚合。
 *
 * 性能要点：
 * - 逐行流式读取（fs.createReadStream + readline），绝不整文件 readFile；
 * - 先按 `line.includes('"usage"')` 快筛，命中才 JSON.parse（坏行 try/catch 跳过）；
 * - 首行会话头单独读取以取得 cwd；
 * - 按文件 (mtimeMs, size) 缓存提取出的紧凑记录；单次扫描最多 4 个文件并发；
 * - 全局扫描结果缓存 15 秒（force 可跳过）。
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { getAgentDir } from "./agent-paths";
import {
	buildActivityDaily,
	buildBreakdownByModel,
	buildBreakdownByProject,
	buildBreakdownByType,
	buildHourDistribution,
	buildUsageBuckets,
	computeAverageLine,
	computeHourStats,
	computeMostActiveLabel,
	computeMostActiveWeekday,
	computeStreaks,
	computeTotalsFromWindow,
	recordsInSortedWindow,
	HOUR_DISTRIBUTION_DAYS,
	isPlausibleTimestamp,
	isValidDateKey,
	localDateKey,
	localDayStart,
	makeLocalDayTs,
	normalizeUsageRange,
	planUsageWindow,
	shiftLocalDays,
	sumTokensInRange,
	type UsageRecord,
	type UsageStatsPayloadWithCustom,
} from "./usage-stats-shared";

export interface UsageStatsOptions {
	range?: string | null;
	from?: string | null;
	to?: string | null;
	/** 测试注入的固定“当前时刻”；缺省 Date.now()。 */
	now?: number;
	/** 测试或调用方显式指定的 agent 目录；缺省 getAgentDir()（支持 PI_CODING_AGENT_DIR 重定向）。 */
	agentDir?: string;
	/** 跳过 15 秒全局扫描缓存，强制重新 stat 文件（文件内容未变仍命中文件缓存）。 */
	force?: boolean;
}

export interface UsageReport {
	payload: UsageStatsPayloadWithCustom;
	/** 当前窗口内的记录（按时间升序），供 CSV 导出使用。 */
	records: UsageRecord[];
}

export interface UsageScanResult {
	records: UsageRecord[];
	filesScanned: number;
}

const SCAN_CACHE_TTL_MS = 15_000;
const MAX_CONCURRENT_FILES = 4;
const MAX_FILE_CACHE_ENTRIES = 4000;
const COST_BASIS_NOTE = "费用按会话日志里记录的 API 单价估算，并非实际账单；仅统计本机 Pi 会话，时间按本地时区。";

interface FileCacheEntry {
	mtimeMs: number;
	size: number;
	records: UsageRecord[];
}

const fileCache = new Map<string, FileCacheEntry>();
let scanCache: { dir: string; at: number; promise: Promise<UsageScanResult> } | null = null;

/** 清空内存缓存（测试隔离用）。 */
export function clearUsageScanCache(): void {
	fileCache.clear();
	scanCache = null;
}

function positiveNumber(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function timestampToMs(value: unknown): number | null {
	if (typeof value === "number") {
		if (!Number.isFinite(value) || value <= 0) return null;
		return value > 1e12 ? value : value * 1000;
	}
	if (typeof value === "string" && value.trim()) {
		const trimmed = value.trim();
		if (/^\d+$/.test(trimmed)) {
			const num = Number(trimmed);
			if (!Number.isFinite(num) || num <= 0) return null;
			return num > 1e12 ? num : num * 1000;
		}
		const parsed = Date.parse(trimmed);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	}
	return null;
}

/**
 * 时间戳优先 entry.timestamp，无效时回退 message.timestamp；>1e12 视为毫秒，否则秒×1000。
 * 落在 2000–2100 年之外的极端时间戳（脏数据 / 单位写错）一律视为无效并回退，避免生成异常日期。
 */
export function parseRecordTimestamp(primary: unknown, fallback?: unknown): number | null {
	const first = timestampToMs(primary);
	if (first !== null && isPlausibleTimestamp(first)) return first;
	const second = timestampToMs(fallback);
	return second !== null && isPlausibleTimestamp(second) ? second : null;
}

function parseSessionHeaderCwd(line: string): string {
	try {
		const header = JSON.parse(line) as { type?: unknown; cwd?: unknown };
		if (header && header.type === "session" && typeof header.cwd === "string") return header.cwd;
	} catch {
		/* 首行不是合法 JSON 时当作无 cwd 的日志继续扫描 */
	}
	return "";
}

/** 从一行 JSONL 中提取 assistant usage 记录；不是目标行或结构非法时返回 null。 */
export function extractUsageRecord(line: string, headerCwd = ""): UsageRecord | null {
	if (!line.includes('"usage"')) return null;
	let entry: Record<string, unknown>;
	try {
		entry = JSON.parse(line) as Record<string, unknown>;
	} catch {
		return null;
	}
	if (!entry || typeof entry !== "object" || entry.type !== "message") return null;
	const message = entry.message as Record<string, unknown> | undefined;
	if (!message || typeof message !== "object" || message.role !== "assistant") return null;
	const usage = message.usage as Record<string, unknown> | undefined;
	if (!usage || typeof usage !== "object") return null;
	const ts = parseRecordTimestamp(entry.timestamp, message.timestamp);
	if (ts === null) return null;
	const input = positiveNumber(usage.input);
	const output = positiveNumber(usage.output);
	const cacheRead = positiveNumber(usage.cacheRead);
	const cacheWrite = positiveNumber(usage.cacheWrite);
	const reasoning = positiveNumber(usage.reasoning);
	const sum = input + output + cacheRead + cacheWrite;
	const reportedTotal = positiveNumber(usage.totalTokens);
	const tokens = reportedTotal > 0 ? reportedTotal : sum;
	const costObj = usage.cost && typeof usage.cost === "object" ? (usage.cost as Record<string, unknown>) : null;
	const totalCost = costObj ? costObj.total : undefined;
	const hasCost = typeof totalCost === "number" && Number.isFinite(totalCost) && totalCost > 0;
	const cost = hasCost ? (totalCost as number) : 0;
	const model = typeof message.model === "string" ? message.model : "";
	const provider = typeof message.provider === "string" ? message.provider : "";
	const cwd = headerCwd || (typeof entry.cwd === "string" ? entry.cwd : "");
	return { ts, model, provider, cwd, input, output, cacheRead, cacheWrite, reasoning, cost, hasCost, tokens };
}

/** 流式读取单个会话 JSONL 文件，返回其中的 assistant usage 记录。 */
export async function scanSessionFile(filePath: string): Promise<UsageRecord[]> {
	const records: UsageRecord[] = [];
	const stream = fs.createReadStream(filePath, { encoding: "utf8" });
	const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
	let firstLine = true;
	let headerCwd = "";
	try {
		for await (const rawLine of rl) {
			const line = firstLine ? rawLine.replace(/^\uFEFF/, "") : rawLine;
			if (firstLine) {
				firstLine = false;
				headerCwd = parseSessionHeaderCwd(line);
				if (!line.includes('"usage"')) continue;
			}
			if (!line.includes('"usage"')) continue;
			try {
				const record = extractUsageRecord(line, headerCwd);
				if (record) records.push(record);
			} catch {
				/* 结构异常的行跳过，不影响其余记录 */
			}
		}
	} catch {
		/* 读取中断（截断/权限）时保留已解析出的记录 */
	} finally {
		rl.close();
		stream.destroy();
	}
	return records;
}

async function listJsonlFiles(dir: string): Promise<string[]> {
	const out: string[] = [];
	async function walk(current: string): Promise<void> {
		let entries: fs.Dirent[];
		try {
			entries = await fsp.readdir(current, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) await walk(full);
			else if (entry.isFile() && entry.name.toLowerCase().endsWith(".jsonl")) out.push(full);
		}
	}
	await walk(dir);
	out.sort();
	return out;
}

async function scanFileCached(filePath: string): Promise<UsageRecord[]> {
	let stat: fs.Stats;
	try {
		stat = await fsp.stat(filePath);
	} catch {
		return [];
	}
	if (!stat.isFile()) return [];
	const cached = fileCache.get(filePath);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.records;
	const records = await scanSessionFile(filePath);
	if (fileCache.size >= MAX_FILE_CACHE_ENTRIES && !fileCache.has(filePath)) {
		const oldest = fileCache.keys().next().value;
		if (oldest !== undefined) fileCache.delete(oldest);
	}
	fileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, records });
	return records;
}

async function scanFilesPool(files: readonly string[], limit: number): Promise<{ records: UsageRecord[]; filesScanned: number }> {
	const perFile: UsageRecord[][] = new Array(files.length);
	let cursor = 0;
	const workerCount = Math.min(limit, Math.max(1, files.length));
	const workers = Array.from({ length: workerCount }, async () => {
		while (true) {
			const index = cursor;
			cursor += 1;
			if (index >= files.length) break;
			perFile[index] = await scanFileCached(files[index]!);
		}
	});
	await Promise.all(workers);
	const records: UsageRecord[] = [];
	for (const list of perFile) {
		if (!list) continue;
		for (const record of list) records.push(record);
	}
	records.sort((a, b) => a.ts - b.ts);
	return { records, filesScanned: files.length };
}

/** 扫描 agent 目录下全部会话日志（带 15 秒全局缓存与按文件缓存）。 */
export async function scanUsageRecords(agentDir?: string, options: { force?: boolean; now?: number } = {}): Promise<UsageScanResult> {
	const dir = path.resolve(agentDir ?? getAgentDir());
	const nowMs = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
	if (!options.force && scanCache && scanCache.dir === dir && nowMs - scanCache.at < SCAN_CACHE_TTL_MS) {
		return scanCache.promise;
	}
	const promise = (async () => {
		const files = await listJsonlFiles(path.join(dir, "sessions"));
		return scanFilesPool(files, MAX_CONCURRENT_FILES);
	})();
	scanCache = { dir, at: nowMs, promise };
	try {
		return await promise;
	} catch (error) {
		if (scanCache && scanCache.promise === promise) scanCache = null;
		throw error;
	}
}

/** 扫描并聚合出完整用量报告（payload + 当前窗口记录）。 */
export async function getUsageReport(options: UsageStatsOptions = {}): Promise<UsageReport> {
	const now = typeof options.now === "number" && Number.isFinite(options.now) ? options.now : Date.now();
	const requestedRange = normalizeUsageRange(options.range);
	const customFrom = isValidDateKey(options.from) ? options.from : null;
	const customTo = isValidDateKey(options.to) ? options.to : null;
	const fromTs = customFrom ? makeLocalDayTs(customFrom, false) : null;
	const toTs = customTo ? makeLocalDayTs(customTo, true) : null;
	const customValid = fromTs !== null && toTs !== null && fromTs <= toTs;

	const scan = await scanUsageRecords(options.agentDir, { force: options.force, now });
	const records = scan.records;
	const earliestTs = records.length > 0 ? records[0]!.ts : null;
	const plan = planUsageWindow({
		range: requestedRange,
		now,
		earliestTs,
		customFrom: customValid ? customFrom : null,
		customTo: customValid ? customTo : null,
	});
	const isCustom = customValid;

	const windowRecords = recordsInSortedWindow(records, plan.from, plan.to);
	const totals = computeTotalsFromWindow(windowRecords);
	const breakdownByModel = buildBreakdownByModel(windowRecords, totals.tokens);
	const buckets = buildUsageBuckets(windowRecords, plan.from, plan.to, plan.buckets, breakdownByModel);
	const previousRecords = plan.previousFrom === null || plan.previousTo === null
		? null : recordsInSortedWindow(records, plan.previousFrom, plan.previousTo);
	const previousTotals = previousRecords && computeTotalsFromWindow(previousRecords);
	const previousBuckets =
		previousRecords && plan.previousFrom !== null && plan.previousTo !== null && plan.previousBuckets.length > 0
			? buildUsageBuckets(previousRecords, plan.previousFrom, plan.previousTo, plan.previousBuckets)
			: [];

	const todayStart = localDayStart(now);
	const last30Start = shiftLocalDays(todayStart, -(HOUR_DISTRIBUTION_DAYS - 1));
	const sameWindow = plan.from === last30Start && plan.to === now;
	const last30Records = sameWindow ? windowRecords : recordsInSortedWindow(records, last30Start, now);
	const last30Totals = sameWindow ? totals : computeTotalsFromWindow(last30Records);
	const heroTodayTokens = sumTokensInRange(last30Records, todayStart, now);
	const averageLinePerBucket = computeAverageLine({
		range: requestedRange,
		isCustom,
		last30DaysTokens: last30Totals.tokens,
		windowTokens: totals.tokens,
		bucketCount: buckets.length,
	});

	const breakdownByProject = buildBreakdownByProject(windowRecords, totals.tokens);
	const breakdownByType = buildBreakdownByType(windowRecords);
	const activityDaily = buildActivityDaily(records, now);
	const hourDistribution = buildHourDistribution(last30Records, now);
	const streaks = computeStreaks(activityDaily, localDateKey(now));
	const weekday = computeMostActiveWeekday(windowRecords);
	const hourStats = computeHourStats(hourDistribution);
	const mostActiveLabel = computeMostActiveLabel(buckets);

	const activeDayKeys = new Set<string>();
	for (const record of windowRecords) {
		if (record.tokens > 0) activeDayKeys.add(localDateKey(record.ts));
	}
	const activeDays = activeDayKeys.size;
	const totalDaysWindow = plan.totalDaysWindow;
	const dailyAverageActiveTokens = activeDays > 0 ? Math.round(totals.tokens / activeDays) : 0;

	const payload: UsageStatsPayloadWithCustom = {
		generatedAt: now,
		range: isCustom ? "all" : requestedRange,
		granularity: plan.granularity,
		// 自定义区间回显实际生效的本地起止日期（极端跨度会被截断到 MAX_USAGE_RANGE_DAYS 内）。
		...(isCustom ? { customFrom: localDateKey(plan.from), customTo: localDateKey(plan.to), isCustomRange: true } : {}),
		heroTodayTokens,
		last30DaysTokens: last30Totals.tokens,
		last30DaysCost: last30Totals.cost,
		last30DaysUnpricedTokens: last30Totals.unpricedTokens,
		totals,
		previousTotals,
		buckets,
		previousBuckets,
		averageLinePerBucket,
		breakdownByModel,
		breakdownByProject,
		breakdownByType,
		activityDaily,
		hourDistribution,
		stats: {
			activeDays,
			totalDaysWindow,
			dailyAverageActiveTokens,
			currentStreak: streaks.currentStreak,
			longestStreak: streaks.longestStreak,
			...(streaks.longestStreakRange ? { longestStreakRange: streaks.longestStreakRange } : {}),
			mostActiveWeekday: weekday.mostActiveWeekday,
			mostActiveWeekdayShare: weekday.mostActiveWeekdayShare,
			busiestHourLabel: hourStats.busiestHourLabel,
			busiestHourTokens: hourStats.busiestHourTokens,
			topHoursShare: hourStats.topHoursShare,
			topHoursRangeLabel: hourStats.topHoursRangeLabel,
			quietestHourLabel: hourStats.quietestHourLabel,
			mostActiveLabel,
		},
		costBasisNote: COST_BASIS_NOTE,
		filesScanned: scan.filesScanned,
		messageCount: windowRecords.length,
	};
	return { payload, records: windowRecords };
}
