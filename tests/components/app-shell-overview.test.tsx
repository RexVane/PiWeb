// @vitest-environment jsdom
/**
 * 顶栏看板开关 / 右侧抽屉看板入口 / 悬浮看板事件接线。
 * 旧的「摘要」弹层（OverviewPanel popover）已被右侧抽屉与悬浮看板取代：
 * 本文件断言点击顶栏按钮会打开右侧抽屉的看板入口，并把看板上下文/回调透传给 DrawerPanel，
 * 同时覆盖侧栏事件与看板停靠/悬浮切换事件。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "@/components/AppShell";
import { getBoardStoreState } from "@/lib/board-store";
import type { TrajEntry, WebMessage } from "@/lib/types";

const scenario = vi.hoisted(() => ({ hero: false, drawerProps: null as Record<string, unknown> | null }));
const noop = () => {};
const model = { id: "claude-sonnet-4-5", name: "Sonnet 4.5", provider: "anthropic", reasoning: true, contextWindow: 200_000, thinkingLevels: ["off", "low", "medium", "high"] };
const messages = [
	{ role: "user", id: "u1", content: [{ type: "text", text: "编辑文件" }], timestamp: 1 },
	{ role: "assistant", id: "a1", content: [{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "src/app.ts" } }], stopReason: "toolUse", timestamp: 2 },
] as unknown as WebMessage[];
const trajectory = [{ seq: 1, kind: "tool", ts: 2, title: "edit", toolName: "edit", toolCallId: "t1", argSummary: "src/app.ts", detail: "edited" }] as unknown as TrajEntry[];

vi.mock("@/lib/theme", () => ({ syncPebrelTheme: () => {} }));
vi.mock("@/hooks/useGrowth", () => ({
	useGrowth: () => ({
		available: true, loading: false, error: null, rounds: [], selected: null, scope: "session", range: undefined,
		changes: [], changesReady: true, tree: null, filePaths: [], expanded: new Set<string>(), fresh: false,
		selectLatest: noop, select: noop, prev: noop, next: noop, setScope: noop, toggleDir: noop, revealPath: noop,
		expandAll: noop, collapseAll: noop, expandLazy: noop, refresh: noop, recordNow: noop,
	}),
}));
vi.mock("@/components/SessionSidebar", () => ({ SessionSidebar: () => null }));
vi.mock("@/components/ChatWindow", () => ({
	ChatWindow: ({ onOpenTrajectory }: { onOpenTrajectory?: (toolCallId: string) => void }) => (
		<button type="button" onClick={() => onOpenTrajectory?.("t1")}>open trajectory</button>
	),
	SessionStatsBar: () => null,
}));
vi.mock("@/components/ChatInput", () => ({ ChatInput: () => null, EMPTY_CHAT_DRAFT: { text: "", images: [], uploads: [] } }));
vi.mock("@/components/ExtensionUI", () => ({ ExtensionDialogHost: () => null, ExtensionNotices: () => null, ExtensionWidgets: () => null }));
vi.mock("@/components/DrawerPanel", () => ({
	DrawerPanel: (props: Record<string, unknown>) => {
		scenario.drawerProps = props;
		return <div data-testid="drawer-panel" data-section={String(props.section)}>drawer</div>;
	},
}));
vi.mock("@/components/TrajectoryView", () => ({ TrajInspector: () => <div data-testid="traj-inspector" /> }));

vi.mock("@/hooks/usePiWeb", () => ({
	usePiWeb: () => ({
		sessions: [{ path: "/session-a", cwd: "/workspace", name: "session-a" }],
		archivedSessions: [], archivedSessionPaths: [], addedWorkspaces: ["/workspace"], removedWorkspaces: [], workspaceAliases: {},
		pinnedSessionPaths: [],
		currentPath: scenario.hero ? null : "/session-a",
		currentId: scenario.hero ? null : "session-a",
		models: { models: [model], providers: [{ id: "anthropic", name: "Anthropic", authReady: true }] },
		state: {
			snapshot: scenario.hero ? null : {
				sessionPath: "/session-a",
				cwd: "/workspace",
				model,
				thinkingLevel: "high",
				thinkingLevels: ["off", "low", "medium", "high"],
				trajectory,
				messages,
				userTurns: [],
				queue: { steering: [], followUp: [] },
				isStreaming: false,
			},
			messages: scenario.hero ? [] : messages,
			tools: scenario.hero ? {} : { t1: { name: "edit", args: { path: "src/app.ts" }, state: "done" } },
			growth: { rounds: [], error: null },
			extensionStatuses: {},
			extensionWidgets: {},
			extensionDialogs: [],
			extensionNotices: [],
			connected: true,
		},
		getWorkspaceName: () => "PiWeb",
		sendCommand: async () => ({ success: true }),
		newSession: async () => null,
		openSession: noop,
		closeSession: noop,
		renameWorkspace: noop,
		patchSessionName: noop,
		archiveSession: noop,
		unarchiveSession: noop,
		pinSession: noop,
		unpinSession: noop,
		deleteSession: noop,
		resync: noop,
		groupBy: "workspace",
		orderBy: "updated",
		setGroupBy: noop,
		setOrderBy: noop,
		addWorkspaceByPicker: noop,
		dirPickerOpen: false,
		confirmDirPicker: noop,
		cancelDirPicker: noop,
		removeWorkspace: noop,
		refreshModels: noop,
		clearError: noop,
		clearCompaction: noop,
		setError: noop,
		answerExtensionDialog: noop,
		dismissExtensionNotice: noop,
	}),
}));

beforeEach(() => {
	scenario.hero = false;
	scenario.drawerProps = null;
	localStorage.clear();
	getBoardStoreState().setBoardPlacement("side");
	getBoardStoreState().setFloatingBoardOpen(false);
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.includes("/api/git")) {
			return { ok: true, status: 200, json: async () => ({ success: true, data: { available: true, isRepo: true, root: "/workspace", branch: "main", files: [], counts: { total: 0 } } }) };
		}
		return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
	}));
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("AppShell board integration", () => {
	it("places board, files and right-column toggles in order (compact icons) in both session and hero views", () => {
		const view = render(<AppShell />);
		const boardBtn = screen.getByTestId("overview-toggle");
		const filesBtn = screen.getByTestId("files-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");
		expect(boardBtn.compareDocumentPosition(filesBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(filesBtn.compareDocumentPosition(drawerBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(boardBtn.getAttribute("aria-label")).toBe("看板");
		expect(filesBtn.getAttribute("aria-label")).toBe("文件");
		expect(drawerBtn.getAttribute("aria-label")).toBe("右侧抽屉");
		expect(filesBtn.style.width).toBe("32px");
		expect(filesBtn.style.height).toBe("32px");
		expect(drawerBtn.style.width).toBe("32px");
		expect(drawerBtn.style.height).toBe("32px");
		// 第三个开关有状态图标变化：关闭时只有外框+分割线，展开时多出右栏填充块
		expect(drawerBtn.querySelectorAll("rect")).toHaveLength(1);
		fireEvent.click(drawerBtn);
		expect(drawerBtn.querySelectorAll("rect")).toHaveLength(2);
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(drawerBtn);
		expect(drawerBtn.querySelectorAll("rect")).toHaveLength(1);

		scenario.hero = true;
		view.rerender(<AppShell />);
		const heroBoardBtn = screen.getByTestId("overview-toggle");
		const heroFilesBtn = screen.getByTestId("files-toggle");
		const heroDrawerBtn = screen.getByTestId("drawer-toggle");
		expect(heroBoardBtn.compareDocumentPosition(heroFilesBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(heroFilesBtn.compareDocumentPosition(heroDrawerBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("files button opens the project file tree directly and closes on a second click", async () => {
		render(<AppShell />);
		const filesBtn = screen.getByTestId("files-toggle");
		expect(filesBtn.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(filesBtn);
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("project");
		expect(filesBtn.getAttribute("aria-expanded")).toBe("true");
		expect(filesBtn.style.background).toBeTruthy();

		fireEvent.click(filesBtn);
		await waitFor(() => expect(screen.queryByTestId("drawer-panel")).toBeNull());
		expect(filesBtn.getAttribute("aria-expanded")).toBe("false");
	});

	it("clicking the top board button opens the right drawer on the board section and forwards board data", async () => {
		render(<AppShell />);
		const shell = document.querySelector<HTMLElement>(".pw-app-shell")!;
		const boardBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("0px");
		expect(boardBtn.getAttribute("aria-expanded")).toBe("false");
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(boardBtn);
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("board");
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("360px");
		expect(boardBtn.getAttribute("aria-expanded")).toBe("true");
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("true");
		expect(localStorage.getItem("piweb.drawerSection")).toBe("board");

		// 看板上下文与回调透传给 DrawerPanel（S3 合并后直接消费）
		const props = scenario.drawerProps!;
		expect(props.messages).toBe(messages);
		expect(props.tools).toEqual({ t1: { name: "edit", args: { path: "src/app.ts" }, state: "done" } });
		expect(props.contextModel).toEqual({ provider: "anthropic", id: "claude-sonnet-4-5" });
		expect(props.gitRefreshKey).toBe(0);
		expect(typeof props.onOpenFile).toBe("function");
		expect(typeof props.onOpenGitDiff).toBe("function");
		expect(typeof props.onOpenTerminal).toBe("function");
		expect(typeof props.onFocusAttention).toBe("function");
		expect(typeof props.onOpenGitPane).toBe("function");

		// 再点一次同一按钮收起右侧抽屉
		fireEvent.click(boardBtn);
		await waitFor(() => expect(screen.queryByTestId("drawer-panel")).toBeNull());
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("0px");
		expect(boardBtn.getAttribute("aria-expanded")).toBe("false");
	});

	it("opens the home card first from the right-column button in Hero view as well", async () => {
		scenario.hero = true;
		render(<AppShell />);
		fireEvent.click(screen.getByTestId("drawer-toggle"));
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("home");
		expect(screen.getByTestId("overview-toggle")).toBeTruthy();
		expect(screen.getByTestId("files-toggle")).toBeTruthy();
	});

	it("switches a selected trajectory detail to the home card when the right-column button is pressed", async () => {
		render(<AppShell />);
		fireEvent.click(screen.getByRole("button", { name: "open trajectory" }));
		expect(await screen.findByTestId("traj-inspector")).toBeTruthy();
		expect(screen.getByTestId("drawer-toggle").getAttribute("aria-expanded")).toBe("true");

		fireEvent.click(screen.getByTestId("drawer-toggle"));
		await waitFor(() => expect(screen.queryByTestId("traj-inspector")).toBeNull());
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("home");
		expect(localStorage.getItem("piweb.drawerSection")).toBe("home");
	});

	it("opens the board drawer in Hero view as well", async () => {
		scenario.hero = true;
		render(<AppShell />);
		fireEvent.click(screen.getByTestId("overview-toggle"));
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("board");
		const props = scenario.drawerProps!;
		expect(props.messages).toEqual([]);
		expect(props.contextModel).toBeNull();
	});

	it("right-column button prefers home, closes on home/import/terminal and returns to home from board", async () => {
		render(<AppShell />);
		const boardBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");

		// 点击右栏按钮优先打开 home 卡片首页
		fireEvent.click(drawerBtn);
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("home");
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("true");

		// home / terminal / import 时再点右栏按钮关闭
		fireEvent.click(drawerBtn);
		await waitFor(() => expect(screen.queryByTestId("drawer-panel")).toBeNull());

		// 点看板打开看板；再点右栏按钮切回 home 而不是关闭
		fireEvent.click(boardBtn);
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("board");
		fireEvent.click(drawerBtn);
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("home");

		// import 工具页再点右栏按钮关闭
		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:open-drawer-section", { detail: { section: "import" } }));
		});
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("import");
		fireEvent.click(drawerBtn);
		await waitFor(() => expect(screen.queryByTestId("drawer-panel")).toBeNull());
	});

	it("opens the import drawer section from the sidebar window event", async () => {
		render(<AppShell />);
		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:open-drawer-section", { detail: { section: "import", projectFilter: "/workspace" } }));
		});
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("import");
	});

	it("docks and closes the board on board-dock / board-close window events", async () => {
		render(<AppShell />);
		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:board-dock-requested"));
		});
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("board");

		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:board-close-requested"));
		});
		await waitFor(() => expect(screen.queryByTestId("drawer-panel")).toBeNull());
	});

	it.each([560, 940])("keeps the floating board beside the drawer only when both fit (%i px)", async width => {
		getBoardStoreState().setBoardPlacement("floating");
		render(<AppShell />);
		const surface = document.querySelector('[data-view="chat"]')!;
		Object.defineProperty(surface, "clientWidth", { value: width, configurable: true });
		fireEvent.click(screen.getByTestId("overview-toggle"));
		expect(getBoardStoreState().floatingBoardOpen).toBe(true);
		fireEvent.click(screen.getByTestId("drawer-toggle"));
		await screen.findByTestId("drawer-panel");
		expect(getBoardStoreState().floatingBoardOpen).toBe(width >= 720);
	});

	it("toggles the floating board and switches back to side placement when the board tab is chosen", async () => {
		getBoardStoreState().setBoardPlacement("floating");
		render(<AppShell />);
		const shell = document.querySelector<HTMLElement>(".pw-app-shell")!;
		const boardBtn = screen.getByTestId("overview-toggle");

		fireEvent.click(boardBtn);
		expect(getBoardStoreState().floatingBoardOpen).toBe(true);
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("0px");
		expect(screen.queryByTestId("drawer-panel")).toBeNull();

		fireEvent.click(boardBtn);
		expect(getBoardStoreState().floatingBoardOpen).toBe(false);

		// 悬浮时要求打开看板入口 / 点击抽屉看板 tab：切回停靠
		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:open-drawer-section", { detail: { section: "board" } }));
		});
		expect(getBoardStoreState().boardPlacement).toBe("side");
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("board");
	});

	it("ignores stale piweb.overviewOpen storage and restores/migrates piweb.drawerSection storage", async () => {
		localStorage.setItem("piweb.overviewOpen", "1");
		localStorage.setItem("piweb.drawerOpen", "1");
		// 旧持久化里的 git 现在是真正的 Git 入口（不再迁移到 project）
		localStorage.setItem("piweb.drawerSection", "git");
		const view = render(<AppShell />);
		expect(screen.queryByTestId("overview-popover")).toBeNull();
		expect(localStorage.getItem("piweb.overviewOpen")).toBeNull();
		expect(localStorage.getItem("piweb.drawerSection")).toBe("git");
		expect((await screen.findByTestId("drawer-panel")).getAttribute("data-section")).toBe("git");
		view.unmount();
		cleanup();

		localStorage.setItem("piweb.drawerOpen", "1");
		localStorage.setItem("piweb.drawerSection", "overview");
		render(<AppShell />);
		expect(localStorage.getItem("piweb.drawerSection")).toBe("board");
		expect((await screen.findByTestId("drawer-panel")).getAttribute("data-section")).toBe("board");
		cleanup();

		// 旧版 tree / prompts 入口仍迁移到文件面板
		localStorage.setItem("piweb.drawerOpen", "1");
		localStorage.setItem("piweb.drawerSection", "tree");
		render(<AppShell />);
		expect(localStorage.getItem("piweb.drawerSection")).toBe("project");
		expect((await screen.findByTestId("drawer-panel")).getAttribute("data-section")).toBe("project");
	});
});
