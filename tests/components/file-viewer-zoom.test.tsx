// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FileViewer } from "@/components/FileViewer";
import type { GrowthApi } from "@/hooks/useGrowth";
import type { ViewerState } from "@/hooks/useFileViewer";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
});

function stubGrowth(overrides: Partial<GrowthApi> = {}): GrowthApi {
	return {
		tree: {
			path: "",
			name: "",
			kind: "dir",
			children: [{ path: "app.ts", name: "app.ts", kind: "file" }],
			counts: { added: 0, modified: 0, deleted: 0, renamed: 0, pending: 0 },
		},
		expanded: new Set(),
		fresh: new Set(),
		filePaths: ["app.ts"],
		changes: [],
		rounds: [],
		selected: null,
		range: null,
		loading: false,
		available: true,
		error: null,
		scope: "round",
		revealPath: vi.fn(),
		toggleDir: vi.fn(),
		expandAll: vi.fn(),
		collapseAll: vi.fn(),
		expandLazy: vi.fn(async () => {}),
		selectLatest: vi.fn(),
		select: vi.fn(),
		prev: vi.fn(),
		next: vi.fn(),
		setScope: vi.fn(),
		refresh: vi.fn(async () => {}),
		recordNow: vi.fn(async () => null),
		...overrides,
	};
}

const callbacks = () => ({
	onClose: vi.fn(),
	onSelectTab: vi.fn(),
	onCloseTab: vi.fn(),
	onOpen: vi.fn(),
});

describe("FileViewer standalone zoom shortcuts and controls", () => {
	it("intercepts Cmd/Ctrl zoom shortcuts inside FileViewer so the browser is not zoomed, and scales code view", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ success: true, data: { content: "const x = 1;\nconst y = 2;", binary: false, truncated: false } }),
		})));
		render(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-zoom-code"
				state={{ open: true, tabs: [{ path: "app.ts", lazy: true }], active: "app.ts" }}
				{...callbacks()}
			/>,
		);

		const codeContainer = await screen.findByTestId("viewer-code");
		const zoomValue = screen.getByTestId("viewer-zoom-value");
		const resetBtn = screen.getByTestId("viewer-zoom-reset") as HTMLButtonElement;
		expect(zoomValue.textContent).toBe("100%");
		expect(resetBtn.textContent).toBe("重置");
		expect(resetBtn.disabled).toBe(true);
		expect(codeContainer.style.fontSize).toBe("12px");
		expect(codeContainer.style.lineHeight).toBe("20px");

		// Cmd+= zooms in and cancels browser default
		const zoomInEvent = new KeyboardEvent("keydown", { key: "=", code: "Equal", metaKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(zoomInEvent); });
		expect(zoomInEvent.defaultPrevented).toBe(true);
		expect(zoomValue.textContent).toBe("110%");
		expect(resetBtn.disabled).toBe(false);
		expect(codeContainer.style.fontSize).toBe("13.2px");
		expect(codeContainer.style.lineHeight).toBe("22px");

		// Ctrl+Shift++ and NumpadAdd zoom in further
		const plusEvent = new KeyboardEvent("keydown", { key: "+", code: "Equal", shiftKey: true, ctrlKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(plusEvent); });
		expect(plusEvent.defaultPrevented).toBe(true);
		expect(zoomValue.textContent).toBe("120%");

		const numpadAdd = new KeyboardEvent("keydown", { key: "+", code: "NumpadAdd", ctrlKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(numpadAdd); });
		expect(numpadAdd.defaultPrevented).toBe(true);
		expect(zoomValue.textContent).toBe("130%");

		// Cmd+- zooms out
		const zoomOutEvent = new KeyboardEvent("keydown", { key: "-", code: "Minus", metaKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(zoomOutEvent); });
		expect(zoomOutEvent.defaultPrevented).toBe(true);
		expect(zoomValue.textContent).toBe("120%");

		// AltGr (ctrl+alt) must NOT be treated as zoom shortcut
		const altGrEvent = new KeyboardEvent("keydown", { key: "=", code: "Equal", ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(altGrEvent); });
		expect(altGrEvent.defaultPrevented).toBe(false);
		expect(zoomValue.textContent).toBe("120%");

		// Normal copy shortcut must NOT be prevented
		const copyEvent = new KeyboardEvent("keydown", { key: "c", metaKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(copyEvent); });
		expect(copyEvent.defaultPrevented).toBe(false);

		// Cmd+0 resets to 100%
		const resetEvent = new KeyboardEvent("keydown", { key: "0", code: "Digit0", metaKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(resetEvent); });
		expect(resetEvent.defaultPrevented).toBe(true);
		expect(zoomValue.textContent).toBe("100%");
		expect(resetBtn.disabled).toBe(true);
		expect(codeContainer.style.fontSize).toBe("12px");
		expect(codeContainer.style.lineHeight).toBe("20px");

		// Clicking explicit reset button returns from zoomed state to 100%
		fireEvent.click(screen.getByTestId("viewer-zoom-in"));
		expect(zoomValue.textContent).toBe("110%");
		expect(resetBtn.disabled).toBe(false);
		fireEvent.click(resetBtn);
		expect(zoomValue.textContent).toBe("100%");
		expect(resetBtn.disabled).toBe(true);
	});

	it("still prevents browser zoom at min/max bounds and intercepts Ctrl/Cmd+wheel", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ success: true, data: { content: "hello", binary: false, truncated: false } }),
		})));
		render(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-zoom-bounds"
				state={{ open: true, tabs: [{ path: "a.txt", lazy: true }], active: "a.txt" }}
				{...callbacks()}
			/>,
		);
		const codeContainer = await screen.findByTestId("viewer-code");
		const zoomValue = screen.getByTestId("viewer-zoom-value");

		// Zoom down to 50% min
		for (let i = 0; i < 7; i += 1) {
			const e = new KeyboardEvent("keydown", { key: "-", metaKey: true, bubbles: true, cancelable: true });
			act(() => { document.activeElement!.dispatchEvent(e); });
			expect(e.defaultPrevented).toBe(true);
		}
		expect(zoomValue.textContent).toBe("50%");
		expect((screen.getByTestId("viewer-zoom-out") as HTMLButtonElement).disabled).toBe(true);

		// Ctrl+Wheel zooms in and prevents browser page zoom
		const pinchIn = new WheelEvent("wheel", { deltaY: -40, ctrlKey: true, bubbles: true, cancelable: true });
		act(() => { codeContainer.dispatchEvent(pinchIn); });
		expect(pinchIn.defaultPrevented).toBe(true);
		expect(zoomValue.textContent).toBe("60%");

		// Normal wheel does not zoom or prevent scrolling
		const normalWheel = new WheelEvent("wheel", { deltaY: 80, bubbles: true, cancelable: true });
		act(() => { codeContainer.dispatchEvent(normalWheel); });
		expect(normalWheel.defaultPrevented).toBe(false);
		expect(zoomValue.textContent).toBe("60%");
	});

	it("scales Markdown, FullDiff, and GrowthTree views and persists zoom across reopens", async () => {
		const patch = "--- a/app.ts\n+++ b/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n";
		vi.stubGlobal("fetch", vi.fn(async (url: string) => {
			if (url.includes("/api/git?")) return { ok: true, status: 200, json: async () => ({ success: true, data: { patch, binary: false, truncated: false } }) };
			return { ok: true, status: 200, json: async () => ({ success: true, data: { content: "# Heading\n\nBody text", binary: false, truncated: false } }) };
		}));

		const diffState: ViewerState = { open: true, active: "app.ts", tabs: [{ path: "app.ts", git: { mode: "worktree", label: "工作区差异" } }] };
		const view = render(<FileViewer growth={stubGrowth()} cwd="/ws-zoom-modes" state={diffState} {...callbacks()} />);

		await waitFor(() => expect(view.container.querySelector('.pw-fdiff[data-layout="inline"]')).toBeTruthy());
		const diffContainer = view.container.querySelector('.pw-fdiff[data-layout="inline"]') as HTMLElement;
		expect(screen.getByRole("radio", { name: "行内" }).getAttribute("aria-checked")).toBe("true");
		fireEvent.click(screen.getByTestId("viewer-zoom-in"));
		fireEvent.click(screen.getByTestId("viewer-zoom-in"));
		expect(screen.getByTestId("viewer-zoom-value").textContent).toBe("120%");
		expect(diffContainer.style.getPropertyValue("--pw-fdiff-row-h")).toBe("24px");
		expect(diffContainer.style.fontSize).toBe("14.4px");

		fireEvent.click(screen.getByRole("radio", { name: "并排" }));
		const splitRoot = await screen.findByTestId("split-diff");
		expect(splitRoot.style.getPropertyValue("--pw-fdiff-row-h")).toBe("24px");
		expect(splitRoot.style.fontSize).toBe("14.4px");

		// Switch to Markdown render tab
		view.rerender(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-zoom-modes"
				state={{ open: true, active: "README.md", tabs: [{ path: "README.md", lazy: true }] }}
				{...callbacks()}
			/>,
		);
		const mdContainer = await screen.findByTestId("viewer-markdown");
		expect(mdContainer.style.getPropertyValue("--piweb-chat-font-size")).toContain("* 1.2");
		expect(mdContainer.style.getPropertyValue("--pw-viewer-md-code-size")).toBe("15.6px");

		// Switch to project tree tab
		view.rerender(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-zoom-modes"
				state={{ open: true, active: null, tabs: [] }}
				{...callbacks()}
			/>,
		);
		const tree = screen.getByRole("tree");
		expect(tree.style.getPropertyValue("--pw-tree-row-h")).toBe("26px");

		// Remounting preserves stored zoom
		view.unmount();
		render(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-zoom-modes"
				state={{ open: true, active: null, tabs: [] }}
				{...callbacks()}
			/>,
		);
		await waitFor(() => expect(screen.getByTestId("viewer-zoom-value").textContent).toBe("120%"));
	});

	it("does not intercept zoom shortcuts when a child lightbox modal is open above FileViewer", async () => {
		render(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-zoom-stack"
				state={{
					open: true,
					active: "/skills/demo/SKILL.md",
					tabs: [{ path: "/skills/demo/SKILL.md", staticContent: "![图](/pic.png)" }],
				}}
				{...callbacks()}
			/>,
		);
		await screen.findByRole("img", { name: "图" });
		fireEvent.click(screen.getByRole("button", { name: "点击放大预览: 图" }));
		expect(screen.getByRole("dialog", { name: "图片预览" })).toBeTruthy();

		const ev = new KeyboardEvent("keydown", { key: "=", metaKey: true, bubbles: true, cancelable: true });
		act(() => { document.activeElement!.dispatchEvent(ev); });
		expect(ev.defaultPrevented).toBe(false);
		expect(screen.getByTestId("viewer-zoom-value").textContent).toBe("100%");
	});
});
