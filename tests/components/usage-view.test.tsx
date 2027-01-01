// @vitest-environment jsdom
/**
 * 用量工作区视图：布局要素、4 指标卡、明细切换、range 切换请求、套餐额度圆环与无「全部智能体」下拉。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UsageWorkspaceView } from "@/components/usage/UsageWorkspaceView";
import { QUOTA_PROVIDER_IDS, runQuotaProbes, selectQuotaProviderTargets, type QuotaFetch } from "@/components/usage/usage-quota-probe";
import type { UsageBucket, UsageDayActivity, UsageRangeKey, UsageStatsPayload, UsageTotals } from "@/lib/contracts/kettu-refresh";
import { dateKeyToMonthDay, localDateKey, localDayStart, makeLocalDayTs, shiftLocalDays } from "@/lib/usage-stats-shared";
import { I18nProvider } from "@/i18n";

const NOW = new Date(2026, 9, 20, 16, 0, 0).getTime();

beforeEach(() => {
	vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function bucket(key: string, label: string, tokens = 0, requests = 0, cost = 0): UsageBucket {
	return { key, label, tokens, requests, cost, cacheRead: 0, input: 0, output: 0 };
}

function zeroTotals(): UsageTotals {
	return { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, requests: 0, cost: 0, unpricedTokens: 0, activeMs: 0 };
}

function makeActivityDaily(empty: boolean): UsageDayActivity[] {
	const todayStart = localDayStart(NOW);
	const days: UsageDayActivity[] = [];
	for (let i = 365; i >= 0; i -= 1) {
		const date = localDateKey(shiftLocalDays(todayStart, -i));
		let tokens = 0;
		let requests = 0;
		if (!empty) {
			if (i === 0) {
				tokens = 5000;
				requests = 2;
			} else if (i === 1) {
				tokens = 3000;
				requests = 1;
			} else if (i === 5) {
				tokens = 1000;
				requests = 1;
			}
		}
		const level = (tokens <= 0 ? 0 : tokens / 5000 <= 0.25 ? 1 : tokens / 5000 <= 0.5 ? 2 : tokens / 5000 <= 0.8 ? 3 : 4) as UsageDayActivity["level"];
		days.push({ date, tokens, requests, cost: 0, level });
	}
	return days;
}

function makePayload(range: UsageRangeKey, options: { customFrom?: string; customTo?: string; empty?: boolean } = {}): UsageStatsPayload {
	const empty = Boolean(options.empty);
	const todayStart = localDayStart(NOW);
	let buckets: UsageBucket[];
	if (options.customFrom && options.customTo) {
		const start = localDayStart(makeLocalDayTs(options.customFrom, false)!);
		buckets = Array.from({ length: 10 }, (_, i) => {
			const key = localDateKey(shiftLocalDays(start, i));
			return bucket(key, dateKeyToMonthDay(key), !empty && i === 0 ? 9000 : 0, !empty && i === 0 ? 2 : 0, !empty && i === 0 ? 0.2 : 0);
		});
	} else if (range === "1") {
		buckets = Array.from({ length: 17 }, (_, h) => {
			const key = `${localDateKey(NOW)}-${String(h).padStart(2, "0")}`;
			return bucket(key, `${h}时`, !empty && h === 9 ? 4000 : !empty && h === 10 ? 1000 : 0, !empty && h === 9 ? 3 : !empty && h === 10 ? 2 : 0, !empty && h === 9 ? 0.2 : !empty && h === 10 ? 0.13 : 0);
		});
	} else {
		const count = range === "365" ? 365 : range === "90" ? 90 : range === "all" ? 30 : Number(range);
		const start = shiftLocalDays(todayStart, -(count - 1));
		buckets = Array.from({ length: count }, (_, i) => {
			const key = localDateKey(shiftLocalDays(start, i));
			const tokens = !empty && i === count - 1 ? 5000 : !empty && i === count - 8 ? 10000 : 0;
			const requests = !empty && i === count - 1 ? 2 : !empty && i === count - 8 ? 3 : 0;
			const cost = !empty && i === count - 1 ? 0.13 : !empty && i === count - 8 ? 0.2 : 0;
			return bucket(key, dateKeyToMonthDay(key), tokens, requests, cost);
		});
	}

	const hourDistribution = Array.from({ length: 24 }, (_, h) => {
		const tokens = empty ? 0 : h === 17 ? 4000 : h === 18 ? 5000 : h === 12 ? 300 : h === 9 ? 1200 : 0;
		const requests = tokens > 0 ? 1 : 0;
		return { ...bucket(String(h), `${h}时`, tokens, requests, 0), cacheRead: 0, input: 0, output: 0 };
	});

	const isAll = range === "all";
	const totals: UsageTotals = empty
		? zeroTotals()
		: { tokens: 15000, input: 2000, output: 500, cacheRead: 12000, cacheWrite: 500, reasoning: 100, requests: 5, cost: 0.33, unpricedTokens: 0, activeMs: 60_000 };
	const previousTotals: UsageTotals | null = empty || isAll
		? null
		: { tokens: 10000, input: 1500, output: 400, cacheRead: 8000, cacheWrite: 100, reasoning: 50, requests: 4, cost: 0.2, unpricedTokens: 0, activeMs: 30_000 };

	return {
		generatedAt: NOW,
		range,
		...(options.customFrom && options.customTo ? { customFrom: options.customFrom, customTo: options.customTo, isCustomRange: true } : {}),
		heroTodayTokens: empty ? 0 : 5000,
		last30DaysTokens: empty ? 0 : 15000,
		last30DaysCost: empty ? 0 : 0.33,
		totals,
		previousTotals,
		buckets,
		previousBuckets: [],
		averageLinePerBucket: empty ? 0 : 100,
		breakdownByModel: empty
			? []
			: [
					{ key: "grok-4.7", label: "grok-4.7", tokens: 9000, requests: 3, cost: 0.2, share: 0.6 },
					{ key: "claude-sonnet-4", label: "claude-sonnet-4", tokens: 4000, requests: 1, cost: 0.1, share: 0.2667 },
					{ key: "gpt-5", label: "gpt-5", tokens: 1500, requests: 1, cost: 0.03, share: 0.1 },
					{ key: "gemini", label: "gemini", tokens: 500, requests: 0, cost: 0, share: 0.0333 },
				],
		breakdownByProject: empty
			? []
			: [
					{ key: "D:\\workspace\\demo-app", label: "demo-app", tokens: 12000, requests: 4, cost: 0.3, share: 0.8 },
					{ key: "/home/dev/other", label: "other", tokens: 3000, requests: 1, cost: 0.03, share: 0.2 },
				],
		breakdownByType: [
			{ key: "cacheRead", label: "缓存读取", tokens: empty ? 0 : 12000, requests: empty ? 0 : 5, cost: 0, share: empty ? 0 : 12000 / 15000 },
			{ key: "input", label: "输入", tokens: empty ? 0 : 2000, requests: empty ? 0 : 5, cost: 0, share: empty ? 0 : 2000 / 15000 },
			{ key: "output", label: "输出", tokens: empty ? 0 : 500, requests: empty ? 0 : 5, cost: 0, share: empty ? 0 : 500 / 15000 },
			{ key: "cacheWrite", label: "缓存写入", tokens: empty ? 0 : 500, requests: empty ? 0 : 5, cost: 0, share: empty ? 0 : 500 / 15000 },
		],
		activityDaily: makeActivityDaily(empty),
		hourDistribution,
		stats: empty
			? {
					activeDays: 0,
					totalDaysWindow: 30,
					dailyAverageActiveTokens: 0,
					currentStreak: 0,
					longestStreak: 0,
					mostActiveWeekday: "sun",
					mostActiveWeekdayShare: 0,
					busiestHourLabel: "-",
					busiestHourTokens: 0,
					topHoursShare: 0,
					topHoursRangeLabel: "-",
					quietestHourLabel: "-",
					mostActiveLabel: "-",
				}
			: {
					activeDays: 3,
					totalDaysWindow: 30,
					dailyAverageActiveTokens: 5000,
					currentStreak: 2,
					longestStreak: 5,
					longestStreakRange: "9/29 – 10/3",
					mostActiveWeekday: "sat",
					mostActiveWeekdayShare: 0.5,
					busiestHourLabel: "18时",
					busiestHourTokens: 5000,
					topHoursShare: 9000 / 10500,
					topHoursRangeLabel: "17时–19时",
					quietestHourLabel: "12时",
					mostActiveLabel: dateKeyToMonthDay(localDateKey(shiftLocalDays(todayStart, -7))),
				},
		costBasisNote: "note",
		filesScanned: 2,
		messageCount: empty ? 0 : 5,
	};
}

interface ProviderFixture {
	id: string;
	name: string;
	authTypes?: string[];
	authConfigured?: boolean;
	authReady?: boolean;
	authCommand?: boolean;
	storedAuthType?: "api_key" | "oauth";
}

let providersFixture: ProviderFixture[] = [];
let usageFixture: Record<string, unknown> = {};
let modelsFail = false;
let failingProviders = new Set<string>();
let usageCalls: string[] = [];
let probeCalls: Array<{ providerId: string; force: boolean }> = [];
let usageHandler: ((params: URLSearchParams) => UsageStatsPayload) | null = null;

function jsonResponse(data: unknown) {
	return { ok: true, status: 200, json: async () => ({ success: true, data }) };
}

function installFetch() {
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url.startsWith("/api/usage")) {
			usageCalls.push(url);
			const params = new URL(url, "http://localhost").searchParams;
			if (usageHandler) return jsonResponse(usageHandler(params));
			const range = (params.get("range") ?? "30") as UsageRangeKey;
			const from = params.get("from");
			const to = params.get("to");
			return jsonResponse(makePayload(range, from && to ? { customFrom: from, customTo: to } : {}));
		}
		if (url.startsWith("/api/models")) {
			if (init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as { action: string; providerId: string; force?: boolean };
				probeCalls.push({ providerId: body.providerId, force: body.force === true });
				if (failingProviders.has(body.providerId)) return { ok: false, status: 500, json: async () => ({ success: false, error: "probe failed" }) };
				return jsonResponse({ usage: usageFixture[body.providerId] ?? null });
			}
			if (modelsFail) return { ok: false, status: 500, json: async () => ({ success: false, error: "boom" }) };
			return jsonResponse({ providers: providersFixture, models: [] });
		}
		throw new Error(`unexpected fetch ${url}`);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

beforeEach(() => {
	// 夹具里刻意混入 xAI（可能计费）与所有余额型 API 提供方：它们都不应在用量页被探测。
	providersFixture = [
		{ id: "xai", name: "xAI", authTypes: ["api_key"], authConfigured: true, authReady: true, storedAuthType: "api_key" },
		{ id: "deepseek", name: "DeepSeek", authTypes: ["api_key"], authConfigured: true, authReady: true },
		{ id: "openrouter", name: "OpenRouter", authTypes: ["api_key"], authConfigured: true, authReady: true },
		{ id: "moonshotai", name: "Moonshot", authTypes: ["api_key"], authConfigured: true, authReady: true },
		{ id: "moonshotai-cn", name: "Moonshot CN", authTypes: ["api_key"], authConfigured: true, authReady: true },
		{ id: "vercel-ai-gateway", name: "Vercel AI Gateway", authTypes: ["api_key"], authConfigured: true, authReady: true },
		{
			id: "openai-codex",
			name: "OpenAI Codex",
			authTypes: ["api_key", "oauth"],
			storedAuthType: "oauth",
			authConfigured: true,
			authReady: true,
		},
	];
	usageFixture = {
		xai: { kind: "xai", model: "grok-4.7", requestLimit: 100, requestRemaining: 90, tokenLimit: 1000, tokenRemaining: 900, probedAt: NOW },
		deepseek: { kind: "balance", primary: { amount: "10.00", currency: "USD" }, details: [], probedAt: NOW },
		openrouter: { kind: "balance", primary: { amount: "5.00", currency: "USD" }, details: [], probedAt: NOW },
		moonshotai: { kind: "balance", primary: { amount: "20.00", currency: "CNY" }, details: [], probedAt: NOW },
		"openai-codex": {
			kind: "quota",
			windows: [{ limitWindowSeconds: 7 * 24 * 60 * 60, remainingPercent: 86, resetAt: new Date(NOW + (3 * 60 + 25) * 60_000).toISOString() }],
			probedAt: NOW,
		},
	};
	modelsFail = false;
	failingProviders = new Set();
	usageCalls = [];
	probeCalls = [];
	usageHandler = null;
	installFetch();
});

describe("UsageWorkspaceView", () => {
	it("渲染「用量」标题、用量统计与套餐额度大卡，且不存在「全部智能体」下拉", async () => {
		render(<UsageWorkspaceView />);
		expect(screen.getByRole("heading", { level: 1, name: "用量" })).toBeTruthy();
		expect(screen.getByText("套餐额度")).toBeTruthy();

		await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());
		expect(screen.getByText("用量统计")).toBeTruthy();
		expect(screen.getByTestId("usage-hero-today").textContent).toBe("5,000");
		expect(screen.getByTestId("usage-hero-month").textContent).toContain("近 30 天 1.5万 · 约 $0.33");
		expect(screen.queryByRole("combobox")).toBeNull();
		expect(document.querySelector("select")).toBeNull();
		expect(document.body.textContent).not.toContain("全部智能体");
		expect(document.body.textContent).not.toContain("智能体");
	});

	it("4 张指标卡齐全：Token / 请求数 / 估算费用 / 来自缓存", async () => {
		usageHandler = () => makePayload("30");
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());

		const tokens = screen.getByTestId("usage-metric-tokens");
		expect(tokens.textContent).toContain("Token");
		expect(tokens.textContent).toContain("1.5万");
		expect(tokens.textContent).toContain("比之前 30 天 +50%");
		expect(tokens.textContent).toContain("每天 5,000 · 活跃 3/30 天");

		const requests = screen.getByTestId("usage-metric-requests");
		expect(requests.textContent).toContain("请求数");
		expect(requests.textContent).toContain("5");
		expect(requests.textContent).toContain("每天 1.7 次 · 每次 3,000 token");

		const cost = screen.getByTestId("usage-metric-cost");
		expect(cost.textContent).toContain("估算费用");
		expect(cost.textContent).toContain("$0.33");
		expect(cost.textContent).toContain("每次请求 $0.07");
		expect(cost.textContent).toContain("比之前 30 天 +65%");

		const cache = screen.getByTestId("usage-metric-cache");
		expect(cache.textContent).toContain("来自缓存");
		expect(screen.getByTestId("usage-cache-rate").textContent).toBe("82.8%");
		expect(cache.textContent).toContain("命中 83%");
		expect(cache.textContent).toContain("读取 1.2万 · 写入 500");
		// 3 段堆叠横条：读取 / 输入 / 输出
		expect(cache.querySelectorAll("[data-segment]")).toHaveLength(3);
	});

	it("明细「模型 / 项目 / 类型」切换有效", async () => {
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-breakdown-card")).toBeTruthy());
		const card = screen.getByTestId("usage-breakdown-card");
		expect(within(card).getByTestId("usage-breakdown-count").textContent).toBe("4 个模型");
		expect(within(card).getByTestId("usage-breakdown-price").textContent).toBe("按 API 价格 $0.33");
		expect(within(card).getByTestId("usage-breakdown-row-row:grok-4.7").textContent).toContain("60%");
		expect(within(card).getByTestId("usage-breakdown-row-row:gemini").textContent).toContain("3%");

		const projectTab = within(card).getByRole("tab", { name: "项目" });
		fireEvent.click(projectTab);
		expect(projectTab.getAttribute("aria-selected")).toBe("true");
		expect(within(card).getByTestId("usage-breakdown-count").textContent).toBe("2 个项目");
		expect(within(card).getByTestId("usage-breakdown-row-row:D:\\workspace\\demo-app").textContent).toContain("demo-app");
		expect(within(card).getByTestId("usage-breakdown-row-row:D:\\workspace\\demo-app").textContent).toContain("80%");
		expect(within(card).getByTestId("usage-breakdown-row-row:/home/dev/other").textContent).toContain("other");
		expect(within(card).getByText("项目", { selector: '[role="columnheader"]' })).toBeTruthy();

		const typeTab = within(card).getByRole("tab", { name: "类型" });
		fireEvent.click(typeTab);
		expect(typeTab.getAttribute("aria-selected")).toBe("true");
		expect(within(card).getByTestId("usage-breakdown-count").textContent).toBe("4 种类型");
		expect(within(card).getByTestId("usage-breakdown-row-row:cacheRead").textContent).toContain("缓存读取");
		expect(within(card).getByTestId("usage-breakdown-row-row:cacheWrite").textContent).toContain("缓存写入");
		expect(within(card).getByTestId("usage-breakdown-row-row:cacheRead").textContent).toContain("80%");
		// 类型模式隐藏费用列
		expect(within(card).queryByText("费用")).toBeNull();
		expect(within(card).getByText("占比")).toBeTruthy();
	});

	it("切换「7 天」按钮发起 range=7 请求，并支持自定义日期与导出", async () => {
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(usageCalls.some((url) => url === "/api/usage?range=1")).toBe(true));
		await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());

		const sevenButton = screen.getByRole("button", { name: "7 天" });
		fireEvent.click(sevenButton);
		await waitFor(() => expect(usageCalls.some((url) => url === "/api/usage?range=7")).toBe(true));
		expect(sevenButton.getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByRole("button", { name: "30 天" }).getAttribute("aria-pressed")).toBe("false");

		// 自定义日期
		fireEvent.click(screen.getByTestId("usage-calendar-button"));
		const fromInput = screen.getByLabelText("开始日期") as HTMLInputElement;
		const toInput = screen.getByLabelText("结束日期") as HTMLInputElement;
		fireEvent.change(fromInput, { target: { value: "2026-10-01" } });
		fireEvent.change(toInput, { target: { value: "2026-10-10" } });
		fireEvent.click(screen.getByRole("button", { name: "应用" }));
		await waitFor(() => expect(usageCalls.some((url) => url.includes("range=all") && url.includes("from=2026-10-01") && url.includes("to=2026-10-10"))).toBe(true));
		expect(screen.getByTestId("usage-calendar-button").textContent).toContain("2026-10-01 ~ 2026-10-10");
		expect(screen.getByTestId("usage-calendar-button").getAttribute("data-active")).toBe("true");

		// 导出菜单：CSV / JSON 下载链接带上当前 from/to 与 format
		fireEvent.click(screen.getByTestId("usage-export-button"));
		expect(screen.getByRole("menuitem", { name: "导出 CSV" })).toBeTruthy();
		fireEvent.click(screen.getByRole("menuitem", { name: "导出 CSV" }));
		expect(clickSpy).toHaveBeenCalledTimes(1);
		const csvAnchor = clickSpy.mock.instances[0] as unknown as HTMLAnchorElement;
		expect(csvAnchor.getAttribute("href")).toBe("/api/usage?range=all&from=2026-10-01&to=2026-10-10&format=csv");
		expect(csvAnchor.download).toBe("piweb-usage-2026-10-01_2026-10-10.csv");

		fireEvent.click(screen.getByTestId("usage-export-button"));
		fireEvent.click(screen.getByRole("menuitem", { name: "导出 JSON" }));
		expect(clickSpy).toHaveBeenCalledTimes(2);
		const jsonAnchor = clickSpy.mock.instances[1] as unknown as HTMLAnchorElement;
		expect(jsonAnchor.getAttribute("href")).toBe("/api/usage?range=all&from=2026-10-01&to=2026-10-10&format=json");
		expect(jsonAnchor.download).toBe("piweb-usage-2026-10-01_2026-10-10.json");
	});

	it("套餐额度：只探测 quota 白名单里的已登录订阅，xAI 与余额型 API 提供方一律不调用", async () => {
		const events: CustomEvent[] = [];
		const listener = (event: Event) => events.push(event as CustomEvent);
		window.addEventListener("piweb:open-settings", listener);
		try {
			render(<UsageWorkspaceView />);
			await waitFor(() => expect(screen.getByTestId("usage-plan-window-openai-codex-0")).toBeTruthy());
			const ring = screen.getByTestId("usage-plan-window-openai-codex-0");
			expect(ring.textContent).toContain("86%");
			expect(ring.textContent).toContain("周限");
			expect(ring.textContent).toContain("3 小时 25 分后重置");
			expect(ring.querySelector("svg")?.getAttribute("aria-label")).toContain("OpenAI Codex");
			expect(ring.querySelector("svg")?.getAttribute("aria-label")).toContain("86%");
			expect(screen.getByTestId("usage-plan-badge-openai-codex").textContent).toContain("OpenAI Codex");
			expect(screen.getByTestId("usage-plan-badge-openai-codex").getAttribute("aria-selected")).toBe("true");
			expect(screen.getByTestId("usage-plan-plenty").textContent).toBe("额度充足");
			expect(screen.getByTestId("usage-plan-foot").textContent).toMatch(/3 小时 2[45] 分后重置/);

			// xAI 与所有只返回余额的 API 提供方（含 deepseek）明确不被调用
			expect(probeCalls.map((call) => call.providerId)).toEqual(["openai-codex"]);
			for (const excluded of ["xai", "deepseek", "openrouter", "moonshotai", "moonshotai-cn", "vercel-ai-gateway"]) {
				expect(probeCalls.some((call) => call.providerId === excluded)).toBe(false);
				expect(screen.queryByTestId(`usage-plan-badge-${excluded}`)).toBeNull();
				expect(screen.queryByTestId(`usage-plan-window-${excluded}-0`)).toBeNull();
			}
			expect(probeCalls.every((call) => call.force === false)).toBe(true);

			// 箭头按钮派发打开设置模型页事件
			fireEvent.click(screen.getByRole("button", { name: "打开模型与订阅设置" }));
			expect(events).toHaveLength(1);
			expect(events[0]!.detail).toEqual({ section: "models" });

			// 刷新小按钮以 force=true 重查额度（依旧只查白名单可探测项）
			fireEvent.click(screen.getByRole("button", { name: "刷新套餐额度" }));
			await waitFor(() => expect(probeCalls.some((call) => call.force === true)).toBe(true));
			expect(new Set(probeCalls.map((call) => call.providerId))).toEqual(new Set(["openai-codex"]));
		} finally {
			window.removeEventListener("piweb:open-settings", listener);
		}
	});

	it("套餐额度：无 quota 数据时显示引导文案与「去配置订阅」，并区分未配置提供方", async () => {
		providersFixture = [
			{ id: "deepseek", name: "DeepSeek", authTypes: ["api_key"], authConfigured: true, authReady: true },
			{ id: "kimi-coding", name: "Kimi Code", authTypes: ["oauth"], authConfigured: true, authReady: false },
		];
		usageFixture = { deepseek: { kind: "balance", primary: { amount: "10.00" }, details: [], probedAt: NOW } };
		const events: CustomEvent[] = [];
		const listener = (event: Event) => events.push(event as CustomEvent);
		window.addEventListener("piweb:open-settings", listener);
		try {
			render(<UsageWorkspaceView />);
			await waitFor(() =>
				expect(screen.getByText("接入 ChatGPT / Claude 等官方订阅后，在这里查看套餐额度窗口与重置时间")).toBeTruthy(),
			);
			// authTypes 含 oauth 但 authReady=false：视为未配置，不发请求；deepseek 不在白名单也不发请求
			expect(screen.getByTestId("usage-plan-unconfigured").textContent).toBe("未配置：Kimi Code");
			expect(screen.queryByTestId("usage-plan-badges")).toBeNull();
			expect(probeCalls).toEqual([]);
			fireEvent.click(screen.getByRole("button", { name: "去配置订阅" }));
			expect(events).toHaveLength(1);
			expect(events[0]!.detail).toEqual({ section: "models" });
			// 日志统计不受影响
			await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());
		} finally {
			window.removeEventListener("piweb:open-settings", listener);
		}
	});

	it("套餐额度列表请求失败时显示简短错误与重试，且不影响日志统计卡片", async () => {
		modelsFail = true;
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-plan-error").textContent).toBe("套餐额度读取失败"));
		expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
		await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());

		modelsFail = false;
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		await waitFor(() => expect(screen.getByTestId("usage-plan-window-openai-codex-0")).toBeTruthy());
	});

	it("单个订阅提供方的多个窗口全部展示：各自圆环、标签、独立重置倒计时与用尽摘要", async () => {
		usageFixture["openai-codex"] = {
			kind: "quota",
			windows: [
				{ limitWindowSeconds: 5 * 3600, remainingPercent: 42, resetAt: new Date(NOW + 70 * 60_000).toISOString() },
				{ limitWindowSeconds: 7 * 86_400, remainingPercent: 0, resetAt: new Date(NOW + 51 * 3_600_000).toISOString() },
				{ limitWindowSeconds: 30 * 86_400, remainingPercent: 100, resetAt: new Date(NOW + 10 * 24 * 3_600_000).toISOString() },
			],
			probedAt: NOW,
		};
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-plan-window-openai-codex-2")).toBeTruthy());
		expect(screen.getByTestId("usage-plan-windows").children).toHaveLength(3);

		const first = screen.getByTestId("usage-plan-window-openai-codex-0");
		expect(first.textContent).toContain("42%");
		expect(first.textContent).toContain("5 小时");
		expect(first.getAttribute("title")).toContain("5 小时");
		expect(screen.getByTestId("usage-plan-reset-openai-codex-0").textContent).toBe("1 小时 10 分后重置");

		const second = screen.getByTestId("usage-plan-window-openai-codex-1");
		expect(second.textContent).toContain("0%");
		expect(second.textContent).toContain("周限");
		expect(screen.getByTestId("usage-plan-reset-openai-codex-1").textContent).toBe("2 天 3 小时后重置");

		const third = screen.getByTestId("usage-plan-window-openai-codex-2");
		expect(third.textContent).toContain("100%");
		expect(third.textContent).toContain("月限");
		expect(screen.getByTestId("usage-plan-reset-openai-codex-2").textContent).toBe("10 天 0 小时后重置");

		// 用尽摘要保留（不再只画最小的一个数字）
		expect(screen.getByTestId("usage-plan-exhausted").textContent).toBe("1");
		expect(screen.getByText("个窗口已用完")).toBeTruthy();
		expect(screen.queryByTestId("usage-plan-plenty")).toBeNull();
		// 概览行显示最近一次重置倒计时
		expect(screen.getByTestId("usage-plan-foot").textContent).toBe("1 小时 10 分后重置");
	});

	it("多提供方用徽章真实切换，各自展示窗口；读取失败的提供方单独标错并可手动重试", async () => {
		providersFixture = [
			{ id: "openai-codex", name: "OpenAI Codex", authTypes: ["api_key", "oauth"], storedAuthType: "oauth", authConfigured: true, authReady: true },
			{ id: "anthropic", name: "Anthropic", authTypes: ["api_key", "oauth"], storedAuthType: "oauth", authConfigured: true, authReady: true },
			{ id: "github-copilot", name: "GitHub Copilot", authTypes: ["oauth"], storedAuthType: "oauth", authConfigured: true, authReady: true },
			{ id: "xai", name: "xAI", authTypes: ["api_key"], authConfigured: true, authReady: true },
		];
		usageFixture = {
			"openai-codex": {
				kind: "quota",
				windows: [
					{ limitWindowSeconds: 5 * 3600, remainingPercent: 42, resetAt: new Date(NOW + 70 * 60_000).toISOString() },
					{ limitWindowSeconds: 7 * 86_400, remainingPercent: 86, resetAt: new Date(NOW + 3 * 24 * 3_600_000).toISOString() },
				],
				probedAt: NOW,
			},
			anthropic: { kind: "quota", windows: [{ limitWindowSeconds: 7 * 86_400, remainingPercent: 35, resetAt: new Date(NOW + 5 * 3_600_000).toISOString() }], probedAt: NOW },
			"github-copilot": { kind: "quota", windows: [{ name: "premium", remainingPercent: 60, resetAt: new Date(NOW + 20 * 24 * 3_600_000).toISOString() }], probedAt: NOW },
		};
		failingProviders = new Set(["github-copilot"]);
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-plan-badge-github-copilot").getAttribute("data-status")).toBe("error"));
		// 三家都在白名单内且 authReady && !authCommand，全部被探测（xAI 不调用）
		expect(new Set(probeCalls.map((call) => call.providerId))).toEqual(new Set(["openai-codex", "anthropic", "github-copilot"]));
		expect(probeCalls.some((call) => call.providerId === "xai")).toBe(false);

		// 默认停在第一个有数据的提供方，展示它的全部窗口
		const codexBadge = screen.getByTestId("usage-plan-badge-openai-codex");
		expect(codexBadge.getAttribute("aria-selected")).toBe("true");
		expect(codexBadge.getAttribute("data-status")).toBe("quota");
		expect(screen.getByTestId("usage-plan-window-openai-codex-0").textContent).toContain("42%");
		expect(screen.getByTestId("usage-plan-window-openai-codex-1").textContent).toContain("86%");
		expect(screen.queryByTestId("usage-plan-window-anthropic-0")).toBeNull();
		expect(screen.getByTestId("usage-plan-plenty").textContent).toBe("额度充足");
		expect(screen.getByTestId("usage-plan-foot").textContent).toBe("1 小时 10 分后重置");

		// 切到 Anthropic：徽章高亮切换，显示 Anthropic 自己的窗口与摘要
		fireEvent.click(screen.getByTestId("usage-plan-badge-anthropic"));
		expect(screen.getByTestId("usage-plan-badge-anthropic").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("usage-plan-badge-openai-codex").getAttribute("aria-selected")).toBe("false");
		expect(screen.queryByTestId("usage-plan-window-openai-codex-0")).toBeNull();
		const anthropicWindow = screen.getByTestId("usage-plan-window-anthropic-0");
		expect(anthropicWindow.textContent).toContain("35%");
		expect(anthropicWindow.textContent).toContain("周限");
		expect(screen.getByTestId("usage-plan-reset-anthropic-0").textContent).toBe("5 小时 0 分后重置");
		expect(screen.getByTestId("usage-plan-foot").textContent).toBe("5 小时 0 分后重置");

		// 切到失败的 GitHub Copilot：显示提供方错误与重试（不是整卡错误）
		fireEvent.click(screen.getByTestId("usage-plan-badge-github-copilot"));
		expect(screen.getByTestId("usage-plan-provider-error").textContent).toBe("额度请求失败，请稍后重试");
		expect(screen.queryByTestId("usage-plan-error")).toBeNull();
		expect(screen.getByTestId("usage-plan-badge-github-copilot").getAttribute("data-status")).toBe("error");
		failingProviders.delete("github-copilot");
		const retry = within(screen.getByTestId("usage-plan-card")).getByRole("button", { name: "重试" });
		fireEvent.click(retry);
		await waitFor(() => expect(screen.getByTestId("usage-plan-window-github-copilot-0")).toBeTruthy());
		const copilotWindow = screen.getByTestId("usage-plan-window-github-copilot-0");
		expect(copilotWindow.textContent).toContain("60%");
		expect(copilotWindow.textContent).toContain("高级请求");
		expect(screen.getByTestId("usage-plan-reset-github-copilot-0").textContent).toBe("20 天 0 小时后重置");
		expect(probeCalls.filter((call) => call.providerId === "github-copilot").at(-1)?.force).toBe(true);
	});

	it("探测失败时按具体原因给不同文案：请求失败 / 非额度 / 无额度窗口", async () => {
		providersFixture = [
			{ id: "openai-codex", name: "OpenAI Codex", authTypes: ["oauth"], storedAuthType: "oauth", authConfigured: true, authReady: true },
			{ id: "anthropic", name: "Anthropic", authTypes: ["oauth"], storedAuthType: "oauth", authConfigured: true, authReady: true },
			{ id: "github-copilot", name: "GitHub Copilot", authTypes: ["oauth"], storedAuthType: "oauth", authConfigured: true, authReady: true },
		];
		usageFixture = {
			// 只返回余额的提供方：服务端没有额度窗口
			"anthropic": { kind: "balance", primary: { amount: "10.00", currency: "USD" }, details: [], probedAt: NOW },
			// 额度分支但窗口为空
			"github-copilot": { kind: "quota", windows: [], probedAt: NOW },
		};
		failingProviders = new Set(["openai-codex"]);
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-plan-badge-github-copilot").getAttribute("data-status")).toBe("error"));

		fireEvent.click(screen.getByTestId("usage-plan-badge-openai-codex"));
		expect(screen.getByTestId("usage-plan-provider-error").textContent).toBe("额度请求失败，请稍后重试");

		fireEvent.click(screen.getByTestId("usage-plan-badge-anthropic"));
		expect(screen.getByTestId("usage-plan-provider-error").textContent).toBe("该提供方没有返回额度窗口（可能只配置了 API key）");

		fireEvent.click(screen.getByTestId("usage-plan-badge-github-copilot"));
		expect(screen.getByTestId("usage-plan-provider-error").textContent).toBe("该提供方没有可用的额度窗口");
	});

	it("未配置与命令凭证的提供方不被探测，界面列出未配置名称", async () => {
		providersFixture = [
			// authReady=true 但走命令凭证（authCommand）：按设置页规则不自动探测
			{ id: "openai-codex", name: "OpenAI Codex", authTypes: ["api_key", "oauth"], authConfigured: true, authReady: true, authCommand: true },
			// 未登录：即使 authConfigured=true 且 authTypes 含 oauth 也不算已登录
			{ id: "kimi-coding", name: "Kimi Code", authTypes: ["oauth"], authConfigured: true, authReady: false },
			{ id: "anthropic", name: "Anthropic", authTypes: ["api_key", "oauth"], authConfigured: true, authReady: false },
			{ id: "xai", name: "xAI", authTypes: ["api_key"], authConfigured: true, authReady: true },
		];
		usageFixture = { xai: { kind: "xai" } };
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-plan-unconfigured")).toBeTruthy());
		expect(screen.getByText("接入 ChatGPT / Claude 等官方订阅后，在这里查看套餐额度窗口与重置时间")).toBeTruthy();
		const unconfigured = screen.getByTestId("usage-plan-unconfigured").textContent;
		expect(unconfigured).toBe("未配置：OpenAI Codex · Anthropic · Kimi Code");
		expect(unconfigured).not.toContain("xAI");
		expect(screen.queryByTestId("usage-plan-badges")).toBeNull();
		expect(probeCalls).toEqual([]);
		await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());
	});

	it("部分提供方未配置（未登录或仅 API key 无订阅窗口）时仍展示已登录订阅的额度，并在脚注列出未配置项", async () => {
		providersFixture.push(
			{ id: "zai-coding-cn", name: "Z.ai Coding CN", authTypes: ["api_key"], authConfigured: false, authReady: false },
			// 已登录但只存了 API key：探测返回 null → 归入未配置订阅，而不是读取失败
			{ id: "anthropic", name: "Anthropic", authTypes: ["api_key", "oauth"], storedAuthType: "api_key", authConfigured: true, authReady: true },
		);
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-plan-window-openai-codex-0")).toBeTruthy());
		await waitFor(() => expect(screen.getByTestId("usage-plan-unconfigured").textContent).toBe("未配置：Anthropic · Z.ai Coding CN"));
		expect(screen.queryByTestId("usage-plan-badge-zai-coding-cn")).toBeNull();
		expect(screen.queryByTestId("usage-plan-badge-anthropic")).toBeNull();
		expect(screen.queryByTestId("usage-plan-provider-error")).toBeNull();
		expect(screen.getByTestId("usage-plan-badges").children).toHaveLength(1);
		// 只探测 quota 白名单且 authReady && !authCommand 的两家；zai-coding-cn 未登录不探测；xAI / 余额型 API 不探测
		expect(new Set(probeCalls.map((call) => call.providerId))).toEqual(new Set(["openai-codex", "anthropic"]));
	});

	it("重置倒计时随时间更新，到期后显示「即将重置」并回落到最低剩余百分比", async () => {
		vi.restoreAllMocks(); // 去掉固定的 Date.now mock，由假时钟接管
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.setSystemTime(NOW);
		try {
			// 多留 30 秒余量，避免 shouldAdvanceTime 的毫秒推进导致分钟数提前跳变
			usageFixture["openai-codex"] = {
				kind: "quota",
				windows: [{ limitWindowSeconds: 7 * 86_400, remainingPercent: 86, resetAt: new Date(NOW + (3 * 60 + 25) * 60_000 + 30_000).toISOString() }],
				probedAt: NOW,
			};
			render(<UsageWorkspaceView />);
			await waitFor(() => expect(screen.getByTestId("usage-plan-reset-openai-codex-0")).toBeTruthy());
			expect(screen.getByTestId("usage-plan-reset-openai-codex-0").textContent).toBe("3 小时 25 分后重置");
			expect(screen.getByTestId("usage-plan-foot").textContent).toBe("3 小时 25 分后重置");

			await act(async () => {
				vi.advanceTimersByTime(60_000);
			});
			expect(screen.getByTestId("usage-plan-reset-openai-codex-0").textContent).toBe("3 小时 24 分后重置");
			expect(screen.getByTestId("usage-plan-foot").textContent).toBe("3 小时 24 分后重置");

			vi.setSystemTime(NOW + (3 * 60 + 25) * 60_000 + 31_000);
			await act(async () => {
				vi.advanceTimersByTime(30_000);
			});
			expect(screen.getByTestId("usage-plan-reset-openai-codex-0").textContent).toBe("即将重置");
			expect(screen.getByTestId("usage-plan-foot").textContent).toBe("最低 86% 剩余");
			// 摘要仍保留「额度充足」
			expect(screen.getByTestId("usage-plan-plenty").textContent).toBe("额度充足");
		} finally {
			vi.useRealTimers();
		}
	});

	it("今天使用完整时间轴，键盘和指标切换更新趋势，不制造未来时段数据", async () => {
		usageHandler = () => {
			const result = makePayload("1");
			result.buckets[9]!.modelTokens = [3000, 700, 200];
			return result;
		};
		render(<UsageWorkspaceView />);
		const card = await screen.findByTestId("usage-trend-card");
		expect(screen.getByRole("button", { name: "今天" }).getAttribute("aria-pressed")).toBe("true");
		expect(card.textContent).toContain("每小时用量");
		expect(card.textContent).toContain("21时");
		expect(within(card).getByTestId("usage-trend-peak").textContent).toBe("4,000");
		expect(within(card).getByTestId("usage-trend-now")).toBeTruthy();
		expect(within(card).queryByTestId("usage-trend-hit-17")).toBeNull();
		const bar = within(card).getByTestId("usage-trend-bar-9");
		expect(bar.querySelectorAll("[data-model]")).toHaveLength(4);
		const plot = within(card).getByRole("slider");
		fireEvent.keyDown(plot, { key: "Home" });
		fireEvent.keyDown(plot, { key: "ArrowRight" });
		expect(within(card).getByTestId("usage-trend-tooltip").textContent).toContain("1时");
		fireEvent.keyDown(plot, { key: "Escape" });
		expect(within(card).queryByTestId("usage-trend-tooltip")).toBeNull();
		for (const key of ["requests", "cost", "cache", "tokens"]) {
			const metric = screen.getByTestId(`usage-metric-${key}`);
			fireEvent.click(metric);
			expect(metric.getAttribute("aria-pressed")).toBe("true");
			expect(card.getAttribute("data-metric")).toBe(key);
		}
		expect(usageCalls).toHaveLength(1);
	});

	it("桶缺少标签时按词典兜底小时刻度，英文界面显示 9:00 而不是中文「时」", async () => {
		usageHandler = () => {
			const result = makePayload("1");
			for (const bucket of result.buckets) (bucket as { label?: string }).label = undefined;
			return result;
		};
		render(
			<I18nProvider initialLang="en">
				<UsageWorkspaceView />
			</I18nProvider>,
		);
		const card = await screen.findByTestId("usage-trend-card");
		const plot = within(card).getByRole("slider");
		fireEvent.keyDown(plot, { key: "Home" });
		fireEvent.keyDown(plot, { key: "ArrowRight" });
		const tooltip = within(card).getByTestId("usage-trend-tooltip");
		expect(tooltip.textContent).toContain("1:00");
		expect(tooltip.textContent).not.toContain("时");
	});

	it("图例和明细保留完整模型标识，只缩短唯一的名称，也检查被合并的模型", async () => {
		usageHandler = () => {
			const result = makePayload("1");
			result.buckets[9]!.modelTokens = [3000, 700, 200];
			const ids = ["router/team/unique-model", "first/shared-model", "plain", "second/shared-model"];
			result.breakdownByModel = result.breakdownByModel.map((row, i) => ({ ...row, key: ids[i]!, label: ids[i]! }));
			return result;
		};
		render(<UsageWorkspaceView />);
		const chart = await screen.findByTestId("usage-trend-card");
		const list = screen.getByTestId("usage-breakdown-list");
		for (const container of [chart, list]) {
			expect(within(container).getByText("unique-model").closest("[title]")?.getAttribute("title")).toContain("router/team/unique-model");
			expect(within(container).getByText("first/shared-model")).toBeTruthy();
		}
		expect(chart.querySelector('[data-model="router/team/unique-model"]')).toBeTruthy();
		expect(within(list).getByText("second/shared-model")).toBeTruthy();
	});

	it("长跨度区间标注真实的月或周，同步显示未定价状态", async () => {
		usageHandler = () => {
			const result = makePayload("all");
			result.buckets = [bucket("2026-09", "2026/9", 15000, 5)];
			result.totals.cost = 0;
			result.totals.unpricedTokens = result.totals.tokens;
			return result;
		};
		render(<UsageWorkspaceView />);
		const card = await screen.findByTestId("usage-trend-card");
		expect(card.textContent).toContain("每月用量");
		expect(screen.getByTestId("usage-metric-cost").textContent).toContain("暂无定价");
		expect(screen.getByTestId("usage-metric-cost").textContent).not.toContain("$0.00");
		usageHandler = () => ({ ...makePayload("all"), granularity: "week" });
		fireEvent.click(screen.getByRole("button", { name: "全部" }));
		await waitFor(() => expect(card.textContent).toContain("每周用量"));
		expect(card.textContent).not.toContain("每日用量");
	});

	it("趋势图 hover 显示 tooltip；小时分布高亮最忙 2 小时窗口并给出摘要", async () => {
		usageHandler = () => makePayload("30");
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-trend-card")).toBeTruthy());
		expect(screen.getByTestId("usage-trend-average")).toBeTruthy();
		expect(screen.queryByTestId("usage-trend-tooltip")).toBeNull();
		fireEvent.mouseEnter(screen.getByTestId("usage-trend-hit-29"));
		const tooltip = screen.getByTestId("usage-trend-tooltip");
		expect(tooltip.textContent).toContain("Token");
		expect(tooltip.textContent).toContain("5,000");
		expect(tooltip.textContent).toContain("请求数");
		expect(tooltip.textContent).toContain("$0.13");
		fireEvent.mouseLeave(screen.getByTestId("usage-trend-hit-29"));
		expect(screen.queryByTestId("usage-trend-tooltip")).toBeNull();

		const summary = screen.getByTestId("usage-hour-summary");
		expect(summary.textContent).toBe("最忙 18时 · 17时–19时 占 86% · 最闲 12时");
		expect(screen.getByTestId("usage-hour-band-0")).toBeTruthy();
		expect(screen.getByTestId("usage-hour-slot-18").getAttribute("data-peak")).toBe("true");

		// 活动热力图：今天格子高亮，底部统计使用近一年数据
		expect(screen.getByTestId("usage-activity-card")).toBeTruthy();
		expect(screen.getByTestId("usage-activity-active-days").textContent).toBe("3 / 366 天");
		expect(screen.getByTestId("usage-activity-current-streak").textContent).toBe("2 天");
		expect(screen.getByTestId("usage-activity-longest-streak").textContent).toContain("5 天");
		expect(screen.getByText("9/29 – 10/3")).toBeTruthy();
		expect(screen.getByTestId("usage-activity-weekday").textContent).toBe("周六 50%");
	});

	it("区间无数据时提示空态但不出现 NaN / Infinity", async () => {
		usageHandler = () => makePayload("30", { empty: true });
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-empty-banner").textContent).toBe("该时间范围内还没有用量记录"));
		expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy();
		const text = document.body.textContent ?? "";
		expect(text).not.toContain("NaN");
		expect(text).not.toContain("Infinity");
		expect(screen.getByTestId("usage-cache-rate").textContent).toBe("0.0%");
		expect(screen.getByTestId("usage-hero-today").textContent).toBe("0");
	});

	it("刷新按钮以 force=1 重新请求", async () => {
		render(<UsageWorkspaceView />);
		await waitFor(() => expect(screen.getByTestId("usage-metrics-grid")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: "刷新" }));
		await waitFor(() => expect(usageCalls.some((url) => url.includes("force=1") && url.includes("range=1"))).toBe(true));
	});
});

describe("usage-quota-probe 白名单、并发上限与取消", () => {
	const quotaResponse = () =>
		({
			ok: true,
			status: 200,
			json: async () => ({
				success: true,
				data: { usage: { kind: "quota", windows: [{ limitWindowSeconds: 7 * 86_400, remainingPercent: 80, resetAt: new Date(NOW + 3_600_000).toISOString() }], probedAt: NOW } },
			}),
		}) as unknown as Response;

	it("白名单只含 7 个 quota 分支提供方，排除 xai 与全部余额型 API 提供方；不拿 authTypes 当已登录依据", () => {
		expect([...QUOTA_PROVIDER_IDS]).toEqual(["openai-codex", "anthropic", "kimi-coding", "github-copilot", "opencode-go", "zai", "zai-coding-cn"]);
		const targets = selectQuotaProviderTargets([
			// xAI 即使 authTypes / storedAuthType 看似订阅也必须排除（探测可能计费）
			{ id: "xai", name: "xAI", authReady: true, authConfigured: true, authTypes: ["api_key", "oauth"], storedAuthType: "oauth" },
			// 只返回余额的 API 提供方全部排除
			{ id: "deepseek", name: "DeepSeek", authReady: true },
			{ id: "openrouter", name: "OpenRouter", authReady: true },
			{ id: "moonshotai", name: "Moonshot", authReady: true },
			{ id: "moonshotai-cn", name: "Moonshot CN", authReady: true },
			{ id: "vercel-ai-gateway", name: "Vercel AI Gateway", authReady: true },
			// 白名单内：按 authReady && !authCommand 判定可探测性
			{ id: "zai-coding-cn", name: "Z.ai Coding CN", authReady: true, storedAuthType: "api_key" },
			{ id: "kimi-coding", name: "Kimi Code", authReady: false, authConfigured: true, authTypes: ["oauth"] },
			{ id: "github-copilot", name: "GitHub Copilot", authReady: true, storedAuthType: "oauth" },
			{ id: "anthropic", name: "Anthropic", authReady: true, authCommand: true, storedAuthType: "oauth" },
			{ id: "openai-codex", name: "OpenAI Codex", authReady: true, storedAuthType: "oauth" },
			{ id: "opencode-go", name: "OpenCode Go", authReady: true },
			{ id: "zai", name: "Z.ai", authReady: false },
		]);
		// 排序：可探测优先，其中 storedAuthType === "oauth" 在前，其次按白名单顺序
		expect(targets.map((target) => target.providerId)).toEqual(["openai-codex", "github-copilot", "opencode-go", "zai-coding-cn", "anthropic", "kimi-coding", "zai"]);
		const byId = new Map(targets.map((target) => [target.providerId, target]));
		expect(byId.get("openai-codex")).toMatchObject({ eligible: true, oauthStored: true });
		expect(byId.get("github-copilot")).toMatchObject({ eligible: true, oauthStored: true });
		expect(byId.get("opencode-go")).toMatchObject({ eligible: true, oauthStored: false });
		expect(byId.get("zai-coding-cn")).toMatchObject({ eligible: true, oauthStored: false });
		// authReady=true 但 authCommand=true：不自动探测
		expect(byId.get("anthropic")).toMatchObject({ eligible: false, blockedReason: "auth-command", oauthStored: true });
		// authTypes 含 oauth 但 authReady=false：仍是未配置，不探测
		expect(byId.get("kimi-coding")).toMatchObject({ eligible: false, blockedReason: "not-ready", oauthStored: false });
		expect(byId.get("zai")).toMatchObject({ eligible: false, blockedReason: "not-ready" });
		for (const excluded of ["xai", "deepseek", "openrouter", "moonshotai", "moonshotai-cn", "vercel-ai-gateway"]) {
			expect(byId.has(excluded)).toBe(false);
		}
	});

	it("runQuotaProbes 探测全部可探测提供方（不限制 4 家），并发不超过上限，未配置项不发请求", async () => {
		const targets = selectQuotaProviderTargets(QUOTA_PROVIDER_IDS.map((id) => ({ id, name: id, authReady: true })));
		expect(targets).toHaveLength(7);
		const active = new Set<string>();
		let maxActive = 0;
		const started: string[] = [];
		const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit & { timeoutMs?: number }) => {
			const body = JSON.parse(String(init?.body)) as { providerId: string; force: boolean };
			started.push(body.providerId);
			active.add(body.providerId);
			maxActive = Math.max(maxActive, active.size);
			await new Promise((resolve) => setTimeout(resolve, 15));
			active.delete(body.providerId);
			return quotaResponse();
		}) as QuotaFetch;
		const streamed: string[] = [];
		const run = await runQuotaProbes(targets, { force: false, concurrency: 2, fetchImpl, onResult: (state) => streamed.push(state.providerId) });
		expect(run.aborted).toBe(false);
		expect(run.states).toHaveLength(7);
		expect(run.states.every((state) => state.status === "quota" && state.windows.length === 1)).toBe(true);
		expect([...started].sort()).toEqual([...QUOTA_PROVIDER_IDS].sort());
		expect(new Set(started).size).toBe(7);
		expect(new Set(streamed).size).toBe(7);
		expect(maxActive).toBeLessThanOrEqual(2);

		// 混合目标：未配置 / 命令凭证不发起请求，直接得到 unconfigured 状态
		const mixed = selectQuotaProviderTargets([
			{ id: "openai-codex", name: "OpenAI Codex", authReady: true },
			{ id: "kimi-coding", name: "Kimi Code", authReady: false },
			{ id: "anthropic", name: "Anthropic", authReady: true, authCommand: true },
		]);
		const called: string[] = [];
		const mixedRun = await runQuotaProbes(mixed, {
			force: false,
			fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit & { timeoutMs?: number }) => {
				called.push((JSON.parse(String(init?.body)) as { providerId: string }).providerId);
				return quotaResponse();
			}) as QuotaFetch,
		});
		expect(called).toEqual(["openai-codex"]);
		expect(mixedRun.states.map((state) => [state.providerId, state.status])).toEqual([
			["openai-codex", "quota"],
			["anthropic", "unconfigured"],
			["kimi-coding", "unconfigured"],
		]);
	});

	it("取消后停止剩余请求并返回 aborted，不再回调结果", async () => {
		const targets = selectQuotaProviderTargets(QUOTA_PROVIDER_IDS.map((id) => ({ id, name: id, authReady: true })));
		const controller = new AbortController();
		const started: string[] = [];
		const results: string[] = [];
		const abortableFetch = ((_input: RequestInfo | URL, init?: RequestInit & { timeoutMs?: number }) => {
			const body = JSON.parse(String(init?.body)) as { providerId: string };
			started.push(body.providerId);
			return new Promise<Response>((_resolve, reject) => {
				const signal = init?.signal;
				const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
				if (signal?.aborted) onAbort();
				else signal?.addEventListener("abort", onAbort, { once: true });
				setTimeout(() => controller.abort(), 5);
			});
		}) as QuotaFetch;
		const cancelled = await runQuotaProbes(targets, {
			force: true,
			concurrency: 2,
			fetchImpl: abortableFetch,
			signal: controller.signal,
			onResult: (state) => results.push(state.providerId),
		});
		expect(cancelled.aborted).toBe(true);
		expect(started).toHaveLength(2);
		expect(new Set(started).size).toBe(2);
		expect(cancelled.states).toEqual([]);
		expect(results).toEqual([]);
	});

	it("非 quota / 空窗口归为错误状态，缺 usage 归为未配置订阅，providerUsage 请求体带 force", async () => {
		const targets = selectQuotaProviderTargets([
			{ id: "openai-codex", name: "Codex", authReady: true },
			{ id: "anthropic", name: "Anthropic", authReady: true },
			{ id: "zai", name: "Z.ai", authReady: true },
			{ id: "kimi-coding", name: "Kimi Code", authReady: true },
		]);
		const bodies: Array<{ action: string; providerId: string; force: boolean }> = [];
		const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit & { timeoutMs?: number }) => {
			const body = JSON.parse(String(init?.body)) as { action: string; providerId: string; force: boolean };
			bodies.push(body);
			const usage =
				body.providerId === "openai-codex"
					? { kind: "balance", primary: { amount: "1" }, details: [], probedAt: NOW } // 不是 quota → 错误
					: body.providerId === "anthropic"
						? { kind: "quota", windows: [], probedAt: NOW } // 没有任何窗口 → 错误
						: body.providerId === "zai"
							? null // 服务端未返回额度（例如只存了 API key）→ 未配置订阅
							: { kind: "quota", windows: [{ limitWindowSeconds: 5 * 3600, remainingPercent: 70, resetAt: new Date(NOW + 3_600_000).toISOString() }], probedAt: NOW };
			return { ok: true, status: 200, json: async () => ({ success: true, data: { usage } }) } as unknown as Response;
		}) as QuotaFetch;
		const run = await runQuotaProbes(targets, { force: true, concurrency: 4, fetchImpl: fakeFetch });
		expect(run.states.map((state) => [state.providerId, state.status])).toEqual([
			["openai-codex", "error"],
			["anthropic", "error"],
			["kimi-coding", "quota"],
			["zai", "unconfigured"],
		]);
		expect(run.states.find((state) => state.providerId === "kimi-coding")?.windows).toHaveLength(1);
		expect(bodies.every((body) => body.action === "providerUsage" && body.force === true)).toBe(true);
		expect(bodies.map((body) => body.providerId).sort()).toEqual(["anthropic", "kimi-coding", "openai-codex", "zai"]);
	});
});
