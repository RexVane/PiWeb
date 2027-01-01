// @vitest-environment jsdom
/**
 * 对话核心与流式渲染回归：
 * - model 事件带显示名，前端芯片不再退化成裸 model id；
 * - 新一轮开始（delta / status isStreaming=true）清掉上一轮残留的错误横幅；
 * - 「思考过程默认展开」界面偏好真正生效；
 * - 底部 96px 内轻微上滚脱离跟随时仍显示回底按钮。
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatWindow } from "@/components/ChatWindow";
import { foldPiWebEvent, type PiWebState } from "@/hooks/usePiWeb";
import { updateUiPref } from "@/lib/ui-prefs";
import type { WebMessage, WebSnapshot } from "@/lib/types";

afterEach(() => {
	cleanup();
	localStorage.clear();
});

const modelState = (model: WebSnapshot["model"]): PiWebState =>
	({ snapshot: { model } as unknown as WebSnapshot }) as unknown as PiWebState;

describe("model event display name", () => {
	it("prefers the event name, keeps the previous name for the same model, and falls back to the id for a new model", () => {
		const initial = modelState({ provider: "xai", id: "grok-4.7", name: "Grok 4.7" });
		const named = foldPiWebEvent(initial, { type: "model", provider: "xai", model: "grok-4.7", name: "Grok 4.7 Fast", ts: 1 });
		expect(named.snapshot?.model).toEqual({ provider: "xai", id: "grok-4.7", name: "Grok 4.7 Fast" });

		// 旧服务端不带 name：同模型沿用旧显示名，不能覆盖成裸 id
		const unnamedSame = foldPiWebEvent(named, { type: "model", provider: "xai", model: "grok-4.7", thinkingLevel: "high", ts: 2 });
		expect(unnamedSame.snapshot?.model).toEqual({ provider: "xai", id: "grok-4.7", name: "Grok 4.7 Fast" });

		// 换到另一个模型且事件没带 name：只能退回裸 id
		const unnamedSwitch = foldPiWebEvent(unnamedSame, { type: "model", provider: "openai", model: "gpt-6", ts: 3 });
		expect(unnamedSwitch.snapshot?.model).toEqual({ provider: "openai", id: "gpt-6", name: "gpt-6" });

		// 换模型且带了 name：用事件里的显示名
		const namedSwitch = foldPiWebEvent(unnamedSwitch, { type: "model", provider: "anthropic", model: "claude-5", name: "Claude 5", ts: 4 });
		expect(namedSwitch.snapshot?.model).toEqual({ provider: "anthropic", id: "claude-5", name: "Claude 5" });
	});
});

describe("clearing stale error banner when a new round starts", () => {
	const streamingState = () => ({
		snapshot: null,
		messages: [{ role: "assistant", streamId: "a", stopReason: "pending", content: [] }],
		tools: {},
		error: "上一轮的错误",
		retryNotice: "重试 1/5",
		compaction: null,
	}) as unknown as PiWebState;

	it("clears state.error on a new delta", () => {
		const next = foldPiWebEvent(streamingState(), { type: "delta", messageId: "a", kind: "text", contentIndex: 0, delta: "新内容", ts: 1 });
		expect(next.error).toBeNull();
		expect(next.retryNotice).toBeNull();
	});

	it("clears state.error when status switches to streaming", () => {
		const next = foldPiWebEvent(streamingState(), { type: "status", isStreaming: true, state: "running", ts: 2 });
		expect(next.error).toBeNull();
	});
});

describe("ChatWindow thinking default expansion", () => {
	const thinkingMessages = (): WebMessage[] => [
		{ role: "user", content: [{ type: "text", text: "check service" }], timestamp: 1_000 },
		{ role: "assistant", content: [{ type: "thinking", thinking: "Inspecting local TCP listeners on port 15721." }], timestamp: 2_000 },
	];

	it("keeps thinking collapsed by default and expands it when thinkingDefaultExpanded is enabled", () => {
		const collapsed = render(<ChatWindow messages={thinkingMessages()} tools={{}} isStreaming />);
		const collapsedBtn = screen.getByRole("button", { name: /正在思考下一步/ });
		expect(collapsedBtn.getAttribute("aria-expanded")).toBe("false");
		expect(collapsed.container.querySelector(".pw-think-full")).toBeNull();
		expect(collapsed.container.textContent).not.toContain("15721");
		cleanup();

		updateUiPref("thinkingDefaultExpanded", true);
		const expanded = render(<ChatWindow messages={thinkingMessages()} tools={{}} isStreaming />);
		const expandedBtn = screen.getByRole("button", { name: /正在思考下一步/ });
		expect(expandedBtn.getAttribute("aria-expanded")).toBe("true");
		expect(expanded.container.querySelector(".pw-think-full")?.textContent).toContain("Inspecting local TCP listeners on port 15721.");
	});
});

describe("ChatWindow scroll-to-bottom button", () => {
	const question = { role: "user", id: "u1", content: [{ type: "text", text: "问" }], timestamp: 1 } as unknown as WebMessage;
	const reply = (text: string) => ({ role: "assistant", id: "a1", content: [{ type: "text", text }], stopReason: "pending", timestamp: 2 }) as unknown as WebMessage;

	/** 内容 2000、视口 500：最底下 scrollTop = 1500 */
	function fakeScroller(node: HTMLElement) {
		let top = 0;
		Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => 2000 });
		Object.defineProperty(node, "clientHeight", { configurable: true, get: () => 500 });
		Object.defineProperty(node, "scrollTop", { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, 1500)); } });
		return {
			scrollTo(value: number) {
				top = value;
				fireEvent.scroll(node);
			},
		};
	}

	it("shows the button after detaching within 96px of the bottom and hides it again at the bottom", () => {
		render(<ChatWindow messages={[question, reply("第一句")]} tools={{}} isStreaming />);
		const scroller = fakeScroller(document.querySelector<HTMLElement>('[role="log"]')!);
		expect(screen.queryByTestId("scroll-to-bottom-wrap")).toBeNull();

		scroller.scrollTo(1500);
		expect(screen.queryByTestId("scroll-to-bottom-wrap")).toBeNull();

		// 只往上滑 5px：已松开贴底（stickToBottom=false），但离底仍在 96px 内，旧实现会静默藏掉按钮
		scroller.scrollTo(1495);
		expect(screen.getByTestId("scroll-to-bottom-wrap")).toBeTruthy();

		// 滚回底部：重新贴底，按钮收起
		scroller.scrollTo(1500);
		expect(screen.queryByTestId("scroll-to-bottom-wrap")).toBeNull();
	});
});
