// @vitest-environment jsdom
/**
 * 用户消息的原地编辑重发：复制图标右边多一个编辑按钮，点开后原地编辑，
 * 点「重新发送」把（本条消息 id, 新文本）交给上层——上层 navigate + prompt 让模型重新回答。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatWindow } from "@/components/ChatWindow";
import { MessageEditor } from "@/components/chat/MessageEditor";
import type { WebMessage } from "@/lib/types";

afterEach(cleanup);

const userMessage = {
	role: "user",
	id: "entry-1",
	content: [{ type: "text", text: "hello world" }],
	timestamp: 1,
} as unknown as WebMessage;

function renderWindow(onEditMessage?: (entryId: string, text: string) => void) {
	return render(
		<ChatWindow
			messages={[userMessage]}
			tools={{}}
			isStreaming={false}
			onEditMessage={onEditMessage}
		/>,
	);
}

describe("user message edit affordance", () => {
	it("takes a message back to the composer without submitting an edit or losing its image", () => {
		const image = { type: "image", mimeType: "image/png", data: "AA==" } as const;
		const message = { ...userMessage, content: [...userMessage.content, image], timestamp: Date.now() };
		const resend = vi.fn();
		const takeBack = vi.fn();
		const { container } = render(<ChatWindow messages={[message]} tools={{}} onReedit={takeBack} onEditMessage={resend} />);
		const actions = container.querySelector('[data-role="user"] .msg-actions')!;
		expect(actions.querySelector(".msg-clock")?.textContent).toBe("刚刚");
		expect(Array.from(actions.querySelectorAll("button"), node => node.getAttribute("aria-label"))).toEqual(["从这里重新编辑", "复制"]);
		expect(screen.getByRole("button", { name: "从这里重新编辑" }).getAttribute("title")).toBe("从这里重新编辑");
		fireEvent.click(screen.getByRole("button", { name: "从这里重新编辑" }));
		expect(takeBack).toHaveBeenCalledWith({ entryId: "entry-1", text: "hello world", images: [image] });
		expect(resend).not.toHaveBeenCalled();
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("keeps changes on failure, retries once and closes only after Pi accepts the prompt", async () => {
		const resend = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		const close = vi.fn();
		render(<MessageEditor source={{ text: "before", entryId: "u", images: [] }} docked onResend={resend} onClose={close} />);
		const input = screen.getByRole("textbox") as HTMLTextAreaElement;
		const send = screen.getByRole("button", { name: "重新发送" });
		fireEvent.change(input, { target: { value: "after" } });
		fireEvent.click(send);
		fireEvent.click(send);
		await screen.findByRole("alert");
		expect(input.value).toBe("after");
		expect(resend).toHaveBeenCalledTimes(1);
		expect(close).not.toHaveBeenCalled();
		fireEvent.click(send);
		await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
		expect(resend).toHaveBeenLastCalledWith("u", "after");
	});

	it("cancels a docked edit on Escape and ignores IME confirmation", () => {
		const resend = vi.fn();
		const close = vi.fn();
		render(<MessageEditor source={{ text: "before", entryId: "u", images: [] }} docked onResend={resend} onClose={close} />);
		const input = screen.getByRole("textbox");
		fireEvent.compositionStart(input);
		fireEvent.keyDown(input, { key: "Enter" });
		fireEvent.compositionEnd(input);
		fireEvent.keyDown(input, { key: "Escape" });
		expect(close).toHaveBeenCalledTimes(1);
		expect(resend).not.toHaveBeenCalled();
	});

	it("offers edit next to copy and resends the edited text", () => {
		const onEdit = vi.fn();
		renderWindow(onEdit);

		const editButton = screen.getByRole("button", { name: "编辑这条消息" });
		fireEvent.click(editButton);

		const editor = screen.getByRole("textbox", { name: "编辑这条消息" }) as HTMLTextAreaElement;
		expect(editor.value).toBe("hello world");
		fireEvent.change(editor, { target: { value: "hello edited" } });
		fireEvent.click(screen.getByRole("button", { name: "重新发送" }));

		expect(onEdit).toHaveBeenCalledTimes(1);
		expect(onEdit).toHaveBeenCalledWith("entry-1", "hello edited");
	});

	it("allows resending the unchanged text from the taken-back editor", () => {
		// 「取回编辑」的语义是把消息收回来重发：内容没变也可能是想在同一位置重跑一遍，
		// 所以未修改不再禁用按钮，点下去照常把原文交回上层。
		const onEdit = vi.fn();
		renderWindow(onEdit);
		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));

		const resend = screen.getByRole("button", { name: "重新发送" }) as HTMLButtonElement;
		expect(resend.disabled).toBe(false);
		fireEvent.click(resend);
		expect(onEdit).toHaveBeenCalledWith("entry-1", "hello world");
	});

	it("keeps the resend button disabled while the draft is empty", () => {
		const onEdit = vi.fn();
		renderWindow(onEdit);
		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
		fireEvent.change(screen.getByRole("textbox", { name: "编辑这条消息" }), { target: { value: "   " } });
		expect((screen.getByRole("button", { name: "重新发送" }) as HTMLButtonElement).disabled).toBe(true);
		expect(onEdit).not.toHaveBeenCalled();
	});

	it("cancel returns to the plain bubble without notifying the parent", () => {
		const onEdit = vi.fn();
		renderWindow(onEdit);
		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
		fireEvent.change(screen.getByRole("textbox", { name: "编辑这条消息" }), { target: { value: "changed" } });
		fireEvent.click(screen.getByRole("button", { name: "取消" }));
		expect(screen.queryByRole("textbox", { name: "编辑这条消息" })).toBeNull();
		expect(onEdit).not.toHaveBeenCalled();
	});

	it("keeps showing the attached images while editing", () => {
		// 编辑只改文字，图片由服务端从原消息带进重发；编辑框里图不能消失，否则看着像被丢了
		const withImage = {
			...userMessage,
			content: [{ type: "text", text: "看图" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
		} as unknown as WebMessage;
		const { container } = render(<ChatWindow messages={[withImage]} tools={{}} isStreaming={false} onEditMessage={vi.fn()} />);
		const imageCount = () => container.querySelectorAll('[data-role="user"] img[src^="data:image/png"]').length;
		expect(imageCount()).toBe(1);
		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
		expect(screen.getByRole("textbox", { name: "编辑这条消息" })).toBeTruthy();
		expect(imageCount()).toBe(1);
	});

	it("does not offer editing when the host has no handler", () => {
		renderWindow(undefined);
		expect(screen.queryByRole("button", { name: "编辑这条消息" })).toBeNull();
	});

	it("ignores Enter and Escape while IME composition is active", () => {
		const onEdit = vi.fn();
		renderWindow(onEdit);
		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
		const editor = screen.getByRole("textbox", { name: "编辑这条消息" }) as HTMLTextAreaElement;

		fireEvent.compositionStart(editor);
		fireEvent.keyDown(editor, { key: "Enter", isComposing: true });
		fireEvent.keyDown(editor, { key: "Escape", isComposing: true });
		expect(onEdit).not.toHaveBeenCalled();
		expect(screen.getByRole("textbox", { name: "编辑这条消息" })).toBeTruthy();

		fireEvent.compositionEnd(editor);
		fireEvent.keyDown(editor, { key: "Enter" });
		expect(onEdit).toHaveBeenCalledTimes(1);
		expect(onEdit).toHaveBeenCalledWith("entry-1", "hello world");
	});

	it("shows clock, copy (image clipboard) and edit for standalone image messages without an empty bubble, and allows adding text or resending image-only", async () => {
		const onEdit = vi.fn();
		const writeClipboard = vi.fn(async () => undefined);
		class MockClipboardItem {
			readonly items: Record<string, unknown>;
			constructor(items: Record<string, unknown>) { this.items = items; }
		}
		vi.stubGlobal("ClipboardItem", MockClipboardItem);
		Object.defineProperty(navigator, "clipboard", {
			value: { write: writeClipboard },
			configurable: true,
		});

		try {
			const imageOnly = {
				role: "user",
				id: "entry-img-only",
				content: [
					{ type: "text", text: "" },
					{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
				],
				timestamp: 1_700_000_000_000,
			} as unknown as WebMessage;
			const { container } = render(<ChatWindow messages={[imageOnly]} tools={{}} isStreaming={false} onEditMessage={onEdit} />);

			expect(container.querySelector('[data-role="user"] .msg-user-bubble')).toBeNull();
			expect(container.querySelector('[data-role="user"] .msg-clock')?.textContent?.trim()).toBeTruthy();

			const copyButton = screen.getByRole("button", { name: "复制" });
			fireEvent.click(copyButton);
			await waitFor(() => expect(writeClipboard).toHaveBeenCalledTimes(1));

			const editButton = screen.getByRole("button", { name: "编辑这条消息" });
			fireEvent.click(editButton);

			const editor = screen.getByRole("textbox", { name: "编辑这条消息" }) as HTMLTextAreaElement;
			expect(editor.value).toBe("");
			expect(editor.placeholder).toBe("给 pi 发消息…");

			// 不补文字也可直接重发（原地重跑该图片回合）
			const resend = screen.getByRole("button", { name: "重新发送" }) as HTMLButtonElement;
			expect(resend.disabled).toBe(false);
			fireEvent.click(resend);
			expect(onEdit).toHaveBeenCalledWith("entry-img-only", "");

			// 再次编辑并补充说明文字
			fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
			fireEvent.change(screen.getByRole("textbox", { name: "编辑这条消息" }), { target: { value: "帮我看看这张图" } });
			fireEvent.click(screen.getByRole("button", { name: "重新发送" }));
			expect(onEdit).toHaveBeenLastCalledWith("entry-img-only", "帮我看看这张图");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("allows clearing text on a text-plus-image message to resend as image-only", () => {
		const onEdit = vi.fn();
		const withImage = {
			...userMessage,
			id: "entry-text-img",
			content: [{ type: "text", text: "看图" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
		} as unknown as WebMessage;
		render(<ChatWindow messages={[withImage]} tools={{}} isStreaming={false} onEditMessage={onEdit} />);

		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
		fireEvent.change(screen.getByRole("textbox", { name: "编辑这条消息" }), { target: { value: "   " } });
		const resend = screen.getByRole("button", { name: "重新发送" }) as HTMLButtonElement;
		expect(resend.disabled).toBe(false);
		fireEvent.click(resend);
		expect(onEdit).toHaveBeenCalledWith("entry-text-img", "");
	});

	it("offers edit on skill-plus-image turns using the restored /skill command instead of raw skill XML", () => {
		const onEdit = vi.fn();
		const skillWithImage = {
			role: "user",
			id: "entry-skill-img",
			content: [
				{ type: "text", text: '<skill name="vision-check" location="/tmp/vision-check/SKILL.md">\n# Vision Check\nFull skill body\n</skill>\n\n检查截图布局' },
				{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
			],
			timestamp: 1,
		} as unknown as WebMessage;
		const { container } = render(<ChatWindow messages={[skillWithImage]} tools={{}} isStreaming={false} onEditMessage={onEdit} />);

		// 不渲染展开后的 SKILL.md 用户文字气泡，但保留图片、复制与编辑按钮
		expect(container.querySelector('[data-role="user"] .msg-user-bubble')).toBeNull();
		expect(screen.getByRole("button", { name: "复制" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "编辑这条消息" }));
		const editor = screen.getByRole("textbox", { name: "编辑这条消息" }) as HTMLTextAreaElement;
		expect(editor.value).toBe("/skill:vision-check 检查截图布局");
		fireEvent.change(editor, { target: { value: "/skill:vision-check 重点看右上角" } });
		fireEvent.click(screen.getByRole("button", { name: "重新发送" }));
		expect(onEdit).toHaveBeenCalledWith("entry-skill-img", "/skill:vision-check 重点看右上角");
	});

	it("shows copy, fork, clock and turn metadata pill on image-only or timestamp-less assistant final answers", () => {
		const onFork = vi.fn();
		const assistantImageOnly: WebMessage = {
			role: "assistant",
			id: "entry-a-img",
			content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
			stopReason: "stop",
			provider: "google",
			model: "gemini-image",
			usage: { input: 120, output: 80, cacheRead: 0, cacheWrite: 0 },
			timestamp: 1_700_000_005_000,
		};
		const { container } = render(
			<ChatWindow
				messages={[assistantImageOnly]}
				tools={{}}
				isStreaming={false}
				onFork={onFork}
			/>,
		);

		const assistant = container.querySelector('[data-role="assistant"]');
		expect(assistant).not.toBeNull();
		expect(screen.getByRole("button", { name: "复制" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "在新对话中分支" })).toBeTruthy();
		expect(assistant?.querySelector(".msg-clock")?.textContent?.trim()).toBeTruthy();

		const metaBtn = container.querySelector<HTMLButtonElement>('button[title="本回合用量"]');
		expect(metaBtn).not.toBeNull();
		expect(metaBtn?.textContent).toContain("200 tok");
		fireEvent.click(metaBtn!);
		const dialog = screen.getByRole("dialog", { name: "本回合用量" });
		expect(dialog.textContent).toContain("google/gemini-image");
	});
});
