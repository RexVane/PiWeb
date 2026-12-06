// @vitest-environment jsdom
/**
 * 按天分组的时间线大纲（OutlineRail）：
 * - 每一条胶囊/圆点代表某一天的对话，轮数越多胶囊越高；
 * - 悬停某一天展开卡片：展示当天主题摘要、日期+起止时间+轮次，以及该天每一轮的时间与首句；
 * - 点击卡片内任意一轮可平滑跳转；随滚动高亮当前所在的日期与轮次；
 * - 传入 messages 时覆盖懒渲染（TurnLite）回合，未传 messages 时回退 DOM 且不误收空占位时间戳。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { OutlineRail, type OutlineTurn } from "@/components/OutlineRail";
import type { WebMessage } from "@/lib/types";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function localMs(year: number, month: number, day: number, hour: number, minute: number): number {
	return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function MultiDayHarness({
	hasEarlier = false,
	onLoadEarlier,
}: {
	hasEarlier?: boolean;
	onLoadEarlier?: () => void;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const nowYear = new Date().getFullYear();
	const messages: WebMessage[] = [
		// Day 1: 2 turns
		{ role: "user", id: "d1-u1", content: [{ type: "text", text: "整理多智能体工作流与任务拆解" }], timestamp: localMs(nowYear, 12, 2, 20, 17) },
		{ role: "assistant", id: "d1-a1", content: [{ type: "text", text: "好的" }], timestamp: localMs(nowYear, 12, 2, 20, 18) },
		{ role: "user", id: "d1-u2", content: [{ type: "text", text: "<skill name=\"git-sync\" location=\"/s/SKILL.md\">BODY</skill>\n\n提交到 GitHub" }], timestamp: localMs(nowYear, 12, 2, 23, 4) },
		{ role: "assistant", id: "d1-a2", content: [{ type: "text", text: "已整理" }], timestamp: localMs(nowYear, 12, 2, 23, 5) },
		// Day 2: 4 turns
		{ role: "user", id: "d2-u1", content: [{ type: "text", text: "接下来去验收 UI 并对比效果" }], timestamp: localMs(nowYear, 12, 3, 9, 9) },
		{ role: "assistant", id: "d2-a1", content: [{ type: "text", text: "收到" }], timestamp: localMs(nowYear, 12, 3, 9, 10) },
		{ role: "user", id: "d2-u2", content: [{ type: "text", text: "检查 Cloudflare 部署参数" }], timestamp: localMs(nowYear, 12, 3, 9, 13) },
		{ role: "user", id: "d2-u3", content: [{ type: "text", text: "开始运行 SEO 审核脚本" }], timestamp: localMs(nowYear, 12, 3, 23, 28) },
		{ role: "user", id: "d2-u4", content: [{ type: "image", data: "abc", mimeType: "image/png" }], timestamp: localMs(nowYear, 12, 3, 23, 37) },
		// Day 3: 1 turn (dot)
		{ role: "user", id: "d3-u1", content: [{ type: "text", text: "确认今天最终发布状态" }], timestamp: localMs(nowYear, 12, 4, 10, 5) },
	];
	const turns: OutlineTurn[] = [
		{ key: "t0", userIndex: 0, assistantIndexes: [1], extraIndexes: [] },
		{ key: "t1", userIndex: 2, assistantIndexes: [3], extraIndexes: [] },
		{ key: "t2", userIndex: 4, assistantIndexes: [5], extraIndexes: [] },
		{ key: "t3", userIndex: 6, assistantIndexes: [], extraIndexes: [] },
		{ key: "t4", userIndex: 7, assistantIndexes: [], extraIndexes: [] },
		{ key: "t5", userIndex: 8, assistantIndexes: [], extraIndexes: [] },
		{ key: "t6", userIndex: 9, assistantIndexes: [], extraIndexes: [] },
	];

	return (
		<div>
			<div ref={ref} data-testid="log">
				{turns.map((turn, idx) => (
					<div key={turn.key} data-turn-slot={idx}>
						<div data-role="user" data-message-id={messages[turn.userIndex].id} />
					</div>
				))}
			</div>
			<OutlineRail
				scrollRef={ref}
				revision={`${messages.length}:0:0`}
				messages={messages}
				turns={turns}
				hasEarlier={hasEarlier}
				onLoadEarlier={onLoadEarlier}
			/>
		</div>
	);
}

function DomFallbackHarness() {
	const ref = useRef<HTMLDivElement>(null);
	return (
		<div>
			<div ref={ref} data-testid="log">
				{[1, 2, 3].map((i) => (
					<div key={i}>
						<div data-role="user">
							<div className="msg-user-bubble" data-testid={`bubble-${i}`} />
							<div className="msg-actions">10月{i}日 16:49</div>
						</div>
					</div>
				))}
			</div>
			<OutlineRail scrollRef={ref} revision="3:0" />
		</div>
	);
}

describe("outline rail (day timeline)", () => {
	it("groups turns by calendar day, scales pills by turn count, and previews day details on hover", () => {
		const { container } = render(<MultiDayHarness />);
		const dayButtons = [...container.querySelectorAll<HTMLButtonElement>(".outline-day-btn")];
		expect(dayButtons).toHaveLength(3);

		// Pill heights scale with turns per day: 2 turns -> 8px, 4 turns -> 12px, 1 turn -> 4px dot
		const heights = dayButtons.map((btn) => btn.querySelector<HTMLElement>(".outline-day-pill")!.style.height);
		expect(heights).toEqual(["8px", "12px", "4px"]);

		// Hover Day 2 (4 turns)
		fireEvent.mouseEnter(dayButtons[1]);
		const popover = container.querySelector(".outline-day-popover") as HTMLElement;
		expect(popover).toBeTruthy();
		expect(popover.textContent).toContain("接下来去验收 UI 并对比效果");
		expect(popover.textContent).toContain("12月3日");
		expect(popover.textContent).toContain("9:09 – 23:37 · 4 轮");
		expect(popover.textContent).toContain("[图片]");

		// Hover Day 1 (2 turns, including expanded skill title restoration)
		fireEvent.mouseEnter(dayButtons[0]);
		expect(popover.textContent).toContain("整理多智能体工作流与任务拆解");
		expect(popover.textContent).toContain("20:17 – 23:04 · 2 轮");
		expect(popover.textContent).toContain("/skill:git-sync 提交到 GitHub");
		expect(popover.textContent).not.toContain("<skill");

		// Mouse leave closes popover
		fireEvent.mouseLeave(container.querySelector(".outline-rail")!);
		expect(container.querySelector(".outline-day-popover")).toBeNull();
	});

	it("jumps to the selected turn inside a day and tracks scroll active day", async () => {
		const { container } = render(<MultiDayHarness />);
		const log = screen.getByTestId("log");
		const scrollToMock = vi.fn();
		Object.defineProperty(log, "scrollTo", { configurable: true, value: scrollToMock });
		Object.defineProperty(log, "scrollTop", { configurable: true, value: 400 });
		vi.spyOn(log, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);

		const msgEls = log.querySelectorAll<HTMLElement>("[data-message-id]");
		// First 2 turns (Day 1) scrolled above viewport, Day 2 first turn at top 40 (active!), Day 3 below
		const tops = [-500, -300, 40, 260, 420, 620, 900];
		msgEls.forEach((el, idx) => {
			vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
				top: tops[idx], bottom: tops[idx] + 80, left: 0, right: 600, width: 600, height: 80, x: 0, y: tops[idx], toJSON: () => ({}),
			} as DOMRect);
		});

		fireEvent.scroll(log);
		const dayButtons = [...container.querySelectorAll<HTMLButtonElement>(".outline-day-btn")];
		await waitFor(() => expect(dayButtons[1].getAttribute("data-active")).toBe("true"));

		// Hover Day 2, click its 3rd turn ("开始运行 SEO 审核脚本" at top 420)
		fireEvent.mouseEnter(dayButtons[1]);
		fireEvent.click(screen.getByRole("button", { name: /开始运行 SEO 审核脚本/ }));
		expect(scrollToMock).toHaveBeenCalledWith({ top: 420 + 400 - 16, behavior: "smooth" });
	});

	it("supports Escape/outside dismissal, load-earlier action, and touch-device tap toggle", () => {
		const onLoadEarlier = vi.fn();
		vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
			matches: query.includes("coarse"),
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}) as MediaQueryList);

		const { container } = render(<MultiDayHarness hasEarlier onLoadEarlier={onLoadEarlier} />);
		const dayButtons = [...container.querySelectorAll<HTMLButtonElement>(".outline-day-btn")];

		// First tap opens popover instead of jumping right away on touch devices
		fireEvent.click(dayButtons[0]);
		expect(container.querySelector(".outline-day-popover")).toBeTruthy();

		// Load earlier days button
		fireEvent.click(screen.getByRole("button", { name: /加载更早日期/ }));
		expect(onLoadEarlier).toHaveBeenCalledTimes(1);

		// Escape closes popover
		fireEvent.keyDown(document, { key: "Escape" });
		expect(container.querySelector(".outline-day-popover")).toBeNull();

		// Reopen and close via outside pointerDown
		fireEvent.click(dayButtons[1]);
		expect(container.querySelector(".outline-day-popover")).toBeTruthy();
		fireEvent.pointerDown(document.body);
		expect(container.querySelector(".outline-day-popover")).toBeNull();
	});

	it("skips re-rendering and DOM queries while streaming assistant tokens in the same turn", () => {
		const nowYear = new Date().getFullYear();
		const user1: WebMessage = { role: "user", id: "u1", content: [{ type: "text", text: "第一轮问题" }], timestamp: localMs(nowYear, 12, 5, 10, 0) };
		const user2: WebMessage = { role: "user", id: "u2", content: [{ type: "text", text: "第二轮问题" }], timestamp: localMs(nowYear, 12, 6, 11, 0) };
		const turns: OutlineTurn[] = [
			{ key: "t0", userIndex: 0, assistantIndexes: [1], extraIndexes: [] },
			{ key: "t1", userIndex: 2, assistantIndexes: [3], extraIndexes: [] },
		];
		function StreamHarness({ assistantText }: { assistantText: string }) {
			const ref = useRef<HTMLDivElement>(null);
			const messages: WebMessage[] = [
				user1,
				{ role: "assistant", id: "a1", content: [{ type: "text", text: "完成" }], timestamp: localMs(nowYear, 12, 5, 10, 1) },
				user2,
				{ role: "assistant", id: "a2", content: [{ type: "text", text: assistantText }], timestamp: localMs(nowYear, 12, 6, 11, 1) },
			];
			const nextTurns = turns.map((t) => ({ ...t }));
			return (
				<div>
					<div ref={ref} data-testid="stream-log">
						<div data-turn-slot={0}><div data-role="user" data-message-id="u1" /></div>
						<div data-turn-slot={1}><div data-role="user" data-message-id="u2" /></div>
					</div>
					<OutlineRail scrollRef={ref} revision="4:0:1" messages={messages} turns={nextTurns} />
				</div>
			);
		}
		const { rerender } = render(<StreamHarness assistantText="hello" />);
		const log = screen.getByTestId("stream-log");
		const qsaSpy = vi.spyOn(log, "querySelectorAll");
		const addEventSpy = vi.spyOn(log, "addEventListener");

		rerender(<StreamHarness assistantText="hello world" />);
		rerender(<StreamHarness assistantText="hello world streaming..." />);

		expect(qsaSpy).not.toHaveBeenCalled();
		expect(addEventSpy).not.toHaveBeenCalled();
	});

	it("DOM fallback never lists bare timestamps and picks up content that loads later", async () => {
		const { container } = render(<DomFallbackHarness />);
		await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
		expect(container.querySelector(".outline-rail")).toBeNull();

		act(() => {
			for (const i of [1, 2, 3]) {
				screen.getByTestId(`bubble-${i}`).innerHTML = `<div class="md"><p>问题 ${i}</p></div>`;
			}
		});
		await waitFor(() => expect(container.querySelector(".outline-rail")).not.toBeNull());
		fireEvent.mouseEnter(container.querySelector(".outline-day-btn")!);
		const popover = container.querySelector(".outline-day-popover")!;
		expect(popover.textContent).toContain("问题 1");
		expect(popover.textContent).toContain("问题 3");
		expect(popover.textContent).not.toContain("16:49");
	});
});
