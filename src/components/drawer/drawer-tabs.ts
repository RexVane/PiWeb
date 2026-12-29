/**
 * 右侧抽屉动态标签页的纯逻辑（零 React DOM 依赖，便于单测）：
 * - 文件与停靠看板从顶栏进入，其他工具从抽屉首页进入。
 * - 标签按打开顺序追加、不重复，关闭活动页自动选邻居，关最后一页回到 home；
 * - 按 sessionPath（无会话时退回 cwd）隔离持久化，限制单作用域标签数与作用域总数；
 * - 终端标签的标题与绿色运行圆点来自真实终端 store 数据。
 */
import { isTerminalOngoing } from "@/lib/session-island";
import type { TerminalInfo } from "@/lib/terminal-types";

export const DRAWER_TAB_IDS = ["project", "board", "import", "terminal", "git", "artifacts"] as const;
export type DrawerTabId = (typeof DRAWER_TAB_IDS)[number];
export type DrawerHomeTool = Exclude<DrawerTabId, "project" | "board">;

/** home 是工具卡片首页，其余视图是工具标签。 */
export type DrawerSectionValue = "home" | DrawerTabId;

export const DRAWER_TABS_STORAGE_KEY = "piweb.drawerTabs.v1";
/** 每个工具在同一作用域内最多打开一次。 */
export const MAX_DRAWER_TABS = DRAWER_TAB_IDS.length;
/** 持久化里最多保留的作用域数量（超出时淘汰最久未写入的作用域）。 */
export const MAX_DRAWER_TAB_SCOPES = 20;

export function isDrawerTabId(value: unknown): value is DrawerTabId {
	return typeof value === "string" && (DRAWER_TAB_IDS as readonly string[]).includes(value);
}

/** 作用域键：优先当前会话路径，没有会话时退回工作区 cwd（按 sessionPath / cwd 隔离标签列表）。 */
export function drawerTabScopeKey(sessionPath?: string | null, cwd?: string | null): string {
	const session = typeof sessionPath === "string" ? sessionPath.trim() : "";
	if (session) return `session:${session}`;
	const dir = typeof cwd === "string" ? cwd.trim() : "";
	return dir ? `workspace:${dir}` : "";
}

/** 规范化标签列表：过滤非工具项、去重（保留首次出现顺序）、限制数量。 */
export function normalizeDrawerTabs(value: unknown): DrawerTabId[] {
	const out: DrawerTabId[] = [];
	if (!Array.isArray(value)) return out;
	for (const item of value) {
		if (!isDrawerTabId(item) || out.includes(item)) continue;
		if (out.length >= MAX_DRAWER_TABS) break;
		out.push(item);
	}
	return out;
}

/** 追加一个标签（已存在则原样返回，不重复插入）。 */
export function addDrawerTab(tabs: readonly DrawerTabId[], id: DrawerTabId): DrawerTabId[] {
	if (tabs.includes(id)) return tabs as DrawerTabId[];
	const next = [...tabs, id];
	return next.length > MAX_DRAWER_TABS ? next.slice(next.length - MAX_DRAWER_TABS) : next;
}

export function removeDrawerTab(tabs: readonly DrawerTabId[], id: DrawerTabId): DrawerTabId[] {
	return tabs.filter((item) => item !== id);
}

/**
 * 关闭标签后应切到的视图：
 * - 关闭的是非活动页：当前视图保持不变；
 * - 关闭的是活动页：优先选它右侧的邻居，没有则选左侧邻居；
 * - 关掉最后一页：回到 home（工具卡片首页）。
 */
export function nextSectionAfterClosingTab(
	tabs: readonly DrawerTabId[],
	closedId: DrawerTabId,
	activeSection: DrawerSectionValue,
): DrawerSectionValue {
	if (activeSection !== closedId) return activeSection;
	const index = tabs.indexOf(closedId);
	const remaining = tabs.filter((id) => id !== closedId);
	if (remaining.length === 0) return "home";
	if (index >= 0) {
		for (let i = index + 1; i < tabs.length; i += 1) {
			const id = tabs[i]!;
			if (id !== closedId) return id;
		}
		for (let i = index - 1; i >= 0; i -= 1) {
			const id = tabs[i]!;
			if (id !== closedId) return id;
		}
	}
	return remaining[remaining.length - 1] ?? "home";
}

export type DrawerTabStore = Record<string, DrawerTabId[]>;

function pruneScopes(store: DrawerTabStore): DrawerTabStore {
	const keys = Object.keys(store);
	if (keys.length <= MAX_DRAWER_TAB_SCOPES) return store;
	const out: DrawerTabStore = {};
	for (const key of keys.slice(keys.length - MAX_DRAWER_TAB_SCOPES)) out[key] = store[key]!;
	return out;
}

/** 解析持久化的作用域 → 标签列表映射；损坏 JSON / 非对象 / 非法项一律安全降级。 */
export function parseDrawerTabStore(raw: string | null | undefined): DrawerTabStore {
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: DrawerTabStore = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (!key) continue;
			const tabs = normalizeDrawerTabs(value);
			if (tabs.length > 0) out[key] = tabs;
		}
		return pruneScopes(out);
	} catch {
		return {};
	}
}

/** 读取某个作用域已打开的标签。 */
export function readScopeTabsFromStore(store: DrawerTabStore, scopeKey: string): DrawerTabId[] {
	if (!scopeKey) return [];
	return [...(store[scopeKey] ?? [])];
}

/** 写入某个作用域的标签（空列表则移除该作用域；重新插入使其成为最近使用；限制作用域总数）。 */
export function writeScopeTabs(store: DrawerTabStore, scopeKey: string, tabs: readonly DrawerTabId[]): DrawerTabStore {
	const next: DrawerTabStore = { ...store };
	if (scopeKey) delete next[scopeKey];
	const normalized = normalizeDrawerTabs(tabs);
	if (scopeKey && normalized.length > 0) next[scopeKey] = normalized;
	return pruneScopes(next);
}

export interface TerminalTabMeta {
	/** 标签文案：优先当前真实终端标题，其次通用「终端」。 */
	label: string;
	/** 当前作用域存在运行中的真实终端时为 true（显示绿色小圆点）。 */
	running: boolean;
	terminalId: string | null;
}

/** 从当前作用域的真实终端列表推导终端标签的标题与运行圆点。 */
export function terminalTabMeta(
	terminals: readonly TerminalInfo[],
	activeId: string | undefined,
	fallbackLabel: string,
): TerminalTabMeta {
	const active = terminals.find((item) => item.id === activeId) ?? terminals[0] ?? null;
	const title = active && typeof active.title === "string" ? active.title.trim() : "";
	return {
		label: title || fallbackLabel,
		running: terminals.some(isTerminalOngoing),
		terminalId: active?.id ?? null,
	};
}
