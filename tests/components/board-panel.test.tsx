// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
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
	interruptTerminal: vi.fn(async (scopeKey: string, id: string) => ({
		id,
		sessionPath: scopeKey,
		title: "dev",
		shell: { path: "/bin/sh", name: "sh", args: [] },
		cwd: "/repo/demo",
		cols: 80,
		rows: 24,
		state: "running" as const,
		exitCode: null,
	})),
}));

vi.mock("@/lib/terminal-client", () => ({
	useTerminalStore: () => terminalMock.state,
	terminalsForScope: (state: { byScope: Record<string, TerminalInfo[]> }, scopeKey: string) => state.byScope[scopeKey] ?? [],
	retainTerminalStream: terminalMock.retainTerminalStream,
	refreshTerminalState: terminalMock.refreshTerminalState,
	fetchTerminalSnapshot: terminalMock.fetchTerminalSnapshot,
	closeTerminalTab: terminalMock.closeTerminalTab,
	interruptTerminal: terminalMock.interruptTerminal,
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

const DEFAULT_COMMITS = [
	{ hash: "abc1234", subject: "feat: init", author: "dev", relative: "2026-12-01 10:00" },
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
					json: { success: true, data: { git: DEFAULT_BOARD_GIT, githubRepo: "owner/repo", items: [], fetchedAt: 1 } },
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
							defaultBranch: "main",
							githubRepo: "owner/repo",
							files: DEFAULT_GIT_FILES,
							commits: DEFAULT_COMMITS,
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
	terminalMock.interruptTerminal.mockClear();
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
	it("renders the three core cards by default and hides empty agents / status / artifacts", async () => {
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: {
						git: { ...DEFAULT_BOARD_GIT, changesCount: 0, insertions: 0, deletions: 0, ahead: 0, behind: 0 },
						githubRepo: "owner/repo",
						items: [],
						fetchedAt: 1,
					},
				},
			},
			git: {
				ok: true,
				json: {
					success: true,
					data: {
						available: true,
						isRepo: true,
						root: CWD,
						branch: "main",
						upstream: "origin/main",
						ahead: 0,
						behind: 0,
						detached: false,
						defaultBranch: "main",
						githubRepo: "owner/repo",
						files: [],
						commits: DEFAULT_COMMITS,
					},
				},
			},
		});
		renderBoard();

		// 默认无智能体、无 PR/Issue、无文件产物时只渲染 Git 与终端两张分区卡（加顶部项目卡共三张）
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		expect(sectionIdsInDom()).toEqual(["git", "terminals"]);
		expect(screen.queryByTestId("board-toolbar")).toBeNull();
		expect(screen.queryByTestId("board-section-agents")).toBeNull();
		expect(screen.queryByTestId("board-section-status")).toBeNull();
		expect(screen.queryByTestId("board-section-artifacts")).toBeNull();

		// 顶部项目卡：项目名、徽章、路径，无上下文数据不显示百分比胶囊，不重复显示 Git 统计
		expect(screen.getByTestId("board-project-name").textContent).toBe("Demo");
		expect(screen.getByTestId("board-project-capsule").textContent).toBe("本机 · 主工作区");
		expect(screen.getByTestId("board-project-branch").textContent).toContain("main");
		expect(screen.getByTestId("board-project-path").textContent).toBe(CWD);
		expect(screen.queryByTestId("board-project-context")).toBeNull();
		expect(screen.queryByTestId("board-project-stats")).toBeNull();

		// Git 卡：主工作区小标签、灰色工作区干净、零值 ↑0 ↓0 不显示
		expect(screen.getByTestId("board-git-workspace-tag").textContent).toBe("主工作区");
		expect(screen.getByTestId("board-git-stats").textContent).toContain("工作区干净");
		expect(screen.queryByTestId("board-git-aheadbehind")).toBeNull();
		expect(screen.getByTestId("board-git-stats").parentElement?.parentElement?.getAttribute("title")).toContain("origin/main");

		// 2×2 按钮顺序：更新 / 推送 / 创建 PR / Diff
		const actionButtons = within(screen.getByTestId("board-git-actions")).getAllByRole("button");
		expect(actionButtons.map((btn) => btn.textContent)).toEqual(["更新", "推送", "创建 PR", "Diff"]);

		// 终端卡：无活跃或失败任务时默认收起并带 inert 隔离，摘要显示真实状态
		const termToggle = screen.getByTestId("board-toggle-terminals");
		const termBody = screen.getByTestId("board-body-terminals");
		expect(termToggle.getAttribute("aria-expanded")).toBe("false");
		expect(termBody.getAttribute("data-open")).toBe("false");
		expect(termBody.getAttribute("aria-hidden")).toBe("true");
		expect(termBody.hasAttribute("inert")).toBe(true);
		expect(screen.getByTestId("board-rollup-terminals").textContent).toContain("无终端");
	});

	it("toggles section collapse smoothly with inert accessibility isolation and persists in board store", async () => {
		const now = Date.now();
		const tools: Record<string, OverviewToolSnapshot> = {
			run1: { name: "bash", args: { command: "npm test" }, state: "running", startedAt: now - 1000 },
		};
		renderBoard({ tools });

		const toggle = screen.getByTestId("board-toggle-agents");
		const body = screen.getByTestId("board-body-agents");
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(body.getAttribute("data-open")).toBe("true");
		expect(body.getAttribute("aria-hidden")).toBe("false");
		expect(body.hasAttribute("inert")).toBe(false);

		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(body.getAttribute("data-open")).toBe("false");
		expect(body.getAttribute("aria-hidden")).toBe("true");
		expect(body.hasAttribute("inert")).toBe(true);
		expect(getBoardStoreState().collapsedSections.agents).toBe(true);

		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(body.getAttribute("data-open")).toBe("true");
		expect(body.hasAttribute("inert")).toBe(false);
		expect(getBoardStoreState().collapsedSections.agents).toBe(false);
	});

	it("reorders visible sections with keyboard skipping hidden cards and resets order from project details", async () => {
		// 仅 git 与 terminals 可见（agents / status / artifacts 自动隐藏）
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, changesCount: 0, insertions: 0, deletions: 0 }, items: [], fetchedAt: 1 },
				},
			},
			git: {
				ok: true,
				json: {
					success: true,
					data: { available: true, isRepo: true, root: CWD, branch: "main", upstream: "origin/main", ahead: 0, behind: 0, detached: false, files: [], commits: DEFAULT_COMMITS },
				},
			},
		});
		renderBoard();
		await waitFor(() => expect(sectionIdsInDom()).toEqual(["git", "terminals"]));

		// 按一次 ArrowUp 直接跳过隐藏的 agents，把 terminals 移到 git 之前
		const grip = screen.getByTestId("board-drag-terminals");
		grip.focus();
		fireEvent.keyDown(grip, { key: "ArrowUp" });
		expect(sectionIdsInDom()).toEqual(["terminals", "git"]);
		expect(getBoardStoreState().sectionOrder.indexOf("terminals")).toBeLessThan(getBoardStoreState().sectionOrder.indexOf("git"));

		// 展开项目卡详情，可见恢复默认顺序按钮
		fireEvent.click(screen.getByTestId("board-project-toggle"));
		const reset = screen.getByTestId("board-reset-order");
		fireEvent.click(reset);
		expect(sectionIdsInDom()).toEqual(["git", "terminals"]);
		expect(screen.queryByTestId("board-reset-order")).toBeNull();
	});

	it("reorders all five sections when all have valid content via keyboard and drag-and-drop", async () => {
		const now = Date.now();
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: {
						git: DEFAULT_BOARD_GIT,
						items: [makeStatusItem({ key: "pr-12", title: "PR 12" })],
						fetchedAt: 1,
					},
				},
			},
		});
		renderBoard({
			tools: { run1: { name: "bash", args: { command: "npm test" }, state: "running", startedAt: now - 1000 } },
		});

		await waitFor(() => expect(sectionIdsInDom()).toEqual(["git", "agents", "terminals", "status", "artifacts"]));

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
		const drawer = screen.getByTestId("board-drawer-agents");
		expect(drawer.getAttribute("data-open")).toBe("false");
		expect(drawer.hasAttribute("inert")).toBe(true);

		fireEvent.click(more);
		expect(drawer.getAttribute("data-open")).toBe("true");
		expect(drawer.hasAttribute("inert")).toBe(false);
		const ended = within(drawer).getAllByTestId("board-agent-ended-item");
		expect(ended).toHaveLength(2);
		expect(ended.some((row) => row.textContent?.includes("失败"))).toBe(true);
		expect(ended[0]!.textContent).toContain("edit");

		fireEvent.click(more);
		expect(drawer.getAttribute("data-open")).toBe("false");
		expect(drawer.hasAttribute("inert")).toBe(true);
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
			expect(screen.getByTestId("board-drawer-agents").getAttribute("data-open")).toBe("true");
			expect(screen.getByTestId("board-more-agents").getAttribute("aria-expanded")).toBe("true");

			act(() => {
				vi.advanceTimersByTime(4100);
			});
			expect(screen.getByTestId("board-drawer-agents").getAttribute("data-open")).toBe("false");
			expect(screen.getByTestId("board-more-agents").getAttribute("aria-expanded")).toBe("false");
		} finally {
			vi.useRealTimers();
		}
	});

	it("pauses the 3s terminal polling while document is hidden and resumes when visible", () => {
		terminalMock.state.byScope = {
			[SCOPE_KEY]: [makeTerminal({ id: "t-poll", startedAt: Date.now() })],
		};
		vi.useFakeTimers();
		const hiddenSpy = vi.spyOn(document, "hidden", "get");
		try {
			renderBoard();
			terminalMock.refreshTerminalState.mockClear();
			hiddenSpy.mockReturnValue(true);
			act(() => {
				vi.advanceTimersByTime(6500);
			});
			expect(terminalMock.refreshTerminalState).not.toHaveBeenCalled();

			hiddenSpy.mockReturnValue(false);
			act(() => {
				vi.advanceTimersByTime(3000);
			});
			expect(terminalMock.refreshTerminalState).toHaveBeenCalledTimes(1);
		} finally {
			hiddenSpy.mockRestore();
			vi.useRealTimers();
		}
	});

	it("does not auto-peek the agents more drawer when a tool finishes into the main area (no active tools, >5 ended)", async () => {
		const now = Date.now();
		const finishedAt = (offset: number): OverviewToolSnapshot => ({
			name: "bash", args: { command: `cmd-${offset}` }, state: "done", startedAt: now - 100_000 + offset * 1000, endedAt: now - 50_000 + offset * 1000,
		});
		// 无 active 工具，7 个已完成工具：主区显示前 3 个（p1..p3），抽屉折叠 p4..p7
		const initialTools: Record<string, OverviewToolSnapshot> = {
			p1: finishedAt(10), p2: finishedAt(9), p3: finishedAt(8), p4: finishedAt(7), p5: finishedAt(6), p6: finishedAt(5), p7: finishedAt(4),
		};
		// 再跑一个新工具 runNew
		const { view, props } = renderBoard({
			tools: { ...initialTools, runNew: { name: "bash", args: { command: "new-cmd" }, state: "running", startedAt: now - 1000 } },
		});
		expect(screen.queryByTestId("board-drawer-agents")?.getAttribute("data-open") ?? "false").toBe("false");

		// runNew 结束后不再有任何 active 工具：主区展示前 3 个已结束工具（runNew/p1/p2），runNew 不会进入折叠抽屉
		const afterFinish: Record<string, OverviewToolSnapshot> = {
			...initialTools,
			runNew: { name: "bash", args: { command: "new-cmd" }, state: "done", startedAt: now - 1000, endedAt: now },
		};
		vi.useFakeTimers();
		try {
			view.rerender(
				<I18nProvider initialLang="zh">
					<BoardPanel {...props} tools={afterFinish} />
				</I18nProvider>,
			);
			await act(async () => {});
			// 旧口径把全部 finishedTools 当折叠键，会把刚进入主区的 runNew 误判为「从主区移入抽屉」而弹开 4 秒
			expect(screen.queryByTestId("board-drawer-agents")?.getAttribute("data-open") ?? "false").toBe("false");
			expect(getBoardStoreState().moreDrawerOpen.agents).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("still auto-peeks the agents more drawer when a running tool genuinely moves into the folded drawer", async () => {
		const now = Date.now();
		// 两个运行中工具 + 2 个已结束工具：runA 结束后仍在 activeCount > 0 状态，进入折叠抽屉（全部 finishedTools）
		const { view, props } = renderBoard({
			tools: {
				runA: { name: "bash", args: { command: "a" }, state: "running", startedAt: now - 3000 },
				runB: { name: "bash", args: { command: "b" }, state: "running", startedAt: now - 2000 },
				done1: { name: "read", args: { path: "1" }, state: "done", startedAt: now - 9000, endedAt: now - 8000 },
				done2: { name: "read", args: { path: "2" }, state: "done", startedAt: now - 8000, endedAt: now - 7000 },
			},
		});
		expect(screen.queryByTestId("board-drawer-agents")?.getAttribute("data-open") ?? "false").toBe("false");
		vi.useFakeTimers();
		try {
			view.rerender(
				<I18nProvider initialLang="zh">
					<BoardPanel {...props} tools={{
						runA: { name: "bash", args: { command: "a" }, state: "done", startedAt: now - 3000, endedAt: now },
						runB: { name: "bash", args: { command: "b" }, state: "running", startedAt: now - 2000 },
						done1: { name: "read", args: { path: "1" }, state: "done", startedAt: now - 9000, endedAt: now - 8000 },
						done2: { name: "read", args: { path: "2" }, state: "done", startedAt: now - 8000, endedAt: now - 7000 },
					}} />
				</I18nProvider>,
			);
			await act(async () => {});
			expect(screen.getByTestId("board-drawer-agents").getAttribute("data-open")).toBe("true");
		} finally {
			vi.useRealTimers();
		}
	});

	it("uses single-layer fallback for agents when only a few ended tools exist", () => {
		const now = Date.now();
		const tools: Record<string, OverviewToolSnapshot> = {
			done1: { name: "read", args: { path: "src/a.ts" }, state: "done", startedAt: now - 9000, endedAt: now - 7000 },
			done2: { name: "bash", args: { command: "ls" }, state: "done", startedAt: now - 6000, endedAt: now - 3000 },
		};
		renderBoard({ tools });
		expect(screen.getByTestId("board-toggle-agents").textContent).toContain("智能体活动");
		expect(screen.getAllByTestId("board-agent-ended-item")).toHaveLength(2);
		expect(screen.queryByTestId("board-more-agents")).toBeNull();
		expect(screen.queryByTestId("board-agents-empty")).toBeNull();
	});

	it("orders cold-session model tool activity without endedAt by most-recent-first without inventing durations", () => {
		const tools: Record<string, OverviewToolSnapshot> = {
			t1: { name: "read", args: { path: "src/oldest-1.ts" }, state: "done" },
			t2: { name: "read", args: { path: "src/oldest-2.ts" }, state: "done" },
			t3: { name: "bash", args: { command: "echo oldest-3" }, state: "done" },
			t4: { name: "grep", args: { pattern: "middle-4" }, state: "done" },
			t5: { name: "bash", args: { command: "npm run lint" }, state: "done" },
			t6: { name: "edit", args: { path: "src/recent-6.ts" }, state: "done" },
			t7: { name: "bash", args: { command: "npm test" }, state: "done", isError: true },
		};
		renderBoard({ tools });

		expect(screen.getByTestId("board-section-agents").getAttribute("aria-label")).toBe("智能体活动");
		const drawer = screen.getByTestId("board-drawer-agents");
		const mainEnded = screen.getAllByTestId("board-agent-ended-item").filter((row) => !drawer.contains(row));
		expect(mainEnded).toHaveLength(3);
		expect(mainEnded[0]!.textContent).toContain("npm test");
		expect(mainEnded[0]!.textContent).toContain("失败");
		expect(mainEnded[1]!.textContent).toContain("src/recent-6.ts");
		expect(mainEnded[2]!.textContent).toContain("npm run lint");
		expect(mainEnded.every((row) => !row.textContent?.includes("0秒"))).toBe(true);

		fireEvent.click(screen.getByTestId("board-more-agents"));
		const folded = within(drawer).getAllByTestId("board-agent-ended-item");
		expect(folded).toHaveLength(4);
		expect(folded[0]!.textContent).toContain("middle-4");
		expect(folded[3]!.textContent).toContain("src/oldest-1.ts");

		// 英文模式下同样按「Agent activity」表达而非独立智能体
		cleanup();
		render(
			<I18nProvider initialLang="en">
				<BoardPanel {...baseProps({ tools: { t1: { name: "bash", args: { command: "ls" }, state: "done" } } })} />
			</I18nProvider>,
		);
		expect(screen.getByTestId("board-toggle-agents").textContent).toContain("Agent activity");
	});

	it("expands terminals automatically when active or failed terminals exist, supports two-click stop, and keeps ended collapsed when idle", async () => {
		const now = Date.now();
		const onOpenTerminal = vi.fn();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t1", title: "dev server", processName: "npm", pid: 1234, state: "running", startedAt: now - 60_000 }),
			makeTerminal({ id: "t2", title: "clean exit", state: "exited", exitCode: 0, startedAt: now - 120_000 }),
			makeTerminal({ id: "t3", title: "bad exit", state: "exited", exitCode: 2, startedAt: now - 110_000 }),
			makeTerminal({ id: "t4", title: "broken", state: "failed", error: "spawn failed", startedAt: now - 100_000 }),
		];
		renderBoard({ onOpenTerminal });

		// 有运行中终端时默认展开
		expect(screen.getByTestId("board-toggle-terminals").getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("board-body-terminals").getAttribute("data-open")).toBe("true");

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

		// 右上「运行记录」按钮只展开当前会话已有终端记录，不直接调用 onOpenTerminal
		const historyBtn = screen.getByTestId("board-term-history");
		const drawer = screen.getByTestId("board-drawer-terminals");
		expect(drawer.getAttribute("data-open")).toBe("false");
		expect(historyBtn.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(historyBtn);
		expect(onOpenTerminal).not.toHaveBeenCalled();
		expect(drawer.getAttribute("data-open")).toBe("true");
		expect(historyBtn.getAttribute("aria-expanded")).toBe("true");
		const ended = within(drawer).getAllByTestId("board-term-ended");
		expect(ended).toHaveLength(3);
		expect(ended[0]!.textContent).toContain("失败");
		expect(ended.some((row) => row.textContent?.includes("退出码 2"))).toBe(true);

		// 明确点击其中一条终端记录才调用 onOpenTerminal(id)
		fireEvent.click(within(drawer).getAllByTestId("board-term-ended-hit")[0]!);
		expect(onOpenTerminal).toHaveBeenCalledTimes(1);
		expect(onOpenTerminal).toHaveBeenCalledWith("t4");

		// 再次点击「运行记录」按钮关闭抽屉，折叠分区后再点「运行记录」能同时展开分区与已结束抽屉
		fireEvent.click(historyBtn);
		expect(drawer.getAttribute("data-open")).toBe("false");
		expect(historyBtn.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(screen.getByTestId("board-toggle-terminals"));
		expect(screen.getByTestId("board-body-terminals").getAttribute("data-open")).toBe("false");
		fireEvent.click(historyBtn);
		expect(screen.getByTestId("board-body-terminals").getAttribute("data-open")).toBe("true");
		expect(drawer.getAttribute("data-open")).toBe("true");
		expect(historyBtn.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(more);
		expect(drawer.getAttribute("data-open")).toBe("false");
		fireEvent.click(more);
		expect(drawer.getAttribute("data-open")).toBe("true");

		// 「停止」发送 Ctrl+C 中断（不关闭终端）；「关闭」两击确认才调用 closeTerminalTab
		const stop = screen.getByTestId("board-term-stop-t1");
		expect(stop.textContent).toContain("停止");
		fireEvent.click(stop);
		await waitFor(() => expect(terminalMock.interruptTerminal).toHaveBeenCalledWith(SCOPE_KEY, "t1"));
		expect(terminalMock.closeTerminalTab).not.toHaveBeenCalled();

		const close = screen.getByTestId("board-term-close-t1");
		fireEvent.click(close);
		expect(close.getAttribute("data-close-state") ?? close.getAttribute("data-stop-state")).toBe("armed");
		expect(terminalMock.closeTerminalTab).not.toHaveBeenCalled();

		fireEvent.click(close);
		await waitFor(() =>
			expect(terminalMock.closeTerminalTab).toHaveBeenCalledWith(SCOPE_KEY, "t1", { optimistic: false }),
		);
	});

	it("keeps cleanly exited terminals collapsed by default with real history summary and allows expanding to open terminal", () => {
		const onOpenTerminal = vi.fn();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t9", title: "build", state: "exited", exitCode: 0, startedAt: 1000 }),
		];
		renderBoard({ onOpenTerminal });

		// 无活跃与错误项：默认收起，但摘要显示真实「已结束 · 1」
		const toggle = screen.getByTestId("board-toggle-terminals");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.getByTestId("board-rollup-terminals").textContent).toContain("已结束 · 1");

		// 展开后单层回退并可点开对应终端
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getAllByTestId("board-term-ended")).toHaveLength(1);
		expect(screen.queryByTestId("board-more-terminals")).toBeNull();
		fireEvent.click(screen.getByTestId("board-term-ended-hit"));
		expect(onOpenTerminal).toHaveBeenCalledWith("t9");
	});

	it("handles terminal run-history button across empty, single-layer ended, and active-only states without creating blank terminals", () => {
		const onOpenTerminal = vi.fn();
		const onOpenDrawerSection = vi.fn();

		// 1) 空状态：无终端记录时隐藏「运行记录」按钮，不触发任何打开回调
		renderBoard({ onOpenTerminal, onOpenDrawerSection });
		expect(screen.queryByTestId("board-term-history")).toBeNull();
		expect(onOpenTerminal).not.toHaveBeenCalled();
		expect(onOpenDrawerSection).not.toHaveBeenCalled();

		// 2) singleLayer（仅已结束终端，默认收起）：点「运行记录」展开查看已结束行，再点击才打开对应终端
		cleanup();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t9", title: "build", state: "exited", exitCode: 0, startedAt: 1000 }),
		];
		renderBoard({ onOpenTerminal, onOpenDrawerSection });
		const singleToggle = screen.getByTestId("board-toggle-terminals");
		const singleHistoryBtn = screen.getByTestId("board-term-history");
		expect(singleToggle.getAttribute("aria-expanded")).toBe("false");
		expect(singleHistoryBtn.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(singleHistoryBtn);
		expect(onOpenTerminal).not.toHaveBeenCalled();
		expect(onOpenDrawerSection).not.toHaveBeenCalled();
		expect(singleToggle.getAttribute("aria-expanded")).toBe("true");
		expect(singleHistoryBtn.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("board-term-ended").textContent).toContain("build");

		fireEvent.click(screen.getByTestId("board-term-ended-hit"));
		expect(onOpenTerminal).toHaveBeenCalledWith("t9");
		onOpenTerminal.mockClear();

		fireEvent.click(singleHistoryBtn);
		expect(singleToggle.getAttribute("aria-expanded")).toBe("false");

		// 3) 仅运行中终端（无已结束记录）：点「运行记录」保留活跃项并展示可关闭的内嵌提示，折叠后再点先展开活跃项
		cleanup();
		resetBoardStore();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t1", title: "dev", processName: "vite", state: "running", startedAt: Date.now() - 5000 }),
		];
		renderBoard({ onOpenTerminal, onOpenDrawerSection });
		const activeHistoryBtn = screen.getByTestId("board-term-history");
		expect(screen.getByTestId("board-term-active").textContent).toContain("vite");
		expect(screen.queryByTestId("board-term-history-empty")).toBeNull();

		fireEvent.click(activeHistoryBtn);
		expect(onOpenTerminal).not.toHaveBeenCalled();
		expect(onOpenDrawerSection).not.toHaveBeenCalled();
		expect(screen.getByTestId("board-term-active")).toBeTruthy();
		expect(screen.getByTestId("board-term-history-empty")).toBeTruthy();
		expect(activeHistoryBtn.getAttribute("aria-expanded")).toBe("true");

		fireEvent.click(screen.getByTestId("board-term-history-close"));
		expect(screen.queryByTestId("board-term-history-empty")).toBeNull();
		expect(activeHistoryBtn.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(screen.getByTestId("board-toggle-terminals"));
		expect(screen.getByTestId("board-toggle-terminals").getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(activeHistoryBtn);
		expect(screen.getByTestId("board-toggle-terminals").getAttribute("aria-expanded")).toBe("true");
		expect(onOpenTerminal).not.toHaveBeenCalled();

		fireEvent.click(screen.getByTestId("board-term-active-hit"));
		expect(onOpenTerminal).toHaveBeenCalledWith("t1");
	});

	it("auto-expands terminals when a failed terminal exists even without active terminals", () => {
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t4", title: "broken", state: "failed", error: "spawn failed", startedAt: 1000 }),
		];
		renderBoard();
		expect(screen.getByTestId("board-toggle-terminals").getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("board-term-ended").textContent).toContain("失败");
	});

	it("opens GitHub PR / Issue rows in a new window, prioritizes current branch PRs, and collapses stale-only issues", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		const now = Date.now();
		const items: BoardStatusItem[] = [
			makeStatusItem({ key: "pr-12", kind: "pull", number: 12, title: "Fix board layout", head: "feat/board", base: "main", priority: 10, updatedAt: now - 3_600_000 }),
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
				updatedAt: now - 3_600_000,
			}),
			makeStatusItem({ key: "pr-3", number: 3, title: "Old merged PR", stateLabel: "已合并", tone: "merged", priority: 99, updatedAt: now - 3_600_000 }),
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
		const drawer = screen.getByTestId("board-drawer-status");
		expect(drawer.getAttribute("data-open")).toBe("false");
		fireEvent.click(more);
		expect(drawer.getAttribute("data-open")).toBe("true");
		expect(within(drawer).getAllByTestId("board-status-folded-item")).toHaveLength(1);
		expect(drawer.textContent).toContain("Old merged PR");

		fireEvent.click(screen.getAllByTestId("board-status-item-hit")[0]!);
		expect(openSpy).toHaveBeenCalledWith("https://github.com/o/r/pull/12", "_blank", "noopener,noreferrer");

		// 若只有超过 14 天的旧 Issue（无 PR 或近期 Issue），状态卡保留可访问入口但默认紧凑折叠并限制预览数
		cleanup();
		const oldTime = now - 30 * 24 * 60 * 60 * 1000;
		const oldIssues: BoardStatusItem[] = Array.from({ length: 6 }, (_, index) =>
			makeStatusItem({
				key: `issue-old-${index}`,
				kind: "issue",
				number: 100 + index,
				title: `Old issue ${index}`,
				url: `https://github.com/o/r/issues/${100 + index}`,
				stateLabel: "打开",
				tone: "success",
				updatedAt: oldTime,
				priority: 15,
			}),
		);
		stubFetch({
			board: { ok: true, json: { success: true, data: { git: DEFAULT_BOARD_GIT, items: oldIssues, fetchedAt: 1 } } },
		});
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-section-status")).toBeTruthy());
		expect(screen.getByTestId("board-toggle-status").getAttribute("aria-expanded")).toBe("false");
		expect(screen.getByTestId("board-rollup-status").textContent).toContain("6 打开");
		fireEvent.click(screen.getByTestId("board-toggle-status"));
		expect(screen.getAllByTestId("board-status-item")).toHaveLength(2);
		expect(screen.getByTestId("board-more-status").textContent).toContain("4");
	});

	it("mounts ContextMeter in the project card capsule and opens the inspector without crashing", async () => {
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

	it("keeps the project card context capsule borderless until pointer hover", () => {
		const css = readFileSync(path.join(process.cwd(), "src/components/board/BoardPanel.module.css"), "utf8");
		const baseRule = css.match(/\.ctxPill\s*\{[^}]*\}/)?.[0] ?? "";
		expect(baseRule).toContain("border: 0;");
		expect(baseRule).toContain("background: transparent;");
		expect(baseRule).toContain("box-shadow: none;");
		const hoverBlock = css.match(/@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
		expect(hoverBlock).toContain(".ctxPill:hover");
		expect(hoverBlock).toContain("background: var(--dsw-hover);");
		expect(hoverBlock).toContain("box-shadow: inset 0 0 0 1px var(--dsw-border-l1);");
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

		const details = screen.getByTestId("board-project-details");
		expect(details.getAttribute("data-open")).toBe("false");
		expect(details.hasAttribute("inert")).toBe(true);

		fireEvent.click(screen.getByTestId("board-project-toggle"));
		expect(details.getAttribute("data-open")).toBe("true");
		expect(details.hasAttribute("inert")).toBe(false);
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
		expect(onOpenGitPane).toHaveBeenCalledWith("changes");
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

	it("wires Git card history / PR / Diff actions, enforces disable rules, and runs pull / push only on click", async () => {
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, branch: "feat/ui", ahead: 1, behind: 2 }, githubRepo: "owner/repo", items: [], fetchedAt: 1 },
				},
			},
			git: {
				ok: true,
				json: {
					success: true,
					data: {
						available: true,
						isRepo: true,
						root: CWD,
						branch: "feat/ui",
						upstream: "origin/feat/ui",
						ahead: 1,
						behind: 2,
						detached: false,
						defaultBranch: "main",
						githubRepo: "owner/repo",
						files: DEFAULT_GIT_FILES,
						commits: DEFAULT_COMMITS,
					},
				},
			},
			gitAction: (body) => ({ ok: true, json: { success: true, data: { action: body.action } } }),
		});
		const onOpenGitDiff = vi.fn();
		const onOpenGitPane = vi.fn();
		renderBoard({ onOpenGitDiff, onOpenGitPane });

		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("feat/ui"));
		expect(screen.getByTestId("board-git-stats").textContent).toContain("2 处改动");
		expect(screen.getByTestId("board-git-diff").textContent).toBe("Diff · 2");

		// 提交记录按钮调用 "history"，创建 PR 调用 "pr"，分支点击调用 "changes"
		fireEvent.click(screen.getByTestId("board-git-history"));
		expect(onOpenGitPane).toHaveBeenLastCalledWith("history");

		const createPr = screen.getByTestId("board-git-create-pr") as HTMLButtonElement;
		expect(createPr.disabled).toBe(false);
		fireEvent.click(createPr);
		expect(onOpenGitPane).toHaveBeenLastCalledWith("pr");

		fireEvent.click(screen.getByTestId("board-git-branch-hit"));
		expect(onOpenGitPane).toHaveBeenLastCalledWith("changes");

		fireEvent.click(screen.getByTestId("board-git-diff"));
		expect(onOpenGitDiff).toHaveBeenCalledWith(expect.objectContaining({ path: "src/a.ts", mode: "worktree" }));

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

	it("disables Create PR on default branch or non-GitHub repo and disables Push when ahead=0", async () => {
		const onOpenGitPane = vi.fn();
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, branch: "main", ahead: 0, behind: 0, changesCount: 0, insertions: 0, deletions: 0 }, githubRepo: "owner/repo", items: [], fetchedAt: 1 },
				},
			},
			git: {
				ok: true,
				json: {
					success: true,
					data: { available: true, isRepo: true, root: CWD, branch: "main", upstream: "origin/main", ahead: 0, behind: 0, detached: false, defaultBranch: "main", githubRepo: "owner/repo", files: [], commits: DEFAULT_COMMITS },
				},
			},
		});
		renderBoard({ onOpenGitPane });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));

		expect((screen.getByTestId("board-git-push") as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByTestId("board-git-create-pr") as HTMLButtonElement).disabled).toBe(true);
		// 有 onOpenGitPane 能力时，工作区干净的 Diff 按钮仍可点进 "changes"
		const diff = screen.getByTestId("board-git-diff") as HTMLButtonElement;
		expect(diff.disabled).toBe(false);
		fireEvent.click(diff);
		expect(onOpenGitPane).toHaveBeenCalledWith("changes");

		// 非 GitHub 仓库的分支同样禁用创建 PR
		cleanup();
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, branch: "feat/local", ahead: 1, behind: 0 }, githubRepo: null, items: [], fetchedAt: 1 },
				},
			},
			git: {
				ok: true,
				json: {
					success: true,
					data: { available: true, isRepo: true, root: CWD, branch: "feat/local", upstream: "origin/feat/local", ahead: 1, behind: 0, detached: false, defaultBranch: "main", githubRepo: null, files: DEFAULT_GIT_FILES, commits: DEFAULT_COMMITS },
				},
			},
		});
		renderBoard({ onOpenGitPane });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("feat/local"));
		expect((screen.getByTestId("board-git-push") as HTMLButtonElement).disabled).toBe(false);
		expect((screen.getByTestId("board-git-create-pr") as HTMLButtonElement).disabled).toBe(true);
	});

	it("shows publish-branch label when there is no upstream, disables Pull, and reports action failures", async () => {
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, branch: "feat/new", upstream: null, ahead: 0, behind: 0 }, items: [], fetchedAt: 1 },
				},
			},
			gitAction: () => ({ ok: false, json: { success: false, error: "no remote configured" } }),
		});
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("feat/new"));
		expect((screen.getByTestId("board-git-pull") as HTMLButtonElement).disabled).toBe(true);
		const push = screen.getByTestId("board-git-push") as HTMLButtonElement;
		expect(push.disabled).toBe(false);
		expect(push.textContent).toBe("发布分支");
		fireEvent.click(push);
		await waitFor(() => expect(screen.getByTestId("board-git-note").textContent).toBe("no remote configured"));
		expect(screen.getByTestId("board-git-note").getAttribute("data-tone")).toBe("error");
	});

	it("places ahead/behind in the stats line and accents Push / Pull with sync counts", async () => {
		const stubSync = (ahead: number, behind: number) =>
			stubFetch({
				board: {
					ok: true,
					json: {
						success: true,
						data: {
							git: { ...DEFAULT_BOARD_GIT, branch: "main", ahead, behind, changesCount: 0, insertions: 0, deletions: 0 },
							githubRepo: "owner/repo",
							items: [],
							fetchedAt: 1,
						},
					},
				},
				git: {
					ok: true,
					json: {
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: CWD,
							branch: "main",
							upstream: "origin/main",
							ahead,
							behind,
							detached: false,
							defaultBranch: "main",
							githubRepo: "owner/repo",
							files: [],
							commits: DEFAULT_COMMITS,
						},
					},
				},
			});

		// ahead: 12, behind: 0 — ↑12 落在第二行状态栏，推送按钮高亮并带数字徽标
		stubSync(12, 0);
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		const branchLine = screen.getByTestId("board-git-branch");
		const statsLine = screen.getByTestId("board-git-stats");
		const aheadBehind = screen.getByTestId("board-git-aheadbehind");
		expect(branchLine.contains(aheadBehind)).toBe(false);
		expect(statsLine.contains(aheadBehind)).toBe(true);
		expect(statsLine.textContent).toBe("工作区干净·↑12");
		expect(statsLine.querySelector('[aria-hidden="true"]')?.textContent).toBe("·");
		const push = screen.getByTestId("board-git-push");
		const pull = screen.getByTestId("board-git-pull");
		expect(push.getAttribute("data-accent")).toBe("true");
		expect(screen.getByTestId("board-git-push-count").textContent).toBe("↑12");
		expect(push.textContent).toBe("推送↑12");
		expect(pull.hasAttribute("data-accent")).toBe(false);
		expect(screen.queryByTestId("board-git-pull-count")).toBeNull();

		// behind: 3, ahead: 0 — 更新按钮高亮并带 ↓3 徽标
		cleanup();
		stubSync(0, 3);
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		expect(screen.getByTestId("board-git-stats").textContent).toBe("工作区干净·↓3");
		expect(screen.getByTestId("board-git-pull").getAttribute("data-accent")).toBe("true");
		expect(screen.getByTestId("board-git-pull-count").textContent).toBe("↓3");
		expect(screen.getByTestId("board-git-pull").textContent).toBe("更新↓3");
		expect(screen.getByTestId("board-git-push").hasAttribute("data-accent")).toBe(false);
		expect(screen.queryByTestId("board-git-push-count")).toBeNull();

		// ahead: 0, behind: 0 — 两侧都无高亮与数字徽标，零值不渲染
		cleanup();
		stubSync(0, 0);
		renderBoard();
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		expect(screen.queryByTestId("board-git-aheadbehind")).toBeNull();
		expect(screen.getByTestId("board-git-push").hasAttribute("data-accent")).toBe(false);
		expect(screen.getByTestId("board-git-pull").hasAttribute("data-accent")).toBe(false);
		expect(screen.queryByTestId("board-git-push-count")).toBeNull();
		expect(screen.queryByTestId("board-git-pull-count")).toBeNull();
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
				json: { success: true, data: { available: true, isRepo: true, root: CWD, branch: "main", files, commits: DEFAULT_COMMITS } },
			},
		});
		const onOpenGitDiff = vi.fn();
		const onOpenFile = vi.fn();
		renderBoard({ onOpenGitDiff, onOpenFile });

		await waitFor(() => expect(screen.getByTestId("board-more-artifacts")).toBeTruthy());
		const drawer = screen.getByTestId("board-drawer-artifacts");
		const previewRows = screen.getAllByTestId("board-artifact-item").filter((row) => !drawer.contains(row));
		expect(previewRows).toHaveLength(5);
		const more = screen.getByTestId("board-more-artifacts");
		expect(more.textContent).toContain("展开其余产物");
		expect(more.textContent).toContain("2");
		expect(drawer.getAttribute("data-open")).toBe("false");
		expect(drawer.hasAttribute("inert")).toBe(true);

		fireEvent.click(more);
		expect(drawer.getAttribute("data-open")).toBe("true");
		expect(drawer.hasAttribute("inert")).toBe(false);
		expect(within(drawer).getAllByTestId("board-artifact-item")).toHaveLength(2);
		expect(screen.getAllByTestId("board-artifact-item")).toHaveLength(7);

		fireEvent.click(previewRows[0]!);
		expect(onOpenGitDiff).toHaveBeenCalledWith(expect.objectContaining({ path: "src/file-0.ts", mode: "worktree" }));
		fireEvent.click(previewRows[1]!);
		expect(onOpenGitDiff).toHaveBeenLastCalledWith(expect.objectContaining({ path: "src/file-1.ts", mode: "untracked" }));
		expect(onOpenFile).not.toHaveBeenCalled();
	});

	it("shows session-written artifacts and fetches session messages as a fallback when props are empty", async () => {
		stubFetch({
			git: {
				ok: true,
				json: { success: true, data: { available: true, isRepo: true, root: CWD, branch: "main", files: [], commits: DEFAULT_COMMITS } },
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
		expect(screen.getByTestId("board-git-empty").textContent).toContain("未选择工作区");
		expect(screen.getByTestId("board-rollup-git").textContent).toContain("非 Git 仓库");

		// __no_workspace__ 占位标识同样按「无项目」处理，不发起 Git / 看板请求
		cleanup();
		fetchCalls = [];
		renderBoard({ cwd: "__no_workspace__", workspaceName: "", sessionPath: "", hasSession: false });
		expect(screen.getByTestId("board-project-name").textContent).toBe("无项目");
		expect(fetchCalls.some((call) => call.url.startsWith("/api/git") || call.url.startsWith("/api/board"))).toBe(false);
	});

	it("closes the docked drawer when switching side → floating, and keeps dock events for floating → side via project details", () => {
		const events: string[] = [];
		const onDock = () => events.push("dock");
		const onCloseRequested = () => events.push("close");
		window.addEventListener("piweb:board-dock-requested", onDock);
		window.addEventListener("piweb:board-close-requested", onCloseRequested);
		try {
			renderBoard();
			fireEvent.click(screen.getByTestId("board-project-toggle"));
			fireEvent.click(screen.getByTestId("board-placement-toggle"));
			expect(getBoardStoreState().boardPlacement).toBe("floating");
			expect(getBoardStoreState().floatingBoardOpen).toBe(true);
			expect(events).toEqual(["close"]);
			events.length = 0;

			getBoardStoreState().setFloatingBoardOpen(true);
			fireEvent.click(screen.getByTestId("board-close"));
			expect(events).toEqual(["close"]);
			expect(getBoardStoreState().floatingBoardOpen).toBe(false);
			events.length = 0;

			cleanup();
			getBoardStoreState().setBoardPlacement("floating");
			getBoardStoreState().setFloatingBoardOpen(true);
			renderBoard({ placement: "floating" });
			fireEvent.click(screen.getByTestId("board-project-toggle"));
			fireEvent.click(screen.getByTestId("board-placement-toggle"));
			expect(getBoardStoreState().boardPlacement).toBe("side");
			expect(getBoardStoreState().floatingBoardOpen).toBe(false);
			expect(events).toEqual(["dock"]);
			events.length = 0;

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
							commits: DEFAULT_COMMITS,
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
		expect(screen.getByTestId("board-git-stats").textContent).toContain("+10");

		revision = 1;
		view.rerender(
			<I18nProvider initialLang="zh">
				<BoardPanel {...props} gitRefreshKey="rev-1" />
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main-r1"));
		expect(screen.getByTestId("board-project-branch").textContent).toContain("main-r1");
		expect(screen.getByTestId("board-git-stats").textContent).toContain("+11");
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
							commits: DEFAULT_COMMITS,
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
						commits: DEFAULT_COMMITS,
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
						data: { available: true, isRepo: true, root: CWD, branch: "main", upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: DEFAULT_COMMITS },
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

		fireEvent.click(screen.getByTestId("board-project-toggle"));
		expect(screen.queryByTestId("board-project-open-git")).toBeNull();
		expect(screen.queryByTestId("board-project-open-terminal")).toBeNull();
		expect(screen.getByTestId("board-project-copy")).toBeTruthy();

		expect(screen.queryByTestId("board-git-history")).toBeNull();
		expect(screen.queryByTestId("board-git-branch-hit")).toBeNull();
		expect(screen.queryByTestId("board-term-history")).toBeNull();
		expect((screen.getByTestId("board-git-diff") as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByTestId("board-git-create-pr") as HTMLButtonElement).disabled).toBe(true);

		expect(screen.getByTestId("board-agent-attention")).toBeTruthy();
		expect(screen.queryByTestId("board-agent-attention-hit")).toBeNull();

		const staticRows = screen.getAllByTestId("board-artifact-item");
		expect(staticRows.every((row) => row.tagName === "DIV" && row.getAttribute("data-static") === "true")).toBe(true);

		// 回调齐全时全部变为可交互
		cleanup();
		stubFetch({
			board: {
				ok: true,
				json: {
					success: true,
					data: { git: { ...DEFAULT_BOARD_GIT, branch: "feat/x" }, githubRepo: "owner/repo", items: [], fetchedAt: 1 },
				},
			},
			git: {
				ok: true,
				json: {
					success: true,
					data: { available: true, isRepo: true, root: CWD, branch: "feat/x", upstream: "origin/feat/x", ahead: 1, behind: 0, detached: false, defaultBranch: "main", githubRepo: "owner/repo", files: DEFAULT_GIT_FILES, commits: DEFAULT_COMMITS },
				},
			},
		});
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
		expect(screen.getByTestId("board-git-history")).toBeTruthy();
		// 当前会话完全无终端记录时不展示「运行记录」按钮
		expect(screen.queryByTestId("board-term-history")).toBeNull();
		expect((screen.getByTestId("board-git-diff") as HTMLButtonElement).disabled).toBe(false);
		expect((screen.getByTestId("board-git-create-pr") as HTMLButtonElement).disabled).toBe(false);
		expect(screen.getByTestId("board-git-branch-hit")).toBeTruthy();
		expect(screen.getByTestId("board-agent-attention-hit")).toBeTruthy();
		expect(screen.getAllByTestId("board-artifact-item").every((row) => row.tagName === "BUTTON")).toBe(true);

		// 存在终端记录但无 onOpenTerminal 回调时仍可展开查看记录，行本身不渲染无效热区按钮
		cleanup();
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t-ro", title: "build", state: "exited", exitCode: 0, startedAt: 1000 }),
		];
		renderBoard();
		fireEvent.click(screen.getByTestId("board-term-history"));
		expect(screen.getByTestId("board-term-ended")).toBeTruthy();
		expect(screen.queryByTestId("board-term-ended-hit")).toBeNull();
	});

	it("keeps the clean Diff button disabled when neither onOpenGitPane nor files are available", async () => {
		stubFetch({
			board: {
				ok: true,
				json: { success: true, data: { git: { ...DEFAULT_BOARD_GIT, changesCount: 0, insertions: 0, deletions: 0 }, items: [], fetchedAt: 1 } },
			},
			git: {
				ok: true,
				json: { success: true, data: { available: true, isRepo: true, root: CWD, branch: "main", upstream: "origin/main", ahead: 0, behind: 0, detached: false, files: [], commits: DEFAULT_COMMITS } },
			},
		});
		renderBoard({ onOpenGitDiff: vi.fn() });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		const diff = screen.getByTestId("board-git-diff") as HTMLButtonElement;
		expect(diff.textContent).toBe("Diff");
		expect(diff.disabled).toBe(true);
		expect(screen.getByTestId("board-git-stats").textContent).toContain("工作区干净");
	});

	it("renders multi-card layout in floating placement without toolbar", async () => {
		renderBoard({ placement: "floating" });
		await waitFor(() => expect(screen.getByTestId("board-git-branch").textContent).toContain("main"));
		const panel = screen.getByTestId("board-panel");
		expect(panel.getAttribute("data-placement")).toBe("floating");
		expect(screen.queryByTestId("board-toolbar")).toBeNull();
		expect(screen.getByTestId("board-project-card").getAttribute("data-card")).toBe("true");
		expect(screen.getByTestId("board-section-git")).toBeTruthy();
		expect(screen.getByTestId("board-section-terminals")).toBeTruthy();
	});
});

describe("BoardFloatingRail", () => {
	it("renders nothing unless floating placement is open, and renders multi-card BoardPanel when open", () => {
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
		expect(rail.style.maxWidth).toContain("100vw");
		expect(rail.style.maxWidth).toContain("100% - 24px");
		expect(rail.style.maxHeight).toContain("100dvh");
		const panel = screen.getByTestId("board-panel");
		expect(panel.getAttribute("data-placement")).toBe("floating");
		expect(screen.getByTestId("board-project-card").getAttribute("data-card")).toBe("true");
		expect(screen.getByTestId("board-section-git")).toBeTruthy();
		expect(screen.getByTestId("board-section-terminals")).toBeTruthy();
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

	it("docks to the side panel from project card controls in the floating rail and notifies listeners", () => {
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
			fireEvent.click(screen.getByTestId("board-project-toggle"));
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
