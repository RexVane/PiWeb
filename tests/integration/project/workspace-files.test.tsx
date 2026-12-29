// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectPanel } from "@/components/ProjectPanel";
import { useGrowth } from "@/hooks/useGrowth";
import type { GrowthRound } from "@/lib/types";

const rounds: GrowthRound[] = [{
	commit: "a".repeat(40), tree: "b".repeat(40), parentTree: "c".repeat(40), parent: null,
	kind: "round", title: "Old version", status: "done", session: "one", ts: 0, promptIds: [],
	changes: [{ path: "deleted.md", status: "D" }, { path: "current.txt", status: "M" }],
	stats: { added: 0, modified: 1, deleted: 1, renamed: 0, add: 3, del: 2 },
}];
const open = vi.fn(), reference = vi.fn(), editor = vi.fn();
function Panel({ cwd = "/work", active = true, hasSession = true }) {
	const [history, setHistory] = useState(false);
	const growth = useGrowth({ cwd, sessionPath: hasSession ? "/one.jsonl" : null, liveRounds: rounds, active: history, connected: true });
	return <ProjectPanel active={active} historyOpen={history} onHistoryChange={setHistory} cwd={cwd} workspaceName={cwd}
		growth={growth} hasSession={hasSession} onOpenFile={open} onReference={reference} onOpenEditor={editor} onClose={vi.fn()} onError={vi.fn()} />;
}

const response = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) }) as Response;
const requests: URL[] = [];
let nested: string;
const api = vi.fn(async (url: string) => {
	const u = new URL(url, "http://localhost");
	requests.push(u);
	const q = u.searchParams;
	if (u.pathname === "/api/growth") {
		if (q.has("consent")) return response({ consent: true });
		if (q.has("list")) return response({ files: [{ path: "old.txt", size: 1 }] });
		return response({ rounds, available: true });
	}
	if (q.has("index")) return response({ files: ["src/deep/guide.ts", "deleted.md"], source: "git", truncated: false });
	if (q.get("path") === "src") return response({ entries: [{ kind: "file", name: nested }], nextOffset: null });
	return response({ entries: [{ kind: "dir", name: ".git" }, { kind: "dir", name: "src" }, { kind: "file", name: "current.txt" }], nextOffset: null });
});
beforeEach(() => {
	localStorage.clear(); nested = "one.ts"; requests.length = 0;
	vi.stubGlobal("fetch", api);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("opens the current disk tree without change controls, diff data or recorded deletions", async () => {
	render(<Panel />);
	const row = await screen.findByTitle("current.txt");
	expect(requests).toHaveLength(1);
	expect(requests[0].pathname).toBe("/api/files");
	expect(requests[0].searchParams.get("namesOnly")).toBe("1");
	expect(screen.queryByText(/记录项目变更|本轮|只看改动|本会话累计|deleted.md|\.git\//)).toBeNull();
	expect(screen.queryByTestId("growth-timeline")).toBeNull();
	expect(row.hasAttribute("data-lazy")).toBe(false);
	expect(row.querySelector(".pw-tree-badge")).toBeNull();
	fireEvent.click(within(row).getByTitle("引用到输入框"));
	fireEvent.click(within(row).getByTitle("在编辑器中打开"));
	expect(reference).toHaveBeenCalledWith("current.txt");
	expect(editor).toHaveBeenCalledWith("current.txt");
	expect(open).not.toHaveBeenCalled();
	fireEvent.click(row);
	expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: "current.txt", lazy: true }));
	fireEvent.click(screen.getByRole("button", { name: "会话历史" }));
	await screen.findByTestId("growth-timeline");
	await waitFor(() => expect(requests.some((url) => url.searchParams.has("list"))).toBe(true));
	expect(screen.getByText("记录项目变更")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "返回文件" }));
	await screen.findByTitle("current.txt");
	expect(screen.queryByTestId("growth-timeline")).toBeNull();
});

it("expands folders with the keyboard and refreshes their live contents without reading history", async () => {
	render(<Panel hasSession={false} />);
	await screen.findByTitle("src/");
	expect(screen.queryByRole("button", { name: "会话历史" })).toBeNull();
	const tree = screen.getByRole("tree");
	fireEvent.keyDown(tree, { key: "Home" });
	fireEvent.keyDown(tree, { key: "ArrowRight" });
	await screen.findByTitle("src/one.ts");
	nested = "two.ts";
	fireEvent.click(screen.getByRole("button", { name: "刷新" }));
	await screen.findByTitle("src/two.ts");
	expect(screen.queryByTitle("src/one.ts")).toBeNull();
	expect(requests.map((url) => url.searchParams.get("path"))).toEqual(["", "src", "", "src"]);
});

it("indexes unopened folders on demand and reuses results while typing", async () => {
	render(<Panel cwd="/search" />);
	await screen.findByTitle("src/");
	const input = screen.getByRole("textbox", { name: "搜索文件" });
	fireEvent.change(input, { target: { value: "guide" } });
	await screen.findByTitle("src/deep/guide.ts");
	fireEvent.change(input, { target: { value: "deep/guide" } });
	fireEvent.click(await screen.findByTitle("src/deep/guide.ts"));
	expect(open).toHaveBeenCalledWith(expect.objectContaining({ path: "src/deep/guide.ts", lazy: true }));
	fireEvent.change(input, { target: { value: "deleted" } });
	await screen.findByText("没有匹配的文件");
	expect(requests.filter((u) => u.searchParams.has("index"))).toHaveLength(1);
	fireEvent.keyDown(input, { key: "Escape" });
	await screen.findByTitle("current.txt");
	expect(screen.queryByTitle("src/deep/guide.ts")).toBeNull();
});

it("suspends hidden tabs and ignores old workspace responses", async () => {
	const view = render(<Panel active={false} />);
	expect(api).not.toHaveBeenCalled();
	let resolve!: (value: Response) => void;
	api.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
	view.rerender(<Panel active />);
	view.rerender(<Panel active cwd="/other" />);
	await screen.findByTitle("current.txt");
	await act(async () => resolve(response({ entries: [{ kind: "file", name: "obsolete.ts" }], nextOffset: null })));
	expect(screen.queryByTitle("obsolete.ts")).toBeNull();
	expect(screen.getByTitle("current.txt")).toBeTruthy();
});
