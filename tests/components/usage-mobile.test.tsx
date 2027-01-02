// @vitest-environment jsdom
/**
 * 用量页移动端与边缘精修测试：
 * 1. 套餐额度未配置 >= 4 家时折叠为前 2 个 +N，完整名单保留 title 与可访问展开弹窗，1~3 家全名，已接入订阅保留徽章与切换；
 * 2. 热力图与小时分布支持手机点击提示、点外/滑动/滚动关闭，窄屏最近一周与轴文字不被切，桌面 hover 保留；
 * 3. 多语种下无 NaN / Infinity 异常。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider, type Lang } from "@/i18n";
import { useUsageT } from "@/i18n-usage";
import { UsageActivityHeatmap } from "@/components/usage/UsageActivityHeatmap";
import { UsageHourDistribution } from "@/components/usage/UsageHourDistribution";
import { UsagePlanQuotaCard } from "@/components/usage/UsagePlanQuotaCard";
import type { UsageDayActivity, UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { localDateKey, localDayStart, shiftLocalDays } from "@/lib/usage-stats-shared";

const NOW = new Date(2026, 9, 20, 16, 0, 0).getTime();

beforeEach(() => {
	vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

function makeActivityDaily(): UsageDayActivity[] {
	const todayStart = localDayStart(NOW);
	return Array.from({ length: 366 }, (_, idx) => {
		const i = 365 - idx;
		const date = localDateKey(shiftLocalDays(todayStart, -i));
		const tokens = i === 0 ? 5000 : i === 1 ? 3000 : 0;
		return { date, tokens, requests: tokens > 0 ? 1 : 0, cost: 0, level: (tokens > 0 ? 4 : 0) as UsageDayActivity["level"] };
	});
}

function makeStatsPayload(): UsageStatsPayload {
	return {
		generatedAt: NOW,
		range: "30",
		heroTodayTokens: 5000,
		last30DaysTokens: 15000,
		last30DaysCost: 0.33,
		totals: { tokens: 15000, input: 2000, output: 500, cacheRead: 12000, cacheWrite: 500, reasoning: 0, requests: 5, cost: 0.33, unpricedTokens: 0, activeMs: 60_000 },
		previousTotals: null,
		buckets: [],
		previousBuckets: [],
		averageLinePerBucket: 500,
		breakdownByModel: [],
		breakdownByProject: [],
		breakdownByType: [],
		activityDaily: makeActivityDaily(),
		hourDistribution: Array.from({ length: 24 }, (_, h) => ({
			key: String(h),
			label: `${h}时`,
			tokens: h === 18 ? 5000 : h === 9 ? 1200 : 0,
			requests: h === 18 || h === 9 ? 1 : 0,
			cost: h === 18 ? 0.2 : 0,
			cacheRead: 0,
			input: 0,
			output: 0,
		})),
		stats: {
			activeDays: 2,
			totalDaysWindow: 30,
			dailyAverageActiveTokens: 4000,
			currentStreak: 2,
			longestStreak: 2,
			mostActiveWeekday: "tue",
			mostActiveWeekdayShare: 0.6,
			busiestHourLabel: "18时",
			busiestHourTokens: 5000,
			topHoursShare: 0.8,
			topHoursRangeLabel: "18时–20时",
			quietestHourLabel: "9时",
			mostActiveLabel: "10/20",
		},
		costBasisNote: "note",
		filesScanned: 1,
		messageCount: 5,
	};
}

function PlanHarness({ lang = "zh" }: { lang?: Lang }) {
	return (
		<I18nProvider initialLang={lang}>
			<PlanInner />
		</I18nProvider>
	);
}

function PlanInner() {
	const { t } = useUsageT();
	return <UsagePlanQuotaCard t={t} />;
}

function ChartsHarness({ lang = "zh" }: { lang?: Lang }) {
	return (
		<I18nProvider initialLang={lang}>
			<ChartsInner lang={lang} />
		</I18nProvider>
	);
}

function ChartsInner({ lang }: { lang: Lang }) {
	const { t } = useUsageT();
	const payload = makeStatsPayload();
	return (
		<div data-testid="scroll-container" style={{ overflowY: "auto" }}>
			<UsageActivityHeatmap payload={payload} t={t} lang={lang === "zh-Hant" || lang === "ja" || lang === "ru" || lang === "en" ? lang : "zh"} />
			<UsageHourDistribution payload={payload} t={t} lang={lang === "zh-Hant" || lang === "ja" || lang === "ru" || lang === "en" ? lang : "zh"} />
			<button type="button" data-testid="outside-target">
				outside
			</button>
		</div>
	);
}

const ALL_7_UNCONFIGURED = [
	{ id: "openai-codex", name: "OpenAI Codex", authTypes: ["oauth"], authReady: false },
	{ id: "anthropic", name: "Anthropic", authTypes: ["oauth"], authReady: false },
	{ id: "kimi-coding", name: "Kimi Code", authTypes: ["oauth"], authReady: false },
	{ id: "github-copilot", name: "GitHub Copilot", authTypes: ["oauth"], authReady: false },
	{ id: "opencode-go", name: "OpenCode Go", authTypes: ["oauth"], authReady: false },
	{ id: "zai", name: "Z.ai", authTypes: ["oauth"], authReady: false },
	{ id: "zai-coding-cn", name: "Z.ai Coding CN", authTypes: ["oauth"], authReady: false },
];

function stubModelsFetch(providers: unknown[], usage: Record<string, unknown> = {}) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/models")) {
				if (init?.method === "POST") {
					const body = JSON.parse(String(init.body)) as { providerId: string };
					return { ok: true, status: 200, json: async () => ({ success: true, data: { usage: usage[body.providerId] ?? null } }) };
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { providers, models: [] } }) };
			}
			throw new Error(`unexpected fetch ${url}`);
		}),
	);
}

describe("UsagePlanQuotaCard 未配置紧凑展示与可访问性", () => {
	it("4 家以上未配置仅展示前 2 个 +N，完整名单有 title 与可访问按钮弹窗（可点击/Escape 关闭）", async () => {
		stubModelsFetch(ALL_7_UNCONFIGURED);
		render(<PlanHarness />);

		const trigger = await screen.findByTestId("usage-plan-unconfigured");
		expect(trigger.tagName).toBe("BUTTON");
		expect(trigger.textContent).toBe("未配置：OpenAI Codex · Anthropic +5");
		const fullTitle = "未配置：OpenAI Codex · Anthropic · Kimi Code · GitHub Copilot · OpenCode Go · Z.ai · Z.ai Coding CN";
		expect(trigger.getAttribute("title")).toBe(fullTitle);
		expect(trigger.getAttribute("aria-label")).toBe(fullTitle);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("usage-plan-unconfigured-popover")).toBeNull();

		// 点击展开完整名单
		fireEvent.click(trigger);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const popover = screen.getByTestId("usage-plan-unconfigured-popover");
		expect(popover.textContent).toBe(fullTitle);

		// Escape 关闭并归还焦点
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByTestId("usage-plan-unconfigured-popover")).toBeNull();
		expect(trigger.getAttribute("aria-expanded")).toBe("false");

		// 再次打开后点击外部关闭
		fireEvent.click(trigger);
		expect(screen.getByTestId("usage-plan-unconfigured-popover")).toBeTruthy();
		fireEvent.pointerDown(document.body);
		expect(screen.queryByTestId("usage-plan-unconfigured-popover")).toBeNull();
	});

	it("已接入官方订阅时完整显示卡片、徽章、切换与折叠的剩余未配置名单（英文下同样生效）", async () => {
		const providers = [
			{ id: "openai-codex", name: "OpenAI Codex", authTypes: ["oauth"], storedAuthType: "oauth", authReady: true },
			{ id: "anthropic", name: "Anthropic", authTypes: ["oauth"], storedAuthType: "oauth", authReady: true },
			...ALL_7_UNCONFIGURED.slice(2),
		];
		const usage = {
			"openai-codex": { kind: "quota", windows: [{ limitWindowSeconds: 5 * 3600, remainingPercent: 72, resetAt: new Date(NOW + 90 * 60_000).toISOString() }], probedAt: NOW },
			anthropic: { kind: "quota", windows: [{ limitWindowSeconds: 7 * 86_400, remainingPercent: 45, resetAt: new Date(NOW + 5 * 3_600_000).toISOString() }], probedAt: NOW },
		};
		stubModelsFetch(providers, usage);
		render(<PlanHarness lang="en" />);

		await waitFor(() => expect(screen.getByTestId("usage-plan-window-openai-codex-0")).toBeTruthy());
		expect(screen.getByTestId("usage-plan-badge-openai-codex").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("usage-plan-badge-anthropic")).toBeTruthy();

		// 剩余 5 家未配置展示前 2 个 +3
		const unconfigured = screen.getByTestId("usage-plan-unconfigured");
		expect(unconfigured.textContent).toBe("Not configured: Kimi Code · GitHub Copilot +3");
		expect(unconfigured.getAttribute("title")).toBe("Not configured: Kimi Code · GitHub Copilot · OpenCode Go · Z.ai · Z.ai Coding CN");

		// 切换徽章功能完整保留
		fireEvent.click(screen.getByTestId("usage-plan-badge-anthropic"));
		expect(screen.getByTestId("usage-plan-badge-anthropic").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("usage-plan-window-anthropic-0").textContent).toContain("45%");
	});
});

describe("热力图与小时分布：手机点击提示、点外/滑动关闭、窄屏不切最近一周与轴文字", () => {
	it("热力图保持 hover，手机点击提示后点外、点空白或滚动/滑动均能关闭", () => {
		render(<ChartsHarness />);
		const todayKey = localDateKey(NOW);
		const todayCell = screen.getByTestId(`usage-heat-cell-${todayKey}`);

		// 桌面 hover 保留
		fireEvent.mouseEnter(todayCell);
		expect(screen.getByTestId("usage-heat-tooltip").textContent).toContain(todayKey);
		const heatSvg = todayCell.closest("svg")!;
		fireEvent.mouseLeave(heatSvg);
		expect(screen.queryByTestId("usage-heat-tooltip")).toBeNull();

		// 手机点击提示 -> 点外关闭
		fireEvent.pointerDown(todayCell, { pointerType: "touch", clientX: 100, clientY: 50 });
		expect(screen.getByTestId("usage-heat-tooltip")).toBeTruthy();
		fireEvent.pointerDown(screen.getByTestId("outside-target"), { pointerType: "touch" });
		expect(screen.queryByTestId("usage-heat-tooltip")).toBeNull();

		// 手机点击提示 -> 点 SVG 空白处关闭
		fireEvent.pointerDown(todayCell, { pointerType: "touch", clientX: 100, clientY: 50 });
		expect(screen.getByTestId("usage-heat-tooltip")).toBeTruthy();
		fireEvent.pointerDown(heatSvg, { pointerType: "touch" });
		expect(screen.queryByTestId("usage-heat-tooltip")).toBeNull();

		// 手机点击提示 -> 微小抖动不关闭，明显滑动（>8px）关闭
		fireEvent.pointerDown(todayCell, { pointerType: "touch", clientX: 100, clientY: 50 });
		fireEvent.touchMove(document, { touches: [{ clientX: 103, clientY: 52 }] });
		expect(screen.getByTestId("usage-heat-tooltip")).toBeTruthy();
		fireEvent.touchMove(document, { touches: [{ clientX: 100, clientY: 74 }] });
		expect(screen.queryByTestId("usage-heat-tooltip")).toBeNull();

		// 手机点击提示 -> 容器滚动关闭
		fireEvent.pointerDown(todayCell, { pointerType: "touch", clientX: 100, clientY: 50 });
		expect(screen.getByTestId("usage-heat-tooltip")).toBeTruthy();
		fireEvent.scroll(screen.getByTestId("scroll-container"));
		expect(screen.queryByTestId("usage-heat-tooltip")).toBeNull();
	});

	it("小时分布保持 hover，手机点击提示后点外、滑动、滚动均能关闭", () => {
		render(<ChartsHarness />);
		const slot18 = screen.getByTestId("usage-hour-slot-18");

		// 桌面 hover 保留
		fireEvent.mouseEnter(slot18);
		expect(screen.getByTestId("usage-hour-tooltip").textContent).toContain("18时");
		fireEvent.mouseLeave(slot18);
		expect(screen.queryByTestId("usage-hour-tooltip")).toBeNull();

		// 手机点击 -> 点外关闭
		fireEvent.pointerDown(slot18, { pointerType: "touch", clientX: 120, clientY: 60 });
		expect(screen.getByTestId("usage-hour-tooltip")).toBeTruthy();
		fireEvent.pointerDown(screen.getByTestId("outside-target"), { pointerType: "touch" });
		expect(screen.queryByTestId("usage-hour-tooltip")).toBeNull();

		// 手机点击 -> 滑动关闭
		fireEvent.pointerDown(slot18, { pointerType: "touch", clientX: 120, clientY: 60 });
		fireEvent.touchMove(document, { touches: [{ clientX: 120, clientY: 85 }] });
		expect(screen.queryByTestId("usage-hour-tooltip")).toBeNull();

		// 手机点击 -> 滚动关闭
		fireEvent.pointerDown(slot18, { pointerType: "touch", clientX: 120, clientY: 60 });
		expect(screen.getByTestId("usage-hour-tooltip")).toBeTruthy();
		fireEvent.scroll(screen.getByTestId("scroll-container"));
		expect(screen.queryByTestId("usage-hour-tooltip")).toBeNull();
	});

	it("320px 窄屏热力图测得尺寸后，最近一周格子与所有月份/星期轴文字均在 viewBox 范围内不被裁切", () => {
		const widthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(284);
		const heightSpy = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(92);
		try {
			render(<ChartsHarness lang="ru" />);
			const todayKey = localDateKey(NOW);
			const todayCell = screen.getByTestId(`usage-heat-cell-${todayKey}`);
			const svg = todayCell.closest("svg")!;
			expect(svg.getAttribute("viewBox")).toBe("0 0 284 92");

			const x = Number(todayCell.getAttribute("x"));
			const w = Number(todayCell.getAttribute("width"));
			const y = Number(todayCell.getAttribute("y"));
			const h = Number(todayCell.getAttribute("height"));
			expect(x + w).toBeLessThan(284 - 0.6);
			expect(y + h).toBeLessThan(92 - 0.6);

			const texts = Array.from(svg.querySelectorAll("text"));
			const monthTexts = texts.filter((node) => node.getAttribute("y") === "11");
			expect(monthTexts.length).toBeGreaterThanOrEqual(3);
			for (let i = 0; i < monthTexts.length; i += 1) {
				const tx = Number(monthTexts[i]!.getAttribute("x"));
				expect(tx).toBeGreaterThanOrEqual(28);
				expect(tx).toBeLessThanOrEqual(284 - 36);
				if (i > 0) {
					expect(tx - Number(monthTexts[i - 1]!.getAttribute("x"))).toBeGreaterThanOrEqual(42);
				}
			}
			const weekdayTexts = texts.filter((node) => node.getAttribute("x") === "0");
			expect(weekdayTexts).toHaveLength(3);
			expect(parseFloat(weekdayTexts[0]!.style.fontSize)).toBe(10.5);
		} finally {
			widthSpy.mockRestore();
			heightSpy.mockRestore();
		}
	});

	it("热力图月份与星期轴在五种语言下输出对应译文", () => {
		const cases: Array<{ lang: Lang; weekdays: string[]; months: string[] }> = [
			{
				lang: "zh",
				weekdays: ["一", "三", "五"],
				months: ["10月", "12月", "1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月"],
			},
			{
				lang: "zh-Hant",
				weekdays: ["一", "三", "五"],
				months: ["10月", "12月", "1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月"],
			},
			{
				lang: "en",
				weekdays: ["Mon", "Wed", "Fri"],
				months: ["Oct", "Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"],
			},
			{
				lang: "ja",
				weekdays: ["月", "水", "金"],
				months: ["10月", "12月", "1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月"],
			},
			{
				lang: "ru",
				weekdays: ["Пн", "Ср", "Пт"],
				months: ["окт.", "дек.", "янв.", "февр.", "март", "апр.", "май", "июнь", "июль", "авг.", "сент.", "окт."],
			},
		];
		try {
			for (const item of cases) {
				render(<ChartsHarness lang={item.lang} />);
				const todayKey = localDateKey(NOW);
				const svg = screen.getByTestId(`usage-heat-cell-${todayKey}`).closest("svg")!;
				const texts = Array.from(svg.querySelectorAll("text"));
				const weekdayTexts = texts.filter((node) => node.getAttribute("x") === "0").map((node) => node.textContent);
				const monthTexts = texts.filter((node) => node.getAttribute("y") === "11").map((node) => node.textContent);
				expect(weekdayTexts, item.lang).toEqual(item.weekdays);
				expect(monthTexts, item.lang).toEqual(item.months);
				cleanup();
			}
		} finally {
			cleanup();
		}
	});

	it("短屏桌面热力图压缩到 53px 高度时，星期标签字号按 dy 自适应缩小以避免垂直碰撞", () => {
		const widthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(620);
		const heightSpy = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(53);
		try {
			render(<ChartsHarness lang="zh" />);
			const todayKey = localDateKey(NOW);
			const svg = screen.getByTestId(`usage-heat-cell-${todayKey}`).closest("svg")!;
			expect(svg.getAttribute("viewBox")).toBe("0 0 620 53");

			const weekdayTexts = Array.from(svg.querySelectorAll("text")).filter((node) => node.getAttribute("x") === "0");
			expect(weekdayTexts.map((node) => node.textContent)).toEqual(["一", "三", "五"]);
			const fontSize = parseFloat(weekdayTexts[0]!.style.fontSize);
			const dy = (53 - 16 - 1.5) / 7;
			expect(fontSize).toBeLessThan(9);
			expect(fontSize).toBeLessThan(dy * 2 - 1);
			expect(fontSize).toBeGreaterThanOrEqual(6.5);
		} finally {
			widthSpy.mockRestore();
			heightSpy.mockRestore();
		}
	});
});
