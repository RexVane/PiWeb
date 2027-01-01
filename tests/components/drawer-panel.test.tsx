// @vitest-environment jsdom
/**
 * 右侧抽屉：动态标签页 + 工具卡片首页（终端 T / Git G / 导入会话 I）。
 *
 * 覆盖：
 * - 首次 home（无已打开标签）只显示三张卡片（顺序 终端 / Git / 导入会话），不挂载/不启动终端；
 * - Git 卡片预览读取真实 /api/git（真实分支名与变更文件名），非仓库/无数据只画示意线条，不编造数据；
 * - 点卡片或顶栏直达（文件 project / 看板 board / Git git）插入对应动态标签，已有项切回不重复；
 * - Git 工作台保持挂载、隐藏时 inert 且 active=false，透传 gitCommand / onOpenGitDiff；
 * - 标签 × 可关当前或非活动页，关最后一页回 home；＋ 回 home 且不清空旧标签；
 * - 工具内返回首页图标按钮、已有关闭按钮仍可用；
 * - 切换保留文件滚动与导入状态、隐藏槽 inert 不偷焦点；终端面板仅激活时挂载（不 kill 终端）；
 * - 终端标签优先真实终端标题 + 运行中绿色圆点，按 scope 隔离；
 * - 标签列表按 sessionPath / cwd 持久化隔离，收起重开或切轨迹再切回可恢复；
 * - 键盘：Tab/Enter 卡片、T/I 快捷键（避开输入框/IME/修饰键）、标签 ←/→/Home/End/Delete。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { DrawerPanel, type DrawerSection } from "@/components/DrawerPanel";
import type { GrowthApi } from "@/hooks/useGrowth";
import type { TerminalInfo } from "@/lib/terminal-types";

const gitWorkbenchMock = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));

vi.mock("@/components/git-workbench", () => ({
	GitWorkbench: (props: Record<string, unknown>) => {
		gitWorkbenchMock.props = props;
		const command = props.command as { id?: number; tab?: string } | null | undefined;
		return (
			<div
				data-testid="git-body"
				data-cwd={String(props.cwd ?? "")}
				data-active={props.active ? "true" : "false"}
				data-command-id={command?.id !== undefined ? String(command.id) : ""}
				data-command-tab={command?.tab ?? ""}
				data-open-diff={props.onOpenGitDiff ? "1" : "0"}
			>
				git
			</div>
		);
	},
}));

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
	createTerminalTab: vi.fn(async () => ({})),
}));

vi.mock("@/lib/terminal-client", () => ({
	useTerminalStore: () => terminalMock.state,
	terminalsForScope: (state: { byScope: Record<string, TerminalInfo[]> }, scopeKey: string) => state.byScope[scopeKey] ?? [],
	retainTerminalStream: terminalMock.retainTerminalStream,
	refreshTerminalState: terminalMock.refreshTerminalState,
	createTerminalTab: terminalMock.createTerminalTab,
}));

vi.mock("@/components/ProjectPanel", () => ({
	ProjectPanel: ({ cwd, onClose }: { cwd: string; onClose: () => void }) => (
		<div data-testid="project-panel" data-cwd={cwd}>
			<div data-testid="project-scroll" style={{ height: 40, overflowY: "auto" }}>
				<div style={{ height: 200 }}>{cwd}</div>
			</div>
			<button type="button" data-testid="project-close" onClick={onClose}>
				project-close
			</button>
		</div>
	),
}));

vi.mock("@/components/SessionImportSection", () => ({
	SessionImportSection: () => (
		<div data-testid="import-body">
			<input data-testid="import-input" defaultValue="draft" aria-label="import draft" />
		</div>
	),
}));

vi.mock("@/components/TerminalPanel", () => ({
	TerminalPanel: ({ cwd, sessionPath, onClose }: { cwd: string; sessionPath?: string; onClose: () => void }) => (
		<div data-testid="terminal-body" data-cwd={cwd} data-session={sessionPath}>
			<button type="button" data-testid="terminal-panel-close" onClick={onClose}>
				terminal-close
			</button>
		</div>
	),
}));

vi.mock("@/components/board/BoardPanel", () => ({
	BoardPanel: (props: {
		cwd: string;
		sessionPath?: string;
		placement?: string;
		messages?: unknown[];
		onOpenFile?: (path: string) => void;
		onOpenGitDiff?: (target: unknown) => void;
		onFocusAttention?: () => void;
		onOpenTerminal?: (terminalId?: string) => void;
		onOpenGitPane?: () => void;
	}) => (
		<div
			data-testid="board-body"
			data-placement={props.placement}
			data-messages={props.messages?.length ?? 0}
			data-open-file={props.onOpenFile ? "1" : "0"}
			data-open-diff={props.onOpenGitDiff ? "1" : "0"}
			data-focus-attention={props.onFocusAttention ? "1" : "0"}
			data-open-terminal={props.onOpenTerminal ? "1" : "0"}
			data-open-git-pane={props.onOpenGitPane ? "1" : "0"}
		>
			{props.cwd}|{props.sessionPath}
			<button type="button" data-testid="mock-open-file" onClick={() => props.onOpenFile?.("src/a.ts")}>
				open-file
			</button>
			<button type="button" data-testid="mock-open-diff" onClick={() => props.onOpenGitDiff?.({ path: "src/a.ts", mode: "worktree" })}>
				open-diff
			</button>
			<button type="button" data-testid="mock-focus-attention" onClick={() => props.onFocusAttention?.()}>
				focus-attention
			</button>
			<button type="button" data-testid="mock-open-terminal" onClick={() => props.onOpenTerminal?.("t1")}>
				open-terminal
			</button>
			<button type="button" data-testid="mock-open-git-pane" onClick={() => props.onOpenGitPane?.()}>
				open-git-pane
			</button>
		</div>
	),
}));

const SCOPE_KEY = "/s/demo.jsonl";

function makeTerminal(overrides: Partial<TerminalInfo> & { id: string }): TerminalInfo {
	return {
		sessionPath: SCOPE_KEY,
		title: "终端",
		shell: { path: "/bin/bash", name: "bash", args: [] },
		cwd: "/w",
		cols: 80,
		rows: 24,
		state: "running",
		exitCode: null,
		...overrides,
	};
}

interface HarnessOptions {
	initial?: DrawerSection;
	onClose?: () => void;
	cwd?: string;
	sessionPath?: string;
	workspaceName?: string;
	extraProps?: Partial<ComponentProps<typeof DrawerPanel>>;
}

function renderHarness(options: HarnessOptions = {}) {
	const { initial = "home", onClose = () => {}, cwd = "/w", sessionPath = "/s/demo.jsonl", workspaceName = "w", extraProps } = options;
	let setSectionExternal: ((section: DrawerSection) => void) | null = null;
	function Wrapper() {
		const [section, setSection] = useState<DrawerSection>(initial);
		setSectionExternal = setSection;
		return (
			<DrawerPanel
				cwd={cwd}
				sessionPath={sessionPath}
				section={section}
				onSectionChange={setSection}
				onClose={onClose}
				growth={{} as GrowthApi}
				workspaceName={workspaceName}
				hasSession={Boolean(sessionPath)}
				onOpenFileNode={() => {}}
				onError={() => {}}
				{...extraProps}
			/>
		);
	}
	const view = render(<Wrapper />);
	return {
		view,
		/** 模拟顶栏直达 / 外部切换当前视图（S5 的 onSectionChange 路径）。 */
		setSection: (next: DrawerSection) => {
			act(() => {
				setSectionExternal?.(next);
			});
		},
	};
}

function sectionAttr(): string | null {
	return screen.getByTestId("drawer-panel").getAttribute("data-section");
}

function tabIds(): string[] {
	return screen.queryAllByRole("tab").map((element) => (element.getAttribute("data-testid") ?? "").replace("drawer-tab-", ""));
}

beforeEach(() => {
	localStorage.clear();
	gitWorkbenchMock.props = null;
	terminalMock.state.byScope = {};
	terminalMock.state.activeIdByScope = {};
	terminalMock.refreshTerminalState.mockClear();
	terminalMock.retainTerminalStream.mockClear();
	terminalMock.createTerminalTab.mockClear();
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/git")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({ success: true, data: { available: true, isRepo: true, root: "/w", branch: "feat/git-home", upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: [] } }),
				};
			}
			return { ok: false, status: 404, json: async () => ({ success: false }) };
		}),
	);
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("drawer home (tool cards)", () => {
	it("opens one artifacts tab from the home card or shortcut without starting a terminal", async () => {
		renderHarness({ initial: "home" });
		const open = screen.getByTestId("drawer-home-card-artifacts");
		expect(open.getAttribute("aria-keyshortcuts")).toBe("A");
		fireEvent.click(open);
		expect(await screen.findByTestId("drawer-tab-artifacts")).toBeTruthy();
		expect(screen.getByTestId("artifacts-panel").getAttribute("data-scope")).toBe("session");
		fireEvent.click(screen.getByTestId("drawer-tab-close-artifacts"));
		fireEvent.keyDown(document, { key: "a" });
		expect(screen.getAllByTestId("drawer-tab-artifacts")).toHaveLength(1);
		expect(screen.queryByTestId("terminal-body")).toBeNull();
	});

	it("opens on home with only the four tool cards (terminal, git, artifacts, import) and never mounts or starts the terminal", () => {
		const onClose = vi.fn();
		renderHarness({ initial: "home", onClose });

		expect(screen.getByTestId("drawer-home")).toBeTruthy();
		const terminalCard = screen.getByTestId("drawer-home-card-terminal");
		const gitCard = screen.getByTestId("drawer-home-card-git");
		const importCard = screen.getByTestId("drawer-home-card-import");
		expect(terminalCard.tagName).toBe("BUTTON");
		expect(gitCard.tagName).toBe("BUTTON");
		expect(importCard.tagName).toBe("BUTTON");
		// 首屏卡片顺序为终端、Git、产物、导入会话
		expect(terminalCard.compareDocumentPosition(gitCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(gitCard.compareDocumentPosition(importCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(Array.from(screen.getByTestId("drawer-home").querySelectorAll('[data-testid^="drawer-home-card-"]')).map((el) => el.getAttribute("data-testid"))).toEqual([
			"drawer-home-card-terminal",
			"drawer-home-card-git",
			"drawer-home-card-artifacts",
			"drawer-home-card-import",
		]);
		expect(terminalCard.getAttribute("aria-keyshortcuts")).toBe("T");
		expect(gitCard.getAttribute("aria-keyshortcuts")).toBe("G");
		expect(importCard.getAttribute("aria-keyshortcuts")).toBe("I");
		expect(terminalCard.textContent).toContain("终端");
		expect(terminalCard.textContent).toContain("T");
		expect(gitCard.textContent).toContain("Git");
		expect(gitCard.textContent).toContain("G");
		expect(importCard.textContent).toContain("导入会话");
		expect(importCard.textContent).toContain("I");
		// 终端预览显示真实项目名（不是假数据）
		expect(screen.getByTestId("drawer-home-terminal-project").textContent).toBe("w");
		// 没有任何已打开标签，也没有旧的四固定标签行
		expect(screen.queryAllByRole("tab")).toHaveLength(0);
		expect(screen.queryByTestId("drawer-back-home")).toBeNull();
		// 不挂载任何工具面板（尤其不能挂载终端面板而触发启动/附加）
		expect(screen.queryByTestId("terminal-body")).toBeNull();
		expect(screen.queryByTestId("import-body")).toBeNull();
		expect(screen.queryByTestId("project-panel")).toBeNull();
		expect(screen.queryByTestId("board-body")).toBeNull();
		expect(screen.queryByTestId("git-body")).toBeNull();

		// home 右上角可收起面板
		const collapse = screen.getByTestId("drawer-collapse-btn");
		expect(collapse.getAttribute("aria-label")).toBe("收起面板");
		fireEvent.click(collapse);
		expect(onClose).toHaveBeenCalledTimes(1);
		// 仅为标签元信息刷新终端状态，不创建终端
		expect(terminalMock.refreshTerminalState).toHaveBeenCalled();
	});

	it("shows the real project name in the terminal preview, falling back to the folder basename", () => {
		renderHarness({ initial: "home", workspaceName: "", cwd: "/repo/my-app" });
		expect(screen.getByTestId("drawer-home-terminal-project").textContent).toBe("my-app");
		cleanup();
		renderHarness({ initial: "home", workspaceName: "", cwd: "" });
		expect(screen.getByTestId("drawer-home-terminal-project").textContent).toBe("~");
	});

	it("shows the real Git branch and changed file names in the Git preview and falls back to schematic lines without fabricating data", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.startsWith("/api/git")) {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								available: true,
								isRepo: true,
								root: "/w",
								branch: "feature/git-tab",
								upstream: null,
								ahead: 0,
								behind: 0,
								detached: false,
								files: [
									{ path: "src/components/App.tsx", indexStatus: " ", workStatus: "M", kind: "modified", add: 12, del: 3 },
									{ path: "README.md", indexStatus: "A", workStatus: " ", kind: "added", add: 4, del: 0 },
								],
								commits: [],
							},
						}),
					};
				}
				return { ok: false, status: 404, json: async () => ({ success: false }) };
			}),
		);
		renderHarness({ initial: "home", cwd: "/w", workspaceName: "w" });
		expect(await screen.findByText("feature/git-tab")).toBeTruthy();
		expect(screen.getByText("App.tsx")).toBeTruthy();
		expect(screen.getByText("README.md")).toBeTruthy();
		expect(screen.getByText("+12")).toBeTruthy();
		expect(screen.getByText("−3")).toBeTruthy();
		expect(screen.getByTestId("drawer-home-git-preview").getAttribute("data-state")).toBe("files");
		// 绝不编造 main 分支或假文件名
		expect(screen.queryByText("main")).toBeNull();
		cleanup();

		// 非仓库：只显示示意线条与真实状态文案，不显示任何假分支/假文件
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: { available: true, isRepo: false, root: null, branch: null, upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: [] },
				}),
			})),
		);
		renderHarness({ initial: "home", cwd: "/plain", workspaceName: "plain" });
		await waitFor(() => expect(screen.getByTestId("drawer-home-git-preview").getAttribute("data-state")).toBe("not-repo"));
		expect(screen.getByTestId("drawer-home-git-skeleton")).toBeTruthy();
		expect(screen.queryByTestId("drawer-home-git-file")).toBeNull();
		expect(screen.getByTestId("drawer-home-git-branch").textContent).toBe("非 Git 仓库");
	});

	it("does not fetch the Git preview without a real workspace cwd", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		renderHarness({ initial: "home", cwd: "", workspaceName: "" });
		await act(async () => {});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(screen.getByTestId("drawer-home-git-skeleton")).toBeTruthy();
		expect(screen.getByTestId("drawer-home-git-branch").textContent).toBe("无工作区");
	});

	it("supports T / G / I shortcuts on home while ignoring modifiers, IME and editable targets", async () => {
		renderHarness({ initial: "home" });

		fireEvent.keyDown(document, { key: "t" });
		expect(sectionAttr()).toBe("terminal");
		fireEvent.click(screen.getByTestId("drawer-back-home"));
		expect(sectionAttr()).toBe("home");

		fireEvent.keyDown(document, { key: "g" });
		expect(sectionAttr()).toBe("git");
		expect(screen.getByTestId("git-body")).toBeTruthy();
		fireEvent.click(screen.getByTestId("drawer-back-home"));
		expect(sectionAttr()).toBe("home");

		fireEvent.keyDown(document, { key: "I" });
		expect(sectionAttr()).toBe("import");
		fireEvent.click(screen.getByTestId("drawer-back-home"));

		// 修饰键不触发
		for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
			fireEvent.keyDown(document, { key: "t", ...modifier });
			fireEvent.keyDown(document, { key: "g", ...modifier });
			fireEvent.keyDown(document, { key: "i", ...modifier });
		}
		expect(sectionAttr()).toBe("home");
		// IME 组合输入不触发
		fireEvent.keyDown(document, { key: "t", isComposing: true });
		fireEvent.keyDown(document, { key: "t", keyCode: 229 });
		fireEvent.keyDown(document, { key: "g", isComposing: true });
		fireEvent.keyDown(document, { key: "g", keyCode: 229 });
		expect(sectionAttr()).toBe("home");
		// 输入框内不触发
		const input = document.createElement("input");
		document.body.appendChild(input);
		fireEvent.keyDown(input, { key: "t" });
		fireEvent.keyDown(input, { key: "g" });
		fireEvent.keyDown(input, { key: "i" });
		expect(sectionAttr()).toBe("home");
		input.remove();

		// 不在 home 视图时快捷键不生效
		fireEvent.click(screen.getByTestId("drawer-home-card-terminal"));
		expect(sectionAttr()).toBe("terminal");
		fireEvent.keyDown(document, { key: "i" });
		fireEvent.keyDown(document, { key: "g" });
		expect(sectionAttr()).toBe("terminal");
	});

	it("opens tools by clicking cards (native buttons support Tab / Enter activation)", () => {
		renderHarness({ initial: "home" });
		const terminalCard = screen.getByTestId("drawer-home-card-terminal");
		terminalCard.focus();
		expect(document.activeElement).toBe(terminalCard);
		fireEvent.click(terminalCard);
		expect(sectionAttr()).toBe("terminal");
		expect(screen.getByTestId("terminal-body")).toBeTruthy();

		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		expect(screen.getByTestId("drawer-add-tool-menu")).toBeTruthy();
		fireEvent.click(screen.getByTestId("drawer-add-tool-git"));
		expect(sectionAttr()).toBe("git");
		expect(screen.getByTestId("git-body")).toBeTruthy();
		expect(tabIds()).toEqual(["terminal", "git"]);

		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-import"));
		expect(sectionAttr()).toBe("import");
		expect(screen.getByTestId("import-body")).toBeTruthy();
	});
});

describe("dynamic tabs", () => {
	it("inserts dynamic tabs on card clicks and top-bar sections without duplicating", () => {
		const { setSection } = renderHarness({ initial: "home" });
		expect(sectionAttr()).toBe("home");
		expect(tabIds()).toEqual([]);

		fireEvent.click(screen.getByTestId("drawer-home-card-terminal"));
		expect(sectionAttr()).toBe("terminal");
		expect(tabIds()).toEqual(["terminal"]);
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-controls")).toBe(screen.getByTestId("drawer-content").id);
		expect(screen.getByTestId("terminal-body")).toBeTruthy();
		expect(screen.queryByTestId("drawer-home")).toBeNull();

		// 返回首页按钮回 home：不清空旧标签；＋ 弹出添加工具菜单
		fireEvent.click(screen.getByTestId("drawer-back-home"));
		expect(sectionAttr()).toBe("home");
		expect(screen.getByTestId("drawer-home")).toBeTruthy();
		expect(tabIds()).toEqual(["terminal"]);
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("false");

		// 通过 ＋ 菜单添加 Git 标签 → 追加第二个标签
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-git"));
		expect(sectionAttr()).toBe("git");
		expect(tabIds()).toEqual(["terminal", "git"]);
		expect(screen.getByTestId("git-body")).toBeTruthy();

		// 通过 ＋ 菜单添加导入会话标签 → 追加第三个标签
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-import"));
		expect(sectionAttr()).toBe("import");
		expect(tabIds()).toEqual(["terminal", "git", "import"]);
		expect(screen.getByTestId("import-body")).toBeTruthy();

		// 顶栏直达：文件 project / 看板 board 也插入对应标签
		setSection("project");
		expect(sectionAttr()).toBe("project");
		expect(tabIds()).toEqual(["terminal", "git", "import", "project"]);
		expect(screen.getByTestId("project-panel")).toBeTruthy();
		setSection("board");
		expect(sectionAttr()).toBe("board");
		expect(tabIds()).toEqual(["terminal", "git", "import", "project", "board"]);
		expect(screen.getByTestId("board-body")).toBeTruthy();

		// 点已有标签切回，不重复插入
		fireEvent.click(screen.getByTestId("drawer-tab-terminal"));
		expect(sectionAttr()).toBe("terminal");
		expect(tabIds()).toEqual(["terminal", "git", "import", "project", "board"]);
		expect(screen.getByTestId("terminal-body")).toBeTruthy();

		// 反复切到同一个工具也不会重复
		setSection("project");
		setSection("project");
		expect(tabIds()).toEqual(["terminal", "git", "import", "project", "board"]);
		// 五个工具满额后再开也不会超出 MAX_DRAWER_TABS
		expect(screen.getByTestId("drawer-tab-git").textContent).toContain("Git");
	});

	it("closes active or inactive tabs individually and returns home after closing the last tab", () => {
		renderHarness({ initial: "project" });
		expect(tabIds()).toEqual(["project"]);

		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-import"));
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));
		expect(tabIds()).toEqual(["project", "import", "terminal"]);
		expect(sectionAttr()).toBe("terminal");

		// 关闭非活动标签 project：当前页不变
		fireEvent.click(screen.getByTestId("drawer-tab-close-project"));
		expect(tabIds()).toEqual(["import", "terminal"]);
		expect(sectionAttr()).toBe("terminal");
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("true");

		// 关闭活动页 import：切到右侧邻居 terminal
		fireEvent.click(screen.getByTestId("drawer-tab-import"));
		expect(sectionAttr()).toBe("import");
		fireEvent.click(screen.getByTestId("drawer-tab-close-import"));
		expect(tabIds()).toEqual(["terminal"]);
		expect(sectionAttr()).toBe("terminal");

		// 关闭最后一个标签 → 回 home 卡片首页
		fireEvent.click(screen.getByTestId("drawer-tab-close-terminal"));
		expect(tabIds()).toEqual([]);
		expect(sectionAttr()).toBe("home");
		expect(screen.getByTestId("drawer-home")).toBeTruthy();
		expect(screen.queryByTestId("terminal-body")).toBeNull();
	});

	it("selects the right neighbor first, then the left neighbor, when closing the active tab", () => {
		renderHarness({ initial: "project" });
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-import"));
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));
		expect(tabIds()).toEqual(["project", "import", "terminal"]);

		fireEvent.click(screen.getByTestId("drawer-tab-import"));
		fireEvent.click(screen.getByTestId("drawer-tab-close-import"));
		expect(sectionAttr()).toBe("terminal");
		expect(tabIds()).toEqual(["project", "terminal"]);

		// 关闭最右活动页 → 左侧邻居 project
		fireEvent.click(screen.getByTestId("drawer-tab-close-terminal"));
		expect(sectionAttr()).toBe("project");
		expect(tabIds()).toEqual(["project"]);
	});

	it("navigates tabs with arrow keys, Home/End and closes the focused tab with Delete", () => {
		const { setSection } = renderHarness({ initial: "project" });
		setSection("import");
		setSection("terminal");
		expect(tabIds()).toEqual(["project", "import", "terminal"]);
		const project = screen.getByTestId("drawer-tab-project");
		const imp = screen.getByTestId("drawer-tab-import");
		const terminal = screen.getByTestId("drawer-tab-terminal");
		// roving tabindex：只有活动标签可 Tab 进入
		expect(terminal.tabIndex).toBe(0);
		expect(project.tabIndex).toBe(-1);
		expect(imp.tabIndex).toBe(-1);

		terminal.focus();
		fireEvent.keyDown(terminal, { key: "ArrowLeft" });
		expect(sectionAttr()).toBe("import");
		expect(document.activeElement).toBe(imp);
		fireEvent.keyDown(document.activeElement!, { key: "Home" });
		expect(sectionAttr()).toBe("project");
		expect(document.activeElement).toBe(project);
		fireEvent.keyDown(document.activeElement!, { key: "End" });
		expect(sectionAttr()).toBe("terminal");
		expect(document.activeElement).toBe(terminal);
		// 右移越界回到第一个
		fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
		expect(sectionAttr()).toBe("project");
		expect(document.activeElement).toBe(project);
		// IME 组合态不响应
		fireEvent.keyDown(project, { key: "ArrowRight", isComposing: true });
		expect(sectionAttr()).toBe("project");

		// Delete 关闭当前聚焦的活动标签，并切到右侧邻居
		fireEvent.keyDown(project, { key: "Delete" });
		expect(tabIds()).toEqual(["import", "terminal"]);
		expect(sectionAttr()).toBe("import");
	});

	it("provides a back-to-home icon button inside tools and keeps existing close buttons working", () => {
		const onClose = vi.fn();
		const { setSection } = renderHarness({ initial: "home", onClose });
		expect(screen.queryByTestId("drawer-back-home")).toBeNull();

		fireEvent.click(screen.getByTestId("drawer-home-card-terminal"));
		const back = screen.getByTestId("drawer-back-home");
		expect(back.getAttribute("aria-label")).toBe("返回工具首页");
		// 终端面板自带关闭按钮仍可用
		fireEvent.click(screen.getByTestId("terminal-panel-close"));
		expect(onClose).toHaveBeenCalledTimes(1);
		// 返回首页：卡片显示，终端标签保留
		fireEvent.click(back);
		expect(sectionAttr()).toBe("home");
		expect(screen.getByTestId("drawer-home")).toBeTruthy();
		expect(tabIds()).toEqual(["terminal"]);

		// 导入会话保留标题行（在标签条下方）+ 关闭按钮
		fireEvent.click(screen.getByTestId("drawer-home-card-import"));
		const strip = screen.getByTestId("drawer-strip");
		const header = screen.getByTestId("drawer-import-header");
		const title = within(header).getByText("导入会话");
		expect(strip.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		fireEvent.click(within(header).getByRole("button"));
		expect(onClose).toHaveBeenCalledTimes(2);

		// 项目面板自身的关闭按钮仍可用
		setSection("project");
		fireEvent.click(screen.getByTestId("project-close"));
		expect(onClose).toHaveBeenCalledTimes(3);
	});
});

describe("panel state preservation and hidden isolation", () => {
	it("keeps project scroll and import state while hidden and isolates hidden slots from focus", () => {
		const { setSection } = renderHarness({ initial: "project" });
		const scroll = screen.getByTestId("project-scroll");
		scroll.scrollTop = 72;
		expect(scroll.scrollTop).toBe(72);

		setSection("import");
		const input = screen.getByTestId("import-input") as HTMLInputElement;
		input.value = "typed draft";

		// 文件面板隐藏但仍挂载：同一 DOM 节点、滚动位置保留；隐藏槽 inert + aria-hidden 防偷焦点
		const projectSlot = screen.getByTestId("drawer-slot-project");
		expect(projectSlot.getAttribute("data-active")).toBe("false");
		expect(projectSlot.getAttribute("aria-hidden")).toBe("true");
		expect(projectSlot.hasAttribute("inert")).toBe(true);
		expect(projectSlot.className).toContain("slotHidden");
		expect(screen.getByTestId("project-scroll")).toBe(scroll);
		expect(screen.getByTestId("project-scroll").scrollTop).toBe(72);

		// 活动槽可见、非 inert
		const importSlot = screen.getByTestId("drawer-slot-import");
		expect(importSlot.getAttribute("data-active")).toBe("true");
		expect(importSlot.hasAttribute("inert")).toBe(false);
		expect(importSlot.getAttribute("aria-hidden")).toBe("false");

		// 切到看板（顶栏直达）：导入面板隐藏但仍挂载，输入内容保留
		setSection("board");
		const hiddenImportSlot = screen.getByTestId("drawer-slot-import");
		expect(hiddenImportSlot.getAttribute("data-active")).toBe("false");
		expect(hiddenImportSlot.hasAttribute("inert")).toBe(true);
		expect(screen.getByTestId("import-input")).toBe(input);
		expect((screen.getByTestId("import-input") as HTMLInputElement).value).toBe("typed draft");

		// 切回文件：同一节点与滚动位置仍在
		fireEvent.click(screen.getByTestId("drawer-tab-project"));
		expect(screen.getByTestId("drawer-slot-project").getAttribute("data-active")).toBe("true");
		expect(screen.getByTestId("drawer-slot-project").hasAttribute("inert")).toBe(false);
		expect(screen.getByTestId("project-scroll")).toBe(scroll);
		expect(scroll.scrollTop).toBe(72);
	});

	it("keeps the Git workbench mounted (hidden + inert) across tab switches and pauses it when inactive", () => {
		const { setSection } = renderHarness({ initial: "git", extraProps: { gitRefreshKey: 3 } });
		const gitBody = screen.getByTestId("git-body");
		expect(gitBody.getAttribute("data-active")).toBe("true");
		expect(gitWorkbenchMock.props?.gitRefreshKey).toBe(3);

		setSection("project");
		const gitSlot = screen.getByTestId("drawer-slot-git");
		expect(gitSlot.getAttribute("data-active")).toBe("false");
		expect(gitSlot.hasAttribute("inert")).toBe(true);
		expect(gitSlot.getAttribute("aria-hidden")).toBe("true");
		expect(screen.getByTestId("git-body")).toBe(gitBody);
		expect(gitBody.getAttribute("data-active")).toBe("false");

		fireEvent.click(screen.getByTestId("drawer-tab-git"));
		expect(sectionAttr()).toBe("git");
		expect(screen.getByTestId("drawer-slot-git").getAttribute("data-active")).toBe("true");
		expect(screen.getByTestId("drawer-slot-git").hasAttribute("inert")).toBe(false);
		expect(screen.getByTestId("git-body")).toBe(gitBody);
		expect(gitBody.getAttribute("data-active")).toBe("true");
	});

	it("passes git commands and diff callbacks through to the Git workbench", () => {
		const onOpenGitDiff = vi.fn();
		const command = { id: 9, tab: "history" as const, focusCommit: true, hash: "abc1234" };
		renderHarness({ initial: "git", extraProps: { gitCommand: command, onOpenGitDiff } });
		expect(gitWorkbenchMock.props?.command).toEqual(command);
		expect(gitWorkbenchMock.props?.onOpenGitDiff).toBe(onOpenGitDiff);
		expect(screen.getByTestId("git-body").getAttribute("data-command-id")).toBe("9");
		expect(screen.getByTestId("git-body").getAttribute("data-command-tab")).toBe("history");
		expect(screen.getByTestId("git-body").getAttribute("data-open-diff")).toBe("1");
	});

	it("only mounts the terminal view while the terminal tab is active (no hidden terminal overhead)", () => {
		renderHarness({ initial: "home" });
		fireEvent.click(screen.getByTestId("drawer-home-card-terminal"));
		expect(screen.getByTestId("terminal-body")).toBeTruthy();
		expect(screen.getByTestId("drawer-slot-terminal")).toBeTruthy();

		// 切回首页：终端视图卸载（不保留隐藏 xterm / 心跳），但标签仍在
		fireEvent.click(screen.getByTestId("drawer-back-home"));
		expect(screen.queryByTestId("terminal-body")).toBeNull();
		expect(screen.queryByTestId("drawer-slot-terminal")).toBeNull();
		expect(screen.getByTestId("drawer-tab-terminal")).toBeTruthy();

		// 再点标签切回：重新挂载终端视图（PTY 仍由 terminal-client 持有，不会被 kill）
		fireEvent.click(screen.getByTestId("drawer-tab-terminal"));
		expect(screen.getByTestId("terminal-body")).toBeTruthy();
		expect(screen.getByTestId("terminal-body").getAttribute("data-session")).toBe("/s/demo.jsonl");
	});

	it("does not poll terminal state on a timer while the board tab is active", () => {
		vi.useFakeTimers();
		try {
			terminalMock.state.byScope[SCOPE_KEY] = [makeTerminal({ id: "t1", title: "dev server", state: "running" })];
			terminalMock.state.activeIdByScope[SCOPE_KEY] = "t1";
			const { setSection } = renderHarness({ initial: "home" });
			terminalMock.refreshTerminalState.mockClear();
			// home 视图有运行中终端：3 秒轮询标签圆点
			act(() => {
				vi.advanceTimersByTime(3000);
			});
			expect(terminalMock.refreshTerminalState).toHaveBeenCalledTimes(1);

			// 看板视图由 BoardPanel 自己轮询，抽屉不再重复轮询
			setSection("board");
			terminalMock.refreshTerminalState.mockClear();
			act(() => {
				vi.advanceTimersByTime(9000);
			});
			expect(terminalMock.refreshTerminalState).not.toHaveBeenCalled();

			// Git 面板激活时也不额外做终端标签轮询
			setSection("git");
			terminalMock.refreshTerminalState.mockClear();
			act(() => {
				vi.advanceTimersByTime(9000);
			});
			expect(terminalMock.refreshTerminalState).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("terminal tab metadata", () => {
	it("counts scoped terminals once, marks the active tab and jumps directly to a chosen tool or terminal", () => {
		terminalMock.state.byScope[SCOPE_KEY] = [
			makeTerminal({ id: "t1", title: "service" }),
			makeTerminal({ id: "t2", title: "service" }),
			makeTerminal({ id: "t3", title: "build" }),
		];
		terminalMock.state.activeIdByScope[SCOPE_KEY] = "t3";
		terminalMock.state.byScope["/s/other.jsonl"] = [makeTerminal({ id: "other", title: "other session" })];
		const onOpenTerminal = vi.fn();
		const onToggleMaximize = vi.fn();
		const { setSection } = renderHarness({ initial: "git", extraProps: { onOpenTerminal, onToggleMaximize } });
		setSection("terminal");
		const trigger = screen.getByTestId("drawer-tabs-menu");
		expect(trigger.textContent).toBe("4");
		fireEvent.click(trigger);
		const menu = screen.getByRole("menu");
		expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(4);
		expect(within(menu).queryByText("other session")).toBeNull();
		expect(within(menu).getByRole("menuitemradio", { checked: true }).textContent).toBe("build");
		fireEvent.click(within(menu).getByText("Git"));
		expect(sectionAttr()).toBe("git");
		fireEvent.click(trigger);
		fireEvent.click(within(screen.getByRole("menu")).getByText("service · 2"));
		expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith("t2");
		fireEvent.click(screen.getByTestId("drawer-maximize"));
		expect(onToggleMaximize).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByTestId("drawer-tab-close-terminal"));
		expect(trigger.textContent).toBe("1");
	});

	it("labels the terminal tab with the real terminal title and shows a green dot only while a terminal is running", () => {
		terminalMock.state.byScope[SCOPE_KEY] = [makeTerminal({ id: "t1", title: "dev server", state: "running" })];
		terminalMock.state.activeIdByScope[SCOPE_KEY] = "t1";
		// 其他 scope 的终端数据不会泄露到当前标签
		terminalMock.state.byScope["/s/other.jsonl"] = [makeTerminal({ id: "t9", title: "other shell", state: "running", sessionPath: "/s/other.jsonl" })];

		renderHarness({ initial: "terminal" });
		expect(screen.getByTestId("drawer-tab-terminal").textContent).toContain("dev server");
		expect(screen.getByTestId("drawer-tab-terminal-dot")).toBeTruthy();
		cleanup();

		// 已退出的终端：保留真实标题，但没有运行绿点
		terminalMock.state.byScope = { [SCOPE_KEY]: [makeTerminal({ id: "t2", title: "build", state: "exited", exitCode: 0 })] };
		terminalMock.state.activeIdByScope = { [SCOPE_KEY]: "t2" };
		renderHarness({ initial: "terminal" });
		expect(screen.getByTestId("drawer-tab-terminal").textContent).toContain("build");
		expect(screen.queryByTestId("drawer-tab-terminal-dot")).toBeNull();
		cleanup();

		// 当前 scope 没有真实终端：回落通用「终端」，不显示其他 scope 的标题或圆点
		terminalMock.state.byScope = {};
		terminalMock.state.activeIdByScope = {};
		renderHarness({ initial: "terminal" });
		expect(screen.getByTestId("drawer-tab-terminal").textContent).toBe("终端");
		expect(screen.queryByTestId("drawer-tab-terminal-dot")).toBeNull();
	});
});

describe("tab persistence and scope isolation", () => {
	it("persists opened tabs per sessionPath, restores them on remount and isolates scopes", () => {
		const first = renderHarness({ initial: "project", sessionPath: "/s/a.jsonl", cwd: "/w" });
		first.setSection("import");
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-git"));
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));
		expect(tabIds()).toEqual(["project", "import", "git", "terminal"]);
		first.view.unmount();

		// 同一 sessionPath 重新打开（右栏收起重开 / 切轨迹再切回）：恢复已打开的标签列表，但停在 home
		renderHarness({ initial: "home", sessionPath: "/s/a.jsonl", cwd: "/w" });
		expect(sectionAttr()).toBe("home");
		expect(tabIds()).toEqual(["project", "import", "git", "terminal"]);
		expect(screen.getByTestId("drawer-home")).toBeTruthy();
		cleanup();

		// 另一个 sessionPath：看不到 a 会话的标签，打开自己的标签也不影响 a
		const second = renderHarness({ initial: "home", sessionPath: "/s/b.jsonl", cwd: "/w" });
		expect(tabIds()).toEqual([]);
		second.setSection("board");
		expect(tabIds()).toEqual(["board"]);
		second.view.unmount();

		// 切回 a 会话：原有列表完好
		renderHarness({ initial: "home", sessionPath: "/s/a.jsonl", cwd: "/w" });
		expect(tabIds()).toEqual(["project", "import", "git", "terminal"]);
		cleanup();

		// 没有 sessionPath 时按 cwd 隔离
		const cwdScope = renderHarness({ initial: "terminal", sessionPath: "", cwd: "/proj/one" });
		expect(tabIds()).toEqual(["terminal"]);
		cwdScope.view.unmount();
		renderHarness({ initial: "home", sessionPath: "", cwd: "/proj/one" });
		expect(tabIds()).toEqual(["terminal"]);
		cleanup();
		renderHarness({ initial: "home", sessionPath: "", cwd: "/proj/two" });
		expect(tabIds()).toEqual([]);
	});

	it("normalizes corrupted persisted tab lists and removes the scope entry when its last tab closes", () => {
		localStorage.setItem(
			"piweb.drawerTabs.v1",
			JSON.stringify({
				[`session:${SCOPE_KEY}`]: ["import", "import", "bogus", "home", 42, "project"],
			}),
		);
		renderHarness({ initial: "home", sessionPath: SCOPE_KEY });
		expect(tabIds()).toEqual(["import", "project"]);

		fireEvent.click(screen.getByTestId("drawer-tab-close-import"));
		fireEvent.click(screen.getByTestId("drawer-tab-close-project"));
		expect(tabIds()).toEqual([]);
		const persisted = JSON.parse(localStorage.getItem("piweb.drawerTabs.v1") ?? "{}") as Record<string, unknown>;
		expect(persisted[`session:${SCOPE_KEY}`]).toBeUndefined();
	});
});

describe("board integration", () => {
	it("passes board callbacks through to BoardPanel and closes the drawer on board close requests", () => {
		const onClose = vi.fn();
		const onOpenFile = vi.fn();
		const onOpenGitDiff = vi.fn();
		const onFocusAttention = vi.fn();
		const onOpenTerminal = vi.fn();
		const onOpenGitPane = vi.fn();
		renderHarness({
			initial: "board",
			onClose,
			extraProps: { onOpenFile, onOpenGitDiff, onFocusAttention, onOpenTerminal, onOpenGitPane },
		});
		expect(tabIds()).toEqual(["board"]);
		const body = screen.getByTestId("board-body");
		expect(body.textContent).toContain("/w|/s/demo.jsonl");
		expect(body.getAttribute("data-placement")).toBe("side");

		fireEvent.click(screen.getByTestId("mock-open-file"));
		expect(onOpenFile).toHaveBeenCalledWith("src/a.ts");
		fireEvent.click(screen.getByTestId("mock-open-diff"));
		expect(onOpenGitDiff).toHaveBeenCalledWith({ path: "src/a.ts", mode: "worktree" });
		fireEvent.click(screen.getByTestId("mock-focus-attention"));
		expect(onFocusAttention).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByTestId("mock-open-terminal"));
		expect(onOpenTerminal).toHaveBeenCalledWith("t1");
		fireEvent.click(screen.getByTestId("mock-open-git-pane"));
		expect(onOpenGitPane).toHaveBeenCalledTimes(1);
		expect(body.getAttribute("data-open-file")).toBe("1");
		expect(body.getAttribute("data-open-diff")).toBe("1");
		expect(body.getAttribute("data-focus-attention")).toBe("1");
		expect(body.getAttribute("data-open-terminal")).toBe("1");
		expect(body.getAttribute("data-open-git-pane")).toBe("1");

		// 看板「收起看板」派发的事件仍能关闭抽屉
		fireEvent(window, new CustomEvent("piweb:board-close-requested"));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("falls back to drawer section switches and close when board callbacks are omitted", () => {
		const onClose = vi.fn();
		renderHarness({ initial: "board", onClose });

		// 终端回落：切到终端标签
		fireEvent.click(screen.getByTestId("mock-open-terminal"));
		expect(sectionAttr()).toBe("terminal");
		expect(screen.getByTestId("terminal-body")).toBeTruthy();

		// 回到看板标签，Git 入口回落：切到 Git 标签（不再是 project）
		fireEvent.click(screen.getByTestId("drawer-tab-board"));
		expect(sectionAttr()).toBe("board");
		fireEvent.click(screen.getByTestId("mock-open-git-pane"));
		expect(sectionAttr()).toBe("git");
		expect(screen.getByTestId("git-body")).toBeTruthy();

		// 回到看板标签，待答定位回落：关闭抽屉
		fireEvent.click(screen.getByTestId("drawer-tab-board"));
		fireEvent.click(screen.getByTestId("mock-focus-attention"));
		expect(onClose).toHaveBeenCalledTimes(1);

		const body = screen.getByTestId("board-body");
		expect(body.getAttribute("data-open-file")).toBe("0");
		expect(body.getAttribute("data-open-diff")).toBe("0");
		expect(body.getAttribute("data-focus-attention")).toBe("1");
		expect(body.getAttribute("data-open-terminal")).toBe("1");
		expect(body.getAttribute("data-open-git-pane")).toBe("1");
	});
});

describe("drawer regressions: + terminal creation and home shortcut isolation", () => {
	it("creates a terminal from + → 终端 on home (with 0 terminals) and switches to the terminal section", async () => {
		renderHarness({ initial: "home" });
		expect(sectionAttr()).toBe("home");
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));

		expect(sectionAttr()).toBe("terminal");
		expect(screen.getByTestId("terminal-body")).toBeTruthy();
		await waitFor(() => expect(terminalMock.createTerminalTab).toHaveBeenCalledTimes(1));
		expect(terminalMock.createTerminalTab).toHaveBeenCalledWith({
			scopeKey: "/s/demo.jsonl",
			sessionPath: "/s/demo.jsonl",
			cwd: "/w",
			cols: 100,
			rows: 28,
		});
	});

	it("creates another terminal from + → 终端 on a non-terminal page even when terminals already exist", async () => {
		terminalMock.state.byScope = {
			"/s/demo.jsonl": [makeTerminal({ id: "t-existing" })],
		};
		terminalMock.state.activeIdByScope = { "/s/demo.jsonl": "t-existing" };
		renderHarness({ initial: "project" });
		expect(sectionAttr()).toBe("project");

		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));
		expect(sectionAttr()).toBe("terminal");
		await waitFor(() => expect(terminalMock.createTerminalTab).toHaveBeenCalledTimes(1));
	});

	it("does not create a terminal via + → 终端 when cwd is empty", async () => {
		renderHarness({ initial: "home", cwd: "", sessionPath: "" });
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));
		expect(terminalMock.createTerminalTab).not.toHaveBeenCalled();
	});

	it("ignores home t/g/a/i shortcuts when a dialog, data-dialog-root, or file viewer is present", () => {
		renderHarness({ initial: "home" });

		const dialog = document.createElement("div");
		dialog.setAttribute("role", "dialog");
		document.body.appendChild(dialog);
		try {
			fireEvent.keyDown(document, { key: "t" });
			expect(sectionAttr()).toBe("home");
		} finally {
			dialog.remove();
		}

		const dialogRoot = document.createElement("div");
		dialogRoot.setAttribute("data-dialog-root", "dialog-1");
		document.body.appendChild(dialogRoot);
		try {
			fireEvent.keyDown(document, { key: "g" });
			expect(sectionAttr()).toBe("home");
		} finally {
			dialogRoot.remove();
		}

		const viewer = document.createElement("div");
		viewer.setAttribute("data-testid", "file-viewer");
		document.body.appendChild(viewer);
		try {
			fireEvent.keyDown(document, { key: "a" });
			fireEvent.keyDown(document, { key: "i" });
			expect(sectionAttr()).toBe("home");
		} finally {
			viewer.remove();
		}

		// 弹窗关闭后快捷键恢复可用
		fireEvent.keyDown(document, { key: "t" });
		expect(sectionAttr()).toBe("terminal");
	});
});
