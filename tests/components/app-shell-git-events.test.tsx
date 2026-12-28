// @vitest-environment jsdom
/**
 * AppShell 的 Git 集成事件与回调：
 * - piweb:open-drawer-section { section: "git", tab?, focusCommit?, hash? } → 打开抽屉的 Git 入口并生成递增 id 的 gitCommand（同页重按也生效）；
 * - piweb:open-git-diff → 调用既有 openOverviewDiffInViewer 打开文件查看器差异；
 * - piweb:git-mutated → bumpGitRefresh 递增 panelRefreshKey，联动输入框/抽屉/看板；
 * - onOpenGitPane（停靠看板与悬浮看板共用）→ 打开 Git 入口而不是 project。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "@/components/AppShell";
import { getBoardStoreState } from "@/lib/board-store";
import type { TrajEntry, WebMessage } from "@/lib/types";

const scenario = vi.hoisted(() => ({
	drawerProps: null as Record<string, unknown> | null,
	chatProps: null as Record<string, unknown> | null,
}));
const noop = () => {};
const model = { id: "test-model", name: "Test", provider: "test", reasoning: false, contextWindow: 1000, thinkingLevels: ["off", "low"] };
const messages = [
	{ role: "user", id: "u1", content: [{ type: "text", text: "改一下" }], timestamp: 1 },
	{ role: "assistant", id: "a1", content: [{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "src/a.ts" } }], stopReason: "toolUse", timestamp: 2 },
] as unknown as WebMessage[];
const trajectory = [{ seq: 1, kind: "tool", ts: 2, title: "edit", toolName: "edit", toolCallId: "t1", detail: "edited" }] as unknown as TrajEntry[];

vi.mock("@/lib/theme", () => ({ syncPebrelTheme: () => {} }));
vi.mock("@/hooks/useGrowth", () => ({
	useGrowth: () => ({
		available: true,
		loading: false,
		error: null,
		rounds: [],
		selected: null,
		scope: "session",
		range: undefined,
		changes: [],
		changesReady: true,
		tree: null,
		filePaths: [],
		expanded: new Set<string>(),
		fresh: false,
		selectLatest: noop,
		select: noop,
		prev: noop,
		next: noop,
		setScope: noop,
		toggleDir: noop,
		revealPath: noop,
		expandAll: noop,
		collapseAll: noop,
		expandLazy: noop,
		refresh: noop,
		recordNow: noop,
	}),
}));
vi.mock("@/components/SessionSidebar", () => ({ SessionSidebar: () => null }));
vi.mock("@/components/ChatWindow", () => ({
	ChatWindow: () => <div data-testid="chat-window" />,
	SessionStatsBar: () => null,
}));
vi.mock("@/components/ChatInput", () => ({
	ChatInput: (props: Record<string, unknown>) => {
		scenario.chatProps = props;
		return <div data-testid="chat-input" data-git-refresh-key={String(props.gitRefreshKey ?? "")} />;
	},
	EMPTY_CHAT_DRAFT: { text: "", images: [], uploads: [] },
}));
vi.mock("@/components/ExtensionUI", () => ({ ExtensionDialogHost: () => null, ExtensionNotices: () => null, ExtensionWidgets: () => null }));
vi.mock("@/components/TrajectoryView", () => ({ TrajInspector: () => <div data-testid="traj-inspector" /> }));
vi.mock("@/components/DrawerPanel", () => ({
	DrawerPanel: (props: Record<string, unknown>) => {
		scenario.drawerProps = props;
		const command = props.gitCommand as { id?: number; tab?: string; focusCommit?: boolean; hash?: string } | null | undefined;
		return (
			<div
				data-testid="drawer-panel"
				data-section={String(props.section)}
				data-cwd={String(props.cwd)}
				data-git-refresh-key={String(props.gitRefreshKey ?? "")}
				data-git-command={command ? JSON.stringify(command) : ""}
			>
				drawer
			</div>
		);
	},
}));
vi.mock("@/components/FileViewer", () => ({
	FileViewer: ({
		state,
	}: {
		state: {
			open: boolean;
			tabs: Array<{ path: string; from?: string; git?: { mode?: string; hash?: string; label?: string } }>;
			active: string | null;
		};
	}) => {
		const tab = state.tabs.find((item) => item.path === state.active) ?? state.tabs[state.tabs.length - 1];
		return (
			<div
				data-testid="file-viewer"
				data-open={state.open ? "1" : "0"}
				data-tab-count={String(state.tabs.length)}
				data-path={tab?.path ?? ""}
				data-mode={tab?.git?.mode ?? ""}
				data-hash={tab?.git?.hash ?? ""}
				data-from={tab?.from ?? ""}
				data-label={tab?.git?.label ?? ""}
			/>
		);
	},
}));
vi.mock("@/components/board/BoardPanel", () => ({
	BoardPanel: (props: { placement?: string; onOpenGitPane?: () => void }) => (
		<button type="button" data-testid="mock-floating-board-open-git" data-placement={props.placement} onClick={() => props.onOpenGitPane?.()}>
			open git from floating board
		</button>
	),
}));
vi.mock("@/hooks/usePiWeb", () => ({
	usePiWeb: () => ({
		sessions: [{ path: "/session-a", cwd: "/workspace", name: "session-a" }],
		archivedSessions: [],
		archivedSessionPaths: [],
		addedWorkspaces: ["/workspace"],
		removedWorkspaces: [],
		workspaceAliases: {},
		pinnedSessionPaths: [],
		currentPath: "/session-a",
		currentId: "session-a",
		models: { models: [model], providers: [{ id: "test", name: "Test", authReady: true }] },
		state: {
			snapshot: {
				sessionPath: "/session-a",
				cwd: "/workspace",
				model,
				thinkingLevel: "high",
				thinkingLevels: ["off", "low", "high"],
				trajectory,
				messages: [],
				userTurns: [],
				queue: { steering: [], followUp: [] },
				isStreaming: false,
			},
			messages: [],
			tools: { t1: { name: "edit", args: { path: "src/a.ts" }, state: "done" } },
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

function dispatchOpenSection(detail: unknown) {
	act(() => {
		window.dispatchEvent(new CustomEvent("piweb:open-drawer-section", { detail }));
	});
}

function gitCommand() {
	const raw = screen.getByTestId("drawer-panel").getAttribute("data-git-command");
	return raw ? (JSON.parse(raw) as { id: number; tab?: string; focusCommit?: boolean; hash?: string }) : null;
}

beforeEach(() => {
	scenario.drawerProps = null;
	scenario.chatProps = null;
	localStorage.clear();
	getBoardStoreState().setBoardPlacement("side");
	getBoardStoreState().setFloatingBoardOpen(false);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) })),
	);
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("AppShell Git drawer events", () => {
	it("opens the git section from piweb:open-drawer-section and forwards tab/locate directives with fresh ids on re-press", async () => {
		render(<AppShell />);
		expect(screen.queryByTestId("drawer-panel")).toBeNull();

		dispatchOpenSection({ section: "git", tab: "history", focusCommit: true, hash: " abc1234 " });
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("git");
		expect(localStorage.getItem("piweb.drawerSection")).toBe("git");
		expect(localStorage.getItem("piweb.drawerOpen")).toBe("1");
		expect(gitCommand()).toEqual({ id: 1, tab: "history", focusCommit: true, hash: "abc1234" });
		expect(scenario.drawerProps?.onOpenGitDiff).toBeTypeOf("function");
		expect(scenario.drawerProps?.cwd).toBe("/workspace");

		// 同一指令重按：新 id 让 Git 面板重新定位/聚焦
		dispatchOpenSection({ section: "git", tab: "history", focusCommit: true, hash: "abc1234" });
		expect(gitCommand()).toEqual({ id: 2, tab: "history", focusCommit: true, hash: "abc1234" });
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("git");

		// 切到 PR / 更改子页
		dispatchOpenSection({ section: "git", tab: "pr" });
		expect(gitCommand()).toEqual({ id: 3, tab: "pr" });
		dispatchOpenSection({ section: "git", tab: "changes", focusCommit: false, hash: "" });
		expect(gitCommand()).toEqual({ id: 4, tab: "changes" });

		// 分支浮窗「提交…」发出的真实 detail：优先保留 tab:"changes" 与 focusCommit:true（由 Git 面板聚焦提交说明，不去历史页）
		dispatchOpenSection({ section: "git", tab: "changes", focusCommit: true });
		expect(gitCommand()).toEqual({ id: 5, tab: "changes", focusCommit: true });
		dispatchOpenSection({ section: "git", tab: "changes", focusCommit: true });
		expect(gitCommand()).toEqual({ id: 6, tab: "changes", focusCommit: true });

		// 非法 tab 被忽略；只有 section 也生成新指令（无 tab/focus/hash）
		dispatchOpenSection({ section: "git", tab: "bogus", hash: 123 });
		expect(gitCommand()).toEqual({ id: 7 });

		// 其他入口事件不会改动 Git 指令
		dispatchOpenSection({ section: "project" });
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("project");
		expect(gitCommand()).toEqual({ id: 7 });
		dispatchOpenSection({ section: "unknown-section" });
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("project");
	});

	it("opens the git entry from the board onOpenGitPane callback (docked) instead of project", async () => {
		localStorage.setItem("piweb.drawerOpen", "1");
		render(<AppShell />);
		await screen.findByTestId("drawer-panel");
		const callback = scenario.drawerProps?.onOpenGitPane;
		expect(callback).toBeTypeOf("function");
		act(() => {
			(callback as () => void)();
		});
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("git");
		expect(localStorage.getItem("piweb.drawerSection")).toBe("git");

		// 即使当前停在 project，Git 入口回调仍切到 git
		dispatchOpenSection({ section: "project" });
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("project");
		expect(gitCommand()).toBeNull();
		act(() => {
			(scenario.drawerProps!.onOpenGitPane as () => void)();
		});
		expect(await waitFor(() => expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("git"))).toBeTruthy();
	});

	it("passes the same git entry callback to the floating board rail", async () => {
		getBoardStoreState().setBoardPlacement("floating");
		getBoardStoreState().setFloatingBoardOpen(true);
		render(<AppShell />);
		const floatingBtn = await screen.findByTestId("mock-floating-board-open-git");
		expect(floatingBtn.getAttribute("data-placement")).toBe("floating");
		expect(screen.queryByTestId("drawer-panel")).toBeNull();
		fireEvent.click(floatingBtn);
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel").getAttribute("data-section")).toBe("git");
	});
});

describe("AppShell Git diff and mutation events", () => {
	it("opens the existing file viewer diff for piweb:open-git-diff and ignores malformed targets", async () => {
		render(<AppShell />);
		// 无效事件不应打开查看器或产生页签
		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:open-git-diff", { detail: { path: "", mode: "worktree" } }));
			window.dispatchEvent(new CustomEvent("piweb:open-git-diff", { detail: { path: "src/a.ts", mode: "bogus" } }));
			window.dispatchEvent(new CustomEvent("piweb:open-git-diff", { detail: null }));
		});
		expect(screen.queryByTestId("file-viewer")).toBeNull();

		act(() => {
			window.dispatchEvent(
				new CustomEvent("piweb:open-git-diff", {
					detail: { path: "src/a.ts", from: "src/old.ts", mode: "commit", hash: "abc1234", label: "abc1234 msg" },
				}),
			);
		});
		const viewer = await screen.findByTestId("file-viewer");
		expect(viewer.getAttribute("data-open")).toBe("1");
		expect(viewer.getAttribute("data-tab-count")).toBe("1");
		expect(viewer.getAttribute("data-path")).toBe("src/a.ts");
		expect(viewer.getAttribute("data-mode")).toBe("commit");
		expect(viewer.getAttribute("data-hash")).toBe("abc1234");
		expect(viewer.getAttribute("data-from")).toBe("src/old.ts");
		expect(viewer.getAttribute("data-label")).toBe("abc1234 msg");

		// 第二个 diff 目标：不带 from / hash / label
		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:open-git-diff", { detail: { path: "README.md", mode: "worktree" } }));
		});
		await waitFor(() => expect(screen.getByTestId("file-viewer").getAttribute("data-path")).toBe("README.md"));
		const second = screen.getByTestId("file-viewer");
		expect(second.getAttribute("data-tab-count")).toBe("2");
		expect(second.getAttribute("data-mode")).toBe("worktree");
		expect(second.getAttribute("data-hash")).toBe("");
		expect(second.getAttribute("data-from")).toBe("");
		expect(second.getAttribute("data-label")).toBe("");
	});

	it("bumps panelRefreshKey for the chat input and drawer on piweb:git-mutated and branch changes", async () => {
		localStorage.setItem("piweb.drawerOpen", "1");
		render(<AppShell />);
		await screen.findByTestId("drawer-panel");
		expect(scenario.chatProps?.gitRefreshKey).toBe(0);
		expect(scenario.drawerProps?.gitRefreshKey).toBe(0);
		expect(scenario.chatProps?.onBranchChanged).toBeTypeOf("function");

		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:git-mutated"));
		});
		await waitFor(() => expect(scenario.chatProps?.gitRefreshKey).toBe(1));
		expect(scenario.drawerProps?.gitRefreshKey).toBe(1);

		act(() => {
			window.dispatchEvent(new CustomEvent("piweb:git-mutated"));
		});
		await waitFor(() => expect(scenario.chatProps?.gitRefreshKey).toBe(2));
		expect(scenario.drawerProps?.gitRefreshKey).toBe(2);

		// 输入框分支切换回调同样触发刷新
		act(() => {
			(scenario.chatProps!.onBranchChanged as () => void)();
		});
		await waitFor(() => expect(scenario.chatProps?.gitRefreshKey).toBe(3));
		expect(scenario.drawerProps?.gitRefreshKey).toBe(3);
	});
});
