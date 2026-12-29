// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@/i18n";
import { SessionTitleMenu } from "@/components/SessionTitleMenu";
import { copyText } from "@/lib/clipboard";

vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function setup(options: { pinned?: boolean; archived?: boolean; running?: boolean; cwd?: string } = {}) {
	const args = {
		title: "布局调整", path: "/sessions/local.jsonl", project: "PiWeb", cwd: "/app/PiWeb",
		model: { id: "fixture", provider: "local", name: "Example model" },
		pinned: false, archived: false, running: false, ...options,
		onRename: vi.fn(async () => {}), onTogglePin: vi.fn(async () => {}), onFork: vi.fn(async () => {}),
		onTerminal: vi.fn(), onExport: vi.fn(), onStop: vi.fn(async () => {}), onLeave: vi.fn(),
		onToggleArchive: vi.fn(async () => {}), onDelete: vi.fn(async () => {}),
	};
	render(<I18nProvider initialLang="zh"><SessionTitleMenu {...args} /></I18nProvider>);
	const trigger = screen.getByRole("button", { name: "会话操作 · 布局调整" });
	return { args, trigger, open: () => fireEvent.click(trigger) };
}

describe("current session title actions", () => {
	it("shows the current project/model and closes on Escape or an outside press", () => {
		const { trigger, open } = setup();
		open();
		expect(screen.getByRole("menu").textContent).toContain("Example modellocal · PiWeb");
		expect(screen.queryByText("停止")).toBeNull();
		expect(document.activeElement?.textContent).toBe("重命名");
		fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
		expect(document.activeElement?.textContent).toBe("删除会话");
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(screen.queryByRole("menu")).toBeNull();
		expect(document.activeElement).toBe(trigger);
		open();
		fireEvent.pointerDown(document.body);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	});

	it("renames through the shared modal and never deletes before confirmation", async () => {
		const { args, open } = setup();
		open();
		fireEvent.click(screen.getByText("重命名"));
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "  新名称  " } });
		await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
		expect(args.onRename).toHaveBeenCalledExactlyOnceWith(args.path, "新名称");
		open();
		fireEvent.click(screen.getByText("删除会话"));
		const dialog = screen.getByRole("dialog");
		expect(dialog.textContent).toContain("系统回收站");
		expect(args.onDelete).not.toHaveBeenCalled();
		fireEvent.click(within(dialog).getByText("取消"));
		expect(args.onDelete).not.toHaveBeenCalled();
	});

	it("dispatches each action to this session, keeping stop and leave independent", async () => {
		const { args, open } = setup({ pinned: true, running: true });
		for (const label of ["取消置顶", "在新对话中分支", "打开终端查看", "复制会话路径", "下载本会话日志", "归档会话", "离开会话"]) {
			open();
			await act(async () => fireEvent.click(screen.getByText(label)));
		}
		expect(args.onTogglePin).toHaveBeenCalledExactlyOnceWith(args.path);
		expect(args.onFork).toHaveBeenCalledExactlyOnceWith(args.path, args.cwd);
		expect(args.onTerminal).toHaveBeenCalledExactlyOnceWith();
		expect(copyText).toHaveBeenCalledExactlyOnceWith(args.path);
		expect(args.onExport).toHaveBeenCalledExactlyOnceWith(args.path);
		expect(args.onToggleArchive).toHaveBeenCalledExactlyOnceWith(args.path);
		expect(args.onLeave).toHaveBeenCalledOnce();
		expect(args.onStop).not.toHaveBeenCalled();
		open();
		await act(async () => fireEvent.click(screen.getByText("停止")));
		expect(args.onStop).toHaveBeenCalledOnce();
	});

	it("offers restore on archived sessions and omits terminal without a workspace", () => {
		const { open } = setup({ archived: true, cwd: "" });
		open();
		expect(screen.getByText("取消归档")).toBeTruthy();
		expect(screen.queryByText("置顶会话")).toBeNull();
		expect(screen.queryByText("打开终端查看")).toBeNull();
	});
});
