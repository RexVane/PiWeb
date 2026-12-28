/**
 * /api/usage 路由行为：参数透传、JSON / CSV / JSON 附件响应、BOM 与 CSV 转义、同源检查、错误脱敏。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("@/lib/usage-stats", () => ({ getUsageReport: deps.report }));

import { GET } from "@/app/api/usage/route";
import type { UsageStatsPayloadWithCustom, UsageRecord } from "@/lib/usage-stats-shared";

const HOST = "127.0.0.1:30141";

function request(path = "/api/usage", headers: Record<string, string> = {}): Request {
	return new Request(`http://${HOST}${path}`, { headers });
}

function makePayload(overrides: Partial<UsageStatsPayloadWithCustom> = {}): UsageStatsPayloadWithCustom {
	const bucket = { key: "2026-10-20", label: "10/20", tokens: 170, requests: 2, cost: 0.0126, cacheRead: 20, input: 100, output: 50 };
	return {
		generatedAt: 1_792_000_000_000,
		range: "30",
		heroTodayTokens: 170,
		last30DaysTokens: 170,
		last30DaysCost: 0.0126,
		totals: { tokens: 170, input: 100, output: 50, cacheRead: 20, cacheWrite: 0, reasoning: 0, requests: 2, cost: 0.0126, unpricedTokens: 0, activeMs: 1000 },
		previousTotals: null,
		buckets: [bucket],
		previousBuckets: [],
		averageLinePerBucket: 5,
		breakdownByModel: [],
		breakdownByProject: [],
		breakdownByType: [],
		activityDaily: [],
		hourDistribution: [],
		stats: {
			activeDays: 1,
			totalDaysWindow: 30,
			dailyAverageActiveTokens: 170,
			currentStreak: 1,
			longestStreak: 1,
			mostActiveWeekday: "tue",
			mostActiveWeekdayShare: 1,
			busiestHourLabel: "9时",
			busiestHourTokens: 170,
			topHoursShare: 1,
			topHoursRangeLabel: "9时–11时",
			quietestHourLabel: "9时",
			mostActiveLabel: "10/20",
		},
		costBasisNote: "note",
		filesScanned: 2,
		messageCount: 2,
		...overrides,
	};
}

const RECORDS: UsageRecord[] = [
	{ ts: Date.UTC(2026, 9, 20, 2, 30), model: "grok-4.7", provider: "xai", cwd: "D:\\workspace\\demo-app", input: 100, output: 50, cacheRead: 20, cacheWrite: 0, reasoning: 0, cost: 0.0126, hasCost: true, tokens: 170 },
	{ ts: Date.UTC(2026, 9, 20, 1, 5), model: 'gpt,"x"', provider: "openai", cwd: "D:\\workspace\\demo-app, Inc", input: 2000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, hasCost: false, tokens: 2100 },
];

beforeEach(() => {
	vi.resetAllMocks();
	deps.report.mockResolvedValue({ payload: makePayload(), records: RECORDS });
});

describe("/api/usage GET", () => {
	it("默认返回 { success, data } 与 private, no-store 缓存头", async () => {
		const response = await GET(request("/api/usage"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(response.headers.get("Content-Type")).toContain("application/json");
		expect(await response.json()).toEqual({ success: true, data: makePayload() });
		expect(deps.report).toHaveBeenCalledTimes(1);
		expect(deps.report).toHaveBeenCalledWith({ range: null, from: null, to: null, force: false });
	});

	it("透传 range / from / to / force=1", async () => {
		const payload = makePayload({ range: "all", customFrom: "2026-10-01", customTo: "2026-10-10", isCustomRange: true });
		deps.report.mockResolvedValueOnce({ payload, records: RECORDS });
		const response = await GET(request("/api/usage?range=7&from=2026-10-01&to=2026-10-10&force=1"));
		expect(response.status).toBe(200);
		expect(deps.report).toHaveBeenCalledWith({ range: "7", from: "2026-10-01", to: "2026-10-10", force: true });
		expect(await response.json()).toEqual({ success: true, data: payload });
	});

	it("format=csv 返回带 UTF-8 BOM 的 text/csv 附件，字段按 CSV 规则转义", async () => {
		const response = await GET(request("/api/usage?range=30&format=csv"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
		expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="piweb-usage-30d.csv"');
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]); // UTF-8 BOM 字节
		const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
		expect(text.startsWith("\uFEFF")).toBe(true);
		const lines = text.slice(1).split("\r\n");
		expect(lines).toHaveLength(3);
		expect(lines[0]).toBe("时间(ISO),模型,提供方,工作区,输入token,输出token,缓存读取,缓存写入,总token,费用USD");
		expect(lines[1]).toBe('2026-10-20T01:05:00.000Z,"gpt,""x""",openai,"D:\\workspace\\demo-app, Inc",2000,100,0,0,2100,0.000000');
		expect(lines[2]).toBe("2026-10-20T02:30:00.000Z,grok-4.7,xai,D:\\workspace\\demo-app,100,50,20,0,170,0.012600");
	});

	it("CSV 导出对公式前缀（= + - @）做单引号中和，避免表格把单元格当公式执行", async () => {
		const dangerous: UsageRecord[] = [
			{ ts: Date.UTC(2026, 9, 20, 1, 5), model: '=HYPERLINK("http://evil","x")', provider: "+cmd", cwd: "@workspace", input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0.001, hasCost: true, tokens: 15 },
			{ ts: Date.UTC(2026, 9, 20, 1, 6), model: "-2+3", provider: "=1+1", cwd: "D:\\workspace\\demo-app", input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0, hasCost: false, tokens: 15 },
		];
		deps.report.mockResolvedValueOnce({ payload: makePayload(), records: dangerous });
		const response = await GET(request("/api/usage?range=30&format=csv"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
		const lines = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).slice(1).split("\r\n");
		expect(lines).toHaveLength(3);
		expect(lines[1]).toBe(`2026-10-20T01:05:00.000Z,"'=HYPERLINK(""http://evil"",""x"")",'+cmd,'@workspace,10,5,0,0,15,0.001000`);
		expect(lines[2]).toBe("2026-10-20T01:06:00.000Z,'-2+3,'=1+1,D:\\workspace\\demo-app,10,5,0,0,15,0.000000");
	});

	it("自定义区间的 CSV 文件名使用 from_to", async () => {
		const payload = makePayload({ range: "all", customFrom: "2026-10-01", customTo: "2026-10-10", isCustomRange: true });
		deps.report.mockResolvedValueOnce({ payload, records: RECORDS });
		const response = await GET(request("/api/usage?range=all&from=2026-10-01&to=2026-10-10&format=csv"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="piweb-usage-2026-10-01_2026-10-10.csv"');
	});

	it("format=json 返回 JSON 附件头与 { success, data }", async () => {
		const payload = makePayload({ range: "7" });
		deps.report.mockResolvedValueOnce({ payload, records: RECORDS });
		const response = await GET(request("/api/usage?range=7&format=json"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
		expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="piweb-usage-7d.json"');
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ success: true, data: payload });
	});

	it("自定义区间的 JSON 附件文件名使用 from_to；all 用 all.json", async () => {
		deps.report.mockResolvedValueOnce({
			payload: makePayload({ range: "all", customFrom: "2026-10-01", customTo: "2026-10-10", isCustomRange: true }),
			records: RECORDS,
		});
		const custom = await GET(request("/api/usage?from=2026-10-01&to=2026-10-10&format=json"));
		expect(custom.headers.get("Content-Disposition")).toBe('attachment; filename="piweb-usage-2026-10-01_2026-10-10.json"');

		deps.report.mockResolvedValueOnce({ payload: makePayload({ range: "all" }), records: RECORDS });
		const all = await GET(request("/api/usage?range=all&format=json"));
		expect(all.headers.get("Content-Disposition")).toBe('attachment; filename="piweb-usage-all.json"');
	});

	it("跨站请求返回 403 且不触发扫描；同源 Origin 正常放行", async () => {
		const blocked = await GET(request("/api/usage?range=30", { origin: "https://evil.test" }));
		expect(blocked.status).toBe(403);
		expect(blocked.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await blocked.json()).toEqual({ success: false, error: "cross-origin request rejected" });
		expect(deps.report).not.toHaveBeenCalled();

		const crossSite = await GET(request("/api/usage", { "sec-fetch-site": "cross-site" }));
		expect(crossSite.status).toBe(403);
		expect(deps.report).not.toHaveBeenCalled();

		const sameOrigin = await GET(request("/api/usage", { origin: `http://${HOST}` }));
		expect(sameOrigin.status).toBe(200);
		expect(deps.report).toHaveBeenCalledTimes(1);
	});

	it("聚合失败时返回 500 与脱敏错误", async () => {
		deps.report.mockRejectedValueOnce(new Error("boom at C:\\workspace\\private\\project"));
		const response = await GET(request("/api/usage?range=30"));
		expect(response.status).toBe(500);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ success: false, error: "请求失败，请重试。", errorCode: "REQUEST_FAILED" });
	});
});
