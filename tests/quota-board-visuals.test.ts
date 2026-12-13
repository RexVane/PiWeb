import { describe, expect, it } from "vitest";
import {
	computeCellSpec,
	computeQuotaPacing,
	formatBoundaryPercent,
	getDecileStep,
	QUOTA_CELL_COUNT,
	RED_ALERT_HEX,
	resolveCellColor,
	resolveDecileSpec,
	splitDialTotalHours,
} from "../src/lib/quota-board-visuals";

describe("quota-board-visuals", () => {
	it("triggers critical red alert strictly at or below 10%", () => {
		expect(getDecileStep(0)).toBe(1);
		expect(getDecileStep(10)).toBe(1);
		expect(getDecileStep(10.1)).toBe(2);
		expect(getDecileStep(100)).toBe(10);

		const alertSpec = resolveDecileSpec("indigo-7d", 10, { isLight: false });
		expect(alertSpec.isRedAlert).toBe(true);
		expect(alertSpec.hex).toBe(RED_ALERT_HEX);

		const safeSpec = resolveDecileSpec("indigo-7d", 10.2, { isLight: false });
		expect(safeSpec.isRedAlert).toBe(false);
		expect(safeSpec.step).toBe(2);
	});

	it("preserves boundary percentage precision around 0%, 1%, and 10%", () => {
		expect(formatBoundaryPercent(0)).toBe("0%");
		expect(formatBoundaryPercent(0.05)).toBe("<0.1%");
		expect(formatBoundaryPercent(0.6)).toBe("0.6%");
		expect(formatBoundaryPercent(10.2)).toBe("10.2%");
		expect(formatBoundaryPercent(94)).toBe("94%");
	});

	it("decomposes percentage into 20 rounded battery cells with fractional tail", () => {
		expect(computeCellSpec(0)).toEqual({ activeCells: 0, fullCells: 0, tailRatio: 0 });
		const at94 = computeCellSpec(94);
		expect(at94.fullCells).toBe(18);
		expect(at94.activeCells).toBe(19);
		expect(at94.tailRatio).toBeCloseTo(0.8, 3);

		const tiny = computeCellSpec(0.1);
		expect(tiny.activeCells).toBe(1);
		expect(tiny.tailRatio).toBeGreaterThanOrEqual(0.06);
	});

	it("computes pacing metrics without inventing window duration when omitted", () => {
		const now = Date.UTC(2026, 11, 5, 0, 0, 0);
		expect(computeQuotaPacing(80, 3600, undefined, now)).toBeNull();

		const resetNoDur = computeQuotaPacing(31, undefined, new Date(now + 1800 * 1000).toISOString(), now);
		expect(resetNoDur).not.toBeNull();
		expect(resetNoDur!.benchmarkPct).toBeUndefined();
		expect(resetNoDur!.paceKind).toBeNull();
		expect(resetNoDur!.remainSec).toBe(1800);

		const balanced = computeQuotaPacing(99, 7 * 86400, new Date(now + 6.86 * 86400 * 1000).toISOString(), now);
		expect(balanced?.paceKind).toBe("balanced");
		expect(balanced?.paceDiff).toBe(1);

		const surplus = computeQuotaPacing(94, 5 * 3600, new Date(now + 2.25 * 3600 * 1000).toISOString(), now);
		expect(surplus?.paceKind).toBe("surplus");
		expect(surplus?.paceDiff).toBe(49);

		const fast = computeQuotaPacing(94, 7 * 86400, new Date(now + 6.93 * 86400 * 1000).toISOString(), now);
		expect(fast?.paceKind).toBe("fast");
		expect(fast?.paceDiff).toBe(-5);

		const overburn = computeQuotaPacing(30, 5 * 3600, new Date(now + 4 * 3600 * 1000).toISOString(), now);
		expect(overburn?.paceKind).toBe("overburn");
		expect(overburn?.paceDiff).toBe(-50);

		const redAlert = computeQuotaPacing(8, 5 * 3600, new Date(now + 2.5 * 3600 * 1000).toISOString(), now);
		expect(redAlert?.paceKind).toBe("red_alert");
	});

	it("formats total hours on the circular dial and keeps >=100h compact", () => {
		expect(splitDialTotalHours(165 * 3600 + 13 * 60)).toEqual({
			left: "165",
			right: "13",
			threeDigits: true,
		});
		expect(splitDialTotalHours(2 * 3600 + 13 * 60)).toEqual({
			left: "02",
			right: "13",
			threeDigits: false,
		});
	});

	it("supports uniform and progressive decile cell shading", () => {
		const uniformFirst = resolveCellColor("shared-7d", 0, 80, "uniform", { isLight: false });
		const uniformLast = resolveCellColor("shared-7d", QUOTA_CELL_COUNT - 1, 80, "uniform", { isLight: false });
		expect(uniformFirst).toBe(uniformLast);

		const progFirst = resolveCellColor("shared-7d", 0, 80, "progressive", { isLight: false });
		const progLast = resolveCellColor("shared-7d", 15, 80, "progressive", { isLight: false });
		expect(progFirst).not.toBe(progLast);

		// <=10% 始终统一触发红警，即便处于 progressive 模式
		expect(resolveCellColor("shared-7d", 0, 9, "progressive", { isLight: true })).toBe(RED_ALERT_HEX);
	});
});
