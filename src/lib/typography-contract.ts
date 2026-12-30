/** Shared contract for Kettu-style 4x3 typography settings and /api/fonts host font catalog. */

export const TYPOGRAPHY_CHANGED_EVENT = "piweb:typography-changed";

export const TYPOGRAPHY_DEFAULTS = {
	uiSize: 13,
	proseSize: 15,
	codeSize: 12,
	terminalSize: 13,
} as const;

export const TYPOGRAPHY_BOUNDS = {
	uiSize: { min: 12, max: 16 },
	proseSize: { min: 12, max: 22 },
	codeSize: { min: 10, max: 20 },
	terminalSize: { min: 9, max: 24 },
} as const;

export interface TypographyPrefs {
	uiFont: string | null;
	uiCjkFont: string | null;
	uiSize: number;
	proseFont: string | null;
	proseCjkFont: string | null;
	proseSize: number;
	codeFont: string | null;
	codeCjkFont: string | null;
	codeSize: number;
	terminalFont: string | null;
	terminalSize: number;
	codeLigatures: boolean;
}

export interface SystemFontCatalog {
	sans: string[];
	cjk: string[];
	mono: string[];
	source: "host" | "fallback";
}
