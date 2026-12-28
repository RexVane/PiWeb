// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BoardFloatingRail } from "@/components/board/BoardFloatingRail";
import { BoardPanel } from "@/components/board/BoardPanel";
import { I18nProvider } from "@/i18n";
import { getBoardStoreState } from "@/lib/board-store";
import { BOARD_SECTION_IDS, type BoardPanelProps, type BoardStatusItem } from "@/lib/contracts/kettu-refresh";
import { encodeSessionId } from "@/lib/kettu-board-client";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import { normalizeTerminalScopeKey, type TerminalInfo } from "@/lib/terminal-types";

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
	refreshTerminalState: vi.fn(async () => ({ terminals: [] })),
	retainTerminalStream: vi.fn(() => () => {}),
	fetchTerminalSnapshot: vi.fn(async (id: string) => ({
		info: { id } as TerminalInfo,
		screen: "\x1b[32mready\x1b[0m\r\n",
		sequence: 1,
	})),
	closeTerminalTab: vi.fn(async () => true),
}));

vi.mock("@/lib/terminal-client", () => ({
	useTerminalStore: () => terminalMock.state,
	terminalsForScope: (state: { byScope: Record<string, TerminalInfo[]> }, scopeKey: string) => state.byScope[scopeKey] ?? [],
	retainTerminalStream: terminalMock.retainTerminalStream,
	refreshTerminalState: terminalMock.refreshTerminalState,
	fetchTerminalSnapshot: terminalMock.fetchTerminalSnapshot,
	closeTerminalTab: terminalMock.closeTerminalTab,
}));

const CWD = "/repo/demo";
const SESSION_PATH = "/sessions/demo.jsonl";
const SCOPE_KEY = normalizeTerminalScopeKey(SESSION_PATH, CWD);

const DEFAULT_BOARD_GIT = {
	available: true,
	isRepo: true,
	root: CWD,
	branch: "main",
	upstream: "origin/main",
	ahead: 1,
	behind: 2,
	detached: false,
	changesCount: 2,
	insertions: 12,
	deletions: 3,
};

const DEFAULT_GIT_FILES = [
	{ path: "src/a.ts", indexStatus: " ", workStatus: "M", kind: "modified" },
	{ path: "src/b.ts", indexStatus: "?", workStatus: "?", kind: "untracked" },
];

interface FetchScenario {
	board?: { ok: boolean; status?: number; json: unknown };
	git?: { ok: boolean; json: unknown };
	gitAction?: (body: Record<string, unknown>) => { ok: boolean; json: unknown };
	sessions?: unknown;
}

let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

function stubFetch(scenario: FetchScenario = {}) {
	fetchCalls = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			fetchCalls.push({ url, init });
			const respond = (ok: boolean, json: unknown, status = ok ? 200 : 500) => ({ ok, status, json: async () => json });
			if (url.startsWith("/api/board")) {
				const board = scenario.board ?? {
					ok: true,
					json: { success: true, data: { git: DEFAULT_BOARD_GIT, items: [], fetchedAt: 1 } },
				};
				return respond(board.ok, board.json, board.status ?? (board.ok ? 200 : 404));
			}
			if (url.startsWith("/api/git")) {
				if ((init?.method ?? "GET").toUpperCase() === "POST") {
					const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
					const result = scenario.gitAction?.(body) ?? { ok: true, json: { success: true, data: {} } };
					return respond(result.ok, result.json, result.ok ? 200 : 400);
				}
				const git = scenario.git ?? {
					ok: true,
					json: {
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: CWD,
							branch: "main",
							upstream: "origin/main",
							ahead: 1,
							behind: 2,
							detached: false,
							files: DEFAULT_GIT_FILES,
							commits: [],
						},
					},
				};
				return respond(git.ok, git.json);
			}
			if (url.startsWith("/api/terminal")) {
				return respond(true, { success: true, data: { terminals: [], shells: [], cleanup: [], support: { available: true }, environment: {} } });
			}
			if (url.startsWith("/api/sessions/")) {
				return respond(true, { success: true, data: scenario.sessions ?? { messages: [] } });
			}
			return respond(false, { success: false, error: "not mocked" }, 404);
		}),
	);
}

function resetBoardStore() {
	const state = getBoardStoreState();
	state.setBoardPlacement("side");
	state.setFloatingBoardOpen(false);
	state.resetBoardOrder();
	for (const id of BOARD_SECTION_IDS) {
		if (state.collapsedSections[id]) state.toggleBoardSection(id);
		if (state.moreDrawerOpen[id]) state.toggleMoreDrawer(id);
	}
}

function resetTerminalMock() {
	terminalMock.state.byScope = {};
	terminalMock.refreshTerminalState.mockClear();
	terminalMock.retainTerminalStream.mockClear();
	terminalMock.fetchTerminalSnapshot.mockReset();
	terminalMock.fetchTerminalSnapshot.mockImplementation(async (id: string) => ({
		info: { id } as TerminalInfo,
		screen: "\x1b[32mready\x1b[0m\r\n",
		sequence: 1,
	}));
	terminalMock.closeTerminalTab.mockReset();
	terminalMock.closeTerminalTab.mockResolvedValue(true);
}

function baseProps(overrides: Partial<BoardPanelProps> = {}): BoardPanelProps {
	return {
		cwd: CWD,
		workspaceName: "Demo",
		sessionPath: SESSION_PATH,
		hasSession: true,
		messages: [],
		tools: {},
		active: true,
		...overrides,
	};
}

function renderBoard(overrides: Partial<BoardPanelProps> = {}) {
	const props = baseProps(overrides);
	const view = render(
		<I18nProvider initialLang="zh">
			<BoardPanel {...props} />
		</I18nProvider>,
	);
	return { view, props };
}

function sectionIdsInDom(): string[] {
	return [...document.querySelectorAll<HTMLElement>("[data-board-section]")].map((el) => el.dataset.boardSection ?? "");
}

function makeTerminal(overrides: Partial<TerminalInfo> & { id: string }): TerminalInfo {
	return {
		sessionPath: SCOPE_KEY,
		title: "终端",
		shell: { path: "/bin/bash", name: "bash", args: [] },
		cwd: CWD,
		cols: 80,
		rows: 24,
		state: "running",
		exitCode: null,
		...overrides,
	};
}

function makeStatusItem(overrides: Partial<BoardStatusItem> & { key: string }): BoardStatusItem {
	return {
		kind: "pull",
		number: 12,
		title: "Fix board layout",
		url: "https://github.com/o/r/pull/12",
		stateLabel: "就绪",
		tone: "success",
		updatedAt: Date.now() - 3_600_000,
		priority: 10,
		...overrides,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

/** 与 /api/sessions/[id] 冷读响应里的 messages 结构一致的 write 工具调用记录。 */
function writeMessage(path: string) {
	return {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "call-1", name: "write", arguments: { path } },
			{ type: "toolResult", toolCallId: "call-1", text: "ok", patch: "@@ -0,0 +1 @@\n+const a = 1;\n" },
		],
	};
}

beforeEach(() => {
	localStorage.clear();
	resetBoardStore();
	resetTerminalMock();
	stubFetch();
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("BoardPanel", () => {
	it("renders the project card and the five default sections in order", async () => {
		renderBoard();
		expect(sectionIdsInDom()).toEqual(["git", "agents", "terminals", "status", "artifacts"]);

		expect(screen.getByTestId("board-project-name").textContent).toBe("Demo");
		expect(screen.getByTestId("board-project-capsule").textContent).toBe("本机 · 主工作区");
		expect(screen.getByTestId("board-project-path").textContent).toBe(CWD);

		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		expect(screen.getByTestId("board-project-branch").textContent).toContain("main");
		const stats = screen.getByTestId("board-project-stats").textContent ?? "";
		expect(stats).toContain("+12");
		expect(stats).toContain("−3");
		expect(stats).toContain("2 处改动");
		expect(stats).toContain("↑1");
		expect(stats).toContain("↓2");
		expect(screen.getByTestId("board-git-aheadbehind").textContent).toBe("↑1 ↓2");
		expect(screen.getByTestId("board-rollup-git").textContent).toContain("2 改动");

		for (const id of ["git", "agents", "terminals", "status", "artifacts"]) {
			expect(screen.getByTestId(`board-body-${id}`)).toBeTruthy();
		}
		expect(screen.getByTestId("board-agents-empty").textContent).toContain("暂无进行中的智能体任务");
		expect(screen.getByTestId("board-terminals-empty").textContent).toContain("暂无后台终端");
		expect(screen.getByTestId("board-status-empty").textContent).toContain("无关联的 GitHub PR / Issue");
	});

	it("collapses and expands sections from the header toggle and persists in the board store", async () => {
		renderBoard();
		const toggle = screen.getByTestId("board-toggle-agents");
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(toggle);
		expect(screen.queryByTestId("board-body-agents")).toBeNull();
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(getBoardStoreState().collapsedSections.agents).toBe(true);

		fireEvent.click(toggle);
		expect(screen.getByTestId("board-body-agents")).toBeTruthy();
		expect(getBoardStoreState().collapsedSections.agents).toBeFalsy();
	});

	it("reorders sections with the keyboard on the drag grip and resets order from the toolbar", async () => {
		renderBoard();
		expect(screen.queryByTestId("board-reset-order")).toBeNull();
		const grip = screen.getByTestId("board-drag-terminals");
		grip.focus();
		fireEvent.keyDown(grip, { key: "ArrowUp" });
		expect(sectionIdsInDom()).toEqual(["git", "terminals", "agents", "status", "artifacts"]);
		expect(getBoardStoreState().sectionOrder).toEqual(["git", "terminals", "agents", "status", "artifacts"]);

		fireEvent.keyDown(screen.getByTestId("board-drag-terminals"), { key: "ArrowDown" });
		expect(sectionIdsInDom()).toEqual(["git", "agents", "terminals", "status", "artifacts"]);

		fireEvent.keyDown(screen.getByTestId("board-drag-git"), { key: "ArrowDown" });
		expect(sectionIdsInDom()).toEqual(["agents", "git", "terminals", "status", "artifacts"]);

		const reset = screen.getByTestId("board-reset-order");
		fireEvent.click(reset);
		expect(sectionIdsInDom()).toEqual(["git", "agents", "terminals", "status", "artifacts"]);
		expect(screen.queryByTestId("board-reset-order")).toBeNull();
	});

	it("reorders sections with HTML5 drag and drop", async () => {
		renderBoard();
		const data = new Map<string, string>();
		const dataTransfer = {
			effectAllowed: "",
			dropEffect: "",
			setData: (type: string, value: string) => data.set(type, value),
			getData: (type: string) => data.get(type) ?? "",
		};
		const grip = screen.getByTestId("board-drag-git");
		const target = screen.getByTestId("board-section-agents");
		fireEvent.dragStart(grip, { dataTransfer });
		fireEvent.dragOver(target, { dataTransfer, clientY: 120 });
		expect(target.getAttribute("data-drop-position")).toBe("after");
		fireEvent.drop(target, { dataTransfer, clientY: 120 });
		expect(sectionIdsInDom()).toEqual(["agents", "git", "terminals", "status", "artifacts"]);
		expect(getBoardStoreState().sectionOrder).toEqual(["agents", "git", "terminals", "status", "artifacts"]);
	});

	it("shows attention dialogs and running tools in main, and folds ended tools into a more drawer with failure dot", async () => {
		const now = Date.now();
		const tools: Record<string, OverviewToolSnapshot> = {
			run1: { name: "bash", args: { command: "npm run build" }, state: "running", startedAt: now - 5000 },
			done1: { name: "read", args: { path: "src/a.ts" }, state: "done", startedAt: now - 9000, endedAt: now - 7000 },
			done2: { name: "edit", args: { path: "src/b.ts" }, state: "done", isError: true, startedAt: now - 6000, endedAt: now - 3000 },
		};
		renderBoard({
			tools,
			attentionDialogs: [{ id: "d1", title: "确认执行命令", message: "允许运行 rm?", ts: now - 12_000 }],
		});

		const attention = screen.getByTestId("board-agent-attention");
		expect(attention.textContent).toContain("确认执行命令");
		expect(attention.textContent).toContain("待答");
		expect(attention.textContent).toContain("允许运行 rm?");
		const running = screen.getByTestId("board-agent-running");
		expect(running.textContent).toContain("bash");
		expect(running.textContent).toContain("运行中");
		expect(running.textContent).toContain("npm run build");

		const more = screen.getByTestId("board-more-agents");
		expect(more.textContent).toContain("已结束");
		expect(more.textContent).toContain("2");
		expect(screen.getByTestId("board-more-dot-agents")).toBeTruthy();
		expect(screen.queryByTestId("board-drawer-agents")).toBeNull();

		fireEvent.click(more);
		const drawer = await screen.findByTestId("board-drawer-agents");
		const ended = within(drawer).getAllByTestId("board-agent-ended-item");
		expect(ended).toHaveLength(2);
		expect(ended.some((row) => row.textContent?.includes("失败"))).toBe(true);
		expect(ended[0]!.textContent).toContain("edit");

		fireEvent.click(screen.getByTestId("board-more-agents"));
		expect(screen.queryByTestId("board-drawer-agents")).toBeNull();
	});

	it("auto-peeks the more drawer for 4 seconds when a running tool finishes, then closes it", async () => {
		const now = Date.now();
		const run1Running: OverviewToolSnapshot = { name: "bash", args: { command: "npm test" }, state: "running", startedAt: now - 2000 };
		const run2Running: OverviewToolSnapshot = { name: "read", args: { path: "src/a.ts" }, state: "running", startedAt: now - 1000 };
		const run1Done: OverviewToolSnapshot = { name: "bash", args: { command: "npm test" }, state: "done", startedAt: now - 2000, endedAt: now - 100 };
		const { view, props } = renderBoard({ tools: { run1: run1Running, run2: run2Running } });
		expect(screen.getAllByTestId("board-agent-running")).toHaveLength(2);
		expect(screen.queryByTestId("board-drawer-agents")).toBeNull();

		vi.useFakeTimers();
		try {
			view.rerender(
				<I18nProvider initialLang="zh">
					<BoardPanel {...props} tools={{ run1: run1Done, run2: run2Running }} />
				</I18nProvider>,
			);
			await act(async () => {});
			expect(screen.getByTestId("board-drawer-agents")).toBeTruthy();
			expect(screen.getByTestId("board-more-agents").getAttribute("aria-expanded")).toBe("true");

			act(() => {
				vi.advanceTimersByTime(4100);
			});
			expect(screen.queryByTestId("board-drawer-agents")).toBeNull();
			expect(screen.getByTestId("board-more-agents").getAttribute("aria-expanded")).toBe("false");
		} finally {
			vi.useRealTimers();
		}
	});

	it("uses single-layer fallback for agents when only ended tools exist", () => {
		const now = Date.now();
		const tools: Record<string, OverviewToolSnapshot> = {
			done1: { name: "read", args: { path: "src/a.ts" }, state: "done", startedAt: now - 9000, endedAt: now - 7000 },
			done2: { name: "bash", args: { command: "ls" }, state: "done", startedAt: now - 6000, endedAt: now - 3000 },
		};
		renderBoard({ tools });
		expect(screen.getAllByTestId("board-agent-ended-item")).toHaveLength(2);
		expect(screen.queryByTestId("board-more-agents")).toBeNull();
		expect(screen.queryByTestId("board-agents-empty")).toBeNull();
	});

	it("shows active terminals with live output, requires two clicks to stop, and folds ended terminals", async () => {
		const now = Date.now();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t1", title: "dev server", processName: "npm", pid: 1234, state: "running", startedAt: now - 60_000 }),
			makeTerminal({ id: "t2", title: "clean exit", state: "exited", exitCode: 0, startedAt: now - 120_000 }),
			makeTerminal({ id: "t3", title: "bad exit", state: "exited", exitCode: 2, startedAt: now - 110_000 }),
			makeTerminal({ id: "t4", title: "broken", state: "failed", error: "spawn failed", startedAt: now - 100_000 }),
		];
		renderBoard();

		const activeRows = screen.getAllByTestId("board-term-active");
		expect(activeRows).toHaveLength(1);
		expect(activeRows[0]!.textContent).toContain("npm");
		expect(activeRows[0]!.textContent).toContain("PID 1234");
		expect(activeRows[0]!.textContent).toContain("运行");

		await waitFor(() => expect(screen.getByTestId("board-term-output-t1").textContent).toBe("ready"));
		expect(terminalMock.fetchTerminalSnapshot).toHaveBeenCalledWith("t1");

		const more = screen.getByTestId("board-more-terminals");
		expect(more.textContent).toContain("已结束");
		expect(more.textContent).toContain("3");
		expect(screen.getByTestId("board-more-dot-terminals")).toBeTruthy();
		expect(screen.queryByTestId("board-drawer-terminals")).toBeNull();

		fireEvent.click(more);
		const drawer = await screen.findByTestId("board-drawer-terminals");
		const ended = within(drawer).getAllByTestId("board-term-ended");
		expect(ended).toHaveLength(3);
		expect(ended[0]!.textContent).toContain("失败");
		expect(ended.some((row) => row.textContent?.includes("退出码 2"))).toBe(true);

		// 两击确认停止：第一次只进入 armed，第二次才调用 closeTerminalTab。
		const stop = screen.getByTestId("board-term-stop-t1");
		expect(stop.textContent).toContain("停止");
		fireEvent.click(stop);
		expect(stop.getAttribute("data-stop-state")).toBe("armed");
		expect(stop.textContent).toContain("确认");
		expect(terminalMock.closeTerminalTab).not.toHaveBeenCalled();

		fireEvent.click(stop);
		await waitFor(() =>
			expect(terminalMock.closeTerminalTab).toHaveBeenCalledWith(SCOPE_KEY, "t1", { optimistic: false }),
		);
	});

	it("uses single-layer fallback for terminals when all have ended and opens terminal on row click", () => {
		const onOpenTerminal = vi.fn();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t9", title: "build", state: "exited", exitCode: 0, startedAt: 1000 }),
		];
		renderBoard({ onOpenTerminal });
		expect(screen.getAllByTestId("board-term-ended")).toHaveLength(1);
		expect(screen.queryByTestId("board-more-terminals")).toBeNull();
		fireEvent.click(screen.getByTestId("board-term-ended-hit"));
		expect(onOpenTerminal).toHaveBeenCalledWith("t9");
	});

	it("opens GitHub PR / Issue rows in a new window and folds merged items into the archived drawer", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		const items: BoardStatusItem[] = [
			makeStatusItem({ key: "pr-12", kind: "pull", number: 12, title: "Fix board layout", head: "feat/board", base: "main", priority: 10 }),
			makeStatusItem({
				key: "issue-7",
				kind: "issue",
				number: 7,
				title: "Crash on startup",
				url: "https://github.com/o/r/issues/7",
				stateLabel: "打开",
				tone: "info",
				labels: ["bug", "p1", "extra"],
				comments: 4,
				priority: 5,
			}),
			makeStatusItem({ key: "pr-3", number: 3, title: "Old merged PR", stateLabel: "已合并", tone: "merged", priority: 99 }),
		];
		stubFetch({
			board: { ok: true, json: { success: true, data: { git: DEFAULT_BOARD_GIT, items, fetchedAt: 1 } } },
		});
		renderBoard();

		await waitFor(() => expect(screen.getAllByTestId("board-status-item")).toHaveLength(2));
		const rows = screen.getAllByTestId("board-status-item");
		expect(rows[0]!.textContent).toContain("Fix board layout");
		expect(rows[0]!.textContent).toContain("#12");
		expect(rows[0]!.textContent).toContain("feat/board");
		expect(rows[0]!.textContent).toContain("main");
		expect(rows[1]!.textContent).toContain("Crash on startup");
		expect(rows[1]!.textContent).toContain("bug");
		expect(rows[1]!.textContent).toContain("4 条评论");

		const more = screen.getByTestId("board-more-status");
		expect(more.textContent).toContain("已归档");
		expect(more.textContent).toContain("1");
		expect(screen.queryByTestId("board-drawer-status")).toBeNull();
		fireEvent.click(more);
		const drawer = await screen.findByTestId("board-drawer-status");
		expect(within(drawer).getAllByTestId("board-status-folded-item")).toHaveLength(1);
		expect(drawer.textContent).toContain("Old merged PR");

		fireEvent.click(screen.getAllByTestId("board-status-item-hit")[0]!);
		expect(openSpy).toHaveBeenCalledWith("https://github.com/o/r/pull/12", "_blank", "noopener,noreferrer");
	});

	it("mounts ContextMeter in the project card and opens the inspector without crashing", async () => {
		renderBoard({
			contextUsage: { tokens: 56_000, contextWindow: 200_000, percent: 28 },
			contextModel: { provider: "deepseek", id: "deepseek-chat" },
			contextSource: { messages: [] },
		});
		const pill = screen.getByTestId("board-project-context");
		expect(pill.textContent).toContain("28%");
		const meterButton = within(pill).getByRole("button");
		expect(meterButton.getAttribute("title")).toContain("28.00%");
		fireEvent.click(meterButton);
		expect(await screen.findByTestId("context-inspector-modal")).toBeTruthy();
	});

	it("expands project details, copies the path and invokes quick actions", async () => {
		const writeText = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		const onOpenGitPane = vi.fn();
		const onOpenTerminal = vi.fn();
		const onOpenDrawerSection = vi.fn();
		renderBoard({
			contextUsage: { tokens: 56_000, contextWindow: 200_000, percent: 28 },
			onOpenGitPane,
			onOpenTerminal,
			onOpenDrawerSection,
		});
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));

		expect(screen.queryByTestId("board-project-details")).toBeNull();
		fireEvent.click(screen.getByTestId("board-project-toggle"));
		const details = screen.getByTestId("board-project-details");
		expect(screen.getByTestId("board-project-fullpath").textContent).toBe(CWD);
		expect(screen.getByTestId("board-project-git-detail").textContent).toContain("main");
		expect(screen.getByTestId("board-project-git-detail").textContent).toContain("↑1 ↓2");
		expect(screen.getByTestId("board-project-git-detail").textContent).toContain("2 个未提交修改");
		expect(screen.getByTestId("board-project-context-detail").textContent).toContain("28%");
		expect(screen.getByTestId("board-project-context-detail").textContent).toContain("56K / 200K");
		expect(details.textContent).toContain("本机 · 主工作区");

		fireEvent.click(screen.getByTestId("board-project-copy"));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith(CWD));
		await waitFor(() => expect(screen.getByTestId("board-project-copy").textContent).toBe("已复制"));

		fireEvent.click(screen.getByTestId("board-project-open-git"));
		expect(onOpenGitPane).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByTestId("board-project-open-terminal"));
		expect(onOpenTerminal).toHaveBeenCalledTimes(1);
		expect(onOpenDrawerSection).not.toHaveBeenCalled();

		// 没传 onOpenGitPane / onOpenTerminal 时回落到抽屉入口回调
		cleanup();
		const fallbackDrawer = vi.fn();
		renderBoard({ onOpenDrawerSection: fallbackDrawer });
		fireEvent.click(screen.getByTestId("board-project-toggle"));
		fireEvent.click(screen.getByTestId("board-project-open-git"));
		expect(fallbackDrawer).toHaveBeenCalledWith("project");
		fireEvent.click(screen.getByTestId("board-project-open-terminal"));
		expect(fallbackDrawer).toHaveBeenCalledWith("terminal");
	});

	it("falls back to /api/git when /api/board fails and runs pull / push only on click", async () => {
		stubFetch({
			board: { ok: false, status: 404, json: { success: false, error: "board endpoint missing" } },
			gitAction: (body) => ({ ok: true, json: { success: true, data: { action: body.action } } }),
		});
		const onOpenGitDiff = vi.fn();
		const onOpenGitPane = vi.fn();
		renderBoard({ onOpenGitDiff, onOpenGitPane });

		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		expect(screen.getByTestId("board-git-stats").textContent).toContain("2 处改动");
		expect(screen.getByTestId("board-git-diff").textContent).toBe("Diff · 2");
		const statusEmpty = screen.getByTestId("board-status-empty");
		expect(statusEmpty.textContent).toContain("无关联的 GitHub PR / Issue");
		expect(statusEmpty.getAttribute("title")).toBe("board endpoint missing");

		fireEvent.click(screen.getByTestId("board-git-diff"));
		expect(onOpenGitDiff).toHaveBeenCalledWith(
			expect.objectContaining({ path: "src/a.ts", mode: "worktree" }),
		);
		fireEvent.click(screen.getByTestId("board-git-branch-hit"));
		expect(onOpenGitPane).toHaveBeenCalledTimes(1);

		// 未点击前绝不自动发 POST /api/git
		const postCalls = () => fetchCalls.filter((call) => call.url === "/api/git" && call.init?.method === "POST");
		expect(postCalls()).toHaveLength(0);

		fireEvent.click(screen.getByTestId("board-git-pull"));
		await waitFor(() => expect(screen.getByTestId("board-git-note").textContent).toBe("已更新"));
		expect(JSON.parse(String(postCalls()[0]!.init?.body))).toEqual({ action: "pull", cwd: CWD });

		fireEvent.click(screen.getByTestId("board-git-push"));
		await waitFor(() => expect(postCalls()).toHaveLength(2));
		expect(JSON.parse(String(postCalls()[1]!.init?.body))).toEqual({ action: "push", cwd: CWD });
		await waitFor(() => expect(screen.getByTestId("board-git-note").textContent).toBe("已推送"));
	});

	it("shows publish-branch label for push when there is no upstream and reports action failures", async () => {
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, upstream: null, ahead: 0, behind: 0 }, items: [], fetchedAt: 1 },
				},
			},
			gitAction: () => ({ ok: false, json: { success: false, error: "no remote configured" } }),
		});
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		const push = screen.getByTestId("board-git-push");
		expect(push.textContent).toBe("发布分支");
		fireEvent.click(push);
		await waitFor(() => expect(screen.getByTestId("board-git-note").textContent).toBe("no remote configured"));
		expect(screen.getByTestId("board-git-note").getAttribute("data-tone")).toBe("error");
	});

	it("limits artifacts to 5 preview rows with a more drawer and opens diffs / session files", async () => {
		const files = Array.from({ length: 7 }, (_, index) => ({
			path: `src/file-${index}.ts`,
			indexStatus: index === 1 ? "?" : " ",
			workStatus: index === 1 ? "?" : "M",
			kind: index === 1 ? "untracked" : "modified",
		}));
		stubFetch({
			git: {
				ok: true,
				json: { success: true, data: { available: true, isRepo: true, root: CWD, branch: "main", files, commits: [] } },
			},
		});
		const onOpenGitDiff = vi.fn();
		const onOpenFile = vi.fn();
		renderBoard({ onOpenGitDiff, onOpenFile });

		await waitFor(() => expect(screen.getAllByTestId("board-artifact-item")).toHaveLength(5));
		const more = screen.getByTestId("board-more-artifacts");
		expect(more.textContent).toContain("展开其余产物");
		expect(more.textContent).toContain("2");
		expect(screen.queryByTestId("board-drawer-artifacts")).toBeNull();

		fireEvent.click(more);
		const drawer = await screen.findByTestId("board-drawer-artifacts");
		expect(within(drawer).getAllByTestId("board-artifact-item")).toHaveLength(2);
		expect(screen.getAllByTestId("board-artifact-item")).toHaveLength(7);

		fireEvent.click(screen.getAllByTestId("board-artifact-item")[0]!);
		expect(onOpenGitDiff).toHaveBeenCalledWith(expect.objectContaining({ path: "src/file-0.ts", mode: "worktree" }));
		fireEvent.click(screen.getAllByTestId("board-artifact-item")[1]!);
		expect(onOpenGitDiff).toHaveBeenLastCalledWith(expect.objectContaining({ path: "src/file-1.ts", mode: "untracked" }));
		expect(onOpenFile).not.toHaveBeenCalled();
	});

	it("shows session-written artifacts and fetches session messages as a fallback when props are empty", async () => {
		stubFetch({
			git: {
				ok: true,
				json: { success: true, data: { available: true, isRepo: true, root: CWD, branch: "main", files: [], commits: [] } },
			},
			sessions: {
				messages: [
					{
						role: "assistant",
						content: [
							{ type: "toolCall", id: "call-1", name: "write", arguments: { path: `${CWD}/src/new-file.ts` } },
							{ type: "toolResult", toolCallId: "call-1", text: "ok", patch: "@@ -0,0 +1,2 @@\n+const a = 1;\n+const b = 2;\n" },
						],
					},
				],
			},
		});
		const onOpenFile = vi.fn();
		renderBoard({ messages: [], tools: {}, onOpenFile });

		await waitFor(() => expect(screen.getAllByTestId("board-artifact-item")).toHaveLength(1));
		const row = screen.getByTestId("board-artifact-item");
		expect(row.textContent).toContain("new-file.ts");
		expect(row.textContent).toContain("+2");
		expect(screen.getByTestId("board-artifact-session").textContent).toBe("会话");
		expect(fetchCalls.some((call) => call.url.startsWith("/api/sessions/"))).toBe(true);

		fireEvent.click(row);
		expect(onOpenFile).toHaveBeenCalledWith("src/new-file.ts");
	});

	it("renders a placeholder project card without workspace and hides git info", () => {
		renderBoard({ cwd: "", workspaceName: "", sessionPath: "", hasSession: false });
		expect(screen.getByTestId("board-project-name").textContent).toBe("无项目");
		expect(screen.getByTestId("board-project-capsule").textContent).toBe("本机");
		expect(screen.queryByTestId("board-project-branch")).toBeNull();
		expect(screen.queryByTestId("board-project-stats")).toBeNull();
		expect(screen.getByTestId("board-git-empty").textContent).toContain("未选择工作区");
		expect(screen.getByTestId("board-rollup-git").textContent).toContain("非 Git 仓库");

		// __no_workspace__ 占位标识同样按「无项目」处理，不发起 Git / 看板请求
		cleanup();
		fetchCalls = [];
		renderBoard({ cwd: "__no_workspace__", workspaceName: "", sessionPath: "", hasSession: false });
		expect(screen.getByTestId("board-project-name").textContent).toBe("无项目");
		expect(screen.queryByTestId("board-project-stats")).toBeNull();
		expect(fetchCalls.some((call) => call.url.startsWith("/api/git") || call.url.startsWith("/api/board"))).toBe(false);
	});

	it("closes the docked drawer when switching side → floating, and keeps dock events for floating → side", () => {
		const events: string[] = [];
		const onDock = () => events.push("dock");
		const onCloseRequested = () => events.push("close");
		window.addEventListener("piweb:board-dock-requested", onDock);
		window.addEventListener("piweb:board-close-requested", onCloseRequested);
		try {
			renderBoard();
			// side → floating：打开悬浮轨的同时请求 DrawerPanel 关闭抽屉里的看板，避免两份看板并存
			fireEvent.click(screen.getByTestId("board-placement-toggle"));
			expect(getBoardStoreState().boardPlacement).toBe("floating");
			expect(getBoardStoreState().floatingBoardOpen).toBe(true);
			expect(events).toEqual(["close"]);
			events.length = 0;

			// 停靠态的关闭按钮：请求外层关闭抽屉，并确保悬浮轨不残留
			getBoardStoreState().setFloatingBoardOpen(true);
			fireEvent.click(screen.getByTestId("board-close"));
			expect(events).toEqual(["close"]);
			expect(getBoardStoreState().floatingBoardOpen).toBe(false);
			events.length = 0;

			cleanup();
			getBoardStoreState().setBoardPlacement("floating");
			getBoardStoreState().setFloatingBoardOpen(true);
			renderBoard({ placement: "floating" });
			// floating → side：关闭悬浮轨并请求停靠到右侧面板（维持现有 dock 事件），不再发 close-requested
			fireEvent.click(screen.getByTestId("board-placement-toggle"));
			expect(getBoardStoreState().boardPlacement).toBe("side");
			expect(getBoardStoreState().floatingBoardOpen).toBe(false);
			expect(events).toEqual(["dock"]);
			events.length = 0;

			// 悬浮态的关闭按钮：只收起悬浮轨，不派发事件
			getBoardStoreState().setFloatingBoardOpen(true);
			fireEvent.click(screen.getByTestId("board-close"));
			expect(getBoardStoreState().floatingBoardOpen).toBe(false);
			expect(events).toEqual([]);
		} finally {
			window.removeEventListener("piweb:board-dock-requested", onDock);
			window.removeEventListener("piweb:board-close-requested", onCloseRequested);
		}
	});

	it("sends force=1 only on the single manual refresh request and refetches without force afterwards", async () => {
		stubFetch();
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		const boardUrls = () => fetchCalls.filter((call) => call.url.startsWith("/api/board")).map((call) => call.url);
		const gitGets = () => fetchCalls.filter((call) => call.url.startsWith("/api/git") && (call.init?.method ?? "GET") === "GET");
		expect(boardUrls()).toEqual([`/api/board?cwd=${encodeURIComponent(CWD)}`]);
		expect(gitGets()).toHaveLength(1);

		fireEvent.click(screen.getByTestId("board-refresh"));
		await waitFor(() => expect(boardUrls()).toHaveLength(2));
		expect(boardUrls()[1]).toBe(`/api/board?cwd=${encodeURIComponent(CWD)}&force=1`);
		await waitFor(() => expect(gitGets()).toHaveLength(2));
		expect(gitGets().every((call) => !call.url.includes("force=1"))).toBe(true);

		// pull 成功后的自动刷新不带 force=1
		fireEvent.click(screen.getByTestId("board-git-pull"));
		await waitFor(() => expect(screen.getByTestId("board-git-note").textContent).toBe("已更新"));
		await waitFor(() => expect(boardUrls()).toHaveLength(3));
		expect(boardUrls()[2]).toBe(`/api/board?cwd=${encodeURIComponent(CWD)}`);
		expect(boardUrls().filter((url) => url.includes("force=1"))).toHaveLength(1);
	});

	it("refreshes the git summary when gitRefreshKey changes", async () => {
		let revision = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				const respond = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
				if (url.startsWith("/api/board")) {
					return respond({
						success: true,
						data: {
							git: { ...DEFAULT_BOARD_GIT, branch: `main-r${revision}`, changesCount: revision + 1, insertions: 10 + revision },
							items: [],
							fetchedAt: 1,
						},
					});
				}
				if (url.startsWith("/api/git")) {
					return respond({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: CWD,
							branch: `main-r${revision}`,
							upstream: "origin/main",
							ahead: 1,
							behind: 0,
							detached: false,
							files: DEFAULT_GIT_FILES,
							insertions: 10 + revision,
							deletions: 2,
							commits: [],
						},
					});
				}
				if (url.startsWith("/api/terminal")) {
					return respond({ success: true, data: { terminals: [], shells: [], cleanup: [], support: { available: true }, environment: {} } });
				}
				return respond({ success: true, data: { messages: [] } });
			}),
		);
		const { view, props } = renderBoard({ gitRefreshKey: "rev-0" });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main-r0"));
		expect(screen.getByTestId("board-project-branch").textContent).toContain("main-r0");
		expect(screen.getByTestId("board-project-stats").textContent).toContain("+10");

		revision = 1;
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardPanel {...props} gitRefreshKey="rev-1" />
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main-r1"));
		expect(screen.getByTestId("board-project-branch").textContent).toContain("main-r1");
		expect(screen.getByTestId("board-project-stats").textContent).toContain("+11");
	});

	it("never shows stale board data from the previous cwd while the new workspace is loading", async () => {
		const oldCwd = "/repo/old";
		const newCwd = "/repo/new";
		const pendingBoard = deferred<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
		const pendingGit = deferred<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				const respond = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
				if (url.includes(encodeURIComponent(newCwd))) {
					if (url.startsWith("/api/board")) return pendingBoard.promise;
					if (url.startsWith("/api/git")) return pendingGit.promise;
				}
				if (url.startsWith("/api/board")) {
					return respond({
						success: true,
						data: {
							git: { ...DEFAULT_BOARD_GIT, branch: "old-branch" },
							items: [makeStatusItem({ key: "old-pr", title: "Old PR" })],
							fetchedAt: 1,
						},
					});
				}
				if (url.startsWith("/api/git")) {
					return respond({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: oldCwd,
							branch: "old-branch",
							upstream: "origin/main",
							ahead: 0,
							behind: 0,
							detached: false,
							files: DEFAULT_GIT_FILES,
							commits: [],
						},
					});
				}
				return respond({ success: true, data: { terminals: [], shells: [], cleanup: [], support: { available: true }, environment: {} } });
			}),
		);
		const { view, props } = renderBoard({ cwd: oldCwd, workspaceName: "Old" });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("old-branch"));
		expect(screen.getByTestId("board-status-item").textContent).toContain("Old PR");

		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardPanel {...props} cwd={newCwd} workspaceName="New" />
			</I18nProvider>,
		);
		// 新 cwd 的数据尚未返回：旧项目的分支 / PR / 产物立即失效
		expect(screen.getByTestId("board-project-name").textContent).toBe("New");
		expect(screen.queryByTestId("board-project-branch")).toBeNull();
		expect(screen.queryByTestId("board-status-item")).toBeNull();
		expect(screen.queryByText(/old-branch/)).toBeNull();
		expect(screen.queryByText(/Old PR/)).toBeNull();
		expect(screen.queryAllByTestId("board-artifact-item")).toHaveLength(0);
		expect(screen.getByTestId("board-git-loading")).toBeTruthy();

		await act(async () => {
			pendingBoard.resolve({
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: {
						git: { ...DEFAULT_BOARD_GIT, branch: "new-branch" },
						items: [makeStatusItem({ key: "new-pr", title: "New PR" })],
						fetchedAt: 2,
					},
				}),
			});
			pendingGit.resolve({
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: {
						available: true,
						isRepo: true,
						root: newCwd,
						branch: "new-branch",
						upstream: "origin/main",
						ahead: 0,
						behind: 0,
						detached: false,
						files: DEFAULT_GIT_FILES,
						commits: [],
					},
				}),
			});
		});
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("new-branch"));
		expect(screen.getByTestId("board-status-item").textContent).toContain("New PR");
		expect(screen.queryByText(/old-branch/)).toBeNull();
	});

	it("clears fallback session artifacts immediately when sessionPath switches", async () => {
		const s1 = "/sessions/s1.jsonl";
		const s2 = "/sessions/s2.jsonl";
		const pendingS2 = deferred<{ ok: boolean; status: number; json: () => Promise<unknown> }>();
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				const respond = (json: unknown) => ({ ok: true, status: 200, json: async () => json });
				if (url.startsWith("/api/board")) {
					return respond({
						success: true,
						data: { git: { ...DEFAULT_BOARD_GIT, changesCount: 0, insertions: 0, deletions: 0 }, items: [], fetchedAt: 1 },
					});
				}
				if (url.startsWith("/api/git")) {
					return respond({
						success: true,
						data: { available: true, isRepo: true, root: CWD, branch: "main", upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: [] },
					});
				}
				if (url.startsWith("/api/terminal")) {
					return respond({ success: true, data: { terminals: [], shells: [], cleanup: [], support: { available: true }, environment: {} } });
				}
				if (url.startsWith("/api/sessions/")) {
					if (url.includes(encodeSessionId(s2))) return pendingS2.promise;
					return respond({ success: true, data: { cwd: CWD, name: "s1", messages: [writeMessage(`${CWD}/src/old-session.ts`)], historyPage: {} } });
				}
				return respond({ success: false, error: "not mocked" });
			}),
		);
		const { view, props } = renderBoard({ sessionPath: s1 });
		await waitFor(() => expect(screen.getByTestId("board-artifact-item").textContent).toContain("old-session.ts"));

		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardPanel {...props} sessionPath={s2} />
			</I18nProvider>,
		);
		// 新会话的冷读响应尚未返回：上一会话的产物立即清空
		expect(screen.queryByTestId("board-artifact-item")).toBeNull();
		expect(screen.queryByText(/old-session\.ts/)).toBeNull();

		await act(async () => {
			pendingS2.resolve({
				ok: true,
				status: 200,
				json: async () => ({ success: true, data: { cwd: CWD, name: "s2", messages: [writeMessage(`${CWD}/src/new-session.ts`)], historyPage: {} } }),
			});
		});
		await waitFor(() => expect(screen.getByTestId("board-artifact-item").textContent).toContain("new-session.ts"));
		expect(screen.queryByText(/old-session\.ts/)).toBeNull();
	});

	it("omits or deactivates actions without handlers instead of leaving inert buttons", async () => {
		renderBoard({ attentionDialogs: [{ id: "a1", title: "确认执行命令", message: "允许运行?" }] });
		await waitFor(() => expect(screen.getAllByTestId("board-artifact-item")).toHaveLength(2));

		// 项目卡：没有跳转回调时不渲染「打开 Git / 打开终端」，复制路径仍可用
		fireEvent.click(screen.getByTestId("board-project-toggle"));
		expect(screen.queryByTestId("board-project-open-git")).toBeNull();
		expect(screen.queryByTestId("board-project-open-terminal")).toBeNull();
		expect(screen.getByTestId("board-project-copy")).toBeTruthy();

		// Git：没有 onOpenGitDiff 时不渲染 Diff 按钮；没有跳转回调时分支行不是按钮
		expect(screen.queryByTestId("board-git-diff")).toBeNull();
		expect(screen.queryByTestId("board-git-branch-hit")).toBeNull();

		// 智能体：没有 onFocusAttention 时待答行不是按钮
		expect(screen.getByTestId("board-agent-attention")).toBeTruthy();
		expect(screen.queryByTestId("board-agent-attention-hit")).toBeNull();

		// 产物：既没有 onOpenGitDiff 也没有 onOpenFile 时渲染为静态行（div），不是无效按钮
		const staticRows = screen.getAllByTestId("board-artifact-item");
		expect(staticRows.every((row) => row.tagName === "DIV" && row.getAttribute("data-static") === "true")).toBe(true);

		// 回调齐全时全部变为可交互
		cleanup();
		stubFetch();
		renderBoard({
			attentionDialogs: [{ id: "a1", title: "确认执行命令", message: "允许运行?" }],
			onOpenFile: vi.fn(),
			onOpenGitDiff: vi.fn(),
			onOpenGitPane: vi.fn(),
			onOpenTerminal: vi.fn(),
			onFocusAttention: vi.fn(),
		});
		await waitFor(() => expect(screen.getAllByTestId("board-artifact-item")).toHaveLength(2));
		fireEvent.click(screen.getByTestId("board-project-toggle"));
		expect(screen.getByTestId("board-project-open-git")).toBeTruthy();
		expect(screen.getByTestId("board-project-open-terminal")).toBeTruthy();
		expect(screen.getByTestId("board-git-diff")).toBeTruthy();
		expect(screen.getByTestId("board-git-branch-hit")).toBeTruthy();
		expect(screen.getByTestId("board-agent-attention-hit")).toBeTruthy();
		expect(screen.getAllByTestId("board-artifact-item").every((row) => row.tagName === "BUTTON")).toBe(true);
	});

	it("keeps the Diff button visible but disabled when a git repo has no changes", async () => {
		stubFetch({
			board: {
				ok: true,
				json: { success: true, data: { git: { ...DEFAULT_BOARD_GIT, changesCount: 0, insertions: 0, deletions: 0 }, items: [], fetchedAt: 1 } },
			},
			git: {
				ok: true,
				json: { success: true, data: { available: true, isRepo: true, root: CWD, branch: "main", upstream: "origin/main", ahead: 0, behind: 0, detached: false, files: [], commits: [] } },
			},
		});
		renderBoard({ onOpenGitDiff: vi.fn() });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		const diff = screen.getByTestId("board-git-diff") as HTMLButtonElement;
		expect(diff.textContent).toBe("Diff");
		expect(diff.disabled).toBe(true);
		expect(screen.getByTestId("board-git-stats").textContent).toContain("工作区干净");
	});
});

describe("BoardFloatingRail", () => {
	it("renders nothing unless floating placement is open, and renders BoardPanel when open", () => {
		const props = baseProps();
		const view = render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...props} />
			</I18nProvider>,
		);
		expect(screen.queryByTestId("board-floating-rail")).toBeNull();
		expect(view.container.firstChild).toBeNull();

		act(() => {
			getBoardStoreState().setBoardPlacement("floating");
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		const rail = screen.getByTestId("board-floating-rail");
		expect(rail.style.width).toBe("320px");
		// 窄屏保护：宽度与高度都被限制在容器 / 视口内（不超出视口）
		expect(rail.style.maxWidth).toContain("100vw");
		expect(rail.style.maxWidth).toContain("100% - 24px");
		expect(rail.style.maxHeight).toContain("100dvh");
		const panel = screen.getByTestId("board-panel");
		expect(panel.getAttribute("data-placement")).toBe("floating");
		expect(screen.getByTestId("board-project-card").getAttribute("data-card")).toBe("true");
	});

	it("resizes with the left handle (keyboard + double click reset) and persists width", () => {
		act(() => {
			getBoardStoreState().setBoardPlacement("floating");
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		render(
			<I18nProvider initialLang="zh">
				<BoardFloatingRail {...baseProps()} />
			</I18nProvider>,
		);
		const rail = screen.getByTestId("board-floating-rail");
		const handle = screen.getByTestId("board-rail-resize");
		expect(rail.style.width).toBe("320px");
		fireEvent.keyDown(handle, { key: "ArrowLeft" });
		expect(rail.style.width).toBe("336px");
		expect(localStorage.getItem("piweb.boardRailWidth")).toBe("336");
		fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(rail.style.width).toBe("320px");
		fireEvent.doubleClick(handle);
		expect(rail.style.width).toBe("320px");
		expect(localStorage.getItem("piweb.boardRailWidth")).toBe("320");
	});

	it("docks to the side panel from the floating rail and notifies listeners", () => {
		act(() => {
			getBoardStoreState().setBoardPlacement("floating");
			getBoardStoreState().setFloatingBoardOpen(true);
		});
		const onDock = vi.fn();
		window.addEventListener("piweb:board-dock-requested", onDock);
		try {
			render(
				<I18nProvider initialLang="zh">
					<BoardFloatingRail {...baseProps()} />
				</I18nProvider>,
			);
			const toggle = screen.getByTestId("board-placement-toggle");
			expect(toggle.getAttribute("title")).toBe("停靠到右侧面板");
			fireEvent.click(toggle);
			expect(getBoardStoreState().boardPlacement).toBe("side");
			expect(getBoardStoreState().floatingBoardOpen).toBe(false);
			expect(onDock).toHaveBeenCalledTimes(1);
			expect(screen.queryByTestId("board-floating-rail")).toBeNull();
		} finally {
			window.removeEventListener("piweb:board-dock-requested", onDock);
		}
	});
});
