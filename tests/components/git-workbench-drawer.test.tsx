// @vitest-environment jsdom
/**
 * 真实 DrawerPanel + 真实 GitWorkbench 的集成测试：
 * - 从 Git 切到 文件 / 终端 / ＋（首页）再回到 Git：同一项目的提交说明草稿、PR 标题/正文/草稿勾选都保留；
 * - 反复从首页卡片、标签、＋ 回 Git 以及多次开关分支菜单只挂载一份 GitWorkbench（不重复挂载）；
 * - 切换分支、切换项目（即使同一 sessionPath 只变 cwd）草稿不串。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { DrawerPanel, type DrawerSection } from "@/components/DrawerPanel";
import type { GrowthApi } from "@/hooks/useGrowth";
import type { WorkbenchBranches, WorkbenchGitCommit, WorkbenchGitFile, WorkbenchGitInfo } from "@/components/git-workbench/types";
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
	ProjectPanel: ({ cwd }: { cwd: string }) => <div data-testid="project-panel" data-cwd={cwd}>project</div>,
}));

vi.mock("@/components/SessionImportSection", () => ({
	SessionImportSection: () => <div data-testid="import-body">import</div>,
}));

vi.mock("@/components/TerminalPanel", () => ({
	TerminalPanel: ({ cwd }: { cwd: string }) => <div data-testid="terminal-body" data-cwd={cwd}>terminal</div>,
}));

vi.mock("@/components/board/BoardPanel", () => ({
	BoardPanel: ({ cwd }: { cwd: string }) => <div data-testid="board-body" data-cwd={cwd}>board</div>,
}));

const CWD_A = "/repo/a";
const CWD_B = "/repo/b";

function file(path: string, overrides: Partial<WorkbenchGitFile> = {}): WorkbenchGitFile {
	return { path, indexStatus: "M", workStatus: " ", kind: "modified", add: 1, del: 0, ...overrides };
}

function commit(hash: string, subject: string, author: string): WorkbenchGitCommit {
	return { hash, subject, author, relative: "2026-01-01 10:00", timestamp: Date.now() - 60_000, refs: ["feature"] };
}

function infoFor(cwd: string, branch: string, files: WorkbenchGitFile[], commitSubject: string, commitHash: string, author: string): WorkbenchGitInfo {
	const unpublishedCommits = [commit(commitHash, commitSubject, author)];
	return {
		available: true,
		isRepo: true,
		root: cwd,
		branch,
		upstream: null,
		ahead: 0,
		behind: 0,
		detached: false,
		files,
		counts: { total: files.length, conflicts: 0, staged: files.length, unstaged: 0, untracked: 0 },
		insertions: 1,
		deletions: 0,
		commits: unpublishedCommits,
		githubRepo: "owner/repo",
		defaultBranch: "main",
		unpublished: 1,
		unpublishedCommits,
	};
}

const BRANCHES_A: WorkbenchBranches = {
	available: true,
	isRepo: true,
	root: CWD_A,
	current: "feature/a",
	detached: false,
	local: [
		{ name: "feature/a", kind: "local", current: true },
		{ name: "main", kind: "local", current: false },
	],
	remote: [{ name: "origin/main", kind: "remote", current: false, remote: "origin", shortName: "main" }],
};

const BRANCHES_B: WorkbenchBranches = {
	available: true,
	isRepo: true,
	root: CWD_B,
	current: "feature/b",
	detached: false,
	local: [
		{ name: "feature/b", kind: "local", current: true },
		{ name: "main", kind: "local", current: false },
	],
	remote: [{ name: "origin/main", kind: "remote", current: false, remote: "origin", shortName: "main" }],
};

function installFetch() {
	let infoA = infoFor(CWD_A, "feature/a", [file("src/a.ts"), file("src/a-two.ts")], "Commit A base", "a111111", "Alice");
	const infoB = infoFor(CWD_B, "feature/b", [file("src/b.ts")], "Commit B base", "b222222", "Bob");
	const infoAByBranch: Record<string, WorkbenchGitInfo> = {
		"feature/a": infoA,
		main: infoFor(CWD_A, "main", [file("src/main.ts")], "主干新提交", "a999999", "Mina"),
	};
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = (init?.method ?? "GET").toUpperCase();
		const respond = (ok: boolean, json: unknown, status = ok ? 200 : 400) => ({ ok, status, json: async () => json });
		if (url.startsWith("/api/board")) {
			return respond(true, { success: true, data: { items: [], githubRepo: "owner/repo", fetchedAt: 1 } });
		}
		if (!url.startsWith("/api/git")) return respond(false, { success: false, error: "unexpected" }, 404);
		if (method === "POST") {
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			if (body.action === "switchBranch" && body.cwd === CWD_A && body.branch === "main") {
				const next = infoAByBranch.main!;
				infoA = next;
				return respond(true, {
					success: true,
					data: {
						current: "main",
						branches: {
							...BRANCHES_A,
							current: "main",
							local: [
								{ name: "main", kind: "local", current: true },
								{ name: "feature/a", kind: "local", current: false },
							],
						},
						info: next,
					},
				});
			}
			return respond(false, { success: false, error: "unsupported post" });
		}
		const parsed = new URL(url, "http://localhost");
		const cwd = parsed.searchParams.get("cwd") ?? "";
		if (parsed.searchParams.get("branches") === "1") {
			return respond(true, { success: true, data: cwd === CWD_B ? BRANCHES_B : { ...BRANCHES_A, current: infoA.branch } });
		}
		if (parsed.searchParams.get("history") === "1") {
			const info = cwd === CWD_B ? infoB : infoA;
			return respond(true, { success: true, data: { commits: info.commits, hasMore: false } });
		}
		if (parsed.searchParams.get("commitFiles") !== null) {
			return respond(true, { success: true, data: { hash: parsed.searchParams.get("commitFiles"), title: "", files: [] } });
		}
		if (cwd === CWD_B) return respond(true, { success: true, data: infoB });
		return respond(true, { success: true, data: infoAByBranch[infoA.branch ?? ""] ?? infoA });
	});
	vi.stubGlobal("fetch", fetchMock);
	return { fetchMock };
}

interface HarnessProps {
	cwd: string;
	sessionPath: string;
	initial?: DrawerSection;
	workspaceName?: string;
}

function Harness({ cwd, sessionPath, initial = "home", workspaceName = "repo-a" }: HarnessProps) {
	const [section, setSection] = useState<DrawerSection>(initial);
	return (
		<>
			{/* 模拟 AppShell 顶栏直达按钮（文件/终端由外层切换 section） */}
			<button type="button" data-testid="harness-open-project" onClick={() => setSection("project")}>
				open project
			</button>
			<button type="button" data-testid="harness-open-terminal" onClick={() => setSection("terminal")}>
				open terminal
			</button>
			<DrawerPanel
				cwd={cwd}
				sessionPath={sessionPath}
				section={section}
				onSectionChange={setSection}
				onClose={() => {}}
				growth={{} as GrowthApi}
				workspaceName={workspaceName}
				hasSession={Boolean(sessionPath)}
				onOpenFileNode={() => {}}
				onError={() => {}}
			/>
		</>
	);
}

function gitSlotCount(): number {
	return document.querySelectorAll('[data-testid="drawer-slot-git"]').length;
}

beforeEach(() => {
	localStorage.clear();
	terminalMock.state.byScope = {};
	terminalMock.state.activeIdByScope = {};
	terminalMock.refreshTerminalState.mockClear();
	terminalMock.retainTerminalStream.mockClear();
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("DrawerPanel + GitWorkbench draft preservation", () => {
	it("keeps commit message and PR draft across 文件 / 终端 / ＋ / home card switches and mounts GitWorkbench only once", async () => {
		installFetch();
		render(<Harness cwd={CWD_A} sessionPath="/s/a.jsonl" />);

		// 从首页 Git 卡片进入
		fireEvent.click(screen.getByTestId("drawer-home-card-git"));
		await screen.findByTestId("git-workbench-topbar");
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);

		// 填写提交说明
		const message = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;
		fireEvent.change(message, { target: { value: "同一项目要保留的提交说明" } });
		expect(message.value).toBe("同一项目要保留的提交说明");

		// 切到 PR 子页并修改标题、正文、草稿勾选
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const prTitle = screen.getByTestId("git-workbench-pr-title") as HTMLInputElement;
		const prBody = screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement;
		const prDraft = screen.getByTestId("git-workbench-pr-draft") as HTMLInputElement;
		await waitFor(() => expect(prTitle.value).toBe("Commit A base"));
		fireEvent.change(prTitle, { target: { value: "项目 A 的 PR 标题" } });
		fireEvent.change(prBody, { target: { value: "项目 A 的 PR 正文（草稿）" } });
		fireEvent.click(prDraft);
		expect(prDraft.checked).toBe(true);

		// 切回更改子页，确认提交说明仍保留（同一 GitWorkbench 内不丢）
		fireEvent.click(screen.getByTestId("git-workbench-tab-changes"));
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("同一项目要保留的提交说明");

		// 切到「文件」标签（模拟顶栏直达）：Git 槽隐藏但仍挂载且 inert，只有一份
		fireEvent.click(screen.getByTestId("harness-open-project"));
		expect(await screen.findByTestId("drawer-tab-project")).toBeTruthy();
		expect(screen.getByTestId("drawer-tab-project").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("project-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-slot-git").getAttribute("data-active")).toBe("false");
		expect(screen.getByTestId("drawer-slot-git").hasAttribute("inert")).toBe(true);
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);

		// 打开「终端」标签（经 ＋ 菜单）：Git 仍保持挂载但隐藏
		fireEvent.click(screen.getByTestId("drawer-add-tool"));
		expect(screen.getByTestId("drawer-add-tool-menu")).toBeTruthy();
		fireEvent.click(screen.getByTestId("drawer-add-tool-terminal"));
		expect(screen.getByTestId("terminal-body")).toBeTruthy();
		expect(screen.getByTestId("drawer-slot-git").getAttribute("data-active")).toBe("false");
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("同一项目要保留的提交说明");

		// 点返回按钮回首页（工具卡片），再从首页 Git 卡片回到 Git
		fireEvent.click(screen.getByTestId("drawer-back-home"));
		expect(screen.getByTestId("drawer-home")).toBeTruthy();
		expect(screen.getByTestId("drawer-slot-git").getAttribute("data-active")).toBe("false");
		fireEvent.click(screen.getByTestId("drawer-home-card-git"));
		expect(screen.getByTestId("drawer-slot-git").getAttribute("data-active")).toBe("true");
		expect(screen.getByTestId("drawer-slot-git").hasAttribute("inert")).toBe(false);
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);

		// 提交说明仍在
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("同一项目要保留的提交说明");
		// PR 标题 / 正文 / 草稿勾选也仍在
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		expect((screen.getByTestId("git-workbench-pr-title") as HTMLInputElement).value).toBe("项目 A 的 PR 标题");
		expect((screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement).value).toBe("项目 A 的 PR 正文（草稿）");
		expect((screen.getByTestId("git-workbench-pr-draft") as HTMLInputElement).checked).toBe(true);

		// 通过标签切走再切回 Git 标签：同样保留，且不重复挂载
		fireEvent.click(screen.getByTestId("harness-open-project"));
		await waitFor(() => expect(screen.getByTestId("drawer-tab-project").getAttribute("aria-selected")).toBe("true"));
		fireEvent.click(screen.getByTestId("drawer-tab-git"));
		expect(screen.getByTestId("drawer-tab-git").getAttribute("aria-selected")).toBe("true");
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);
		expect((screen.getByTestId("git-workbench-pr-title") as HTMLInputElement).value).toBe("项目 A 的 PR 标题");
		expect((screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement).value).toBe("项目 A 的 PR 正文（草稿）");

		// 多次开关分支菜单 / 多轮切换首页与 Git：不重复挂载，不产生第二份菜单
		for (let i = 0; i < 3; i += 1) {
			fireEvent.click(screen.getByTestId("git-workbench-branch-btn"));
			expect(screen.getAllByTestId("git-workbench-branch-menu")).toHaveLength(1);
			fireEvent.keyDown(document, { key: "Escape" });
			expect(screen.queryByTestId("git-workbench-branch-menu")).toBeNull();
		}
		for (let i = 0; i < 2; i += 1) {
			fireEvent.click(screen.getByTestId("drawer-add-tool"));
			fireEvent.click(screen.getByTestId("drawer-add-tool-git"));
		}
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);
		expect(screen.getAllByTestId("git-workbench-topbar")).toHaveLength(1);
	});

	it("does not leak drafts across branches or different projects while preserving scope isolation", async () => {
		installFetch();
		const view = render(<Harness cwd={CWD_A} sessionPath="/s/a.jsonl" initial="git" />);
		await screen.findByTestId("git-workbench-topbar");
		await waitFor(() => expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("feature/a"));

		// 在 feature/a 填写提交说明与 PR 草稿
		fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "feature/a 的提交说明" } });
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const prTitle = () => screen.getByTestId("git-workbench-pr-title") as HTMLInputElement;
		const prBody = () => screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement;
		await waitFor(() => expect(prTitle().value).toBe("Commit A base"));
		fireEvent.change(prTitle(), { target: { value: "feature/a 的 PR 草稿" } });
		fireEvent.change(prBody(), { target: { value: "feature/a 的正文" } });

		// 切到 main 分支：草稿不串到新分支，而是按新分支真实提交重新草拟
		fireEvent.click(screen.getByTestId("git-workbench-branch-btn"));
		const menu = screen.getByTestId("git-workbench-branch-menu");
		fireEvent.click(within(menu).getByTestId("git-workbench-branch-item-main"));
		await waitFor(() => expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("main"));
		await waitFor(() => expect(prTitle().value).toBe("主干新提交"));
		expect(prBody().value).toContain("主干新提交");
		expect(prBody().value).not.toContain("feature/a");
		fireEvent.click(screen.getByTestId("git-workbench-tab-changes"));
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("");

		// 在 main 上写提交说明，再切换项目（同一 sessionPath 仅 cwd 改变）：旧草稿不带入新项目
		fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "main 分支草稿" } });
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		fireEvent.change(prTitle(), { target: { value: "main 分支 PR 草稿" } });
		fireEvent.change(prBody(), { target: { value: "main 分支正文" } });

		view.rerender(<Harness cwd={CWD_B} sessionPath="/s/a.jsonl" initial="git" workspaceName="repo-b" />);
		await waitFor(() => expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("feature/b"));
		await waitFor(() => expect(screen.getByTestId("git-workbench-file-src/b.ts")).toBeTruthy());
		// 不同项目：新分支/新项目的草稿按 B 的真实提交草拟，绝不含 A 的草稿
		await waitFor(() => expect(prTitle().value).toBe("Commit B base"));
		expect(prBody().value).toContain("Commit B base");
		expect(prBody().value).not.toContain("main 分支");
		expect(prTitle().value).not.toContain("main 分支");
		fireEvent.click(screen.getByTestId("git-workbench-tab-changes"));
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("");
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).not.toContain("main 分支");
		// 同一时间仍然只有一份 GitWorkbench
		expect(gitSlotCount()).toBe(1);
		expect(screen.getAllByTestId("git-workbench")).toHaveLength(1);
	});
});
