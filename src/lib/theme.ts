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
import {
	TYPOGRAPHY_BOUNDS,
	TYPOGRAPHY_CHANGED_EVENT,
	TYPOGRAPHY_DEFAULTS,
	type TypographyPrefs,
} from './typography-contract';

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

const TYPOGRAPHY_KEY = 'piweb.typography';
const LEGACY_UI_SIZE_KEY = 'piweb.fontSize';
const LEGACY_PROSE_SIZE_KEY = 'piweb.chatFontSize';

const DEFAULT_UI_LATIN = 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial';
const DEFAULT_UI_CJK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei"';
const DEFAULT_UI_STACK = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
const DEFAULT_MONO_LATIN = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono"';
const DEFAULT_MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const CSS_GENERIC_FAMILIES = new Set([
	'serif',
	'sans-serif',
	'monospace',
	'cursive',
	'fantasy',
	'system-ui',
	'ui-sans-serif',
	'ui-serif',
	'ui-monospace',
	'ui-rounded',
]);

function clampTypographySize(value: unknown, bounds: { min: number; max: number }, fallback: number): number {
	const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
	if (!Number.isFinite(num)) return fallback;
	return Math.max(bounds.min, Math.min(bounds.max, Math.round(num)));
}

function sanitizeFontChoice(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const cleaned = value.replace(/["';{}\r\n\\]/g, '').trim();
	return cleaned.length > 0 ? cleaned : null;
}

function formatFontFamily(name: string): string {
	return CSS_GENERIC_FAMILIES.has(name.toLowerCase()) ? name : `"${name}"`;
}

function buildSansStack(font: string | null, cjk: string | null): string {
	if (!font && !cjk) return DEFAULT_UI_STACK;
	if (font && !cjk) return `${formatFontFamily(font)}, ${DEFAULT_UI_STACK}`;
	if (!font && cjk) return `${DEFAULT_UI_LATIN}, ${formatFontFamily(cjk)}, ${DEFAULT_UI_CJK}, system-ui, sans-serif`;
	return `${formatFontFamily(font!)}, ${formatFontFamily(cjk!)}, ${DEFAULT_UI_LATIN}, ${DEFAULT_UI_CJK}, system-ui, sans-serif`;
}

function buildMonoStack(font: string | null, cjk: string | null): string {
	if (!font && !cjk) return DEFAULT_MONO_STACK;
	if (font && !cjk) return `${formatFontFamily(font)}, ${DEFAULT_MONO_STACK}`;
	if (!font && cjk) return `${DEFAULT_MONO_LATIN}, ${formatFontFamily(cjk)}, monospace`;
	return `${formatFontFamily(font!)}, ${formatFontFamily(cjk!)}, ${DEFAULT_MONO_STACK}`;
}

function defaultTypographyBase(): TypographyPrefs {
	let uiSize: number = TYPOGRAPHY_DEFAULTS.uiSize;
	let proseSize: number = TYPOGRAPHY_DEFAULTS.proseSize;
	if (typeof window !== 'undefined') {
		try {
			uiSize = clampTypographySize(localStorage.getItem(LEGACY_UI_SIZE_KEY), TYPOGRAPHY_BOUNDS.uiSize, TYPOGRAPHY_DEFAULTS.uiSize);
			proseSize = clampTypographySize(localStorage.getItem(LEGACY_PROSE_SIZE_KEY), TYPOGRAPHY_BOUNDS.proseSize, TYPOGRAPHY_DEFAULTS.proseSize);
		} catch {
			/* ignore */
		}
	}
	return {
		uiFont: null,
		uiCjkFont: null,
		uiSize,
		proseFont: null,
		proseCjkFont: null,
		proseSize,
		codeFont: null,
		codeCjkFont: null,
		codeSize: TYPOGRAPHY_DEFAULTS.codeSize,
		terminalFont: null,
		terminalSize: TYPOGRAPHY_DEFAULTS.terminalSize,
		codeLigatures: false,
	};
}

function mergeTypographyPrefs(raw: Partial<TypographyPrefs>, base: TypographyPrefs): TypographyPrefs {
	return {
		uiFont: 'uiFont' in raw ? sanitizeFontChoice(raw.uiFont) : base.uiFont,
		uiCjkFont: 'uiCjkFont' in raw ? sanitizeFontChoice(raw.uiCjkFont) : base.uiCjkFont,
		uiSize: 'uiSize' in raw ? clampTypographySize(raw.uiSize, TYPOGRAPHY_BOUNDS.uiSize, base.uiSize) : base.uiSize,
		proseFont: 'proseFont' in raw ? sanitizeFontChoice(raw.proseFont) : base.proseFont,
		proseCjkFont: 'proseCjkFont' in raw ? sanitizeFontChoice(raw.proseCjkFont) : base.proseCjkFont,
		proseSize: 'proseSize' in raw ? clampTypographySize(raw.proseSize, TYPOGRAPHY_BOUNDS.proseSize, base.proseSize) : base.proseSize,
		codeFont: 'codeFont' in raw ? sanitizeFontChoice(raw.codeFont) : base.codeFont,
		codeCjkFont: 'codeCjkFont' in raw ? sanitizeFontChoice(raw.codeCjkFont) : base.codeCjkFont,
		codeSize: 'codeSize' in raw ? clampTypographySize(raw.codeSize, TYPOGRAPHY_BOUNDS.codeSize, base.codeSize) : base.codeSize,
		terminalFont: 'terminalFont' in raw ? sanitizeFontChoice(raw.terminalFont) : base.terminalFont,
		terminalSize: 'terminalSize' in raw ? clampTypographySize(raw.terminalSize, TYPOGRAPHY_BOUNDS.terminalSize, base.terminalSize) : base.terminalSize,
		codeLigatures: typeof raw.codeLigatures === 'boolean' ? raw.codeLigatures : base.codeLigatures,
	};
}

/**
 * 读取 4 级排版偏好；对未迁移的旧版仅存 piweb.fontSize / piweb.chatFontSize 的用户做平滑兼容，
 * 全新用户默认采用 UI 13px / Prose 15px / Code 12px / Terminal 13px。
 */
export function loadTypographyPrefs(): TypographyPrefs {
	const base = defaultTypographyBase();
	if (typeof window === 'undefined') return base;
	try {
		const raw = localStorage.getItem(TYPOGRAPHY_KEY);
		if (!raw) return base;
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base;
		return mergeTypographyPrefs(parsed as Partial<TypographyPrefs>, base);
	} catch {
		return base;
	}
}

/** 将 4 级排版偏好应用到 document.documentElement，并在交互变更时广播 piweb:typography-changed。 */
export function applyTypography(prefs?: Partial<TypographyPrefs>, options?: { notify?: boolean }): TypographyPrefs {
	const resolved = prefs ? mergeTypographyPrefs(prefs, loadTypographyPrefs()) : loadTypographyPrefs();
	if (typeof document !== 'undefined') {
		const root = document.documentElement;
		const codeStack = buildMonoStack(resolved.codeFont, resolved.codeCjkFont);
		const terminalStack = resolved.terminalFont ? buildMonoStack(resolved.terminalFont, resolved.codeCjkFont) : codeStack;
		root.style.setProperty('--dsh-content-font-size', `${resolved.uiSize}px`);
		root.style.setProperty('--dsh-content-font-delta', `${resolved.uiSize - TYPOGRAPHY_DEFAULTS.uiSize}px`);
		root.style.setProperty('--piweb-chat-font-size', `${resolved.proseSize}px`);
		root.style.setProperty('--piweb-code-font-size', `${resolved.codeSize}px`);
		root.style.setProperty('--piweb-terminal-font-size', `${resolved.terminalSize}px`);
		root.style.setProperty('--piweb-font-ui', buildSansStack(resolved.uiFont, resolved.uiCjkFont));
		root.style.setProperty('--piweb-font-prose', buildSansStack(resolved.proseFont, resolved.proseCjkFont));
		root.style.setProperty('--piweb-font-code', codeStack);
		root.style.setProperty('--piweb-font-terminal', terminalStack);
		root.style.setProperty('--piweb-code-ligatures', resolved.codeLigatures ? 'normal' : 'none');
	}
	if (typeof window !== 'undefined' && options?.notify !== false) {
		window.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));
	}
	return resolved;
}

/** 增量持久化 4 级排版偏好并立即生效（同步触发 piweb:typography-changed 事件）。 */
export function saveTypographyPrefs(patch: Partial<TypographyPrefs>): TypographyPrefs {
	const next = mergeTypographyPrefs(patch, loadTypographyPrefs());
	if (typeof window !== 'undefined') {
		try {
			localStorage.setItem(TYPOGRAPHY_KEY, JSON.stringify(next));
			localStorage.setItem(LEGACY_UI_SIZE_KEY, String(next.uiSize));
			localStorage.setItem(LEGACY_PROSE_SIZE_KEY, String(next.proseSize));
		} catch {
			/* ignore */
		}
	}
	return applyTypography(next);
}

/** 生成首屏排版引导脚本，避免首屏字体与字号闪烁。 */
export function buildTypographyBootScript(): string {
	const defaults = JSON.stringify(TYPOGRAPHY_DEFAULTS);
	const bounds = JSON.stringify(TYPOGRAPHY_BOUNDS);
	const uiLat = JSON.stringify(DEFAULT_UI_LATIN);
	const uiCjk = JSON.stringify(DEFAULT_UI_CJK);
	const uiDef = JSON.stringify(DEFAULT_UI_STACK);
	const monoLat = JSON.stringify(DEFAULT_MONO_LATIN);
	const monoDef = JSON.stringify(DEFAULT_MONO_STACK);
	const generics = JSON.stringify([...CSS_GENERIC_FAMILIES]);
	return `(function(){try{var r=document.documentElement.style;var D=${defaults};var B=${bounds};var G=${generics};var cl=function(v,b,fb){var n=typeof v==="number"?v:typeof v==="string"&&v.trim()!==""?Number(v):NaN;return isFinite(n)?Math.max(b.min,Math.min(b.max,Math.round(n))):fb;};var sf=function(v){if(typeof v!=="string")return null;var c=v.replace(/["';{}\\r\\n\\\\]/g,"").trim();return c||null;};var ff=function(n){return G.indexOf(n.toLowerCase())>=0?n:'"'+n+'"';};var ss=function(f,c){if(!f&&!c)return ${uiDef};if(f&&!c)return ff(f)+", "+${uiDef};if(!f&&c)return ${uiLat}+", "+ff(c)+", "+${uiCjk}+", system-ui, sans-serif";return ff(f)+", "+ff(c)+", "+${uiLat}+", "+${uiCjk}+", system-ui, sans-serif";};var ms=function(f,c){if(!f&&!c)return ${monoDef};if(f&&!c)return ff(f)+", "+${monoDef};if(!f&&c)return ${monoLat}+", "+ff(c)+", monospace";return ff(f)+", "+ff(c)+", "+${monoDef};};var p={uiFont:null,uiCjkFont:null,uiSize:cl(localStorage.getItem(${JSON.stringify(LEGACY_UI_SIZE_KEY)}),B.uiSize,D.uiSize),proseFont:null,proseCjkFont:null,proseSize:cl(localStorage.getItem(${JSON.stringify(LEGACY_PROSE_SIZE_KEY)}),B.proseSize,D.proseSize),codeFont:null,codeCjkFont:null,codeSize:D.codeSize,terminalFont:null,terminalSize:D.terminalSize,codeLigatures:false};var raw=localStorage.getItem(${JSON.stringify(TYPOGRAPHY_KEY)});if(raw){var o=JSON.parse(raw);if(o&&typeof o==="object"&&!Array.isArray(o)){if("uiFont"in o)p.uiFont=sf(o.uiFont);if("uiCjkFont"in o)p.uiCjkFont=sf(o.uiCjkFont);if("uiSize"in o)p.uiSize=cl(o.uiSize,B.uiSize,p.uiSize);if("proseFont"in o)p.proseFont=sf(o.proseFont);if("proseCjkFont"in o)p.proseCjkFont=sf(o.proseCjkFont);if("proseSize"in o)p.proseSize=cl(o.proseSize,B.proseSize,p.proseSize);if("codeFont"in o)p.codeFont=sf(o.codeFont);if("codeCjkFont"in o)p.codeCjkFont=sf(o.codeCjkFont);if("codeSize"in o)p.codeSize=cl(o.codeSize,B.codeSize,p.codeSize);if("terminalFont"in o)p.terminalFont=sf(o.terminalFont);if("terminalSize"in o)p.terminalSize=cl(o.terminalSize,B.terminalSize,p.terminalSize);if(typeof o.codeLigatures==="boolean")p.codeLigatures=o.codeLigatures;}}var cs=ms(p.codeFont,p.codeCjkFont);r.setProperty("--dsh-content-font-size",p.uiSize+"px");r.setProperty("--dsh-content-font-delta",(p.uiSize-D.uiSize)+"px");r.setProperty("--piweb-chat-font-size",p.proseSize+"px");r.setProperty("--piweb-code-font-size",p.codeSize+"px");r.setProperty("--piweb-terminal-font-size",p.terminalSize+"px");r.setProperty("--piweb-font-ui",ss(p.uiFont,p.uiCjkFont));r.setProperty("--piweb-font-prose",ss(p.proseFont,p.proseCjkFont));r.setProperty("--piweb-font-code",cs);r.setProperty("--piweb-font-terminal",p.terminalFont?ms(p.terminalFont,p.codeCjkFont):cs);r.setProperty("--piweb-code-ligatures",p.codeLigatures?"normal":"none");}catch(e){}})();`;
}

/**
 * 保留给外部旧调用方与清理流程的安全导出兼容函数：仅清理已退役的旧键与内联 --font-ui/--font-mono，
 * 不干扰新的 4 级 --piweb-font-* 排版系统。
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
	applyTypography(undefined, { notify: false });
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
