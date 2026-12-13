/**
 * Subscription quota board visual engine: 10-step decile palette + <=10% red alert,
 * 20-cell battery bar decomposition, light/dark surface contrast derivation,
 * and reset countdown / time-pacing calculation.
 */

export const QUOTA_CELL_COUNT = 20;
export const QUOTA_DIAL_SIZE = 70;
export const QUOTA_DIAL_CX = 35;
export const QUOTA_DIAL_CY = 35;
export const QUOTA_DIAL_R = 25.4;
export const QUOTA_DIAL_C = 2 * Math.PI * QUOTA_DIAL_R;
export const QUOTA_MINI_R = 6.8;
export const QUOTA_MINI_C = 2 * Math.PI * QUOTA_MINI_R;

export const RED_ALERT_HEX = "#EF4444";

export type QuotaColorMode = "uniform" | "progressive";

export type QuotaPaletteId =
	| "indigo-7d"
	| "indigo-5h"
	| "gemini-7d"
	| "gemini-5h"
	| "shared-7d"
	| "shared-5h";

export interface QuotaPalette {
	id: string;
	segment0Hex: string;
	steps: readonly string[];
}

export interface DecileSpec {
	step: number;
	pctLabel: string;
	hex: string;
	rawHex: string;
	surfaceTone: "light" | "dark";
	isRedAlert: boolean;
	isZero: boolean;
	isUnknown: boolean;
	dialStart: string;
	dialEnd: string;
	tipDot: string;
	digitColor: string;
	orbitalStroke: string;
	baseRail: string;
	pillBg: string;
	pillBorder: string;
	pillText: string;
}

export interface CellSpec {
	activeCells: number;
	fullCells: number;
	tailRatio: number;
}

export type PaceKind = "exhausted" | "red_alert" | "surplus" | "balanced" | "fast" | "overburn";

export interface PacingMetrics {
	remainSec: number;
	totalHoursFloor: number;
	benchmarkPct?: number;
	paceKind: PaceKind | null;
	paceDiff: number | null;
	earlyExhaustHours?: number;
	earlyExhaustMultiplier?: number;
}

const POOL_PALETTES: Record<QuotaPaletteId, QuotaPalette> = {
	"indigo-7d": {
		id: "indigo-7d",
		segment0Hex: "#F5F3FF",
		steps: [RED_ALERT_HEX, "#EDE9FE", "#DDD6FE", "#C4B5FD", "#A78BFA", "#8B5CF6", "#7C3AED", "#6D28D9", "#5B21B6", "#4338CA"],
	},
	"indigo-5h": {
		id: "indigo-5h",
		segment0Hex: "#EEF2FF",
		steps: [RED_ALERT_HEX, "#E0E7FF", "#C7D2FE", "#A5B4FC", "#818CF8", "#6366F1", "#4F46E5", "#4338CA", "#3730A3", "#312E81"],
	},
	"gemini-7d": {
		id: "gemini-7d",
		segment0Hex: "#F2FDF9",
		steps: [RED_ALERT_HEX, "#E6FAF3", "#CCF4E6", "#B0EDD8", "#92E5C9", "#74DDB9", "#56D4A9", "#3CC999", "#27BA89", "#18A878"],
	},
	"gemini-5h": {
		id: "gemini-5h",
		segment0Hex: "#DAF5EC",
		steps: [RED_ALERT_HEX, "#C2EEDF", "#A3E4CE", "#82D9BC", "#62CEA9", "#44C196", "#2DB284", "#1D9F72", "#148B62", "#0F7853"],
	},
	"shared-7d": {
		id: "shared-7d",
		segment0Hex: "#FFF8F5",
		steps: [RED_ALERT_HEX, "#FDF1EB", "#FBE4D8", "#F9D6C4", "#F6C7B0", "#F3B79B", "#EFA685", "#EB9570", "#E6845B", "#DF7348"],
	},
	"shared-5h": {
		id: "shared-5h",
		segment0Hex: "#FAE0D5",
		steps: [RED_ALERT_HEX, "#F5CEBE", "#EFBCA7", "#E9AA90", "#E39778", "#DC8461", "#D4714C", "#C95F39", "#BC4F29", "#AD411E"],
	},
};

const RED_ALERT_DARK = {
	step: 1,
	pctLabel: "10%",
	hex: RED_ALERT_HEX,
	rawHex: RED_ALERT_HEX,
	isRedAlert: true,
	isUnknown: false,
	dialStart: "#F87171",
	dialEnd: "#DC2626",
	tipDot: "#FECACA",
	digitColor: "#FCA5A5",
	orbitalStroke: "rgba(239, 68, 68, 0.62)",
	baseRail: "rgba(239, 68, 68, 0.36)",
	pillBg: "rgba(239, 68, 68, 0.14)",
	pillBorder: "rgba(239, 68, 68, 0.44)",
	pillText: "#FCA5A5",
} as const;

const RED_ALERT_LIGHT = {
	...RED_ALERT_DARK,
	dialStart: "#EF4444",
	dialEnd: "#B91C1C",
	tipDot: "#DC2626",
	digitColor: "#DC2626",
	orbitalStroke: "rgba(220, 38, 38, 0.56)",
	baseRail: "rgba(220, 38, 38, 0.30)",
	pillBg: "rgba(239, 68, 68, 0.10)",
	pillBorder: "rgba(220, 38, 38, 0.36)",
	pillText: "#B91C1C",
} as const;

const UNKNOWN_DARK = {
	step: 0,
	pctLabel: "",
	hex: "#6E6E77",
	rawHex: "#6E6E77",
	isRedAlert: false,
	isZero: false,
	isUnknown: true,
	dialStart: "#6E6E77",
	dialEnd: "#4A4A52",
	tipDot: "#8A8A94",
	digitColor: "#8A8A94",
	orbitalStroke: "rgba(138, 138, 148, 0.45)",
	baseRail: "rgba(138, 138, 148, 0.22)",
	pillBg: "rgba(138, 138, 148, 0.12)",
	pillBorder: "rgba(138, 138, 148, 0.30)",
	pillText: "#A1A1AA",
} as const;

const UNKNOWN_LIGHT = {
	...UNKNOWN_DARK,
	digitColor: "#52525B",
	pillText: "#52525B",
	pillBg: "rgba(82, 82, 91, 0.08)",
	pillBorder: "rgba(82, 82, 91, 0.22)",
} as const;

export function clampNumber(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function pad2(value: number): string {
	return String(Math.max(0, Math.floor(value))).padStart(2, "0");
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
	const clean = String(hex || "#3CC999").replace("#", "");
	const full = clean.length === 3 ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2] : clean;
	const num = parseInt(full, 16);
	if (!Number.isFinite(num)) return { r: 60, g: 201, b: 153 };
	return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function rgbToHex(r: number, g: number, b: number): string {
	const toHex = (c: number) => clampNumber(Math.round(c), 0, 255).toString(16).padStart(2, "0");
	return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
	const a = hexToRgb(hexA);
	const b = hexToRgb(hexB);
	const w = clampNumber(weightB, 0, 1);
	return rgbToHex(a.r + (b.r - a.r) * w, a.g + (b.g - a.g) * w, a.b + (b.b - a.b) * w);
}

function rgbaStr(hex: string, alpha: number): string {
	const { r, g, b } = hexToRgb(hex);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function relativeLuminance(hex: string): number {
	const { r, g, b } = hexToRgb(hex);
	return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
	const rn = clampNumber(r, 0, 255) / 255;
	const gn = clampNumber(g, 0, 255) / 255;
	const bn = clampNumber(b, 0, 255) / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const l = (max + min) / 2;
	let h = 0;
	let s = 0;
	if (max !== min) {
		const d = max - min;
		s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
		if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
		else if (max === gn) h = (bn - rn) / d + 2;
		else h = (rn - gn) / d + 4;
		h *= 60;
	}
	return { h, s: s * 100, l: l * 100 };
}

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
	const hn = ((Number(h) % 360) + 360) % 360;
	const sn = clampNumber(Number(s), 0, 100) / 100;
	const ln = clampNumber(Number(l), 0, 100) / 100;
	const c = (1 - Math.abs(2 * ln - 1)) * sn;
	const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
	const m = ln - c / 2;
	let r1 = 0;
	let g1 = 0;
	let b1 = 0;
	if (hn < 60) { r1 = c; g1 = x; }
	else if (hn < 120) { r1 = x; g1 = c; }
	else if (hn < 180) { g1 = c; b1 = x; }
	else if (hn < 240) { g1 = x; b1 = c; }
	else if (hn < 300) { r1 = x; b1 = c; }
	else { r1 = c; b1 = x; }
	return { r: (r1 + m) * 255, g: (g1 + m) * 255, b: (b1 + m) * 255 };
}

/** 浅色表面单调压深，确保白底与纸墨主题下的 20 格条和游标轨清晰可辨。 */
export function deriveLightSurfaceFillHex(hex: string): string {
	const { r, g, b } = hexToRgb(hex);
	const { h, s, l } = rgbToHsl(r, g, b);
	const drop = 5 + 0.3 * Math.max(0, l - 22);
	const nextL = clampNumber(l - drop, 18, 92);
	const nextS = clampNumber(s * 1.02, 0, 90);
	const rgb = hslToRgb(h, nextS, nextL);
	return rgbToHex(rgb.r, rgb.g, rgb.b);
}

function deriveLightReadableTextHex(hex: string): string {
	const { r, g, b } = hexToRgb(hex);
	const { h, s, l } = rgbToHsl(r, g, b);
	const targetL = clampNumber(Math.min(l - 14, 32), 18, 32);
	const targetS = clampNumber(Math.max(s, 52), 45, 84);
	const rgb = hslToRgb(h, targetS, targetL);
	return rgbToHex(rgb.r, rgb.g, rgb.b);
}

export function buildPaletteFromHex(paletteId: string, hex: string): QuotaPalette {
	const rgb = hexToRgb(hex);
	const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
	const saturation = clampNumber(Number.isFinite(hsl.s) ? hsl.s : 60, 35, 88);
	const steps = [RED_ALERT_HEX];
	for (let i = 0; i < 9; i += 1) {
		const lightness = 88 - (i * (88 - 38)) / 8;
		const tone = hslToRgb(hsl.h, saturation, lightness);
		steps.push(rgbToHex(tone.r, tone.g, tone.b));
	}
	const soft = hslToRgb(hsl.h, Math.min(42, saturation), 95);
	return {
		id: paletteId,
		segment0Hex: rgbToHex(soft.r, soft.g, soft.b),
		steps,
	};
}

export function getPalette(paletteId: QuotaPaletteId, customHex?: string): QuotaPalette {
	if (customHex && /^#[0-9a-f]{6}$/i.test(customHex)) {
		return buildPaletteFromHex(paletteId, customHex.toUpperCase());
	}
	return POOL_PALETTES[paletteId] ?? POOL_PALETTES["indigo-7d"];
}

export function pickDefaultPaletteId(providerId: string, windowSeconds?: number, index = 0): QuotaPaletteId {
	const isShort = windowSeconds !== undefined ? windowSeconds <= 12 * 3600 : index % 2 === 1;
	const lower = providerId.toLowerCase();
	if (lower === "anthropic" || lower.includes("claude") || lower === "zai" || lower === "zai-coding-cn") {
		return isShort ? "shared-5h" : "shared-7d";
	}
	if (lower === "openai-codex" || lower === "github-copilot" || lower === "kimi-coding") {
		return isShort ? "indigo-5h" : "indigo-7d";
	}
	return isShort ? "gemini-5h" : "gemini-7d";
}

export function getDecileStep(pct: number): number {
	const clamped = clampNumber(Number(pct), 0, 100);
	if (clamped <= 10) return 1;
	return Math.min(10, Math.ceil(clamped / 10));
}

export function formatBoundaryPercent(pct: number | null | undefined): string {
	if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return "—";
	const clamped = clampNumber(Number(pct), 0, 100);
	if (clamped <= 0) return "0%";
	if (clamped < 0.1) return "<0.1%";
	if (clamped < 1) return `${clamped.toFixed(1)}%`;
	if (clamped > 10 && clamped < 10.5) {
		const oneDec = clamped.toFixed(1);
		if (oneDec !== "10.0") return `${oneDec}%`;
		return `${Number(clamped.toFixed(2))}%`;
	}
	return `${Math.round(clamped)}%`;
}

export function resolveDecileSpec(
	paletteId: QuotaPaletteId,
	pct: number | null | undefined,
	opts: { isLight: boolean; customHex?: string; unknown?: boolean } = { isLight: false },
): DecileSpec {
	const surfaceTone = opts.isLight ? "light" : "dark";
	if (opts.unknown || pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
		return { ...(opts.isLight ? UNKNOWN_LIGHT : UNKNOWN_DARK), surfaceTone };
	}
	const clamped = clampNumber(Number(pct), 0, 100);
	const step = getDecileStep(clamped);
	if (step === 1) {
		return {
			...(opts.isLight ? RED_ALERT_LIGHT : RED_ALERT_DARK),
			isZero: clamped <= 0,
			surfaceTone,
		};
	}
	const palette = getPalette(paletteId, opts.customHex);
	const rawHex = palette.steps[step - 1] ?? palette.steps[8];
	const hex = opts.isLight ? deriveLightSurfaceFillHex(rawHex) : rawHex;
	const lum = relativeLuminance(hex);
	const dialStart = opts.isLight ? mixHex(hex, "#18181B", 0.08) : mixHex(hex, "#FFFFFF", 0.18);
	const dialEnd = opts.isLight ? mixHex(hex, "#18181B", 0.24) : mixHex(hex, "#181818", 0.14);
	const tipDot = opts.isLight ? deriveLightReadableTextHex(rawHex) : mixHex(hex, "#FFFFFF", 0.55);
	const darkDigitColor = lum < 0.56 ? mixHex(hex, "#FFFFFF", 0.34) : hex;
	const darkPillText = lum < 0.52 ? mixHex(hex, "#FFFFFF", 0.30) : hex;
	const lightTextHex = opts.isLight ? deriveLightReadableTextHex(rawHex) : "";
	const toneText = opts.isLight ? lightTextHex : darkPillText;

	return {
		step,
		pctLabel: `${step * 10}%`,
		hex,
		rawHex,
		surfaceTone,
		isRedAlert: false,
		isZero: false,
		isUnknown: false,
		dialStart,
		dialEnd,
		tipDot,
		digitColor: opts.isLight ? lightTextHex : darkDigitColor,
		orbitalStroke: rgbaStr(toneText, opts.isLight ? 0.56 : 0.60),
		baseRail: rgbaStr(hex, opts.isLight ? 0.42 : 0.34),
		pillBg: rgbaStr(toneText, opts.isLight ? 0.10 : 0.13),
		pillBorder: rgbaStr(toneText, opts.isLight ? 0.32 : 0.40),
		pillText: toneText,
	};
}

export function resolveCellColor(
	paletteId: QuotaPaletteId,
	cellIndex: number,
	pct: number,
	colorMode: QuotaColorMode,
	opts: { isLight: boolean; customHex?: string },
): string {
	const spec = resolveDecileSpec(paletteId, pct, opts);
	if (spec.isUnknown) return "transparent";
	if (spec.isRedAlert || colorMode !== "progressive") return spec.hex;
	const palette = getPalette(paletteId, opts.customHex);
	const segIdx = Math.floor(cellIndex / 2);
	const baseHex = segIdx === 0 ? palette.segment0Hex : (palette.steps[clampNumber(segIdx, 1, 9)] ?? spec.rawHex);
	return opts.isLight ? deriveLightSurfaceFillHex(baseHex) : baseHex;
}

/** 20 格分解（含尾格分数填充；极小非零百分比保留至少 6% 可见宽度）。 */
export function computeCellSpec(pct: number | null | undefined): CellSpec {
	if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) {
		return { activeCells: 0, fullCells: 0, tailRatio: 0 };
	}
	const clamped = clampNumber(Number(pct), 0, 100);
	if (clamped <= 0) return { activeCells: 0, fullCells: 0, tailRatio: 0 };
	const exact = (clamped / 100) * QUOTA_CELL_COUNT;
	const fullCells = Math.floor(exact);
	const remainder = Number((exact - fullCells).toFixed(4));
	const activeCells = remainder > 0.001 ? Math.min(QUOTA_CELL_COUNT, fullCells + 1) : Math.min(QUOTA_CELL_COUNT, fullCells);
	const tailRatio = remainder > 0.001 ? clampNumber(remainder, 0.06, 0.99) : 1;
	return { activeCells, fullCells, tailRatio };
}

/** 表盘中心数字：超过 24 小时按总小时计数（如 165:13、02:13）。 */
export function splitDialTotalHours(remainSec: number): { left: string; right: string; threeDigits: boolean } {
	const safe = Math.max(0, Math.floor(Number(remainSec) || 0));
	const totalHours = Math.floor(safe / 3600);
	const mins = Math.floor((safe % 3600) / 60);
	return {
		left: totalHours >= 100 ? String(totalHours) : pad2(totalHours),
		right: pad2(mins),
		threeDigits: totalHours >= 100,
	};
}

export function formatShortResetStamp(resetAt: string | undefined): string {
	if (!resetAt) return "";
	const dt = new Date(resetAt);
	if (Number.isNaN(dt.getTime())) return "";
	return `${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

export function computeQuotaPacing(
	pct: number,
	totalSec: number | undefined,
	resetAt: string | undefined,
	nowMs: number,
): PacingMetrics | null {
	if (!resetAt) return null;
	const resetMs = new Date(resetAt).getTime();
	if (Number.isNaN(resetMs)) return null;
	const remainSec = Math.max(0, Math.floor((resetMs - nowMs) / 1000));
	const totalHoursFloor = Math.floor(remainSec / 3600);
	const clampedPct = clampNumber(pct, 0, 100);
	const hasDuration = totalSec !== undefined && Number.isFinite(totalSec) && totalSec > 0;
	const benchmarkPct = hasDuration ? clampNumber((remainSec / totalSec) * 100, 0, 100) : undefined;

	let paceKind: PaceKind | null = null;
	let paceDiff: number | null = null;
	if (clampedPct <= 0) {
		paceKind = "exhausted";
	} else if (clampedPct <= 10) {
		paceKind = "red_alert";
	} else if (benchmarkPct !== undefined) {
		const diff = Math.round(clampedPct) - Math.round(benchmarkPct);
		paceDiff = diff;
		if (diff >= 10) paceKind = "surplus";
		else if (diff >= -4) paceKind = "balanced";
		else if (diff >= -20) paceKind = "fast";
		else paceKind = "overburn";
	}

	let earlyExhaustHours: number | undefined;
	let earlyExhaustMultiplier: number | undefined;
	if (hasDuration && totalSec >= 5 * 86400 && remainSec > 0 && clampedPct > 0 && benchmarkPct !== undefined) {
		const elapsedSec = Math.max(0, totalSec - remainSec);
		const usedPct = 100 - clampedPct;
		const elapsedPct = 100 - benchmarkPct;
		if (elapsedSec >= 3600 && usedPct > 0 && elapsedPct > 0.5) {
			const projectedRemainSec = elapsedSec * (clampedPct / usedPct);
			if (projectedRemainSec < remainSec - 1800) {
				earlyExhaustHours = Math.max(1, Math.round((remainSec - projectedRemainSec) / 3600));
				earlyExhaustMultiplier = Number((usedPct / elapsedPct).toFixed(1));
			}
		}
	}

	return {
		remainSec,
		totalHoursFloor,
		benchmarkPct,
		paceKind,
		paceDiff,
		earlyExhaustHours,
		earlyExhaustMultiplier,
	};
}
