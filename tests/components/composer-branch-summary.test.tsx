// @vitest-environment jsdom
/**
 * 输入框托盘分支摘要浮窗（compact && placement !== "bottom"）：
 * 按需读取默认 GET、更改列表与 diff 预览、行内提交（只提交勾选路径）、
 * 提交下拉导航、未推送提交时间线、发布/推送确认与 PR 创建、空态/错误/加载反馈、五语词典完整性。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Profiler, type ComponentProps } from "react";
import { BranchSelector } from "@/components/composer/BranchSelector";
import { BRANCH_SUMMARY_DICTS } from "@/i18n-branch-summary";
import { I18nProvider } from "@/i18n";
import type { Lang } from "@/lib/lang";

const disposers: Array<() => void> = [];

afterEach(() => {
	cleanup();
	while (disposers.length > 0) disposers.pop()!();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

type JsonResponse = { ok: boolean; status: number; json: () => Promise<unknown> };

function jsonResponse(payload: unknown, status = 200): JsonResponse {
	return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

interface GitCall {
	url: string;
	method: string;
	body?: Record<string, unknown>;
}

function branchesPayload(overrides: Record<string, unknown> = {}) {
	return {
		available: true,
		isRepo: true,
		root: "/tmp/repo",
		current: "feat/kettu-refresh",
		detached: false,
		local: [
			{ name: "feat/kettu-refresh", kind: "local", current: true },
			{ name: "main", kind: "local", current: false },
		],
		remote: [{ name: "origin/feat/kettu-refresh", kind: "remote", current: false, remote: "origin", shortName: "feat/kettu-refresh" }],
		...overrides,
	};
}

function unpublishedCommits(count = 8) {
	return Array.from({ length: count }, (_, index) => ({
		hash: `${String(index + 1).padStart(8, "0")}deadbeef`,
		subject: `Unpushed commit ${index + 1}`,
		author: "Dev",
		relative: "2026-12-29 09:00",
	}));
}

function fullGitInfo(overrides: Record<string, unknown> = {}) {
	return {
		available: true,
		isRepo: true,
		root: "/tmp/repo",
		branch: "feat/kettu-refresh",
		upstream: "origin/feat/kettu-refresh",
		ahead: 2,
		behind: 0,
		detached: false,
		files: [
			{ path: "src/components/Foo.tsx", kind: "modified", indexStatus: " ", workStatus: "M", add: 25, del: 3 },
			{ path: "src/new-file.ts", kind: "added", indexStatus: "A", workStatus: " ", add: 10, del: 0 },
			{ path: "docs/old.md", kind: "deleted", indexStatus: " ", workStatus: "D", add: 0, del: 8 },
			{ path: "assets/logo.png", kind: "modified", indexStatus: "M", workStatus: "M", binary: true },
			{ path: "src/renamed-new.ts", from: "src/renamed-old.ts", kind: "renamed", indexStatus: "R", workStatus: " ", add: 2, del: 1 },
			{ path: "src/a.ts", kind: "untracked", indexStatus: "?", workStatus: "?", add: 5, del: 0 },
			{ path: "src/b.ts", kind: "modified", indexStatus: " ", workStatus: "M", add: 1, del: 1 },
			{ path: "src/c.ts", kind: "conflict", indexStatus: "U", workStatus: "U" },
		],
		counts: { total: 8, conflicts: 1, staged: 2, unstaged: 4, untracked: 1 },
		commits: [
			{ hash: "abcdef1234567890", subject: "Latest commit", author: "Dev", relative: "2026-12-29 10:00", refs: ["HEAD -> feat/kettu-refresh"] },
		],
		unpublished: 10,
		unpublishedCommits: unpublishedCommits(8),
		githubRepo: "acme/repo",
		defaultBranch: "main",
		...overrides,
	};
}

function stubGitFetch(options: {
	branches?: () => unknown;
	info?: () => unknown;
	onPost?: (body: Record<string, unknown>) => unknown | Promise<unknown>;
} = {}) {
	const calls: GitCall[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		let body: Record<string, unknown> | undefined;
		if (typeof init?.body === "string") {
			try {
				body = JSON.parse(init.body) as Record<string, unknown>;
			} catch {
				body = undefined;
			}
		}
		calls.push({ url, method, body });
		if (method === "POST") {
			const result = options.onPost ? await options.onPost(body ?? {}) : { success: true, data: {} };
			return jsonResponse(result);
		}
		if (url.includes("branches=1")) {
			return jsonResponse(options.branches ? options.branches() : { success: true, data: branchesPayload() });
		}
		return jsonResponse(options.info ? options.info() : { success: true, data: fullGitInfo() });
	});
	vi.stubGlobal("fetch", fetchMock);
	return { fetchMock, calls };
}

function collectEvents(name: string) {
	const events: unknown[] = [];
	const handler = (event: Event) => events.push((event as CustomEvent).detail);
	window.addEventListener(name, handler);
	disposers.push(() => window.removeEventListener(name, handler));
	return events;
}

function renderSelector(props: Partial<ComponentProps<typeof BranchSelector>> = {}, lang: Lang = "zh") {
	return render(
		<I18nProvider initialLang={lang}>
			<BranchSelector cwd="/tmp/repo" compact {...props} />
		</I18nProvider>,
	);
}

const DEFAULT_INFO_URL = `/api/git?cwd=${encodeURIComponent("/tmp/repo")}`;

async function openSummary() {
	const trigger = await screen.findByTestId("composer-branch-btn");
	fireEvent.click(trigger);
	await screen.findByTestId("branch-summary-popover");
	return trigger;
}

describe("BranchSelector 分支摘要浮窗", () => {
	it("紧凑托盘点击后打开向上摘要浮窗：打开时才读默认完整 GET，展示更改与未推送提交", async () => {
		const { calls } = stubGitFetch();
		renderSelector();
		const trigger = await screen.findByTestId("composer-branch-btn");
		expect(trigger.getAttribute("data-summary")).toBe("true");
		await waitFor(() => expect(calls.some((call) => call.url.includes("branches=1"))).toBe(true));
		// 未点击前只读原有 branches=1，不发默认完整 GET，也不渲染浮窗
		expect(calls.some((call) => call.url === DEFAULT_INFO_URL)).toBe(false);
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();

		fireEvent.click(trigger);
		const popover = await screen.findByTestId("branch-summary-popover");
		expect(popover.parentElement).toBe(document.body);
		expect(popover.getAttribute("data-placement")).toBe("up");
		await screen.findByText("更改 8");
		await waitFor(() => expect(calls.filter((call) => call.url === DEFAULT_INFO_URL)).toHaveLength(1));

		expect(screen.getByTestId("branch-summary-branch-btn").textContent).toContain("feat/kettu-refresh");
		const rows = screen.getAllByTestId("branch-summary-change-row");
		expect(rows).toHaveLength(6);
		expect(rows[0]!.textContent).toContain("Foo.tsx");
		expect(rows[0]!.textContent).toContain("改");
		expect(rows[0]!.textContent).toContain("src/components");
		expect(rows[0]!.textContent).toContain("+25");
		expect(rows[0]!.textContent).toContain("−3");
		expect(rows[1]!.textContent).toContain("新");
		expect(rows[2]!.textContent).toContain("删");
		expect(rows[3]!.textContent).toContain("二进制");
		expect(screen.getByTestId("branch-summary-more-changes").textContent).toContain("另外 2 个更改");

		expect(screen.getByTestId("branch-summary-unpublished-title").textContent).toContain("未推送 10");
		expect(screen.getAllByTestId("branch-summary-commit-row")).toHaveLength(8);
		expect(screen.getAllByTestId("branch-summary-commit-row")[0]!.textContent).toContain("Unpushed commit 1");
		expect(screen.getByTestId("branch-summary-more-commits").textContent).toContain("另外 2 个提交");
		expect(screen.getByTestId("branch-summary-push-btn").textContent).toBe("推送");
	});

	it("英文界面使用英文文案", async () => {
		stubGitFetch();
		renderSelector({}, "en");
		await openSummary();
		await screen.findByText("Changes 8");
		expect(screen.getByTestId("branch-summary-unpublished-title").textContent).toContain("Unpushed 10");
		expect(screen.getByTestId("branch-summary-commit-btn").textContent).toContain("Commit…");
		expect(screen.getByTestId("branch-summary-push-btn").textContent).toBe("Push");
	});

	it("首行分支入口复用原分支菜单：切换分支后刷新摘要；Esc 先关分支菜单再关浮窗，IME 组合键不误关", async () => {
		const { calls } = stubGitFetch({
			onPost: (body) => {
				if (body.action === "switchBranch") {
					return {
						success: true,
						data: {
							current: "main",
							branches: branchesPayload({
								current: "main",
								local: [
									{ name: "main", kind: "local", current: true },
									{ name: "feat/kettu-refresh", kind: "local", current: false },
								],
							}),
						},
					};
				}
				return { success: true, data: {} };
			},
		});
		const onBranchChanged = vi.fn();
		renderSelector({ onBranchChanged });
		const trigger = await screen.findByTestId("composer-branch-btn");
		fireEvent.click(trigger);
		await screen.findByText("更改 8");

		const branchBtn = screen.getByTestId("branch-summary-branch-btn");
		fireEvent.click(branchBtn);
		const menu = await screen.findByTestId("composer-branch-menu");
		expect(menu.parentElement).toBe(document.body);
		expect(menu.textContent).toContain("origin/feat/kettu-refresh");

		// IME 组合中的 Esc 不关闭任何浮层
		fireEvent.keyDown(document, { key: "Escape", keyCode: 229 });
		expect(screen.getByTestId("composer-branch-menu")).toBeTruthy();

		// 第一次 Esc 只关分支菜单并把焦点还给首行分支入口
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("composer-branch-menu")).toBeNull());
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();
		expect(document.activeElement).toBe(branchBtn);

		fireEvent.click(branchBtn);
		await screen.findByTestId("composer-branch-menu");
		const mainOption = screen.getByRole("button", { name: "main" });
		fireEvent.mouseDown(mainOption);
		fireEvent.click(mainOption);
		await waitFor(() => expect(onBranchChanged).toHaveBeenCalledTimes(1));
		const switchCall = calls.find((call) => call.method === "POST" && call.body?.action === "switchBranch");
		expect(switchCall?.body).toMatchObject({ action: "switchBranch", cwd: "/tmp/repo", branch: "main", kind: "local" });
		await waitFor(() => expect(screen.queryByTestId("composer-branch-menu")).toBeNull());
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();
		// 切换后重新读取默认完整 GET
		await waitFor(() => expect(calls.filter((call) => call.url === DEFAULT_INFO_URL)).toHaveLength(2));

		// 再按 Esc 关闭浮窗并聚焦托盘触发器
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("branch-summary-popover")).toBeNull());
		expect(document.activeElement).toBe(trigger);
	});

	it("刷新重新读取默认 GET；展开与更多进入完整 Git 页；点击文件发 piweb:open-git-diff 并先关浮层", async () => {
		const { calls } = stubGitFetch();
		const drawerEvents = collectEvents("piweb:open-drawer-section");
		const diffEvents = collectEvents("piweb:open-git-diff");
		renderSelector();
		const trigger = await openSummary();
		await screen.findByText("更改 8");
		const infoCalls = () => calls.filter((call) => call.url === DEFAULT_INFO_URL);
		expect(infoCalls()).toHaveLength(1);

		fireEvent.click(screen.getByTestId("branch-summary-refresh"));
		await waitFor(() => expect(infoCalls()).toHaveLength(2));
		await screen.findByText("更改 8");

		// 工作区修改文件
		fireEvent.click(screen.getAllByTestId("branch-summary-change-row")[0]!);
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(diffEvents).toHaveLength(1);
		expect(diffEvents[0]).toMatchObject({ path: "src/components/Foo.tsx", mode: "worktree", label: "工作区差异" });

		// 仅暂存的新文件
		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getAllByTestId("branch-summary-change-row")[1]!);
		expect(diffEvents[1]).toMatchObject({ path: "src/new-file.ts", mode: "staged", label: "暂存区差异" });

		// 重命名带 from
		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getAllByTestId("branch-summary-change-row")[4]!);
		expect(diffEvents[2]).toMatchObject({ path: "src/renamed-new.ts", from: "src/renamed-old.ts", mode: "staged" });

		// 未跟踪文件
		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		expect(screen.getAllByTestId("branch-summary-change-row")).toHaveLength(6);
		// 第 6 行是未跟踪 src/a.ts
		fireEvent.click(screen.getAllByTestId("branch-summary-change-row")[5]!);
		expect(diffEvents[3]).toMatchObject({ path: "src/a.ts", mode: "untracked", label: "未跟踪" });

		// 更多更改 → 完整页「更改」
		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-more-changes"));
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "changes" });

		// 斜边展开 → 完整 Git 页
		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-expand"));
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "changes" });
	});

	it("“提交…”右侧下拉可选择前往更改 / 历史 / PR，并支持方向键导航", async () => {
		stubGitFetch();
		const drawerEvents = collectEvents("piweb:open-drawer-section");
		renderSelector();
		const trigger = await openSummary();
		await screen.findByText("更改 8");

		const caret = screen.getByTestId("branch-summary-commit-menu-btn");
		caret.focus();
		fireEvent.keyDown(caret, { key: "ArrowDown" });
		const menu = await screen.findByTestId("branch-summary-commit-menu");
		await waitFor(() => expect(document.activeElement).toBe(within(menu).getByTestId("branch-summary-nav-changes")));
		fireEvent.keyDown(menu, { key: "ArrowDown" });
		expect(document.activeElement).toBe(within(menu).getByTestId("branch-summary-nav-history"));
		expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["前往更改", "前往历史", "前往 PR"]);
		fireEvent.click(within(menu).getByTestId("branch-summary-nav-history"));
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "history" });

		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-commit-menu-btn"));
		fireEvent.click(await screen.findByTestId("branch-summary-nav-pr"));
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "pr" });

		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-commit-menu-btn"));
		fireEvent.click(await screen.findByTestId("branch-summary-nav-changes"));
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "changes" });
	});

	it("点“提交…”关闭浮层并通知 Git 工作台打开更改页并聚焦提交框，不直接发起提交请求", async () => {
		const { calls } = stubGitFetch();
		const drawerEvents = collectEvents("piweb:open-drawer-section");
		const onBranchChanged = vi.fn();
		renderSelector({ onBranchChanged });
		await openSummary();
		await screen.findByText("更改 8");
		expect(calls.some((call) => call.method === "POST")).toBe(false);

		fireEvent.click(screen.getByTestId("branch-summary-commit-btn"));
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "changes", focusCommit: true });
		expect(calls.some((call) => call.method === "POST")).toBe(false);
		expect(onBranchChanged).not.toHaveBeenCalled();
		// 浮窗不再渲染提交面板 / 提交说明输入框，提交表单统一由 Git 工作台承担
		expect(screen.queryByTestId("branch-summary-commit-panel")).toBeNull();
		expect(screen.queryByTestId("branch-summary-commit-input")).toBeNull();
	});

	it("推送必须先经确认弹窗：确认前不发 POST，确认后发 push 并更新反馈与按钮状态", async () => {
		const pushedInfo = fullGitInfo({ unpublished: 0, unpublishedCommits: [], ahead: 0 });
		const { calls } = stubGitFetch({
			onPost: (body) => (body.action === "push" ? { success: true, data: { output: "ok", info: pushedInfo } } : { success: true, data: {} }),
		});
		const onBranchChanged = vi.fn();
		renderSelector({ onBranchChanged });
		await openSummary();
		await screen.findByText("更改 8");

		fireEvent.click(screen.getByTestId("branch-summary-push-btn"));
		const dialog = await screen.findByTestId("branch-summary-confirm-dialog");
		expect(dialog.textContent).toContain("推送 10 个提交？");
		expect(dialog.textContent).toContain("origin/feat/kettu-refresh");
		await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("branch-summary-confirm-push")));
		expect(calls.some((call) => call.method === "POST")).toBe(false);

		// 取消不发请求
		fireEvent.click(screen.getByTestId("branch-summary-confirm-cancel"));
		await waitFor(() => expect(screen.queryByTestId("branch-summary-confirm")).toBeNull());
		expect(calls.some((call) => call.method === "POST")).toBe(false);
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();

		fireEvent.click(screen.getByTestId("branch-summary-push-btn"));
		fireEvent.click(await screen.findByTestId("branch-summary-confirm-push"));
		await waitFor(() => expect(onBranchChanged).toHaveBeenCalledTimes(1));
		const post = calls.find((call) => call.method === "POST" && call.body?.action === "push");
		expect(post?.body).toEqual({ action: "push", cwd: "/tmp/repo" });
		await waitFor(() => expect(screen.queryByTestId("branch-summary-confirm")).toBeNull());
		expect(screen.getByTestId("branch-summary-note").textContent).toContain("已推送");
		await waitFor(() => expect(screen.getByTestId("branch-summary-unpublished-title").textContent).toContain("未推送 0"));
		expect((screen.getByTestId("branch-summary-push-btn") as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByTestId("branch-summary-unpublished-empty").textContent).toContain("所有提交都已推送");
	});

	it("无上游分支显示“发布分支”，确认弹窗说明会设置上游跟踪", async () => {
		const info = fullGitInfo({ upstream: null, unpublished: 3, unpublishedCommits: unpublishedCommits(3) });
		const published = fullGitInfo({ upstream: "origin/feat/kettu-refresh", unpublished: 0, unpublishedCommits: [] });
		const { calls } = stubGitFetch({
			info: () => ({ success: true, data: info }),
			onPost: (body) => (body.action === "push" ? { success: true, data: { output: "ok", info: published } } : { success: true, data: {} }),
		});
		const onBranchChanged = vi.fn();
		renderSelector({ onBranchChanged });
		await openSummary();
		const pushBtn = await screen.findByTestId("branch-summary-push-btn");
		expect(pushBtn.textContent).toBe("发布分支");
		expect(screen.getByTestId("branch-summary-unpublished-title").textContent).toContain("未推送 3");
		fireEvent.click(pushBtn);
		const dialog = await screen.findByTestId("branch-summary-confirm-dialog");
		expect(dialog.textContent).toContain("发布分支「feat/kettu-refresh」？");
		expect(dialog.textContent).toContain("上游跟踪");
		fireEvent.click(screen.getByTestId("branch-summary-confirm-push"));
		await waitFor(() => expect(onBranchChanged).toHaveBeenCalledTimes(1));
		expect(calls.find((call) => call.method === "POST")?.body).toEqual({ action: "push", cwd: "/tmp/repo" });
		await waitFor(() => expect(screen.getByTestId("branch-summary-note").textContent).toContain("已发布分支"));
	});

	it("推送失败在确认弹窗内显示后端错误；Esc 只关确认弹窗不关浮窗", async () => {
		const { calls } = stubGitFetch({ onPost: () => ({ success: false, error: "no remote configured" }) });
		renderSelector();
		await openSummary();
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-push-btn"));
		fireEvent.click(await screen.findByTestId("branch-summary-confirm-push"));
		const alert = await screen.findByTestId("branch-summary-push-error");
		expect(alert.textContent).toContain("no remote configured");
		expect(screen.getByTestId("branch-summary-confirm-dialog")).toBeTruthy();

		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("branch-summary-confirm")).toBeNull());
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();
		expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
	});

	it("推送错误刚显示时按一次 Esc 就关闭确认框并还原焦点", async () => {
		stubGitFetch({ onPost: () => ({ success: false, error: "no remote configured" }) });
		// 在错误写入 DOM 的同一次提交中按键，避免等待被动 effect 掩盖旧的忙碌状态。
		let pressed = false;
		const escapeOnError = () => {
			if (pressed || !screen.queryByTestId("branch-summary-push-error")) return;
			pressed = true;
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		};
		render(
			<I18nProvider initialLang="zh">
				<Profiler id="push" onRender={escapeOnError}>
					<BranchSelector cwd="/tmp/repo" compact />
				</Profiler>
			</I18nProvider>,
		);
		await openSummary();
		const trigger = await screen.findByTestId("branch-summary-push-btn");
		fireEvent.click(trigger);
		fireEvent.click(screen.getByTestId("branch-summary-confirm-push"));
		await waitFor(() => expect(pressed).toBe(true));
		expect(screen.queryByTestId("branch-summary-confirm")).toBeNull();
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();
		expect(document.activeElement).toBe(trigger);
	});

	it("推送确认里的 PR 入口只导航到 Git 工作台 PR 页，浮窗不直接创建 PR", async () => {
		const { calls } = stubGitFetch();
		const drawerEvents = collectEvents("piweb:open-drawer-section");
		const onBranchChanged = vi.fn();
		renderSelector({ onBranchChanged });
		await openSummary();
		await screen.findByText("更改 8");

		fireEvent.click(screen.getByTestId("branch-summary-push-btn"));
		const dialog = await screen.findByTestId("branch-summary-confirm-dialog");
		expect(dialog.textContent).toContain("会先把「feat/kettu-refresh」推送到 acme/repo，再向 main 创建 Pull Request。");
		const prOption = screen.getByTestId("branch-summary-confirm-pr");
		expect(prOption.textContent).toContain("前往 PR 页推送并创建 Pull Request");
		expect(calls.some((call) => call.method === "POST")).toBe(false);

		fireEvent.click(prOption);
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(screen.queryByTestId("branch-summary-confirm")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "pr" });
		expect(calls.some((call) => call.method === "POST")).toBe(false);
		expect(onBranchChanged).not.toHaveBeenCalled();
		// 不再有内嵌 PR 表单字段
		expect(screen.queryByTestId("branch-summary-pr-title")).toBeNull();
	});

	it("默认分支或非 GitHub 仓库不提供前往 PR 页的入口", async () => {
		stubGitFetch({
			branches: () => ({ success: true, data: branchesPayload({ current: "main", local: [{ name: "main", kind: "local", current: true }] }) }),
			info: () => ({ success: true, data: fullGitInfo({ branch: "main", githubRepo: "acme/repo", defaultBranch: "main" }) }),
		});
		const first = renderSelector();
		await openSummary();
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-push-btn"));
		await screen.findByTestId("branch-summary-confirm-dialog");
		expect(screen.queryByTestId("branch-summary-confirm-pr")).toBeNull();
		first.unmount();

		cleanup();
		stubGitFetch({
			info: () => ({ success: true, data: fullGitInfo({ githubRepo: null, defaultBranch: null }) }),
			onPost: () => ({ success: false, error: "gh not logged in" }),
		});
		renderSelector();
		await openSummary();
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-push-btn"));
		await screen.findByTestId("branch-summary-confirm-dialog");
		expect(screen.queryByTestId("branch-summary-confirm-pr")).toBeNull();
	});

	it("点击未推送提交进入历史并定位 hash；“另外 N 个”进入历史", async () => {
		stubGitFetch();
		const drawerEvents = collectEvents("piweb:open-drawer-section");
		renderSelector();
		const trigger = await openSummary();
		await screen.findByText("更改 8");
		const commitRows = screen.getAllByTestId("branch-summary-commit-row");
		expect(commitRows).toHaveLength(8);
		fireEvent.click(commitRows[0]!);
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "history", focusCommit: true, hash: "00000001deadbeef" });

		fireEvent.click(trigger);
		await screen.findByText("更改 8");
		fireEvent.click(screen.getByTestId("branch-summary-more-commits"));
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "history" });
	});

	it("无更改、无未推送、未发布、状态未知等空态与按钮反馈；“提交…”始终转至工作台更改页", async () => {
		const { calls } = stubGitFetch({
			info: () => ({
				success: true,
				data: fullGitInfo({
					files: [],
					counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 },
					unpublished: 0,
					unpublishedCommits: [],
					upstream: "origin/feat/kettu-refresh",
				}),
			}),
		});
		const drawerEvents = collectEvents("piweb:open-drawer-section");
		const first = renderSelector();
		await openSummary();
		await screen.findByText("更改 0");
		expect(screen.getByTestId("branch-summary-clean").textContent).toContain("工作区干净");
		expect(screen.getByTestId("branch-summary-unpublished-empty").textContent).toContain("所有提交都已推送");
		expect((screen.getByTestId("branch-summary-push-btn") as HTMLButtonElement).disabled).toBe(true);
		const commitBtn = screen.getByTestId("branch-summary-commit-btn") as HTMLButtonElement;
		expect(commitBtn.disabled).toBe(false);
		fireEvent.click(commitBtn);
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "changes", focusCommit: true });
		expect(calls.some((call) => call.method === "POST")).toBe(false);
		first.unmount();

		cleanup();
		stubGitFetch({
			info: () => ({
				success: true,
				data: fullGitInfo({ upstream: null, unpublished: 0, unpublishedCommits: [], statusError: "index.lock" }),
			}),
		});
		renderSelector();
		await openSummary();
		await screen.findByText("更改 8");
		expect(screen.getByTestId("branch-summary-status-warning").textContent).toContain("Git 状态读取失败");
		expect(screen.queryByTestId("branch-summary-clean")).toBeNull();
		expect(screen.getByTestId("branch-summary-unpublished-empty").textContent).toContain("分支尚未发布到远端");
		expect(screen.getByTestId("branch-summary-push-btn").textContent).toBe("发布分支");
		const commitBtn2 = screen.getByTestId("branch-summary-commit-btn") as HTMLButtonElement;
		expect(commitBtn2.disabled).toBe(false);
		fireEvent.click(commitBtn2);
		expect(drawerEvents.at(-1)).toEqual({ section: "git", tab: "changes", focusCommit: true });
	});

	it("分离头指针时禁用推送并说明原因", async () => {
		stubGitFetch({
			branches: () => ({
				success: true,
				data: branchesPayload({ current: null, detached: true, headCommit: "abc1234", local: [], remote: [] }),
			}),
			info: () => ({
				success: true,
				data: fullGitInfo({ branch: null, detached: true, upstream: null, unpublished: 2, unpublishedCommits: unpublishedCommits(2) }),
			}),
		});
		renderSelector();
		await openSummary();
		await screen.findByText("更改 8");
		const pushBtn = screen.getByTestId("branch-summary-push-btn") as HTMLButtonElement;
		expect(pushBtn.disabled).toBe(true);
		expect(pushBtn.title).toContain("分离头指针状态无法推送");
		expect(screen.getByTestId("branch-summary-branch-btn").textContent).toContain("abc1234");
	});

	it("加载中显示占位；加载失败显示错误并可重试", async () => {
		let resolveFirst!: (value: unknown) => void;
		const first = new Promise((resolve) => {
			resolveFirst = resolve;
		});
		let defaultCalls = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("branches=1")) return jsonResponse({ success: true, data: branchesPayload() });
				defaultCalls += 1;
				if (defaultCalls === 1) return first;
				return jsonResponse({ success: true, data: fullGitInfo() });
			}),
		);
		renderSelector();
		fireEvent.click(await screen.findByTestId("composer-branch-btn"));
		expect(await screen.findByTestId("branch-summary-loading")).toBeTruthy();
		resolveFirst(jsonResponse({ success: false, error: "git exploded" }));
		const errorState = await screen.findByTestId("branch-summary-error");
		expect(errorState.textContent).toContain("git exploded");
		fireEvent.click(screen.getByTestId("branch-summary-retry"));
		await screen.findByText("更改 8");
		expect(defaultCalls).toBe(2);
	});

	it("默认 GET 返回非仓库时隐藏入口并关闭浮窗", async () => {
		stubGitFetch({
			info: () => ({
				success: true,
				data: { available: true, isRepo: false, root: null, branch: null, upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: [] },
			}),
		});
		renderSelector();
		const trigger = await screen.findByTestId("composer-branch-btn");
		fireEvent.click(trigger);
		await waitFor(() => expect(screen.queryByTestId("composer-branch-btn")).toBeNull());
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
	});

	it("点击外部关闭浮窗；Esc 先关下拉再关浮窗，浮窗内点击不误关", async () => {
		stubGitFetch();
		renderSelector();
		const trigger = await openSummary();
		await screen.findByText("更改 8");

		fireEvent.click(screen.getByTestId("branch-summary-commit-menu-btn"));
		await screen.findByTestId("branch-summary-commit-menu");
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("branch-summary-commit-menu")).toBeNull());
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByTestId("branch-summary-commit-menu-btn"));

		// 浮窗内部点击不关闭
		fireEvent.mouseDown(screen.getByTestId("branch-summary-branch-btn"));
		expect(screen.getByTestId("branch-summary-popover")).toBeTruthy();

		// 点击外部关闭
		fireEvent.mouseDown(document.body);
		await waitFor(() => expect(screen.queryByTestId("branch-summary-popover")).toBeNull());
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
	});

	it("summary={false} 或 placement='bottom' 的紧凑触发器沿用原分支菜单，不启用摘要浮窗也不合并统计", async () => {
		const first = stubGitFetch();
		const view = renderSelector({ summary: false, diffStat: { insertions: 9, deletions: 2 } });
		const trigger = await screen.findByTestId("composer-branch-btn");
		expect(trigger.getAttribute("data-summary")).toBeNull();
		expect(trigger.className).not.toContain("pw-branch-pill");
		expect(trigger.querySelectorAll("svg")).toHaveLength(2);
		expect(trigger.querySelector("[data-testid='composer-tray-diff']")).toBeNull();
		fireEvent.click(trigger);
		expect(await screen.findByTestId("composer-branch-menu")).toBeTruthy();
		expect(screen.queryByTestId("branch-summary-popover")).toBeNull();
		expect(first.calls.some((call) => call.url === DEFAULT_INFO_URL)).toBe(false);
		view.unmount();

		cleanup();
		const second = stubGitFetch();
		renderSelector({ placement: "bottom", diffStat: { insertions: 9, deletions: 2 } });
		const trigger2 = await screen.findByTestId("composer-branch-btn");
		expect(trigger2.getAttribute("data-summary")).toBeNull();
		expect(trigger2.className).not.toContain("pw-branch-pill");
		expect(trigger2.querySelectorAll("svg")).toHaveLength(2);
		expect(trigger2.querySelector("[data-testid='composer-tray-diff']")).toBeNull();
		fireEvent.click(trigger2);
		expect(await screen.findByTestId("composer-branch-menu")).toBeTruthy();
		expect(second.calls.some((call) => call.url === DEFAULT_INFO_URL)).toBe(false);
	});

	it("紧凑摘要胶囊：单个按钮内按 分支图标 / 分支名 / 增删统计 排列，无下拉箭头，点统计数字也打开浮窗", async () => {
		stubGitFetch();
		renderSelector({ diffStat: { insertions: 8127, deletions: 1553 } });
		const trigger = await screen.findByTestId("composer-branch-btn");
		expect(trigger.tagName).toBe("BUTTON");
		expect(trigger.className).toContain("pw-branch-pill");
		expect(trigger.querySelectorAll("svg")).toHaveLength(1); // 仅 branch 图标，无 chevron
		expect(trigger.querySelector(".pw-branch-pill-name")?.textContent).toBe("feat/kettu-refresh");

		const stats = trigger.querySelector(".pw-branch-pill-diff") as HTMLElement;
		expect(stats).toBeTruthy();
		expect(stats.textContent).toBe("+8127−1553");
		expect(stats.querySelector(".pw-tray-ins")?.textContent).toBe("+8127");
		expect(stats.querySelector(".pw-tray-del")?.textContent).toBe("−1553");
		expect(Array.from(trigger.children).map((el) => el.tagName.toLowerCase())).toEqual(["svg", "span", "span"]);

		fireEvent.click(stats.querySelector(".pw-tray-ins")!);
		await screen.findByTestId("branch-summary-popover");
		await screen.findByText("更改 8");
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
	});

	it("摘要胶囊不伪造统计：0 / 缺失不显示，ahead 与仅文件改动数按真实数据展示", async () => {
		stubGitFetch();
		const view = renderSelector({ diffStat: { insertions: 0, deletions: 0, ahead: 0 } });
		const cleanTrigger = await screen.findByTestId("composer-branch-btn");
		expect(cleanTrigger.querySelector("[data-testid='composer-tray-diff']")).toBeNull();
		expect(cleanTrigger.textContent).toBe("feat/kettu-refresh");
		view.unmount();

		cleanup();
		stubGitFetch();
		renderSelector({ diffStat: { insertions: 12, deletions: null, ahead: 2 } });
		const aheadTrigger = await screen.findByTestId("composer-branch-btn");
		const aheadStats = aheadTrigger.querySelector(".pw-branch-pill-diff") as HTMLElement;
		expect(aheadStats.querySelector(".pw-tray-ins")?.textContent).toBe("+12");
		expect(aheadStats.querySelector(".pw-tray-del")).toBeNull();
		expect(aheadStats.querySelector(".pw-tray-ahead")?.textContent).toBe("↑2");
		cleanup();

		stubGitFetch();
		renderSelector({ diffStat: { insertions: null, deletions: null, changedLabel: "3 处改动" } });
		const changedTrigger = await screen.findByTestId("composer-branch-btn");
		const changedStats = changedTrigger.querySelector(".pw-branch-pill-diff") as HTMLElement;
		expect(changedStats.textContent).toBe("3 处改动");
		expect(changedStats.querySelector(".pw-tray-changes")?.textContent).toBe("3 处改动");
	});
});

describe("分支摘要词典（五语完整）", () => {
	it("五种语言词条齐全、非空且占位符与中文源一致", () => {
		const langs = ["zh", "en", "zh-Hant", "ja", "ru"] as const;
		const base = BRANCH_SUMMARY_DICTS.zh;
		const keys = Object.keys(base).sort() as Array<keyof typeof base>;
		const placeholders = (value: string) => [...value.matchAll(/\{[a-zA-Z0-9_]+\}/g)].map((match) => match[0]).sort();
		for (const lang of langs) {
			const dict = BRANCH_SUMMARY_DICTS[lang];
			expect(Object.keys(dict).sort(), lang).toEqual(keys);
			for (const key of keys) {
				expect(dict[key], `${lang}:${key}`).toBeTruthy();
				expect(placeholders(dict[key]), `${lang}:${key}`).toEqual(placeholders(base[key]));
			}
		}
	});
});
