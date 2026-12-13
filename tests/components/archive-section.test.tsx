// @vitest-environment jsdom
/**
 * 归档管理页：自动归档卡片、按项目分组（默认折叠）、搜索 / 排序 / 项目筛选，
 * 以及永久删除的确认、冻结目标集合、单批次执行与部分失败汇报。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ArchiveSection } from "@/components/settings/ArchiveSection";
import { I18nProvider } from "@/i18n";
import type { SessionSummary } from "@/lib/types";

const PIWEB = "D:\\proj\\PiWeb";
const GONE = "/srv/gone";
const session = (path: string, title: string, cwd: string, modified: string, created = modified): SessionSummary => ({
	path, name: title, cwd, created, modified, messageCount: 2, firstMessage: title,
});

let sessions: SessionSummary[];
let policy: { enabled: boolean; olderThanDays: number };
let failing: string[];
let failingSave: boolean;
let deferred: Promise<void> | null;
const posts: Array<{ url: string; body: Record<string, unknown> }> = [];

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = typeof input === "string" ? input : String(input);
	const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "content-type": "application/json" } });
	if (url === "/api/sessions?archived=only" && (!init?.method || init.method === "GET")) {
		return ok({ sessions, running: {}, workspaceRegistry: { aliases: { [PIWEB]: "PiWeb Dev" }, removedWorkspaces: [GONE], autoArchive: policy } });
	}
	if (init?.method === "POST" && init.body) {
		const body = JSON.parse(String(init.body)) as Record<string, unknown>;
		posts.push({ url, body });
		if (url === "/api/session-archive" && body.action === "setAutoArchive") {
			if (failingSave) return new Response(JSON.stringify({ success: false, errorCode: "VALIDATION_ERROR" }), { status: 400 });
			policy = { enabled: Boolean(body.enabled), olderThanDays: Number(body.olderThanDays) };
			return ok({ autoArchive: policy, archivedNow: 2 });
		}
		if (url === "/api/session-archive" && body.action === "deleteForever") {
			if (deferred) await deferred;
			if (failing.includes(String(body.path))) return new Response(JSON.stringify({ success: false, errorCode: "SESSION_NOT_ARCHIVED" }), { status: 409 });
			sessions = sessions.filter((item) => item.path !== body.path);
			return ok({});
		}
		if (url === "/api/workspaces" && body.action === "forgetSession") {
			sessions = sessions.filter((item) => item.path !== body.path);
			return ok({ archivedSessions: [], archivedAt: {} });
		}
	}
	throw new Error(`Unexpected URL ${url}`);
});

const deleteButton = (title: string) => within(screen.getByTitle(title).closest("[data-session-path]") as HTMLElement).getByRole("button", { name: "Delete permanently" });
const confirmDelete = async () => {
	const dialog = await screen.findByRole("alertdialog");
	fireEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
};
const choose = async (label: string, option: string) => {
	fireEvent.click(screen.getByRole("button", { name: label }));
	fireEvent.click(await screen.findByRole("option", { name: option }));
};

beforeEach(() => {
	sessions = [
		session("/s/b.jsonl", "Beta task", PIWEB, "2026-12-05T10:00:00.000Z", "2026-10-01T10:00:00.000Z"),
		session("/s/a.jsonl", "Alpha task", PIWEB, "2026-12-01T10:00:00.000Z", "2026-11-01T10:00:00.000Z"),
		session("/s/g.jsonl", "Gamma task", GONE, "2026-11-20T10:00:00.000Z"),
		session("/s/l.jsonl", "Loose end", "", "2026-09-20T10:00:00.000Z"),
	];
	policy = { enabled: false, olderThanDays: 30 };
	failing = [];
	failingSave = false;
	deferred = null;
	posts.length = 0;
	vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const renderSection = (onOpenSession?: (path: string) => void) => render(
	<I18nProvider initialLang="en"><ArchiveSection onOpenSession={onOpenSession} /></I18nProvider>,
);

describe("ArchiveSection policy card", () => {
	it("shows the saved policy and saves the switch with the retention that is already stored", async () => {
		renderSection();
		const toggle = screen.getByRole("switch", { name: "Auto-archive old sessions" });
		await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		expect(screen.getByRole("button", { name: "Archive retention" }).textContent).toContain("After 30 days");

		fireEvent.click(toggle);
		await screen.findByText("Archived 2 sessions");
		expect(posts).toEqual([{ url: "/api/session-archive", body: { action: "setAutoArchive", enabled: true, olderThanDays: 30 } }]);
		expect(screen.getByRole("switch", { name: "Auto-archive old sessions" }).getAttribute("aria-checked")).toBe("true");
		// 打开后立刻扫了一轮，下面的列表也跟着刷新。
		expect(fetchMock.mock.calls.filter((call) => String(call[0]) === "/api/sessions?archived=only")).toHaveLength(2);
	});

	it("saves a new retention while the switch stays off, without claiming anything was archived", async () => {
		renderSection();
		await waitFor(() => expect((screen.getByRole("button", { name: "Archive retention" }) as HTMLButtonElement).disabled).toBe(false));
		await choose("Archive retention", "After 7 days");
		expect(posts).toEqual([{ url: "/api/session-archive", body: { action: "setAutoArchive", enabled: false, olderThanDays: 7 } }]);
		expect(screen.queryByText("Archived 2 sessions")).toBeNull();
	});

	it("reports a failed save in the interface language", async () => {
		failingSave = true;
		renderSection();
		const toggle = screen.getByRole("switch", { name: "Auto-archive old sessions" });
		await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
		fireEvent.click(toggle);
		expect((await screen.findByRole("alert")).textContent).toContain("request parameters are invalid");
		// 没保存成功，开关保持关闭。
		expect(screen.getByRole("switch", { name: "Auto-archive old sessions" }).getAttribute("aria-checked")).toBe("false");
	});
});

describe("ArchiveSection groups", () => {
	it("lists active projects collapsed by default and hides removed workspaces from list and filter", async () => {
		renderSection();
		const piweb = await screen.findByRole("button", { name: /PiWeb Dev/ });
		expect(piweb.getAttribute("aria-expanded")).toBe("false");
		expect(piweb.textContent).toContain("2 sessions");
		// 折叠时不渲染任何会话行。
		expect(screen.queryByText("Alpha task")).toBeNull();

		// 已移除工作区不出现在分组列表与项目筛选下拉中，也不计入可见归档总数。
		expect(screen.queryByRole("button", { name: /gone/ })).toBeNull();
		expect(screen.getByRole("button", { name: /Ungrouped/ }).textContent).toContain("1 session");
		expect(screen.getByRole("heading", { name: /Archived sessions/ }).textContent).toContain("3 sessions");

		fireEvent.click(screen.getByRole("button", { name: "All projects" }));
		expect(await screen.findByRole("option", { name: "PiWeb Dev" })).toBeTruthy();
		expect(screen.queryByRole("option", { name: /gone/i })).toBeNull();
	});

	it("expands a group in place and sorts its rows by the chosen time", async () => {
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		const alpha = await screen.findByText("Alpha task");
		const beta = screen.getByText("Beta task");
		const order = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
		// 默认按更新时间：Beta（12-05）在 Alpha（12-01）前面。
		expect(order(beta, alpha)).toBe(true);
		expect(within(alpha.closest("[data-session-path]") as HTMLElement).getByRole("button", { name: "Unarchive" })).toBeTruthy();

		await choose("Sort by", "Created");
		expect(order(screen.getByText("Alpha task"), screen.getByText("Beta task"))).toBe(true);
	});

	it("narrows the list by search and by project, and says so when nothing matches", async () => {
		renderSection();
		const search = screen.getByRole("searchbox", { name: "Search archived sessions" });
		await screen.findByRole("button", { name: /PiWeb Dev/ });
		// 已移除工作区的会话不会被搜出来。
		fireEvent.change(search, { target: { value: "  gAmMa " } });
		expect(screen.getByText("No matching sessions")).toBeTruthy();

		fireEvent.change(search, { target: { value: "  lOoSe " } });
		expect(screen.queryByRole("button", { name: /PiWeb Dev/ })).toBeNull();
		expect(screen.getByRole("button", { name: /Ungrouped/ }).textContent).toContain("1 session");

		fireEvent.change(search, { target: { value: "nothing like this" } });
		expect(screen.getByText("No matching sessions")).toBeTruthy();

		fireEvent.change(search, { target: { value: "" } });
		await choose("All projects", "PiWeb Dev");
		expect(screen.queryByRole("button", { name: /Ungrouped/ })).toBeNull();
		expect(screen.getByRole("button", { name: /PiWeb Dev/ })).toBeTruthy();
	});

	it("shows an empty state before anything is archived", async () => {
		sessions = [];
		renderSection();
		expect(await screen.findByText("No archived sessions yet")).toBeTruthy();
		expect((screen.getByRole("button", { name: "Delete all permanently" }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("reveals further rows in steps of fifty", async () => {
		sessions = Array.from({ length: 55 }, (_, index) => session(`/s/${index}.jsonl`, `Row ${index}`, PIWEB, new Date(Date.UTC(2026, 0, index + 1)).toISOString()));
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		await waitFor(() => expect(document.querySelectorAll("[data-session-path]").length).toBe(50));
		fireEvent.click(screen.getByRole("button", { name: "Show more" }));
		await waitFor(() => expect(document.querySelectorAll("[data-session-path]").length).toBe(55));
		expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
	}, 10_000);
});

describe("ArchiveSection actions", () => {
	it("asks before deleting one session and sends the raw path to deleteForever", async () => {
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		fireEvent.click(deleteButton("Alpha task"));

		const dialog = await screen.findByRole("alertdialog");
		expect(dialog.textContent).toContain("Permanently delete \"Alpha task\"?");
		expect(dialog.textContent).toContain("cannot be recovered");
		expect(posts).toHaveLength(0);

		fireEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
		await waitFor(() => expect(screen.queryByText("Alpha task")).toBeNull());
		expect(posts).toEqual([{ url: "/api/session-archive", body: { action: "deleteForever", path: "/s/a.jsonl" } }]);
		expect(screen.getByText("Permanently deleted 1 session")).toBeTruthy();
		expect(screen.getByText("Beta task")).toBeTruthy();
	});

	it("does nothing when the confirmation is cancelled", async () => {
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		fireEvent.click(deleteButton("Alpha task"));
		fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(posts).toHaveLength(0);
		expect(screen.getByText("Alpha task")).toBeTruthy();
	});

	it("deletes only the filtered results and names the exact count", async () => {
		renderSection();
		await screen.findByRole("button", { name: /PiWeb Dev/ });
		fireEvent.change(screen.getByRole("searchbox", { name: "Search archived sessions" }), { target: { value: "task" } });
		const filtered = screen.getByRole("button", { name: "Delete filtered results permanently…" });
		fireEvent.click(filtered);

		const dialog = await screen.findByRole("alertdialog");
		// Loose end 不含 "task"，gone 已移除被隐藏，所以是 2 个而不是 4 个。
		expect(dialog.textContent).toContain("Permanently delete 2 archived sessions?");
		fireEvent.click(within(dialog).getByRole("button", { name: "Delete permanently" }));
		await screen.findByText("Permanently deleted 2 sessions");
		expect(posts.map((post) => post.body.path).sort()).toEqual(["/s/a.jsonl", "/s/b.jsonl"]);
		// 没被搜到的 Loose end 没有被删：清掉搜索后它还留在未归类里（搜索期间不显示没有匹配的分组）。
		fireEvent.change(screen.getByRole("searchbox", { name: "Search archived sessions" }), { target: { value: "" } });
		expect((await screen.findByRole("button", { name: /Ungrouped/ })).textContent).toContain("1 session");
	});

	it("reports how many succeeded and how many failed when a batch partly fails", async () => {
		failing = ["/s/a.jsonl", "/s/b.jsonl"];
		renderSection();
		await screen.findByRole("button", { name: /PiWeb Dev/ });
		fireEvent.click(screen.getByRole("button", { name: "Delete all permanently" }));
		fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete permanently" }));

		// l 成功，a 与 b 被服务端拒绝（gone 已隐藏，不参与删除）。
		const summary = await screen.findByText("1 succeeded, 2 failed");
		expect(summary.getAttribute("role")).toBe("alert");
		// 失败的两条还留在列表里，成功的分组已经消失。
		expect(screen.getByRole("button", { name: /PiWeb Dev/ }).textContent).toContain("2 sessions");
		expect(screen.queryByRole("button", { name: /Ungrouped/ })).toBeNull();
	});

	it("runs one batch at a time: other actions wait until it finishes", async () => {
		let release!: () => void;
		deferred = new Promise<void>((resolve) => { release = resolve; });
		sessions = [session("/s/a.jsonl", "Alpha task", PIWEB, "2026-12-01T10:00:00.000Z"), session("/s/b.jsonl", "Beta task", PIWEB, "2026-12-02T10:00:00.000Z")];
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		fireEvent.click(deleteButton("Alpha task"));
		await confirmDelete();

		await waitFor(() => expect((screen.getByRole("button", { name: "Delete all permanently" }) as HTMLButtonElement).disabled).toBe(true));
		expect(screen.getByRole("status").textContent).toContain("Processing 0/1");
		// 批次进行中，别的删除入口都点不动。
		expect((deleteButton("Beta task") as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: "More actions" }) as HTMLButtonElement).disabled).toBe(true);
		expect(posts).toHaveLength(1);

		release();
		await screen.findByText("Permanently deleted 1 session");
		await waitFor(() => expect((screen.getByRole("button", { name: "Delete all permanently" }) as HTMLButtonElement).disabled).toBe(false));
	});

	it("unarchives from a group menu without asking and refreshes the list", async () => {
		renderSection();
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		fireEvent.click(screen.getAllByRole("button", { name: "More actions" })[0]);
		fireEvent.click(await screen.findByRole("button", { name: "Unarchive all" }));

		await screen.findByText("Unarchived 2 sessions");
		expect(posts.map((post) => [post.url, post.body.action, post.body.path])).toEqual([
			["/api/workspaces", "forgetSession", "/s/b.jsonl"],
			["/api/workspaces", "forgetSession", "/s/a.jsonl"],
		]);
		await waitFor(() => expect(screen.queryByText("Alpha task")).toBeNull());
	});

	it("opens an archived session directly when clicking its row title", async () => {
		const onOpenSession = vi.fn();
		renderSection(onOpenSession);
		fireEvent.click(await screen.findByRole("button", { name: /PiWeb Dev/ }));
		fireEvent.click(screen.getByRole("button", { name: "Beta task" }));
		expect(onOpenSession).toHaveBeenCalledExactlyOnceWith("/s/b.jsonl");
	});
});
