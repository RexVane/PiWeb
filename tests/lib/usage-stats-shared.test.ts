/**
 * 用量统计纯函数：桶切分、上期窗口、streak、24h 与跨午夜 top2 窗口、0 除保护、格式化、CSV。
 */
import { describe, expect, it } from "vitest";
import {
	ACTIVITY_DAYS,
	ACTIVE_SESSION_GAP_MS,
	buildActivityDaily,
	buildBreakdownByModel,
	buildBreakdownByProject,
	buildBreakdownByType,
	buildHourDistribution,
	buildUsageApiUrl,
	buildUsageBuckets,
	buildUsageCsv,
	cacheHitRatePercent,
	calendarDaysBetween,
	computeAverageLine,
	computeHourStats,
	computeMostActiveLabel,
	computeMostActiveWeekday,
	computeStreaks,
	computeTotalsFromWindow,
	dateKeyToMonthDay,
	describeUsageWindow,
	recordsInSortedWindow,
	formatChangePercent,
	formatCompactNumber,
	formatCountdownParts,
	formatDecimal,
	formatInteger,
	formatUsd,
	isPlausibleTimestamp,
	localDateKey,
	localDayStart,
	localHour,
	localMonthKey,
	localizeHourLabel,
	MAX_USAGE_RANGE_DAYS,
	makeLocalDayTs,
	monthKeyToLabel,
	normalizeUsageRange,
	parseResetAt,
	pathBasename,
	planUsageWindow,
	sanitizeCsvCell,
	shareToPercent,
	shiftLocalDays,
	USAGE_CSV_BOM,
	USAGE_CSV_HEADERS,
	usageExportSuffix,
	type UsageRecord,
} from "@/lib/usage-stats-shared";

const NOW = new Date(2026, 9, 20, 16, 30, 0, 0).getTime(); // 2026-10-20 16:30 本地时间（周二）
const TODAY_START = localDayStart(NOW);

function computeTotals(records: UsageRecord[], from: number, to: number) {
	return computeTotalsFromWindow(recordsInSortedWindow([...records].sort((a, b) => a.ts - b.ts), from, to));
}

function record(overrides: Partial<UsageRecord> & { ts: number }): UsageRecord {
	const input = overrides.input ?? 0;
	const output = overrides.output ?? 0;
	const cacheRead = overrides.cacheRead ?? 0;
	const cacheWrite = overrides.cacheWrite ?? 0;
	const tokens = overrides.tokens ?? input + output + cacheRead + cacheWrite;
	const cost = overrides.cost ?? 0;
	return {
		model: "grok-4.7",
		provider: "xai",
		cwd: "/ws/project-a",
		input,
		output,
		cacheRead,
		cacheWrite,
		reasoning: overrides.reasoning ?? 0,
		cost,
		hasCost: overrides.hasCost ?? cost > 0,
		...overrides,
		tokens,
	};
}

describe("planUsageWindow：range=1（今天，每小时桶）", () => {
	const plan = planUsageWindow({ range: "1", now: NOW });

	it("窗口是今天 00:00 至今，桶为 0..当前小时 共 17 个", () => {
		expect(plan.from).toBe(TODAY_START);
		expect(plan.to).toBe(NOW);
		expect(plan.granularity).toBe("hour");
		expect(plan.buckets).toHaveLength(17);
		expect(plan.buckets[0]).toMatchObject({ key: `${localDateKey(NOW)}-00`, label: "0时" });
		expect(plan.buckets[16]).toMatchObject({ key: `${localDateKey(NOW)}-16`, label: "16时" });
		expect(plan.totalDaysWindow).toBe(1);
		expect(plan.isCustom).toBe(false);
	});

	it("上期窗口是昨天 00:00 至 now - 86400000，昨天桶 0..当前小时", () => {
		expect(plan.previousFrom).toBe(shiftLocalDays(TODAY_START, -1));
		expect(plan.previousTo).toBe(NOW - 86_400_000);
		expect(plan.previousBuckets).toHaveLength(17);
		expect(plan.previousBuckets[0]!.key).toBe(`${localDateKey(shiftLocalDays(TODAY_START, -1))}-00`);
		expect(plan.previousBuckets[16]!.label).toBe("16时");
	});
});

describe("planUsageWindow：N 天范围", () => {
	for (const [range, days] of [
		["7", 7],
		["30", 30],
		["90", 90],
		["365", 365],
	] as const) {
		it(`range=${range} 含今天共 ${days} 个自然日桶，上期为再往前 ${days} 天`, () => {
			const plan = planUsageWindow({ range, now: NOW });
			expect(plan.granularity).toBe("day");
			expect(plan.buckets).toHaveLength(days);
			const start = shiftLocalDays(TODAY_START, -(days - 1));
			expect(plan.from).toBe(start);
			expect(plan.to).toBe(NOW);
			expect(plan.buckets[0]!.key).toBe(localDateKey(start));
			expect(plan.buckets[0]!.label).toBe(dateKeyToMonthDay(localDateKey(start)));
			expect(plan.buckets[days - 1]!.key).toBe(localDateKey(NOW));
			expect(plan.totalDaysWindow).toBe(days);
			expect(plan.previousFrom).toBe(shiftLocalDays(start, -days));
			expect(plan.previousTo).toBe(start - 1);
			expect(plan.previousBuckets).toHaveLength(days);
			expect(plan.previousBuckets[0]!.key).toBe(localDateKey(shiftLocalDays(start, -days)));
			expect(plan.previousBuckets[plan.previousBuckets.length - 1]!.end).toBe(start - 1);
		});
	}
});

describe("planUsageWindow：all 与自定义日期", () => {
	it("all 无数据时回落到 today-29 起的 30 个日桶，无上期", () => {
		const plan = planUsageWindow({ range: "all", now: NOW, earliestTs: null });
		expect(plan.granularity).toBe("day");
		expect(plan.buckets).toHaveLength(30);
		expect(plan.from).toBe(shiftLocalDays(TODAY_START, -29));
		expect(plan.previousFrom).toBeNull();
		expect(plan.previousBuckets).toEqual([]);
		expect(plan.totalDaysWindow).toBe(30);
	});

	it("all 跨度 ≤92 天按天桶，起点取最早记录当日 00:00", () => {
		const earliest = new Date(2026, 8, 1, 13, 45).getTime(); // 9/1
		const plan = planUsageWindow({ range: "all", now: NOW, earliestTs: earliest });
		expect(plan.granularity).toBe("day");
		expect(plan.from).toBe(new Date(2026, 8, 1).getTime());
		expect(plan.totalDaysWindow).toBe(calendarDaysBetween(plan.from, NOW) + 1);
		expect(plan.buckets).toHaveLength(plan.totalDaysWindow);
	});

	it("all 跨度 >92 天按月桶，key 为 YYYY-MM、label 为 YYYY/M", () => {
		const earliest = new Date(2025, 0, 5, 8, 0).getTime(); // 2025-01-05
		const plan = planUsageWindow({ range: "all", now: NOW, earliestTs: earliest });
		expect(plan.granularity).toBe("month");
		expect(plan.buckets[0]).toMatchObject({ key: "2025-01", label: "2025/1" });
		expect(plan.buckets[plan.buckets.length - 1]).toMatchObject({ key: "2026-10", label: "2026/10" });
		expect(plan.buckets).toHaveLength(22);
	});

	it("自定义日期 ≤92 天用天桶，端点覆盖 00:00:00 至 23:59:59.999", () => {
		const plan = planUsageWindow({ range: "30", now: NOW, customFrom: "2026-10-01", customTo: "2026-10-10" });
		expect(plan.isCustom).toBe(true);
		expect(plan.granularity).toBe("day");
		expect(plan.buckets).toHaveLength(10);
		expect(plan.from).toBe(new Date(2026, 9, 1, 0, 0, 0, 0).getTime());
		expect(plan.to).toBe(new Date(2026, 9, 10, 23, 59, 59, 999).getTime());
		expect(plan.buckets[0]!.key).toBe("2026-10-01");
		expect(plan.buckets[9]!.key).toBe("2026-10-10");
		expect(plan.previousFrom).toBeNull();
		expect(plan.previousBuckets).toEqual([]);
	});

	it("自定义日期 >92 天用 7 天一桶的周桶，label 为起始 M/D", () => {
		const plan = planUsageWindow({ range: "30", now: NOW, customFrom: "2026-01-01", customTo: "2026-06-30" });
		expect(plan.isCustom).toBe(true);
		expect(plan.granularity).toBe("week");
		expect(plan.buckets).toHaveLength(Math.ceil(181 / 7));
		expect(plan.buckets[0]).toMatchObject({ key: "2026-01-01", label: "1/1" });
		expect(plan.buckets[1]!.label).toBe("1/8");
		expect(plan.buckets[plan.buckets.length - 1]!.end).toBe(plan.to);
	});

	it("非法日期（2/30、13 月）回退到 range 规划", () => {
		expect(makeLocalDayTs("2026-02-30", false)).toBeNull();
		expect(makeLocalDayTs("2026-13-01", false)).toBeNull();
		expect(makeLocalDayTs("2026-1-1", false)).toBeNull();
		expect(makeLocalDayTs("2026-10-10", true)).toBe(new Date(2026, 9, 10, 23, 59, 59, 999).getTime());
		const bogus = planUsageWindow({ range: "7", now: NOW, customFrom: "2026-02-30", customTo: "2026-03-05" });
		expect(bogus.isCustom).toBe(false);
		expect(bogus.buckets).toHaveLength(7);
		const reversed = planUsageWindow({ range: "7", now: NOW, customFrom: "2026-10-10", customTo: "2026-10-01" });
		expect(reversed.isCustom).toBe(false);
		expect(reversed.buckets).toHaveLength(7);
	});

	it("normalizeUsageRange 非法值归一为 30", () => {
		expect(normalizeUsageRange("7")).toBe("7");
		expect(normalizeUsageRange("all")).toBe("all");
		expect(normalizeUsageRange("99")).toBe("30");
		expect(normalizeUsageRange(null)).toBe("30");
		expect(normalizeUsageRange(undefined)).toBe("30");
	});
});

describe("极端日期与时间戳保护（不会生成海量桶）", () => {
	it("自定义跨度超过 3660 天时截断为最近 3660 天，周桶数量有上限", () => {
		const plan = planUsageWindow({ range: "30", now: NOW, customFrom: "1970-01-01", customTo: "2026-10-20" });
		expect(plan.isCustom).toBe(true);
		expect(plan.granularity).toBe("week");
		expect(plan.totalDaysWindow).toBe(MAX_USAGE_RANGE_DAYS);
		expect(plan.from).toBe(shiftLocalDays(TODAY_START, -(MAX_USAGE_RANGE_DAYS - 1)));
		expect(plan.to).toBe(new Date(2026, 9, 20, 23, 59, 59, 999).getTime());
		expect(plan.buckets).toHaveLength(Math.ceil(MAX_USAGE_RANGE_DAYS / 7));
		expect(plan.buckets.length).toBeLessThanOrEqual(523);
		expect(plan.buckets[0]!.key).toBe(localDateKey(plan.from));
		expect(plan.buckets[plan.buckets.length - 1]!.end).toBe(plan.to);
		expect(plan.previousFrom).toBeNull();
	});

	it("超远的单日自定义区间（9999-12-31）只有 1 个桶，不会崩溃", () => {
		const plan = planUsageWindow({ range: "30", now: NOW, customFrom: "9999-12-31", customTo: "9999-12-31" });
		expect(plan.isCustom).toBe(true);
		expect(plan.buckets).toHaveLength(1);
		expect(plan.buckets[0]!.key).toBe("9999-12-31");
		expect(plan.totalDaysWindow).toBe(1);
	});

	it("all 遇到 1970 年等极端最早时间戳时只回溯 3660 天，月桶数量有上限", () => {
		const plan = planUsageWindow({ range: "all", now: NOW, earliestTs: Date.UTC(1970, 0, 2) });
		expect(plan.granularity).toBe("month");
		expect(plan.totalDaysWindow).toBe(MAX_USAGE_RANGE_DAYS);
		expect(plan.from).toBe(shiftLocalDays(TODAY_START, -(MAX_USAGE_RANGE_DAYS - 1)));
		expect(plan.buckets.length).toBeGreaterThan(100);
		expect(plan.buckets.length).toBeLessThanOrEqual(123);
		expect(plan.buckets[0]!.key).toBe(localMonthKey(plan.from));
		expect(plan.buckets[plan.buckets.length - 1]).toMatchObject({ key: "2026-10", label: "2026/10" });
		expect(plan.previousFrom).toBeNull();
		expect(plan.previousBuckets).toEqual([]);
	});

	it("all 的 earliestTs 为 NaN / Infinity / 负数或 0 时回落 30 天", () => {
		for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0]) {
			const plan = planUsageWindow({ range: "all", now: NOW, earliestTs: bad });
			expect(plan.buckets).toHaveLength(30);
			expect(plan.from).toBe(shiftLocalDays(TODAY_START, -29));
			expect(plan.granularity).toBe("day");
		}
	});

	it("isPlausibleTimestamp 只接受 2000–2100 年之间的有限时间戳", () => {
		expect(isPlausibleTimestamp(new Date(2000, 0, 1).getTime())).toBe(true);
		expect(isPlausibleTimestamp(NOW)).toBe(true);
		expect(isPlausibleTimestamp(new Date(2100, 0, 1, 23, 59).getTime())).toBe(true);
		expect(isPlausibleTimestamp(new Date(1999, 11, 31, 23, 59, 59).getTime())).toBe(false);
		expect(isPlausibleTimestamp(1)).toBe(false);
		expect(isPlausibleTimestamp(0)).toBe(false); // 0 即 1970 年，必为 false
		expect(isPlausibleTimestamp(new Date(2100, 0, 3).getTime())).toBe(false);
		expect(isPlausibleTimestamp(Number.NaN)).toBe(false);
		expect(isPlausibleTimestamp(Number.POSITIVE_INFINITY)).toBe(false);
		expect(isPlausibleTimestamp("1700000000000")).toBe(false);
	});

	it("自定义日期按本地时区首日 00:00 至末日 23:59:59.999 取数", () => {
		const plan = planUsageWindow({ range: "30", now: NOW, customFrom: "2026-10-10", customTo: "2026-10-12" });
		const records = [
			record({ ts: new Date(2026, 9, 10, 0, 0, 0, 0).getTime(), input: 10 }),
			record({ ts: new Date(2026, 9, 12, 23, 59, 59, 999).getTime(), input: 20 }),
			record({ ts: new Date(2026, 9, 9, 23, 59, 59, 999).getTime(), input: 40 }), // 前一天本地 23:59:59.999：排除
			record({ ts: new Date(2026, 9, 13, 0, 0, 0, 0).getTime(), input: 80 }), // 后一天本地 00:00：排除
		];
		expect(computeTotals(records, plan.from, plan.to).tokens).toBe(30);
		const buckets = buildUsageBuckets(records, plan.from, plan.to, plan.buckets);
		expect(buckets.map((item) => [item.key, item.tokens])).toEqual([
			["2026-10-10", 10],
			["2026-10-11", 0],
			["2026-10-12", 20],
		]);
		expect(recordsInSortedWindow([...records].sort((a, b) => a.ts - b.ts), plan.from, plan.to)).toHaveLength(2);
	});
});

describe("computeTotals 与桶累加", () => {
	const t0 = TODAY_START + 9 * 3_600_000;
	const records = [
		record({ ts: t0 + 60_000, input: 100, output: 50, cacheRead: 30, cost: 0.01 }),
		record({ ts: t0 + 3 * 60_000, input: 10, output: 5, cacheRead: 0, cacheWrite: 20, reasoning: 7, cost: 0, hasCost: false }),
		record({ ts: t0 + 13 * 60_000, input: 40, output: 10, cost: 0.02 }),
		record({ ts: t0 + 14 * 60_000 + 30_000, input: 5, output: 5, cost: 0.005 }),
		record({ ts: TODAY_START - 1, input: 999 }), // 窗口外
	];

	it("累加 token 各部分、请求数、费用与未定价 token", () => {
		const totals = computeTotals(records, TODAY_START, NOW);
		expect(totals.tokens).toBe(180 + 35 + 50 + 10);
		expect(totals.input).toBe(155);
		expect(totals.output).toBe(70);
		expect(totals.cacheRead).toBe(30);
		expect(totals.cacheWrite).toBe(20);
		expect(totals.reasoning).toBe(7);
		expect(totals.requests).toBe(4);
		expect(totals.cost).toBeCloseTo(0.035, 10);
		expect(totals.unpricedTokens).toBe(35);
	});

	it("activeMs 只累加间隔小于 5 分钟的相邻记录；恰为 5 分钟不计", () => {
		const totals = computeTotals(records, TODAY_START, NOW);
		// t0+1m → t0+3m：2 分钟；t0+3m → t0+13m：10 分钟不计；t0+13m → t0+14m30s：1.5 分钟
		expect(totals.activeMs).toBe(2 * 60_000 + 90_000);
		const edge = computeTotals([record({ ts: t0 }), record({ ts: t0 + ACTIVE_SESSION_GAP_MS })], TODAY_START, NOW);
		expect(edge.activeMs).toBe(0);
		expect(edge.requests).toBe(2);
	});

	it("空窗口与空记录全部为 0，不产生 NaN", () => {
		const totals = computeTotals([], TODAY_START, NOW);
		expect(Object.values(totals).every((value) => value === 0)).toBe(true);
	});

	it("buildUsageBuckets 把记录放进正确的日桶 / 小时桶并忽略窗口外与桶外记录", () => {
		const dayPlan = planUsageWindow({ range: "7", now: NOW });
		const dayBuckets = buildUsageBuckets(
			[...records.slice(0, 4), record({ ts: shiftLocalDays(localDayStart(NOW), -8) + 3_600_000, input: 5 })],
			dayPlan.from,
			dayPlan.to,
			dayPlan.buckets,
		);
		expect(dayBuckets).toHaveLength(7);
		const todayBucket = dayBuckets[dayBuckets.length - 1]!;
		expect(todayBucket.tokens).toBe(275);
		expect(todayBucket.requests).toBe(4);
		expect(todayBucket.cost).toBeCloseTo(0.035, 10);
		expect(todayBucket.cacheRead).toBe(30);
		expect(dayBuckets.reduce((sum, bucket) => sum + bucket.tokens, 0)).toBe(275);

		const hourPlan = planUsageWindow({ range: "1", now: NOW });
		const hourBuckets = buildUsageBuckets(records, hourPlan.from, hourPlan.to, hourPlan.buckets);
		expect(hourBuckets).toHaveLength(17);
		expect(hourBuckets[9]!.tokens).toBe(275);
		expect(hourBuckets[9]!.requests).toBe(4);
		expect(hourBuckets[8]!.requests).toBe(0);
	});

	it("在已排序的会话中定位窗口，保留重复的起止时间且不修改来源", () => {
		const ordered = [1, 2, 2, 3, 4, 4, 5].map((ts) => record({ ts }));
		expect(recordsInSortedWindow(ordered, 2, 4)).toEqual(ordered.slice(1, 6));
		expect(recordsInSortedWindow(ordered, 2, 2)).toEqual(ordered.slice(1, 3));
		expect(recordsInSortedWindow(ordered, 7, 12)).toEqual([]);
		expect(recordsInSortedWindow(ordered, 4, 3)).toEqual([]);
		expect(recordsInSortedWindow([], 0, 7)).toEqual([]);
		expect(ordered).toHaveLength(7);
	});

	it("短区间查询只读取边界与区间内的记录", () => {
		let reads = 0;
		const sorted = Array.from({ length: 8192 }, (_, ts) => ({
			...record({ ts }),
			get ts() { reads += 1; return ts; },
		}));
		expect(recordsInSortedWindow(sorted, 8170, 8179)).toHaveLength(10);
		expect(reads).toBeLessThan(40);
	});
});

describe("明细聚合 breakdown", () => {
	const base = TODAY_START + 10 * 3_600_000;
	const records = [
		record({ ts: base, model: "grok-4.7", cwd: "D:\\workspace\\demo-app", tokens: 600, cost: 0.06 }),
		record({ ts: base + 1000, model: "claude-sonnet-4", cwd: "/home/dev/project-b", tokens: 300, cost: 0.03 }),
		record({ ts: base + 2000, model: "grok-4.7", cwd: "D:\\workspace\\demo-app", tokens: 100, cost: 0, hasCost: false }),
		record({ ts: base + 3000, model: "", cwd: "", tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
	];
	const totals = computeTotals(records, TODAY_START, NOW);

	it("按模型分组：key/label 用 model id，按 tokens 降序，share 为占比，空模型归为 -", () => {
		const rows = buildBreakdownByModel(records, totals.tokens);
		expect(rows.map((row) => [row.key, row.label, row.tokens, row.requests])).toEqual([
			["grok-4.7", "grok-4.7", 700, 2],
			["claude-sonnet-4", "claude-sonnet-4", 300, 1],
			["-", "-", 0, 1],
		]);
		expect(rows[0]!.share).toBeCloseTo(0.7, 10);
		expect(rows.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 10);
		expect(rows[0]!.cost).toBeCloseTo(0.06, 10);
	});

	it("按项目分组：label 为路径 basename，兼容 Windows 与 POSIX，空 cwd 用 -", () => {
		const rows = buildBreakdownByProject(records, totals.tokens);
		expect(rows[0]).toMatchObject({ key: "D:\\workspace\\demo-app", label: "demo-app", tokens: 700, share: 0.7 });
		expect(rows[1]).toMatchObject({ key: "/home/dev/project-b", label: "project-b", tokens: 300, share: 0.3 });
		expect(rows[2]).toMatchObject({ key: "", label: "-", tokens: 0, share: 0 });
		expect(pathBasename("C:\\")).toBe("C:");
		expect(pathBasename("/")).toBe("/");
		expect(pathBasename("D:\\workspace\\demo-app\\")).toBe("demo-app");
		expect(pathBasename("")).toBe("-");
		expect(pathBasename("   ")).toBe("-");
	});

	it("按类型固定 4 项：缓存读取 / 输入 / 输出 / 缓存写入，share 按四项之和", () => {
		const typed = [
			record({ ts: base, input: 100, output: 50, cacheRead: 800, cacheWrite: 50 }),
			record({ ts: base + 1000, input: 300, output: 150, cacheRead: 1200, cacheWrite: 50 }),
		];
		const rows = buildBreakdownByType(typed);
		expect(rows.map((row) => [row.key, row.label, row.tokens])).toEqual([
			["cacheRead", "缓存读取", 2000],
			["input", "输入", 400],
			["output", "输出", 200],
			["cacheWrite", "缓存写入", 100],
		]);
		expect(rows.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 10);
		expect(rows[0]!.share).toBeCloseTo(2000 / 2700, 10);
		expect(rows[0]!.requests).toBe(2);
	});

	it("空记录时所有 share 都是 0，不出现 NaN", () => {
		expect(buildBreakdownByModel([], 0)).toEqual([]);
		expect(buildBreakdownByProject([], 0)).toEqual([]);
		const rows = buildBreakdownByType([]);
		expect(rows).toHaveLength(4);
		for (const row of rows) {
			expect(row.tokens).toBe(0);
			expect(row.share).toBe(0);
			expect(Number.isNaN(row.share)).toBe(false);
		}
	});
});

describe("活动热力图与 24 小时分布", () => {
	it("buildActivityDaily 返回近 366 天（含今天），level 按单日最大值分档，超期记录忽略", () => {
		const daysAgo = (n: number, hour = 12) => shiftLocalDays(TODAY_START, -n) + hour * 3_600_000;
		const records = [
			record({ ts: daysAgo(400), tokens: 99999 }), // 超出 366 天
			record({ ts: daysAgo(0), tokens: 1000, cost: 0.1 }), // 100% → 4
			record({ ts: daysAgo(0) + 1000, tokens: 0 }),
			record({ ts: daysAgo(1), tokens: 800 }), // 0.8 → 3
			record({ ts: daysAgo(2), tokens: 500 }), // 0.5 → 2
			record({ ts: daysAgo(3), tokens: 250 }), // 0.25 → 1
			record({ ts: daysAgo(4), tokens: 251 }), // 0.251 → 2
			record({ ts: daysAgo(365), input: 1, output: 1 }), // 窗口最早一天
		];
		const daily = buildActivityDaily(records, NOW);
		expect(daily).toHaveLength(ACTIVITY_DAYS);
		expect(daily[0]!.date).toBe(localDateKey(shiftLocalDays(TODAY_START, -365)));
		expect(daily[ACTIVITY_DAYS - 1]!.date).toBe(localDateKey(NOW));
		const byDate = new Map(daily.map((day) => [day.date, day]));
		expect(byDate.get(localDateKey(NOW))).toMatchObject({ tokens: 1000, requests: 2, level: 4 });
		expect(byDate.get(localDateKey(daysAgo(1)))!.level).toBe(3);
		expect(byDate.get(localDateKey(daysAgo(2)))!.level).toBe(2);
		expect(byDate.get(localDateKey(daysAgo(3)))!.level).toBe(1);
		expect(byDate.get(localDateKey(daysAgo(4)))!.level).toBe(2);
		expect(byDate.get(localDateKey(daysAgo(365)))!.tokens).toBe(2);
		expect(daily.reduce((sum, day) => sum + day.tokens, 0)).toBe(1000 + 800 + 500 + 250 + 251 + 2);
		expect(byDate.get(localDateKey(daysAgo(400)))).toBeUndefined();
		expect(buildActivityDaily([], NOW).every((day) => day.level === 0 && day.tokens === 0)).toBe(true);
	});

	it("buildHourDistribution 始终返回 24 个桶，只统计近 30 天", () => {
		const hourAt = (daysAgo: number, hour: number) => shiftLocalDays(TODAY_START, -daysAgo) + hour * 3_600_000 + 60_000;
		const records = [
			record({ ts: hourAt(0, 9), tokens: 100, cost: 0.01 }),
			record({ ts: hourAt(5, 9), tokens: 200, cost: 0.02 }),
			record({ ts: hourAt(29, 23), tokens: 50 }),
			record({ ts: hourAt(30, 9), tokens: 999 }), // 第 31 天前，超出近 30 天
		];
		const buckets = buildHourDistribution(records, NOW);
		expect(buckets).toHaveLength(24);
		expect(buckets.map((bucket) => bucket.key)).toEqual(Array.from({ length: 24 }, (_, hour) => String(hour)));
		expect(buckets[0]!.label).toBe("0时");
		expect(buckets[23]!.label).toBe("23时");
		expect(buckets[9]).toMatchObject({ tokens: 300, requests: 2 });
		expect(buckets[9]!.cost).toBeCloseTo(0.03, 10);
		expect(buckets[23]).toMatchObject({ tokens: 50, requests: 1 });
		expect(buckets.reduce((sum, bucket) => sum + bucket.tokens, 0)).toBe(350);
		expect(buckets.every((bucket) => Number.isFinite(bucket.tokens) && Number.isFinite(bucket.cost))).toBe(true);
	});
});

describe("streak 连续活跃天数", () => {
	function dailyFrom(activeDates: string[], endDate = "2026-10-20"): ReturnType<typeof buildActivityDaily> {
		const end = makeLocalDayTs(endDate, false)!;
		const start = shiftLocalDays(end, -5);
		const days: ReturnType<typeof buildActivityDaily> = [];
		const active = new Set(activeDates);
		for (let i = 0; i < 6; i += 1) {
			const date = localDateKey(shiftLocalDays(start, i));
			days.push({ date, tokens: active.has(date) ? 100 : 0, requests: active.has(date) ? 1 : 0, cost: 0, level: active.has(date) ? 4 : 0 });
		}
		return days;
	}

	it("今天有用量：从今天往回数", () => {
		const days = dailyFrom(["2026-10-18", "2026-10-19", "2026-10-20"]);
		const result = computeStreaks(days, "2026-10-20");
		expect(result.currentStreak).toBe(3);
		expect(result.longestStreak).toBe(3);
		expect(result.longestStreakRange).toBe("10/18 – 10/20");
	});

	it("今天没有用量：从昨天往回数；最长连续与区间取另一段", () => {
		// 日期范围 10/15..10/20：活跃 10/15,10/16,10/17 与 10/19，今天 10/20 无
		const days = dailyFrom(["2026-10-15", "2026-10-16", "2026-10-17", "2026-10-19"]);
		const result = computeStreaks(days, "2026-10-20");
		expect(result.currentStreak).toBe(1);
		expect(result.longestStreak).toBe(3);
		expect(result.longestStreakRange).toBe("10/15 – 10/17");
	});

	it("跨月连续与跨月断档", () => {
		const crossMonth = buildActivityDaily(
			[
				record({ ts: new Date(2026, 8, 28, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 8, 29, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 8, 30, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 9, 2, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 9, 3, 10).getTime(), tokens: 10 }),
			],
			NOW,
		);
		const streak = computeStreaks(crossMonth, localDateKey(NOW));
		expect(streak.longestStreak).toBe(3); // 9/28–9/30 与 10/2–10/3 都是 3 天，取最早一段
		expect(streak.longestStreakRange).toBe("9/28 – 9/30");
		expect(streak.currentStreak).toBe(0);

		const continuous = buildActivityDaily(
			[
				record({ ts: new Date(2026, 8, 29, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 8, 30, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 9, 1, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 9, 2, 10).getTime(), tokens: 10 }),
				record({ ts: new Date(2026, 9, 3, 10).getTime(), tokens: 10 }),
			],
			NOW,
		);
		const continuousStreak = computeStreaks(continuous, localDateKey(NOW));
		expect(continuousStreak.longestStreak).toBe(5);
		expect(continuousStreak.longestStreakRange).toBe("9/29 – 10/3");
	});

	it("没有任何用量时为 0 且无区间；单日最长只写日期", () => {
		const empty = computeStreaks(buildActivityDaily([], NOW), localDateKey(NOW));
		expect(empty).toEqual({ currentStreak: 0, longestStreak: 0 });
		const single = buildActivityDaily([record({ ts: new Date(2026, 9, 18, 10).getTime(), tokens: 5 })], NOW);
		expect(computeStreaks(single, localDateKey(NOW))).toEqual({ currentStreak: 0, longestStreak: 1, longestStreakRange: "10/18" });
		expect(computeStreaks([], "2026-10-20")).toEqual({ currentStreak: 0, longestStreak: 0 });
	});
});

describe("最活跃星期与 24 小时统计", () => {
	it("computeMostActiveWeekday 按窗口内记录累计 token 最多的星期与占比", () => {
		const sat = new Date(2026, 9, 10, 12).getTime();
		const tue = new Date(2026, 9, 20, 12).getTime();
		const mon = new Date(2026, 9, 19, 12).getTime();
		const result = computeMostActiveWeekday([
			record({ ts: sat, tokens: 600 }),
			record({ ts: tue, tokens: 300 }),
			record({ ts: mon, tokens: 100 }),
		]);
		expect(result).toEqual({ mostActiveWeekday: "sat", mostActiveWeekdayShare: 0.6 });
		expect(computeMostActiveWeekday([])).toEqual({ mostActiveWeekday: "sun", mostActiveWeekdayShare: 0 });
	});

	function hours(values: number[]): ReturnType<typeof buildHourDistribution> {
		return Array.from({ length: 24 }, (_, hour) => ({
			key: String(hour),
			label: `${hour}时`,
			tokens: values[hour] ?? 0,
			requests: (values[hour] ?? 0) > 0 ? 1 : 0,
			cost: 0,
			cacheRead: 0,
			input: 0,
			output: 0,
		}));
	}

	it("常规 top2 窗口：最忙、最闲小时与相邻 2 小时占比", () => {
		const values = new Array<number>(24).fill(0);
		values[17] = 100;
		values[18] = 150;
		values[23] = 90;
		values[0] = 80;
		values[12] = 10;
		const stats = computeHourStats(hours(values));
		expect(stats.busiestHourLabel).toBe("18时");
		expect(stats.busiestHourTokens).toBe(150);
		expect(stats.quietestHourLabel).toBe("12时");
		expect(stats.topHoursStart).toBe(17);
		expect(stats.topHoursRangeLabel).toBe("17时–19时");
		expect(stats.topHoursShare).toBeCloseTo(250 / 430, 10);
	});

	it("跨午夜 top2 窗口：23 时与 0 时相加，标签写作 23时–1时", () => {
		const values = new Array<number>(24).fill(0);
		values[23] = 100;
		values[0] = 120;
		values[5] = 10;
		const stats = computeHourStats(hours(values));
		expect(stats.topHoursStart).toBe(23);
		expect(stats.topHoursRangeLabel).toBe("23时–1时");
		expect(stats.topHoursShare).toBeCloseTo(220 / 230, 10);
		expect(stats.busiestHourLabel).toBe("0时");
		expect(stats.quietestHourLabel).toBe("5时");
	});

	it("全 0 或空数组时全部安全回落，不出现 NaN", () => {
		const zero = computeHourStats(hours(new Array<number>(24).fill(0)));
		expect(zero).toEqual({
			busiestHourLabel: "-",
			busiestHourTokens: 0,
			topHoursShare: 0,
			topHoursRangeLabel: "-",
			topHoursStart: null,
			quietestHourLabel: "-",
		});
		const empty = computeHourStats([]);
		expect(empty.topHoursStart).toBeNull();
		expect(empty.topHoursShare).toBe(0);
		expect(Number.isNaN(empty.topHoursShare)).toBe(false);
	});

	it("computeMostActiveLabel 取最大桶 label，全 0 为 -", () => {
		expect(
			computeMostActiveLabel([
				{ key: "a", label: "10/10", tokens: 10, requests: 1, cost: 0, cacheRead: 0, input: 0, output: 0 },
				{ key: "b", label: "10/11", tokens: 30, requests: 1, cost: 0, cacheRead: 0, input: 0, output: 0 },
			]),
		).toBe("10/11");
		expect(
			computeMostActiveLabel([{ key: "a", label: "10/10", tokens: 0, requests: 0, cost: 0, cacheRead: 0, input: 0, output: 0 }]),
		).toBe("-");
		expect(computeMostActiveLabel([])).toBe("-");
	});

	it("computeAverageLine：今天=近30天/(30*24)，N 天=近30天/30，all/自定义=窗口总计/桶数", () => {
		expect(computeAverageLine({ range: "1", isCustom: false, last30DaysTokens: 72000, windowTokens: 0, bucketCount: 17 })).toBe(100);
		expect(computeAverageLine({ range: "30", isCustom: false, last30DaysTokens: 30000, windowTokens: 15000, bucketCount: 30 })).toBe(1000);
		expect(computeAverageLine({ range: "7", isCustom: false, last30DaysTokens: 30000, windowTokens: 5000, bucketCount: 7 })).toBe(1000);
		expect(computeAverageLine({ range: "all", isCustom: false, last30DaysTokens: 30000, windowTokens: 22222, bucketCount: 22 })).toBeCloseTo(1010.09, 1);
		expect(computeAverageLine({ range: "all", isCustom: true, last30DaysTokens: 30000, windowTokens: 1000, bucketCount: 10 })).toBe(100);
		expect(computeAverageLine({ range: "all", isCustom: true, last30DaysTokens: 30000, windowTokens: 1000, bucketCount: 0 })).toBe(0);
	});
});

describe("格式化与 0 除保护", () => {
	it("formatCompactNumber 中文：≥1e8 亿、≥1e4 万去尾零、以下千分位整数", () => {
		expect(formatCompactNumber(0, "zh")).toBe("0");
		expect(formatCompactNumber(999, "zh")).toBe("999");
		expect(formatCompactNumber(9999, "zh")).toBe("9,999");
		expect(formatCompactNumber(10000, "zh")).toBe("1万");
		expect(formatCompactNumber(15000, "zh")).toBe("1.5万");
		expect(formatCompactNumber(123456, "zh")).toBe("12.3万");
		expect(formatCompactNumber(100000, "zh")).toBe("10万");
		expect(formatCompactNumber(100000000, "zh")).toBe("1亿");
		expect(formatCompactNumber(123456789, "zh")).toBe("1.23亿");
		expect(formatCompactNumber(150000000, "zh")).toBe("1.5亿");
	});

	it("formatCompactNumber 英文 K/M/B，zh-Hant 用萬/億，非法值安全为 0", () => {
		expect(formatCompactNumber(999, "en")).toBe("999");
		expect(formatCompactNumber(1500, "en")).toBe("1.5K");
		expect(formatCompactNumber(12345, "en")).toBe("12.3K");
		expect(formatCompactNumber(1000000, "en")).toBe("1M");
		expect(formatCompactNumber(2500000, "en")).toBe("2.5M");
		expect(formatCompactNumber(1200000000, "en")).toBe("1.2B");
		expect(formatCompactNumber(15000, "zh-Hant")).toBe("1.5萬");
		expect(formatCompactNumber(200000000, "zh-Hant")).toBe("2億");
		expect(formatCompactNumber(15000, "ja")).toBe("1.5万");
		expect(formatCompactNumber(1500, "ru")).toBe("1.5K");
		expect(formatCompactNumber(Number.NaN, "zh")).toBe("0");
		expect(formatCompactNumber(Number.POSITIVE_INFINITY, "en")).toBe("0");
		expect(formatInteger(1234567)).toBe("1,234,567");
		expect(formatDecimal(2.5)).toBe("2.5");
		expect(formatDecimal(3)).toBe("3");
		expect(formatDecimal(Number.NaN)).toBe("0");
	});

	it("formatUsd 保留 2 位，极小非零保留 4 位，非法值为 $0.00", () => {
		expect(formatUsd(0)).toBe("$0.00");
		expect(formatUsd(0.33)).toBe("$0.33");
		expect(formatUsd(12.3456)).toBe("$12.35");
		expect(formatUsd(0.0126)).toBe("$0.01");
		expect(formatUsd(0.0045)).toBe("$0.0045");
		expect(formatUsd(0.00126)).toBe("$0.0013");
		expect(formatUsd(0.00001)).toBe("$<0.0001");
		expect(formatUsd(Number.NaN)).toBe("$0.00");
	});

	it("formatChangePercent：上期为 0 返回 null，正常带正负号", () => {
		expect(formatChangePercent(120, 100)).toBe("+20%");
		expect(formatChangePercent(80, 100)).toBe("-20%");
		expect(formatChangePercent(100, 100)).toBe("0%");
		expect(formatChangePercent(100.1, 100)).toBe("0%");
		expect(formatChangePercent(5, 0)).toBeNull();
		expect(formatChangePercent(5, -10)).toBeNull();
		expect(formatChangePercent(100, 2000)).toBe("-95%");
		expect(formatChangePercent(Number.NaN, 10)).toBeNull();
		expect(formatChangePercent(10, Number.NaN)).toBeNull();
	});

	it("cacheHitRatePercent 与 shareToPercent 对 0 分母和越界值安全", () => {
		expect(cacheHitRatePercent(98, 1, 1)).toBeCloseTo(98, 10);
		expect(cacheHitRatePercent(0, 0, 0)).toBe(0);
		expect(cacheHitRatePercent(100, 50, 50)).toBe(50);
		expect(cacheHitRatePercent(Number.NaN, 10, 0)).toBe(0);
		expect(cacheHitRatePercent(-5, 0, 0)).toBe(0);
		expect(shareToPercent(0.5)).toBe(50);
		expect(shareToPercent(0.984)).toBe(98);
		expect(shareToPercent(Number.NaN)).toBe(0);
		expect(shareToPercent(1.5)).toBe(100);
		expect(shareToPercent(-0.2)).toBe(0);
		expect(shareToPercent(Number.POSITIVE_INFINITY)).toBe(0); // 非有限值按 0 处理，不显示虚假的 100%
	});

	it("parseResetAt 支持 ISO、ms 与秒时间戳；formatCountdownParts 拆分时分", () => {
		const iso = "2026-10-20T20:00:00.000Z";
		expect(parseResetAt(iso)).toBe(Date.parse(iso));
		expect(parseResetAt(1_800_000_000_000)).toBe(1_800_000_000_000);
		expect(parseResetAt(1_800_000_000)).toBe(1_800_000_000_000);
		expect(parseResetAt("1800000000")).toBe(1_800_000_000_000);
		expect(parseResetAt("1800000000000")).toBe(1_800_000_000_000);
		expect(parseResetAt("not-a-date")).toBeNull();
		expect(parseResetAt("")).toBeNull();
		expect(parseResetAt(undefined)).toBeNull();
		expect(parseResetAt(-5)).toBeNull();
		expect(formatCountdownParts((3 * 60 + 25) * 60_000)).toEqual({ hours: 3, minutes: 25, totalMs: 12_300_000, expired: false });
		expect(formatCountdownParts(-100)).toEqual({ hours: 0, minutes: 0, totalMs: 0, expired: true });
		expect(formatCountdownParts(0).expired).toBe(true);
	});

	it("小时标签本地化：zh 原样、zh-Hant / ja 時、en 14:00、区间 17时–19时 → 17:00–19:00", () => {
		expect(localizeHourLabel("14时", "zh")).toBe("14时");
		expect(localizeHourLabel("14时", "zh-Hant")).toBe("14時");
		expect(localizeHourLabel("14时", "ja")).toBe("14時");
		expect(localizeHourLabel("14时", "en")).toBe("14:00");
		expect(localizeHourLabel("14时", "ru")).toBe("14:00");
		expect(localizeHourLabel("17时–19时", "en")).toBe("17:00–19:00");
		expect(localizeHourLabel("23时–1时", "en")).toBe("23:00–1:00");
		expect(localizeHourLabel("-", "en")).toBe("-");
		expect(localizeHourLabel("10/10", "en")).toBe("10/10");
	});

	it("日期键辅助：dateKeyToMonthDay / monthKeyToLabel / describeUsageWindow", () => {
		expect(dateKeyToMonthDay("2026-03-05")).toBe("3/5");
		expect(monthKeyToLabel("2026-01")).toBe("2026/1");
		const dayPlan = planUsageWindow({ range: "7", now: NOW });
		const dayBuckets = dayPlan.buckets.map((slot) => ({ key: slot.key, label: slot.label, tokens: 0, requests: 0, cost: 0, cacheRead: 0, input: 0, output: 0 }));
		expect(describeUsageWindow({ range: "7", buckets: dayBuckets }, "zh")).toBe("10月14日 – 10月20日");
		expect(describeUsageWindow({ range: "7", buckets: dayBuckets }, "en")).toBe("10/14 – 10/20");
		const oneBucket = [{ key: localDateKey(NOW), label: dateKeyToMonthDay(localDateKey(NOW)), tokens: 0, requests: 0, cost: 0, cacheRead: 0, input: 0, output: 0 }];
		expect(describeUsageWindow({ range: "1", buckets: oneBucket }, "zh")).toBe("10月20日");
		expect(describeUsageWindow({ range: "all", customFrom: "2026-10-01", customTo: "2026-10-10", buckets: dayBuckets }, "zh")).toBe("10月1日 ~ 10月10日");
		expect(describeUsageWindow({ range: "all", customFrom: "2026-10-01", customTo: "2026-10-10", buckets: dayBuckets }, "en")).toBe("10/1 ~ 10/10");
		const monthBuckets = [{ key: "2026-01", label: "2026/1", tokens: 0, requests: 0, cost: 0, cacheRead: 0, input: 0, output: 0 }];
		expect(describeUsageWindow({ range: "all", buckets: monthBuckets }, "zh")).toBe("2026/1");
		expect(describeUsageWindow({ range: "30", buckets: [] }, "zh")).toBe("");
	});
});

describe("CSV 导出与请求 URL", () => {
	// 固定 UTC 时间点，与下方固定的 ISO 断言（2026-10-20T01:05:00.000Z / 02:30:00.000Z）对应，不依赖运行机器的本地时区。
	const t1 = Date.UTC(2026, 9, 20, 1, 5);
	const t2 = Date.UTC(2026, 9, 20, 2, 30);
	const records: UsageRecord[] = [
		record({ ts: t2, model: 'gpt,"x"', provider: "openai", cwd: "D:\\workspace\\demo-app, Inc", input: 2000, output: 100, tokens: 2600, cost: 0, hasCost: false }),
		record({ ts: t1, model: "grok-4.7", provider: "xai", cwd: "D:\\workspace\\demo-app", input: 4669, output: 463, cacheRead: 1152, cacheWrite: 0, tokens: 6284, cost: 0.0126, hasCost: true }),
	];

	it("带 UTF-8 BOM、CRLF、固定表头，按时间升序，逗号/引号字段按 CSV 规则转义", () => {
		const csv = buildUsageCsv(records);
		expect(csv.startsWith(USAGE_CSV_BOM)).toBe(true);
		expect(csv.charCodeAt(0)).toBe(0xfeff);
		const lines = csv.slice(1).split("\r\n");
		expect(lines).toHaveLength(3);
		expect(lines[0]).toBe(USAGE_CSV_HEADERS.join(","));
		expect(lines[0]).toBe("时间(ISO),模型,提供方,工作区,输入token,输出token,缓存读取,缓存写入,总token,费用USD");
		expect(lines[1]).toBe("2026-10-20T01:05:00.000Z,grok-4.7,xai,D:\\workspace\\demo-app,4669,463,1152,0,6284,0.012600");
		expect(lines[2]).toBe('2026-10-20T02:30:00.000Z,"gpt,""x""",openai,"D:\\workspace\\demo-app, Inc",2000,100,0,0,2600,0.000000');
	});

	it("bom:false 时不带 BOM；空记录只有表头", () => {
		const plain = buildUsageCsv([], { bom: false });
		expect(plain).toBe(USAGE_CSV_HEADERS.join(","));
	});

	it("以 = + - @ 制表符或回车开头的文本前置单引号，防止表格公式解析", () => {
		expect(sanitizeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
		expect(sanitizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
		expect(sanitizeCsvCell("-1+1")).toBe("'-1+1");
		expect(sanitizeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
		expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
		expect(sanitizeCsvCell("\r=1+1")).toBe("'\r=1+1");
		expect(sanitizeCsvCell("grok-4.7")).toBe("grok-4.7");
		expect(sanitizeCsvCell("D:\\workspace\\demo-app")).toBe("D:\\workspace\\demo-app");

		const dangerous: UsageRecord[] = [
			record({ ts: t1, model: "=SUM(A1:A2)", provider: "+cmd", cwd: "@evil", tokens: 10, cost: 0.01, hasCost: true }),
			record({ ts: t2, model: '=HYPERLINK("http://x","y")', provider: "xai", cwd: "-2+3", tokens: 20, cost: 0.02, hasCost: true }),
		];
		const lines = buildUsageCsv(dangerous).slice(1).split("\r\n");
		expect(lines[1]).toBe(`${new Date(t1).toISOString()},'=SUM(A1:A2),'+cmd,'@evil,0,0,0,0,10,0.010000`);
		expect(lines[2]).toBe(`${new Date(t2).toISOString()},"'=HYPERLINK(""http://x"",""y"")",xai,'-2+3,0,0,0,0,20,0.020000`);
	});

	it("buildUsageApiUrl 带上 range / 自定义 from+to / format / force", () => {
		expect(buildUsageApiUrl()).toBe("/api/usage?range=30");
		expect(buildUsageApiUrl({ range: "7" })).toBe("/api/usage?range=7");
		expect(buildUsageApiUrl({ range: "bogus" })).toBe("/api/usage?range=30");
		expect(buildUsageApiUrl({ range: "30", from: "2026-10-01", to: "2026-10-10" })).toBe("/api/usage?range=all&from=2026-10-01&to=2026-10-10");
		expect(buildUsageApiUrl({ range: "30", from: "2026-10-01", to: "2026-10-10", format: "csv", force: true })).toBe(
			"/api/usage?range=all&from=2026-10-01&to=2026-10-10&format=csv&force=1",
		);
		expect(buildUsageApiUrl({ range: "365", format: "json" })).toBe("/api/usage?range=365&format=json");
	});

	it("usageExportSuffix：自定义用 from_to，其余用 30d / all", () => {
		expect(usageExportSuffix({ range: "30" })).toBe("30d");
		expect(usageExportSuffix({ range: "all" })).toBe("all");
		expect(usageExportSuffix({ range: "all", customFrom: "2026-10-01", customTo: "2026-10-10", isCustomRange: true })).toBe("2026-10-01_2026-10-10");
	});

	it("本地时间工具：localHour 取本地小时，calendarDaysBetween 跨月正确", () => {
		expect(localHour(new Date(2026, 9, 20, 16, 30).getTime())).toBe(16);
		expect(calendarDaysBetween(new Date(2026, 8, 30).getTime(), new Date(2026, 9, 2).getTime())).toBe(2);
		expect(localDateKey(new Date(2026, 0, 5, 23, 59).getTime())).toBe("2026-01-05");
	});
});
