// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	applyPebrelTheme,
	defaultThemeModeFor,
	isPebrelTheme,
	loadPebrelTheme,
	loadThemeMode,
	PEBREL_THEME_DEFAULT_MODES,
	PEBREL_THEME_IDS,
	selectPebrelTheme,
	selectThemeMode,
} from "@/lib/theme";
import {
	buildThemeBootScript,
	THEME_BOOT_DEFAULT_MODES,
	THEME_BOOT_IDS,
	THEME_COLOR_FALLBACKS,
} from "@/lib/ink-fox-css";
import { COMPOSER_KETTU_DICTS } from "@/i18n-composer-kettu";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function runBootScript(): void {
	new Function(buildThemeBootScript())();
}

function resetThemeState(): void {
	document.head.innerHTML = "";
	document.documentElement.removeAttribute("data-pebrel-theme");
	document.body.removeAttribute("data-pebrel-theme");
	document.documentElement.removeAttribute("data-ds-dark-theme");
	document.documentElement.removeAttribute("data-ds-light-theme");
	document.documentElement.removeAttribute("style");
}

afterEach(() => {
	resetThemeState();
	localStorage.clear();
});

describe("墨曜 / Ink Fox 主题（ink-fox）", () => {
	it("注册为第 4 套外观且首次选择默认深色，其余三套不变", () => {
		expect(PEBREL_THEME_IDS).toEqual(["frost-sky", "nord-paper", "dusk-mist", "ink-fox"]);
		expect(THEME_BOOT_IDS).toEqual(PEBREL_THEME_IDS);
		expect(THEME_BOOT_DEFAULT_MODES).toEqual(PEBREL_THEME_DEFAULT_MODES);
		expect(isPebrelTheme("ink-fox")).toBe(true);
		expect(PEBREL_THEME_DEFAULT_MODES).toEqual({
			"frost-sky": "light",
			"nord-paper": "dark",
			"dusk-mist": "dark",
			"ink-fox": "dark",
		});
		expect(defaultThemeModeFor("ink-fox")).toBe("dark");
		expect(selectPebrelTheme("ink-fox")).toEqual({ theme: "ink-fox", mode: "dark" });
	});

	it("切换浅/深模式并同步 theme-color：暗色 #141416、亮色 #ffffff", () => {
		document.head.innerHTML = '<meta name="theme-color" content="#000" />';
		applyPebrelTheme("ink-fox", "dark");
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("ink-fox");
		expect(document.body.getAttribute("data-pebrel-theme")).toBe("ink-fox");
		expect(document.documentElement.hasAttribute("data-ds-dark-theme")).toBe(true);
		expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#141416");
		expect(THEME_COLOR_FALLBACKS["ink-fox"]).toEqual({ dark: "#141416", light: "#ffffff" });

		applyPebrelTheme("ink-fox", "light");
		expect(document.documentElement.hasAttribute("data-ds-light-theme")).toBe(true);
		expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#ffffff");

		// 原有三套主题回落色保持不变
		applyPebrelTheme("nord-paper", "dark");
		expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#2e3440");
		applyPebrelTheme("dusk-mist", "dark");
		expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#141a2e");
		applyPebrelTheme("frost-sky", "light");
		expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#ffffff");
		applyPebrelTheme("frost-sky", "dark");
		expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#0f1115");
	});

	it("首屏内联脚本识别 ink-fox：硬刷新保持墨曜与亮暗，不重置成 frost-sky", () => {
		localStorage.setItem("piweb.pebrelTheme", "ink-fox");
		localStorage.setItem("piweb.theme", "dark");
		runBootScript();
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("ink-fox");
		expect(document.documentElement.hasAttribute("data-ds-dark-theme")).toBe(true);
		expect(document.documentElement.style.colorScheme).toBe("dark");
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("ink-fox");

		// 墨曜 + 亮色同样保留
		resetThemeState();
		localStorage.setItem("piweb.pebrelTheme", "ink-fox");
		localStorage.setItem("piweb.theme", "light");
		runBootScript();
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("ink-fox");
		expect(document.documentElement.hasAttribute("data-ds-light-theme")).toBe(true);
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("ink-fox");

		// 墨曜未存 piweb.theme 时按默认深色
		resetThemeState();
		localStorage.setItem("piweb.pebrelTheme", "ink-fox");
		localStorage.removeItem("piweb.theme");
		runBootScript();
		expect(document.documentElement.hasAttribute("data-ds-dark-theme")).toBe(true);

		// 非法值回落素雪晴空（浅色）
		resetThemeState();
		localStorage.setItem("piweb.pebrelTheme", "bogus-theme");
		localStorage.removeItem("piweb.theme");
		runBootScript();
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("frost-sky");
		expect(document.documentElement.hasAttribute("data-ds-light-theme")).toBe(true);
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("frost-sky");

		// 其余三套外观的默认亮暗不变
		for (const [theme, expected] of [["frost-sky", "light"], ["nord-paper", "dark"], ["dusk-mist", "dark"]] as const) {
			resetThemeState();
			localStorage.setItem("piweb.pebrelTheme", theme);
			localStorage.removeItem("piweb.theme");
			runBootScript();
			expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe(theme);
			expect(document.documentElement.hasAttribute(expected === "dark" ? "data-ds-dark-theme" : "data-ds-light-theme")).toBe(true);
		}
	});

	it("持久化只写主键：不再使用影子键，刷新后仍读回墨曜；旧影子键残留会被清理且不再生效", () => {
		selectPebrelTheme("ink-fox");
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("ink-fox");
		expect(localStorage.getItem("piweb.theme")).toBe("dark");
		expect(localStorage.getItem("piweb.inkFoxPreferred")).toBeNull();
		expect(loadPebrelTheme()).toBe("ink-fox");
		expect(loadThemeMode("ink-fox")).toBe("dark");

		// 模拟刷新：首屏脚本 + 读回
		resetThemeState();
		runBootScript();
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("ink-fox");
		expect(loadPebrelTheme()).toBe("ink-fox");

		// 手动切亮色后写回 piweb.theme，读回仍为 ink-fox + light
		selectThemeMode("ink-fox", "light");
		expect(localStorage.getItem("piweb.theme")).toBe("light");
		expect(loadPebrelTheme()).toBe("ink-fox");
		expect(loadThemeMode("ink-fox")).toBe("light");

		// 旧版本残留的影子键：主键是 frost-sky 时不再恢复墨曜，apply 时清理
		localStorage.clear();
		localStorage.setItem("piweb.pebrelTheme", "frost-sky");
		localStorage.setItem("piweb.inkFoxPreferred", "1");
		expect(loadPebrelTheme()).toBe("frost-sky");
		applyPebrelTheme("frost-sky", "light");
		expect(localStorage.getItem("piweb.inkFoxPreferred")).toBeNull();
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("frost-sky");
	});

	it("墨曜样式只有单一 CSS 来源：layout.tsx 在 globals.css 之后导入，运行时不再注入 <style>", () => {
		const layout = read("src/app/layout.tsx");
		const globalsImport = layout.indexOf('import "./globals.css"');
		const inkFoxImport = layout.indexOf('import "@/styles/ink-fox-theme.css"');
		expect(globalsImport).toBeGreaterThanOrEqual(0);
		expect(inkFoxImport).toBeGreaterThan(globalsImport);
		expect(layout).toContain("buildThemeBootScript()");
		expect(layout).not.toContain("dusk-mist\"&&p!==");

		const appearance = read("src/components/settings/sections/AppearanceSection.tsx");
		// 注释说明色卡与 ink-fox-theme.css 的令牌对应关系；代码本身不得导入或注入该样式表。
		expect(appearance.replace(/\/\*[\s\S]*?\*\//g, "")).not.toContain("ink-fox-theme.css");

		const themeSource = read("src/lib/theme.ts");
		expect(themeSource).not.toContain("INK_FOX_THEME_CSS");
		expect(themeSource).not.toContain("createElement('style')");
		expect(themeSource).not.toContain("piweb.inkFoxPreferred' === '1'");

		const cssModule = read("src/lib/ink-fox-css.ts");
		expect(cssModule).not.toContain("--dsw-bg-base: #141416");
		expect(cssModule).not.toContain("INK_FOX_THEME_CSS");

		applyPebrelTheme("ink-fox", "dark");
		expect(document.head.querySelectorAll("style")).toHaveLength(0);
		expect(document.getElementById("piweb-ink-fox-theme")).toBeNull();
	});

	it("src/styles/ink-fox-theme.css 包含 Kettu 亮/暗两套关键令牌与用户气泡覆盖，且不引入未定义旧令牌", () => {
		const css = read("src/styles/ink-fox-theme.css");
		const required = [
			// 暗色
			"--dsw-bg-base: #141416",
			"--dsw-sidebar-fill: #0e0e10",
			"--dsw-bg-elevated: #212124",
			"--dsw-input-major: #1b1b1e",
			"--dsw-label-primary: #d0d0d0",
			"--dsw-label-secondary: #ababab",
			"--dsw-label-tertiary: #98989b",
			"--dsw-label-caption: #9a9aa0",
			"--dsw-accent: #f2581b",
			"--dsw-accent-soft: rgba(242, 88, 27, 0.14)",
			"--dsw-warn: #d9942c",
			"--dsw-success: #1f9d63",
			"--dsw-danger: #d8423b",
			"--dsw-glass-popover: rgba(30, 30, 32, 0.96)",
			"--dsw-glass-input: #1b1b1e",
			"--dsw-glass-modal: rgba(28, 28, 30, 0.97)",
			"--dsw-mask: rgba(0, 0, 0, 0.55)",
			"--pw-page-bg: #0e0e10",
			"--pw-user-bubble-bg: #2a2a2d",
			"--pw-user-bubble-text: #d0d0d0",
			// 亮色
			"--dsw-bg-base: #ffffff",
			"--dsw-sidebar-fill: #f8f8f8",
			"--dsw-label-primary: #262626",
			"--dsw-label-secondary: #5c5c5c",
			"--dsw-label-tertiary: #686868",
			"--dsw-label-caption: #636366",
			"--dsw-accent: #d94a14",
			"--dsw-accent-fill: #f2581b",
			"--dsw-accent-soft: rgba(242, 88, 27, 0.11)",
			"--pw-page-bg: #f4f4f5",
			"--pw-user-bubble-bg: #f4f4f5",
			"--pw-user-bubble-text: #262626",
			// 组件覆盖
			'html[data-pebrel-theme="ink-fox"] .msg-user-bubble',
			'html[data-pebrel-theme="ink-fox"][data-ds-dark-theme] .msg-user-bubble .md :not(pre) > code',
		];
		for (const token of required) expect(css).toContain(token);
		expect(css).not.toContain("--dsw-warning");
		expect(css).not.toContain("--dsw-surface-l1");
		expect(css).not.toContain("--dsw-markdown-code-block");
		expect(css).not.toContain("--dsw-bubble");
		expect(css).not.toContain("--dsw-border-strong");
	});

	it("私有模块词典带齐必需的 5 语种词条，且 5 语种键集合完全一致", () => {
		const keys = [
			"themeInkFox",
			"composerSendSteerNow",
			"composerSendQueueNow",
			"chipPastedLink",
			"chipPasteAsText",
			"chipOpenInBrowser",
			"chipCopyLink",
			"chipConvertToText",
			"chipRemove",
			"chipOpenFile",
			"chipFileMissing",
			"noProjectLabel",
			"trayCacheHit",
			"traySpeedLabel",
			"trayContextLabel",
			"trayBranchLabel",
		];
		expect(COMPOSER_KETTU_DICTS.zh.themeInkFox).toBe("墨曜");
		expect(COMPOSER_KETTU_DICTS.en.themeInkFox).toBe("Ink Fox");
		expect(COMPOSER_KETTU_DICTS.zh.noProjectLabel).toBe("无项目");
		expect(COMPOSER_KETTU_DICTS.zh.composerSendSteerNow).toBe("立即发送一条消息 · Esc 停止");
		expect(COMPOSER_KETTU_DICTS.zh.composerSendQueueNow).toBe("排队一条消息 · Esc 停止");
		const zhKeys = Object.keys(COMPOSER_KETTU_DICTS.zh).sort();
		for (const lang of ["zh", "en", "zh-Hant", "ja", "ru"] as const) {
			const dict = COMPOSER_KETTU_DICTS[lang] as Record<string, string>;
			expect(Object.keys(dict).sort(), `${lang} key parity`).toEqual(zhKeys);
			for (const key of [...keys, ...zhKeys]) expect(dict[key], `${lang}.${key}`).toBeTruthy();
		}
	});

	it("墨曜的发送圆钮排除停止态：停止按钮保持红色实心，不与发送按钮同色", () => {
		const css = read("src/styles/ink-fox-theme.css");
		// 狐橙填充只作用在非停止态的圆钮上（:not([data-streaming="true"]):not(.isx-btn-stop)）。
		expect(css).toContain('.btn-primary-circle:not([data-streaming="true"]):not(.isx-btn-stop)');
		// 不能有一条不带排除条件的 .btn-primary-circle 规则把停止按钮也涂成狐橙。
		const unguarded = css.match(/^[^\n]*\.btn-primary-circle[^\n]*\{/gm) ?? [];
		for (const rule of unguarded) {
			expect(rule, rule).not.toMatch(/\.btn-primary-circle(?![^\n]*:not\()/);
		}
	});
});
