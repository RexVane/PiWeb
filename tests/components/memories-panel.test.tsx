// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoriesPanel } from "@/components/marketplace/MemoriesPanel";
import { MarketplaceWorkspaceView } from "@/components/marketplace/MarketplaceWorkspaceView";
import {
	MEMORY_CHANGED_EVENT,
	type MemoryConfig,
	type MemoryEntry,
	type MemoryLayer,
	type MemoryListPayload,
} from "@/lib/contracts/memory";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
const failure = (body: Record<string, unknown>, status = 500) =>
	new Response(JSON.stringify({ success: false, ...body }), { status });

function cwdOf(url: string): string {
	try {
		return new URL(url, "http://localhost").searchParams.get("cwd") ?? "";
	} catch {
		return "";
	}
}

function makeEntry(overrides: Partial<MemoryEntry> & { id: string; layer: MemoryLayer; title: string }): MemoryEntry {
	return {
		description: `说明 ${overrides.id}`,
		body: `# ${overrides.title}\n\n正文 ${overrides.id}`,
		createdAt: "2027-01-01T08:00:00.000Z",
		updatedAt: "2027-01-01T09:00:00.000Z",
		updatedBy: "pi",
		...overrides,
	};
}

interface ProjectFixture {
	cwd: string;
	name: string;
	entries: MemoryEntry[];
}

interface MemoryDb {
	config: MemoryConfig;
	global: MemoryEntry[];
	projects: ProjectFixture[];
	failLoad: boolean;
	failPostError: string | null;
}

function defaultDb(patch: Partial<MemoryDb> = {}): MemoryDb {
	return {
		config: { enabled: true, writeMode: "auto", maxEntriesPerLayer: 50 },
		global: [],
		projects: [],
		failLoad: false,
		failPostError: null,
		...patch,
	};
}

function setupMemories(patch: Partial<MemoryDb> = {}) {
	const db = defaultDb(patch);
	const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
	const gets: string[] = [];
	const undoTokens = new Map<string, () => void>();
	let idSeq = 100;
	let undoSeq = 0;

	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const path = url.split("?")[0];
		const method = (init?.method ?? "GET").toUpperCase();
		if (path !== "/api/memories") return failure({ error: "not found" }, 404);
		if (method === "GET") {
			gets.push(url);
			if (db.failLoad) return failure({ error: "load failed" }, 500);
			const payload: MemoryListPayload = {
				config: { ...db.config },
				global: db.global.map((entry) => ({ ...entry })),
				projects: db.projects.map((group) => ({
					cwd: group.cwd,
					workspaceKey: group.cwd,
					name: group.name,
					entries: group.entries.map((entry) => ({ ...entry })),
				})),
				currentCwd: cwdOf(url) || "/ws",
				storageRoot: "/home/user/.pi/agent/memories",
			};
			return ok(payload);
		}
		const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
		posts.push({ path, body });
		if (db.failPostError) return failure({ error: db.failPostError }, 400);
		const layer: MemoryLayer = body.layer === "global" ? "global" : "project";
		const cwd = typeof body.cwd === "string" ? body.cwd : "";
		const now = "2027-01-02T10:00:00.000Z";

		if (body.action === "config") {
			db.config = {
				...db.config,
				...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
				...(body.writeMode === "auto" || body.writeMode === "confirm" ? { writeMode: body.writeMode } : {}),
			};
			return ok({ config: { ...db.config } });
		}
		if (body.action === "remember") {
			const id = `m-${++idSeq}`;
			const entry: MemoryEntry = {
				id,
				layer,
				...(layer === "project" ? { cwd } : {}),
				title: String(body.title ?? ""),
				description: String(body.description ?? ""),
				body: String(body.body ?? ""),
				createdAt: now,
				updatedAt: now,
				updatedBy: "user",
			};
			if (layer === "global") {
				db.global.push(entry);
			} else {
				let group = db.projects.find((item) => item.cwd === cwd);
				if (!group) {
					group = { cwd, name: cwd, entries: [] };
					db.projects.push(group);
				}
				group.entries.push(entry);
			}
			const token = `undo-${++undoSeq}`;
			undoTokens.set(token, () => {
				if (layer === "global") db.global = db.global.filter((item) => item.id !== id);
				else {
					const group = db.projects.find((item) => item.cwd === cwd);
					if (group) group.entries = group.entries.filter((item) => item.id !== id);
				}
			});
			return ok({ entry: { ...entry }, undoToken: token });
		}
		if (body.action === "update") {
			const id = String(body.id ?? "");
			const target = layer === "global" ? db.global : db.projects.find((item) => item.cwd === cwd)?.entries ?? [];
			const index = target.findIndex((item) => item.id === id);
			if (index < 0) return failure({ error: "not found" }, 404);
			const before = { ...target[index] };
			const updated: MemoryEntry = {
				...before,
				...(typeof body.title === "string" ? { title: body.title } : {}),
				...(typeof body.description === "string" ? { description: body.description } : {}),
				...(typeof body.body === "string" ? { body: body.body } : {}),
				updatedAt: now,
				updatedBy: "user",
			};
			target[index] = updated;
			const token = `undo-${++undoSeq}`;
			undoTokens.set(token, () => {
				target[index] = before;
			});
			return ok({ entry: { ...updated }, undoToken: token });
		}
		if (body.action === "forget") {
			const id = String(body.id ?? "");
			const target = layer === "global" ? db.global : db.projects.find((item) => item.cwd === cwd)?.entries ?? [];
			const index = target.findIndex((item) => item.id === id);
			if (index < 0) return failure({ error: "not found" }, 404);
			const removed = target.splice(index, 1)[0];
			const token = `undo-${++undoSeq}`;
			undoTokens.set(token, () => {
				target.splice(index, 0, removed);
			});
			return ok({ removed: { ...removed }, undoToken: token });
		}
		if (body.action === "undo") {
			const token = String(body.token ?? "");
			const undo = undoTokens.get(token);
			if (!undo) return failure({ error: "undo expired" }, 404);
			undoTokens.delete(token);
			undo();
			return ok({ undone: true });
		}
		return failure({ error: "unknown action" }, 400);
	});
	vi.stubGlobal("fetch", fetchMock);
	return { db, fetchMock, posts, gets };
}

function seededDb(): Partial<MemoryDb> {
	return {
		config: { enabled: true, writeMode: "auto", maxEntriesPerLayer: 50 },
		global: [
			makeEntry({
				id: "g-1",
				layer: "global",
				title: "回复使用中文",
				description: "始终用简体中文回答",
				body: "## 偏好\n\n始终用简体中文回答。",
				updatedBy: "pi",
			}),
		],
		projects: [
			{
				cwd: "/ws",
				name: "PiWeb",
				entries: [
					makeEntry({
						id: "p-1",
						layer: "project",
						cwd: "/ws",
						title: "提交信息规范",
						description: "写 commit 时参考",
						body: "# 规范\n\n使用 conventional commits。",
						updatedBy: "user",
					}),
				],
			},
			{
				cwd: "/other",
				name: "Other",
				entries: [
					makeEntry({
						id: "p-2",
						layer: "project",
						cwd: "/other",
						title: "部署前跑 lint",
						description: "发布前必须检查",
						body: "npm run lint",
						updatedBy: "pi",
					}),
				],
			},
		],
	};
}

const workspaceOptions = [
	{ value: "/ws", label: "PiWeb" },
	{ value: "/other", label: "Other" },
	{ value: "/empty", label: "Empty" },
];

const getWorkspaceName = (cwd: string) => {
	if (cwd === "/ws") return "PiWeb";
	if (cwd === "/other") return "Other";
	if (cwd === "/empty") return "Empty";
	return cwd;
};

describe("MemoriesPanel", () => {
	it("loads memories, renders summary, workspace pills, global quota, and expands entries with aria-expanded", async () => {
		const { gets } = setupMemories(seededDb());
		render(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
			/>,
		);
		await screen.findByTestId("memory-entry-project-p-1");
		expect(gets).toContain("/api/memories?cwd=%2Fws");
		expect(screen.getByTestId("memories-summary").textContent).toBe("共 3 条 · 全局 1 条 · 项目 2 条");

		// 作用域筛选胶囊
		expect(screen.getByTestId("memories-scope-all").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("memories-scope-project").textContent).toContain("项目记忆");
		expect(screen.getByTestId("memories-scope-global").textContent).toContain("全局记忆");

		// 工作区切换条：全部 + 当前（标「当前」）+ 其他工作区，悬浮显示完整路径，带条目数
		const allPill = screen.getByTestId("memories-workspace-all");
		expect(allPill.textContent).toContain("全部工作区");
		expect(allPill.textContent).toContain("2");
		const wsPill = screen.getByTestId("memories-workspace-/ws");
		expect(wsPill.getAttribute("title")).toBe("/ws");
		expect(wsPill.textContent).toContain("PiWeb");
		expect(wsPill.textContent).toContain("当前");
		expect(wsPill.textContent).toContain("1");
		const otherPill = screen.getByTestId("memories-workspace-/other");
		expect(otherPill.getAttribute("title")).toBe("/other");
		expect(otherPill.textContent).toContain("Other");
		expect(otherPill.textContent).toContain("1");
		const emptyPill = screen.getByTestId("memories-workspace-/empty");
		expect(emptyPill.textContent).toContain("Empty");
		expect(emptyPill.textContent).toContain("0");
		expect(screen.getByTestId("memories-empty-workspaces").textContent).toContain("其他 1 个工作区暂无记忆");

		// 当前工作区置顶分组
		const groups = screen
			.getByTestId("memories-project-section")
			.querySelectorAll('[data-testid^="memories-project-group-"]');
		expect(Array.from(groups).map((node) => node.getAttribute("data-testid"))).toEqual([
			"memories-project-group-/ws",
			"memories-project-group-/other",
		]);

		// 全局区块：配额与共享说明
		expect(screen.getByTestId("memories-global-quota").textContent).toBe("1 / 50");
		expect(screen.getByTestId("memories-global-section").textContent).toContain("跨所有工作区共享");

		// 卡片内容：标题、来源、更新时间、索引说明
		const projectCard = screen.getByTestId("memory-entry-project-p-1");
		expect(projectCard.textContent).toContain("提交信息规范");
		expect(projectCard.textContent).toContain("手动");
		expect(projectCard.textContent).toContain("更新于");
		expect(projectCard.textContent).toContain("写 commit 时参考");
		const globalCard = screen.getByTestId("memory-entry-global-g-1");
		expect(globalCard.textContent).toContain("AI");
		expect(globalCard.textContent).toContain("始终用简体中文回答");

		// 点击条目平滑展开 / 收起完整 Markdown 正文
		const toggle = within(projectCard).getByTestId("memory-entry-toggle-project-p-1");
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("memory-entry-body-project-p-1")).toBeNull();
		fireEvent.click(within(projectCard).getByText("提交信息规范"));
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("memory-entry-body-project-p-1").textContent).toBe(
			"# 规范\n\n使用 conventional commits。",
		);
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("memory-entry-body-project-p-1")).toBeNull();
	});

	it("filters by scope pills, focuses a workspace with path + create button, and filters by the top search query", async () => {
		setupMemories(seededDb());
		const { rerender } = render(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
			/>,
		);
		await screen.findByTestId("memory-entry-project-p-1");

		fireEvent.click(screen.getByTestId("memories-scope-global"));
		expect(screen.getByTestId("memories-scope-global").getAttribute("aria-selected")).toBe("true");
		expect(screen.queryByTestId("memories-project-section")).toBeNull();
		expect(screen.getByTestId("memories-global-section")).toBeTruthy();

		fireEvent.click(screen.getByTestId("memories-scope-project"));
		expect(screen.queryByTestId("memories-global-section")).toBeNull();
		expect(screen.getByTestId("memories-project-section")).toBeTruthy();

		fireEvent.click(screen.getByTestId("memories-scope-all"));
		expect(screen.getByTestId("memories-global-section")).toBeTruthy();
		expect(screen.getByTestId("memories-project-section")).toBeTruthy();

		// 选中单个工作区：展示完整路径副标与「在此工作区新建」
		fireEvent.click(screen.getByTestId("memories-workspace-/other"));
		expect(screen.getByTestId("memories-workspace-/other").getAttribute("aria-pressed")).toBe("true");
		const otherGroup = screen.getByTestId("memories-project-group-/other");
		expect(otherGroup.textContent).toContain("/other");
		expect(otherGroup.textContent).toContain("部署前跑 lint");
		expect(within(otherGroup).getByTestId("memories-new-in-workspace").textContent).toContain("在此工作区新建");
		expect(screen.queryByTestId("memory-entry-project-p-1")).toBeNull();

		fireEvent.click(screen.getByTestId("memories-workspace-all"));
		expect(screen.getByTestId("memory-entry-project-p-1")).toBeTruthy();
		expect(screen.getByTestId("memory-entry-project-p-2")).toBeTruthy();

		// 顶栏搜索实时过滤
		rerender(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
				query="lint"
			/>,
		);
		expect(screen.getByTestId("memory-entry-project-p-2")).toBeTruthy();
		expect(screen.queryByTestId("memory-entry-project-p-1")).toBeNull();
		expect(screen.queryByTestId("memory-entry-global-g-1")).toBeNull();

		rerender(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
				query="nothing-matches"
			/>,
		);
		expect(screen.queryByTestId("memory-entry-project-p-2")).toBeNull();
		expect(screen.getAllByText("没有匹配的记忆").length).toBeGreaterThanOrEqual(1);
	});

	it("shows the disabled banner, keeps history manageable, and enables memory in one click with MEMORY_CHANGED_EVENT", async () => {
		const { posts } = setupMemories({ ...seededDb(), config: { enabled: false, writeMode: "auto", maxEntriesPerLayer: 50 } });
		const changed = vi.fn();
		window.addEventListener(MEMORY_CHANGED_EVENT, changed);
		try {
			render(
				<MemoriesPanel
					cwd="/ws"
					workspaceOptions={workspaceOptions}
					getWorkspaceName={getWorkspaceName}
				/>,
			);
			const banner = await screen.findByTestId("memories-disabled-banner");
			expect(banner.textContent).toContain("跨会话记忆当前已关闭，智能体不会读取或写入记忆");
			expect(within(banner).getByRole("button", { name: "一键开启" })).toBeTruthy();
			expect(screen.getByTestId("memory-entry-project-p-1")).toBeTruthy();

			fireEvent.click(within(banner).getByRole("button", { name: "一键开启" }));
			await waitFor(() => expect(posts).toContainEqual({ path: "/api/memories", body: { action: "config", enabled: true } }));
			await waitFor(() => expect(screen.queryByTestId("memories-disabled-banner")).toBeNull());
			expect(changed).toHaveBeenCalled();
		} finally {
			window.removeEventListener(MEMORY_CHANGED_EVENT, changed);
		}
	});

	it("creates a project memory via the accessible dialog, validates required fields, and surfaces server errors", async () => {
		const { db, posts } = setupMemories(seededDb());
		render(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
			/>,
		);
		await screen.findByTestId("memory-entry-project-p-1");

		fireEvent.click(screen.getByTestId("memories-new"));
		let dialog = await screen.findByTestId("memory-editor-dialog");
		expect(dialog.getAttribute("role")).toBe("dialog");
		expect(dialog.getAttribute("aria-modal")).toBe("true");
		expect(within(dialog).getByText("新建记忆")).toBeTruthy();
		expect((within(dialog).getByRole("button", { name: "项目记忆" }) as HTMLButtonElement).disabled).toBe(false);
		expect(within(dialog).getByRole("button", { name: "工作区" })).toBeTruthy();
		expect(within(dialog).getByText("简短描述何时该触发这条记忆")).toBeTruthy();

		// Esc 关闭弹窗（useDialog）
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("memory-editor-dialog")).toBeNull());

		// 重新打开并验证必填
		fireEvent.click(screen.getByTestId("memories-new"));
		dialog = await screen.findByTestId("memory-editor-dialog");
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		expect(within(dialog).getByRole("alert").textContent).toContain("请填写标题");
		expect(posts).toHaveLength(0);

		fireEvent.change(within(dialog).getByLabelText("标题"), { target: { value: "使用 pnpm 管理依赖" } });
		fireEvent.change(within(dialog).getByLabelText("一句话索引说明"), {
			target: { value: "安装依赖或执行脚本时参考" },
		});
		fireEvent.change(within(dialog).getByLabelText("Markdown 正文"), {
			target: { value: "# 约定\n\n统一使用 pnpm。" },
		});

		// 服务端校验错误（例如密钥拦截）展示在错误横幅中，弹窗保持打开
		db.failPostError = "检测到疑似密钥内容，已拒绝保存。";
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		const errorBanner = await within(dialog).findByTestId("memory-editor-error");
		expect(errorBanner.getAttribute("role")).toBe("alert");
		expect(errorBanner.textContent).toContain("检测到疑似密钥内容，已拒绝保存。");
		expect(screen.getByTestId("memory-editor-dialog")).toBeTruthy();

		db.failPostError = null;
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		await waitFor(() => expect(screen.queryByTestId("memory-editor-dialog")).toBeNull());
		expect(posts.at(-1)).toEqual({
			path: "/api/memories",
			body: {
				action: "remember",
				layer: "project",
				cwd: "/ws",
				title: "使用 pnpm 管理依赖",
				description: "安装依赖或执行脚本时参考",
				body: "# 约定\n\n统一使用 pnpm。",
			},
		});
		await screen.findByText("使用 pnpm 管理依赖");
	});

	it("creates a project memory in another workspace picked from the dialog dropdown", async () => {
		const { posts } = setupMemories(seededDb());
		render(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
			/>,
		);
		await screen.findByTestId("memory-entry-project-p-1");
		fireEvent.click(screen.getByTestId("memories-new"));
		const dialog = await screen.findByTestId("memory-editor-dialog");
		fireEvent.click(within(dialog).getByRole("button", { name: "工作区" }));
		fireEvent.click(await screen.findByRole("option", { name: "Other" }));
		expect(within(dialog).getByText("/other")).toBeTruthy();
		fireEvent.change(within(dialog).getByLabelText("标题"), { target: { value: "Other 项目约定" } });
		fireEvent.change(within(dialog).getByLabelText("一句话索引说明"), { target: { value: "在 Other 工作区生效" } });
		fireEvent.change(within(dialog).getByLabelText("Markdown 正文"), { target: { value: "遵循 Other 规范。" } });
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		await waitFor(() => expect(screen.queryByTestId("memory-editor-dialog")).toBeNull());
		expect(posts.at(-1)?.body).toMatchObject({
			action: "remember",
			layer: "project",
			cwd: "/other",
			title: "Other 项目约定",
		});
		await screen.findByTestId("memories-project-group-/other");
	});

	it("creates a global memory without cwd and locks scope/workspace when editing existing entries", async () => {
		const { posts } = setupMemories(seededDb());
		render(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
			/>,
		);
		await screen.findByTestId("memory-entry-global-g-1");

		// 新建全局记忆：切到全局作用域后不显示工作区下拉
		fireEvent.click(screen.getByTestId("memories-new-global"));
		let dialog = await screen.findByTestId("memory-editor-dialog");
		expect(within(dialog).getByText("新建记忆")).toBeTruthy();
		expect(within(dialog).queryByRole("button", { name: "工作区" })).toBeNull();
		fireEvent.change(within(dialog).getByLabelText("标题"), { target: { value: "代码注释用中文" } });
		fireEvent.change(within(dialog).getByLabelText("一句话索引说明"), { target: { value: "写注释时参考" } });
		fireEvent.change(within(dialog).getByLabelText("Markdown 正文"), { target: { value: "注释使用中文。" } });
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		await waitFor(() => expect(screen.queryByTestId("memory-editor-dialog")).toBeNull());
		expect(posts.at(-1)?.body).toEqual({
			action: "remember",
			layer: "global",
			title: "代码注释用中文",
			description: "写注释时参考",
			body: "注释使用中文。",
		});
		expect(posts.at(-1)?.body).not.toHaveProperty("cwd");
		await screen.findByText("代码注释用中文");

		// 编辑项目记忆：锁定作用域与工作区，仅更新标题/说明/正文
		const projectCard = screen.getByTestId("memory-entry-project-p-1");
		fireEvent.click(within(projectCard).getByRole("button", { name: "编辑" }));
		dialog = await screen.findByTestId("memory-editor-dialog");
		expect(within(dialog).getByText("编辑记忆")).toBeTruthy();
		expect((within(dialog).getByRole("button", { name: "项目记忆" }) as HTMLButtonElement).disabled).toBe(true);
		expect((within(dialog).getByRole("button", { name: "全局记忆" }) as HTMLButtonElement).disabled).toBe(true);
		expect((within(dialog).getByRole("button", { name: "工作区" }) as HTMLButtonElement).disabled).toBe(true);
		expect((within(dialog).getByLabelText("标题") as HTMLInputElement).value).toBe("提交信息规范");
		fireEvent.change(within(dialog).getByLabelText("标题"), { target: { value: "提交信息规范（新版）" } });
		fireEvent.change(within(dialog).getByLabelText("Markdown 正文"), {
			target: { value: "# 新规范\n\n使用 conventional commits。" },
		});
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		await waitFor(() => expect(screen.queryByTestId("memory-editor-dialog")).toBeNull());
		expect(posts.at(-1)?.body).toEqual({
			action: "update",
			layer: "project",
			cwd: "/ws",
			id: "p-1",
			title: "提交信息规范（新版）",
			description: "写 commit 时参考",
			body: "# 新规范\n\n使用 conventional commits。",
		});
		await screen.findByText("提交信息规范（新版）");

		// 编辑全局记忆：不带 cwd
		const globalCard = screen.getByTestId("memory-entry-global-g-1");
		fireEvent.click(within(globalCard).getByRole("button", { name: "编辑" }));
		dialog = await screen.findByTestId("memory-editor-dialog");
		expect(within(dialog).queryByRole("button", { name: "工作区" })).toBeNull();
		expect((within(dialog).getByRole("button", { name: "全局记忆" }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(within(dialog).getByLabelText("标题"), { target: { value: "回复使用中文（已改）" } });
		fireEvent.click(within(dialog).getByTestId("memory-editor-submit"));
		await waitFor(() => expect(screen.queryByTestId("memory-editor-dialog")).toBeNull());
		const lastBody = posts.at(-1)?.body ?? {};
		expect(lastBody).toMatchObject({
			action: "update",
			layer: "global",
			id: "g-1",
			title: "回复使用中文（已改）",
		});
		expect(lastBody).not.toHaveProperty("cwd");
		await screen.findByText("回复使用中文（已改）");
	});

	it("deletes a memory, shows the undo bar, and restores it through POST undo", async () => {
		const { posts } = setupMemories(seededDb());
		const changed = vi.fn();
		window.addEventListener(MEMORY_CHANGED_EVENT, changed);
		try {
			render(
				<MemoriesPanel
					cwd="/ws"
					workspaceOptions={workspaceOptions}
					getWorkspaceName={getWorkspaceName}
				/>,
			);
			await screen.findByTestId("memory-entry-project-p-1");

			fireEvent.click(
				within(screen.getByTestId("memory-entry-project-p-1")).getByRole("button", { name: "删除" }),
			);
			await waitFor(() =>
				expect(posts).toContainEqual({
					path: "/api/memories",
					body: { action: "forget", layer: "project", cwd: "/ws", id: "p-1" },
				}),
			);
			const undoBar = await screen.findByTestId("memories-undo-bar");
			expect(undoBar.textContent).toContain("已删除「提交信息规范」");
			await waitFor(() => expect(screen.queryByTestId("memory-entry-project-p-1")).toBeNull());
			expect(changed).toHaveBeenCalled();

			fireEvent.click(within(undoBar).getByRole("button", { name: "撤销" }));
			await waitFor(() =>
				expect(posts.at(-1)?.body).toMatchObject({ action: "undo", token: expect.any(String) }),
			);
			await screen.findByTestId("memory-entry-project-p-1");
			await waitFor(() => expect(screen.queryByTestId("memories-undo-bar")).toBeNull());
		} finally {
			window.removeEventListener(MEMORY_CHANGED_EVENT, changed);
		}
	});

	it("reloads on reloadSeq and external MEMORY_CHANGED_EVENT, and recovers from load failures", async () => {
		const { db, gets } = setupMemories({ ...seededDb(), failLoad: true });
		const { rerender } = render(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
			/>,
		);
		const errorBanner = await screen.findByTestId("memories-load-error");
		expect(errorBanner.getAttribute("role")).toBe("alert");
		expect(errorBanner.textContent).toContain("读取记忆失败，请稍后重试。");

		db.failLoad = false;
		fireEvent.click(within(errorBanner).getByRole("button", { name: "重试" }));
		await screen.findByTestId("memory-entry-project-p-1");
		await waitFor(() => expect(screen.queryByTestId("memories-load-error")).toBeNull());

		// reloadSeq 触发刷新
		const getsBefore = gets.length;
		rerender(
			<MemoriesPanel
				cwd="/ws"
				workspaceOptions={workspaceOptions}
				getWorkspaceName={getWorkspaceName}
				reloadSeq={1}
			/>,
		);
		await waitFor(() => expect(gets.length).toBe(getsBefore + 1));

		// 外部事件（设置页或对话内撤销）触发实时同步
		db.global.push(
			makeEntry({
				id: "g-2",
				layer: "global",
				title: "来自设置页的新记忆",
				description: "同步测试",
				body: "sync body",
			}),
		);
		window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
		await screen.findByTestId("memory-entry-global-g-2");
	});

	it("integrates into Marketplace › Memory with the top search box, refresh, and no add modal", async () => {
		const { gets } = setupMemories(seededDb());
		render(
			<MarketplaceWorkspaceView
				knownCwds={["/ws", "/other"]}
				defaultCwd="/ws"
				getWorkspaceName={getWorkspaceName}
				initialTab="memories"
			/>,
		);
		expect(screen.getByRole("tab", { name: "记忆" }).getAttribute("aria-selected")).toBe("true");
		const search = screen.getByRole("searchbox", { name: "搜索市场" }) as HTMLInputElement;
		expect(search.readOnly).toBe(false);
		expect(search.getAttribute("placeholder")).toBe("搜索记忆标题、说明与正文…");
		expect(screen.queryByRole("button", { name: "添加" })).toBeNull();

		await screen.findByTestId("memory-entry-project-p-1");
		expect(gets).toContain("/api/memories?cwd=%2Fws");

		fireEvent.change(search, { target: { value: "lint" } });
		await waitFor(() => expect(screen.getByTestId("memory-entry-project-p-2")).toBeTruthy());
		expect(screen.queryByTestId("memory-entry-project-p-1")).toBeNull();
		fireEvent.change(search, { target: { value: "" } });
		await waitFor(() => expect(screen.getByTestId("memory-entry-project-p-1")).toBeTruthy());

		const getsBefore = gets.length;
		fireEvent.click(screen.getByTestId("memories-refresh"));
		await waitFor(() => expect(gets.length).toBe(getsBefore + 1));
	});

	it("ships zero hardcoded colors and responsive container + media rules for narrow panes and 390px mobile", () => {
		const css = fs.readFileSync(
			path.join(process.cwd(), "src/components/marketplace/MemoriesPanel.module.css"),
			"utf8",
		);
		expect(css).toContain("@container marketplace (max-width: 720px)");
		expect(css).toContain("@media (max-width: 720px)");
		expect(css).toContain("@container marketplace (max-width: 420px)");
		expect(css).toContain("--dsw-");
		expect(css).toContain("--pw-");
		expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(css).not.toMatch(/\brgba?\s*\(/);
	});
});
