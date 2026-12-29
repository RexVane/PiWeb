// @vitest-environment jsdom
/**
 * 明细环形图与紧凑表格组件：Top5 颜色 + 灰色、>6 项折叠与展开内部滚动、i18n 新键插值、hover/键盘联动、0 费用与长名称。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { UsageBreakdownDonut } from "@/components/usage/UsageBreakdownDonut";
import { compactLangOf, useUsageT, type UsageDict } from "@/i18n-usage";
import type { UsageBreakdownRow, UsageStatsPayload } from "@/lib/contracts/kettu-refresh";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

type DictOverrides = Partial<UsageDict>;

function makeModelRows(count: number, options: { zeroCostIndices?: number[] } = {}): UsageBreakdownRow[] {
	const zeroSet = new Set(options.zeroCostIndices ?? []);
	const total = Array.from({ length: count }, (_, idx) => (count - idx) * 1000).reduce((s, n) => s + n, 0);
	return Array.from({ length: count }, (_, idx) => {
		const tokens = (count - idx) * 1000;
		const cost = zeroSet.has(idx) ? 0 : Number(((count - idx) * 0.05).toFixed(2));
		return {
			key: `model-${idx + 1}`,
			label: idx === 0 ? "claude-opus-4-20260101-very-long-model-identifier" : `model-${idx + 1}`,
			tokens,
			requests: Math.max(1, count - idx),
			cost,
			share: total > 0 ? tokens / total : 0,
		};
	});
}

function makeProjectRows(count: number): UsageBreakdownRow[] {
	const total = Array.from({ length: count }, (_, idx) => (count - idx) * 1000).reduce((s, n) => s + n, 0);
	return Array.from({ length: count }, (_, idx) => {
		const tokens = (count - idx) * 1000;
		const name = idx === 0 ? "super-long-enterprise-monorepo-workspace-name" : `proj-${idx + 1}`;
		return {
			key: idx % 2 === 0 ? `D:\\workspaces\\clients\\${name}` : `/srv/repos/team/${name}`,
			label: name,
			tokens,
			requests: Math.max(1, count - idx),
			cost: Number(((count - idx) * 0.04).toFixed(2)),
			share: total > 0 ? tokens / total : 0,
		};
	});
}

function makePayload(overrides: Partial<UsageStatsPayload> = {}): UsageStatsPayload {
	const models = overrides.breakdownByModel ?? makeModelRows(4);
	const projects = overrides.breakdownByProject ?? makeProjectRows(2);
	const totalTokens = models.reduce((sum, row) => sum + row.tokens, 0);
	const totalCost = models.reduce((sum, row) => sum + row.cost, 0);
	return {
		generatedAt: 1_792_500_000_000,
		range: "30",
		heroTodayTokens: 5000,
		last30DaysTokens: totalTokens,
		last30DaysCost: totalCost,
		totals: {
			tokens: totalTokens,
			input: Math.round(totalTokens * 0.2),
			output: Math.round(totalTokens * 0.1),
			cacheRead: Math.round(totalTokens * 0.65),
			cacheWrite: Math.round(totalTokens * 0.05),
			reasoning: 0,
			requests: 12,
			cost: totalCost,
			unpricedTokens: 0,
			activeMs: 60_000,
		},
		previousTotals: null,
		buckets: [],
		previousBuckets: [],
		averageLinePerBucket: 0,
		breakdownByModel: models,
		breakdownByProject: projects,
		breakdownByType: [
			{ key: "cacheRead", label: "缓存读取", tokens: 6500, requests: 12, cost: 0, share: 0.65 },
			{ key: "input", label: "输入", tokens: 2000, requests: 12, cost: 0, share: 0.2 },
			{ key: "output", label: "输出", tokens: 1000, requests: 12, cost: 0, share: 0.1 },
			{ key: "cacheWrite", label: "缓存写入", tokens: 500, requests: 12, cost: 0, share: 0.05 },
		],
		activityDaily: [],
		hourDistribution: [],
		stats: {
			activeDays: 1,
			totalDaysWindow: 30,
			dailyAverageActiveTokens: totalTokens,
			currentStreak: 1,
			longestStreak: 1,
			mostActiveWeekday: "mon",
			mostActiveWeekdayShare: 1,
			busiestHourLabel: "10时",
			busiestHourTokens: totalTokens,
			topHoursShare: 1,
			topHoursRangeLabel: "10时–12时",
			quietestHourLabel: "-",
			mostActiveLabel: "10/20",
		},
		costBasisNote: "note",
		filesScanned: 1,
		messageCount: 12,
		...overrides,
	};
}

function Harness({ payload, tOverrides }: { payload: UsageStatsPayload; tOverrides?: DictOverrides }) {
	const { t, lang } = useUsageT();
	const mergedT = (tOverrides ? { ...t, ...tOverrides } : t) as UsageDict;
	return <UsageBreakdownDonut payload={payload} t={mergedT} lang={compactLangOf(lang)} />;
}

describe("UsageBreakdownDonut", () => {
	it("紧凑 110–120px 环图绘制前 5 种主题变量色 + 灰色，并在恰好 6 项时直接全显不折叠", () => {
		const payload = makePayload({ breakdownByModel: makeModelRows(6) });
		render(<Harness payload={payload} />);

		const card = screen.getByTestId("usage-breakdown-card");
		const svg = within(card).getByRole("img");
		const width = Number(svg.getAttribute("width"));
		const height = Number(svg.getAttribute("height"));
		expect(width).toBeGreaterThanOrEqual(110);
		expect(width).toBeLessThanOrEqual(120);
		expect(height).toBe(width);

		const slices = Array.from(svg.querySelectorAll("circle[data-slice]"));
		expect(slices).toHaveLength(6);
		expect(slices[0]?.getAttribute("stroke")).toContain("--usage-c1");
		expect(slices[1]?.getAttribute("stroke")).toContain("--usage-c2");
		expect(slices[2]?.getAttribute("stroke")).toContain("--usage-c3");
		expect(slices[3]?.getAttribute("stroke")).toContain("--usage-c4");
		expect(slices[4]?.getAttribute("stroke")).toContain("--usage-c5");
		expect(slices[5]?.getAttribute("data-slice")).toBe("other");
		expect(slices[5]?.getAttribute("stroke")).toContain("--usage-other");

		// 6 项不折叠：全部 6 行直接显示，没有「其他」聚合行与展开按钮
		expect(within(card).queryByTestId("usage-breakdown-row-rest")).toBeNull();
		expect(within(card).queryByTestId("usage-breakdown-toggle")).toBeNull();
		for (let i = 1; i <= 6; i += 1) {
			expect(within(card).getByTestId(`usage-breakdown-row-row:model-${i}`)).toBeTruthy();
		}
	});

	it("未达折叠阈值（5–6 项）在可视高度溢出时标出可滚动与底部渐隐提示，滚到底部后取消渐隐", () => {
		let scrollHeightValue = 115;
		let clientHeightValue = 86;
		let scrollTopValue = 0;
		const scrollHeightSpy = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
			return this.getAttribute("data-testid") === "usage-breakdown-list" ? scrollHeightValue : 0;
		});
		const clientHeightSpy = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
			return this.getAttribute("data-testid") === "usage-breakdown-list" ? clientHeightValue : 0;
		});
		const scrollTopSpy = vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function (this: HTMLElement) {
			return this.getAttribute("data-testid") === "usage-breakdown-list" ? scrollTopValue : 0;
		});
		try {
			const payload = makePayload({ breakdownByModel: makeModelRows(6) });
			render(<Harness payload={payload} />);
			const card = screen.getByTestId("usage-breakdown-card");
			const list = within(card).getByTestId("usage-breakdown-list");

			expect(within(card).queryByTestId("usage-breakdown-toggle")).toBeNull();
			expect(list.getAttribute("data-scrollable")).toBe("true");
			expect(list.getAttribute("data-scroll-bottom")).toBe("true");

			// 滚到底部后取消底部渐隐提示，保留可滚动状态
			scrollTopValue = 29;
			fireEvent.scroll(list);
			expect(list.getAttribute("data-scrollable")).toBe("true");
			expect(list.getAttribute("data-scroll-bottom")).toBeNull();

			// 5 项全部放入可视区时不显示滚动或渐隐提示
			cleanup();
			scrollHeightValue = 100;
			clientHeightValue = 108;
			scrollTopValue = 0;
			render(<Harness payload={makePayload({ breakdownByModel: makeModelRows(5) })} />);
			const fiveList = screen.getByTestId("usage-breakdown-list");
			expect(fiveList.getAttribute("data-scrollable")).toBeNull();
			expect(fiveList.getAttribute("data-scroll-bottom")).toBeNull();
		} finally {
			scrollHeightSpy.mockRestore();
			clientHeightSpy.mockRestore();
			scrollTopSpy.mockRestore();
		}
	});

	it("超过 6 项时显示前 5 项 +「其他 N 个模型/项目」，可展开全部并锁定卡片高度在内部滚动、收起还原", () => {
		const models = makeModelRows(8);
		const projects = makeProjectRows(7);
		const payload = makePayload({ breakdownByModel: models, breakdownByProject: projects });

		const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			if (this.getAttribute("data-testid") === "usage-breakdown-card") {
				return { width: 380, height: 424, top: 0, left: 0, right: 380, bottom: 424, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
			}
			return { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		});

		render(<Harness payload={payload} />);
		const card = screen.getByTestId("usage-breakdown-card");
		expect(within(card).getByTestId("usage-breakdown-count").textContent).toBe("8 个模型");

		// 收起态：前 5 项 + 「其他 3 个模型」+ 「展开全部 8 项」
		expect(within(card).getByTestId("usage-breakdown-row-row:model-5")).toBeTruthy();
		expect(within(card).queryByTestId("usage-breakdown-row-row:model-6")).toBeNull();
		const restRow = within(card).getByTestId("usage-breakdown-row-rest");
		expect(restRow.textContent).toContain("其他 3 个模型");
		// 后 3 项汇总费用：0.15 + 0.10 + 0.05 = $0.30
		expect(restRow.textContent).toContain("$0.30");

		const toggle = within(card).getByTestId("usage-breakdown-toggle");
		expect(toggle.textContent).toContain("展开全部 8 项");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		// 展开：锁定收起态高度防止撑大左侧趋势图，列表内部可滚动
		fireEvent.click(toggle);
		expect(rectSpy).toHaveBeenCalled();
		expect(card.getAttribute("data-expanded")).toBe("true");
		expect(card.style.height).toBe("424px");
		expect(card.style.maxHeight).toBe("424px");
		expect(within(card).getByTestId("usage-breakdown-list").getAttribute("data-scrollable")).toBe("true");
		expect(within(card).queryByTestId("usage-breakdown-row-rest")).toBeNull();
		expect(within(card).getByTestId("usage-breakdown-row-row:model-8")).toBeTruthy();
		expect(toggle.textContent).toContain("收起");
		expect(toggle.getAttribute("aria-expanded")).toBe("true");

		// 收起：恢复前 5 + 其他 3 个模型，解除固定高度
		fireEvent.click(toggle);
		expect(card.getAttribute("data-expanded")).toBeNull();
		expect(card.style.height).toBe("");
		expect(within(card).getByTestId("usage-breakdown-row-rest").textContent).toContain("其他 3 个模型");
		expect(within(card).queryByTestId("usage-breakdown-row-row:model-8")).toBeNull();

		// 切到项目 Tab：显示「其他 2 个项目」与「展开全部 7 项」，长项目名保留完整路径 title
		fireEvent.click(within(card).getByTestId("usage-breakdown-tab-project"));
		expect(within(card).getByTestId("usage-breakdown-count").textContent).toBe("7 个项目");
		expect(within(card).getByTestId("usage-breakdown-row-rest").textContent).toContain("其他 2 个项目");
		expect(within(card).getByTestId("usage-breakdown-toggle").textContent).toContain("展开全部 7 项");
		const firstProjectRow = within(card).getByTestId("usage-breakdown-row-row:D:\\workspaces\\clients\\super-long-enterprise-monorepo-workspace-name");
		expect(firstProjectRow.getAttribute("title")).toBe("D:\\workspaces\\clients\\super-long-enterprise-monorepo-workspace-name");

		// 切回后如果刚处于展开态，切 Tab 会自动收起
		fireEvent.click(within(card).getByTestId("usage-breakdown-toggle"));
		expect(card.getAttribute("data-expanded")).toBe("true");
		fireEvent.click(within(card).getByTestId("usage-breakdown-tab-model"));
		expect(card.getAttribute("data-expanded")).toBeNull();
	});

	it("支持 i18n 新键 t.uOtherModels / t.uOtherProjects / t.uShowAll / t.uShowLess 的 fill 插值", () => {
		const payload = makePayload({
			breakdownByModel: makeModelRows(8),
			breakdownByProject: makeProjectRows(7),
		});
		render(
			<Harness
				payload={payload}
				tOverrides={{
					uOtherModels: "余下 {count} 个模型",
					uOtherProjects: "余下 {count} 个项目",
					uShowAll: "查看所有 {count} 条",
					uShowLess: "折叠收起",
				}}
			/>,
		);
		const card = screen.getByTestId("usage-breakdown-card");
		expect(within(card).getByTestId("usage-breakdown-row-rest").textContent).toContain("余下 3 个模型");
		expect(within(card).getByTestId("usage-breakdown-toggle").textContent).toContain("查看所有 8 条");

		fireEvent.click(within(card).getByTestId("usage-breakdown-toggle"));
		expect(within(card).getByTestId("usage-breakdown-toggle").textContent).toContain("折叠收起");

		fireEvent.click(within(card).getByTestId("usage-breakdown-tab-project"));
		expect(within(card).getByTestId("usage-breakdown-row-rest").textContent).toContain("余下 2 个项目");
	});

	it("鼠标移入与键盘交互关联环图扇区和明细行，Arrow 键可切换分组", () => {
		const payload = makePayload({ breakdownByModel: makeModelRows(8) });
		render(<Harness payload={payload} />);
		const card = screen.getByTestId("usage-breakdown-card");
		const svg = within(card).getByRole("img");

		// 移入第 2 行：第 2 个扇区高亮，其余扇区与其余行置暗
		const row2 = within(card).getByTestId("usage-breakdown-row-row:model-2");
		fireEvent.mouseEnter(row2);
		expect(row2.getAttribute("data-active")).toBe("true");
		expect(within(card).getByTestId("usage-breakdown-row-row:model-1").getAttribute("data-dim")).toBe("true");
		expect(svg.querySelector('circle[data-slice="row:model-2"]')?.getAttribute("data-active")).toBe("true");
		expect(svg.querySelector('circle[data-slice="row:model-1"]')?.getAttribute("data-dim")).toBe("true");
		fireEvent.mouseLeave(row2);
		expect(svg.querySelector('circle[data-slice="row:model-1"]')?.getAttribute("data-dim")).toBeNull();

		// 移入「其他 3 个模型」：关联灰色 other 扇区
		const restRow = within(card).getByTestId("usage-breakdown-row-rest");
		fireEvent.mouseEnter(restRow);
		expect(svg.querySelector('circle[data-slice="other"]')?.getAttribute("data-active")).toBe("true");
		expect(svg.querySelector('circle[data-slice="row:model-1"]')?.getAttribute("data-dim")).toBe("true");

		// Escape 键取消当前行高亮
		fireEvent.keyDown(restRow, { key: "Escape" });
		expect(svg.querySelector('circle[data-slice="other"]')?.getAttribute("data-active")).toBeNull();

		// 移入环图扇区：反向高亮对应明细行
		const slice1 = svg.querySelector('circle[data-slice="row:model-1"]')!;
		fireEvent.mouseEnter(slice1);
		expect(within(card).getByTestId("usage-breakdown-row-row:model-1").getAttribute("data-active")).toBe("true");
		expect(within(card).getByTestId("usage-breakdown-row-row:model-2").getAttribute("data-dim")).toBe("true");
		fireEvent.mouseLeave(slice1);

		// 键盘焦点聚焦第 3 行：关联第 3 个扇区
		const row3 = within(card).getByTestId("usage-breakdown-row-row:model-3");
		fireEvent.focus(row3);
		expect(svg.querySelector('circle[data-slice="row:model-3"]')?.getAttribute("data-active")).toBe("true");
		fireEvent.blur(row3);

		// Tab 栏键盘 ArrowRight / End / Home 切换
		const modelTab = within(card).getByTestId("usage-breakdown-tab-model");
		fireEvent.keyDown(modelTab, { key: "ArrowRight" });
		expect(within(card).getByTestId("usage-breakdown-tab-project").getAttribute("aria-selected")).toBe("true");
		fireEvent.keyDown(within(card).getByTestId("usage-breakdown-tab-project"), { key: "End" });
		expect(within(card).getByTestId("usage-breakdown-tab-type").getAttribute("aria-selected")).toBe("true");
		fireEvent.keyDown(within(card).getByTestId("usage-breakdown-tab-type"), { key: "Home" });
		expect(modelTab.getAttribute("aria-selected")).toBe("true");
	});

	it("费用为 0 时不隐藏该行也不隐藏有定价的其它行或其余汇总行", () => {
		// 前 5 项全部费用为 0，第 6-8 项有费用
		const models = makeModelRows(8, { zeroCostIndices: [0, 1, 2, 3, 4] });
		const payload = makePayload({ breakdownByModel: models });
		render(<Harness payload={payload} />);
		const card = screen.getByTestId("usage-breakdown-card");

		expect(within(card).getByTestId("usage-breakdown-price").textContent).toBe("按 API 价格 $0.30");
		expect(within(card).getByTestId("usage-breakdown-row-row:model-1").textContent).toContain("$0.00");
		const restRow = within(card).getByTestId("usage-breakdown-row-rest");
		expect(restRow.textContent).toContain("其他 3 个模型");
		expect(restRow.textContent).toContain("$0.30");

		// 展开后全部 0 费用行与有费用行都在
		fireEvent.click(within(card).getByTestId("usage-breakdown-toggle"));
		expect(within(card).getByTestId("usage-breakdown-row-row:model-6").textContent).toContain("$0.15");
		expect(within(card).getByTestId("usage-breakdown-row-row:model-8").textContent).toContain("$0.05");
	});

	it("unpricedTokens 价格状态保持真实：纯未定价显示「— / 暂无定价」，部分未定价不遮盖其余已定价金额", () => {
		const models = makeModelRows(8, { zeroCostIndices: [0, 5] });
		models[0] = { ...models[0]!, unpricedTokens: models[0]!.tokens }; // 第 1 名无定价
		models[5] = { ...models[5]!, unpricedTokens: models[5]!.tokens }; // 第 6 名（在「其他 3 个模型」内）无定价，7/8 名有定价
		const unpricedTokens = models[0]!.tokens + models[5]!.tokens;
		const payload = makePayload({ breakdownByModel: models });
		payload.totals.unpricedTokens = unpricedTokens;

		render(<Harness payload={payload} />);
		const card = screen.getByTestId("usage-breakdown-card");
		expect(within(card).getByTestId("usage-breakdown-price").textContent).toContain("按 API 价格 $1.25");
		expect(within(card).getByTestId("usage-breakdown-price").textContent).toContain("部分费用未记录");

		// 第 1 名无定价显示 —，不掩盖第 2 名与「其他 3 个模型」的真实费用 ($0.10 + $0.05 = $0.15)
		expect(within(card).getByTestId("usage-breakdown-row-row:model-1").textContent).toContain("—");
		expect(within(card).getByTestId("usage-breakdown-row-row:model-2").textContent).toContain("$0.35");
		expect(within(card).getByTestId("usage-breakdown-row-rest").textContent).toContain("$0.15");

		// 展开后第 6 名无定价显示 —，第 7/8 名显示 $0.10 / $0.05
		fireEvent.click(within(card).getByTestId("usage-breakdown-toggle"));
		expect(within(card).getByTestId("usage-breakdown-row-row:model-6").textContent).toContain("—");
		expect(within(card).getByTestId("usage-breakdown-row-row:model-7").textContent).toContain("$0.10");

		// 全部均无定价时，摘要直接显示「暂无定价」
		cleanup();
		const allUnpriced = makeModelRows(2, { zeroCostIndices: [0, 1] }).map((r) => ({ ...r, unpricedTokens: r.tokens }));
		const unpricedPayload = makePayload({ breakdownByModel: allUnpriced });
		unpricedPayload.totals.unpricedTokens = unpricedPayload.totals.tokens;
		render(<Harness payload={unpricedPayload} />);
		const unpricedCard = screen.getByTestId("usage-breakdown-card");
		expect(within(unpricedCard).getByTestId("usage-breakdown-price").textContent).toBe("暂无定价");
		expect(within(unpricedCard).getByTestId("usage-breakdown-row-row:model-1").textContent).toContain("—");
	});

	it("空数据与总费用为 0 时仍保持真实字段，无 NaN / Infinity", () => {
		const payload = makePayload({
			breakdownByModel: [],
			breakdownByProject: [],
			totals: {
				tokens: 0,
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				reasoning: 0,
				requests: 0,
				cost: 0,
				unpricedTokens: 0,
				activeMs: 0,
			},
		});
		render(<Harness payload={payload} />);
		const card = screen.getByTestId("usage-breakdown-card");
		expect(within(card).getByTestId("usage-breakdown-total").textContent).toBe("0");
		expect(within(card).getByTestId("usage-breakdown-count").textContent).toBe("0 个模型");
		expect(within(card).getByTestId("usage-breakdown-price").textContent).toBe("按 API 价格 $0.00");
		expect(within(card).getByText("暂无明细数据")).toBeTruthy();
		expect(card.textContent).not.toContain("NaN");
		expect(card.textContent).not.toContain("Infinity");
	});
});
