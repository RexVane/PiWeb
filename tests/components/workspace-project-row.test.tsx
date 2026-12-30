// @vitest-environment jsdom
/**
 * 侧栏项目行：PiWeb 品牌 + 抽屉图标、项目计数、「无项目」虚线文件夹行、
 * 行尾 chevron/…/＋、4 项 … 菜单、更换文件夹 / 归档项目弹窗，以及悬浮信息卡。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SessionSidebar } from "@/components/SessionSidebar";
import { I18nProvider } from "@/i18n";
import type { SessionListItem } from "@/hooks/usePiWeb";

const session = (overrides: Partial<SessionListItem> = {}): SessionListItem => ({
	path: "/sessions/a.jsonl",
	cwd: "/work/proj",
	created: "2026-10-18T01:00:00.000Z",
	modified: "2026-10-18T01:00:00.000Z",
	messageCount: 2,
	firstMessage: "hello",
	streaming: false,
	...overrides,
});

function renderSidebar(overrides: Partial<Parameters<typeof SessionSidebar>[0]> = {}) {
	const onToggleCollapse = vi.fn();
	const onAddWorkspace = vi.fn();
	const onDeleteWorkspace = vi.fn(async () => {});
	const onNew = vi.fn();
	const onNewInWorkspace = vi.fn();
	const onRenameWorkspace = vi.fn(async () => {});
	const props: Partial<Parameters<typeof SessionSidebar>[0]> = {
		sessions: [session()],
		addedWorkspaces: ["/work/proj"],
		removedWorkspaces: [],
		currentPath: null,
		groupBy: "workspace",
		orderBy: "updated",
		setGroupBy: vi.fn(),
		setOrderBy: vi.fn(),
		collapsed: false,
		onToggleCollapse,
		onOpen: vi.fn(),
		onNew,
		onNewInWorkspace,
		onRename: vi.fn(async () => {}),
		onOpenSettings: vi.fn(),
		onAddWorkspace,
		onRenameWorkspace,
		onDeleteWorkspace,
		...overrides,
	};
	const view = render(
		<I18nProvider initialLang="zh">
			<SessionSidebar {...(props as Parameters<typeof SessionSidebar>[0])} />
		</I18nProvider>,
	);
	return { view, onToggleCollapse, onAddWorkspace, onDeleteWorkspace, onNew, onNewInWorkspace, onRenameWorkspace };
}

function press(element: Element) {
	fireEvent.mouseDown(element);
	fireEvent.click(element);
}

function openWorkspaceMenu() {
	press(screen.getByRole("button", { name: "workspace-actions" }));
	const menu = screen.getByRole("button", { name: "重命名" }).closest(".popover") as HTMLElement;
	return menu;
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.includes("/api/workspaces")) {
			return { ok: true, status: 200, json: async () => ({ success: true, data: { path: "/new/proj", canceled: false } }) };
		}
		if (url.includes("/api/git")) {
			return { ok: true, status: 200, json: async () => ({ success: true, data: { isRepo: true, branch: "main", counts: { total: 2 } } }) };
		}
		return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
	}));
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	localStorage.clear();
	sessionStorage.clear();
});

describe("sidebar shell header and project grouping", () => {
	it("shows only the Piweb wordmark in the expanded header with a separate sidebar toggle", () => {
		const { onToggleCollapse } = renderSidebar();
		const toggle = screen.getByTestId("sidebar-collapse-toggle");
		const brand = screen.getByTestId("sidebar-brand");
		expect(toggle.querySelector("path")?.getAttribute("d")).toBe("M5.8 3.1v9.8");
		expect(toggle.compareDocumentPosition(brand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(brand.parentElement).toBe(toggle.parentElement);
		expect(brand.querySelector("svg")).toBeNull();
		expect(brand.textContent).toBe("Piweb");
		expect(within(brand).queryAllByRole("button")).toHaveLength(0);
		fireEvent.click(toggle);
		expect(onToggleCollapse).toHaveBeenCalledTimes(1);
	});

	it("shows only the drawer icon in the collapsed rail", () => {
		const { onToggleCollapse } = renderSidebar({ collapsed: true });
		const toggle = screen.getByTestId("sidebar-collapse-toggle");
		expect(toggle.querySelector("path")?.getAttribute("d")).toBe("M5.8 3.1v9.8");
		expect(screen.queryByTestId("sidebar-brand")).toBeNull();
		expect(screen.queryByText(/piweb/i)).toBeNull();
		fireEvent.click(toggle);
		expect(onToggleCollapse).toHaveBeenCalledTimes(1);
	});

	it("shows 项目 with a count of visible added workspaces (excluding removed and the virtual no-project group)", () => {
		renderSidebar({
			addedWorkspaces: ["/work/proj", "/work/second", "/work/removed"],
			removedWorkspaces: ["/work/removed"],
			sessions: [
				session({ path: "/sessions/a.jsonl", cwd: "/work/proj" }),
				session({ path: "/sessions/b.jsonl", cwd: "/work/second" }),
				session({ path: "/sessions/free.jsonl", cwd: "", firstMessage: "自由会话" }),
			],
		});
		expect(screen.getByTestId("projects-title").textContent).toContain("项目");
		expect(screen.getByTestId("projects-count").textContent).toBe("2");
	});

	it("renders the virtual no-project row with a dashed folder icon (no triangle/chevron) and toggles its sessions on click", () => {
		const { onNew } = renderSidebar({
			addedWorkspaces: ["/work/proj"],
			sessions: [session({ path: "/sessions/free.jsonl", cwd: "", firstMessage: "自由会话" })],
		});
		const noProject = screen.getByRole("button", { name: "无项目" });
		const row = noProject.closest("[data-ungrouped]") as HTMLElement;
		expect(row).toBeTruthy();
		expect(row.querySelector('svg[stroke-dasharray]')).toBeTruthy();
		expect(row.querySelector('[data-testid="workspace-chevron"]')).toBeNull();
		expect(row.querySelector('[aria-label="workspace-actions"]')).toBeNull();
		expect(screen.queryByText("自由会话")).toBeNull();

		fireEvent.click(noProject);
		expect(screen.getByText("自由会话")).toBeTruthy();

		fireEvent.click(within(row).getByTitle("新会话"));
		expect(onNew).toHaveBeenCalledTimes(1);
	});
});

describe("project row actions and menus", () => {
	it("shows trailing chevron / … / + in order and chevron toggles the project sessions", () => {
		const { onNewInWorkspace } = renderSidebar();
		const projectBtn = screen.getByRole("button", { name: "proj" });
		const row = projectBtn.parentElement as HTMLElement;
		const chevron = within(row).getByTestId("workspace-chevron");
		const actions = within(row).getByRole("button", { name: "workspace-actions" });
		const plus = within(row).getByTitle("在此工作区新会话");
		expect(chevron.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(actions.compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		expect(screen.queryByText("hello")).toBeNull();
		fireEvent.click(chevron);
		expect(screen.getByText("hello")).toBeTruthy();
		fireEvent.click(plus);
		expect(onNewInWorkspace).toHaveBeenCalledWith("/work/proj");
	});

	it("lists exactly the four project menu items in order without the single-folder import action", () => {
		renderSidebar();
		const menu = openWorkspaceMenu();
		const labels = within(menu).getAllByRole("button").map((button) => button.textContent?.trim());
		expect(labels).toEqual(["重命名", "更换文件夹…", "归档项目", "移除项目…"]);
		expect(within(menu).queryByText(/导入会话/)).toBeNull();
		// 移除项目为危险项，且与上面有一道分隔线
		expect(within(menu).getByRole("button", { name: "移除项目…" }).getAttribute("data-danger")).toBe("true");
		expect(menu.querySelector(".h-px")).toBeTruthy();

		// 重命名沿用原逻辑
		fireEvent.click(within(menu).getByRole("button", { name: "重命名" }));
		expect(screen.getByRole("dialog").textContent).toContain("重命名工作区");
	});

	it("does not dispatch a project-scoped import drawer event from the project menu", () => {
		renderSidebar();
		const listener = vi.fn();
		window.addEventListener("piweb:open-drawer-section", listener);
		try {
			const menu = openWorkspaceMenu();
			expect(within(menu).queryByText(/导入会话/)).toBeNull();
			for (const label of ["重命名", "更换文件夹…", "归档项目", "移除项目…"]) {
				expect(within(menu).getByRole("button", { name: label })).toBeTruthy();
			}
			expect(listener).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("piweb:open-drawer-section", listener);
		}
	});

	it("reuses the existing remove confirmation for 移除项目…", async () => {
		const { onDeleteWorkspace } = renderSidebar();
		openWorkspaceMenu();
		fireEvent.click(screen.getByRole("button", { name: "移除项目…" }));
		const dialog = screen.getByRole("dialog");
		expect(dialog.textContent).toContain("proj");
		expect(onDeleteWorkspace).not.toHaveBeenCalled();
		fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
		expect(screen.queryByRole("dialog")).toBeNull();

		openWorkspaceMenu();
		fireEvent.click(screen.getByRole("button", { name: "移除项目…" }));
		const confirmDialog = screen.getByRole("dialog");
		await act(async () => {
			fireEvent.click(within(confirmDialog).getAllByRole("button", { name: "删除工作区" }).at(-1)!);
		});
		await waitFor(() => expect(onDeleteWorkspace).toHaveBeenCalledWith("/work/proj"));
	});

	it("runs the change-folder flow: native picker (pickDirectory) → check dialog → confirm → success notice", async () => {
		const onCheck = vi.fn(async (from: string, to: string) => ({
			from,
			to,
			name: "proj",
			refusal: null,
			counts: { sessions: 1, archivedSessions: 0, runningSessions: 0 },
		}));
		const onChangeFolder = vi.fn(async (from: string, to: string) => ({
			from,
			to,
			movedSessions: 1,
			skippedSessions: 0,
			backupDir: "/backup",
			workspaces: [to],
			aliases: {},
			archivedSessions: [],
		}));
		renderSidebar({ onChangeWorkspaceFolderCheck: onCheck, onChangeWorkspaceFolder: onChangeFolder });
		openWorkspaceMenu();
		fireEvent.click(screen.getByRole("button", { name: "更换文件夹…" }));

		await waitFor(() => expect(onCheck).toHaveBeenCalledWith("/work/proj", "/new/proj"));
		// 使用 pickDirectory（只选目录，不自动注册工作区）
		const pickCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes("/api/workspaces"));
		expect(pickCall).toBeTruthy();
		expect(JSON.parse(String((pickCall![1] as RequestInit)?.body))).toEqual({ action: "pickDirectory" });

		const dialog = await screen.findByTestId("change-folder-dialog");
		expect(dialog.textContent).toContain("更换「proj」的文件夹？");
		expect(dialog.textContent).toContain("磁盘上的文件不移动，也不删除");
		expect(dialog.textContent).toContain("1 个会话");
		expect(dialog.textContent).toContain("两个文件夹里的文件");
		expect(dialog.textContent).toContain("消息和提示词里写到的旧路径");

		await act(async () => {
			fireEvent.click(screen.getByTestId("change-folder-confirm"));
		});
		await waitFor(() => expect(onChangeFolder).toHaveBeenCalledWith("/work/proj", "/new/proj"));
		await waitFor(() => expect(screen.queryByTestId("change-folder-dialog")).toBeNull());
		expect(screen.getByTestId("sidebar-notice").textContent).toContain("已将「proj」换到新文件夹。");
	});

	it("shows refusal reasons in the same dialog and lets the user pick another folder", async () => {
		const onCheck = vi.fn()
			.mockResolvedValueOnce({
				from: "/work/proj",
				to: "/new/proj",
				name: "proj",
				refusal: { reason: "missing" },
				counts: { sessions: 1, archivedSessions: 0, runningSessions: 0 },
			})
			.mockResolvedValueOnce({
				from: "/work/proj",
				to: "/new/proj",
				name: "proj",
				refusal: { reason: "session_running" },
				counts: { sessions: 1, archivedSessions: 0, runningSessions: 2 },
			});
		renderSidebar({ onChangeWorkspaceFolderCheck: onCheck });
		openWorkspaceMenu();
		fireEvent.click(screen.getByRole("button", { name: "更换文件夹…" }));

		const dialog = await screen.findByTestId("change-folder-dialog");
		await waitFor(() => expect(dialog.textContent).toContain("不能换成这个文件夹"));
		expect(dialog.textContent).toContain("这个文件夹不存在，或者不是文件夹。");
		expect(screen.getByRole("button", { name: "选择其他文件夹" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();

		await act(async () => {
			fireEvent.click(screen.getByTestId("change-folder-repick"));
		});
		await waitFor(() => expect(onCheck).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(screen.getByTestId("change-folder-refusal").textContent).toContain("还有 2 个会话正在运行"));
	});

	it("confirms archiving a project and shows its unarchived + running counts", async () => {
		const onArchive = vi.fn(async () => ({ archivedCount: 1 }));
		renderSidebar({
			sessions: [session({ streaming: true })],
			onArchiveWorkspaceProject: onArchive,
		});
		openWorkspaceMenu();
		fireEvent.click(screen.getByRole("button", { name: "归档项目" }));
		const dialog = await screen.findByTestId("archive-project-dialog");
		expect(dialog.textContent).toContain("归档「proj」？");
		expect(dialog.textContent).toContain("它的 1 个未归档会话会被归档并完整保留，项目从侧栏隐藏。文件夹与文件不会删除。");
		expect(dialog.textContent).toContain("正在运行的 1 个会话会先停止。");
		expect(onArchive).not.toHaveBeenCalled();

		await act(async () => {
			fireEvent.click(screen.getByTestId("archive-project-confirm"));
		});
		await waitFor(() => expect(onArchive).toHaveBeenCalledWith("/work/proj"));
		await waitFor(() => expect(screen.queryByTestId("archive-project-dialog")).toBeNull());
		expect(screen.getByTestId("sidebar-notice").textContent).toContain("已归档项目「proj」。");
	});
});

describe("project session collapse transitions", () => {
	it("keeps the project title and chevron controls synchronized with an accessible collapsible region", () => {
		renderSidebar();
		const title = screen.getByRole("button", { name: "proj" });
		const chevron = screen.getByTestId("workspace-chevron");
		const controlsId = title.getAttribute("aria-controls");
		expect(controlsId).toBeTruthy();
		expect(chevron.getAttribute("aria-controls")).toBe(controlsId);
		const region = document.getElementById(controlsId!)!;
		expect(region).toBeTruthy();
		expect(title.getAttribute("aria-expanded")).toBe("false");
		expect(chevron.getAttribute("aria-expanded")).toBe("false");
		expect(region.getAttribute("data-open")).toBe("false");
		expect(region.hasAttribute("inert")).toBe(true);
		expect(region.getAttribute("aria-hidden")).toBe("true");
		expect(screen.queryByText("hello")).toBeNull();

		fireEvent.click(title);
		expect(title.getAttribute("aria-expanded")).toBe("true");
		expect(chevron.getAttribute("aria-expanded")).toBe("true");
		expect(region.getAttribute("data-open")).toBe("true");
		expect(region.hasAttribute("inert")).toBe(false);
		expect(region.hasAttribute("aria-hidden")).toBe(false);
		expect(screen.getByText("hello")).toBeTruthy();

		fireEvent.click(chevron);
		expect(title.getAttribute("aria-expanded")).toBe("false");
		expect(chevron.getAttribute("aria-expanded")).toBe("false");
		expect(region.getAttribute("data-open")).toBe("false");
		expect(region.hasAttribute("inert")).toBe(true);
		expect(region.getAttribute("aria-hidden")).toBe("true");
	});

	it("reverses a closing project smoothly and unmounts its sessions after the transition", () => {
		vi.useFakeTimers();
		renderSidebar();
		const title = screen.getByRole("button", { name: "proj" });
		const chevron = screen.getByTestId("workspace-chevron");
		const region = document.getElementById(title.getAttribute("aria-controls")!)!;

		fireEvent.click(chevron);
		expect(screen.getByText("hello")).toBeTruthy();

		fireEvent.click(chevron);
		expect(region.getAttribute("data-open")).toBe("false");
		expect(region.hasAttribute("inert")).toBe(true);
		expect(screen.getByText("hello")).toBeTruthy();

		act(() => {
			vi.advanceTimersByTime(100);
		});
		fireEvent.click(title);
		expect(region.getAttribute("data-open")).toBe("true");
		expect(chevron.getAttribute("aria-expanded")).toBe("true");
		expect(region.hasAttribute("inert")).toBe(false);
		expect(screen.getByText("hello")).toBeTruthy();

		act(() => {
			vi.advanceTimersByTime(300);
		});
		expect(screen.getByText("hello")).toBeTruthy();

		fireEvent.click(title);
		act(() => {
			vi.advanceTimersByTime(80);
		});
		fireEvent.click(chevron);
		act(() => {
			vi.advanceTimersByTime(60);
		});
		fireEvent.click(title);
		act(() => {
			vi.advanceTimersByTime(60);
		});
		fireEvent.click(chevron);
		expect(screen.getByText("hello")).toBeTruthy();
		expect(region.getAttribute("data-open")).toBe("true");

		act(() => {
			vi.advanceTimersByTime(300);
		});
		expect(screen.getByText("hello")).toBeTruthy();

		fireEvent.click(chevron);
		act(() => {
			vi.advanceTimersByTime(219);
		});
		expect(screen.getByText("hello")).toBeTruthy();
		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(screen.queryByText("hello")).toBeNull();
		expect(region.getAttribute("data-open")).toBe("false");
		expect(region.hasAttribute("inert")).toBe(true);
	});

	it("removes collapsed sessions immediately when reduced motion is requested", () => {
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
		renderSidebar();
		const chevron = screen.getByTestId("workspace-chevron");
		fireEvent.click(chevron);
		expect(screen.getByText("hello")).toBeTruthy();
		fireEvent.click(chevron);
		expect(screen.queryByText("hello")).toBeNull();
	});

	it("restores persisted open groups without mounting collapsed long groups", () => {
		const longSessions = Array.from({ length: 80 }, (_, index) => session({
			path: `/sessions/big-${index}.jsonl`,
			cwd: "/work/big",
			firstMessage: `big ${index}`,
		}));
		localStorage.setItem("piweb.openWorkspaces", JSON.stringify(["/work/proj"]));
		renderSidebar({
			addedWorkspaces: ["/work/proj", "/work/big"],
			sessions: [session(), ...longSessions],
		});
		const title = screen.getByRole("button", { name: "big" });
		const region = document.getElementById(title.getAttribute("aria-controls")!)!;
		expect(screen.getByText("hello")).toBeTruthy();
		expect(title.getAttribute("aria-expanded")).toBe("false");
		expect(region.hasAttribute("inert")).toBe(true);
		expect(screen.queryByText("big 0")).toBeNull();
		expect(screen.queryByText("big 79")).toBeNull();

		fireEvent.click(title);
		expect(region.getAttribute("data-open")).toBe("true");
		expect(screen.getByText("big 0")).toBeTruthy();
		expect(screen.getByText("big 79")).toBeTruthy();
		expect(JSON.parse(localStorage.getItem("piweb.openWorkspaces")!)).toEqual(["/work/proj", "/work/big"]);
	});
});

describe("workspace hover card", () => {
	it("opens after ~350ms hover, shows host/sessions/repo info and closes after leaving", async () => {
		vi.useFakeTimers();
		renderSidebar({
			sessions: [session({ streaming: true })],
		});
		const projectBtn = screen.getByRole("button", { name: "proj" });
		const row = projectBtn.parentElement as HTMLElement;
		fireEvent.mouseEnter(row);
		expect(screen.queryByTestId("workspace-hover-card")).toBeNull();

		await act(async () => {
			vi.advanceTimersByTime(200);
		});
		expect(screen.queryByTestId("workspace-hover-card")).toBeNull();

		await act(async () => {
			vi.advanceTimersByTime(200);
			await Promise.resolve();
			await Promise.resolve();
		});
		const card = screen.getByTestId("workspace-hover-card");
		expect(card.textContent).toContain("本机 · 这台电脑");
		expect(card.textContent).toContain("proj");
		expect(card.textContent).toContain("/work/proj");
		expect(card.textContent).toContain("1 个会话 · 1 个在跑");
		expect(card.parentElement).toBe(document.body);
		const gitCall = vi.mocked(fetch).mock.calls.find(([input]) => String(input).includes("/api/git"));
		expect(gitCall).toBeTruthy();
		expect(String(gitCall![0])).toContain(`summary=1`);

		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(card.textContent).toContain("main");
		expect(card.textContent).toContain("2 个文件有改动");

		fireEvent.mouseLeave(row);
		await act(async () => {
			vi.advanceTimersByTime(200);
		});
		expect(screen.queryByTestId("workspace-hover-card")).toBeNull();
	});

	it("keeps the card open while the pointer moves into it", async () => {
		vi.useFakeTimers();
		renderSidebar();
		const row = screen.getByRole("button", { name: "proj" }).parentElement as HTMLElement;
		fireEvent.mouseEnter(row);
		await act(async () => {
			vi.advanceTimersByTime(400);
			await Promise.resolve();
		});
		const card = screen.getByTestId("workspace-hover-card");
		fireEvent.mouseLeave(row);
		fireEvent.mouseEnter(card);
		await act(async () => {
			vi.advanceTimersByTime(500);
		});
		expect(screen.getByTestId("workspace-hover-card")).toBeTruthy();
		fireEvent.mouseLeave(card);
		await act(async () => {
			vi.advanceTimersByTime(200);
		});
		expect(screen.queryByTestId("workspace-hover-card")).toBeNull();
	});
});
