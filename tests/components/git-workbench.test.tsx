// @vitest-environment jsdom
/**
 * Git 标签页工作台（src/components/git-workbench）：顶栏分支/发布/推送/菜单、更改树 + 勾选提交、
 * 历史时间线 + 搜索/范围/加载更多/提交文件、PR 草拟/基分支/创建/关联链接、外部切页定位指令与各类空错状态。
 * 所有写操作都只在显式点击后调用 mock 的 /api/git；不触达真实仓库或网络。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, type ComponentProps } from "react";
import { GitWorkbench } from "@/components/git-workbench";
import type {
	WorkbenchBranches,
	WorkbenchCommitFile,
	WorkbenchGitCommit,
	WorkbenchGitFile,
	WorkbenchGitInfo,
} from "@/components/git-workbench/types";
import { NO_WORKSPACE_CWD } from "@/lib/no-workspace";

const CWD = "/repo/demo";

function makeInfo(overrides: Partial<WorkbenchGitInfo> = {}): WorkbenchGitInfo {
	return {
		available: true,
		isRepo: true,
		root: CWD,
		branch: "feature/git-tab",
		upstream: null,
		ahead: 0,
		behind: 0,
		detached: false,
		files: [],
		counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 },
		insertions: 0,
		deletions: 0,
		commits: [],
		githubRepo: "owner/repo",
		defaultBranch: "main",
		unpublished: 0,
		unpublishedCommits: [],
		...overrides,
	};
}

const DEFAULT_BRANCHES: WorkbenchBranches = {
	available: true,
	isRepo: true,
	root: CWD,
	current: "feature/git-tab",
	detached: false,
	local: [
		{ name: "feature/git-tab", kind: "local", current: true },
		{ name: "main", kind: "local", current: false },
	],
	remote: [{ name: "origin/main", kind: "remote", current: false, remote: "origin", shortName: "main" }],
};

const NOW = Date.now();
const DEFAULT_COMMITS: WorkbenchGitCommit[] = [
	{
		hash: "1a2b3c4",
		subject: "Add git workbench",
		author: "Alice",
		relative: "2026-01-01 10:00",
		timestamp: NOW - 3 * 60_000,
		refs: ["feature/git-tab"],
	},
	{
		hash: "9f8e7d6",
		subject: "Fix board layout",
		author: "Bob",
		relative: "2026-01-01 09:00",
		timestamp: NOW - 2 * 3_600_000,
		refs: ["main", "tag: v1.0"],
	},
	{
		hash: "5c6d7e8",
		subject: "Update README docs",
		author: "Carol",
		relative: "2026-01-01 08:00",
		timestamp: NOW - 2 * 86_400_000,
	},
];

interface Call {
	url: string;
	method: string;
	body: Record<string, unknown> | null;
}

interface PostResult {
	ok?: boolean;
	data?: unknown;
	error?: string;
	status?: number;
	delay?: Promise<void>;
}

interface FetchOptions {
	info?: WorkbenchGitInfo | ((cwd: string) => { ok: boolean; data?: unknown; error?: string });
	branches?: WorkbenchBranches | { ok: false; error: string };
	history?: (params: { scope: string; skip: number; limit: number; cwd: string }) => {
		ok: boolean;
		commits?: WorkbenchGitCommit[];
		hasMore?: boolean;
		error?: string;
	};
	commitFiles?: (hash: string) => { ok: boolean; files?: WorkbenchCommitFile[]; error?: string };
	board?: { ok: boolean; items?: Array<Record<string, unknown>>; error?: string };
	post?: (body: Record<string, unknown>) => PostResult | undefined;
	/** 首次默认 Git 状态 GET 的延迟闸门（模拟首次挂载时数据仍在拉取） */
	infoDelay?: Promise<void>;
}

function installFetch(options: FetchOptions = {}) {
	const calls: Call[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = (init?.method ?? "GET").toUpperCase();
		const body = method === "POST" ? (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>) : null;
		calls.push({ url, method, body });
		const respond = (ok: boolean, json: unknown, status = ok ? 200 : 400) => ({ ok, status, json: async () => json });

		if (url.startsWith("/api/board")) {
			const board = options.board ?? { ok: true, items: [] };
			if (!board.ok) return respond(false, { success: false, error: board.error ?? "board failed" }, 500);
			return respond(true, { success: true, data: { items: board.items ?? [], githubRepo: "owner/repo", fetchedAt: 1 } });
		}
		if (url.startsWith("/api/git")) {
			if (method === "POST") {
				const result = options.post?.(body ?? {});
				if (!result) return respond(false, { success: false, error: "no post handler" });
				if (result.delay) await result.delay;
				const ok = result.ok !== false;
				return respond(
					ok,
					ok ? { success: true, data: result.data ?? {} } : { success: false, error: result.error ?? "post failed" },
					result.status ?? (ok ? 200 : 400),
				);
			}
			const parsed = new URL(url, "http://localhost");
			const cwd = parsed.searchParams.get("cwd") ?? "";
			if (parsed.searchParams.get("branches") === "1") {
				const branches = options.branches ?? DEFAULT_BRANCHES;
				if ("ok" in branches && branches.ok === false) return respond(false, { success: false, error: branches.error }, 500);
				return respond(true, { success: true, data: branches });
			}
			if (parsed.searchParams.get("history") === "1") {
				const scope = parsed.searchParams.get("scope") === "all" ? "all" : "current";
				const skip = Number(parsed.searchParams.get("skip") ?? "0");
				const limit = Number(parsed.searchParams.get("limit") ?? "80");
				const result = options.history?.({ scope, skip, limit, cwd }) ?? { ok: true, commits: [], hasMore: false };
				return respond(
					result.ok,
					result.ok
						? { success: true, data: { commits: result.commits ?? [], hasMore: Boolean(result.hasMore) } }
						: { success: false, error: result.error ?? "history failed" },
				);
			}
			if (parsed.searchParams.get("commitFiles") !== null) {
				const hash = parsed.searchParams.get("commitFiles") ?? "";
				const result = options.commitFiles?.(hash) ?? { ok: true, files: [] };
				return respond(
					result.ok,
					result.ok
						? { success: true, data: { hash, title: hash, files: result.files ?? [] } }
						: { success: false, error: result.error ?? "commit files failed" },
				);
			}
			if (parsed.searchParams.get("diff") !== null) {
				return respond(true, { success: true, data: { patch: "", truncated: false, binary: false, stats: { add: 0, del: 0 } } });
			}
			if (options.infoDelay) await options.infoDelay;
			const info = options.info ?? makeInfo();
			if (typeof info === "function") {
				const result = info(cwd);
				return respond(result.ok, result.ok ? { success: true, data: result.data } : { success: false, error: result.error ?? "info failed" }, result.ok ? 200 : 500);
			}
			return respond(true, { success: true, data: info });
		}
		return respond(false, { success: false, error: `unexpected ${url}` }, 404);
	});
	vi.stubGlobal("fetch", fetchMock);
	return { calls, fetchMock };
}

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function renderWorkbench(props: Partial<ComponentProps<typeof GitWorkbench>> = {}) {
	const onOpenGitDiff = vi.fn();
	const view = render(<GitWorkbench cwd={CWD} active onOpenGitDiff={onOpenGitDiff} {...props} />);
	return { view, onOpenGitDiff };
}

async function waitReady() {
	await screen.findByTestId("git-workbench-topbar");
}

const callBodies = (calls: Call[], action: string) => calls.filter((c) => c.method === "POST" && c.body?.action === action).map((c) => c.body!);
const getCalls = (calls: Call[], fragment: string) => calls.filter((c) => c.method === "GET" && c.url.includes(fragment));

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("GitWorkbench empty and error states", () => {
	it("shows a no-workspace state without fetching for empty or sentinel cwd", async () => {
		const { calls } = installFetch();
		const view = renderWorkbench({ cwd: "" });
		expect(screen.getByTestId("git-workbench-no-workspace").textContent).toContain("未选择工作区");
		expect(calls).toHaveLength(0);
		view.view.rerender(<GitWorkbench cwd={NO_WORKSPACE_CWD} active />);
		expect(screen.getByTestId("git-workbench-no-workspace")).toBeTruthy();
		expect(calls).toHaveLength(0);
	});

	it("handles git unavailable, non-repo, loading and load failure with retry", async () => {
		installFetch({ info: makeInfo({ available: false, isRepo: false, root: null, branch: null }) });
		const view = renderWorkbench();
		expect((await screen.findByTestId("git-workbench-unavailable")).textContent).toContain("未检测到 Git");
		expect(screen.queryByTestId("git-workbench-topbar")).toBeNull();
		view.view.unmount();
		cleanup();

		installFetch({ info: makeInfo({ available: true, isRepo: false, root: null, branch: null, files: [], commits: [] }) });
		const repoView = renderWorkbench();
		expect((await screen.findByTestId("git-workbench-not-repo")).textContent).toContain("当前目录不是 Git 仓库");
		expect(screen.queryByTestId("git-workbench-tab-changes")).toBeNull();
		repoView.view.unmount();
		cleanup();

		// 先失败，重试后成功
		let attempt = 0;
		const { calls } = installFetch({
			info: () => {
				attempt += 1;
				return attempt === 1 ? { ok: false, error: "磁盘错误" } : { ok: true, data: makeInfo() };
			},
		});
		renderWorkbench();
		const errorState = await screen.findByTestId("git-workbench-error");
		expect(errorState.textContent).toContain("磁盘错误");
		fireEvent.click(screen.getByTestId("git-workbench-retry"));
		await waitReady();
		expect(getCalls(calls, "/api/git?cwd=").length).toBeGreaterThanOrEqual(2);
	});

	it("shows a loading state while the first status request is pending", async () => {
		const gate = deferred();
		installFetch({
			post: () => undefined,
			info: () => ({ ok: true, data: makeInfo() }),
		});
		// 用挂在 fetch 上的延迟确认初始 loading 文案
		const originalFetch = globalThis.fetch;
		const delayed = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes("/api/git?cwd=") && !String(input).includes("branches=1")) await gate.promise;
			return await (originalFetch as typeof fetch)(input, init);
		});
		vi.stubGlobal("fetch", delayed);
		renderWorkbench();
		expect(screen.getByTestId("git-workbench-loading").textContent).toContain("正在读取 Git 状态");
		act(() => gate.resolve());
		await waitReady();
	});
});

describe("GitWorkbench top bar, branch menu and explicit Git actions", () => {
	it("publishes an unpublished branch only on explicit click, prevents double submit and reports success", async () => {
		const gate = deferred();
		let currentInfo = makeInfo({
			commits: [{ hash: "aaa1111", subject: "init", author: "A", relative: "" }],
			unpublished: 1,
		});
		const { calls } = installFetch({
			info: () => ({ ok: true, data: currentInfo }),
			post: (body) => {
				if (body.action === "push") {
					currentInfo = makeInfo({ upstream: "origin/feature/git-tab", ahead: 0, unpublished: 0, commits: currentInfo.commits });
					return { delay: gate.promise, data: { output: "ok", info: currentInfo } };
				}
				return undefined;
			},
		});
		const events = vi.fn();
		window.addEventListener("piweb:git-mutated", events);
		try {
			renderWorkbench();
			await waitReady();
			const pushBtn = await screen.findByTestId("git-workbench-push-btn");
			expect(pushBtn.getAttribute("data-kind")).toBe("publish");
			expect(pushBtn.textContent).toContain("发布分支");
			expect(pushBtn.hasAttribute("disabled")).toBe(false);
			// 只打开页面不会自动推送
			expect(callBodies(calls, "push")).toHaveLength(0);

			fireEvent.click(pushBtn);
			fireEvent.click(pushBtn);
			expect(callBodies(calls, "push")).toHaveLength(1);
			expect(callBodies(calls, "push")[0]).toEqual({ action: "push", cwd: CWD });
			expect(pushBtn.textContent).toContain("发布中");
			expect(pushBtn.hasAttribute("disabled")).toBe(true);

			act(() => gate.resolve());
			expect((await screen.findByTestId("git-workbench-action-notice")).textContent).toContain("分支已发布");
			expect(events).toHaveBeenCalledTimes(1);
			// 响应里的 info 立即生效：已有上游 → 按钮变为「推送」且 up-to-date 时禁用
			await waitFor(() => expect(screen.getByTestId("git-workbench-push-btn").getAttribute("data-kind")).toBe("push"));
			const updated = screen.getByTestId("git-workbench-push-btn");
			expect(updated.textContent).toContain("推送");
			expect(updated.hasAttribute("disabled")).toBe(true);
			expect(updated.getAttribute("title")).toBe("没有待推送的提交");
		} finally {
			window.removeEventListener("piweb:git-mutated", events);
		}
	});

	it("pushes with upstream, shows ahead/behind and supports the … menu (refresh, pull, GitHub link)", async () => {
		let currentInfo = makeInfo({
			upstream: "origin/main",
			ahead: 2,
			behind: 1,
			commits: [{ hash: "aaa1111", subject: "init", author: "A", relative: "" }],
			unpublished: 2,
		});
		const { calls } = installFetch({
			info: () => ({ ok: true, data: currentInfo }),
			post: (body) => {
				if (body.action === "push") {
					currentInfo = makeInfo({ upstream: "origin/main", ahead: 0, behind: 1, commits: currentInfo.commits });
					return { data: { output: "pushed", info: currentInfo } };
				}
				if (body.action === "pull") return { data: { output: "pulled", info: currentInfo } };
				return undefined;
			},
		});
		renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-ahead-behind").textContent).toBe("↑2↓1");
		const pushBtn = screen.getByTestId("git-workbench-push-btn");
		expect(pushBtn.getAttribute("data-kind")).toBe("push");
		expect(pushBtn.textContent).toContain("推送");
		expect(pushBtn.getAttribute("title")).toContain("↑2");

		fireEvent.click(pushBtn);
		expect(callBodies(calls, "push")[0]).toEqual({ action: "push", cwd: CWD });
		expect((await screen.findByTestId("git-workbench-action-notice")).textContent).toContain("已推送");

		// 打开 … 菜单
		fireEvent.click(screen.getByTestId("git-workbench-actions-btn"));
		const menu = screen.getByTestId("git-workbench-actions-menu");
		expect(within(menu).getByTestId("git-workbench-refresh-menu-item")).toBeTruthy();
		const pullBtn = within(menu).getByTestId("git-workbench-pull-btn");
		expect(pullBtn.hasAttribute("disabled")).toBe(false);
		const ghLink = within(menu).getByTestId("git-workbench-github-link") as HTMLAnchorElement;
		expect(ghLink.getAttribute("href")).toBe("https://github.com/owner/repo");
		expect(ghLink.getAttribute("target")).toBe("_blank");
		expect(ghLink.getAttribute("rel")).toContain("noopener");

		// 拉取：显式点击才调用
		expect(callBodies(calls, "pull")).toHaveLength(0);
		fireEvent.click(pullBtn);
		expect(callBodies(calls, "pull")[0]).toEqual({ action: "pull", cwd: CWD });
		await waitFor(() => expect(screen.getByTestId("git-workbench-action-notice").textContent).toContain("已拉取最新提交"));
		expect(screen.queryByTestId("git-workbench-actions-menu")).toBeNull();

		// 刷新菜单项与新页面刷新按钮都会重新拉取状态
		const beforeRefresh = getCalls(calls, "/api/git?cwd=").length;
		fireEvent.click(screen.getByTestId("git-workbench-actions-btn"));
		fireEvent.click(screen.getByTestId("git-workbench-refresh-menu-item"));
		await waitFor(() => expect(getCalls(calls, "/api/git?cwd=").length).toBeGreaterThan(beforeRefresh));
		const beforeRefresh2 = getCalls(calls, "/api/git?cwd=").length;
		fireEvent.click(screen.getByTestId("git-workbench-refresh-btn"));
		await waitFor(() => expect(getCalls(calls, "/api/git?cwd=").length).toBeGreaterThan(beforeRefresh2));

		// Escape 关闭菜单
		fireEvent.click(screen.getByTestId("git-workbench-actions-btn"));
		expect(screen.getByTestId("git-workbench-actions-menu")).toBeTruthy();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByTestId("git-workbench-actions-menu")).toBeNull();
	});

	it("disables pull when there is no upstream and omits the GitHub link without a GitHub origin", async () => {
		const { calls } = installFetch({ info: makeInfo({ upstream: null, githubRepo: null, commits: [{ hash: "a", subject: "s", author: "x", relative: "" }], unpublished: 1 }) });
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-actions-btn"));
		const pullBtn = screen.getByTestId("git-workbench-pull-btn");
		expect(pullBtn.hasAttribute("disabled")).toBe(true);
		expect(pullBtn.getAttribute("title")).toContain("尚未设置上游");
		expect(screen.queryByTestId("git-workbench-github-link")).toBeNull();
		expect(callBodies(calls, "pull")).toHaveLength(0);
	});

	it("preserves a branch click as soon as the top bar appears, then closes the menu on workspace change", async () => {
		const gate = deferred();
		installFetch({ infoDelay: gate.promise });
		let clicked = false;
		const openOnMount = () => {
			const button = screen.queryByTestId("git-workbench-branch-btn");
			if (!button || clicked) return;
			clicked = true;
			button.click();
		};
		const workbench = (cwd: string) => (
			<Profiler id="branch-menu" onRender={openOnMount}>
				<GitWorkbench cwd={cwd} active />
			</Profiler>
		);
		const view = render(workbench(CWD));
		await act(async () => gate.resolve());
		expect(screen.getByTestId("git-workbench-branch-btn").getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("git-workbench-branch-item-main")).toBeTruthy();
		view.rerender(workbench("/repo/other"));
		await waitReady();
		expect(screen.queryByTestId("git-workbench-branch-menu")).toBeNull();
	});

	it("switches branches through the real branch menu and resets drafts / refreshes", async () => {
		const switchedInfo = makeInfo({ branch: "main", files: [fileEntry("README.md")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } });
		const switchedBranches: WorkbenchBranches = {
			...DEFAULT_BRANCHES,
			current: "main",
			local: [
				{ name: "main", kind: "local", current: true },
				{ name: "feature/git-tab", kind: "local", current: false },
			],
		};
		const { calls } = installFetch({
			info: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }),
			post: (body) => {
				if (body.action === "switchBranch" && body.branch === "main") {
					return { data: { current: "main", branches: switchedBranches, info: switchedInfo } };
				}
				return { ok: false, error: "cannot switch", status: 409 };
			},
		});
		renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("feature/git-tab");
		// 在更改页输入提交草稿
		fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "不要串到别的分支" } });
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("不要串到别的分支");

		fireEvent.click(screen.getByTestId("git-workbench-branch-btn"));
		const menu = screen.getByTestId("git-workbench-branch-menu");
		expect(menu.getAttribute("data-placement")).toBe("bottom");
		// 原分支菜单：真实本地 / 远端分支
		expect(within(menu).getByTestId("git-workbench-branch-item-feature/git-tab").getAttribute("aria-current")).toBe("true");
		expect(within(menu).getByTestId("git-workbench-branch-item-feature/git-tab").textContent).toContain("feature/git-tab");
		expect(within(menu).getByTestId("git-workbench-branch-item-origin/main").textContent).toContain("origin/main");

		// 切换成功：POST switchBranch，标签切到 main 且草稿清空（不串分支草稿）
		fireEvent.click(within(menu).getByTestId("git-workbench-branch-item-main"));
		expect(callBodies(calls, "switchBranch")[0]).toEqual({ action: "switchBranch", cwd: CWD, branch: "main", kind: "local" });
		await waitFor(() => expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("main"));
		expect(screen.queryByTestId("git-workbench-branch-menu")).toBeNull();
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("");
		// 新分支文件默认全选
		await waitFor(() => expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("1/1"));
	});

	it("keeps the branch menu open and shows the error when switching fails", async () => {
		const { calls } = installFetch({
			info: makeInfo({ commits: [{ hash: "aaa", subject: "s", author: "A", relative: "" }], unpublished: 1 }),
			post: (body) => (body.action === "switchBranch" ? { ok: false, error: "本地有未提交更改，无法切换", status: 409 } : undefined),
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-branch-btn"));
		fireEvent.click(screen.getByTestId("git-workbench-branch-item-main"));
		expect((await screen.findByTestId("git-workbench-branch-error")).textContent).toContain("本地有未提交更改");
		expect(screen.getByTestId("git-workbench-branch-menu")).toBeTruthy();
		expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("feature/git-tab");
		expect(callBodies(calls, "switchBranch")).toHaveLength(1);
	});

	it("shows detached HEAD / empty repository states without fabricating a branch name", async () => {
		installFetch({ info: makeInfo({ detached: true, branch: null, commits: [{ hash: "a", subject: "s", author: "A", relative: "" }], unpublished: 1 }) });
		const view = renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("分离头指针");
		expect(screen.getByTestId("git-workbench-push-btn").hasAttribute("disabled")).toBe(true);
		view.view.unmount();
		cleanup();

		installFetch({ info: makeInfo({ detached: false, branch: null, commits: [], unpublished: 0 }) });
		renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-branch-static").textContent).toContain("空仓库");
		expect(screen.queryByTestId("git-workbench-branch-btn")).toBeNull();
		expect(screen.getByTestId("git-workbench-push-btn").hasAttribute("disabled")).toBe(true);
	});
});

function fileEntry(path: string, overrides: Partial<WorkbenchGitFile> = {}): WorkbenchGitFile {
	return { path, indexStatus: "M", workStatus: " ", kind: "modified", ...overrides };
}

const SAMPLE_FILES: WorkbenchGitFile[] = [
	{ path: "src/components/App.tsx", indexStatus: "M", workStatus: " ", kind: "modified", add: 12, del: 3 },
	{ path: "src/components/Header.tsx", indexStatus: " ", workStatus: "M", kind: "modified", add: 4, del: 1 },
	{ path: "src/lib/new.ts", indexStatus: " ", workStatus: "?", kind: "untracked", add: 8, del: 0 },
	{ path: "docs/old.md", indexStatus: " ", workStatus: "D", kind: "deleted", add: 0, del: 9 },
	{ path: "src/logo.png", indexStatus: "A", workStatus: " ", kind: "added", binary: true },
	{ path: "src/renamed.ts", from: "src/orig.ts", indexStatus: "R", workStatus: " ", kind: "renamed", add: 1, del: 1 },
	{ path: "README.md", indexStatus: "M", workStatus: "M", kind: "modified", add: 2, del: 0 },
	{ path: "conflict.txt", indexStatus: "U", workStatus: "U", kind: "conflict" },
];

const SAMPLE_COUNTS = { total: 8, conflicts: 1, staged: 3, unstaged: 4, untracked: 1 };

describe("GitWorkbench changes page", () => {
	it("groups files into collapsible directories with icons, statuses, counts and tri-state group selection", async () => {
		installFetch({ info: makeInfo({ files: SAMPLE_FILES, counts: SAMPLE_COUNTS }) });
		renderWorkbench();
		await waitReady();

		expect(screen.getByTestId("git-workbench-changes-count").textContent).toBe("8");
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
		// 目录分组：根文件直接列出，其余在可折叠目录下
		expect(screen.getByTestId("git-workbench-dir-docs")).toBeTruthy();
		expect(screen.getByTestId("git-workbench-dir-src")).toBeTruthy();
		expect(screen.getByTestId("git-workbench-dir-src/components")).toBeTruthy();
		expect(screen.getByTestId("git-workbench-dir-src/lib")).toBeTruthy();
		expect(screen.getByTestId("git-workbench-dir-count-src/components").textContent).toBe("2");
		expect(screen.getByTestId("git-workbench-file-src/components/App.tsx")).toBeTruthy();

		// 状态徽标与 +N/−N（绿色/红色类），二进制不显示行数
		expect(screen.getByTestId("git-workbench-file-status-src/components/App.tsx").textContent).toBe("改");
		expect(screen.getByTestId("git-workbench-file-status-src/lib/new.ts").textContent).toBe("新");
		expect(screen.getByTestId("git-workbench-file-status-docs/old.md").textContent).toBe("删");
		expect(screen.getByTestId("git-workbench-file-status-src/renamed.ts").textContent).toBe("重命名");
		expect(screen.getByTestId("git-workbench-file-status-conflict.txt").textContent).toBe("冲突");
		expect(screen.getByTestId("git-workbench-file-add-src/components/App.tsx").textContent).toBe("+12");
		expect(screen.getByTestId("git-workbench-file-del-src/components/App.tsx").textContent).toBe("−3");
		expect(screen.getByTestId("git-workbench-file-del-docs/old.md").textContent).toBe("−9");
		expect(screen.getByTestId("git-workbench-file-src/logo.png").textContent).toContain("二进制");
		expect(screen.queryByTestId("git-workbench-file-add-src/logo.png")).toBeNull();
		// 重命名提示原路径
		expect(screen.getByTestId("git-workbench-file-src/renamed.ts").textContent).toContain("由 src/orig.ts 重命名");

		// 默认全选
		expect((screen.getByTestId("git-workbench-select-all") as HTMLInputElement).checked).toBe(true);
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("8/8");

		// 折叠目录隐藏子文件，展开恢复
		const componentToggle = screen.getByTestId("git-workbench-dir-toggle-src/components");
		fireEvent.click(componentToggle);
		expect(componentToggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("git-workbench-file-src/components/App.tsx")).toBeNull();
		expect(screen.getByTestId("git-workbench-file-src/renamed.ts")).toBeTruthy();
		fireEvent.click(componentToggle);
		expect(screen.getByTestId("git-workbench-file-src/components/App.tsx")).toBeTruthy();

		// 取消一个文件：全选变部分选中（indeterminate），所属目录也部分选中
		fireEvent.click(screen.getByTestId("git-workbench-file-check-src/components/App.tsx"));
		const selectAll = screen.getByTestId("git-workbench-select-all") as HTMLInputElement;
		expect(selectAll.checked).toBe(false);
		expect(selectAll.indeterminate).toBe(true);
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("7/8");
		expect(screen.getByTestId("git-workbench-selection-count").getAttribute("data-state")).toBe("partial");
		const dirCheck = screen.getByTestId("git-workbench-dir-check-src/components") as HTMLInputElement;
		expect(dirCheck.checked).toBe(false);
		expect(dirCheck.indeterminate).toBe(true);

		// 点击目录勾选：整组全选；再点整组取消
		fireEvent.click(dirCheck);
		expect(dirCheck.checked).toBe(true);
		expect(dirCheck.indeterminate).toBe(false);
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("8/8");
		fireEvent.click(screen.getByTestId("git-workbench-dir-check-src/components"));
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("6/8");
		expect((screen.getByTestId("git-workbench-file-check-src/components/App.tsx") as HTMLInputElement).checked).toBe(false);
		expect((screen.getByTestId("git-workbench-file-check-src/components/Header.tsx") as HTMLInputElement).checked).toBe(false);
		expect((screen.getByTestId("git-workbench-file-check-src/renamed.ts") as HTMLInputElement).checked).toBe(true);

		// 点击全选标签恢复全选
		fireEvent.click(screen.getByText("全选", { selector: "span" }));
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("8/8");
	});

	it("keeps whole-file commit semantics and shows the partial-staged hint for files with both staged and unstaged changes", async () => {
		const mixedFiles: WorkbenchGitFile[] = [
			{ path: "src/mixed.ts", indexStatus: "M", workStatus: "M", kind: "modified", add: 5, del: 2 },
			{ path: "src/staged.ts", indexStatus: "M", workStatus: " ", kind: "modified", add: 1, del: 0 },
			{ path: "src/work.ts", indexStatus: " ", workStatus: "M", kind: "modified", add: 2, del: 1 },
		];
		const { calls } = installFetch({
			info: makeInfo({ files: mixedFiles, counts: { total: 3, conflicts: 0, staged: 2, unstaged: 2, untracked: 0 } }),
			post: (body) =>
				body.action === "commitSelected"
					? { data: { hash: "aaa1111", summary: "整个文件提交", info: makeInfo({ files: [], counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 } }) } }
					: undefined,
		});
		renderWorkbench();
		await waitReady();

		// 只有同文件两侧都有改动的行带部分暂存标记与提示；单侧暂存/单侧工作区改动不标记
		expect(screen.getByTestId("git-workbench-file-src/mixed.ts").getAttribute("data-partial")).toBe("true");
		const mark = screen.getByTestId("git-workbench-file-partial-src/mixed.ts");
		expect(mark.getAttribute("title")).toBe("部分暂存");
		expect(mark.getAttribute("aria-label")).toBe("部分暂存");
		expect(screen.getByTestId("git-workbench-file-status-src/mixed.ts").getAttribute("title")).toBe("部分暂存");
		expect(screen.getByTestId("git-workbench-file-src/staged.ts").getAttribute("data-partial")).toBeNull();
		expect(screen.queryByTestId("git-workbench-file-partial-src/staged.ts")).toBeNull();
		expect(screen.getByTestId("git-workbench-file-src/work.ts").getAttribute("data-partial")).toBeNull();

		// 默认全选：提示可见，说明勾选提交按整个文件处理，未暂存部分也会一并提交
		const hint = screen.getByTestId("git-workbench-partial-staged-hint");
		expect(hint.textContent).toContain("所选文件中有 1 个含部分暂存的同文件改动");
		expect(hint.textContent).toContain("整个文件");
		expect(hint.textContent).toContain("未暂存的部分也会一并提交");

		// 取消勾选该文件 → 提示消失；重新勾选 → 提示恢复
		fireEvent.click(screen.getByTestId("git-workbench-file-check-src/mixed.ts"));
		expect(screen.queryByTestId("git-workbench-partial-staged-hint")).toBeNull();
		fireEvent.click(screen.getByTestId("git-workbench-file-check-src/mixed.ts"));
		expect(screen.getByTestId("git-workbench-partial-staged-hint")).toBeTruthy();

		// 提交发送的是整个文件路径（每个文件一次），不会只提交暂存部分
		fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "整个文件提交" } });
		fireEvent.click(screen.getByTestId("git-workbench-commit-btn"));
		await waitFor(() => expect(callBodies(calls, "commitSelected")).toHaveLength(1));
		const body = callBodies(calls, "commitSelected")[0]!;
		const paths = body.paths as string[];
		expect(paths).toEqual(["src/mixed.ts", "src/staged.ts", "src/work.ts"]);
		expect(paths.filter((path) => path === "src/mixed.ts")).toHaveLength(1);
		expect("all" in body).toBe(false);
	});

	it("opens the existing diff viewer with staged / worktree / untracked / rename distinctions", async () => {
		installFetch({ info: makeInfo({ files: SAMPLE_FILES, counts: SAMPLE_COUNTS }) });
		const { onOpenGitDiff } = renderWorkbench();
		await waitReady();

		fireEvent.click(screen.getByTestId("git-workbench-file-open-src/components/App.tsx"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({ path: "src/components/App.tsx", mode: "staged", label: "暂存区差异" });

		fireEvent.click(screen.getByTestId("git-workbench-file-open-src/components/Header.tsx"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({ path: "src/components/Header.tsx", mode: "worktree", label: "工作区差异" });

		fireEvent.click(screen.getByTestId("git-workbench-file-open-README.md"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({ path: "README.md", mode: "worktree", label: "工作区差异" });

		fireEvent.click(screen.getByTestId("git-workbench-file-open-src/lib/new.ts"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({ path: "src/lib/new.ts", mode: "untracked", label: "未跟踪" });

		fireEvent.click(screen.getByTestId("git-workbench-file-open-src/renamed.ts"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({
			path: "src/renamed.ts",
			from: "src/orig.ts",
			mode: "staged",
			label: "暂存区差异",
		});

		// 点击文件名不会误触勾选
		expect((screen.getByTestId("git-workbench-file-check-src/components/App.tsx") as HTMLInputElement).checked).toBe(true);
	});

	it("suggests commit messages locally from the selected files only", async () => {
		installFetch({ info: makeInfo({ files: SAMPLE_FILES, counts: SAMPLE_COUNTS }) });
		renderWorkbench();
		await waitReady();

		const textarea = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;
		const sparkle = screen.getByTestId("git-workbench-suggest-btn");
		expect(sparkle.hasAttribute("disabled")).toBe(false);

		// 只留 README.md
		fireEvent.click(screen.getByTestId("git-workbench-select-all"));
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("0/8");
		expect(sparkle.hasAttribute("disabled")).toBe(true);
		fireEvent.click(screen.getByTestId("git-workbench-file-check-README.md"));
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("1/8");
		fireEvent.click(sparkle);
		expect(textarea.value).toBe("更新 README.md");
		expect(screen.queryByTestId("git-workbench-commit-notice")).toBeNull();

		// 再加一个未跟踪文件 → 多条建议按路径排序
		fireEvent.click(screen.getByTestId("git-workbench-file-check-src/lib/new.ts"));
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("2/8");
		fireEvent.click(sparkle);
		expect(textarea.value.split("\n")[0]).toBe("更新 2 个文件");
		expect(textarea.value).toContain("- 更新 README.md");
		expect(textarea.value).toContain("- 添加 src/lib/new.ts");
		expect(textarea.value).not.toContain("App.tsx");
	});

	it("commits only the checked paths via commitSelected, reports success and never auto-selects remaining unchecked files", async () => {
		const remaining = [
			{ path: "src/lib/new.ts", indexStatus: " ", workStatus: "?", kind: "untracked" as const, add: 8, del: 0 },
			{ path: "docs/old.md", indexStatus: " ", workStatus: "D", kind: "deleted" as const, add: 0, del: 9 },
		];
		const nextInfo = makeInfo({ files: remaining, counts: { total: 2, conflicts: 0, staged: 0, unstaged: 2, untracked: 1 } });
		let currentInfo = makeInfo({ files: SAMPLE_FILES, counts: SAMPLE_COUNTS });
		const { calls } = installFetch({
			info: () => ({ ok: true, data: currentInfo }),
			post: (body) => {
				if (body.action === "commitSelected") {
					currentInfo = nextInfo;
					return { data: { hash: "beef123", summary: "整理组件与文档", info: nextInfo } };
				}
				return undefined;
			},
		});
		const events = vi.fn();
		window.addEventListener("piweb:git-mutated", events);
		try {
			renderWorkbench();
			await waitReady();
			const commitBtn = screen.getByTestId("git-workbench-commit-btn") as HTMLButtonElement;
			const menuBtn = screen.getByTestId("git-workbench-commit-menu-btn") as HTMLButtonElement;
			// 没有提交信息：禁用并说明原因；点不动
			expect(commitBtn.disabled).toBe(true);
			expect(menuBtn.disabled).toBe(true);
			expect(commitBtn.getAttribute("title")).toBe("请输入提交说明");
			fireEvent.click(commitBtn);

			fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "  整理组件与文档  " } });
			expect(commitBtn.disabled).toBe(false);
			expect(menuBtn.disabled).toBe(false);

			// 取消两个文件（一个目录文件 + 一个根目录文件）：它们绝不能被提交
			fireEvent.click(screen.getByTestId("git-workbench-file-check-src/lib/new.ts"));
			fireEvent.click(screen.getByTestId("git-workbench-file-check-docs/old.md"));
			expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("6/8");

			fireEvent.click(commitBtn);
			await waitFor(() => expect(callBodies(calls, "commitSelected")).toHaveLength(1));
			const body = callBodies(calls, "commitSelected")[0]!;
			expect(body.action).toBe("commitSelected");
			expect(body.cwd).toBe(CWD);
			expect(body.message).toBe("整理组件与文档");
			expect(body.push).toBe(false);
			expect(body.branch).toBe("feature/git-tab");
			expect(body.paths).toEqual([
				"src/components/App.tsx",
				"src/components/Header.tsx",
				"src/logo.png",
				"src/renamed.ts",
				"README.md",
				"conflict.txt",
			]);
			expect(body.paths).not.toContain("src/lib/new.ts");
			expect(body.paths).not.toContain("docs/old.md");
			expect("all" in body).toBe(false);

			const notice = await screen.findByTestId("git-workbench-commit-notice");
			expect(notice.getAttribute("data-tone")).toBe("ok");
			expect(notice.textContent).toContain("已提交 beef123：整理组件与文档");
			expect(events).toHaveBeenCalled();
			// 提交说明已清空；剩余未勾选文件保持未勾选（0/2），不隐式全选
			expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("");
			await waitFor(() => expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("0/2"));
			expect((screen.getByTestId("git-workbench-select-all") as HTMLInputElement).checked).toBe(false);
			expect(screen.getByTestId("git-workbench-commit-btn").hasAttribute("disabled")).toBe(true);
			// 全部取消勾选后禁用原因变为「请先勾选要提交的文件」
			fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "再试一次" } });
			expect(screen.getByTestId("git-workbench-commit-btn").getAttribute("title")).toBe("请先勾选要提交的文件");
		} finally {
			window.removeEventListener("piweb:git-mutated", events);
		}
	});

	it("supports the split button 'commit & push' and reports success", async () => {
		let currentInfo = makeInfo({ files: [fileEntry("src/a.ts", { add: 2, del: 0 })], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } });
		const nextInfo = makeInfo({ files: [], counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 } });
		const { calls } = installFetch({
			info: () => ({ ok: true, data: currentInfo }),
			post: (body) => {
				if (body.action !== "commitSelected") return undefined;
				currentInfo = nextInfo;
				return { data: { hash: "c0ffee1", summary: "msg", pushed: true, pushOutput: "ok", info: nextInfo } };
			},
		});
		renderWorkbench();
		await waitReady();

		const textarea = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;
		const menuBtn = screen.getByTestId("git-workbench-commit-menu-btn");
		// 未填信息时下拉按钮同样禁用
		expect(menuBtn.hasAttribute("disabled")).toBe(true);
		fireEvent.change(textarea, { target: { value: "第一次提交" } });

		// 打开下拉菜单 → 提交并推送
		fireEvent.click(menuBtn);
		expect(menuBtn.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("git-workbench-commit-push-btn").textContent).toContain("提交并推送");
		fireEvent.click(screen.getByTestId("git-workbench-commit-push-btn"));
		await waitFor(() => expect(callBodies(calls, "commitSelected")).toHaveLength(1));
		expect(callBodies(calls, "commitSelected")[0]!.push).toBe(true);
		await waitFor(() => expect(screen.getByTestId("git-workbench-commit-notice").textContent).toContain("已提交并推送 c0ffee1：msg"));
		expect(screen.queryByTestId("git-workbench-commit-menu")).toBeNull();
		// 提交后工作区干净
		expect(await screen.findByTestId("git-workbench-changes-empty")).toBeTruthy();
		expect(screen.getByTestId("git-workbench-commit-btn").hasAttribute("disabled")).toBe(true);
	});

	it("auto-selects all files when changes appear after the workbench was clean, but never re-selects after a partial commit", async () => {
		let currentInfo = makeInfo({ files: [], counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 } });
		installFetch({ info: () => ({ ok: true, data: currentInfo }) });
		const view = renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-changes-empty")).toBeTruthy();

		// 刷新后出现两个新改动：从干净状态 → 默认全选
		currentInfo = makeInfo({ files: [fileEntry("a.ts"), fileEntry("b.ts")], counts: { total: 2, conflicts: 0, staged: 2, unstaged: 0, untracked: 0 } });
		fireEvent.click(screen.getByTestId("git-workbench-refresh-btn"));
		await screen.findByTestId("git-workbench-file-a.ts");
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("2/2");
		expect((screen.getByTestId("git-workbench-select-all") as HTMLInputElement).checked).toBe(true);

		// 用户取消勾选 b.ts 后刷新又出现 c.ts：保留用户选择，新文件不自动勾选
		fireEvent.click(screen.getByTestId("git-workbench-file-check-b.ts"));
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("1/2");
		currentInfo = makeInfo({
			files: [fileEntry("a.ts"), fileEntry("b.ts"), fileEntry("c.ts")],
			counts: { total: 3, conflicts: 0, staged: 3, unstaged: 0, untracked: 0 },
		});
		fireEvent.click(screen.getByTestId("git-workbench-refresh-btn"));
		await screen.findByTestId("git-workbench-file-c.ts");
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("1/3");
		expect((screen.getByTestId("git-workbench-file-check-a.ts") as HTMLInputElement).checked).toBe(true);
		expect((screen.getByTestId("git-workbench-file-check-b.ts") as HTMLInputElement).checked).toBe(false);
		expect((screen.getByTestId("git-workbench-file-check-c.ts") as HTMLInputElement).checked).toBe(false);
		view.view.unmount();
	});

	it("shows partial failure when commit succeeds but push fails, and keeps drafts on commit errors", async () => {
		const nextInfo = makeInfo({ files: [], counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 } });
		let currentInfo = makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } });
		installFetch({
			info: () => ({ ok: true, data: currentInfo }),
			post: (body) => {
				if (body.action !== "commitSelected") return undefined;
				currentInfo = nextInfo;
				return { data: { hash: "c0ffee2", summary: "msg", pushed: false, pushError: "remote rejected (non-fast-forward)", info: nextInfo } };
			},
		});
		renderWorkbench();
		await waitReady();
		const textarea = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;

		// 提交成功但推送失败：给出警告反馈且清空已提交的说明
		fireEvent.change(textarea, { target: { value: "提交但推送失败" } });
		fireEvent.click(screen.getByTestId("git-workbench-commit-menu-btn"));
		fireEvent.click(screen.getByTestId("git-workbench-commit-push-btn"));
		const partial = await screen.findByTestId("git-workbench-commit-notice");
		expect(partial.getAttribute("data-tone")).toBe("warn");
		expect(partial.textContent).toContain("已提交 c0ffee2，但推送失败：remote rejected (non-fast-forward)");
		expect(textarea.value).toBe("");
		await screen.findByTestId("git-workbench-changes-empty");
	});

	it("keeps draft, selection and shows error when commitSelected itself fails", async () => {
		installFetch({
			info: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }),
			post: (body) => (body.action === "commitSelected" ? { ok: false, error: "nothing to commit", status: 400 } : undefined),
		});
		renderWorkbench();
		await waitReady();
		const textarea = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;
		fireEvent.change(textarea, { target: { value: "保留这段说明" } });
		fireEvent.click(screen.getByTestId("git-workbench-commit-btn"));
		const notice = await screen.findByTestId("git-workbench-commit-notice");
		expect(notice.getAttribute("data-tone")).toBe("error");
		expect(notice.textContent).toContain("提交失败：nothing to commit");
		// 草稿与勾选保持原样
		expect(textarea.value).toBe("保留这段说明");
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("1/1");
	});

	it("prevents duplicate commit submissions while a commit is in flight", async () => {
		const gate = deferred();
		const { calls } = installFetch({
			info: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }),
			post: (body) =>
				body.action === "commitSelected"
					? { delay: gate.promise, data: { hash: "abc9999", summary: "msg", info: makeInfo({ files: [] }) } }
					: undefined,
		});
		renderWorkbench();
		await waitReady();
		fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "msg" } });
		const commitBtn = screen.getByTestId("git-workbench-commit-btn");
		fireEvent.click(commitBtn);
		fireEvent.click(commitBtn);
		expect(callBodies(calls, "commitSelected")).toHaveLength(1);
		expect(commitBtn.textContent).toContain("提交中");
		expect(commitBtn.hasAttribute("disabled")).toBe(true);
		// 提交中不能切分支 / 推送
		expect(screen.getByTestId("git-workbench-push-btn").hasAttribute("disabled")).toBe(true);
		expect(screen.getByTestId("git-workbench-branch-btn").hasAttribute("disabled")).toBe(true);
		act(() => gate.resolve());
		await screen.findByTestId("git-workbench-commit-notice");
	});

	it("preserves text typed into the commit message box while a commit is in flight", async () => {
		const gate = deferred();
		installFetch({
			info: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }),
			post: (body) =>
				body.action === "commitSelected"
					? { delay: gate.promise, data: { hash: "abc9999", summary: "first", info: makeInfo({ files: [] }) } }
					: undefined,
		});
		renderWorkbench();
		await waitReady();
		const textarea = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;
		fireEvent.change(textarea, { target: { value: "first" } });
		fireEvent.click(screen.getByTestId("git-workbench-commit-btn"));
		expect(textarea.hasAttribute("disabled")).toBe(false);
		fireEvent.change(textarea, { target: { value: "follow-up draft" } });
		act(() => gate.resolve());
		await screen.findByTestId("git-workbench-commit-notice");
		expect(textarea.value).toBe("follow-up draft");
	});

	it("shows clean state and statusError warning without claiming the tree is clean", async () => {
		installFetch({ info: makeInfo({ files: [], counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 } }) });
		const view = renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-changes-empty").textContent).toContain("工作区干净");
		expect(screen.getByTestId("git-workbench-select-all").hasAttribute("disabled")).toBe(true);
		expect(screen.getByTestId("git-workbench-commit-btn").hasAttribute("disabled")).toBe(true);
		expect(screen.getByTestId("git-workbench-commit-message").hasAttribute("disabled")).toBe(false);
		expect(screen.queryByTestId("git-workbench-changes-count")).toBeNull();
		view.view.unmount();
		cleanup();

		installFetch({ info: makeInfo({ files: [], statusError: "index.lock exists", counts: undefined }) });
		renderWorkbench();
		await waitReady();
		expect(screen.getByTestId("git-workbench-status-error").textContent).toContain("Git 状态暂时无法读取");
		expect(screen.queryByTestId("git-workbench-changes-empty")).toBeNull();
		expect(screen.getByTestId("git-workbench-commit-message").hasAttribute("disabled")).toBe(true);
		expect(screen.getByTestId("git-workbench-commit-btn").hasAttribute("disabled")).toBe(true);
	});

	it("resets commit draft and selection with a stale-response guard when the repository cwd changes", async () => {
		const { calls } = installFetch({
			info: (cwd) =>
				cwd === CWD
					? { ok: true, data: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }) }
					: { ok: true, data: makeInfo({ root: "/repo/other", files: [fileEntry("other.ts"), fileEntry("other2.ts")], counts: { total: 2, conflicts: 0, staged: 2, unstaged: 0, untracked: 0 } }) },
		});
		const view = renderWorkbench();
		await waitReady();
		fireEvent.change(screen.getByTestId("git-workbench-commit-message"), { target: { value: "仓库 A 的草稿" } });
		expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("1/1");

		view.view.rerender(<GitWorkbench cwd="/repo/other" active />);
		await waitFor(() => expect(screen.getByTestId("git-workbench-selection-count").textContent).toBe("2/2"));
		expect((screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement).value).toBe("");
		expect(screen.getByTestId("git-workbench-file-other.ts")).toBeTruthy();
		expect(calls.some((c) => c.url.includes(encodeURIComponent("/repo/other")))).toBe(true);
	});
});

describe("GitWorkbench history page", () => {
	it("loads real history with timeline rows, refs, author avatar, relative times, uncommitted row and scope toggle", async () => {
		const { calls } = installFetch({
			info: makeInfo({
				files: [fileEntry("src/a.ts"), fileEntry("src/b.ts")],
				counts: { total: 2, conflicts: 0, staged: 2, unstaged: 0, untracked: 0 },
				insertions: 5,
				deletions: 1,
			}),
			history: ({ scope, skip }) => {
				if (scope === "all") return { ok: true, commits: [{ ...DEFAULT_COMMITS[0]!, hash: "fffffff", subject: "All-only commit", refs: ["other"] }], hasMore: false };
				if (skip === 0) return { ok: true, commits: DEFAULT_COMMITS, hasMore: false };
				return { ok: true, commits: [], hasMore: false };
			},
		});
		renderWorkbench();
		await waitReady();
		// 切到历史页才读取历史
		expect(getCalls(calls, "history=1")).toHaveLength(0);
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		expect(screen.getByTestId("git-workbench-tab-history").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("git-workbench-pane-changes").hasAttribute("hidden")).toBe(true);
		expect(screen.getByTestId("git-workbench-pane-history").hasAttribute("hidden")).toBe(false);

		const firstCall = getCalls(calls, "history=1")[0]!;
		expect(firstCall.url).toContain("cwd=%2Frepo%2Fdemo");
		expect(firstCall.url).toContain("history=1");
		expect(firstCall.url).toContain("scope=current");
		expect(firstCall.url).toContain("skip=0");
		expect(firstCall.url).toContain("limit=80");

		// 顶部「未提交的更改」行
		const uncommitted = await screen.findByTestId("git-workbench-history-uncommitted");
		expect(uncommitted.textContent).toContain("未提交的更改");
		expect(uncommitted.textContent).toContain("2 个文件");
		expect(uncommitted.textContent).toContain("+5");
		expect(uncommitted.textContent).toContain("−1");

		const row1 = screen.getByTestId("git-workbench-commit-1a2b3c4");
		expect(row1.textContent).toContain("Add git workbench");
		expect(row1.textContent).toContain("feature/git-tab");
		expect(row1.textContent).toContain("Alice");
		expect(row1.textContent).toContain("A");
		expect(row1.textContent).toContain("1a2b3c4");
		expect(row1.textContent).toContain("3 分钟前");
		expect(row1.getAttribute("aria-label")).toBe("提交 1a2b3c4：Add git workbench");

		const row2 = screen.getByTestId("git-workbench-commit-9f8e7d6");
		expect(row2.textContent).toContain("main");
		expect(row2.textContent).toContain("v1.0");
		expect(row2.textContent).not.toContain("tag:");
		expect(row2.textContent).toContain("Bob");
		expect(row2.textContent).toContain("2 小时前");

		const row3 = screen.getByTestId("git-workbench-commit-5c6d7e8");
		expect(row3.textContent).toContain("Carol");
		expect(row3.textContent).toContain("2 天前");

		// 点「未提交的更改」切回更改页
		fireEvent.click(uncommitted);
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("git-workbench-pane-changes").hasAttribute("hidden")).toBe(false);

		// 回到历史页，切「全部」重新请求 scope=all
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		fireEvent.click(screen.getByTestId("git-workbench-history-scope-all"));
		expect(screen.getByTestId("git-workbench-history-scope-all").getAttribute("aria-pressed")).toBe("true");
		await screen.findByTestId("git-workbench-commit-fffffff");
		const allCall = getCalls(calls, "scope=all")[0]!;
		expect(allCall.url).toContain("skip=0");
		expect(screen.queryByTestId("git-workbench-commit-1a2b3c4")).toBeNull();
		expect(screen.getByTestId("git-workbench-commit-fffffff").textContent).toContain("All-only commit");

		// 搜索只在本地过滤，不额外发请求
		const historyCallsBefore = getCalls(calls, "history=1").length;
		const search = screen.getByTestId("git-workbench-history-search");
		fireEvent.change(search, { target: { value: "missing-term" } });
		expect(screen.getByTestId("git-workbench-history-empty").textContent).toBe("没有匹配的提交");
		fireEvent.change(search, { target: { value: "all-only" } });
		expect(screen.getByTestId("git-workbench-commit-fffffff")).toBeTruthy();
		expect(getCalls(calls, "history=1").length).toBe(historyCallsBefore);
		fireEvent.click(screen.getByTestId("git-workbench-history-search-clear"));
		expect((screen.getByTestId("git-workbench-history-search") as HTMLInputElement).value).toBe("");
	});

	it("filters by author / hash / refs, loads more pages, and handles load-more and initial load failures", async () => {
		let loadMoreFail = true;
		const { calls } = installFetch({
			info: makeInfo(),
			history: ({ skip }) => {
				if (skip === 0) return { ok: true, commits: DEFAULT_COMMITS, hasMore: true };
				if (loadMoreFail) return { ok: false, error: "网络中断" };
				return { ok: true, commits: [{ hash: "7777777", subject: "Older commit", author: "Dave", relative: "", timestamp: NOW - 5 * 86_400_000, refs: ["release/v2"] }], hasMore: false };
			},
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		await screen.findByTestId("git-workbench-commit-1a2b3c4");

		const search = screen.getByTestId("git-workbench-history-search") as HTMLInputElement;
		fireEvent.change(search, { target: { value: "bob" } });
		expect(screen.queryByTestId("git-workbench-commit-1a2b3c4")).toBeNull();
		expect(screen.getByTestId("git-workbench-commit-9f8e7d6")).toBeTruthy();
		fireEvent.change(search, { target: { value: "5c6d" } });
		expect(screen.getByTestId("git-workbench-commit-5c6d7e8")).toBeTruthy();
		fireEvent.change(search, { target: { value: "unknown" } });
		expect(screen.getByTestId("git-workbench-history-empty").textContent).toBe("没有匹配的提交");
		fireEvent.click(screen.getByTestId("git-workbench-history-search-clear"));

		// 加载更多失败：保留现有列表并显示错误；再次点击成功追加
		const loadMore = screen.getByTestId("git-workbench-load-more");
		fireEvent.click(loadMore);
		expect((await screen.findByTestId("git-workbench-load-more-error")).textContent).toContain("网络中断");
		expect(screen.getByTestId("git-workbench-commit-1a2b3c4")).toBeTruthy();
		expect(getCalls(calls, "skip=3")[0]!.url).toContain("limit=80");

		loadMoreFail = false;
		fireEvent.click(screen.getByTestId("git-workbench-load-more"));
		const older = await screen.findByTestId("git-workbench-commit-7777777");
		expect(older.textContent).toContain("Older commit");
		expect(older.textContent).toContain("release/v2");
		expect(screen.queryByTestId("git-workbench-load-more")).toBeNull();
		expect(screen.queryByTestId("git-workbench-load-more-error")).toBeNull();
		cleanup();

		// 初始加载失败 → 错误卡片 + 重试
		let attempts = 0;
		installFetch({
			info: makeInfo(),
			history: () => {
				attempts += 1;
				return attempts === 1 ? { ok: false, error: "读取失败" } : { ok: true, commits: DEFAULT_COMMITS, hasMore: false };
			},
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		const errorCard = await screen.findByTestId("git-workbench-history-error");
		expect(errorCard.textContent).toContain("读取失败");
		fireEvent.click(screen.getByTestId("git-workbench-history-retry"));
		await screen.findByTestId("git-workbench-commit-1a2b3c4");
		expect(attempts).toBe(2);
	});

	it("expands a commit to load its real files and previews historical diffs via onOpenGitDiff", async () => {
		const commitFiles = vi.fn((hash: string) => ({
			ok: true,
			files:
				hash === "1a2b3c4"
					? [
							{ path: "src/components/App.tsx", status: "M" as const, add: 10, del: 2, binary: false },
							{ path: "src/renamed.ts", from: "src/orig.ts", status: "R" as const, add: 1, del: 1, binary: false },
							{ path: "assets/logo.png", status: "A" as const, add: 0, del: 0, binary: true },
						]
					: [],
		}));
		const { calls } = installFetch({
			info: makeInfo(),
			history: () => ({ ok: true, commits: DEFAULT_COMMITS, hasMore: false }),
			commitFiles,
		});
		const { onOpenGitDiff } = renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		const row = await screen.findByTestId("git-workbench-commit-1a2b3c4");

		fireEvent.click(row);
		expect(row.getAttribute("aria-expanded")).toBe("true");
		expect(calls.some((c) => c.url.includes("commitFiles=1a2b3c4"))).toBe(true);
		const details = await screen.findByTestId("git-workbench-commit-details-1a2b3c4");
		expect(details.textContent).toContain("3 个文件改动");
		expect(within(details).getByTestId("git-workbench-commit-file-src/components/App.tsx").textContent).toContain("+10");
		expect(within(details).getByTestId("git-workbench-commit-file-src/components/App.tsx").textContent).toContain("−2");
		expect(within(details).getByTestId("git-workbench-commit-file-assets/logo.png").textContent).toContain("二进制");
		expect(within(details).getByTestId("git-workbench-commit-file-src/renamed.ts").textContent).toContain("src/orig.ts →");

		fireEvent.click(within(details).getByTestId("git-workbench-commit-file-src/components/App.tsx"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({
			path: "src/components/App.tsx",
			mode: "commit",
			hash: "1a2b3c4",
			label: "1a2b3c4 Add git workbench",
		});
		fireEvent.click(within(details).getByTestId("git-workbench-commit-file-src/renamed.ts"));
		expect(onOpenGitDiff).toHaveBeenLastCalledWith({
			path: "src/renamed.ts",
			from: "src/orig.ts",
			mode: "commit",
			hash: "1a2b3c4",
			label: "1a2b3c4 Add git workbench",
		});
		// 点击文件不会折叠/误触别的提交
		expect(commitFiles).toHaveBeenCalledTimes(1);

		// 再次点击同一提交折叠
		fireEvent.click(row);
		expect(row.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("git-workbench-commit-details-1a2b3c4")).toBeNull();

		// 展开另一个提交的错误与重试
		fireEvent.click(screen.getByTestId("git-workbench-commit-9f8e7d6"));
		expect((await screen.findByTestId("git-workbench-commit-files-empty")).textContent).toContain("此提交没有文件改动");
	});

	it("shows commit file loading errors with retry and empty history state", async () => {
		let failFiles = true;
		installFetch({
			info: makeInfo(),
			history: () => ({ ok: true, commits: [DEFAULT_COMMITS[0]!], hasMore: false }),
			commitFiles: () => (failFiles ? { ok: false, error: "对象不存在" } : { ok: true, files: [{ path: "a.ts", status: "A", add: 1, del: 0, binary: false }] }),
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		fireEvent.click(await screen.findByTestId("git-workbench-commit-1a2b3c4"));
		expect((await screen.findByTestId("git-workbench-commit-files-error")).textContent).toContain("对象不存在");
		failFiles = false;
		fireEvent.click(screen.getByTestId("git-workbench-commit-files-retry"));
		expect(await screen.findByTestId("git-workbench-commit-file-a.ts")).toBeTruthy();
		cleanup();

		installFetch({ info: makeInfo(), history: () => ({ ok: true, commits: [], hasMore: false }) });
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-history"));
		expect((await screen.findByTestId("git-workbench-history-empty")).textContent).toBe("暂无提交历史");
		// 空历史时顶部未提交行仍存在
		expect(screen.getByTestId("git-workbench-history-uncommitted")).toBeTruthy();
	});
});

describe("GitWorkbench PR page", () => {
	function prInfo(overrides: Partial<WorkbenchGitInfo> = {}): WorkbenchGitInfo {
		return makeInfo({
			upstream: null,
			unpublished: 2,
			commits: [DEFAULT_COMMITS[0]!],
			unpublishedCommits: [DEFAULT_COMMITS[0]!, DEFAULT_COMMITS[1]!],
			...overrides,
		});
	}

	const BOARD_PULLS = {
		ok: true,
		items: [
			{ key: "pr:1", kind: "pull", number: 12, title: "Existing PR", url: "https://github.com/owner/repo/pull/12", head: "feature/git-tab", stateLabel: "进行中", tone: "info" },
			{ key: "pr:2", kind: "pull", number: 13, title: "Other PR", url: "https://github.com/owner/repo/pull/13", head: "other", stateLabel: "进行中", tone: "info" },
			{ key: "issue:1", kind: "issue", number: 1, title: "Issue", url: "https://github.com/owner/repo/issues/1" },
		],
	};

	it("drafts from real unpublished commits, offers real base branches, shows linked PRs and creates a PR with exact payload", async () => {
		const { calls } = installFetch({
			info: prInfo(),
			board: BOARD_PULLS,
			post: (body) => {
				if (body.action === "createPr") return { data: { url: "https://github.com/owner/repo/pull/99" } };
				return undefined;
			},
		});
		const events = vi.fn();
		window.addEventListener("piweb:git-mutated", events);
		try {
			renderWorkbench();
			await waitReady();
			fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
			expect(screen.getByTestId("git-workbench-pane-pr").hasAttribute("hidden")).toBe(false);

			// 复用 /api/board 的 PR 列表，只显示当前分支关联 PR
			const associated = await screen.findByTestId("git-workbench-pr-associated");
			const links = within(associated).getAllByTestId("git-workbench-pr-associated-link") as HTMLAnchorElement[];
			expect(links).toHaveLength(1);
			expect(links[0]!.getAttribute("href")).toBe("https://github.com/owner/repo/pull/12");
			expect(links[0]!.getAttribute("target")).toBe("_blank");
			expect(links[0]!.getAttribute("rel")).toContain("noopener");
			expect(links[0]!.textContent).toContain("#12");
			expect(links[0]!.textContent).toContain("Existing PR");
			expect(associated.textContent).not.toContain("Other PR");
			expect(associated.textContent).not.toContain("Issue");
			expect(calls.some((c) => c.url.startsWith("/api/board?cwd="))).toBe(true);

			// 基分支选择器：真实分支、排除当前分支、默认 main，图标 + 当前分支 + 小箭头
			const base = screen.getByTestId("git-workbench-pr-base") as HTMLButtonElement;
			expect(base.textContent).toContain("main");
			expect(base.querySelector("svg")).toBeTruthy();
			expect(screen.getByTestId("git-workbench-pr-base").closest("div")!.parentElement!.textContent).toContain("合并到");
			// 打开浮层：真实分支、当前项末尾勾、搜索与键盘选择可用
			fireEvent.click(base);
			const popover = await screen.findByTestId("git-workbench-pr-base-popover");
			expect(popover.getAttribute("role")).toBe("dialog");
			const options = within(popover).getAllByRole("option");
			expect(options.map((option) => option.textContent)).toEqual(["main"]);
			expect(within(options[0]!).getByTestId("git-workbench-pr-base-check")).toBeTruthy();
			expect(popover.querySelector("input[role='combobox']")).toBeTruthy();
			fireEvent.keyDown(within(popover).getByTestId("git-workbench-pr-base-search"), { key: "Escape" });
			expect(screen.queryByTestId("git-workbench-pr-base-popover")).toBeNull();
			expect(document.activeElement).toBe(base);

			// 标题与正文由真实未推送提交草拟，可编辑
			const title = screen.getByTestId("git-workbench-pr-title") as HTMLInputElement;
			const body = screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement;
			expect(title.value).toBe("Add git workbench");
			expect(body.value).toContain("- Add git workbench (1a2b3c4 · Alice)");
			expect(body.value).toContain("- Fix board layout (9f8e7d6 · Bob)");

			// 清空标题 → 禁用并提示
			fireEvent.change(title, { target: { value: "   " } });
			const submit = screen.getByTestId("git-workbench-pr-submit");
			expect(submit.hasAttribute("disabled")).toBe(true);
			expect(submit.getAttribute("title")).toBe("请填写 PR 标题");
			expect(callBodies(calls, "createPr")).toHaveLength(0);

			// 编辑草稿、勾选草稿 PR 后提交
			fireEvent.change(title, { target: { value: "  我的 PR 标题  " } });
			fireEvent.change(body, { target: { value: "自定义正文\n第二行" } });
			const draft = screen.getByTestId("git-workbench-pr-draft") as HTMLInputElement;
			expect(draft.checked).toBe(false);
			fireEvent.click(draft);
			expect(draft.checked).toBe(true);
			expect(submit.hasAttribute("disabled")).toBe(false);

			fireEvent.click(submit);
			await waitFor(() => expect(callBodies(calls, "createPr")).toHaveLength(1));
			expect(callBodies(calls, "createPr")[0]).toEqual({
				action: "createPr",
				cwd: CWD,
				branch: "feature/git-tab",
				base: "main",
				title: "我的 PR 标题",
				body: "自定义正文\n第二行",
				draft: true,
			});

			// 成功后显示跳转关联 PR 链接，并保留草稿
			const success = await screen.findByTestId("git-workbench-pr-success");
			expect(success.textContent).toContain("PR 已创建");
			const link = within(success).getByTestId("git-workbench-pr-link") as HTMLAnchorElement;
			expect(link.getAttribute("href")).toBe("https://github.com/owner/repo/pull/99");
			expect(link.getAttribute("target")).toBe("_blank");
			expect(link.getAttribute("rel")).toContain("noopener");
			expect(link.textContent).toContain("跳转关联 PR");
			expect(events).toHaveBeenCalled();
			expect((screen.getByTestId("git-workbench-pr-title") as HTMLInputElement).value).toBe("  我的 PR 标题  ");
			expect((screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement).value).toBe("自定义正文\n第二行");
			expect((screen.getByTestId("git-workbench-pr-draft") as HTMLInputElement).checked).toBe(true);
		} finally {
			window.removeEventListener("piweb:git-mutated", events);
		}
	});

	it("keeps title, body, base and draft intact on failure and shows the raw error", async () => {
		installFetch({
			info: prInfo(),
			board: { ok: true, items: [] },
			post: (body) => (body.action === "createPr" ? { ok: false, error: "gh auth login required", status: 502 } : undefined),
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const title = screen.getByTestId("git-workbench-pr-title") as HTMLInputElement;
		const body = screen.getByTestId("git-workbench-pr-body") as HTMLTextAreaElement;
		const draft = screen.getByTestId("git-workbench-pr-draft") as HTMLInputElement;
		fireEvent.change(title, { target: { value: "保留的标题" } });
		fireEvent.change(body, { target: { value: "保留的正文" } });
		fireEvent.click(draft);
		fireEvent.click(screen.getByTestId("git-workbench-pr-submit"));
		const error = await screen.findByTestId("git-workbench-pr-error");
		expect(error.getAttribute("role")).toBe("alert");
		expect(error.textContent).toContain("创建 PR 失败：gh auth login required");
		expect(screen.queryByTestId("git-workbench-pr-success")).toBeNull();
		// 草稿原样保留
		expect(title.value).toBe("保留的标题");
		expect(body.value).toBe("保留的正文");
		expect(draft.checked).toBe(true);
		expect(screen.getByTestId("git-workbench-pr-base").textContent).toContain("main");
		// 恢复后可再次提交
		expect(screen.getByTestId("git-workbench-pr-submit").hasAttribute("disabled")).toBe(false);
	});

	it("disables PR creation with clear hints for missing GitHub origin, detached HEAD, no commits and no base branch", async () => {
		installFetch({ info: prInfo({ githubRepo: null }), board: { ok: true, items: [] } });
		const view = renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		expect(screen.getByTestId("git-workbench-pr-hint").textContent).toContain("当前仓库未关联 GitHub 远端（origin）");
		expect(screen.getByTestId("git-workbench-pr-hint").textContent).toContain("添加指向 GitHub 的 origin 远端");
		expect(screen.getByTestId("git-workbench-pr-submit").hasAttribute("disabled")).toBe(true);
		view.view.unmount();
		cleanup();

		installFetch({ info: prInfo({ detached: true, branch: null }), board: { ok: true, items: [] } });
		const detachedView = renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		expect(screen.getByTestId("git-workbench-pr-hint").textContent).toContain("分离 HEAD 时无法创建 PR");
		expect(screen.getByTestId("git-workbench-pr-submit").hasAttribute("disabled")).toBe(true);
		detachedView.view.unmount();
		cleanup();

		installFetch({ info: makeInfo({ unpublished: 0, unpublishedCommits: [], commits: [] }), board: { ok: true, items: [] } });
		const emptyView = renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		expect(screen.getByTestId("git-workbench-pr-hint").textContent).toContain("当前分支还没有提交，无法创建 PR");
		expect(screen.getByTestId("git-workbench-pr-submit").hasAttribute("disabled")).toBe(true);
		emptyView.view.unmount();
		cleanup();

		// 只有当前分支、没有真实可用的基分支
		installFetch({
			info: prInfo({ defaultBranch: null }),
			branches: {
				available: true,
				isRepo: true,
				root: CWD,
				current: "feature/git-tab",
				detached: false,
				local: [{ name: "feature/git-tab", kind: "local", current: true }],
				remote: [],
			},
			board: { ok: true, items: [] },
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const base = screen.getByTestId("git-workbench-pr-base") as HTMLButtonElement;
		expect(base.disabled).toBe(true);
		expect(base.textContent).toContain("没有可用的基分支");
		expect(screen.getByTestId("git-workbench-pr-hint").textContent).toContain("没有可用的基分支");
		expect(screen.getByTestId("git-workbench-pr-submit").hasAttribute("disabled")).toBe(true);
	});

	it("resets the PR draft when the branch changes", async () => {
		const c1 = { ...DEFAULT_COMMITS[0]!, hash: "a111111", subject: "Branch A commit" };
		const c2 = { ...DEFAULT_COMMITS[0]!, hash: "b222222", subject: "Branch B commit" };
		let currentInfo = makeInfo({ unpublished: 1, unpublishedCommits: [c1], commits: [c1], branch: "feature/git-tab" });
		installFetch({
			info: () => ({ ok: true, data: currentInfo }),
			board: { ok: true, items: [] },
			post: (body) => {
				if (body.action === "switchBranch") {
					currentInfo = makeInfo({ branch: "main", unpublished: 1, unpublishedCommits: [c2], commits: [c2] });
					return { data: { current: "main", branches: DEFAULT_BRANCHES, info: currentInfo } };
				}
				return undefined;
			},
		});
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const title = screen.getByTestId("git-workbench-pr-title") as HTMLInputElement;
		expect(title.value).toBe("Branch A commit");
		// 切分支后草稿重置为新分支真实提交的草拟
		fireEvent.click(screen.getByTestId("git-workbench-branch-btn"));
		fireEvent.click(screen.getByTestId("git-workbench-branch-item-main"));
		await waitFor(() => expect(screen.getByTestId("git-workbench-branch-label").textContent).toBe("main"));
		await waitFor(() => expect((screen.getByTestId("git-workbench-pr-title") as HTMLInputElement).value).toBe("Branch B commit"));
	});

	it("searches and scrolls long base lists, selects by hover and keyboard, and closes on outside click / Escape / Tab", async () => {
		const manyBranches: WorkbenchBranches = {
			available: true,
			isRepo: true,
			root: CWD,
			current: "feature/git-tab",
			detached: false,
			local: [
				{ name: "feature/git-tab", kind: "local", current: true },
				...Array.from({ length: 12 }, (_, index) => ({
					name: `release/very-long-branch-name-${index + 1}`,
					kind: "local" as const,
					current: false,
				})),
				{ name: "main", kind: "local", current: false },
			],
			remote: [],
		};
		installFetch({ info: prInfo(), branches: manyBranches, board: { ok: true, items: [] } });
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const trigger = screen.getByTestId("git-workbench-pr-base") as HTMLButtonElement;
		expect(trigger.textContent).toContain("main");

		// 打开后搜索过滤、方向键移动、Enter 选择
		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		const popover = await screen.findByTestId("git-workbench-pr-base-popover");
		const search = within(popover).getByTestId("git-workbench-pr-base-search") as HTMLInputElement;
		expect(document.activeElement).toBe(search);
		expect(within(popover).getAllByRole("option")).toHaveLength(13);
		fireEvent.change(search, { target: { value: "release/very-long-branch-name-12" } });
		const filtered = within(popover).getAllByRole("option");
		expect(filtered).toHaveLength(1);
		expect(filtered[0]!.getAttribute("title")).toBe("release/very-long-branch-name-12");
		fireEvent.change(search, { target: { value: "not-found" } });
		expect(within(popover).getByTestId("git-workbench-pr-base-no-match").textContent).toContain("没有匹配的分支");
		fireEvent.change(search, { target: { value: "" } });
		const allOptions = within(popover).getAllByRole("option");
		expect(allOptions).toHaveLength(13);
		const option = within(popover).getByRole("option", { name: "release/very-long-branch-name-2" });
		fireEvent.mouseEnter(option);
		expect(option.getAttribute("data-active")).toBe("true");
		fireEvent.keyDown(search, { key: "Enter" });
		expect(trigger.textContent).toBe("release/very-long-branch-name-2");
		expect(screen.queryByTestId("git-workbench-pr-base-popover")).toBeNull();
		expect(document.activeElement).toBe(trigger);

		// 点击外部关闭
		fireEvent.click(trigger);
		await screen.findByTestId("git-workbench-pr-base-popover");
		fireEvent.pointerDown(document.body);
		expect(screen.queryByTestId("git-workbench-pr-base-popover")).toBeNull();

		// Tab 从浮层关闭并把焦点移到下一个控件
		fireEvent.click(trigger);
		const openPopover = await screen.findByTestId("git-workbench-pr-base-popover");
		fireEvent.keyDown(within(openPopover).getByTestId("git-workbench-pr-base-search"), { key: "Tab" });
		expect(screen.queryByTestId("git-workbench-pr-base-popover")).toBeNull();
		expect(document.activeElement).not.toBe(trigger);
	});

	it("flips the base popover upward near the bottom and clamps within a narrow viewport", async () => {
		installFetch({ info: prInfo(), board: { ok: true, items: [] } });
		renderWorkbench();
		await waitReady();
		fireEvent.click(screen.getByTestId("git-workbench-tab-pr"));
		const trigger = screen.getByTestId("git-workbench-pr-base") as HTMLButtonElement;
		const originalInnerWidth = window.innerWidth;
		const originalInnerHeight = window.innerHeight;
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
		Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
		vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
			left: 280,
			right: 400,
			top: 460,
			bottom: 491,
			width: 120,
			height: 31,
			x: 280,
			y: 460,
			toJSON: () => ({}),
		} as DOMRect);
		try {
			fireEvent.click(trigger);
			const popover = await screen.findByTestId("git-workbench-pr-base-popover");
			expect(popover.dataset.placement).toBe("top");
			expect(parseFloat(popover.style.left)).toBeGreaterThanOrEqual(8);
			expect(parseFloat(popover.style.left) + parseFloat(popover.style.width)).toBeLessThanOrEqual(312);
			expect(parseFloat(popover.style.top) + parseFloat(popover.style.maxHeight)).toBeLessThanOrEqual(500);
		} finally {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
			Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight });
		}
	});
});

describe("GitWorkbench external commands (tab switch / commit locate / re-press)", () => {
	it("applies tab commands and keeps responding when the same target is pressed again", async () => {
		const { calls } = installFetch({
			info: makeInfo(),
			history: () => ({ ok: true, commits: DEFAULT_COMMITS, hasMore: false }),
			board: { ok: true, items: [] },
		});
		const view = renderWorkbench({ command: { id: 1, tab: "pr" } });
		await waitReady();
		expect(screen.getByTestId("git-workbench-tab-pr").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("git-workbench-pane-pr").hasAttribute("hidden")).toBe(false);
		// PR 页的 /api/board 在 useEffect 被动副作用里发起，晚于 topbar 的 MutationObserver 微任务
		await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/board"))).toBe(true));

		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 2, tab: "history" }} />);
		expect(screen.getByTestId("git-workbench-tab-history").getAttribute("aria-selected")).toBe("true");
		const firstCommit = await screen.findByTestId("git-workbench-commit-1a2b3c4");
		// 仅带 tab:"history" 的指令也会聚焦第一条提交；同页重按（新 id）再次聚焦
		await waitFor(() => expect(document.activeElement).toBe(firstCommit));
		expect(getCalls(calls, "history=1")).toHaveLength(1);
		(firstCommit as HTMLElement).blur();
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 22, tab: "history" }} />);
		await waitFor(() => expect(document.activeElement).toBe(firstCommit));
		expect(getCalls(calls, "history=1")).toHaveLength(1);

		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 3, tab: "changes" }} />);
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
	});

	it("locates and expands a commit by hash, focuses it, and re-focuses on re-press", async () => {
		const scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");
		installFetch({
			info: makeInfo(),
			history: () => ({ ok: true, commits: DEFAULT_COMMITS, hasMore: false }),
			commitFiles: (hash) => ({ ok: true, files: hash === "9f8e7d6" ? [{ path: "src/board.ts", status: "M", add: 3, del: 1, binary: false }] : [] }),
		});
		const view = renderWorkbench({ command: { id: 10, tab: "history", focusCommit: true, hash: "9f8e7d6" } });
		await waitReady();
		const target = await screen.findByTestId("git-workbench-commit-9f8e7d6");
		await waitFor(() => expect(target.getAttribute("data-highlighted")).toBe("true"));
		expect(target.getAttribute("aria-expanded")).toBe("true");
		expect(await screen.findByTestId("git-workbench-commit-file-src/board.ts")).toBeTruthy();
		await waitFor(() => expect(document.activeElement).toBe(target));
		expect(scrollSpy).toHaveBeenCalled();
		const scrollCount = scrollSpy.mock.calls.length;
		// 高亮父容器带标记
		expect(target.closest("[data-commit-hash]")?.getAttribute("data-commit-hash")).toBe("9f8e7d6");

		// 同页重按（新 id 的相同指令）也重新滚动并聚焦
		(target as HTMLElement).blur();
		expect(document.activeElement).not.toBe(target);
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 11, tab: "history", focusCommit: true, hash: "9f8e7d6" }} />);
		await waitFor(() => expect(document.activeElement).toBe(target));
		expect(scrollSpy.mock.calls.length).toBeGreaterThan(scrollCount);
	});

	it("focusCommit without hash focuses the first commit row", async () => {
		installFetch({
			info: makeInfo(),
			history: () => ({ ok: true, commits: DEFAULT_COMMITS, hasMore: false }),
		});
		renderWorkbench({ command: { id: 1, focusCommit: true } });
		await waitReady();
		const first = await screen.findByTestId("git-workbench-commit-1a2b3c4");
		await waitFor(() => expect(document.activeElement).toBe(first));
		expect(screen.getByTestId("git-workbench-tab-history").getAttribute("aria-selected")).toBe("true");
	});

	it("falls back to scope=all when a commit is not in the current branch history", async () => {
		const otherCommit: WorkbenchGitCommit = {
			hash: "0a0b0c0",
			subject: "Only on another branch",
			author: "Zed",
			relative: "",
			timestamp: NOW,
			refs: ["other"],
		};
		const { calls } = installFetch({
			info: makeInfo(),
			history: ({ scope }) =>
				scope === "all" ? { ok: true, commits: [...DEFAULT_COMMITS, otherCommit], hasMore: false } : { ok: true, commits: DEFAULT_COMMITS.slice(0, 1), hasMore: false },
			commitFiles: () => ({ ok: true, files: [] }),
		});
		renderWorkbench({ command: { id: 5, tab: "history", hash: "0a0b0c0" } });
		await waitReady();
		const target = await screen.findByTestId("git-workbench-commit-0a0b0c0");
		await waitFor(() => expect(target.getAttribute("data-highlighted")).toBe("true"));
		await waitFor(() => expect(document.activeElement).toBe(target));
		expect(getCalls(calls, "scope=current")).toHaveLength(1);
		expect(getCalls(calls, "scope=all")).toHaveLength(1);
		expect(screen.getByTestId("git-workbench-history-scope-all").getAttribute("aria-pressed")).toBe("true");
	});

	it("routes { tab: 'changes', focusCommit: true } (branch popover 提交…) to the changes page and focuses the commit message, not history", async () => {
		const { calls } = installFetch({
			info: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }),
			history: () => ({ ok: true, commits: DEFAULT_COMMITS, hasMore: false }),
			board: { ok: true, items: [] },
		});
		// 从 PR 页切到更改并聚焦
		const view = renderWorkbench({ command: { id: 1, tab: "pr" } });
		await waitReady();
		expect(screen.getByTestId("git-workbench-tab-pr").getAttribute("aria-selected")).toBe("true");

		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 2, tab: "changes", focusCommit: true }} />);
		const textarea = screen.getByTestId("git-workbench-commit-message") as HTMLTextAreaElement;
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("git-workbench-tab-history").getAttribute("aria-selected")).toBe("false");
		expect(screen.getByTestId("git-workbench-pane-changes").hasAttribute("hidden")).toBe(false);
		await waitFor(() => expect(document.activeElement).toBe(textarea));
		// 绝不能被带去历史页，也不能触拉历史数据
		expect(getCalls(calls, "history=1")).toHaveLength(0);
		expect(screen.queryByTestId("git-workbench-commit-1a2b3c4")).toBeNull();

		// 从历史页切到更改并聚焦（历史页此时才需要加载）
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 3, tab: "history" }} />);
		expect(screen.getByTestId("git-workbench-tab-history").getAttribute("aria-selected")).toBe("true");
		const firstCommit = await screen.findByTestId("git-workbench-commit-1a2b3c4");
		await waitFor(() => expect(document.activeElement).toBe(firstCommit));
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 4, tab: "changes", focusCommit: true }} />);
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
		await waitFor(() => expect(document.activeElement).toBe(textarea));

		// 同页重复点击：失焦后新 id 指令再次聚焦
		textarea.blur();
		expect(document.activeElement).not.toBe(textarea);
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 5, tab: "changes", focusCommit: true }} />);
		await waitFor(() => expect(document.activeElement).toBe(textarea));

		// 正在提交说明里输入时不抢焦点、不移光标、不改内容
		fireEvent.change(textarea, { target: { value: "正在输入的提交说明" } });
		textarea.focus();
		textarea.setSelectionRange(3, 3);
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 6, tab: "changes", focusCommit: true }} />);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		expect(document.activeElement).toBe(textarea);
		expect(textarea.value).toBe("正在输入的提交说明");
		expect(textarea.selectionStart).toBe(3);
		expect(textarea.selectionEnd).toBe(3);

		// 用户正在别的输入框里输入时也不抢焦点（仍会切到更改页）
		const external = document.createElement("input");
		document.body.appendChild(external);
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 7, tab: "pr" }} />);
		expect(screen.getByTestId("git-workbench-tab-pr").getAttribute("aria-selected")).toBe("true");
		external.focus();
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 8, tab: "changes", focusCommit: true }} />);
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		expect(document.activeElement).toBe(external);
		external.remove();

		// hash 依然优先：即使同时带 tab:"changes" 也定位到历史提交
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 9, tab: "changes", hash: "9f8e7d6" }} />);
		const located = await screen.findByTestId("git-workbench-commit-9f8e7d6");
		await waitFor(() => expect(located.getAttribute("data-highlighted")).toBe("true"));
		expect(screen.getByTestId("git-workbench-tab-history").getAttribute("aria-selected")).toBe("true");
	});

	it("keeps tab:'pr' with focusCommit on the PR form and opens PR when re-pressed on the same page", async () => {
		const { calls } = installFetch({
			info: makeInfo({ unpublished: 1, unpublishedCommits: [DEFAULT_COMMITS[0]!], commits: [DEFAULT_COMMITS[0]!] }),
			board: { ok: true, items: [] },
			history: () => ({ ok: true, commits: DEFAULT_COMMITS, hasMore: false }),
		});
		const view = renderWorkbench({ command: { id: 1, tab: "pr", focusCommit: true } });
		await waitReady();
		expect(screen.getByTestId("git-workbench-tab-pr").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("git-workbench-pane-pr").hasAttribute("hidden")).toBe(false);
		expect(screen.getByTestId("git-workbench-pr-title")).toBeTruthy();
		expect(getCalls(calls, "history=1")).toHaveLength(0);

		// 同页重按 pr 仍停留在表单（新 id 不会把页面带去别处）
		view.view.rerender(<GitWorkbench cwd={CWD} active command={{ id: 2, tab: "pr", focusCommit: true }} />);
		expect(screen.getByTestId("git-workbench-tab-pr").getAttribute("aria-selected")).toBe("true");
		expect(getCalls(calls, "history=1")).toHaveLength(0);
	});

	it("defers commit-message focus for a fresh mount until the initial status request resolves", async () => {
		const gate = deferred();
		const { calls } = installFetch({
			info: makeInfo({ files: [fileEntry("src/a.ts")], counts: { total: 1, conflicts: 0, staged: 1, unstaged: 0, untracked: 0 } }),
			infoDelay: gate.promise,
		});
		renderWorkbench({ command: { id: 1, tab: "changes", focusCommit: true } });
		// 数据仍在拉取：先显示 loading，不存在的输入框不能报错
		expect(screen.getByTestId("git-workbench-loading")).toBeTruthy();
		expect(screen.queryByTestId("git-workbench-commit-message")).toBeNull();
		act(() => gate.resolve());
		await waitReady();
		const textarea = screen.getByTestId("git-workbench-commit-message");
		await waitFor(() => expect(document.activeElement).toBe(textarea));
		expect(screen.getByTestId("git-workbench-tab-changes").getAttribute("aria-selected")).toBe("true");
		expect(getCalls(calls, "history=1")).toHaveLength(0);
	});

	it("reports locate failures when the commit hash cannot be found in any scope", async () => {
		const { calls } = installFetch({
			info: makeInfo(),
			history: ({ scope }) => ({ ok: true, commits: scope === "all" ? DEFAULT_COMMITS : [], hasMore: false }),
		});
		renderWorkbench({ command: { id: 6, tab: "history", focusCommit: true, hash: "deadbeef" } });
		await waitReady();
		const error = await screen.findByTestId("git-workbench-history-locate-error");
		expect(error.textContent).toContain("未在历史中找到提交 deadbeef");
		// 先在当前分支找，再在全部范围找
		expect(getCalls(calls, "scope=current")).toHaveLength(1);
		expect(getCalls(calls, "scope=all")).toHaveLength(1);
	});
});
