// @vitest-environment jsdom
/** 输入区精修（Esc 二次确认 / 队列清空回填 / 流式竞态兜底 / 命令保草稿 / stale 队列退出）与流式思考体验回归 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatInput, type SlashCommand } from "@/components/ChatInput";
import { ChatWindow } from "@/components/ChatWindow";
import { updateUiPref } from "@/lib/ui-prefs";
import { setEnterBehavior } from "@/lib/enter-behavior";
import type { ToolCardState } from "@/hooks/usePiWeb";
import type { WebMessage, WebQueue } from "@/lib/types";

beforeAll(async () => {
	await import("@/components/MarkdownBlock");
}, 20_000);

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	localStorage.clear();
});

const MODEL = { provider: "test", id: "test-model", name: "Test Model" };
const BUILTIN: SlashCommand[] = [{ name: "compact", desc: "压缩上下文", kind: "builtin" }];

function inputProps(overrides: Record<string, unknown> = {}) {
	return {
		isStreaming: false,
		model: MODEL,
		contextPercent: null,
		contextTokens: null,
		contextWindow: null,
		thinkingLevels: [],
		models: [],
		providerNames: {},
		authByProvider: {},
		queue: { steering: [], followUp: [] } as WebQueue,
		onSend: vi.fn(async () => ({ success: true })),
		onSteer: vi.fn(async () => ({ success: true })),
		onFollowUp: vi.fn(async () => ({ success: true })),
		onAbort: vi.fn(async () => ({ success: true, data: { steering: [], followUp: [] } })),
		onSelectModel: vi.fn(),
		onSelectLevel: vi.fn(),
		...overrides,
	};
}

const getComposer = () => screen.getByPlaceholderText(/输入|发送|排队|插话|Type|message/i) as HTMLTextAreaElement;
const getTextareaByRole = () => {
	const boxes = screen.getAllByRole("textbox") as HTMLTextAreaElement[];
	const main = boxes.find((el) => !el.getAttribute("aria-label")?.includes("编辑")) ?? boxes[0];
	return main!;
};

describe("Esc stop confirmation (escConfirmStop)", () => {
	it("stops immediately on a single Esc when escConfirmStop is false", () => {
		const onAbort = vi.fn(async () => ({ success: true, data: { steering: [], followUp: [] } }));
		render(<ChatInput {...inputProps({ isStreaming: true, onAbort })} />);
		fireEvent.keyDown(getTextareaByRole(), { key: "Escape" });
		expect(onAbort).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("esc-confirm-hint")).toBeNull();
	});

	it("requires a second Esc within 2500ms when escConfirmStop is true, and auto-resets on timeout", () => {
		vi.useFakeTimers();
		updateUiPref("escConfirmStop", true);
		const onAbort = vi.fn(async () => ({ success: true, data: { steering: [], followUp: [] } }));
		render(<ChatInput {...inputProps({ isStreaming: true, onAbort })} />);
		const ta = getTextareaByRole();

		fireEvent.keyDown(ta, { key: "Escape" });
		expect(onAbort).not.toHaveBeenCalled();
		expect(screen.getByTestId("esc-confirm-hint").textContent).toContain("再按一次 Esc");

		// 超时后提示自动消失，下一次 Esc 重新进入第一次确认
		act(() => { vi.advanceTimersByTime(2600); });
		expect(screen.queryByTestId("esc-confirm-hint")).toBeNull();
		fireEvent.keyDown(ta, { key: "Escape" });
		expect(onAbort).not.toHaveBeenCalled();
		expect(screen.getByTestId("esc-confirm-hint")).toBeTruthy();

		fireEvent.keyDown(ta, { key: "Escape" });
		expect(onAbort).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("esc-confirm-hint")).toBeNull();
	});

	it("clears the armed state when streaming ends or stop button is clicked", () => {
		updateUiPref("escConfirmStop", true);
		const onAbort = vi.fn(async () => ({ success: true, data: { steering: [], followUp: [] } }));
		const props = inputProps({ isStreaming: true, onAbort });
		const { rerender } = render(<ChatInput {...props} />);
		fireEvent.keyDown(getTextareaByRole(), { key: "Escape" });
		expect(screen.getByTestId("esc-confirm-hint")).toBeTruthy();

		rerender(<ChatInput {...props} isStreaming={false} />);
		expect(screen.queryByTestId("esc-confirm-hint")).toBeNull();

		rerender(<ChatInput {...props} isStreaming />);
		fireEvent.keyDown(getTextareaByRole(), { key: "Escape" });
		expect(screen.getByTestId("esc-confirm-hint")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		expect(onAbort).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("esc-confirm-hint")).toBeNull();
	});
});

describe("Queue clear and stale edit draft safety", () => {
	it("restores cleared queue text and images into the composer draft on trash click", async () => {
		const image = { type: "image" as const, data: "YQ==", mimeType: "image/png" };
		const onClearQueue = vi.fn(async () => ({
			success: true,
			data: { steering: ["插话内容"], followUp: ["排队内容"], images: [image] },
		}));
		render(<ChatInput {...inputProps({
			queue: { steering: ["插话内容"], followUp: ["排队内容"] },
			onClearQueue,
		})} />);
		const ta = getTextareaByRole();
		fireEvent.change(ta, { target: { value: "保留的草稿" } });
		fireEvent.click(screen.getByRole("button", { name: "丢弃" }));
		await waitFor(() => expect(ta.value).toBe("插话内容\n\n排队内容\n\n保留的草稿"));
		expect(onClearQueue).toHaveBeenCalledTimes(1);
		expect(document.querySelectorAll('img[src^="data:image/png"]')).toHaveLength(1);
	});

	it("offers one-click restore to draft when the edited queue item becomes stale", async () => {
		const token = (n: number) => String(n).padStart(64, "0");
		const queue: WebQueue = { steering: ["原消息"], followUp: [], editTokens: { steering: [token(1)], followUp: [] } };
		const onEditQueue = vi.fn(async () => ({ success: true }));
		const props = inputProps({ queue, onEditQueue });
		const { rerender } = render(<ChatInput {...props} />);
		fireEvent.click(screen.getByRole("button", { name: "编辑待发消息" }));
		const editor = screen.getByRole("textbox", { name: "编辑待发消息" }) as HTMLTextAreaElement;
		fireEvent.change(editor, { target: { value: "我改了一半的新内容" } });

		rerender(<ChatInput {...props} queue={{ steering: [], followUp: [], editTokens: { steering: [], followUp: [] } }} />);
		expect((screen.getByRole("button", { name: "确认修改" }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByTestId("queue-stale-restore"));

		expect(screen.queryByTestId("queue-inline-editor")).toBeNull();
		expect(onEditQueue).not.toHaveBeenCalled();
		expect(getTextareaByRole().value).toContain("我改了一半的新内容");
	});
});

describe("Streaming / idle race fallback and localized composer errors", () => {
	it("falls back to onSend when steer fails because streaming just finished", async () => {
		const onSteer = vi.fn(async () => ({ success: false, error: "session is not accepting queued messages", errorCode: "SESSION_NOT_STREAMING" }));
		const onSend = vi.fn(async () => ({ success: true }));
		render(<ChatInput {...inputProps({ isStreaming: true, onSteer, onSend })} />);
		const ta = getTextareaByRole();
		fireEvent.change(ta, { target: { value: "刚结束时的消息" } });
		fireEvent.keyDown(ta, { key: "Enter" });
		await waitFor(() => expect(onSend).toHaveBeenCalledWith("刚结束时的消息", []));
		await waitFor(() => expect(ta.value).toBe(""));
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("falls back from onSend to steer (default) or followUp (queue behavior) on SESSION_BUSY", async () => {
		const onSend = vi.fn(async () => ({ success: false, error: "session is busy; choose steer or followUp", errorCode: "SESSION_BUSY" }));
		const onSteer = vi.fn(async () => ({ success: true }));
		const onFollowUp = vi.fn(async () => ({ success: true }));
		const { unmount } = render(<ChatInput {...inputProps({ onSend, onSteer, onFollowUp })} />);
		let ta = getTextareaByRole();
		fireEvent.change(ta, { target: { value: "刚进入流式的插话" } });
		fireEvent.keyDown(ta, { key: "Enter" });
		await waitFor(() => expect(onSteer).toHaveBeenCalledWith("刚进入流式的插话", []));
		await waitFor(() => expect(ta.value).toBe(""));
		expect(onFollowUp).not.toHaveBeenCalled();
		unmount();

		setEnterBehavior("queue");
		try {
			render(<ChatInput {...inputProps({ onSend: vi.fn(async () => ({ success: false, errorCode: "SESSION_BUSY", error: "session is busy; choose steer or followUp" })), onSteer, onFollowUp })} />);
			ta = getTextareaByRole();
			fireEvent.change(ta, { target: { value: "按排队回退" } });
			fireEvent.keyDown(ta, { key: "Enter" });
			await waitFor(() => expect(onFollowUp).toHaveBeenCalledWith("按排队回退", []));
			await waitFor(() => expect(ta.value).toBe(""));
		} finally {
			setEnterBehavior("steer");
		}
	});

	it.each([
		["empty prompt", "EMPTY_PROMPT", "消息内容不能为空"],
		["prompt acceptance pending", "PROMPT_ACCEPTANCE_PENDING", "上一条消息正在发送，请稍候"],
		["session is disposed", "SESSION_DISPOSED", "当前会话已关闭，请重新打开会话后再试"],
	])("localizes internal error %s into user-facing copy", async (error, errorCode, expected) => {
		const onSend = vi.fn(async () => ({ success: false, error, errorCode }));
		render(<ChatInput {...inputProps({ onSend })} />);
		const ta = getTextareaByRole();
		fireEvent.change(ta, { target: { value: "测试文案" } });
		fireEvent.keyDown(ta, { key: "Enter" });
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(expected));
		expect(ta.value).toBe("测试文案");
	});

	it("shows localized busy message when the SESSION_BUSY fallback also fails", async () => {
		const failure = { success: false, error: "session is busy", errorCode: "SESSION_BUSY" };
		const onSend = vi.fn(async () => failure);
		const onSteer = vi.fn(async () => failure);
		render(<ChatInput {...inputProps({ onSend, onSteer })} />);
		const ta = getTextareaByRole();
		fireEvent.change(ta, { target: { value: "回退也失败" } });
		fireEvent.keyDown(ta, { key: "Enter" });
		await waitFor(() => expect(onSteer).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("当前会话正忙，请稍后再发送"));
		expect(ta.value).toBe("回退也失败");
	});
});

describe("Builtin slash command draft preservation", () => {
	it("keeps the original draft when onCommand returns success: false, and clears it on success", async () => {
		const onCommand = vi
			.fn()
			.mockResolvedValueOnce({ success: false, error: "当前没有会话可压缩" })
			.mockResolvedValueOnce({ success: true });
		render(<ChatInput {...inputProps({ commands: BUILTIN, onCommand })} />);
		const ta = getTextareaByRole();

		fireEvent.change(ta, { target: { value: "/compact keep arg" } });
		await act(async () => {
			fireEvent.keyDown(ta, { key: "Enter" });
			await Promise.resolve();
		});
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("当前没有会话可压缩"));
		expect(ta.value).toBe("/compact keep arg");

		fireEvent.keyDown(ta, { key: "Escape" }); // 关掉可能弹出的补全菜单（不影响草稿）
		fireEvent.change(ta, { target: { value: "/compact" } });
		await act(async () => {
			fireEvent.keyDown(ta, { key: "Enter" });
			await Promise.resolve();
		});
		await waitFor(() => expect(ta.value).toBe(""));
		expect(onCommand).toHaveBeenCalledTimes(2);
	});
});

describe("Streaming thinking and WorkingStep polish", () => {
	const user = (ts = Date.now() - 2000): WebMessage => ({ role: "user", content: [{ type: "text", text: "查一下服务" }], timestamp: ts });
	const assistantThinking = (overrides: Partial<WebMessage> = {}): WebMessage => ({
		role: "assistant",
		content: [{ type: "thinking", thinking: "Inspecting local TCP listeners on port 15721." }],
		timestamp: Date.now() - 1000,
		...overrides,
	});

	it("auto-expands live thinking with stopReason pending, folds smoothly on finish, and respects manual toggle", () => {
		const { container, rerender } = render(<ChatWindow messages={[user(), assistantThinking({ stopReason: "pending" })]} tools={{}} isStreaming />);
		const thinkBtn = screen.getByRole("button", { name: /正在思考下一步/ });
		expect(thinkBtn.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelector(".pw-think-full")?.textContent).toContain("15721");
		expect(thinkBtn.querySelector(".pw-disclosure")).not.toBeNull();

		// 思考结束：自动收起，思考完成文案替换 shimmer，shimmer 消失
		rerender(<ChatWindow messages={[user(), assistantThinking({ stopReason: "stop", durationMs: 3200 })]} tools={{}} isStreaming />);
		expect(screen.getByRole("button", { name: /思考/ }).getAttribute("aria-expanded")).toBe("false");
		expect(container.querySelector(".pw-think-full")).toBeNull();

		// 下一条思考开始，用户手动收起后不再强制展开
		rerender(<ChatWindow messages={[user(), assistantThinking({ stopReason: "toolUse" }), assistantThinking({ id: "a2", content: [{ type: "thinking", thinking: "Second round thinking." }], stopReason: "pending" })]} tools={{}} isStreaming />);
		const liveBtns = screen.getAllByRole("button", { name: /正在思考下一步/ });
		expect(liveBtns.at(-1)!.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(liveBtns.at(-1)!);
		expect(liveBtns.at(-1)!.getAttribute("aria-expanded")).toBe("false");
		rerender(<ChatWindow messages={[user(), assistantThinking({ stopReason: "toolUse" }), assistantThinking({ id: "a2", content: [{ type: "thinking", thinking: "Second round thinking, more tokens." }], stopReason: "pending" })]} tools={{}} isStreaming />);
		expect(screen.getAllByRole("button", { name: /正在思考下一步/ }).at(-1)!.getAttribute("aria-expanded")).toBe("false");
	});

	it("does not shimmer thinking blocks when stopReason is already terminal", () => {
		const { container } = render(
			<ChatWindow
				messages={[user(), assistantThinking({ stopReason: "stop", content: [{ type: "thinking", thinking: "Done thinking." }, { type: "text", text: "回答正文" }] })]}
				tools={{}}
				isStreaming
			/>,
		);
		expect(container.querySelector('.pw-step[data-kind="think"][data-tone="live"]')).toBeNull();
	});

	it("shows WorkingStep while thinking or running tools, and hides it once visible prose streams", async () => {
		const now = Date.now();
		const base = [
			user(now - 5000),
			{ role: "assistant", content: [{ type: "thinking", thinking: "Plan steps" }], timestamp: now - 4000, stopReason: "pending" } as WebMessage,
		];
		const { container, rerender } = render(<ChatWindow messages={base} tools={{}} isStreaming />);
		expect(container.querySelector('.pw-step[data-kind="work"]')).not.toBeNull();

		// 正文输出中且无未完成工具：不再挂底部 WorkingStep
		const withText = [
			base[0]!,
			{ role: "assistant", content: [{ type: "thinking", thinking: "Plan steps" }, { type: "text", text: "正在给出结论" }], timestamp: now - 3000, stopReason: "pending" } as WebMessage,
		];
		rerender(<ChatWindow messages={withText} tools={{}} isStreaming />);
		expect(await screen.findByText("正在给出结论")).toBeTruthy();
		expect(container.querySelector('.pw-step[data-kind="work"]')).toBeNull();

		// 正文后又发起运行中的工具：WorkingStep 回来
		const withRunningTool: WebMessage[] = [
			withText[0]!,
			{
				role: "assistant",
				content: [{ type: "text", text: "先查一下文件" }, { type: "toolCall", id: "t-run", name: "bash", arguments: { command: "ls" } }],
				timestamp: now - 1000,
				stopReason: "pending",
			},
		];
		const tools: Record<string, ToolCardState> = {
			"t-run": { name: "bash", args: { command: "ls" }, state: "running", startedAt: now - 1000 },
		};
		rerender(<ChatWindow messages={withRunningTool} tools={tools} isStreaming />);
		expect(container.querySelector('.pw-step[data-kind="work"]')).not.toBeNull();
	});
});
