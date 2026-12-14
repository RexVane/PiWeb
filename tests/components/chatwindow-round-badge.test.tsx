// @vitest-environment jsdom
/**
 * 会话统计条（SessionStatsBar）与回合耗时/用量浮层定位测试，同时确认对话流不再渲染旧的本轮改动徽章。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatWindow, SessionStatsBar } from "@/components/ChatWindow";
import type { WebMessage, WebStats } from "@/lib/types";

afterEach(cleanup);

const measuredStats: WebStats = { userMessages: 1, assistantMessages: 2, toolCalls: 2, totalMessages: 5,
	tokens: { input: 100, cacheRead: 900, cacheWrite: 0, output: 20, total: 1020 }, cost: 0,
	llmMs: 1250, toolMs: 500, llmTimedSteps: 1, toolTimedCalls: 1, ttftMs: 100, ttftSteps: 1, decodeMs: 200, decodeTokens: 20, decodeSteps: 1 };

describe("session stats measurement scope", () => {
	it("includes cached input and shows timing coverage and live sample counts", () => {
		const { container } = render(<SessionStatsBar stats={measuredStats} />);
		const text = container.textContent;
		expect(text).toContain("输入 1.00K tok · 输出 20 tok");
		expect(text).toContain("缓存命中 90.00%");
		// 括号里的解释（计时覆盖、实时测量步数）不再显示在统计条上
		expect(text).toContain("首 token 平均 0.10s");
		expect(text).not.toContain("条有计时");
		expect(text).not.toContain("实时测量");
		expect(text).toContain("100.00 tok/s");
	});
	it("hides the cache-hit rate when the upstream never reports cache fields", () => {
		// 很多中转 / 自建网关只返回 prompt_tokens 与 completion_tokens，cacheRead/cacheWrite 恒为 0。
		// 那不是「一次都没命中」而是「没有这个数据」，显示 0.00% 会误导用户以为缓存失效。
		const { container } = render(<SessionStatsBar stats={{
			...measuredStats,
			tokens: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 20, total: 1020 },
		}} />);
		expect(container.textContent).not.toContain("缓存命中");
		// 输入 / 输出仍然照常显示
		expect(container.textContent).toContain("输入 1.00K tok · 输出 20 tok");
	});
	it("does not fabricate historical TTFT or speed when only durations are stored", () => {
		const { container } = render(<SessionStatsBar stats={{ ...measuredStats, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, decodeSteps: 0 }} />);
		expect(container.textContent).toContain("LLM 1.25s");
		expect(container.textContent).not.toContain("首 token");
		expect(container.textContent).not.toContain("tok/s");
	});
	// 统计条只有 20px 高:之前改成允许换行(overflow-wrap:anywhere),窄屏折成两行
	// 会把输入卡顶上去。行本身必须保持单行 + 省略号,超出的部分由
	// mobile-fit.css 在手机上改成横向滑动(见 src/lib/remote/assets.json 第 4 条)。
	it("keeps the stats line single-line so it can never push the composer up", () => {
		const { container } = render(<SessionStatsBar stats={measuredStats} />);
		const line = container.querySelector("div.text-center > div")!;
		expect(line.className).toContain("overflow-hidden");
		expect(line.className).toContain("text-ellipsis");
		expect(line.className).toContain("whitespace-nowrap");
		expect(line.className).not.toContain("[overflow-wrap:anywhere]");
	});
});

const userMessage = {
	role: "user",
	id: "entry-1",
	content: [{ type: "text", text: "改一下这个功能" }],
	timestamp: 1000,
} as unknown as WebMessage;

/** isFinalAnswer 要求：有文本、没有 toolCall、stopReason 是正常结束 */
const finalAnswer = {
	role: "assistant",
	id: "assistant-1",
	content: [{ type: "text", text: "改好了。" }],
	stopReason: "stop",
	timestamp: 23_000,
	endedAt: 23_000,
} as unknown as WebMessage;

function renderWindow(options: { isStreaming?: boolean } = {}) {
	return render(
		<ChatWindow
			messages={[userMessage, finalAnswer]}
			tools={{}}
			isStreaming={options.isStreaming ?? false}
		/>,
	);
}

describe("round badge removal", () => {
	it("does not render a per-turn round change badge under assistant answers", () => {
		renderWindow();
		expect(screen.queryByTestId("round-badge")).toBeNull();
	});
});

describe("turn duration popover positioning", () => {
	it("portals outside .pw-chat-scroll and flips upward when triggered near the scroll bottom", () => {
		const { container } = renderWindow();
		const scrollEl = container.querySelector(".pw-chat-scroll") as HTMLElement;
		const pill = screen.getByRole("button", { name: /耗时 22 秒/ });

		vi.spyOn(scrollEl, "getBoundingClientRect").mockReturnValue({
			top: 50, bottom: 520, left: 0, right: 800, width: 800, height: 470, x: 0, y: 50, toJSON: () => ({}),
		} as DOMRect);
		vi.spyOn(pill, "getBoundingClientRect").mockReturnValue({
			top: 490, bottom: 512, left: 180, right: 270, width: 90, height: 22, x: 180, y: 490, toJSON: () => ({}),
		} as DOMRect);

		fireEvent.click(pill);
		const dialog = screen.getByRole("dialog", { name: "本回合用量" });
		// 挂在 body 上而非被 overflow-y:auto 的 .pw-chat-scroll 包裹，底部触发时向上翻转避免被截断
		expect(scrollEl.contains(dialog)).toBe(false);
		expect(document.body.contains(dialog)).toBe(true);
		expect(parseFloat(dialog.style.top)).toBeLessThan(490);

		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("dialog", { name: "本回合用量" })).toBeNull();
	});

	it("renders clean turn usage rows matching the detailed token breakdown without color bars", () => {
		const stepTool = {
			role: "assistant",
			id: "assistant-step",
			content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md" } }],
			provider: "magpie-responses/grok",
			model: "grok-4.7-build-fast@500k",
			usage: { input: 3000, cacheRead: 90000, cacheWrite: 0, output: 500 },
			stopReason: "toolUse",
			timestamp: 10_000,
		} as unknown as WebMessage;
		const answerWithUsage = {
			...finalAnswer,
			provider: "magpie-responses/grok",
			model: "grok-4.7-build-fast@500k",
			usage: { input: 5396, cacheRead: 100976, cacheWrite: 0, output: 681, cost: { total: 0.0976 } },
		} as unknown as WebMessage;

		render(<ChatWindow messages={[userMessage, stepTool, answerWithUsage]} tools={{}} isStreaming={false} />);
		fireEvent.click(screen.getByRole("button", { name: /耗时 22 秒/ }));

		const dialog = screen.getByRole("dialog", { name: "本回合用量" });
		expect(dialog.classList.contains("pw-turn-usage-popover")).toBe(true);
		expect(dialog.querySelector(".pw-turn-token-bar")).toBeNull();
		const text = dialog.textContent ?? "";
		expect(text).toContain("本轮用量");
		expect(text).toContain("200,553 tok");
		expect(text).toContain("提供方 / 模型");
		expect(text).toContain("magpie-responses/grok/grok-4.7-build-fast@500k");
		expect(text).toContain("缓存命中");
		expect(text).toContain("95.79%");
		expect(text).toContain("未缓存输入");
		expect(text).toContain("8,396 tok");
		expect(text).toContain("缓存读取");
		expect(text).toContain("190,976 tok");
		expect(text).toContain("输出");
		expect(text).toContain("1,181 tok");
	});
});
