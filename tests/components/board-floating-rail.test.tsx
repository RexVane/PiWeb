// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BoardFloatingRail } from "@/components/board/BoardFloatingRail";
import { I18nProvider } from "@/i18n";
import { getBoardStoreState } from "@/lib/board-store";
import { BOARD_SECTION_IDS, type BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { BOARD_RAIL_DEFAULT_WIDTH, BOARD_RAIL_WIDTH_KEY } from "@/lib/kettu-board-client";
import type { TerminalInfo } from "@/lib/terminal-types";

const terminalMock = vi.hoisted(() => ({
	state: {
		support: null as unknown,
		environment: null as unknown,
		shells: [] as unknown[],
		defaultShell: null as unknown,
		cleanup: [] as unknown[],
		byScope: {} as Record<string, TerminalInfo[]>,
		activeIdByScope: {} as Record<string, string>,
	},
	cleanupSpy: vi.fn(),
	refreshTerminalState: vi.fn(async () => ({ terminals: [] })),
	retainTerminalStream: vi.fn(() => () => {
		terminalMock.cleanupSpy();
	}),
}));

vi.mock("@/lib/terminal-client", () => ({
	useTerminalStore: () => terminalMock.state,
	terminalsForScope: () => [],
	retainTerminalStream: terminalMock.retainTerminalStream,
	refreshTerminalState: terminalMock.refreshTerminalState,
	fetchTerminalSnapshot: vi.fn(async () => ({ info: { id: "t1" }, screen: "", sequence: 1 })),
	closeTerminalTab: vi.fn(async () => true),
}));

const CWD = "/repo/demo";
const SESSION_PATH = "/sessions/demo.jsonl";

function baseProps(): BoardPanelProps {
	return {
		cwd: CWD,
		workspaceName: "Demo",
		sessionPath: SESSION_PATH,
		hasSession: true,
		messages: [],
		tools: {},
		attentionDialogs: [],
		contextUsage: { tokens: 1200, contextWindow: 10000, percent: 12 },
		active: true,
	};
}

function stubFetch() {
	const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.startsWith("/api/board")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: {
						git: {
							available: true,
							isRepo: true,
							root: CWD,
							branch: "main",
							upstream: "origin/main",
							ahead: 0,
							behind: 0,
							detached: false,
							changesCount: 0,
							insertions: 0,
							deletions: 0,
						},
						items: [],
						fetchedAt: 1,
					},
				}),
			};
		}
		if (url.startsWith("/api/git")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: {
						available: true,
						isRepo: true,
						root: CWD,
						branch: "main",
						files: [],
						commits: [],
					},
				}),
			};
		}
		return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
	});
	vi.stubGlobal("fetch", fetchSpy);
	return fetchSpy;
}

function stubEventSource() {
	vi.stubGlobal(
		"EventSource",
		class FakeEventSource {
			close() {}
			addEventListener() {}
			removeEventListener() {}
		},
	);
}

function resetBoardStore() {
	const state = getBoardStoreState();
	state.setBoardPlacement("floating");
	state.setFloatingBoardOpen(false);
	state.resetBoardOrder();
	for (const id of BOARD_SECTION_IDS) {
		if (state.collapsedSections[id]) state.toggleBoardSection(id);
		if (state.moreDrawerOpen[id]) state.toggleMoreDrawer(id);
	}
}

beforeEach(() => {
	localStorage.clear();
	resetBoardStore();
	terminalMock.cleanupSpy.mockClear();
	terminalMock.retainTerminalStream.mockClear();
	terminalMock.refreshTerminalState.mockClear();
	stubFetch();
	stubEventSource();
});

afterEach(() => {
	vi.useRealTimers();
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
	resetBoardStore();
});

describe("BoardFloatingRail animations and lifecycle", () => {
	it("mounts lightweight closed shell without width or heavy BoardPanel when open is initially false", () => {
		const fetchSpy = stubFetch();
		render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);

		const rail = screen.getByTestId("board-floating-rail");
		const backdrop = screen.getByTestId("board-rail-backdrop");
		const resize = screen.getByTestId("board-rail-resize");

		expect(rail.getAttribute("data-open")).toBe("false");
		expect(rail.hasAttribute("data-retained")).toBe(false);
		expect(rail.hasAttribute("inert")).toBe(true);
		expect(rail.getAttribute("aria-hidden")).toBe("true");
		expect(rail.style.width).toBe("");
		expect(rail.style.getPropertyValue("--board-rail-width")).toBe(`${BOARD_RAIL_DEFAULT_WIDTH}px`);

		expect(backdrop.getAttribute("data-open")).toBe("false");
		expect(backdrop.hasAttribute("inert")).toBe(true);
		expect(backdrop.getAttribute("aria-hidden")).toBe("true");
		expect(resize.getAttribute("tabindex")).toBe("-1");

		// 初始关闭时不挂载重列表，不触发轮询与流订阅
		expect(screen.queryByTestId("board-panel")).toBeNull();
		expect(terminalMock.retainTerminalStream).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("opens smoothly via open prop and store, then retains BoardPanel during close and unmounts after transition", async () => {
		vi.useFakeTimers();
		const fetchSpy = stubFetch();

		const view = render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);

		expect(screen.queryByTestId("board-panel")).toBeNull();

		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={true} />
			</I18nProvider>,
		);

		const rail = screen.getByTestId("board-floating-rail");
		const backdrop = screen.getByTestId("board-rail-backdrop");
		const resize = screen.getByTestId("board-rail-resize");

		expect(rail.getAttribute("data-open")).toBe("true");
		expect(rail.hasAttribute("inert")).toBe(false);
		expect(rail.hasAttribute("aria-hidden")).toBe(false);
		expect(rail.style.width).toBe("320px");
		expect(backdrop.getAttribute("data-open")).toBe("true");
		expect(backdrop.hasAttribute("inert")).toBe(false);
		expect(resize.getAttribute("tabindex")).toBe("0");

		const panel = screen.getByTestId("board-panel");
		expect(panel).toBeTruthy();
		expect(screen.getByTestId("board-rail-stage").contains(panel)).toBe(true);
		expect(terminalMock.retainTerminalStream).toHaveBeenCalledTimes(1);
		expect(fetchSpy).toHaveBeenCalled();

		// 收起：立即 inert + aria-hidden 禁止聚焦，同时保留内容直到动画结束
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);

		expect(rail.getAttribute("data-open")).toBe("false");
		expect(rail.getAttribute("data-retained")).toBe("true");
		expect(rail.hasAttribute("inert")).toBe(true);
		expect(rail.getAttribute("aria-hidden")).toBe("true");
		expect(rail.style.width).toBe("");
		expect(backdrop.getAttribute("data-open")).toBe("false");
		expect(backdrop.hasAttribute("inert")).toBe(true);
		expect(resize.getAttribute("tabindex")).toBe("-1");
		expect(screen.getByTestId("board-panel")).toBe(panel);
		expect(terminalMock.cleanupSpy).not.toHaveBeenCalled();

		act(() => {
			vi.advanceTimersByTime(239);
		});
		expect(screen.getByTestId("board-panel")).toBe(panel);
		expect(terminalMock.cleanupSpy).not.toHaveBeenCalled();

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByTestId("board-panel")).toBeNull();
		expect(rail.hasAttribute("data-retained")).toBe(false);
		expect(terminalMock.cleanupSpy).toHaveBeenCalledTimes(1);

		// 卸载后不再继续后台轮询
		const callsAfterUnmount = fetchSpy.mock.calls.length;
		act(() => {
			vi.advanceTimersByTime(120_000);
		});
		expect(fetchSpy.mock.calls.length).toBe(callsAfterUnmount);
	});

	it("reverses cleanly on rapid repeated toggles without unmounting or flickering BoardPanel", () => {
		vi.useFakeTimers();
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		const view = render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={true} />
			</I18nProvider>,
		);

		const rail = screen.getByTestId("board-floating-rail");
		const initialPanel = screen.getByTestId("board-panel");

		// 第 1 次收起 -> 100ms 后快速再次打开
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);
		expect(rail.getAttribute("data-open")).toBe("false");
		expect(rail.hasAttribute("inert")).toBe(true);

		act(() => {
			vi.advanceTimersByTime(100);
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={true} />
			</I18nProvider>,
		);
		expect(rail.getAttribute("data-open")).toBe("true");
		expect(rail.hasAttribute("inert")).toBe(false);
		expect(screen.getByTestId("board-panel")).toBe(initialPanel);
		expect(terminalMock.retainTerminalStream).toHaveBeenCalledTimes(1);
		expect(terminalMock.cleanupSpy).not.toHaveBeenCalled();

		// 连续快速开关：中间始终保持同一份面板实例不重建
		for (const next of [false, true, false, true]) {
			act(() => {
				vi.advanceTimersByTime(60);
				getBoardStoreState().setFloatingBoardOpen(next);
			});
			view.rerender(
				<I18nProvider initialLang="zh">
					<BoardFloatingRail {...baseProps()} open={next} />
				</I18nProvider>,
			);
		}
		act(() => {
			vi.advanceTimersByTime(400);
		});
		expect(rail.getAttribute("data-open")).toBe("true");
		expect(screen.getByTestId("board-panel")).toBe(initialPanel);
		expect(terminalMock.cleanupSpy).not.toHaveBeenCalled();

		// 最终完整收起后卸载
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);
		act(() => {
			vi.advanceTimersByTime(240);
		});
		expect(screen.queryByTestId("board-panel")).toBeNull();
		expect(terminalMock.cleanupSpy).toHaveBeenCalledTimes(1);
	});

	it("unmounts BoardPanel immediately when prefers-reduced-motion is reduce", () => {
		vi.stubGlobal("matchMedia", (query: string) => ({
			matches: query.includes("prefers-reduced-motion"),
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}));

		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		const view = render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={true} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("board-panel")).toBeTruthy();

		act(() => {
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);
		expect(screen.queryByTestId("board-panel")).toBeNull();
		expect(terminalMock.cleanupSpy).toHaveBeenCalledTimes(1);
	});

	it("handles Escape, backdrop click, and focus restoration without stealing external focus", () => {
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		render(
			<I18nProvider initialLang="zh">
				<button type="button" id="piweb-board-toggle">
					Toggle
				</button>
				<textarea aria-label="composer" />
				<BoardFloatingRail {...baseProps()} />
			</I18nProvider>,
		);

		const toggle = screen.getByRole("button", { name: "Toggle" });
		const composer = screen.getByRole("textbox", { name: "composer" });
		const rail = screen.getByTestId("board-floating-rail");
		const resize = screen.getByTestId("board-rail-resize");

		// 正在组合输入或 defaultPrevented 时 Escape 不关闭
		resize.focus();
		fireEvent.keyDown(rail, { key: "Escape", isComposing: true });
		expect(getBoardStoreState().floatingBoardOpen).toBe(true);

		// 正常 Escape 关闭并把焦点退回顶栏按钮
		fireEvent.keyDown(rail, { key: "Escape" });
		expect(getBoardStoreState().floatingBoardOpen).toBe(false);
		expect(rail.hasAttribute("inert")).toBe(true);
		expect(document.activeElement).toBe(toggle);

		// 重新打开，从外部输入框触发收起时不抢走输入框焦点
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		composer.focus();
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		expect(document.activeElement).toBe(composer);

		// 重新打开，点击遮罩关闭
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		fireEvent.click(screen.getByTestId("board-rail-backdrop"));
		expect(getBoardStoreState().floatingBoardOpen).toBe(false);
		expect(rail.getAttribute("data-open")).toBe("false");
	});

	it("supports pointer drag resize without transition and restores/cancels drag cleanly", () => {
		localStorage.setItem(BOARD_RAIL_WIDTH_KEY, "360");
		const rafQueue: FrameRequestCallback[] = [];
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			rafQueue.push(cb);
			return rafQueue.length;
		});
		vi.stubGlobal("cancelAnimationFrame", () => {});

		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} />
			</I18nProvider>,
		);

		const rail = screen.getByTestId("board-floating-rail");
		const resize = screen.getByTestId("board-rail-resize");
		expect(rail.style.width).toBe("360px");

		vi.spyOn(rail, "getBoundingClientRect").mockReturnValue({
			width: 360,
			height: 600,
			top: 0,
			left: 0,
			right: 360,
			bottom: 600,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});

		fireEvent.pointerDown(resize, { button: 0, clientX: 500 });
		expect(rail.getAttribute("data-dragging")).toBe("true");
		expect(resize.getAttribute("data-dragging")).toBe("true");

		act(() => {
			window.dispatchEvent(new MouseEvent("pointermove", { clientX: 450 }));
			rafQueue.splice(0).forEach((cb) => cb(0));
		});
		expect(rail.style.width).toBe("410px");

		act(() => {
			window.dispatchEvent(new MouseEvent("pointerup"));
		});
		expect(rail.hasAttribute("data-dragging")).toBe(false);
		expect(localStorage.getItem(BOARD_RAIL_WIDTH_KEY)).toBe("410");

		// Home 恢复默认宽度
		fireEvent.keyDown(resize, { key: "Home" });
		expect(rail.style.width).toBe("320px");
		expect(localStorage.getItem(BOARD_RAIL_WIDTH_KEY)).toBe("320");

		// 拖拽中收到关闭指令时及时取消拖拽态
		fireEvent.pointerDown(resize, { button: 0, clientX: 500 });
		expect(rail.getAttribute("data-dragging")).toBe("true");
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		expect(rail.hasAttribute("data-dragging")).toBe(false);
	});

	it("returns null immediately when boardPlacement switches to side, and supports open=false overriding store", () => {
		act(() => {
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		const view = render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={false} />
			</I18nProvider>,
		);

		expect(screen.getByTestId("board-floating-rail").getAttribute("data-open")).toBe("false");
		expect(screen.queryByTestId("board-panel")).toBeNull();

		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} open={true} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("board-floating-rail").getAttribute("data-open")).toBe("true");
		expect(screen.getByTestId("board-panel")).toBeTruthy();

		act(() => {
			getBoardStoreState().setBoardPlacement("side");
			getBoardStoreState().setFloatingBoardOpen(false);
		});
		expect(screen.queryByTestId("board-floating-rail")).toBeNull();
		expect(terminalMock.cleanupSpy).toHaveBeenCalledTimes(1);
	});

	it("defines zero-width closed state, fixed-width stage, narrow overlay, drag no-transition, and reduced-motion CSS", () => {
		const cssPath = path.resolve(process.cwd(), "src/components/board/BoardFloatingRail.module.css");
		const cssText = fs.readFileSync(cssPath, "utf8");

		expect(cssText).toContain("width: 0;");
		expect(cssText).toContain("pointer-events: none;");
		expect(cssText).toContain(".railStage");
		expect(cssText).toContain("var(--board-rail-width, 320px)");
		expect(cssText).toContain("overflow: hidden;");
		expect(cssText).toContain("@container chatSurface (max-width: 719px)");
		expect(cssText).toContain('.rail[data-dragging="true"]');
		expect(cssText).toContain("@media (prefers-reduced-motion: reduce)");
		expect(cssText).toContain("transition: none;");
	});
});
