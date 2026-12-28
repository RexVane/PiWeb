/**
 * 首屏主题引导常量与脚本（单一事实来源，供 src/app/layout.tsx 与 src/lib/theme.ts 共用）。
 *
 * 墨曜 / Ink Fox 的样式只维护一份：src/styles/ink-fox-theme.css，由 layout.tsx 在
 * globals.css 之后直接导入；本模块不再内联 CSS 字符串，也不在运行时注入 <style>。
 * 这里只提供：
 * - 合法外观 id 列表（首屏脚本白名单与 PEBREL_THEME_IDS 同源）；
 * - 各外观首次选择时的默认亮暗；
 * - CSS 变量尚未算出时 theme-color 的回落色。
 */

export const THEME_BOOT_IDS = ["frost-sky", "nord-paper", "dusk-mist", "ink-fox"] as const;

export type BootThemeId = (typeof THEME_BOOT_IDS)[number];

export const THEME_BOOT_DEFAULT_THEME: BootThemeId = "frost-sky";

/** 各外观首次选中时的默认亮暗（与 PEBREL_THEME_DEFAULT_MODES 同源） */
export const THEME_BOOT_DEFAULT_MODES: Readonly<Record<BootThemeId, "light" | "dark">> = {
	"frost-sky": "light",
	"nord-paper": "dark",
	"dusk-mist": "dark",
	"ink-fox": "dark",
};

/** 各外观亮/暗下的 theme-color 回落色（CSS 变量算出前使用） */
export const THEME_COLOR_FALLBACKS: Readonly<Record<BootThemeId, { dark: string; light: string }>> = {
	"frost-sky": { dark: "#0f1115", light: "#ffffff" },
	"nord-paper": { dark: "#2e3440", light: "#fcfbf9" },
	"dusk-mist": { dark: "#141a2e", light: "#fcfbf9" },
	"ink-fox": { dark: "#141416", light: "#ffffff" },
};

/**
 * 生成首屏内联引导脚本：
 * 1. 读取 piweb.pebrelTheme，合法（含 ink-fox）则保留，非法/缺失则回落 frost-sky；
 * 2. 先按外观默认亮暗，再按 piweb.theme（light/dark/system）决定实际亮暗；
 * 3. 同步 html 属性与 colorScheme，避免首屏闪烁。
 */
export function buildThemeBootScript(): string {
	const ids = JSON.stringify(THEME_BOOT_IDS);
	const modes = JSON.stringify(THEME_BOOT_DEFAULT_MODES);
	const fallback = JSON.stringify(THEME_BOOT_DEFAULT_THEME);
	return `(function(){try{var r=document.documentElement;var ids=${ids};var def=${modes};var fb=${fallback};var p=localStorage.getItem("piweb.pebrelTheme");if(ids.indexOf(p)<0){if(p)localStorage.setItem("piweb.pebrelTheme",fb);p=fb;}r.setAttribute("data-pebrel-theme",p);var dm=def[p]||"light";var m=localStorage.getItem("piweb.theme");var d=dm==="dark";if(m==="dark")d=true;else if(m==="light")d=false;else if(m==="system")d=typeof matchMedia==="function"&&matchMedia("(prefers-color-scheme: dark)").matches;else if(m)localStorage.setItem("piweb.theme",dm);r.setAttribute(d?"data-ds-dark-theme":"data-ds-light-theme","");r.style.colorScheme=d?"dark":"light";}catch(e){}})();`;
}
