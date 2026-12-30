// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-delta")).toBe("1px");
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
		expect(style.getPropertyValue("--dsh-content-font-delta")).toBe("-1px");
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
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-delta")).toBe("-1px");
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
		expect(document.documentElement.style.getPropertyValue("--dsh-content-font-delta")).toBe("2px");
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

describe("TypographyTable component & GeneralSection integration", () => {
	it("renders Kettu 4x3 table layout with static terminal CJK cell and ligatures switch", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					success: true,
					data: {
						sans: ["Inter", "SF Pro Text"],
						cjk: ["PingFang SC", "Noto Sans SC"],
						mono: ["JetBrains Mono", "Fira Code"],
						source: "host",
					},
				}),
			),
		);

		render(<TypographyTable />);

		const table = screen.getByRole("table", { name: "字体与字号设置" });
		expect(within(table).getByRole("columnheader", { name: "字体" })).toBeTruthy();
		expect(within(table).getByRole("columnheader", { name: "中文字体" })).toBeTruthy();
		expect(within(table).getByRole("columnheader", { name: "字号" })).toBeTruthy();

		expect(within(table).getByRole("rowheader", { name: "界面" })).toBeTruthy();
		expect(within(table).getByRole("rowheader", { name: "回复" })).toBeTruthy();
		expect(within(table).getByRole("rowheader", { name: "代码" })).toBeTruthy();
		expect(within(table).getByRole("rowheader", { name: "终端" })).toBeTruthy();

		// Terminal row has Code font select, static muted text (not a button), and 13 px size select
		expect(screen.getByRole("button", { name: "终端 字体" }).textContent).toContain("代码字体");
		expect(screen.queryByRole("button", { name: "终端 中文字体" })).toBeNull();
		expect(screen.getByText("跟代码一样")).toBeTruthy();
		expect(screen.getByRole("button", { name: "终端 字号" }).textContent).toContain("13 px");

		// Ligatures toggle defaults off
		const ligSwitch = screen.getByRole("switch", { name: "代码连字" });
		expect(ligSwitch.getAttribute("aria-checked")).toBe("false");

		// Wait for /api/fonts catalog hydration and pick a host font
		const codeFontTrigger = screen.getByRole("button", { name: "代码 字体" });
		await waitFor(() => {
			fireEvent.click(codeFontTrigger);
			expect(screen.getByRole("option", { name: "JetBrains Mono" })).toBeTruthy();
		});
		fireEvent.click(screen.getByRole("option", { name: "JetBrains Mono" }));

		expect(loadTypographyPrefs().codeFont).toBe("JetBrains Mono");
		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).toContain('"JetBrains Mono"');

		// Verify bounds for terminal size (9..24 px)
		fireEvent.click(screen.getByRole("button", { name: "终端 字号" }));
		const termSizeOptions = screen.getAllByRole("option").map((el) => el.textContent?.trim());
		expect(termSizeOptions[0]).toBe(`${TYPOGRAPHY_BOUNDS.terminalSize.min} px`);
		expect(termSizeOptions.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.terminalSize.max} px`);
		fireEvent.click(screen.getByRole("option", { name: "15 px" }));
		expect(loadTypographyPrefs().terminalSize).toBe(15);

		// Toggle code ligatures on
		fireEvent.click(ligSwitch);
		expect(ligSwitch.getAttribute("aria-checked")).toBe("true");
		expect(document.documentElement.style.getPropertyValue("--piweb-code-ligatures")).toBe("normal");
	});

	it("falls back silently to curated system presets when /api/fonts fails", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
		render(<TypographyTable />);

		fireEvent.click(screen.getByRole("button", { name: "界面 字体" }));
		await waitFor(() => expect(screen.getByRole("option", { name: "Inter" })).toBeTruthy());
		expect(screen.getByRole("option", { name: "Segoe UI" })).toBeTruthy();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("replaces old FontSizeStepper in GeneralSection with TypographyTable", async () => {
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

		await waitFor(() => expect(screen.getByRole("table", { name: "字体与字号设置" })).toBeTruthy());
		expect(screen.queryByRole("button", { name: "decrease font size" })).toBeNull();
		expect(screen.queryByRole("button", { name: "increase font size" })).toBeNull();
		expect(screen.getByRole("switch", { name: "代码连字" })).toBeTruthy();
	});

	it("exposes exact UI/Prose/Code size bounds, localizes across locales, and wires CSS tokens in globals.css", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));

		render(
			<I18nProvider initialLang="en">
				<TypographyTable />
			</I18nProvider>,
		);

		const uiSizeBtn = screen.getByRole("button", { name: "UI Size" });
		fireEvent.click(uiSizeBtn);
		expect(screen.getAllByRole("option").map((el) => el.textContent?.trim())).toEqual([
			"12 px",
			"13 px",
			"14 px",
			"15 px",
			"16 px",
		]);
		fireEvent.click(screen.getByRole("option", { name: "14 px" }));

		fireEvent.click(screen.getByRole("button", { name: "Prose Size" }));
		const proseOpts = screen.getAllByRole("option").map((el) => el.textContent?.trim());
		expect(proseOpts[0]).toBe(`${TYPOGRAPHY_BOUNDS.proseSize.min} px`);
		expect(proseOpts.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.proseSize.max} px`);
		fireEvent.click(screen.getByRole("option", { name: "18 px" }));

		fireEvent.click(screen.getByRole("button", { name: "Code Size" }));
		const codeOpts = screen.getAllByRole("option").map((el) => el.textContent?.trim());
		expect(codeOpts[0]).toBe(`${TYPOGRAPHY_BOUNDS.codeSize.min} px`);
		expect(codeOpts.at(-1)).toBe(`${TYPOGRAPHY_BOUNDS.codeSize.max} px`);
		fireEvent.click(screen.getByRole("option", { name: "13 px" }));

		expect(loadTypographyPrefs()).toMatchObject({ uiSize: 14, proseSize: 18, codeSize: 13 });
		expect(screen.getByText("Same as code")).toBeTruthy();

		const globalsCss = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
		expect(globalsCss).toContain("--piweb-font-ui");
		expect(globalsCss).toContain("--piweb-font-prose");
		expect(globalsCss).toContain("--piweb-font-code");
		expect(globalsCss).toContain("--piweb-code-font-size");
		expect(globalsCss).toContain("--piweb-code-ligatures");
		expect(globalsCss).toContain("font-variant-ligatures: var(--piweb-code-ligatures, none)");
	});
});
