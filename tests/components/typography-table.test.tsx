// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TypographyTable } from "@/components/settings/TypographyTable";
import { GeneralSection } from "@/components/settings/GeneralSection";
import { I18nProvider } from "@/i18n";
import {
	applyTypography,
	buildTypographyBootScript,
	clearRetiredFontPreferences,
	loadTypographyPrefs,
	saveTypographyPrefs,
} from "@/lib/theme";
import { TYPOGRAPHY_BOUNDS, TYPOGRAPHY_CHANGED_EVENT, TYPOGRAPHY_DEFAULTS } from "@/lib/typography-contract";

vi.mock("@/components/update/update-store", () => ({
	loadUpdates: vi.fn(),
	checkUpdate: vi.fn(),
	runUpdate: vi.fn(),
	useUpdates: () => ({ targets: { pi: { phase: "idle" }, piweb: { phase: "idle" } } }),
}));

function resetTypographyDom() {
	localStorage.clear();
	document.documentElement.removeAttribute("style");
}

beforeEach(() => {
	resetTypographyDom();
});

afterEach(() => {
	cleanup();
	resetTypographyDom();
	vi.unstubAllGlobals();
});

describe("4-tier typography persistence & CSS variables in theme.ts", () => {
	it("loads fresh defaults matching contract (13 / 15 / 12 / 13, ligatures off)", () => {
		const prefs = loadTypographyPrefs();
		expect(prefs).toEqual({
			uiFont: null,
			uiCjkFont: null,
			uiSize: TYPOGRAPHY_DEFAULTS.uiSize,
			proseFont: null,
			proseCjkFont: null,
			proseSize: TYPOGRAPHY_DEFAULTS.proseSize,
			codeFont: null,
			codeCjkFont: null,
			codeSize: TYPOGRAPHY_DEFAULTS.codeSize,
			terminalFont: null,
			terminalSize: TYPOGRAPHY_DEFAULTS.terminalSize,
			codeLigatures: false,
		});
		expect(prefs.uiSize).toBe(13);
		expect(prefs.proseSize).toBe(15);
		expect(prefs.codeSize).toBe(12);
		expect(prefs.terminalSize).toBe(13);
	});

	it("preserves backwards compatibility with legacy piweb.fontSize and piweb.chatFontSize", () => {
		localStorage.setItem("piweb.fontSize", "15");
		localStorage.setItem("piweb.chatFontSize", "19");

		const prefs = loadTypographyPrefs();
		expect(prefs.uiSize).toBe(15);
		expect(prefs.proseSize).toBe(19);

		applyTypography(undefined, { notify: false });
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-size")).toBe("15px");
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-delta")).toBe("2px");
		expect(document.documentElement.style.getPropertyValue("--piweb-chat-font-size")).toBe("19px");
	});

	it("applies all CSS vars, inherits code font for terminal when unset, and emits TYPOGRAPHY_CHANGED_EVENT", () => {
		const events: Event[] = [];
		const listener = (e: Event) => events.push(e);
		window.addEventListener(TYPOGRAPHY_CHANGED_EVENT, listener);

		saveTypographyPrefs({
			uiFont: "Inter",
			uiCjkFont: "Noto Sans SC",
			uiSize: 13,
			proseSize: 16,
			codeFont: "JetBrains Mono",
			codeCjkFont: "Sarasa Mono SC",
			codeSize: 14,
			terminalSize: 15,
			codeLigatures: true,
		});

		const style = document.documentElement.style;
		expect(style.getPropertyValue("--dsh-content-font-size")).toBe("13px");
		expect(style.getPropertyValue("--dsh-content-font-delta")).toBe("0px");
		expect(style.getPropertyValue("--piweb-chat-font-size")).toBe("16px");
		expect(style.getPropertyValue("--piweb-code-font-size")).toBe("14px");
		expect(style.getPropertyValue("--piweb-terminal-font-size")).toBe("15px");
		expect(style.getPropertyValue("--piweb-font-ui")).toContain('"Inter", "Noto Sans SC"');
		expect(style.getPropertyValue("--piweb-font-code")).toContain('"JetBrains Mono", "Sarasa Mono SC"');
		// Terminal inherits code font + code CJK font when terminalFont is null
		expect(style.getPropertyValue("--piweb-font-terminal")).toBe(style.getPropertyValue("--piweb-font-code"));
		expect(style.getPropertyValue("--piweb-code-ligatures")).toBe("normal");
		expect(events).toHaveLength(1);

		// Override terminal font independently
		saveTypographyPrefs({ terminalFont: "MesloLGS NF", codeLigatures: false });
		expect(style.getPropertyValue("--piweb-font-terminal")).toContain('"MesloLGS NF", "Sarasa Mono SC"');
		expect(style.getPropertyValue("--piweb-code-ligatures")).toBe("none");
		expect(events).toHaveLength(2);

		window.removeEventListener(TYPOGRAPHY_CHANGED_EVENT, listener);
	});

	it("applies defaults and saved preferences in buildTypographyBootScript() without flash", () => {
		new Function(buildTypographyBootScript())();
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-size")).toBe("13px");
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-delta")).toBe("0px");
		expect(document.documentElement.style.getPropertyValue("--piweb-chat-font-size")).toBe("15px");
		expect(document.documentElement.style.getPropertyValue("--piweb-code-font-size")).toBe("12px");
		expect(document.documentElement.style.getPropertyValue("--piweb-terminal-font-size")).toBe("13px");
		expect(document.documentElement.style.getPropertyValue("--piweb-code-ligatures")).toBe("none");

		localStorage.setItem(
			"piweb.typography",
			JSON.stringify({
				uiSize: 16,
				proseSize: 18,
				codeFont: "Fira Code",
				codeSize: 14,
				terminalSize: 15,
				codeLigatures: true,
			}),
		);
		document.documentElement.removeAttribute("style");
		new Function(buildTypographyBootScript())();
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-size")).toBe("16px");
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-delta")).toBe("3px");
		expect(document.documentElement.style.getPropertyValue("--piweb-chat-font-size")).toBe("18px");
		expect(document.documentElement.style.getPropertyValue("--piweb-code-font-size")).toBe("14px");
		expect(document.documentElement.style.getPropertyValue("--piweb-terminal-font-size")).toBe("15px");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).toContain('"Fira Code"');
		expect(document.documentElement.style.getPropertyValue("--piweb-code-ligatures")).toBe("normal");
	});

	it("keeps clearRetiredFontPreferences safe and isolated from new typography variables", () => {
		saveTypographyPrefs({ uiFont: "Inter", codeFont: "Fira Code" });
		localStorage.setItem("piweb.fontUi", "legacy");
		document.documentElement.style.setProperty("--font-ui", "legacy");

		clearRetiredFontPreferences();
		expect(localStorage.getItem("piweb.fontUi")).toBeNull();
		expect(document.documentElement.style.getPropertyValue("--font-ui")).toBe("");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-ui")).toContain('"Inter"');
	});
});

const DEFAULT_PREFS = {
	uiFont: null,
	uiCjkFont: null,
	uiSize: TYPOGRAPHY_DEFAULTS.uiSize,
	proseFont: null,
	proseCjkFont: null,
	proseSize: TYPOGRAPHY_DEFAULTS.proseSize,
	codeFont: null,
	codeCjkFont: null,
	codeSize: TYPOGRAPHY_DEFAULTS.codeSize,
	terminalFont: null,
	terminalSize: TYPOGRAPHY_DEFAULTS.terminalSize,
	codeLigatures: false,
};

function stubOfflineFonts() {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => {
			throw new Error("offline");
		}),
	);
}

async function chooseOption(buttonName: string, optionName: string) {
	const trigger = screen.getByRole("button", { name: buttonName });
	await waitFor(() => {
		if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
		expect(screen.queryByRole("option", { name: optionName })).toBeTruthy();
	});
	fireEvent.click(screen.getByRole("option", { name: optionName }));
}

function readAndPickOption(buttonName: string, optionName: string) {
	fireEvent.click(screen.getByRole("button", { name: buttonName }));
	const options = screen.getAllByRole("option").map((el) => el.textContent?.trim());
	fireEvent.click(screen.getByRole("option", { name: optionName }));
	return options;
}

function getResetButton() {
	return screen.getByTestId<HTMLButtonElement>("typography-reset");
}

describe("TypographyTable PiWeb-native redesign & GeneralSection integration", () => {
	it("renders a three-card region with live preview, disabled reset, and system default copy", () => {
		stubOfflineFonts();
		render(<TypographyTable />);

		const region = screen.getByRole("region", { name: "字体与排版设置" });
		expect(region).toBe(screen.getByTestId("typography-settings"));
		expect(screen.queryByRole("table")).toBeNull();

		const preview = screen.getByTestId("typography-preview");
		expect(within(preview).getByText("实时预览")).toBeTruthy();
		expect(screen.getByTestId("preview-ui-badge").textContent).toBe("界面 13px");
		expect(screen.getByTestId("preview-ui-sample").textContent).toBe("工作区与设置标签");
		expect(screen.getByTestId("preview-prose-sample").textContent).toBe("PiWeb 支持实时中英混排预览与流式 Markdown 输出。");
		expect(screen.getByTestId("preview-code-sample").textContent).toBe("const ok = (a, b) => a !== b && a >= 0;");
		expect(screen.getByTestId("preview-terminal-sample").textContent).toBe("$ piweb --port 31415");

		const uiSample = screen.getByTestId("preview-ui-sample");
		expect(uiSample.style.fontFamily).toContain("var(--piweb-font-ui)");
		expect(uiSample.style.fontSize).toContain("var(--dsh-content-font-size)");

		const proseSample = screen.getByTestId("preview-prose-sample");
		expect(proseSample.style.fontFamily).toContain("var(--piweb-font-prose)");
		expect(proseSample.style.fontSize).toContain("var(--piweb-chat-font-size)");
		expect(proseSample.style.lineHeight).toBe("1.5");

		const codeSample = screen.getByTestId("preview-code-sample");
		expect(codeSample.style.fontFamily).toContain("var(--piweb-font-code)");
		expect(codeSample.style.fontSize).toContain("var(--piweb-code-font-size)");
		expect(codeSample.style.fontVariantLigatures).toContain("var(--piweb-code-ligatures, none)");

		const terminalSample = screen.getByTestId("preview-terminal-sample");
		expect(terminalSample.style.fontFamily).toContain("var(--piweb-font-terminal)");
		expect(terminalSample.style.fontSize).toContain("var(--piweb-terminal-font-size)");

		const reset = getResetButton();
		expect(reset.textContent).toContain("恢复默认");
		expect(reset.disabled).toBe(true);

		expect(screen.getByText("界面与对话")).toBeTruthy();
		expect(screen.getByText("侧栏、工具栏、对话气泡与输入框共用无衬线体系")).toBeTruthy();
		expect(screen.getByText("代码与终端")).toBeTruthy();
		expect(screen.getByText("代码块、Diff、文件查看器与内置终端使用等宽体系")).toBeTruthy();
		expect(screen.getByText("在代码块、Diff 与文件查看器中启用等宽连字")).toBeTruthy();

		expect(screen.getByRole("button", { name: "主字体" }).textContent).toContain("系统默认（无衬线）");
		expect(screen.getByRole("button", { name: "中文字体" }).textContent).toContain("自动跟随系统");
		expect(screen.getByRole("button", { name: "等宽字体" }).textContent).toContain("系统默认（等宽）");
		expect(screen.getByRole("button", { name: "等宽中文回退" }).textContent).toContain("自动跟随系统");
		expect(screen.getByRole("button", { name: "终端字体" }).textContent).toContain("跟随代码等宽");
		expect(screen.getByRole("button", { name: "界面字号" }).textContent).toContain("13 px");
		expect(screen.getByRole("button", { name: "对话字号" }).textContent).toContain("15 px");
		expect(screen.getByRole("button", { name: "代码字号" }).textContent).toContain("12 px");
		expect(screen.getByRole("button", { name: "终端字号" }).textContent).toContain("13 px");

		const disclosure = screen.getByTestId("typography-split-sans");
		expect(disclosure.getAttribute("aria-expanded")).toBe("false");
		expect(disclosure.textContent).toContain("分别设置界面与对话字体");
		expect(screen.queryByRole("button", { name: "界面主字体" })).toBeNull();

		const ligSwitch = screen.getByRole("switch", { name: "代码连字" });
		expect(ligSwitch.getAttribute("aria-checked")).toBe("false");
		expect(screen.getByText("=> !=")).toBeTruthy();
	});

	it("unified sans pickers update both UI and prose fonts and their CSS variables", async () => {
		stubOfflineFonts();
		render(<TypographyTable />);

		await chooseOption("主字体", "Inter");
		expect(loadTypographyPrefs()).toMatchObject({ uiFont: "Inter", proseFont: "Inter" });
		let style = document.documentElement.style;
		expect(style.getPropertyValue("--piweb-font-ui")).toContain('"Inter"');
		expect(style.getPropertyValue("--piweb-font-prose")).toContain('"Inter"');
		expect(screen.getByRole("button", { name: "主字体" }).textContent).toContain("Inter");

		await chooseOption("中文字体", "Noto Sans SC");
		expect(loadTypographyPrefs()).toMatchObject({ uiCjkFont: "Noto Sans SC", proseCjkFont: "Noto Sans SC" });
		style = document.documentElement.style;
		expect(style.getPropertyValue("--piweb-font-ui")).toContain('"Noto Sans SC"');
		expect(style.getPropertyValue("--piweb-font-prose")).toContain('"Noto Sans SC"');

		expect(getResetButton().disabled).toBe(false);
	});

	it("split-sans disclosure allows independent UI and chat fonts and syncs chat fonts on collapse", async () => {
		stubOfflineFonts();
		render(<TypographyTable />);

		const disclosure = screen.getByTestId("typography-split-sans");
		fireEvent.click(disclosure);
		expect(disclosure.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("typography-split-sans-grid")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "主字体" })).toBeNull();
		expect(screen.queryByRole("button", { name: "中文字体" })).toBeNull();
		expect(screen.getByRole("button", { name: "界面主字体" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "界面中文字体" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "对话主字体" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "对话中文字体" })).toBeTruthy();

		await chooseOption("对话主字体", "Inter");
		expect(loadTypographyPrefs()).toMatchObject({ uiFont: null, proseFont: "Inter" });
		expect(document.documentElement.style.getPropertyValue("--piweb-font-prose")).toContain('"Inter"');
		expect(document.documentElement.style.getPropertyValue("--piweb-font-ui")).not.toContain('"Inter"');

		await chooseOption("对话中文字体", "Noto Sans SC");
		expect(loadTypographyPrefs()).toMatchObject({ uiCjkFont: null, proseCjkFont: "Noto Sans SC" });
		expect(document.documentElement.style.getPropertyValue("--piweb-font-prose")).toContain('"Noto Sans SC"');
		expect(document.documentElement.style.getPropertyValue("--piweb-font-ui")).not.toContain('"Noto Sans SC"');

		await chooseOption("界面主字体", "SF Pro Text");
		expect(loadTypographyPrefs()).toMatchObject({ uiFont: "SF Pro Text", proseFont: "Inter" });

		fireEvent.click(disclosure);
		expect(disclosure.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("typography-split-sans-grid")).toBeNull();
		// Collapsing aligns chat fonts with the UI fonts so unified pickers stay accurate.
		expect(loadTypographyPrefs()).toMatchObject({
			uiFont: "SF Pro Text",
			proseFont: "SF Pro Text",
			uiCjkFont: null,
			proseCjkFont: null,
		});
		expect(screen.getByRole("button", { name: "主字体" }).textContent).toContain("SF Pro Text");
		expect(screen.getByRole("button", { name: "中文字体" }).textContent).toContain("自动跟随系统");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-prose")).toContain('"SF Pro Text"');
	});

	it("auto-expands split-sans when existing or external prefs differ", () => {
		stubOfflineFonts();
		saveTypographyPrefs({ uiFont: "Inter", proseFont: "Georgia" });
		render(<TypographyTable />);
		expect(screen.getByTestId("typography-split-sans").getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("button", { name: "界面主字体" }).textContent).toContain("Inter");
		expect(screen.getByRole("button", { name: "对话主字体" }).textContent).toContain("Georgia");
		cleanup();

		localStorage.clear();
		render(<TypographyTable />);
		expect(screen.getByTestId("typography-split-sans").getAttribute("aria-expanded")).toBe("false");
		localStorage.setItem("piweb.typography", JSON.stringify({ uiFont: "Inter", proseFont: "Segoe UI" }));
		act(() => {
			window.dispatchEvent(new StorageEvent("storage", { key: "piweb.typography" }));
		});
		expect(screen.getByTestId("typography-split-sans").getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("button", { name: "界面主字体" }).textContent).toContain("Inter");
		expect(screen.getByRole("button", { name: "对话主字体" }).textContent).toContain("Segoe UI");
	});

	it("configures the monospace system: code font, CJK fallback, size bounds, terminal override, and ligatures", async () => {
		stubOfflineFonts();
		render(<TypographyTable />);

		await chooseOption("等宽字体", "JetBrains Mono");
		expect(loadTypographyPrefs().codeFont).toBe("JetBrains Mono");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).toContain('"JetBrains Mono"');

		await chooseOption("等宽中文回退", "Noto Sans SC");
		expect(loadTypographyPrefs().codeCjkFont).toBe("Noto Sans SC");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).toContain('"Noto Sans SC"');

		const codeSizes = readAndPickOption("代码字号", "14 px");
		expect(codeSizes[0]).toBe(`${TYPOGRAPHY_BOUNDS.codeSize.min} px`);
		expect(codeSizes.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.codeSize.max} px`);
		expect(codeSizes).toHaveLength(TYPOGRAPHY_BOUNDS.codeSize.max - TYPOGRAPHY_BOUNDS.codeSize.min + 1);
		expect(loadTypographyPrefs().codeSize).toBe(14);
		expect(document.documentElement.style.getPropertyValue("--piweb-code-font-size")).toBe("14px");

		const terminalSizes = readAndPickOption("终端字号", "15 px");
		expect(terminalSizes[0]).toBe(`${TYPOGRAPHY_BOUNDS.terminalSize.min} px`);
		expect(terminalSizes.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.terminalSize.max} px`);
		expect(terminalSizes).toHaveLength(TYPOGRAPHY_BOUNDS.terminalSize.max - TYPOGRAPHY_BOUNDS.terminalSize.min + 1);
		expect(loadTypographyPrefs().terminalSize).toBe(15);
		expect(document.documentElement.style.getPropertyValue("--piweb-terminal-font-size")).toBe("15px");

		// Terminal font inherits code monospace until overridden.
		expect(document.documentElement.style.getPropertyValue("--piweb-font-terminal")).toBe(
			document.documentElement.style.getPropertyValue("--piweb-font-code"),
		);
		await chooseOption("终端字体", "Fira Code");
		expect(loadTypographyPrefs().terminalFont).toBe("Fira Code");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-terminal")).toContain('"Fira Code"');
		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).not.toContain('"Fira Code"');

		const ligSwitch = screen.getByRole("switch", { name: "代码连字" });
		expect(ligSwitch.getAttribute("aria-checked")).toBe("false");
		fireEvent.click(ligSwitch);
		expect(ligSwitch.getAttribute("aria-checked")).toBe("true");
		expect(loadTypographyPrefs().codeLigatures).toBe(true);
		expect(document.documentElement.style.getPropertyValue("--piweb-code-ligatures")).toBe("normal");
		fireEvent.click(ligSwitch);
		expect(ligSwitch.getAttribute("aria-checked")).toBe("false");
		expect(document.documentElement.style.getPropertyValue("--piweb-code-ligatures")).toBe("none");
	});

	it("reset defaults restores every preference, CSS variable, preview, and collapses split-sans", async () => {
		stubOfflineFonts();
		render(<TypographyTable />);
		const reset = getResetButton();
		expect(reset.disabled).toBe(true);

		await chooseOption("主字体", "Inter");
		await chooseOption("中文字体", "Noto Sans SC");
		readAndPickOption("界面字号", "14 px");
		readAndPickOption("对话字号", "18 px");
		await chooseOption("等宽字体", "JetBrains Mono");
		await chooseOption("等宽中文回退", "Noto Sans SC");
		readAndPickOption("代码字号", "14 px");
		readAndPickOption("终端字号", "15 px");
		await chooseOption("终端字体", "Fira Code");
		fireEvent.click(screen.getByRole("switch", { name: "代码连字" }));
		fireEvent.click(screen.getByTestId("typography-split-sans"));
		await chooseOption("对话主字体", "SF Pro Text");

		expect(loadTypographyPrefs()).toEqual({
			uiFont: "Inter",
			uiCjkFont: "Noto Sans SC",
			uiSize: 14,
			proseFont: "SF Pro Text",
			proseCjkFont: "Noto Sans SC",
			proseSize: 18,
			codeFont: "JetBrains Mono",
			codeCjkFont: "Noto Sans SC",
			codeSize: 14,
			terminalFont: "Fira Code",
			terminalSize: 15,
			codeLigatures: true,
		});
		expect(reset.disabled).toBe(false);
		expect(screen.getByTestId("preview-ui-badge").textContent).toBe("界面 14px");
		expect(document.documentElement.style.getPropertyValue("--piweb-chat-font-size")).toBe("18px");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-prose")).toContain('"SF Pro Text"');

		fireEvent.click(reset);

		expect(loadTypographyPrefs()).toEqual(DEFAULT_PREFS);
		expect(reset.disabled).toBe(true);
		const disclosure = screen.getByTestId("typography-split-sans");
		expect(disclosure.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("typography-split-sans-grid")).toBeNull();
		expect(screen.getByTestId("preview-ui-badge").textContent).toBe("界面 13px");
		expect(screen.getByRole("button", { name: "主字体" }).textContent).toContain("系统默认（无衬线）");
		expect(screen.getByRole("button", { name: "中文字体" }).textContent).toContain("自动跟随系统");
		expect(screen.getByRole("button", { name: "等宽字体" }).textContent).toContain("系统默认（等宽）");
		expect(screen.getByRole("button", { name: "终端字体" }).textContent).toContain("跟随代码等宽");
		expect(screen.getByRole("switch", { name: "代码连字" }).getAttribute("aria-checked")).toBe("false");

		const style = document.documentElement.style;
		expect(style.getPropertyValue("--dsh-content-font-size")).toBe("13px");
		expect(style.getPropertyValue("--dsh-content-font-delta")).toBe("0px");
		expect(style.getPropertyValue("--piweb-chat-font-size")).toBe("15px");
		expect(style.getPropertyValue("--piweb-code-font-size")).toBe("12px");
		expect(style.getPropertyValue("--piweb-terminal-font-size")).toBe("13px");
		expect(style.getPropertyValue("--piweb-code-ligatures")).toBe("none");
		expect(style.getPropertyValue("--piweb-font-ui")).not.toContain('"Inter"');
		expect(style.getPropertyValue("--piweb-font-ui")).not.toContain('"Noto Sans SC"');
		expect(style.getPropertyValue("--piweb-font-prose")).toBe(style.getPropertyValue("--piweb-font-ui"));
		expect(style.getPropertyValue("--piweb-font-code")).not.toContain('"JetBrains Mono"');
		expect(style.getPropertyValue("--piweb-font-terminal")).toBe(style.getPropertyValue("--piweb-font-code"));
	});

	it("hydrates font catalogs from /api/fonts and keeps silent fallback when offline", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					success: true,
					data: {
						sans: ["Host Sans Display"],
						cjk: ["Host CJK"],
						mono: ["Host Mono Code"],
						source: "host",
					},
				}),
			),
		);
		const { unmount } = render(<TypographyTable />);
		await chooseOption("等宽字体", "Host Mono Code");
		expect(loadTypographyPrefs().codeFont).toBe("Host Mono Code");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).toContain('"Host Mono Code"');
		unmount();

		localStorage.clear();
		stubOfflineFonts();
		render(<TypographyTable />);
		fireEvent.click(screen.getByRole("button", { name: "主字体" }));
		expect(screen.getByRole("option", { name: "系统默认（无衬线）" })).toBeTruthy();
		expect(screen.getByRole("option", { name: "Inter" })).toBeTruthy();
		expect(screen.getByRole("option", { name: "Segoe UI" })).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("syncs preview and controls with external typography changes", () => {
		stubOfflineFonts();
		render(<TypographyTable />);
		expect(getResetButton().disabled).toBe(true);

		act(() => {
			saveTypographyPrefs({ uiSize: 15, proseSize: 18, codeSize: 14, terminalSize: 15, codeLigatures: true });
		});
		expect(screen.getByTestId("preview-ui-badge").textContent).toBe("界面 15px");
		expect(screen.getByRole("button", { name: "界面字号" }).textContent).toContain("15 px");
		expect(screen.getByRole("button", { name: "对话字号" }).textContent).toContain("18 px");
		expect(screen.getByRole("button", { name: "代码字号" }).textContent).toContain("14 px");
		expect(screen.getByRole("button", { name: "终端字号" }).textContent).toContain("15 px");
		expect(screen.getByRole("switch", { name: "代码连字" }).getAttribute("aria-checked")).toBe("true");
		expect(getResetButton().disabled).toBe(false);

		localStorage.setItem("piweb.typography", JSON.stringify({ uiSize: 16, codeLigatures: false }));
		act(() => {
			window.dispatchEvent(new StorageEvent("storage", { key: "piweb.typography" }));
		});
		expect(screen.getByTestId("preview-ui-badge").textContent).toBe("界面 16px");
		expect(screen.getByRole("switch", { name: "代码连字" }).getAttribute("aria-checked")).toBe("false");
	});

	it("never displays fake theme-font copy in either locale", () => {
		stubOfflineFonts();
		const { unmount } = render(<TypographyTable />);
		const zhText = document.body.textContent ?? "";
		expect(zhText).not.toContain("主题的字体");
		expect(zhText).not.toContain("Theme font");
		expect(screen.getByRole("button", { name: "主字体" }).textContent).toContain("系统默认（无衬线）");
		expect(screen.getByRole("button", { name: "等宽字体" }).textContent).toContain("系统默认（等宽）");
		unmount();

		render(
			<I18nProvider initialLang="en">
				<TypographyTable />
			</I18nProvider>,
		);
		const enText = document.body.textContent ?? "";
		expect(enText).not.toContain("Theme font");
		expect(enText).not.toContain("主题的字体");

		const source = fs.readFileSync(path.join(process.cwd(), "src/components/settings/TypographyTable.tsx"), "utf8");
		expect(source).not.toContain("主题的字体");
		expect(source).not.toContain("Theme font");
		expect(source).not.toContain("themeFont");
	});

	it("replaces old FontSizeStepper in GeneralSection with the PiWeb-native typography region", async () => {
		vi.stubGlobal("fetch", vi.fn(async (url: string) => {
			if (url === "/api/pi-settings") {
				return Response.json({
					success: true,
					data: {
						compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
						retry: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
						steeringMode: "one-at-a-time",
						followUpMode: "one-at-a-time",
						httpProxy: "",
					},
				});
			}
			if (url === "/api/version") return Response.json({ success: true, data: { piWeb: "0.5.0", piEngine: "1.0" } });
			if (url === "/api/web-auth") return Response.json({ success: true, data: { enabled: false } });
			if (url === "/api/fonts") return Response.json({ success: false }, { status: 404 });
			throw new Error(`Unexpected URL ${url}`);
		}));

		render(<GeneralSection lang="zh" setLang={vi.fn()} />);

		await waitFor(() => expect(screen.getByRole("region", { name: "字体与排版设置" })).toBeTruthy());
		expect(screen.getByTestId("typography-settings")).toBeTruthy();
		expect(screen.getByTestId("typography-preview")).toBeTruthy();
		expect(screen.queryByRole("table")).toBeNull();
		expect(screen.queryByRole("button", { name: "decrease font size" })).toBeNull();
		expect(screen.queryByRole("button", { name: "increase font size" })).toBeNull();
		expect(screen.getByRole("switch", { name: "代码连字" })).toBeTruthy();
		expect(screen.getByTestId("preview-ui-badge").textContent).toBe("界面 13px");
	});

	it("localizes labels across locales and exposes exact UI/Prose/Code/Terminal size bounds", () => {
		stubOfflineFonts();
		render(
			<I18nProvider initialLang="en">
				<TypographyTable />
			</I18nProvider>,
		);

		expect(screen.getByRole("region", { name: "Typography settings" })).toBeTruthy();
		expect(screen.queryByRole("table")).toBeNull();
		expect(screen.getByText("Live preview")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Reset defaults" })).toBeTruthy();
		expect(screen.getByText("UI & chat prose")).toBeTruthy();
		expect(screen.getByText("Code & terminal")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Primary font" }).textContent).toContain("System default (sans)");
		expect(screen.getByRole("button", { name: "CJK font" }).textContent).toContain("Follow system");
		expect(screen.getByRole("button", { name: "Monospace font" }).textContent).toContain("System default (mono)");
		expect(screen.getByRole("button", { name: "Monospace CJK fallback" }).textContent).toContain("Follow system");
		expect(screen.getByRole("button", { name: "Terminal font" }).textContent).toContain("Follow code font");
		const disclosure = screen.getByTestId("typography-split-sans");
		expect(disclosure.textContent).toContain("Customize UI and chat fonts separately");
		expect(screen.getByRole("switch", { name: "Code ligatures" }).getAttribute("aria-checked")).toBe("false");

		const uiOptions = readAndPickOption("UI size", "14 px");
		expect(uiOptions).toEqual(["12 px", "13 px", "14 px", "15 px", "16 px"]);
		const chatOptions = readAndPickOption("Chat size", "18 px");
		expect(chatOptions[0]).toBe(`${TYPOGRAPHY_BOUNDS.proseSize.min} px`);
		expect(chatOptions.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.proseSize.max} px`);
		const codeOptions = readAndPickOption("Code size", "13 px");
		expect(codeOptions[0]).toBe(`${TYPOGRAPHY_BOUNDS.codeSize.min} px`);
		expect(codeOptions.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.codeSize.max} px`);
		const terminalOptions = readAndPickOption("Terminal size", "14 px");
		expect(terminalOptions[0]).toBe(`${TYPOGRAPHY_BOUNDS.terminalSize.min} px`);
		expect(terminalOptions.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.terminalSize.max} px`);
		expect(loadTypographyPrefs()).toMatchObject({ uiSize: 14, proseSize: 18, codeSize: 13, terminalSize: 14 });

		fireEvent.click(disclosure);
		expect(disclosure.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("button", { name: "UI primary font" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Chat primary font" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "UI CJK font" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "Chat CJK font" })).toBeTruthy();
	});

	it("uses PiWeb tokens and responsive CSS without legacy table markup or horizontal scroll", () => {
		const css = fs.readFileSync(path.join(process.cwd(), "src/components/settings/TypographyTable.module.css"), "utf8");
		const source = fs.readFileSync(path.join(process.cwd(), "src/components/settings/TypographyTable.tsx"), "utf8");
		expect(source).not.toContain("<table");
		expect(css).not.toContain("min-width: 480px");
		expect(css).not.toContain("overflow-x");
		expect(css).toContain("@media (max-width: 540px)");
		expect(css).toContain("@media (max-width: 840px), (pointer: coarse)");
		expect(css).toContain("splitSansReveal");
		expect(css).toContain("var(--pw-radius-card");
		expect(css).toContain("var(--dsw-bg-elevated)");

		const globalsCss = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
		expect(globalsCss).toContain("--piweb-font-ui");
		expect(globalsCss).toContain("--piweb-font-prose");
		expect(globalsCss).toContain("--piweb-font-code");
		expect(globalsCss).toContain("--piweb-code-font-size");
		expect(globalsCss).toContain("--piweb-code-ligatures");
		expect(globalsCss).toContain("font-variant-ligatures: var(--piweb-code-ligatures, none)");
	});
});
