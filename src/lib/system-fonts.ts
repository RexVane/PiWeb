/**
 * Host installed font discovery for typography settings.
 *
 * Discovery is best-effort, read-only and bounded (~2.5s) so opening settings
 * never blocks on a slow registry / fontconfig / filesystem. Results are cached
 * in memory for 10 minutes; on failure we return curated cross-platform presets.
 */
import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SystemFontCatalog } from "@/lib/typography-contract";

export const SYSTEM_FONTS_CACHE_TTL_MS = 10 * 60 * 1000;
const DISCOVERY_TIMEOUT_MS = 2500;

const WINDOWS_FONT_KEYS = [
	"HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
	"HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
] as const;

const MACOS_FONT_DIRS = [
	"/System/Library/Fonts",
	"/System/Library/Fonts/Supplemental",
	"/Library/Fonts",
	join(homedir(), "Library", "Fonts"),
] as const;

const STYLE_TOKENS = "(?:bold|italic|regular|light|medium|semibold|semi\\s*bold|thin|black|heavy|extrabold|extra\\s*bold|extralight|extra\\s*light|ultralight|ultra\\s*light|ultrabold|ultra\\s*bold|demibold|demi\\s*bold|book|oblique|normal|roman|condensed|narrow|extended|expanded|upright|slanted)";
const STYLE_SUFFIX_RE = new RegExp(`(?:\\s+${STYLE_TOKENS})+$`, "i");

const SYMBOL_FONT_RE = /^(?:wingdings?|webdings|symbol|dingbats?|marlett|monotype sorts|bookshelf symbol|segoe mdl2|segoe ui symbol|segoe ui emoji|apple symbols|apple color emoji|noto color emoji|noto sans symbols?|font awesome|material icons?|ms reference specialty|mt extra|zapf)\b/i;

const MONO_RE = /\bmono\b|monospace|\bcode\b|consolas|menlo|monaco|courier|\bfira\b(?!\s*sans)|jetbrains|cascadia|\bhack\b|meslo|inconsolata|iosevka|nerd font|sf mono|liberation mono|dejavu sans mono|ubuntu mono|cutive mono|anonymous pro|ibm plex|roboto mono|droid sans mono|space mono|overpass mono|\bpt mono\b|oxygen mono|lucida console|fixedsys|andale mono|bitstream vera|sarasa mono|sauce code|proggy|gohufont|terminus/i;

const CJK_RE = /pingfang|yahei|simhei|simsun|nsimsun|kaiti|fangsong|dengxian|jhenghei|noto\s+(?:sans|serif)\s+(?:sc|tc|jp|kr|cjk)|source han|sarasa|lxgw|wenquanyi|\bwqy\b|songti|heiti|hiragino|harmonyos|\bmi\s*sans\b|misans|alibaba|苹方|雅黑|宋体|黑体|楷体|仿宋|等线|思源|霞鹜|更纱|stsong|stkaiti|stfangsong|sthei|mingliu|pmingliu|ms mincho|ms gothic|meiryo|yu gothic|yumincho|ar pl|ukai|uming|\bcjk\b|hanazono|ipaex|ipag|takao|vl gothic/i;

const FALLBACK_SANS = [
	"Arial",
	"DejaVu Sans",
	"Helvetica Neue",
	"Inter",
	"Liberation Sans",
	"Noto Sans",
	"Roboto",
	"Segoe UI",
	"Tahoma",
	"Verdana",
];
const FALLBACK_CJK = [
	"Hiragino Sans GB",
	"LXGW WenKai",
	"Microsoft YaHei",
	"Noto Sans CJK SC",
	"PingFang SC",
	"Source Han Sans SC",
	"WenQuanYi Micro Hei",
];
const FALLBACK_MONO = [
	"Cascadia Code",
	"Consolas",
	"DejaVu Sans Mono",
	"Fira Code",
	"JetBrains Mono",
	"Liberation Mono",
	"Menlo",
	"Monaco",
	"Noto Sans Mono CJK SC",
	"SF Mono",
	"Ubuntu Mono",
];

let cache: { catalog: SystemFontCatalog; expiresAt: number } | null = null;
let inflight: Promise<SystemFontCatalog> | null = null;

function sortNames(names: Iterable<string>): string[] {
	return [...names].sort((a, b) => a.localeCompare(b, "en"));
}

function extractRegistryValueName(line: string): string {
	const idx = line.indexOf("REG_SZ");
	return idx < 0 ? line : line.slice(0, idx);
}

/**
 * Normalize raw OS font strings (registry query lines, fontconfig `family`
 * output, or plain font names) into clean deduplicated family names.
 *
 * Handles Windows `(TrueType)` / `(OpenType)` annotations, `&`/`,` compound
 * entries, `@`-prefixed vertical fonts, and trailing style suffixes such as
 * `Bold Italic`, `Regular`, `Light`, `SemiBold`, `Medium`, `Thin`, `Black`.
 */
export function normalizeSystemFontNames(rawNames: string[]): string[] {
	const result = new Set<string>();
	for (const raw of rawNames) {
		if (typeof raw !== "string") continue;
		for (const line of raw.split(/\r?\n/)) {
			const value = extractRegistryValueName(line).trim();
			if (!value || value.startsWith("HKEY_") || /^\(Default\)/i.test(value)) continue;
			for (const part of value.split(/[&,]/)) {
				let name = part
					.trim()
					.replace(/^@+/, "")
					.replace(/\([^)]*\)/g, " ")
					.replace(/[-_]+/g, " ")
					.replace(/\s+/g, " ")
					.trim()
					.replace(STYLE_SUFFIX_RE, "")
					.trim();
				// Symbols / icon fonts (Wingdings, Segoe UI Emoji, …) are not usable text faces.
				if (!name || name.length > 100 || !/\p{L}/u.test(name) || SYMBOL_FONT_RE.test(name)) continue;
				result.add(name);
			}
		}
	}
	return sortNames(result);
}

/** Pure classification helper: accepts raw OS names and returns sorted, deduplicated buckets. */
export function classifySystemFonts(rawNames: string[]): Omit<SystemFontCatalog, "source"> {
	const sans = new Set<string>();
	const cjk = new Set<string>();
	const mono = new Set<string>();

	for (const name of normalizeSystemFontNames(rawNames)) {
		if (MONO_RE.test(name)) mono.add(name);
		else if (CJK_RE.test(name)) cjk.add(name);
		else sans.add(name);
	}

	return { sans: sortNames(sans), cjk: sortNames(cjk), mono: sortNames(mono) };
}

function fallbackCatalog(): SystemFontCatalog {
	return { ...classifySystemFonts([...FALLBACK_SANS, ...FALLBACK_CJK, ...FALLBACK_MONO]), source: "fallback" };
}

function runCommand(command: string, args: string[]): Promise<string> {
	return new Promise((resolve, reject) => {
		try {
			execFile(
				command,
				args,
				{ timeout: DISCOVERY_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
				(error, stdout) => {
					if (error) reject(error);
					else resolve(stdout);
				},
			);
		} catch (error) {
			reject(error);
		}
	});
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => {
			timer = setTimeout(() => reject(new Error("host font discovery timed out")), DISCOVERY_TIMEOUT_MS);
		}),
	]).finally(() => {
		if (timer !== undefined) clearTimeout(timer);
	});
}

async function discoverWindows(): Promise<string[]> {
	const results = await Promise.allSettled(
		WINDOWS_FONT_KEYS.map((key) => withTimeout(runCommand("reg", ["query", key]))),
	);
	return results.flatMap((result) => (result.status === "fulfilled" ? result.value.split(/\r?\n/) : []));
}

async function discoverDarwin(): Promise<string[]> {
	const lists = await Promise.allSettled(
		MACOS_FONT_DIRS.map(async (dir) => withTimeout(readdir(dir))),
	);
	return lists.flatMap((result) =>
		result.status === "fulfilled"
			? result.value.filter((entry) => /\.(?:ttf|otf|ttc|dfont)$/i.test(entry))
			: [],
	);
}

async function discoverLinux(): Promise<string[]> {
	const stdout = await withTimeout(runCommand("fc-list", [":", "family"]));
	return stdout.split(/\r?\n/);
}

async function discoverHostFonts(): Promise<SystemFontCatalog> {
	const platform = typeof process !== "undefined" ? process.platform : "";
	let rawNames: string[] = [];
	try {
		if (platform === "win32") rawNames = await discoverWindows();
		else if (platform === "darwin") rawNames = await discoverDarwin();
		else if (platform === "linux") rawNames = await discoverLinux();
	} catch {
		// Best-effort discovery: fall back to presets below.
	}

	const buckets = classifySystemFonts(rawNames);
	if (!buckets.sans.length && !buckets.cjk.length && !buckets.mono.length) return fallbackCatalog();
	return { ...buckets, source: "host" };
}

/** Returns the cached host font catalog, discovering it at most once per TTL. */
export async function listSystemFonts(): Promise<SystemFontCatalog> {
	const now = Date.now();
	if (cache && now < cache.expiresAt) return cache.catalog;
	if (!inflight) {
		inflight = discoverHostFonts()
			.then((catalog) => {
				cache = { catalog, expiresAt: Date.now() + SYSTEM_FONTS_CACHE_TTL_MS };
				return catalog;
			})
			.finally(() => {
				inflight = null;
			});
	}
	return inflight;
}

/** Clears the in-memory cache (mainly for tests and settings refresh). */
export function clearSystemFontsCache(): void {
	cache = null;
	inflight = null;
}
