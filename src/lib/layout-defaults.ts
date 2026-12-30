/**
 * Kettu-style default startup column widths for the 20% : 48% : 32% layout.
 *
 * Sidebar = 20% of viewport, center chat = remaining ~48%, right panel = 32%.
 * User-dragged widths stored in localStorage take precedence over defaults.
 */

export const SIDEBAR_MIN = 240;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT_FALLBACK = 288;
export const RIGHT_MIN = 340;
export const RIGHT_DEFAULT_FALLBACK = 460;

const SIDEBAR_DEFAULT_CAP = 384; // 20% of 1920px
const RIGHT_DEFAULT_CAP = 680;
const RIGHT_MAX_FALLBACK = 760;

export interface StoredColumnWidths {
	sidebar?: string | null;
	drawer?: string | null;
	details?: string | null;
}

function isValidViewport(viewportWidth: number): boolean {
	return typeof viewportWidth === "number" && Number.isFinite(viewportWidth) && viewportWidth > 0;
}

function clamp(min: number, max: number, value: number): number {
	return Math.min(max, Math.max(min, value));
}

function parseStoredWidth(value: string | null | undefined): number | null {
	if (typeof value !== "string") return null;
	const match = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(value);
	if (!match) return null;
	const parsed = Number(match[1]);
	return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
}

/** Default sidebar width: clamp(240, 384, round(viewport * 0.20)), 288 when SSR/invalid. */
export function defaultSidebarWidthForViewport(viewportWidth: number): number {
	if (!isValidViewport(viewportWidth)) return SIDEBAR_DEFAULT_FALLBACK;
	return clamp(SIDEBAR_MIN, SIDEBAR_DEFAULT_CAP, Math.round(viewportWidth * 0.20));
}

/** Upper bound for a user-dragged right column: max(760, round(viewport * 0.55)), 760 when invalid. */
export function rightMaxForViewport(viewportWidth: number): number {
	if (!isValidViewport(viewportWidth)) return RIGHT_MAX_FALLBACK;
	return Math.max(RIGHT_MAX_FALLBACK, Math.round(viewportWidth * 0.55));
}

/** Default right column width: clamp(380, min(680, rightMax), round(viewport * 0.32)), 460 when invalid. */
export function defaultRightWidthForViewport(viewportWidth: number): number {
	if (!isValidViewport(viewportWidth)) return RIGHT_DEFAULT_FALLBACK;
	const max = Math.min(RIGHT_DEFAULT_CAP, rightMaxForViewport(viewportWidth));
	return clamp(380, max, Math.round(viewportWidth * 0.32));
}

/** Resolve startup widths, preferring stored user-dragged values over viewport defaults. */
export function resolveInitialColumnWidths(
	viewportWidth: number,
	stored: StoredColumnWidths = {},
): { sidebarWidth: number; rightWidth: number } {
	const parsedSidebar = parseStoredWidth(stored.sidebar);
	const parsedRight = parseStoredWidth(stored.drawer) ?? parseStoredWidth(stored.details);
	return {
		sidebarWidth: parsedSidebar === null
			? defaultSidebarWidthForViewport(viewportWidth)
			: clamp(SIDEBAR_MIN, SIDEBAR_MAX, parsedSidebar),
		rightWidth: parsedRight === null
			? defaultRightWidthForViewport(viewportWidth)
			: clamp(RIGHT_MIN, rightMaxForViewport(viewportWidth), parsedRight),
	};
}
