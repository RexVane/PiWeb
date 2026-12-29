/**
 * Pi 会话 JSONL 流式扫描与聚合：用 mkdtempSync 自建临时 PI_CODING_AGENT_DIR 夹具，绝不触碰真实 ~/.pi。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAgentDir } from "@/lib/agent-paths";
import {
	clearUsageScanCache,
	extractUsageRecord,
	getUsageReport,
	parseRecordTimestamp,
	scanSessionFile,
	scanUsageRecords,
} from "@/lib/usage-stats";
import { buildUsageCsv, localDateKey, localDayStart, localMonthKey, MAX_USAGE_RANGE_DAYS, shiftLocalDays, USAGE_CSV_BOM } from "@/lib/usage-stats-shared";
import { recycleFixture } from "../fixtures/recycle";

const NOW = new Date(2026, 9, 20, 16, 0, 0).getTime(); // 2026-10-20 16:00 本地时间（周二）
const iso = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi, 0).toISOString();

const fixtureDirs: string[] = [];

function makeAgentDir(): { agentDir: string; sessionsDir: string } {
	const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-usage-test-"));
	fixtureDirs.push(agentDir);
	const sessionsDir = path.join(agentDir, "sessions");
	fs.mkdirSync(sessionsDir, { recursive: true });
	return { agentDir, sessionsDir };
}

interface AssistantSpec {
	timestamp?: unknown;
	messageTimestamp?: unknown;
	role?: string;
	provider?: string;
	model?: string;
	usage?: Record<string, unknown>;
}

function assistantLine(spec: AssistantSpec): string {
	const message: Record<string, unknown> = {
		role: spec.role ?? "assistant",
		provider: spec.provider ?? "xai",
		model: spec.model ?? "grok-4.7",
	};
	if (spec.messageTimestamp !== undefined) message.timestamp = spec.messageTimestamp;
	if (spec.usage !== undefined) message.usage = spec.usage;
	const entry: Record<string, unknown> = { type: "message", id: `m-${Math.random().toString(36).slice(2)}`, parentId: null, message };
	if (spec.timestamp !== undefined) entry.timestamp = spec.timestamp;
	return JSON.stringify(entry);
}

function writeFixtures(sessionsDir: string): void {
	const projectA = path.join(sessionsDir, "project-a");
	const projectB = path.join(sessionsDir, "project-b");
	fs.mkdirSync(projectA, { recursive: true });
	fs.mkdirSync(projectB, { recursive: true });

	const aLines = [
		JSON.stringify({ type: "session", version: 3, id: "session-a", timestamp: "2026-10-19T22:00:00.000Z", cwd: "D:\\workspace\\demo-app" }),
		// 今天 09:05 有定价
		assistantLine({
			timestamp: iso(2026, 10, 20, 9, 5),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 4669, output: 463, cacheRead: 1152, cacheWrite: 0, reasoning: 330, totalTokens: 6284, cost: { input: 0.005, output: 0.002, cacheRead: 0.001, cacheWrite: 0, total: 0.0126 } },
		}),
		// 今天 09:08（与上一条相隔 3 分钟）有定价
		assistantLine({
			timestamp: iso(2026, 10, 20, 9, 8),
			provider: "anthropic",
			model: "claude-sonnet-4",
			usage: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 200, reasoning: 0, totalTokens: 1700, cost: { total: 0.005 } },
		}),
		// 今天 10:30 缺 cost → 计入 unpricedTokens
		assistantLine({
			timestamp: iso(2026, 10, 20, 10, 30),
			provider: "anthropic",
			model: "claude-sonnet-4",
			usage: { input: 2000, output: 100, cacheRead: 500, cacheWrite: 0, reasoning: 0, totalTokens: 2600 },
		}),
		// 今天 11:00 缺 totalTokens、cost.total 为 0 → 用四部分之和，仍属未定价
		assistantLine({
			timestamp: iso(2026, 10, 20, 11, 0),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, reasoning: 0, cost: { total: 0 } },
		}),
		// 非 assistant 行带 usage：必须忽略
		JSON.stringify({
			type: "message",
			id: "u1",
			timestamp: iso(2026, 10, 20, 9, 10),
			message: { role: "user", content: "hi", provider: "xai", model: "grok-4.7", usage: { input: 999, output: 999, totalTokens: 1998, cost: { total: 9.99 } } },
		}),
		JSON.stringify({
			type: "message",
			id: "tr1",
			timestamp: iso(2026, 10, 20, 9, 11),
			message: { role: "toolResult", provider: "xai", model: "grok-4.7", usage: { input: 50, output: 50, totalTokens: 100, cost: { total: 0.5 } } },
		}),
		// 损坏的 JSON 行
		'{"type":"message","timestamp":"2026-10-20T01:00:00.000Z","message":{"role":"assistant","usage":',
		// 不含 usage 的普通事件行
		JSON.stringify({ type: "model_change", id: "mc1", timestamp: iso(2026, 10, 20, 9, 0), modelId: "grok-4.7" }),
		// 缺少有效时间戳的 assistant usage 行：跳过
		'{"type":"message","message":{"role":"assistant","provider":"xai","model":"grok-4.7","usage":{"input":5,"output":5,"totalTokens":10,"cost":{"total":0.1}}}}',
		// 极端 / 单位错误的时间戳（1970 年、5138 年、9999 年、1970 年秒级回退）：一律拒绝，不计入任何统计
		assistantLine({ timestamp: 1, usage: { input: 777, output: 0, totalTokens: 777, cost: { total: 5 } } }),
		assistantLine({ timestamp: 99_999_999_999_999, usage: { input: 888, output: 0, totalTokens: 888, cost: { total: 6 } } }),
		assistantLine({ timestamp: "9999-12-31T00:00:00.000Z", usage: { input: 999, output: 0, totalTokens: 999, cost: { total: 7 } } }),
		assistantLine({ messageTimestamp: 1, usage: { input: 666, output: 0, totalTokens: 666, cost: { total: 8 } } }),
		assistantLine({ timestamp: new Date(1999, 11, 31, 23, 59, 0).getTime(), usage: { input: 555, output: 0, totalTokens: 555, cost: { total: 9 } } }),
		// 昨天 12:00：entry.timestamp 为毫秒数字
		assistantLine({
			timestamp: new Date(2026, 9, 19, 12, 0, 0).getTime(),
			provider: "openai-codex",
			model: "gpt-5-codex",
			usage: { input: 500, output: 500, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 1000, cost: { total: 0.02 } },
		}),
		// 昨天 12:30：无 entry.timestamp，回退 message.timestamp（秒）
		assistantLine({
			messageTimestamp: Math.floor(new Date(2026, 9, 19, 12, 30, 0).getTime() / 1000),
			provider: "openai-codex",
			model: "gpt-5-codex",
			usage: { input: 500, output: 500, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 1000, cost: { total: 0.01 } },
		}),
	];
	fs.writeFileSync(path.join(projectA, "a.jsonl"), `${aLines.join("\n")}\n`, "utf8");
	// 同目录下非 .jsonl 文件必须忽略
	fs.writeFileSync(path.join(projectA, "notes.txt"), "not a session\n", "utf8");

	const bLines = [
		JSON.stringify({ type: "session", version: 3, id: "session-b", timestamp: "2026-10-09T22:00:00.000Z", cwd: "/home/dev/project-b" }),
		// 10/10 15:00 与 16:00
		assistantLine({
			timestamp: iso(2026, 10, 10, 15, 0),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 10000, output: 2000, cacheRead: 3000, cacheWrite: 500, reasoning: 0, totalTokens: 15500, cost: { total: 0.05 } },
		}),
		assistantLine({
			timestamp: iso(2026, 10, 10, 16, 0),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 100, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 200, cost: { total: 0.002 } },
		}),
		// 8/1（80 天前）
		assistantLine({
			timestamp: iso(2026, 8, 1, 10, 0),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 2000, output: 1000, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 3000, cost: { total: 0.01 } },
		}),
		// 2025-01-01：超过 366 天，仅计入 all 的 totals 与月份桶，不进 activityDaily
		assistantLine({
			timestamp: iso(2025, 1, 1, 10, 0),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 3000, output: 1000, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 4000, cost: { total: 0.02 } },
		}),
	];
	fs.writeFileSync(path.join(projectB, "b.jsonl"), `${bLines.join("\n")}\n`, "utf8");
}

beforeEach(() => {
	clearUsageScanCache();
});

afterEach(async () => {
	clearUsageScanCache();
	vi.unstubAllEnvs();
	while (fixtureDirs.length > 0) {
		const dir = fixtureDirs.pop()!;
		await recycleFixture(dir);
	}
});

describe("extractUsageRecord 与时间戳解析", () => {
	it("只接受 message + assistant + usage 行，totalTokens 缺失用四部分之和", () => {
		const line = assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, reasoning: 3, cost: { total: 0 } } });
		const record = extractUsageRecord(line, "D:\\workspace\\demo-app");
		expect(record).toMatchObject({
			ts: new Date(2026, 9, 20, 11, 0).getTime(),
			model: "grok-4.7",
			provider: "xai",
			cwd: "D:\\workspace\\demo-app",
			input: 10,
			output: 5,
			cacheRead: 2,
			cacheWrite: 1,
			reasoning: 3,
			tokens: 18,
			cost: 0,
			hasCost: false,
		});
		expect(extractUsageRecord(assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), role: "user", usage: { input: 1 } }))).toBeNull();
		expect(extractUsageRecord(assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 1 } }).replace('"type":"message"', '"type":"model_change"'))).toBeNull();
		expect(extractUsageRecord('{"type":"message","message":{"role":"assistant"}}')).toBeNull();
		expect(extractUsageRecord('{not valid json "usage"')).toBeNull();
	});

	it("cost.total 非有限正数时不计价；model/provider 缺失为空串", () => {
		const nonPositive = [
			assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 1, output: 1, cost: { total: 0 } } }),
			assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 1, output: 1, cost: { total: -3 } } }),
			assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 1, output: 1, cost: { total: "0.5" } } }),
			assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 1, output: 1, cost: 0.5 } }),
			assistantLine({ timestamp: iso(2026, 10, 20, 11, 0), usage: { input: 1, output: 1, cost: null } }),
		];
		for (const line of nonPositive) {
			const record = extractUsageRecord(line, "");
			expect(record).not.toBeNull();
			expect(record!.hasCost).toBe(false);
			expect(record!.cost).toBe(0);
			expect(record!.tokens).toBe(2);
		}
		const missingMeta = JSON.stringify({ type: "message", timestamp: iso(2026, 10, 20, 11, 0), message: { role: "assistant", usage: { input: 2, output: 3, totalTokens: 7, cost: { total: 0.25 } } } });
		expect(extractUsageRecord(missingMeta, "/ws/x")).toMatchObject({ model: "", provider: "", cwd: "/ws/x", tokens: 7, cost: 0.25, hasCost: true });
	});

	it("时间戳：entry.timestamp 优先，message.timestamp 回退；>1e12 为 ms，否则秒×1000", () => {
		const primary = new Date(2026, 9, 20, 9, 5).getTime();
		const secondary = new Date(2026, 9, 20, 8, 0).getTime();
		expect(parseRecordTimestamp(new Date(2026, 9, 20, 9, 5).toISOString(), new Date(2026, 9, 20, 8, 0).toISOString())).toBe(primary);
		expect(parseRecordTimestamp(primary, secondary)).toBe(primary);
		expect(parseRecordTimestamp(primary)).toBe(primary);
		expect(parseRecordTimestamp(Math.floor(secondary / 1000))).toBe(secondary);
		expect(parseRecordTimestamp("garbage", Math.floor(secondary / 1000))).toBe(secondary);
		expect(parseRecordTimestamp(undefined, secondary)).toBe(secondary);
		expect(parseRecordTimestamp(undefined, undefined)).toBeNull();
		expect(parseRecordTimestamp("not-a-date", null)).toBeNull();
		expect(parseRecordTimestamp(0, -5)).toBeNull();
		expect(parseRecordTimestamp(Number.NaN)).toBeNull();
	});

	it("极端时间戳（2000 年前 / 2100 年后 / 单位写错）视为无效，主时间戳无效时回退次时间戳", () => {
		const validFallback = new Date(2026, 9, 20, 8, 0).getTime();
		expect(parseRecordTimestamp(1)).toBeNull(); // 1 秒 → 1970 年
		expect(parseRecordTimestamp(1, 1)).toBeNull();
		expect(parseRecordTimestamp(new Date(1999, 11, 31, 23, 59, 59).getTime())).toBeNull();
		expect(parseRecordTimestamp(new Date(2100, 0, 3).getTime())).toBeNull();
		expect(parseRecordTimestamp("9999-12-31T00:00:00.000Z")).toBeNull();
		expect(parseRecordTimestamp(99_999_999_999_999)).toBeNull();
		expect(parseRecordTimestamp(Number.MAX_SAFE_INTEGER)).toBeNull();
		// 主时间戳异常但次时间戳合理 → 回退成功
		expect(parseRecordTimestamp(1, validFallback)).toBe(validFallback);
		expect(parseRecordTimestamp("9999-12-31T00:00:00.000Z", validFallback)).toBe(validFallback);
		// 边界：本地 2000-01-01 与 2100-01-01 合法（2000 年的 ms 数值 <1e12 按规则视为秒，这里用 ISO 字符串验证下界）
		expect(parseRecordTimestamp(new Date(2000, 0, 1).toISOString())).toBe(new Date(2000, 0, 1).getTime());
		expect(parseRecordTimestamp(new Date(2002, 0, 1).getTime())).toBe(new Date(2002, 0, 1).getTime());
		expect(parseRecordTimestamp(new Date(2100, 0, 1, 12).getTime())).toBe(new Date(2100, 0, 1, 12).getTime());
	});
});

describe("getUsageReport 聚合（临时 PI 会话夹具）", () => {
	let dir: string;
	let sessionsDir: string;

	beforeEach(() => {
		const made = makeAgentDir();
		dir = made.agentDir;
		sessionsDir = made.sessionsDir;
		writeFixtures(sessionsDir);
	});

	it("range=1（今天）：totals、小时桶、上期（昨天同一时刻）、breakdown 与 stats", async () => {
		const { payload, records } = await getUsageReport({ range: "1", now: NOW, agentDir: dir });
		expect(payload.range).toBe("1");
		expect(payload.granularity).toBe("hour");
		expect(payload.generatedAt).toBe(NOW);
		expect(payload.filesScanned).toBe(2);
		expect(payload.messageCount).toBe(4);
		expect(records).toHaveLength(4);
		expect(records.map((item) => item.ts)).toEqual([...records.map((item) => item.ts)].sort((a, b) => a - b));

		expect(payload.totals).toMatchObject({
			tokens: 10602,
			input: 7679,
			output: 1068,
			cacheRead: 1654,
			cacheWrite: 201,
			reasoning: 330,
			requests: 4,
			unpricedTokens: 2618,
			activeMs: 180_000,
		});
		expect(payload.totals.cost).toBeCloseTo(0.0176, 10);

		expect(payload.heroTodayTokens).toBe(10602);
		expect(payload.last30DaysTokens).toBe(28302);
		expect(payload.last30DaysCost).toBeCloseTo(0.0996, 10);
		expect(payload.last30DaysUnpricedTokens).toBe(2618);
		expect(payload.averageLinePerBucket).toBeCloseTo(28302 / 720, 10);

		expect(payload.buckets).toHaveLength(17);
		expect(payload.buckets[9]).toMatchObject({ key: `${localDateKey(NOW)}-09`, label: "9时", tokens: 7984, requests: 2, cacheRead: 1152, input: 5669, output: 963 });
		expect(payload.buckets[9]!.cost).toBeCloseTo(0.0176, 10);
		expect(payload.buckets[9]!.modelTokens).toEqual([6284, 1700]);
		expect(payload.buckets[10]).toMatchObject({ unpricedTokens: 2600, modelTokens: [0, 2600] });
		for (const [index, model] of payload.breakdownByModel.entries()) {
			expect(payload.buckets.reduce((sum, bucket) => sum + (bucket.modelTokens?.[index] ?? 0), 0)).toBe(model.tokens);
		}
		expect(payload.buckets[10]).toMatchObject({ tokens: 2600, requests: 1, cacheRead: 500, input: 2000, output: 100 });
		expect(payload.buckets[11]).toMatchObject({ tokens: 18, requests: 1 });
		expect(payload.buckets[8]).toMatchObject({ tokens: 0, requests: 0 });

		expect(payload.previousTotals).not.toBeNull();
		expect(payload.previousTotals).toMatchObject({ tokens: 2000, requests: 2, input: 1000, output: 1000, unpricedTokens: 0, activeMs: 0 });
		expect(payload.previousTotals!.cost).toBeCloseTo(0.03, 10);
		expect(payload.previousBuckets).toHaveLength(17);
		expect(payload.previousBuckets[12]).toMatchObject({ tokens: 2000, requests: 2 });

		expect(payload.breakdownByModel.map((row) => [row.key, row.label, row.tokens, row.requests])).toEqual([
			["grok-4.7", "grok-4.7", 6302, 2],
			["claude-sonnet-4", "claude-sonnet-4", 4300, 2],
		]);
		expect(payload.breakdownByModel[0]!.share).toBeCloseTo(6302 / 10602, 10);
		expect(payload.breakdownByModel[0]!.cost).toBeCloseTo(0.0126, 10);
		expect(payload.breakdownByProject).toEqual([
			{ key: "D:\\workspace\\demo-app", label: "demo-app", tokens: 10602, requests: 4, cost: payload.breakdownByProject[0]!.cost, unpricedTokens: 2618, share: 1 },
		]);
		expect(payload.breakdownByProject[0]!.cost).toBeCloseTo(0.0176, 10);
		expect(payload.breakdownByType.map((row) => [row.key, row.label, row.tokens])).toEqual([
			["cacheRead", "缓存读取", 1654],
			["input", "输入", 7679],
			["output", "输出", 1068],
			["cacheWrite", "缓存写入", 201],
		]);
		expect(payload.breakdownByType.reduce((sum, row) => sum + row.share, 0)).toBeCloseTo(1, 10);

		expect(payload.activityDaily).toHaveLength(366);
		// 近一年单日最大是 10/10 的 15700，今天 10602/15700 ≈ 0.675 → level 3
		expect(payload.activityDaily[365]).toMatchObject({ date: localDateKey(NOW), tokens: 10602, requests: 4, level: 3 });
		expect(payload.activityDaily[364]).toMatchObject({ date: "2026-10-19", tokens: 2000, requests: 2 });

		expect(payload.hourDistribution).toHaveLength(24);
		expect(payload.hourDistribution[9]).toMatchObject({ key: "9", label: "9时", tokens: 7984, requests: 2 });
		expect(payload.hourDistribution[12]).toMatchObject({ tokens: 2000, requests: 2 });
		expect(payload.hourDistribution[15]).toMatchObject({ tokens: 15500, requests: 1 });
		expect(payload.hourDistribution[16]).toMatchObject({ tokens: 200, requests: 1 });

		expect(payload.stats).toMatchObject({
			activeDays: 1,
			totalDaysWindow: 1,
			dailyAverageActiveTokens: 10602,
			currentStreak: 2,
			longestStreak: 2,
			longestStreakRange: "10/19 – 10/20",
			mostActiveWeekday: "tue",
			mostActiveWeekdayShare: 1,
			// 小时分布固定统计近 30 天，与筛选 range 无关
			busiestHourLabel: "15时",
			busiestHourTokens: 15500,
			topHoursRangeLabel: "15时–17时",
			quietestHourLabel: "11时",
			mostActiveLabel: "9时",
		});
		expect(payload.stats.topHoursShare).toBeCloseTo(15700 / 28302, 10);
		expect(payload.costBasisNote.length).toBeGreaterThan(0);
	});

	it("range=7：上期为再往前 7 天；range=30/90/365 与上期窗口", async () => {
		const { payload: week } = await getUsageReport({ range: "7", now: NOW, agentDir: dir });
		expect(week.buckets).toHaveLength(7);
		expect(week.totals.tokens).toBe(12602); // 今天 10602 + 昨天 2000；10/10 落在上期
		expect(week.totals.requests).toBe(6);
		expect(week.previousTotals).toMatchObject({ tokens: 15700, requests: 2 });
		expect(week.previousTotals!.cost).toBeCloseTo(0.052, 10);
		expect(week.previousBuckets).toHaveLength(7);
		expect(week.buckets[5]).toMatchObject({ key: "2026-10-19", label: "10/19", tokens: 2000, requests: 2 });
		expect(week.buckets[6]).toMatchObject({ key: "2026-10-20", label: "10/20", tokens: 10602, requests: 4 });
		expect(week.buckets[0]).toMatchObject({ key: "2026-10-14", label: "10/14", tokens: 0 });
		expect(week.stats.totalDaysWindow).toBe(7);
		expect(week.stats.activeDays).toBe(2);
		expect(week.stats.dailyAverageActiveTokens).toBe(Math.round(12602 / 2));

		const { payload: month } = await getUsageReport({ range: "30", now: NOW, agentDir: dir });
		expect(month.buckets).toHaveLength(30);
		expect(month.totals).toMatchObject({ tokens: 28302, requests: 8, unpricedTokens: 2618 });
		expect(month.totals.cost).toBeCloseTo(0.0996, 10);
		expect(month.previousTotals).not.toBeNull();
		expect(month.previousTotals).toMatchObject({ tokens: 0, requests: 0, cost: 0 });
		expect(month.previousBuckets).toHaveLength(30);
		expect(month.buckets[19]).toMatchObject({ key: "2026-10-10", tokens: 15700, requests: 2 });
		expect(month.buckets[29]).toMatchObject({ key: "2026-10-20", tokens: 10602 });
		expect(month.averageLinePerBucket).toBeCloseTo(28302 / 30, 10);
		expect(month.stats).toMatchObject({
			activeDays: 3,
			totalDaysWindow: 30,
			dailyAverageActiveTokens: Math.round(28302 / 3),
			mostActiveWeekday: "sat",
			busiestHourLabel: "15时",
			busiestHourTokens: 15500,
			topHoursRangeLabel: "15时–17时",
			quietestHourLabel: "11时",
			mostActiveLabel: "10/10",
		});
		expect(month.stats.mostActiveWeekdayShare).toBeCloseTo(15700 / 28302, 10);
		expect(month.stats.topHoursShare).toBeCloseTo(15700 / 28302, 10);

		const { payload: quarter } = await getUsageReport({ range: "90", now: NOW, agentDir: dir });
		expect(quarter.buckets).toHaveLength(90);
		expect(quarter.totals).toMatchObject({ tokens: 31302, requests: 9 });
		expect(quarter.averageLinePerBucket).toBeCloseTo(28302 / 30, 10); // N 天范围始终按近 30 天日均
		expect(quarter.previousTotals).toMatchObject({ tokens: 0, requests: 0 });

		const { payload: year } = await getUsageReport({ range: "365", now: NOW, agentDir: dir });
		expect(year.buckets).toHaveLength(365);
		expect(year.totals).toMatchObject({ tokens: 31302, requests: 9 });
		expect(year.previousTotals).toMatchObject({ tokens: 4000, requests: 1 }); // 上一年窗口里的 2025-01-01
		expect(year.previousTotals!.cost).toBeCloseTo(0.02, 10);
	});

	it("range=all：最早记录起按月分桶，无上期，activityDaily 只覆盖近 366 天", async () => {
		const { payload: all } = await getUsageReport({ range: "all", now: NOW, agentDir: dir });
		expect(all.range).toBe("all");
		expect(all.customFrom).toBeUndefined();
		expect(all.buckets).toHaveLength(22);
		expect(all.buckets[0]).toMatchObject({ key: "2025-01", label: "2025/1", tokens: 4000, requests: 1 });
		expect(all.buckets[all.buckets.length - 1]).toMatchObject({ key: "2026-10", label: "2026/10", tokens: 28302, requests: 8 });
		expect(all.buckets.find((item) => item.key === "2026-08")).toMatchObject({ label: "2026/8", tokens: 3000, requests: 1 });
		expect(all.buckets.find((item) => item.key === "2026-09")).toMatchObject({ tokens: 0, requests: 0 });
		expect(all.totals).toMatchObject({ tokens: 35302, requests: 10 });
		expect(all.totals.cost).toBeCloseTo(0.1296, 10);
		expect(all.previousTotals).toBeNull();
		expect(all.previousBuckets).toEqual([]);
		expect(all.averageLinePerBucket).toBeCloseTo(35302 / 22, 10);
		expect(all.stats.totalDaysWindow).toBe(658); // 2025-01-01 至 2026-10-20 共 658 天
		expect(all.stats.activeDays).toBe(5); // 含 2025-01-01 的 4000 token
		const activitySum = all.activityDaily.reduce((sum, day) => sum + day.tokens, 0);
		expect(activitySum).toBe(31302); // 2025-01-01 超出 366 天，不计入热力图
		expect(all.activityDaily[0]).toMatchObject({ date: "2025-10-20", tokens: 0 });
		expect(all.heroTodayTokens).toBe(10602);
	});

	it("自定义日期：payload.range 为 all，附带 customFrom/customTo/isCustomRange，hero 统计不变", async () => {
		const report = await getUsageReport({ range: "30", from: "2026-10-10", to: "2026-10-19", now: NOW, agentDir: dir });
		const { payload, records } = report;
		expect(payload.range).toBe("all");
		expect(payload.customFrom).toBe("2026-10-10");
		expect(payload.customTo).toBe("2026-10-19");
		expect(payload.isCustomRange).toBe(true);
		expect(payload.buckets).toHaveLength(10);
		expect(payload.buckets[0]).toMatchObject({ key: "2026-10-10", label: "10/10", tokens: 15700, requests: 2 });
		expect(payload.buckets[9]).toMatchObject({ key: "2026-10-19", label: "10/19", tokens: 2000, requests: 2 });
		expect(payload.totals).toMatchObject({ tokens: 17700, requests: 4 });
		expect(payload.totals.cost).toBeCloseTo(0.082, 10);
		expect(payload.messageCount).toBe(4);
		expect(records).toHaveLength(4);
		expect(payload.previousTotals).toBeNull();
		expect(payload.previousBuckets).toEqual([]);
		expect(payload.averageLinePerBucket).toBeCloseTo(17700 / 10, 10);
		expect(payload.heroTodayTokens).toBe(10602);
		expect(payload.last30DaysTokens).toBe(28302);
		expect(payload.stats).toMatchObject({ activeDays: 2, totalDaysWindow: 10, mostActiveWeekday: "sat", mostActiveLabel: "10/10" });
		expect(payload.stats.mostActiveWeekdayShare).toBeCloseTo(15700 / 17700, 10);
		expect(payload.breakdownByProject.map((row) => [row.label, row.tokens, row.requests])).toEqual([
			["project-b", 15700, 2], // 10/10 的两条记录属于 b.jsonl 的 /home/dev/project-b
			["demo-app", 2000, 2], // 10/19 的两条记录属于 a.jsonl 的 D:\workspace\demo-app
		]);
	});

	it("自定义日期 >92 天用周桶（7 天一桶，label 为起始 M/D）", async () => {
		const { payload: weekly } = await getUsageReport({ range: "30", from: "2026-01-01", to: "2026-06-30", now: NOW, agentDir: dir });
		expect(weekly.range).toBe("all");
		expect(weekly.granularity).toBe("week");
		expect(weekly.isCustomRange).toBe(true);
		expect(weekly.customFrom).toBe("2026-01-01");
		expect(weekly.customTo).toBe("2026-06-30");
		expect(weekly.buckets).toHaveLength(Math.ceil(181 / 7)); // 181 天 → 26 个周桶
		expect(weekly.buckets[0]).toMatchObject({ key: "2026-01-01", label: "1/1", tokens: 0 });
		expect(weekly.buckets[1]).toMatchObject({ key: "2026-01-08", label: "1/8", tokens: 0 });
		expect(weekly.buckets[weekly.buckets.length - 1]!.key).toBe("2026-06-25");
		// 该窗口内夹具没有记录，全部为 0 且无 NaN
		expect(weekly.totals.tokens).toBe(0);
		expect(weekly.messageCount).toBe(0);
		expect(weekly.stats.totalDaysWindow).toBe(181);
		expect(weekly.averageLinePerBucket).toBe(0);
		expect(weekly.buckets.every((bucket) => bucket.tokens === 0 && bucket.requests === 0)).toBe(true);
		// 8 月至 10 月的记录都在窗口外
		const { payload: withOctober } = await getUsageReport({ range: "30", from: "2026-01-01", to: "2026-10-20", now: NOW, agentDir: dir });
		expect(withOctober.buckets).toHaveLength(Math.ceil(293 / 7));
		expect(withOctober.totals.tokens).toBe(31302); // 不含 2025-01-01 的 4000
		expect(withOctober.totals.requests).toBe(9);
		const oct10Bucket = withOctober.buckets.find((bucket) => bucket.key === "2026-10-08");
		expect(oct10Bucket).toMatchObject({ label: "10/8", tokens: 15700, requests: 2 });
	});

	it("自定义极长区间（1970 → 2026）截断为最近 3660 天：周桶不超过 523 个，回显生效的起止日期", async () => {
		const report = await getUsageReport({ range: "30", from: "1970-01-01", to: "2026-10-20", now: NOW, agentDir: dir });
		const expectedFrom = shiftLocalDays(localDayStart(NOW), -(MAX_USAGE_RANGE_DAYS - 1));
		expect(report.payload.range).toBe("all");
		expect(report.payload.customFrom).toBe(localDateKey(expectedFrom));
		expect(report.payload.customTo).toBe("2026-10-20");
		expect(report.payload.isCustomRange).toBe(true);
		expect(report.payload.stats.totalDaysWindow).toBe(MAX_USAGE_RANGE_DAYS);
		expect(report.payload.buckets).toHaveLength(Math.ceil(MAX_USAGE_RANGE_DAYS / 7));
		expect(report.payload.buckets.length).toBeLessThanOrEqual(523);
		expect(report.payload.buckets[0]!.key).toBe(localDateKey(expectedFrom));
		// 最后一个周桶（10/15 起）覆盖到 10/20：含昨天 2 条 + 今天 4 条
		expect(report.payload.buckets[report.payload.buckets.length - 1]).toMatchObject({ key: "2026-10-15", tokens: 12602, requests: 6 });
		// 夹具里的记录都在 2025–2026 年，落在截断后的窗口内，总计不变
		expect(report.payload.totals.tokens).toBe(35302);
		expect(report.payload.totals.requests).toBe(10);
		expect(report.records).toHaveLength(10);
	});

	it("非法 from/to 与非法 range 归一化", async () => {
		const { payload: invalidDates } = await getUsageReport({ range: "7", from: "2026-02-30", to: "2026-03-05", now: NOW, agentDir: dir });
		expect(invalidDates.range).toBe("7");
		expect(invalidDates.customFrom).toBeUndefined();
		expect(invalidDates.buckets).toHaveLength(7);
		const { payload: bogusRange } = await getUsageReport({ range: "bogus", now: NOW, agentDir: dir });
		expect(bogusRange.range).toBe("30");
		expect(bogusRange.buckets).toHaveLength(30);
		const { payload: reversed } = await getUsageReport({ range: "7", from: "2026-10-19", to: "2026-10-10", now: NOW, agentDir: dir });
		expect(reversed.range).toBe("7");
		expect(reversed.buckets).toHaveLength(7);
	});

	it("CSV：从窗口记录生成，带 BOM、表头、正确转义与费用列", async () => {
		const report = await getUsageReport({ range: "1", now: NOW, agentDir: dir });
		const csv = buildUsageCsv(report.records);
		expect(csv.startsWith(USAGE_CSV_BOM)).toBe(true);
		const lines = csv.slice(1).split("\r\n");
		expect(lines).toHaveLength(5);
		expect(lines[0]).toBe("时间(ISO),模型,提供方,工作区,输入token,输出token,缓存读取,缓存写入,总token,费用USD");
		expect(lines[1]).toBe(`${iso(2026, 10, 20, 9, 5)},grok-4.7,xai,D:\\workspace\\demo-app,4669,463,1152,0,6284,0.012600`);
		expect(lines[2]).toBe(`${iso(2026, 10, 20, 9, 8)},claude-sonnet-4,anthropic,D:\\workspace\\demo-app,1000,500,0,200,1700,0.005000`);
		expect(lines[3]).toBe(`${iso(2026, 10, 20, 10, 30)},claude-sonnet-4,anthropic,D:\\workspace\\demo-app,2000,100,500,0,2600,0.000000`);
		expect(lines[4]).toBe(`${iso(2026, 10, 20, 11, 0)},grok-4.7,xai,D:\\workspace\\demo-app,10,5,2,1,18,0.000000`);
	});

	it("按文件 (mtimeMs, size) 缓存：文件追加新记录后 force 能读到新数据", async () => {
		const { payload: before } = await getUsageReport({ range: "1", now: NOW, agentDir: dir });
		expect(before.heroTodayTokens).toBe(10602);
		expect(before.messageCount).toBe(4);

		const fileA = path.join(sessionsDir, "project-a", "a.jsonl");
		const extra = assistantLine({
			timestamp: iso(2026, 10, 20, 12, 0),
			provider: "xai",
			model: "grok-4.7",
			usage: { input: 600, output: 300, cacheRead: 100, cacheWrite: 0, reasoning: 0, totalTokens: 1000, cost: { total: 0.001 } },
		});
		fs.appendFileSync(fileA, `${extra}\n`, "utf8");

		const { payload: after } = await getUsageReport({ range: "1", now: NOW, agentDir: dir, force: true });
		expect(after.heroTodayTokens).toBe(11602);
		expect(after.messageCount).toBe(5);
		expect(after.totals.requests).toBe(5);
		expect(after.totals.tokens).toBe(11602);
		expect(after.totals.cost).toBeCloseTo(0.0186, 10);
	});

	it("getAgentDir 支持 PI_CODING_AGENT_DIR 重定向，不传 agentDir 时按环境变量读取", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", dir);
		expect(path.resolve(getAgentDir())).toBe(path.resolve(dir));
		clearUsageScanCache();
		const scan = await scanUsageRecords(undefined, { force: true, now: NOW });
		expect(scan.filesScanned).toBe(2);
		expect(scan.records).toHaveLength(10);
		expect(scan.records[0]!.ts).toBe(new Date(2025, 0, 1, 10, 0).getTime());
		const { payload: stats } = await getUsageReport({ range: "30", now: NOW });
		expect(stats.totals.tokens).toBe(28302);
		expect(stats.heroTodayTokens).toBe(10602);
	});
});

describe("会话目录遍历与流式扫描边界", () => {
	it("递归扫描 sessions/**/*.jsonl，忽略非 jsonl；scanSessionFile 流式读取逐行提取", async () => {
		const { agentDir, sessionsDir } = makeAgentDir();
		const nested = path.join(sessionsDir, "workspace", "deep");
		fs.mkdirSync(nested, { recursive: true });
		const lines = [
			JSON.stringify({ type: "session", version: 3, id: "session-c", timestamp: iso(2026, 10, 20, 8, 0), cwd: "/nested/repo" }),
			"",
			assistantLine({ timestamp: iso(2026, 10, 20, 8, 30), provider: "xai", model: "grok-4.7", usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 5, reasoning: 0, totalTokens: 175, cost: { total: 0.005 } } }),
			"corrupted line without usage",
			assistantLine({ timestamp: iso(2026, 10, 20, 8, 31), provider: "xai", model: "grok-4.7", usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 20, cost: { total: 0.001 } } }),
		];
		const file = path.join(nested, "c.jsonl");
		fs.writeFileSync(file, `\uFEFF${lines.join("\r\n")}\r\n`, "utf8");
		fs.writeFileSync(path.join(nested, "other.json"), "{}", "utf8");
		fs.writeFileSync(path.join(nested, "ignored.jsonl.bak"), "{}", "utf8");

		const scanned = await scanSessionFile(file);
		expect(scanned).toHaveLength(2);
		expect(scanned[0]).toMatchObject({ cwd: "/nested/repo", tokens: 175, input: 100, output: 50, cacheRead: 20, cacheWrite: 5 });
		expect(scanned[0]!.ts).toBe(new Date(2026, 9, 20, 8, 30).getTime());

		clearUsageScanCache();
		const report = await getUsageReport({ range: "1", now: NOW, agentDir });
		expect(report.payload.filesScanned).toBe(1);
		expect(report.payload.totals.tokens).toBe(195);
		expect(report.payload.totals.requests).toBe(2);
		expect(report.payload.breakdownByProject).toEqual([
			{ key: "/nested/repo", label: "repo", tokens: 195, requests: 2, cost: report.payload.breakdownByProject[0]!.cost, share: 1 },
		]);
		expect(report.payload.breakdownByProject[0]!.cost).toBeCloseTo(0.006, 10);
	});

	it("range=all 遇到 2005 年的极早记录：按近 3660 天截断，月桶有上限且旧记录不计入窗口总计", async () => {
		const { agentDir, sessionsDir } = makeAgentDir();
		const folder = path.join(sessionsDir, "old");
		fs.mkdirSync(folder, { recursive: true });
		const lines = [
			JSON.stringify({ type: "session", version: 3, id: "old", timestamp: iso(2005, 6, 1, 8), cwd: "/ws/old" }),
			assistantLine({ timestamp: iso(2005, 6, 1, 9, 0), usage: { input: 4000, output: 1000, totalTokens: 5000, cost: { total: 0.05 } } }),
			assistantLine({ timestamp: iso(2026, 10, 20, 9, 0), usage: { input: 100, output: 0, totalTokens: 100, cost: { total: 0.001 } } }),
		];
		fs.writeFileSync(path.join(folder, "old.jsonl"), `${lines.join("\n")}\n`, "utf8");
		clearUsageScanCache();
		const { payload: all } = await getUsageReport({ range: "all", now: NOW, agentDir });
		const expectedFrom = shiftLocalDays(localDayStart(NOW), -(MAX_USAGE_RANGE_DAYS - 1));
		expect(all.stats.totalDaysWindow).toBe(MAX_USAGE_RANGE_DAYS);
		expect(all.buckets.length).toBeGreaterThan(100);
		expect(all.buckets.length).toBeLessThanOrEqual(123);
		expect(all.buckets[0]!.key).toBe(localMonthKey(expectedFrom));
		expect(all.buckets[all.buckets.length - 1]!.key).toBe("2026-10");
		expect(all.totals.tokens).toBe(100);
		expect(all.messageCount).toBe(1);
		expect(all.heroTodayTokens).toBe(100);
		expect(all.filesScanned).toBe(1);
		const serialized = JSON.stringify(all);
		expect(serialized).not.toContain("NaN");
		expect(serialized).not.toContain("Infinity");
	});

	it("sessions 目录不存在时返回空数据且所有字段安全为 0", async () => {
		const { agentDir } = makeAgentDir();
		const { payload: empty } = await getUsageReport({ range: "30", now: NOW, agentDir });
		expect(empty.filesScanned).toBe(0);
		expect(empty.messageCount).toBe(0);
		expect(empty.totals.tokens).toBe(0);
		expect(empty.buckets).toHaveLength(30);
		expect(empty.previousTotals).not.toBeNull();
		expect(empty.previousTotals!.tokens).toBe(0);
		expect(empty.averageLinePerBucket).toBe(0);
		expect(empty.breakdownByModel).toEqual([]);
		expect(empty.breakdownByProject).toEqual([]);
		expect(empty.breakdownByType.every((row) => row.share === 0)).toBe(true);
		expect(empty.heroTodayTokens).toBe(0);
		expect(empty.activityDaily).toHaveLength(366);
		expect(empty.activityDaily.every((day) => day.level === 0)).toBe(true);
		expect(empty.stats).toMatchObject({
			activeDays: 0,
			dailyAverageActiveTokens: 0,
			currentStreak: 0,
			longestStreak: 0,
			busiestHourLabel: "-",
			busiestHourTokens: 0,
			topHoursShare: 0,
			topHoursRangeLabel: "-",
			quietestHourLabel: "-",
			mostActiveLabel: "-",
		});
		const serialized = JSON.stringify(empty);
		expect(serialized).not.toContain("NaN");
		expect(serialized).not.toContain("Infinity");
		const { payload: all } = await getUsageReport({ range: "all", now: NOW, agentDir });
		expect(all.buckets).toHaveLength(30);
		expect(all.previousTotals).toBeNull();
	});
});
