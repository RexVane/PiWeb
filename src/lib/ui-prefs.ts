/**
 * 账号无关的本地界面偏好（localStorage 持久化，safeLocalStorage 兜底）：
 * 新建会话默认工作区、草稿保留、面板分隔线、思考默认展开、通知细项、Esc 停止确认、Git 差异布局。
 * 用 useSyncExternalStore 订阅，跨标签页同步；SSR 返回稳定的默认值快照。
 */
import { useSyncExternalStore } from "react";
import { safeLocalStorage } from "./browser-storage";
import type { PaneBorderStyle } from "./contracts/marketplace-settings";

export type DefaultNewSessionWorkspace = "last" | "no-workspace";
export type GitDiffLayout = "unified" | "split";

export interface UiPrefs {
	defaultNewSessionWorkspace: DefaultNewSessionWorkspace;
	draftPersist: boolean;
	paneBorderStyle: PaneBorderStyle;
	thinkingDefaultExpanded: boolean;
	notifyOnComplete: boolean;
	notifyOnNeedsInput: boolean;
	notifySound: boolean;
	escConfirmStop: boolean;
	gitDiffLayout: GitDiffLayout;
}

export const UI_PREFS_STORAGE_KEY = "piweb.uiPrefs.v1";
export const UI_PREFS_CHANGED_EVENT = "piweb:ui-prefs-changed";
export const PANE_BORDER_ATTRIBUTE = "data-pw-border-style";

export const DEFAULT_UI_PREFS: UiPrefs = {
	defaultNewSessionWorkspace: "last",
	draftPersist: true,
	paneBorderStyle: "standard",
	thinkingDefaultExpanded: false,
	notifyOnComplete: true,
	notifyOnNeedsInput: true,
	notifySound: false,
	escConfirmStop: false,
	gitDiffLayout: "unified",
};

const PANE_BORDER_STYLES: readonly PaneBorderStyle[] = ["soft", "standard", "sharp"];
const BOOLEAN_KEYS = [
	"draftPersist",
	"thinkingDefaultExpanded",
	"notifyOnComplete",
	"notifyOnNeedsInput",
	"notifySound",
	"escConfirmStop",
] as const;

let cachedRaw: string | null | undefined;
let cachedPrefs: UiPrefs = DEFAULT_UI_PREFS;
const listeners = new Set<() => void>();

export function isPaneBorderStyle(value: unknown): value is PaneBorderStyle {
	return typeof value === "string" && (PANE_BORDER_STYLES as readonly string[]).includes(value);
}

function parseUiPrefs(raw: string | null): UiPrefs {
	const prefs: UiPrefs = { ...DEFAULT_UI_PREFS };
	if (!raw) return prefs;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return prefs;
		const source = parsed as Record<string, unknown>;
		if (source.defaultNewSessionWorkspace === "last" || source.defaultNewSessionWorkspace === "no-workspace") {
			prefs.defaultNewSessionWorkspace = source.defaultNewSessionWorkspace;
		}
		if (isPaneBorderStyle(source.paneBorderStyle)) prefs.paneBorderStyle = source.paneBorderStyle;
		if (source.gitDiffLayout === "unified" || source.gitDiffLayout === "split") prefs.gitDiffLayout = source.gitDiffLayout;
		for (const key of BOOLEAN_KEYS) {
			if (typeof source[key] === "boolean") prefs[key] = source[key];
		}
	} catch {
		/* 损坏的 JSON 回落默认值 */
	}
	return prefs;
}

/** 读取当前界面偏好（带缓存，同一份存储内容返回同一个对象引用，供 useSyncExternalStore 使用）。 */
export function getUiPrefs(): UiPrefs {
	let raw: string | null = null;
	try {
		raw = safeLocalStorage.getItem(UI_PREFS_STORAGE_KEY);
	} catch {
		raw = null;
	}
	if (raw !== cachedRaw) {
		cachedRaw = raw;
		cachedPrefs = parseUiPrefs(raw);
	}
	return cachedPrefs;
}

/** 立即把面板分隔线强度写到 <html data-pw-border-style="...">。 */
export function applyPaneBorderStyle(style: PaneBorderStyle = getUiPrefs().paneBorderStyle): PaneBorderStyle {
	const resolved: PaneBorderStyle = isPaneBorderStyle(style) ? style : DEFAULT_UI_PREFS.paneBorderStyle;
	if (typeof document !== "undefined") {
		document.documentElement.setAttribute(PANE_BORDER_ATTRIBUTE, resolved);
	}
	return resolved;
}

function emit(): void {
	for (const listener of [...listeners]) listener();
}

/** 更新单个偏好并持久化；paneBorderStyle 会立即应用到 documentElement。 */
export function updateUiPref<K extends keyof UiPrefs>(key: K, value: UiPrefs[K]): UiPrefs {
	const current = getUiPrefs();
	const serialized = JSON.stringify({ ...current, [key]: value });
	const next = parseUiPrefs(serialized);
	cachedRaw = serialized;
	cachedPrefs = next;
	try {
		safeLocalStorage.setItem(UI_PREFS_STORAGE_KEY, serialized);
	} catch {
		/* 存储被阻止时保留内存缓存 */
	}
	if (key === "paneBorderStyle") applyPaneBorderStyle(next.paneBorderStyle);
	emit();
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent(UI_PREFS_CHANGED_EVENT, { detail: { key, value: next[key] } }));
	}
	return next;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	if (typeof window !== "undefined") window.addEventListener("storage", listener);
	return () => {
		listeners.delete(listener);
		if (typeof window !== "undefined") window.removeEventListener("storage", listener);
	};
}

/** React 订阅钩子：返回当前界面偏好，变更时触发重渲染。 */
export function useUiPrefs(): UiPrefs {
	return useSyncExternalStore(subscribe, getUiPrefs, () => DEFAULT_UI_PREFS);
}

// 模块加载时把已保存的分隔线强度应用到文档根（浏览器环境；SSR 跳过）。
if (typeof document !== "undefined") {
	applyPaneBorderStyle();
}
