/**
 * 外观 = 素雪晴空（Frost & Sky）+ 北欧纸墨（Nord & Paper）+ 暮色微光（Dusk & Mist）
 *      + 墨曜（Ink Fox，Kettu 视觉令牌，默认深色）
 *      + 亮暗模式三选一（light / dark / system，见 dsh ui-theme 的 theme-settings.ts）。
 * 两者独立持久化：配色 piweb.pebrelTheme，亮暗 piweb.theme。
 * 未保存或已下线的历史配色自动回落为素雪晴空（浅色）。
 * 墨曜样式只在 src/styles/ink-fox-theme.css 维护一份，由 src/app/layout.tsx 在 globals.css 之后导入；
 * 首屏内联脚本与本模块共用 ink-fox-css.ts 的外观白名单、默认亮暗与 theme-color 回落色。
 */

import {
	THEME_BOOT_DEFAULT_MODES,
	THEME_BOOT_IDS,
	THEME_COLOR_FALLBACKS,
	type BootThemeId,
} from './ink-fox-css';

export type PebrelTheme = BootThemeId;

/** dsh 的 THEME_PREFERENCES：浅色/深色/跟随系统 */
export type ThemeMode = 'light' | 'dark' | 'system';

/** 与首屏引导脚本共用同一份外观 id 白名单（含墨曜） */
export const PEBREL_THEME_IDS: PebrelTheme[] = [...THEME_BOOT_IDS];

export const THEME_MODES: ThemeMode[] = ['light', 'dark', 'system'];

export const DEFAULT_PEBREL_THEME: PebrelTheme = 'frost-sky';
export const DEFAULT_THEME_MODE: ThemeMode = 'light';

/** 各外观首次选择时的默认亮暗模式：素雪晴空默认浅色，其余（含墨曜）默认深色。 */
export const PEBREL_THEME_DEFAULT_MODES: Readonly<Record<PebrelTheme, ThemeMode>> = THEME_BOOT_DEFAULT_MODES;

const THEME_KEY = 'piweb.pebrelTheme';
const MODE_KEY = 'piweb.theme';
const THEME_MODES_KEY = 'piweb.pebrelThemeModes';
/** 旧版墨曜兜底影子键：已由 layout.tsx 首屏脚本直接识别 ink-fox 取代，启动时顺手清掉残留 */
const LEGACY_INK_FOX_SHADOW_KEY = 'piweb.inkFoxPreferred';

export function defaultThemeModeFor(theme: PebrelTheme): ThemeMode {
	return PEBREL_THEME_DEFAULT_MODES[theme] ?? DEFAULT_THEME_MODE;
}

export function isPebrelTheme(value: string | null): value is PebrelTheme {
	return !!value && (PEBREL_THEME_IDS as string[]).includes(value);
}

export function isThemeMode(value: string | null): value is ThemeMode {
	return !!value && (THEME_MODES as string[]).includes(value);
}

export function loadPebrelTheme(): PebrelTheme {
	if (typeof window === 'undefined') return DEFAULT_PEBREL_THEME;
	try {
		const saved = localStorage.getItem(THEME_KEY);
		if (isPebrelTheme(saved)) return saved;
	} catch {
		/* ignore */
	}
	return DEFAULT_PEBREL_THEME;
}

export function loadThemeMode(theme?: PebrelTheme): ThemeMode {
	const fallback = defaultThemeModeFor(theme ?? loadPebrelTheme());
	if (typeof window === 'undefined') return fallback;
	try {
		const saved = localStorage.getItem(MODE_KEY);
		if (isThemeMode(saved)) return saved;
	} catch {
		/* ignore */
	}
	return fallback;
}

function loadThemeModeMap(): Partial<Record<PebrelTheme, ThemeMode>> {
	if (typeof window === 'undefined') return {};
	try {
		const raw = localStorage.getItem(THEME_MODES_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const result: Partial<Record<PebrelTheme, ThemeMode>> = {};
		for (const id of PEBREL_THEME_IDS) {
			const candidate = (parsed as Record<string, unknown>)[id];
			if (typeof candidate === 'string' && isThemeMode(candidate)) result[id] = candidate;
		}
		return result;
	} catch {
		return {};
	}
}

function saveThemeModeMap(map: Partial<Record<PebrelTheme, ThemeMode>>): void {
	if (typeof window === 'undefined') return;
	try {
		localStorage.setItem(THEME_MODES_KEY, JSON.stringify(map));
	} catch {
		/* ignore */
	}
}

/**
 * 切换外观：首次选到某外观时应用该外观的默认亮暗（素雪晴空→浅色，北欧纸墨/暮色微光/墨曜→深色）；
 * 用户手动改过亮暗或再次切回该外观时保留用户选择，不再覆盖。
 */
export function selectPebrelTheme(
	nextTheme: PebrelTheme,
	currentTheme?: PebrelTheme,
	currentMode?: ThemeMode,
): { theme: PebrelTheme; mode: ThemeMode } {
	const resolvedNext: PebrelTheme = isPebrelTheme(nextTheme) ? nextTheme : DEFAULT_PEBREL_THEME;
	const resolvedCurrent: PebrelTheme = currentTheme && isPebrelTheme(currentTheme) ? currentTheme : loadPebrelTheme();
	const map = loadThemeModeMap();
	if (!map[resolvedCurrent]) {
		map[resolvedCurrent] = currentMode && isThemeMode(currentMode) ? currentMode : loadThemeMode(resolvedCurrent);
	}
	const nextMode: ThemeMode = map[resolvedNext] ?? defaultThemeModeFor(resolvedNext);
	map[resolvedNext] = nextMode;
	saveThemeModeMap(map);
	applyPebrelTheme(resolvedNext, nextMode);
	return { theme: resolvedNext, mode: nextMode };
}

/** 用户手动切换亮暗模式：同时记在当前外观名下，后续再切外观也不会把此修改重置。 */
export function selectThemeMode(currentTheme: PebrelTheme, nextMode: ThemeMode): ThemeMode {
	const resolvedTheme: PebrelTheme = isPebrelTheme(currentTheme) ? currentTheme : loadPebrelTheme();
	const resolvedMode: ThemeMode = isThemeMode(nextMode) ? nextMode : defaultThemeModeFor(resolvedTheme);
	const map = loadThemeModeMap();
	map[resolvedTheme] = resolvedMode;
	saveThemeModeMap(map);
	applyPebrelTheme(resolvedTheme, resolvedMode);
	return resolvedMode;
}

/** 亮暗模式解析为实际值：system 跟随系统媒体查询（dsh getEffectiveTheme 语义） */
export function getEffectiveMode(mode: ThemeMode): 'light' | 'dark' {
	if (mode === 'system') {
		if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
		return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
	}
	return mode;
}

function applyLightDark(mode: ThemeMode): void {
	if (typeof window === 'undefined') return;
	const isDark = getEffectiveMode(mode) === 'dark';
	const root = document.documentElement;
	const body = document.body;
	if (isDark) {
		root.setAttribute('data-ds-dark-theme', '');
		root.removeAttribute('data-ds-light-theme');
		body?.setAttribute('data-ds-dark-theme', '');
		body?.removeAttribute('data-ds-light-theme');
	} else {
		root.removeAttribute('data-ds-dark-theme');
		root.setAttribute('data-ds-light-theme', '');
		body?.removeAttribute('data-ds-dark-theme');
		body?.setAttribute('data-ds-light-theme', '');
	}
	root.style.colorScheme = isDark ? 'dark' : 'light';
}

function applyFontSize(): void {
	try {
		// 界面字号：驱动 body/导航/标签等（--dsh-content-font-size + delta）
		const fs = localStorage.getItem('piweb.fontSize');
		if (fs) {
			const n = Math.max(12, Math.min(18, parseInt(fs, 10) || 14));
			document.documentElement.style.setProperty('--dsh-content-font-size', `${n}px`);
			document.documentElement.style.setProperty('--dsh-content-font-delta', `${n - 14}px`);
		}
		// 对话字号：只作用于消息正文/用户气泡/输入框（.md 等），缺省回落界面字号
		const chatFs = localStorage.getItem('piweb.chatFontSize');
		if (chatFs) {
			const n = Math.max(12, Math.min(20, parseInt(chatFs, 10) || 14));
			document.documentElement.style.setProperty('--piweb-chat-font-size', `${n}px`);
		}
	} catch {
		/* ignore */
	}
}

/**
 * 字体族已不可配：界面固定系统无衬线，代码固定系统等宽（见 globals.css 的 --font-ui / --font-mono）。
 * 启动时清掉历史偏好与可能残留的内联覆盖——否则旧值与默认值不一致却已无入口可改。
 */
export function clearRetiredFontPreferences(): void {
	try {
		localStorage.removeItem('piweb.fontUi');
		localStorage.removeItem('piweb.fontMono');
		const root = document.documentElement;
		root.style.removeProperty('--font-ui');
		root.style.removeProperty('--font-mono');
	} catch {
		/* ignore */
	}
}

function syncThemeColorMeta(theme: PebrelTheme, isDark: boolean): void {
	if (typeof document === 'undefined' || !document.head) return;
	const computedBg =
		typeof getComputedStyle === 'function'
			? getComputedStyle(document.documentElement).getPropertyValue('--dsw-bg-base').trim()
			: '';
	const fallback = THEME_COLOR_FALLBACKS[theme] ?? THEME_COLOR_FALLBACKS[DEFAULT_PEBREL_THEME];
	const color = computedBg || (isDark ? fallback.dark : fallback.light);
	const metas = document.head.querySelectorAll('meta[name="theme-color"]');
	if (metas.length > 0) {
		metas.forEach((meta) => {
			meta.setAttribute('content', color);
		});
		return;
	}
	const meta = document.createElement('meta');
	meta.name = 'theme-color';
	meta.content = color;
	document.head.appendChild(meta);
}

export function applyPebrelTheme(
	theme: PebrelTheme = DEFAULT_PEBREL_THEME,
	mode?: ThemeMode,
	options?: { persist?: boolean },
): void {
	if (typeof window === 'undefined') return;
	const resolved: PebrelTheme = isPebrelTheme(theme) ? theme : DEFAULT_PEBREL_THEME;
	const effectiveMode = mode ?? loadThemeMode(resolved);
	document.documentElement.setAttribute('data-pebrel-theme', resolved);
	document.body?.setAttribute('data-pebrel-theme', resolved);
	applyLightDark(effectiveMode);
	syncThemeColorMeta(resolved, getEffectiveMode(effectiveMode) === 'dark');
	applyFontSize();
	clearRetiredFontPreferences();
	if (options?.persist === false) return;
	try {
		localStorage.setItem(THEME_KEY, resolved);
		localStorage.setItem(MODE_KEY, effectiveMode);
		localStorage.removeItem(LEGACY_INK_FOX_SHADOW_KEY);
	} catch {
		/* ignore */
	}
}

/** 系统亮暗变化 / 跨标签同步时重放当前外观（只读不回写，避免覆盖另一标签的配对写入） */
export function syncPebrelTheme(): void {
	const theme = loadPebrelTheme();
	applyPebrelTheme(theme, loadThemeMode(theme), { persist: false });
}
