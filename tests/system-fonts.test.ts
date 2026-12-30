import { execFile } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	classifySystemFonts,
	clearSystemFontsCache,
	listSystemFonts,
	normalizeSystemFontNames,
	SYSTEM_FONTS_CACHE_TTL_MS,
} from "@/lib/system-fonts";
import { GET } from "@/app/api/fonts/route";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

const mockExecFile = vi.mocked(execFile);
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");

function setPlatform(platform: string) {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

function stubExecFile(stdout: string | Error) {
	mockExecFile.mockImplementation(((...args: unknown[]) => {
		const callback = args[args.length - 1] as (error: Error | null, out: string) => void;
		if (stdout instanceof Error) callback(stdout, "");
		else callback(null, stdout);
		return {} as unknown;
	}) as typeof execFile);
}

beforeEach(() => {
	clearSystemFontsCache();
	mockExecFile.mockReset();
	setPlatform("win32");
});

afterEach(() => {
	clearSystemFontsCache();
	mockExecFile.mockReset();
	vi.useRealTimers();
	if (realPlatform) Object.defineProperty(process, "platform", realPlatform);
});

describe("system font normalization", () => {
	it("strips @ prefixes, (TrueType)/(OpenType) tags, style suffixes and & compound entries", () => {
		const raw = [
			"    Arial (TrueType)    REG_SZ    arial.ttf",
			"    @Microsoft YaHei (TrueType)    REG_SZ    msyh.ttc",
			"    Consolas & Consolas Bold (TrueType)    REG_SZ    consola.ttf",
			"    Segoe UI Semibold Italic (TrueType)    REG_SZ    segoeuib.ttf",
			"    Noto Sans CJK SC (OpenType)    REG_SZ    NotoSansCJKsc-Regular.otf",
			"    Wingdings (TrueType)    REG_SZ    wingding.ttf",
			"    (Default)    REG_SZ    C:\\Windows\\Fonts",
			"HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
			"    12345 (TrueType)    REG_SZ    numbers.ttf",
		];
		expect(normalizeSystemFontNames(raw)).toEqual([
			"Arial",
			"Consolas",
			"Microsoft YaHei",
			"Noto Sans CJK SC",
			"Segoe UI",
		]);
	});

	it("strips Bold Italic, Regular, Light, Medium, Thin, Black and splits fc-list comma families", () => {
		expect(normalizeSystemFontNames([
			"Inter Bold Italic,Inter Light,Inter Regular",
			"JetBrains Mono Medium",
			"Fira Code Thin",
			"Cascadia Code Black",
		])).toEqual([
			"Cascadia Code",
			"Fira Code",
			"Inter",
			"JetBrains Mono",
		]);
	});
});

describe("classifySystemFonts", () => {
	it("classifies deduplicated names into sorted sans / cjk / mono buckets", () => {
		const buckets = classifySystemFonts([
			"Segoe UI",
			"Arial",
			"Microsoft YaHei",
			"Microsoft YaHei Bold",
			"PingFang SC",
			"苹方",
			"Consolas",
			"JetBrains Mono",
			"Fira Code",
			"Noto Sans Mono CJK SC",
			"Sarasa Mono SC",
			"Arial Regular",
			"Segoe UI Symbol",
		]);
		expect(buckets.sans).toEqual(["Arial", "Segoe UI"]);
		expect(buckets.cjk).toEqual(["Microsoft YaHei", "PingFang SC", "苹方"]);
		expect(buckets.mono).toEqual([
			"Consolas",
			"Fira Code",
			"JetBrains Mono",
			"Noto Sans Mono CJK SC",
			"Sarasa Mono SC",
		]);
	});

	it("classifies CJK and monospace keywords across platforms", () => {
		const buckets = classifySystemFonts([
			"LXGW WenKai",
			"Source Han Sans SC",
			"Noto Sans SC",
			"HarmonyOS Sans SC",
			"MiSans",
			"WenQuanYi Micro Hei",
			"Menlo",
			"Monaco",
			"Cascadia Code",
			"Iosevka",
			"Hack",
			"MesloLGS Nerd Font",
			"Inconsolata",
			"Ubuntu Mono",
			"Helvetica Neue",
		]);
		expect(buckets.cjk).toEqual([
			"HarmonyOS Sans SC",
			"LXGW WenKai",
			"MiSans",
			"Noto Sans SC",
			"Source Han Sans SC",
			"WenQuanYi Micro Hei",
		]);
		expect(buckets.mono).toEqual([
			"Cascadia Code",
			"Hack",
			"Inconsolata",
			"Iosevka",
			"Menlo",
			"MesloLGS Nerd Font",
			"Monaco",
			"Ubuntu Mono",
		]);
		expect(buckets.sans).toEqual(["Helvetica Neue"]);
	});
});

describe("listSystemFonts", () => {
	it("discovers host fonts on Windows and returns source: host", async () => {
		stubExecFile([
			"    Arial (TrueType)    REG_SZ    arial.ttf",
			"    Microsoft YaHei (TrueType)    REG_SZ    msyh.ttc",
			"    Consolas (TrueType)    REG_SZ    consola.ttf",
		].join("\n"));
		const catalog = await listSystemFonts();
		expect(catalog.source).toBe("host");
		expect(catalog.sans).toContain("Arial");
		expect(catalog.cjk).toContain("Microsoft YaHei");
		expect(catalog.mono).toContain("Consolas");
		expect(mockExecFile.mock.calls.map((call) => call[0])).toEqual(["reg", "reg"]);
	});

	it("caches the catalog for 10 minutes and honors clearSystemFontsCache()", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
		stubExecFile("    Arial (TrueType)    REG_SZ    arial.ttf");

		const first = await listSystemFonts();
		const second = await listSystemFonts();
		expect(second).toBe(first);
		expect(mockExecFile).toHaveBeenCalledTimes(2); // HKLM + HKCU once

		clearSystemFontsCache();
		await listSystemFonts();
		expect(mockExecFile).toHaveBeenCalledTimes(4);

		vi.advanceTimersByTime(SYSTEM_FONTS_CACHE_TTL_MS + 1);
		await listSystemFonts();
		expect(mockExecFile).toHaveBeenCalledTimes(6);
	});

	it("returns curated fallback presets when OS discovery fails", async () => {
		stubExecFile(new Error("reg failed"));
		const catalog = await listSystemFonts();
		expect(catalog.source).toBe("fallback");
		expect(catalog.sans).toContain("Segoe UI");
		expect(catalog.cjk).toContain("Microsoft YaHei");
		expect(catalog.mono).toContain("Consolas");
		expect(catalog.sans).toEqual([...catalog.sans].sort((a, b) => a.localeCompare(b, "en")));
	});

	it("returns fallback presets when discovery returns no usable fonts", async () => {
		stubExecFile("    Wingdings (TrueType)    REG_SZ    wingding.ttf\n");
		const catalog = await listSystemFonts();
		expect(catalog.source).toBe("fallback");
		expect(catalog.mono.length).toBeGreaterThan(0);
	});

	it("supports linux fc-list and gracefully falls back on unsupported platforms", async () => {
		setPlatform("linux");
		stubExecFile("DejaVu Sans,DejaVu Sans Mono\nNoto Sans CJK SC\n");
		const linux = await listSystemFonts();
		expect(linux.source).toBe("host");
		expect(linux.mono).toContain("DejaVu Sans Mono");
		expect(linux.cjk).toContain("Noto Sans CJK SC");
		expect(mockExecFile.mock.calls[0][0]).toBe("fc-list");

		clearSystemFontsCache();
		setPlatform("freebsd");
		const other = await listSystemFonts();
		expect(other.source).toBe("fallback");
		expect(mockExecFile).toHaveBeenCalledTimes(1);
	});

	it("serves the catalog from GET /api/fonts", async () => {
		stubExecFile("    Arial (TrueType)    REG_SZ    arial.ttf");
		const response = await GET();
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.success).toBe(true);
		expect(body.data.source).toBe("host");
		expect(body.data.sans).toContain("Arial");
	});
});
