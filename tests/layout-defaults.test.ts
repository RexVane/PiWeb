import { describe, expect, it } from "vitest";
import {
	SIDEBAR_DEFAULT_FALLBACK,
	SIDEBAR_MAX,
	SIDEBAR_MIN,
	RIGHT_DEFAULT_FALLBACK,
	RIGHT_MIN,
	defaultRightWidthForViewport,
	defaultSidebarWidthForViewport,
	resolveInitialColumnWidths,
	rightMaxForViewport,
} from "@/lib/layout-defaults";

describe("default column widths (20% : 48% : 32%)", () => {
	it("computes 384 / 614 at 1920px", () => {
		expect(defaultSidebarWidthForViewport(1920)).toBe(384);
		expect(defaultRightWidthForViewport(1920)).toBe(614);
		expect(rightMaxForViewport(1920)).toBe(1056);
		expect(resolveInitialColumnWidths(1920, {})).toEqual({ sidebarWidth: 384, rightWidth: 614 });
	});

	it("computes 288 / 461 at 1440px", () => {
		expect(defaultSidebarWidthForViewport(1440)).toBe(288);
		expect(defaultRightWidthForViewport(1440)).toBe(461);
		expect(resolveInitialColumnWidths(1440, {})).toEqual({ sidebarWidth: 288, rightWidth: 461 });
	});

	it("computes 256 / 410 at 1280px", () => {
		expect(defaultSidebarWidthForViewport(1280)).toBe(256);
		expect(defaultRightWidthForViewport(1280)).toBe(410);
		expect(resolveInitialColumnWidths(1280, {})).toEqual({ sidebarWidth: 256, rightWidth: 410 });
	});

	it("clamps to minimums on narrow viewports", () => {
		expect(defaultSidebarWidthForViewport(900)).toBe(SIDEBAR_MIN);
		expect(defaultRightWidthForViewport(900)).toBe(380);
		expect(rightMaxForViewport(900)).toBe(760);
	});

	it("falls back on SSR / invalid viewport values", () => {
		for (const invalid of [0, -1, NaN, Infinity, -Infinity]) {
			expect(defaultSidebarWidthForViewport(invalid)).toBe(SIDEBAR_DEFAULT_FALLBACK);
			expect(defaultRightWidthForViewport(invalid)).toBe(RIGHT_DEFAULT_FALLBACK);
			expect(rightMaxForViewport(invalid)).toBe(760);
			expect(resolveInitialColumnWidths(invalid, {})).toEqual({
				sidebarWidth: SIDEBAR_DEFAULT_FALLBACK,
				rightWidth: RIGHT_DEFAULT_FALLBACK,
			});
		}
	});
});

describe("resolveInitialColumnWidths stored overrides", () => {
	it("honors user-dragged sidebar and drawer widths", () => {
		expect(resolveInitialColumnWidths(1920, { sidebar: "320px", drawer: "620px" })).toEqual({
			sidebarWidth: 320,
			rightWidth: 620,
		});
		expect(resolveInitialColumnWidths(1920, { sidebar: "300", drawer: "500" })).toEqual({
			sidebarWidth: 300,
			rightWidth: 500,
		});
	});

	it("prioritizes drawer over legacy details and falls back when drawer is invalid", () => {
		expect(resolveInitialColumnWidths(1920, { drawer: "580px", details: "420px" })).toEqual({
			sidebarWidth: 384,
			rightWidth: 580,
		});
		expect(resolveInitialColumnWidths(1920, { drawer: "auto", details: "420px" })).toEqual({
			sidebarWidth: 384,
			rightWidth: 420,
		});
		expect(resolveInitialColumnWidths(1920, { details: "420px" })).toEqual({
			sidebarWidth: 384,
			rightWidth: 420,
		});
	});

	it("clamps stored widths within allowed bounds", () => {
		expect(resolveInitialColumnWidths(1920, { sidebar: "100px", drawer: "120px" })).toEqual({
			sidebarWidth: SIDEBAR_MIN,
			rightWidth: RIGHT_MIN,
		});
		expect(resolveInitialColumnWidths(1280, { sidebar: "900px", drawer: "2000px" })).toEqual({
			sidebarWidth: SIDEBAR_MAX,
			rightWidth: rightMaxForViewport(1280),
		});
	});

	it("ignores empty, malformed and non-positive stored values", () => {
		expect(resolveInitialColumnWidths(1440, { sidebar: null, drawer: "", details: "50%" })).toEqual({
			sidebarWidth: 288,
			rightWidth: 461,
		});
		expect(resolveInitialColumnWidths(1440, { sidebar: "0px", drawer: "-200" })).toEqual({
			sidebarWidth: 288,
			rightWidth: 461,
		});
	});
});
