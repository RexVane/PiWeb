import { describe, expect, it } from "vitest";
import {
	DRAWER_TABS_STORAGE_KEY,
	DRAWER_TAB_IDS,
	MAX_DRAWER_TABS,
	MAX_DRAWER_TAB_SCOPES,
	addDrawerTab,
	drawerTabScopeKey,
	isDrawerTabId,
	nextSectionAfterClosingTab,
	normalizeDrawerTabs,
	parseDrawerTabStore,
	readScopeTabsFromStore,
	removeDrawerTab,
	terminalTabMeta,
	writeScopeTabs,
	type DrawerTabId,
	type DrawerTabStore,
} from "@/components/drawer/drawer-tabs";
import type { TerminalInfo } from "@/lib/terminal-types";

function makeTerminal(overrides: Partial<TerminalInfo> & { id: string }): TerminalInfo {
	return {
		sessionPath: "/s/a.jsonl",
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

describe("drawer tab identity and scope", () => {
	it("defines the six tool tabs (including artifacts) in canonical order", () => {
		expect(DRAWER_TAB_IDS).toEqual(["project", "board", "import", "terminal", "git", "artifacts"]);
		expect(MAX_DRAWER_TABS).toBe(6);
		expect(isDrawerTabId("project")).toBe(true);
		expect(isDrawerTabId("git")).toBe(true);
		expect(isDrawerTabId("home")).toBe(false);
		expect(isDrawerTabId("overview")).toBe(false);
		expect(isDrawerTabId(42)).toBe(false);
	});

	it("isolates tabs by sessionPath first, then falls back to cwd", () => {
		expect(drawerTabScopeKey("/sessions/a.jsonl", "/w")).toBe("session:/sessions/a.jsonl");
		expect(drawerTabScopeKey("  /sessions/a.jsonl  ", "/w")).toBe("session:/sessions/a.jsonl");
		expect(drawerTabScopeKey("", "/proj/demo")).toBe("workspace:/proj/demo");
		expect(drawerTabScopeKey(undefined, "  /proj/demo ")).toBe("workspace:/proj/demo");
		expect(drawerTabScopeKey("", "")).toBe("");
		expect(drawerTabScopeKey(null, null)).toBe("");
		// 会话路径与工作区路径即使文本相同也不会撞键
		expect(drawerTabScopeKey("/x", null)).not.toBe(drawerTabScopeKey(null, "/x"));
	});
});

describe("drawer tab list operations", () => {
	it("normalizes corrupted lists: filters invalid items, dedupes and caps the count", () => {
		expect(normalizeDrawerTabs(null)).toEqual([]);
		expect(normalizeDrawerTabs("project")).toEqual([]);
		expect(normalizeDrawerTabs({ 0: "project" })).toEqual([]);
		expect(normalizeDrawerTabs(["import", "import", "bogus", "home", 42, null, "project"])).toEqual(["import", "project"]);
		expect(normalizeDrawerTabs(["project", "board", "import", "terminal", "git"])).toEqual(["project", "board", "import", "terminal", "git"]);
		expect(normalizeDrawerTabs(["project", "board", "import", "terminal", "git", "git"])).toEqual(["project", "board", "import", "terminal", "git"]);
		expect(normalizeDrawerTabs(["project", "board", "import", "terminal", "git", "artifacts", "project"])).toHaveLength(MAX_DRAWER_TABS);
		expect(normalizeDrawerTabs(["project", "board", "import", "terminal", "git", "project"])).toEqual(["project", "board", "import", "terminal", "git"]);
	});

	it("appends new tabs in open order without duplicating existing ones", () => {
		const empty: DrawerTabId[] = [];
		const one = addDrawerTab(empty, "terminal");
		expect(one).toEqual(["terminal"]);
		const two = addDrawerTab(one, "import");
		expect(two).toEqual(["terminal", "import"]);
		// 已存在：原样返回（同一引用，便于调用方跳过无意义更新）
		expect(addDrawerTab(two, "terminal")).toBe(two);
		expect(addDrawerTab(two, "import")).toBe(two);
		const three = addDrawerTab(two, "git");
		expect(three).toEqual(["terminal", "import", "git"]);
		expect(addDrawerTab(three, "git")).toBe(three);
		expect(removeDrawerTab(three, "git")).toEqual(["terminal", "import"]);
		expect(removeDrawerTab(two, "terminal")).toEqual(["import"]);
		expect(removeDrawerTab(two, "board")).toEqual(["terminal", "import"]);
	});

	it("decides the next view after closing a tab", () => {
		const tabs = ["project", "import", "terminal"] as const;
		// 关闭非活动页：当前视图不变
		expect(nextSectionAfterClosingTab(tabs, "project", "terminal")).toBe("terminal");
		expect(nextSectionAfterClosingTab(tabs, "import", "terminal")).toBe("terminal");
		// 关闭活动页：优先右侧邻居
		expect(nextSectionAfterClosingTab(tabs, "import", "import")).toBe("terminal");
		expect(nextSectionAfterClosingTab(tabs, "project", "project")).toBe("import");
		// 关闭最右活动页：回退到左侧邻居
		expect(nextSectionAfterClosingTab(tabs, "terminal", "terminal")).toBe("import");
		// 关闭最后一个标签：回 home
		expect(nextSectionAfterClosingTab(["terminal"], "terminal", "terminal")).toBe("home");
		expect(nextSectionAfterClosingTab([], "terminal", "terminal")).toBe("home");
		// 非活动页且不在列表里也不改变当前视图
		expect(nextSectionAfterClosingTab(tabs, "board", "import")).toBe("import");
		// git 标签关闭后同样按邻居 / 回 home 规则
		expect(nextSectionAfterClosingTab(["terminal", "git"], "git", "git")).toBe("terminal");
		expect(nextSectionAfterClosingTab(["git"], "git", "git")).toBe("home");
	});
});

describe("drawer tab persistence", () => {
	it("parses persisted scope map safely and drops invalid or empty entries", () => {
		expect(parseDrawerTabStore(null)).toEqual({});
		expect(parseDrawerTabStore("not json")).toEqual({});
		expect(parseDrawerTabStore("[]")).toEqual({});
		expect(parseDrawerTabStore("42")).toEqual({});
		expect(
			parseDrawerTabStore(
				JSON.stringify({
					"session:/a.jsonl": ["terminal", "terminal", "bogus", "project", "git"],
					"session:/b.jsonl": [],
					"session:/c.jsonl": "project",
					"": ["import"],
				}),
			),
		).toEqual({ "session:/a.jsonl": ["terminal", "project", "git"] });
	});

	it("writes per-scope tabs, keeps most-recent order and caps stored scopes", () => {
		let store: DrawerTabStore = {};
		store = writeScopeTabs(store, "session:/a", ["project", "terminal"]);
		store = writeScopeTabs(store, "session:/b", ["import"]);
		expect(readScopeTabsFromStore(store, "session:/a")).toEqual(["project", "terminal"]);
		expect(readScopeTabsFromStore(store, "session:/missing")).toEqual([]);
		expect(readScopeTabsFromStore(store, "")).toEqual([]);
		// 重新写入已有作用域会移到末尾（最近使用）
		store = writeScopeTabs(store, "session:/a", ["project", "terminal", "project"]);
		expect(Object.keys(store)).toEqual(["session:/b", "session:/a"]);
		expect(store["session:/a"]).toEqual(["project", "terminal"]);
		// 空列表会移除该作用域
		store = writeScopeTabs(store, "session:/a", []);
		expect(store).toEqual({ "session:/b": ["import"] });
		// 空作用域键不落盘
		expect(writeScopeTabs({}, "", ["project"])).toEqual({});
		// 超出作用域上限时只保留最近写入的 MAX_DRAWER_TAB_SCOPES 个
		for (let i = 0; i < MAX_DRAWER_TAB_SCOPES + 5; i += 1) {
			store = writeScopeTabs(store, `session:/s${i}`, ["board"]);
		}
		const keys = Object.keys(store);
		expect(keys).toHaveLength(MAX_DRAWER_TAB_SCOPES);
		expect(keys[keys.length - 1]).toBe(`session:/s${MAX_DRAWER_TAB_SCOPES + 4}`);
		expect(store["session:/b"]).toBeUndefined();
	});

	it("reads scope tabs from a freshly parsed store without sharing array references", () => {
		const raw = JSON.stringify({ "workspace:/w": ["project", "import"] });
		const store = parseDrawerTabStore(raw);
		const tabs = readScopeTabsFromStore(store, "workspace:/w");
		expect(tabs).toEqual(["project", "import"]);
		tabs.push("terminal");
		expect(store["workspace:/w"]).toEqual(["project", "import"]);
		expect(DRAWER_TABS_STORAGE_KEY).toBe("piweb.drawerTabs.v1");
	});
});

describe("terminal tab metadata", () => {
	it("prefers the active real terminal title and falls back to the generic label", () => {
		const terminals = [
			makeTerminal({ id: "t1", title: "dev server", state: "running" }),
			makeTerminal({ id: "t2", title: "build", state: "exited", exitCode: 0 }),
		];
		expect(terminalTabMeta(terminals, "t1", "终端")).toEqual({ label: "dev server", running: true, terminalId: "t1" });
		expect(terminalTabMeta(terminals, "t2", "终端")).toEqual({ label: "build", running: true, terminalId: "t2" });
		// 无 activeId 时取第一个终端
		expect(terminalTabMeta(terminals, undefined, "Terminal")).toEqual({ label: "dev server", running: true, terminalId: "t1" });
		// 标题为空 / 空白时回落通用名称
		expect(terminalTabMeta([makeTerminal({ id: "t3", title: "   ", state: "starting" })], "t3", "终端")).toEqual({
			label: "终端",
			running: true,
			terminalId: "t3",
		});
	});

	it("shows the running dot only for real ongoing terminals and uses the generic label when none exist", () => {
		const exited = [makeTerminal({ id: "t1", title: "build", state: "exited", exitCode: 0 })];
		expect(terminalTabMeta(exited, "t1", "终端")).toEqual({ label: "build", running: false, terminalId: "t1" });
		const failed = [makeTerminal({ id: "t2", title: "", state: "failed", error: "boom" })];
		expect(terminalTabMeta(failed, "t2", "终端")).toEqual({ label: "终端", running: false, terminalId: "t2" });
		expect(terminalTabMeta([], undefined, "终端")).toEqual({ label: "终端", running: false, terminalId: null });
	});
});
