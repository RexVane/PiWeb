// @vitest-environment jsdom
/**
 * 4 套主题亮/暗色盘的 WCAG 2.1 AA 对比度与外观色卡预览回归：
 * - --dsw-label-caption 对 --dsw-bg-base / --dsw-bg-elevated ≥ 4.5:1
 * - --pw-on-accent 对 --dsw-accent ≥ 4.5:1
 * - --dsw-on-danger 对危险填充 --dsw-danger-fill ≥ 4.5:1
 * - AppearanceSection 4 张主题卡按当前生效亮暗展示真实令牌色（dusk-mist 不再使用假色）
 */
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppearanceSection } from "@/components/settings/sections/AppearanceSection";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

type RGB = [number, number, number];
type ThemeId = "frost-sky" | "nord-paper" | "dusk-mist" | "ink-fox";
type Swatch = { accent: string; surface: string; side: string; ink: string };

const THEMES: readonly ThemeId[] = ["frost-sky", "nord-paper", "dusk-mist", "ink-fox"];
const MODES = ["light", "dark"] as const;

/* ------------------------------ CSS 解析 ------------------------------ */

function stripComments(css: string): string {
	return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function parseRuleBlocks(css: string): Array<{ selector: string; body: string }> {
	const blocks: Array<{ selector: string; body: string }> = [];
	const re = /([^{}]+)\{([^{}]*)\}/g;
	let match: RegExpExecArray | null;
	const source = stripComments(css);
	while ((match = re.exec(source)) !== null) {
		blocks.push({ selector: match[1].replace(/\s+/g, " ").trim(), body: match[2] });
	}
	return blocks;
}

function parseVars(body: string): Record<string, string> {
	const vars: Record<string, string> = {};
	const re = /(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g;
	let match: RegExpExecArray | null;
	while ((match = re.exec(body)) !== null) {
		vars[match[1]] = match[2].replace(/\s+/g, " ").trim();
	}
	return vars;
}

function extractThemeVars(sources: string[], theme: ThemeId, mode: "light" | "dark"): Record<string, string> {
	const dark = mode === "dark";
	const htmlSel = `html[data-pebrel-theme="${theme}"]${dark ? "[data-ds-dark-theme]" : ""}`;
	const bodySel = `body[data-pebrel-theme="${theme}"]${dark ? "[data-ds-dark-theme]" : ""}`;
	const vars: Record<string, string> = {};
	for (const source of sources) {
		for (const block of parseRuleBlocks(source)) {
			const selectors = block.selector.split(",").map((part) => part.trim());
			if (selectors.length !== 2 || !selectors.includes(htmlSel) || !selectors.includes(bodySel)) continue;
			Object.assign(vars, parseVars(block.body));
		}
	}
	return vars;
}

function cssBlock(css: string, selector: string): string {
	const block = parseRuleBlocks(css).find((item) => item.selector === selector);
	if (!block) throw new Error(`missing css block: ${selector}`);
	return block.body;
}

/* --------------------------- WCAG 2.1 对比度 --------------------------- */

function parseColor(value: string, backdrop?: RGB): RGB {
	const v = value.trim().toLowerCase();
	if (v.startsWith("#")) {
		const hex = v.slice(1);
		const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex.slice(0, 6);
		if (full.length !== 6) throw new Error(`unsupported hex color: ${value}`);
		return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
	}
	const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(v);
	if (rgbMatch) {
		const parts = rgbMatch[1].split(/[,\s/]+/).filter(Boolean).map((part) => Number(part));
		const color: RGB = [parts[0], parts[1], parts[2]];
		const alpha = parts.length >= 4 ? parts[3] : 1;
		if (alpha < 1 && backdrop) {
			return [
				Math.round(color[0] * alpha + backdrop[0] * (1 - alpha)),
				Math.round(color[1] * alpha + backdrop[1] * (1 - alpha)),
				Math.round(color[2] * alpha + backdrop[2] * (1 - alpha)),
			];
		}
		return color;
	}
	throw new Error(`unsupported color: ${value}`);
}

function channelToLinear(channel: number): number {
	const c = channel / 255;
	return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(color: RGB): number {
	return 0.2126 * channelToLinear(color[0]) + 0.7152 * channelToLinear(color[1]) + 0.0722 * channelToLinear(color[2]);
}

function contrastRatio(a: RGB, b: RGB): number {
	const la = relativeLuminance(a);
	const lb = relativeLuminance(b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const GLOBALS_CSS = read("src/app/globals.css");
const INK_FOX_CSS = read("src/styles/ink-fox-theme.css");
const CSS_SOURCES = [GLOBALS_CSS, INK_FOX_CSS];

describe("4 套主题亮/暗色盘 WCAG 2.1 AA 对比度", () => {
	for (const theme of THEMES) {
		for (const mode of MODES) {
			it(`${theme} · ${mode}：caption / accent / danger 前景对比度均 ≥ 4.5:1`, () => {
				const vars = extractThemeVars(CSS_SOURCES, theme, mode);
				for (const token of [
					"--dsw-accent",
					"--dsw-bg-base",
					"--dsw-bg-elevated",
					"--dsw-label-caption",
					"--pw-on-accent",
					"--dsw-danger",
					"--dsw-danger-fill",
					"--dsw-on-danger",
				]) {
					expect(vars[token], `${theme}/${mode} 缺少 ${token}`).toBeTruthy();
				}

				const bgBase = parseColor(vars["--dsw-bg-base"]);
				const bgElevated = parseColor(vars["--dsw-bg-elevated"], bgBase);
				const caption = parseColor(vars["--dsw-label-caption"]);
				expect(contrastRatio(caption, bgBase), `${theme}/${mode} caption on bg-base`).toBeGreaterThanOrEqual(4.5);
				expect(contrastRatio(caption, bgElevated), `${theme}/${mode} caption on bg-elevated`).toBeGreaterThanOrEqual(4.5);

				const accent = parseColor(vars["--dsw-accent"]);
				const onAccent = parseColor(vars["--pw-on-accent"]);
				expect(contrastRatio(onAccent, accent), `${theme}/${mode} on-accent on accent`).toBeGreaterThanOrEqual(4.5);

				const dangerFill = parseColor(vars["--dsw-danger-fill"]);
				const onDanger = parseColor(vars["--dsw-on-danger"]);
				expect(contrastRatio(onDanger, dangerFill), `${theme}/${mode} on-danger on danger-fill`).toBeGreaterThanOrEqual(4.5);
			});
		}
	}

	it("高对比令牌接入消费点：勾选圆点 / 危险悬停 / 告警提示 / 整文件 diff", () => {
		const settingsCss = read("src/components/SettingsPanel.module.css");
		for (const selector of [".themeCheck", ".diffCardCheck"]) {
			const block = cssBlock(settingsCss, selector);
			expect(block, selector).toContain("color: var(--pw-on-accent, #ffffff);");
			expect(block, selector).not.toContain("color: #fff");
		}

		const dangerBtn = cssBlock(GLOBALS_CSS, ".pw-btn-danger:hover:not(:disabled)");
		expect(dangerBtn).toContain("background: var(--dsw-danger-fill, var(--dsw-danger));");
		expect(dangerBtn).toContain("color: var(--dsw-on-danger, #ffffff);");

		const dangerMenu = cssBlock(GLOBALS_CSS, '.isx-menu-item[data-danger="true"]:hover:not(:disabled)');
		expect(dangerMenu).toContain("background: var(--dsw-danger-fill, var(--dsw-danger)) !important;");
		expect(dangerMenu).toContain("color: var(--dsw-on-danger, #ffffff) !important;");

		const hunkCheck = cssBlock(GLOBALS_CSS, ".pw-hunk-check[data-checked]");
		expect(hunkCheck).toContain("color: var(--pw-on-accent, #ffffff);");

		const warnNotice = cssBlock(GLOBALS_CSS, '.pw-viewer-notice[data-kind="warn"]');
		expect(warnNotice).toContain("color: var(--dsw-warn-text, var(--dsw-warn));");

		const fdiff = cssBlock(GLOBALS_CSS, ".pw-fdiff");
		expect(fdiff).toContain("line-height: var(--pw-fdiff-row-h, 20px);");
	});
});

/* ------------------------- 外观色卡实时预览 ------------------------- */

const SWATCHES: Record<ThemeId, { light: Swatch; dark: Swatch }> = {
	"frost-sky": {
		light: { accent: "#2C67C5", surface: "#FFFFFF", side: "#F2F7F9", ink: "#1A1C1F" },
		dark: { accent: "#5B9BFF", surface: "#0F1115", side: "#14171C", ink: "#EEF1F6" },
	},
	"nord-paper": {
		light: { accent: "#2B5A38", surface: "#FCFBF9", side: "#F5F4F0", ink: "#1A1A1A" },
		dark: { accent: "#88C0D0", surface: "#2E3440", side: "#3B4252", ink: "#E5E9F0" },
	},
	"dusk-mist": {
		light: { accent: "#2B5A38", surface: "#FCFBF9", side: "#E6EDF5", ink: "#1A1A1A" },
		dark: { accent: "#88C0D0", surface: "#141A2E", side: "#1F263A", ink: "#EEF2FA" },
	},
	"ink-fox": {
		light: { accent: "#F2581B", surface: "#FFFFFF", side: "#F8F8F8", ink: "#262626" },
		dark: { accent: "#F2581B", surface: "#141416", side: "#0E0E10", ink: "#D0D0D0" },
	},
};

function hexToCssRgb(hex: string): string {
	const raw = hex.replace("#", "");
	const [r, g, b] = [0, 2, 4].map((index) => parseInt(raw.slice(index, index + 2), 16));
	return `rgb(${r}, ${g}, ${b})`;
}

function expectedCssSwatch(swatch: Swatch): Swatch {
	return {
		accent: hexToCssRgb(swatch.accent),
		surface: hexToCssRgb(swatch.surface),
		side: hexToCssRgb(swatch.side),
		ink: hexToCssRgb(swatch.ink),
	};
}

function readCardSwatch(card: HTMLElement): Swatch {
	const readColor = (name: string) => (card.querySelector(`[data-swatch="${name}"]`) as HTMLElement | null)?.style.background ?? "";
	return {
		accent: readColor("accent"),
		surface: readColor("surface"),
		side: readColor("side"),
		ink: readColor("ink"),
	};
}

function resetThemeDom(): void {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
	for (const el of [document.documentElement, document.body]) {
		el.removeAttribute("data-pebrel-theme");
		el.removeAttribute("data-ds-dark-theme");
		el.removeAttribute("data-ds-light-theme");
	}
	document.documentElement.removeAttribute("data-pw-border-style");
}

beforeEach(() => {
	localStorage.clear();
	for (const el of [document.documentElement, document.body]) {
		el.removeAttribute("data-pebrel-theme");
		el.removeAttribute("data-ds-dark-theme");
		el.removeAttribute("data-ds-light-theme");
	}
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			if (url === "/api/fonts") {
				return {
					ok: true,
					status: 200,
					json: async () => ({ success: true, data: { sans: ["Inter"], cjk: ["Noto Sans SC"], mono: ["JetBrains Mono"], source: "host" } }),
				};
			}
			return { ok: false, status: 404, json: async () => ({ success: false }) };
		}),
	);
});

afterEach(() => {
	resetThemeDom();
});

describe("外观色卡预览与主题令牌一致", () => {
	it("4 张主题卡按当前亮暗展示真实色，切浅/深色时实时切换，dusk-mist 不再使用假色", async () => {
		localStorage.setItem("piweb.pebrelTheme", "dusk-mist");
		localStorage.setItem("piweb.theme", "dark");
		document.documentElement.setAttribute("data-pebrel-theme", "dusk-mist");
		document.documentElement.setAttribute("data-ds-dark-theme", "");

		const { container } = render(createElement(AppearanceSection));
		await screen.findByTestId("theme-card-dusk-mist");

		for (const id of THEMES) {
			const card = screen.getByTestId(`theme-card-${id}`);
			expect(card.getAttribute("data-preview-mode"), id).toBe("dark");
			expect(readCardSwatch(card), id).toEqual(expectedCssSwatch(SWATCHES[id].dark));
		}

		// 旧的 dusk-mist 假色彻底移除：运行时与源码都不应再出现
		const duskCard = screen.getByTestId("theme-card-dusk-mist");
		expect(readCardSwatch(duskCard).surface).toBe(hexToCssRgb("#141A2E"));
		expect(readCardSwatch(duskCard).accent).toBe(hexToCssRgb("#88C0D0"));
		expect(readCardSwatch(duskCard).surface).not.toBe(hexToCssRgb("#272B3B"));
		expect(readCardSwatch(duskCard).accent).not.toBe(hexToCssRgb("#8090B8"));
		expect(container.innerHTML.toLowerCase()).not.toContain("272b3b");
		expect(container.innerHTML.toLowerCase()).not.toContain("8090b8");
		const source = read("src/components/settings/sections/AppearanceSection.tsx").toLowerCase();
		expect(source).not.toContain("#272b3b");
		expect(source).not.toContain("#8090b8");

		// 切到浅色：4 张卡实时变为各主题真实浅色令牌
		fireEvent.click(screen.getByRole("button", { name: "浅色" }));
		for (const id of THEMES) {
			const card = screen.getByTestId(`theme-card-${id}`);
			expect(card.getAttribute("data-preview-mode"), id).toBe("light");
			expect(readCardSwatch(card), id).toEqual(expectedCssSwatch(SWATCHES[id].light));
		}

		// 切回深色：4 张卡实时恢复深色预览
		fireEvent.click(screen.getByRole("button", { name: "深色" }));
		for (const id of THEMES) {
			const card = screen.getByTestId(`theme-card-${id}`);
			expect(card.getAttribute("data-preview-mode"), id).toBe("dark");
			expect(readCardSwatch(card), id).toEqual(expectedCssSwatch(SWATCHES[id].dark));
		}
	});

	it("跟随系统模式依据 documentElement 的亮暗标记展示对应预览", async () => {
		localStorage.setItem("piweb.pebrelTheme", "frost-sky");
		localStorage.setItem("piweb.theme", "system");
		document.documentElement.setAttribute("data-pebrel-theme", "frost-sky");
		document.documentElement.setAttribute("data-ds-dark-theme", "");

		render(createElement(AppearanceSection));
		await screen.findByTestId("theme-card-frost-sky");
		const card = screen.getByTestId("theme-card-frost-sky");
		expect(card.getAttribute("data-preview-mode")).toBe("dark");
		expect(readCardSwatch(card)).toEqual(expectedCssSwatch(SWATCHES["frost-sky"].dark));
	});
});
