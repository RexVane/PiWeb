// @vitest-environment jsdom
/**
 * 托盘输出速度胶囊与详情浮窗：
 * 1) 纯计算与格式化：本轮 kind="user" 边界、含等待 vs 只算生成、近 12 次柱图、
 *    历史冷读降级、部分历史缺口不混算、汇总模式、异常值/流式未完成条目过滤；
 * 2) 组件交互：点击/键盘打开、Info 说明切换、柱条悬浮/点击/方向键检视、
 *    Escape 关闭并恢复焦点且不触发 onAbort、点外部关闭、与分支菜单互斥、
 *    上/下翻转、resize 与窄屏不裁切、五语国际化完整性。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { ChatInput } from "@/components/ChatInput";
import {
	computeSpeedMetrics,
	formatRequestCount,
	formatSpeedDuration,
	formatSpeedRate,
} from "@/components/chat-input/speed-metrics";
import { COMPOSER_KETTU_DICTS } from "@/i18n-composer-kettu";
import { I18nProvider } from "@/i18n";
import type { Lang } from "@/lib/lang";
import type { TrajEntry, WebStats } from "@/lib/types";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	localStorage.clear();
});

function msgEntry(
	seq: number,
	output: number | undefined,
	timing?: TrajEntry["timing"],
	extra: Partial<TrajEntry> = {},
): TrajEntry {
	return {
		seq,
		kind: "message",
		ts: 1_700_000_000_000 + seq * 1_000,
		title: "assistant",
		...(output !== undefined ? { tokens: { output, input: 100 } } : {}),
		...(timing !== undefined ? { timing } : {}),
		...extra,
	};
}

function userEntry(seq: number): TrajEntry {
	return {
		seq,
		kind: "user",
		ts: 1_700_000_000_000 + seq * 1_000,
		detail: `turn ${seq}`,
	};
}

function renderInput(overrides: Partial<ComponentProps<typeof ChatInput>> = {}, lang: Lang = "zh") {
	const onAbort = vi.fn();
	const view = render(
		<I18nProvider initialLang={lang}>
			<ChatInput
				isStreaming={false}
				model={{ provider: "test", id: "test-model", name: "Test Model" }}
				contextPercent={null}
				contextTokens={null}
				contextWindow={null}
				thinkingLevels={[]}
				models={[]}
				providerNames={{}}
				authByProvider={{}}
				queue={{ steering: [], followUp: [] }}
				onSend={vi.fn(async () => ({ success: true }))}
				onSteer={vi.fn(async () => ({ success: true }))}
				onAbort={onAbort}
				onSelectModel={vi.fn()}
				onSelectLevel={vi.fn()}
				{...overrides}
			/>
		</I18nProvider>,
	);
	return { ...view, onAbort };
}

describe("computeSpeedMetrics 纯计算逻辑", () => {
	it("全新未开始会话保持干净（visible=false），已有系统环境条目但无对话消息仍不显示", () => {
		const envOnly: TrajEntry[] = [
			{ seq: -1, kind: "system", ts: 1, title: "System", detail: "sys" },
			{ seq: -2, kind: "context", ts: 2, title: "AGENTS.md", detail: "ctx" },
		];
		expect(computeSpeedMetrics({ stats: null, trajectory: envOnly, contextVisible: false }).visible).toBe(false);
		expect(computeSpeedMetrics({ stats: null, trajectory: null, contextVisible: false }).visible).toBe(false);
	});

	it("已有会话无任何计时数据时仍保留可点击胶囊与原因，不伪造速率", () => {
		const stats: WebStats = {
			userMessages: 1,
			assistantMessages: 2,
			toolCalls: 0,
			totalMessages: 3,
			tokens: { input: 200, output: 150, cacheRead: 0, cacheWrite: 0, total: 350 },
			cost: 0,
			llmMs: 0,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 0,
			decodeTokens: 0,
			llmTimedSteps: 0,
		};
		const trajectory: TrajEntry[] = [userEntry(1), msgEntry(2, 80), msgEntry(3, 70)];
		const res = computeSpeedMetrics({ stats, trajectory, contextVisible: true });
		expect(res.visible).toBe(true);
		expect(res.pillRate).toBeNull();
		expect(res.turn.rate).toBeNull();
		expect(res.turn.reason).toBe("missing_turn_timing");
		expect(res.latest?.tokens).toBe(70);
		expect(res.latest?.durationMs).toBeNull();
		expect(res.latest?.hasSplit).toBe(false);
		expect(res.latest?.decodeRate).toBeNull();
		expect(res.session.rate).toBeNull();
		expect(res.session.reason).toBe("no_session_timing");
		expect(res.session.ttftMs).toBeNull();
	});

	it("按最后一个 kind='user' 划定最近一轮，严格区分含等待总速率与只算生成，且仅取最近 12 次柱图", () => {
		const earlierTurn: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 100, { durationMs: 10_000, ttftMs: 9_000, decodeMs: 1_000 }), // 10 tok/s
		];
		// 最新一轮 14 次已完成请求，加上 1 条正在流式中的未完成请求
		const currentTurnReqs = Array.from({ length: 14 }, (_, idx) => {
			const seq = 10 + idx;
			return msgEntry(seq, 200, { durationMs: 4_000, ttftMs: 3_000, decodeMs: 1_000 }); // 50 tok/s overall, 200 tok/s decode
		});
		const streamingIncomplete: TrajEntry = {
			seq: 99,
			kind: "message",
			ts: 1_700_000_099_000,
			title: "assistant",
			timing: { ttftMs: 1200 },
		};
		const trajectory: TrajEntry[] = [...earlierTurn, userEntry(5), ...currentTurnReqs, streamingIncomplete];

		const stats: WebStats = {
			userMessages: 2,
			assistantMessages: 15,
			toolCalls: 0,
			totalMessages: 17,
			tokens: { input: 1000, output: 2900, cacheRead: 0, cacheWrite: 0, total: 3900 },
			cost: 0,
			llmMs: 66_000,
			toolMs: 0,
			ttftMs: 51_000,
			ttftSteps: 15,
			decodeMs: 15_000,
			decodeTokens: 2900,
			llmTimedSteps: 15,
		};

		const res = computeSpeedMetrics({ stats, trajectory, contextVisible: true });
		expect(res.turn.measuredRequests).toBe(14);
		expect(res.turn.tokens).toBe(2800);
		expect(res.turn.rate).toBeCloseTo(50, 5);
		expect(res.pillRate).toBeCloseTo(50, 5);
		expect(res.turn.bars).toHaveLength(12);
		expect(res.turn.bars[0]?.index).toBe(3);
		expect(res.turn.bars[11]?.index).toBe(14);
		expect(res.turn.bars[11]?.isLatest).toBe(true);
		expect(res.turn.bars[11]?.decodeRate).toBeCloseTo(200, 5);

		// 最近一次请求（忽略未完成的流式条目 seq=99）
		expect(res.latest?.seq).toBe(23);
		expect(res.latest?.tokens).toBe(200);
		expect(res.latest?.durationMs).toBe(4_000);
		expect(res.latest?.hasSplit).toBe(true);
		expect(res.latest?.ttftShare).toBeCloseTo(75, 5);
		expect(res.latest?.decodeShare).toBeCloseTo(25, 5);
		expect(res.latest?.decodeRate).toBeCloseTo(200, 5);

		// 全会话统计包含 earlierTurn + currentTurn
		expect(res.session.rate).toBeCloseTo(2900 / 66, 5);
		expect(res.session.requestCount).toBe(15);
		expect(res.session.ttftMs).toBeCloseTo(51_000 / 15, 5);
		expect(res.session.ttftCount).toBe(15);
	});

	it("历史冷读无 TTFT/decode 时用有耗时+token 的总速率（含等待），绝不伪造分段", () => {
		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 188, { durationMs: 9_600 }), // ~19.58 tok/s
			msgEntry(3, 240, { durationMs: 6_000 }), // 40 tok/s
		];
		const stats: WebStats = {
			userMessages: 1,
			assistantMessages: 2,
			toolCalls: 0,
			totalMessages: 3,
			tokens: { input: 500, output: 428, cacheRead: 0, cacheWrite: 0, total: 928 },
			cost: 0,
			llmMs: 15_600,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 0,
			decodeTokens: 0,
			llmTimedSteps: 2,
		};
		const res = computeSpeedMetrics({ stats, trajectory, contextVisible: true });
		expect(res.turn.rate).toBeCloseTo(428 / 15.6, 4);
		expect(res.pillRate).toBeCloseTo(428 / 15.6, 4);
		expect(res.latest?.tokens).toBe(240);
		expect(res.latest?.durationMs).toBe(6_000);
		expect(res.latest?.hasSplit).toBe(false);
		expect(res.latest?.splitReason).toBe("cold_no_split");
		expect(res.latest?.decodeRate).toBeNull();
		expect(res.latest?.decodeReason).toBe("cold_no_split");
		expect(res.session.rate).toBeCloseTo(428 / 15.6, 4);
		expect(res.session.ttftMs).toBeNull();
		expect(res.session.ttftReason).toBe("no_ttft");
	});

	it("部分历史有缺口时绝不把无计时请求 token 混入有计时分母；仅有部分汇总无轨迹时降级为 —", () => {
		// 1) 有轨迹时严格只取同时具备 durationMs>0 与 tokens.output>0 的请求
		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 500), // 历史无计时
			msgEntry(3, 500), // 历史无计时
			userEntry(4),
			msgEntry(5, 200, { durationMs: 4_000 }), // 50 tok/s
			msgEntry(6, 100, { durationMs: 2_000 }), // 50 tok/s
		];
		const partialStats: WebStats = {
			userMessages: 2,
			assistantMessages: 4,
			toolCalls: 0,
			totalMessages: 6,
			tokens: { input: 400, output: 1300, cacheRead: 0, cacheWrite: 0, total: 1700 },
			cost: 0,
			llmMs: 6_000,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 0,
			decodeTokens: 0,
			llmTimedSteps: 2,
		};
		const withTraj = computeSpeedMetrics({ stats: partialStats, trajectory, contextVisible: true });
		expect(withTraj.session.partial).toBe(true);
		expect(withTraj.session.requestCount).toBe(2);
		expect(withTraj.session.totalAssistantCount).toBe(4);
		// 必须是 300 / 6s = 50，而不是 1300 / 6s = 217
		expect(withTraj.session.rate).toBeCloseTo(50, 5);

		// 2) 只有汇总统计（trajectory 缺失）且 llmTimedSteps < assistantMessages -> 合理降级为 null，不混算
		const summaryOnly = computeSpeedMetrics({ stats: partialStats, trajectory: null, contextVisible: true });
		expect(summaryOnly.turn.reason).toBe("no_trajectory");
		expect(summaryOnly.session.rate).toBeNull();
		expect(summaryOnly.session.reason).toBe("partial_summary_only");
	});

	it("异常值（NaN/Infinity/负数/0耗时/首字即结束 decodeMs=0）安全降级不出现 NaN 或 Infinity", () => {
		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 50, { durationMs: Number.NaN, ttftMs: -10, decodeMs: Number.POSITIVE_INFINITY }),
			msgEntry(3, 0, { durationMs: 5000 }, { isError: true }),
			msgEntry(4, 100, { durationMs: 250, ttftMs: 250, decodeMs: 0 }),
		];
		const res = computeSpeedMetrics({ stats: null, trajectory, contextVisible: true });
		expect(res.turn.measuredRequests).toBe(1);
		expect(res.turn.rate).toBeCloseTo(400, 5);
		expect(res.latest?.seq).toBe(4);
		expect(res.latest?.hasSplit).toBe(true);
		expect(res.latest?.ttftShare).toBe(100);
		expect(res.latest?.decodeShare).toBe(0);
		expect(res.latest?.decodeRate).toBeNull();
		expect(res.latest?.decodeReason).toBe("zero_decode");
	});

	it("新回合刚发出尚无已完成请求时，药丸回落全会话均速，本轮显示暂无已完成请求，最近一次请求沿用上一次已完成请求", () => {
		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 120, { durationMs: 4_000, ttftMs: 1_000, decodeMs: 3_000 }), // 30 tok/s
			userEntry(3),
		];
		const res = computeSpeedMetrics({ stats: null, trajectory, contextVisible: true });
		expect(res.turn.rate).toBeNull();
		expect(res.turn.reason).toBe("no_requests_in_turn");
		expect(res.pillRate).toBeCloseTo(30, 5);
		expect(res.latest?.seq).toBe(2);
		expect(res.latest?.fromPreviousTurn).toBe(true);
	});

	it("格式化工具正确处理边界值与俄语复数", () => {
		expect(formatSpeedRate(null)).toBe("—");
		expect(formatSpeedRate(0)).toBe("—");
		expect(formatSpeedRate(0.46)).toBe("0.5");
		expect(formatSpeedRate(212.6)).toBe("213");
		expect(formatSpeedRate(1250)).toBe("1,250");

		const tpl = { ms: "{n} ms", sec: "{n} 秒", min: "{m} 分 {s} 秒" };
		expect(formatSpeedDuration(420, tpl)).toBe("420 ms");
		expect(formatSpeedDuration(9600, tpl)).toBe("9.6 秒");
		expect(formatSpeedDuration(18000, tpl)).toBe("18 秒");
		expect(formatSpeedDuration(75000, tpl)).toBe("1 分 15 秒");

		const ruReq = { one: "{n} запрос", few: "{n} запроса", many: "{n} запросов" };
		expect(formatRequestCount(1, ruReq)).toBe("1 запрос");
		expect(formatRequestCount(2, ruReq)).toBe("2 запроса");
		expect(formatRequestCount(12, ruReq)).toBe("12 запросов");
		expect(formatRequestCount(21, ruReq)).toBe("21 запрос");
	});
});

describe("SpeedPopover 交互、定位、降级与多语测试", () => {
	it("完整热会话浮窗展示：大号速度、近 12 次柱图（悬浮/点击/方向键检视）、黄蓝条、只算生成、全会话统计、Info 切换", async () => {
		const bars = Array.from({ length: 13 }, (_, idx) =>
			msgEntry(10 + idx, 200, { durationMs: 4_000, ttftMs: 3_000, decodeMs: 1_000 }),
		);
		bars[12] = msgEntry(22, 188, { durationMs: 9_600, ttftMs: 8_700, decodeMs: 900 });
		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 120, { durationMs: 10_000, ttftMs: 8_000, decodeMs: 2_000 }),
			userEntry(5),
			...bars,
		];
		const stats: WebStats = {
			userMessages: 2,
			assistantMessages: 14,
			toolCalls: 0,
			totalMessages: 16,
			tokens: { input: 2000, output: 2708, cacheRead: 1000, cacheWrite: 0, total: 5708 },
			cost: 0.02,
			llmMs: 67_600,
			toolMs: 0,
			ttftMs: 52_700,
			ttftSteps: 14,
			decodeMs: 14_900,
			decodeTokens: 2708,
			llmTimedSteps: 14,
		};

		const { onAbort } = renderInput({ stats, trajectory, contextVisible: true });
		const trigger = screen.getByTestId("composer-tray-speed");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(trigger);

		const popover = await screen.findByTestId("speed-popover");
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		expect(document.body.contains(popover)).toBe(true);

		// 标题与 Info 说明切换
		expect(popover.textContent).toContain("输出速度");
		expect(screen.queryByTestId("speed-info-box")).toBeNull();
		fireEvent.click(screen.getByTestId("speed-info-btn"));
		expect(screen.getByTestId("speed-info-box").textContent).toContain("只算生成");
		fireEvent.click(screen.getByTestId("speed-info-btn"));
		expect(screen.queryByTestId("speed-info-box")).toBeNull();

		// 本轮统计与近 12 次柱图
		expect(screen.getByTestId("speed-hero-value").textContent).toBe("45"); // 2588 / 57.6 = 44.93
		expect(screen.getByTestId("speed-turn-summary").textContent).toContain("13 次请求");
		expect(screen.getByTestId("speed-turn-summary").textContent).toContain("2,588 tokens");
		const barEls = within(popover).getAllByTestId("speed-bar");
		expect(barEls).toHaveLength(12);
		expect(barEls[11]?.getAttribute("data-latest")).toBe("true");
		expect(screen.getByTestId("speed-avg-line")).toBeTruthy();
		expect(popover.textContent).toContain("最近 12 次请求");
		expect(popover.textContent).toContain("本轮均速");

		// 悬浮、点击、方向键查看具体柱条数值
		fireEvent.mouseEnter(barEls[0]!);
		expect(screen.getByTestId("speed-bar-detail").textContent).toContain("#2 · 50 tok/s · 200 tokens · 4 秒");
		fireEvent.mouseLeave(barEls[0]!);
		fireEvent.click(barEls[11]!);
		expect(screen.getByTestId("speed-bar-detail").textContent).toContain("#13 · 20 tok/s · 188 tokens · 9.6 秒");
		barEls[11]!.focus();
		fireEvent.keyDown(barEls[11]!, { key: "ArrowLeft" });
		expect(document.activeElement).toBe(barEls[10]);
		expect(screen.getByTestId("speed-bar-detail").textContent).toContain("#12 · 50 tok/s");

		// 最近一次请求与只算生成
		const latest = screen.getByTestId("speed-latest-request");
		expect(latest.textContent).toContain("188 tokens · 9.6 秒");
		expect(within(latest).getByTestId("speed-split-bar")).toBeTruthy();
		expect(latest.textContent).toContain("8.7 秒");
		expect(latest.textContent).toContain("900 ms");
		expect(within(latest).getByTestId("speed-decode-only").textContent).toContain("209 tok/s"); // 188 / 0.9

		// 本会话均速 & 平均等首 token
		expect(screen.getByTestId("speed-session-avg").textContent).toContain("40 tok/s · 14 次请求");
		expect(screen.getByTestId("speed-session-ttft").textContent).toContain("3.8 秒 · 14 次请求");

		// Escape 关闭浮窗并恢复焦点到速度胶囊，且不穿透到 onAbort
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("speed-popover")).toBeNull());
		expect(document.activeElement).toBe(trigger);
		expect(onAbort).not.toHaveBeenCalled();
	});

	it("点击外部区域关闭浮窗，历史冷读只显示总速率并对分段显示 — 和原因", async () => {
		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 188, { durationMs: 9_600 }),
		];
		const stats: WebStats = {
			userMessages: 1,
			assistantMessages: 1,
			toolCalls: 0,
			totalMessages: 2,
			tokens: { input: 300, output: 188, cacheRead: 0, cacheWrite: 0, total: 488 },
			cost: 0,
			llmMs: 9_600,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 0,
			decodeTokens: 0,
			llmTimedSteps: 1,
		};

		renderInput({ stats, trajectory, contextVisible: true });
		const trigger = screen.getByTestId("composer-tray-speed");
		expect(trigger.textContent).toBe("20 tok/s");

		fireEvent.click(trigger);
		const popover = await screen.findByTestId("speed-popover");
		expect(screen.queryByTestId("speed-split-bar")).toBeNull();
		expect(screen.getByTestId("speed-latest-request").textContent).toContain("历史冷读未保存首字等待与生成分段");
		expect(screen.getByTestId("speed-decode-only").textContent).toContain("—");
		expect(screen.getByTestId("speed-session-avg").textContent).toContain("20 tok/s · 1 次请求");
		expect(screen.getByTestId("speed-session-ttft").textContent).toContain("—");
		expect(screen.getByTestId("speed-session-ttft").textContent).toContain("暂无首字等待时间记录");

		// 点外部关闭
		fireEvent.mouseDown(document.body);
		await waitFor(() => expect(screen.queryByTestId("speed-popover")).toBeNull());
		expect(popover.isConnected).toBe(false);
	});

	it("打开分支弹窗与打开速度浮窗互斥", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (String(url).includes("branches=1")) {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: { available: true, isRepo: true, root: "/repo", current: "main", detached: false, local: [{ name: "main", kind: "local", current: true }], remote: [] },
						}),
					};
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { available: true, isRepo: true, root: "/repo", branch: "main", files: [] } }) };
			}),
		);
		const trajectory: TrajEntry[] = [userEntry(1), msgEntry(2, 100, { durationMs: 2_000 })];
		renderInput({ cwd: "/work/repo", trajectory, contextVisible: true });

		const branchBtn = await screen.findByTestId("composer-branch-btn");
		const speedBtn = screen.getByTestId("composer-tray-speed");

		fireEvent.click(speedBtn);
		expect(await screen.findByTestId("speed-popover")).toBeTruthy();

		fireEvent.click(branchBtn);
		await waitFor(() => expect(screen.queryByTestId("speed-popover")).toBeNull());
		expect(await screen.findByTestId("branch-summary-popover")).toBeTruthy();

		fireEvent.click(speedBtn);
		await waitFor(() => expect(screen.queryByTestId("branch-summary-popover")).toBeNull());
		expect(await screen.findByTestId("speed-popover")).toBeTruthy();
	});

	it("响应式定位：底部空间向上弹出、顶部空间不足向下翻转、窄屏 320px 不裁切、resize 重算", async () => {
		const trajectory: TrajEntry[] = [userEntry(1), msgEntry(2, 100, { durationMs: 2_000 })];
		const originalWidth = window.innerWidth;
		const originalHeight = window.innerHeight;
		const setViewport = (w: number, h: number) => {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
			Object.defineProperty(window, "innerHeight", { configurable: true, value: h });
			Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: w });
			Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: h });
		};

		try {
			setViewport(1280, 800);
			renderInput({ trajectory, contextVisible: true });
			const trigger = screen.getByTestId("composer-tray-speed");
			let mockRect = { left: 960, right: 1040, top: 740, bottom: 762, width: 80, height: 22, x: 960, y: 740, toJSON: () => {} };
			vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(() => mockRect as DOMRect);

			fireEvent.click(trigger);
			const popover = await screen.findByTestId("speed-popover");
			expect(popover.getAttribute("data-placement")).toBe("up");
			expect(parseFloat(popover.style.width)).toBe(354);
			expect(parseFloat(popover.style.left) + 354).toBeLessThanOrEqual(1280 - 8);

			// 窄屏 320px + resize：不超出左右边界
			setViewport(320, 568);
			mockRect = { left: 210, right: 290, top: 510, bottom: 532, width: 80, height: 22, x: 210, y: 510, toJSON: () => {} };
			fireEvent(window, new Event("resize"));
			await waitFor(() => {
				expect(parseFloat(popover.style.width)).toBe(304);
				expect(parseFloat(popover.style.left)).toBeGreaterThanOrEqual(8);
				expect(parseFloat(popover.style.left) + parseFloat(popover.style.width)).toBeLessThanOrEqual(312);
			});

			// 触发器位于顶部时向下翻转
			setViewport(800, 420);
			mockRect = { left: 400, right: 480, top: 40, bottom: 62, width: 80, height: 22, x: 400, y: 40, toJSON: () => {} };
			fireEvent(window, new Event("resize"));
			await waitFor(() => {
				expect(popover.getAttribute("data-placement")).toBe("down");
				expect(parseFloat(popover.style.top)).toBeGreaterThanOrEqual(70);
			});
		} finally {
			setViewport(originalWidth, originalHeight);
		}
	});

	it("五语国际化词典键完整且英文界面渲染英文文案", async () => {
		const zhKeys = Object.keys(COMPOSER_KETTU_DICTS.zh).sort();
		for (const lang of ["en", "zh-Hant", "ja", "ru"] as const) {
			expect(Object.keys(COMPOSER_KETTU_DICTS[lang]).sort()).toEqual(zhKeys);
			for (const [k, v] of Object.entries(COMPOSER_KETTU_DICTS[lang])) {
				expect(v.trim().length, `${lang}.${k} should be non-empty`).toBeGreaterThan(0);
			}
		}

		const trajectory: TrajEntry[] = [
			userEntry(1),
			msgEntry(2, 188, { durationMs: 9_600, ttftMs: 8_700, decodeMs: 900 }),
		];
		renderInput({ trajectory, contextVisible: true }, "en");
		fireEvent.click(screen.getByTestId("composer-tray-speed"));
		const popover = await screen.findByTestId("speed-popover");
		expect(popover.textContent).toContain("Output speed");
		expect(popover.textContent).toContain("1 request this turn · 188 tokens");
		expect(popover.textContent).toContain("Turn avg");
		expect(popover.textContent).toContain("Latest request");
		expect(popover.textContent).toContain("Generation only");
		expect(popover.textContent).toContain("Session average");
		expect(popover.textContent).toContain("Avg. time to first token");
	});

	it("已有会话完全无计时或仅有部分汇总时，可打开浮窗并合理降级展示 — 与原因", async () => {
		const untimedStats: WebStats = {
			userMessages: 1,
			assistantMessages: 3,
			toolCalls: 0,
			totalMessages: 4,
			tokens: { input: 500, output: 300, cacheRead: 0, cacheWrite: 0, total: 800 },
			cost: 0,
			llmMs: 1_200,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 0,
			decodeTokens: 0,
			llmTimedSteps: 1,
		};
		renderInput({ stats: untimedStats, contextVisible: true });
		const trigger = screen.getByTestId("composer-tray-speed");
		expect(trigger.textContent).toBe("— tok/s");
		fireEvent.click(trigger);
		const popover = await screen.findByTestId("speed-popover");
		expect(screen.getByTestId("speed-hero-value").textContent).toBe("—");
		expect(popover.textContent).toContain("仅有汇总统计，缺少单次请求轨迹");
		expect(screen.getByTestId("speed-session-avg").textContent).toContain("仅部分请求有耗时，缺轨迹无法拆分");
	});
});
