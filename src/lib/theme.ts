/**
 * 外观 = 素雪晴空（Frost & Sky）+ 北欧纸墨（Nord & Paper）+ 暮色微光（Dusk & Mist）
 *      + 亮暗模式三选一（light / dark / system，见 dsh ui-theme 的 theme-settings.ts）。
 * 两者独立持久化：配色 piweb.pebrelTheme，亮暗 piweb.theme。
 * 未保存或已下线的历史配色自动回落为素雪晴空（浅色）。
 */

export type PebrelTheme = 'frost-sky' | 'nord-paper' | 'dusk-mist';

/** dsh 的 THEME_PREFERENCES：浅色/深色/跟随系统 */
export type ThemeMode = 'light' | 'dark' | 'system';

export const PEBREL_THEME_IDS: PebrelTheme[] = ['frost-sky', 'nord-paper', 'dusk-mist'];

export const THEME_MODES: ThemeMode[] = ['light', 'dark', 'system'];

export const DEFAULT_PEBREL_THEME: PebrelTheme = 'frost-sky';
export const DEFAULT_THEME_MODE: ThemeMode = 'light';

const THEME_KEY = 'piweb.pebrelTheme';
const MODE_KEY = 'piweb.theme';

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

export function loadThemeMode(): ThemeMode {
	if (typeof window === 'undefined') return DEFAULT_THEME_MODE;
	try {
		const saved = localStorage.getItem(MODE_KEY);
		if (isThemeMode(saved)) return saved;
	} catch {
		/* ignore */
	}
	return DEFAULT_THEME_MODE;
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
	const fallbackDark = theme === 'dusk-mist' ? '#141a2e' : theme === 'frost-sky' ? '#0f1115' : '#2e3440';
	const fallbackLight = theme === 'frost-sky' ? '#ffffff' : '#fcfbf9';
	const color = computedBg || (isDark ? fallbackDark : fallbackLight);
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

export function applyPebrelTheme(theme: PebrelTheme = DEFAULT_PEBREL_THEME, mode?: ThemeMode): void {
	if (typeof window === 'undefined') return;
	const resolved: PebrelTheme = isPebrelTheme(theme) ? theme : DEFAULT_PEBREL_THEME;
	const effectiveMode = mode ?? loadThemeMode();
	document.documentElement.setAttribute('data-pebrel-theme', resolved);
	document.body?.setAttribute('data-pebrel-theme', resolved);
	applyLightDark(effectiveMode);
	syncThemeColorMeta(resolved, getEffectiveMode(effectiveMode) === 'dark');
	applyFontSize();
	clearRetiredFontPreferences();
	try {
		localStorage.setItem(THEME_KEY, resolved);
		localStorage.setItem(MODE_KEY, effectiveMode);
	} catch {
		/* ignore */
	}
}

/** 系统亮暗变化 / 跨标签同步时重放当前外观 */
export function syncPebrelTheme(): void {
	applyPebrelTheme(loadPebrelTheme(), loadThemeMode());
}
