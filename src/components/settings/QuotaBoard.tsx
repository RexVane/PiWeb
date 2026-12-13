"use client";

import { memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/i18n";
import { safeLocalStorage } from "@/lib/browser-storage";
import type { Lang } from "@/lib/lang";
import {
	quotaWindowKind,
	type BalanceAmount,
	type BalanceDetailKey,
	type BalanceUsage,
	type ProviderUsage,
	type QuotaExtraUsage,
	type QuotaUsage,
	type QuotaWindow,
	type XaiUsage,
} from "@/lib/provider-usage";
import {
	clampNumber,
	computeCellSpec,
	computeQuotaPacing,
	formatBoundaryPercent,
	formatShortResetStamp,
	pickDefaultPaletteId,
	QUOTA_CELL_COUNT,
	QUOTA_DIAL_C,
	QUOTA_DIAL_CX,
	QUOTA_DIAL_CY,
	QUOTA_DIAL_R,
	QUOTA_DIAL_SIZE,
	QUOTA_MINI_C,
	QUOTA_MINI_R,
	RED_ALERT_HEX,
	resolveCellColor,
	resolveDecileSpec,
	splitDialTotalHours,
	type DecileSpec,
	type PaceKind,
	type QuotaColorMode,
	type QuotaPaletteId,
} from "@/lib/quota-board-visuals";
import { fmtTokens } from "@/lib/format";
import styles from "./QuotaBoard.module.css";

const COLOR_MODE_STORAGE_KEY = "piweb.quotaBoardColorMode";
const CUSTOM_COLORS_STORAGE_KEY = "piweb.quotaBoardColors";
const VISUAL_SYNC_EVENT = "piweb:quota-board-sync";

const DATE_LOCALES: Record<Lang, string> = {
	zh: "zh-CN",
	"zh-Hant": "zh-Hant",
	en: "en-US",
	ja: "ja-JP",
	ru: "ru-RU",
};

const DIAL_TICKS = Array.from({ length: 24 }, (_, i) => {
	const isMajor = i % 6 === 0;
	const rad = ((i * 15 - 90) * Math.PI) / 180;
	const r1 = isMajor ? 30.2 : 31.2;
	const r2 = 33.6;
	return {
		isMajor,
		x1: (QUOTA_DIAL_CX + r1 * Math.cos(rad)).toFixed(2),
		y1: (QUOTA_DIAL_CY + r1 * Math.sin(rad)).toFixed(2),
		x2: (QUOTA_DIAL_CX + r2 * Math.cos(rad)).toFixed(2),
		y2: (QUOTA_DIAL_CY + r2 * Math.sin(rad)).toFixed(2),
	};
});

function readStoredColorMode(): QuotaColorMode {
	return safeLocalStorage.getItem(COLOR_MODE_STORAGE_KEY) === "progressive" ? "progressive" : "uniform";
}

function readStoredCustomColors(): Record<string, string> {
	try {
		const raw = safeLocalStorage.getItem(CUSTOM_COLORS_STORAGE_KEY);
		const parsed = raw ? JSON.parse(raw) : null;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, string>)
			: {};
	} catch {
		return {};
	}
}

function detectLightTheme(): boolean {
	if (typeof document === "undefined") return false;
	const root = document.documentElement;
	if (root.hasAttribute("data-ds-light-theme")) return true;
	if (root.hasAttribute("data-ds-dark-theme")) return false;
	if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
		return !window.matchMedia("(prefers-color-scheme: dark)").matches;
	}
	return false;
}

let lightThemeListeners: Set<() => void> | null = null;
let lightThemeObserver: MutationObserver | null = null;
let lightThemeMedia: MediaQueryList | null = null;
let lightThemeNotify: (() => void) | null = null;
let lightThemeCached: boolean | null = null;

function getLightThemeSnapshot(): boolean {
	if (lightThemeCached === null) lightThemeCached = detectLightTheme();
	return lightThemeCached;
}

function subscribeLightTheme(onStoreChange: () => void): () => void {
	if (typeof document === "undefined") return () => {};
	if (!lightThemeListeners) lightThemeListeners = new Set();
	lightThemeListeners.add(onStoreChange);
	if (lightThemeListeners.size === 1) {
		const notify = () => {
			const next = detectLightTheme();
			if (next === lightThemeCached) return;
			lightThemeCached = next;
			lightThemeListeners?.forEach((fn) => fn());
		};
		lightThemeNotify = notify;
		lightThemeCached = detectLightTheme();
		lightThemeObserver = new MutationObserver(notify);
		lightThemeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-ds-light-theme", "data-ds-dark-theme", "data-pebrel-theme"],
		});
		lightThemeMedia = typeof window !== "undefined" && typeof window.matchMedia === "function"
			? window.matchMedia("(prefers-color-scheme: dark)")
			: null;
		lightThemeMedia?.addEventListener?.("change", notify);
	}
	return () => {
		lightThemeListeners?.delete(onStoreChange);
		if (lightThemeListeners && lightThemeListeners.size === 0) {
			lightThemeObserver?.disconnect();
			lightThemeObserver = null;
			if (lightThemeNotify) lightThemeMedia?.removeEventListener?.("change", lightThemeNotify);
			lightThemeMedia = null;
			lightThemeNotify = null;
			lightThemeCached = null;
		}
	};
}

function useLightSurface(): boolean {
	return useSyncExternalStore(subscribeLightTheme, getLightThemeSnapshot, () => false);
}

let quotaClockListeners: Set<(nowMs: number) => void> | null = null;
let quotaClockTimer: ReturnType<typeof setInterval> | null = null;

function subscribeQuotaClock(onTick: (nowMs: number) => void): () => void {
	if (!quotaClockListeners) quotaClockListeners = new Set();
	quotaClockListeners.add(onTick);
	if (quotaClockListeners.size === 1) {
		quotaClockTimer = setInterval(() => {
			if (typeof document === "undefined" || document.visibilityState === "visible") {
				const now = Date.now();
				quotaClockListeners?.forEach((fn) => fn(now));
			}
		}, 1000);
	}
	return () => {
		quotaClockListeners?.delete(onTick);
		if (quotaClockListeners && quotaClockListeners.size === 0 && quotaClockTimer !== null) {
			clearInterval(quotaClockTimer);
			quotaClockTimer = null;
		}
	};
}

function titleCase(value: string): string {
	return value.length === 0 ? value : value[0].toUpperCase() + value.slice(1);
}

function fmtQuotaReset(value: string | undefined, lang: Lang): string {
	if (!value) return "—";
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "—";
	return date.toLocaleString(DATE_LOCALES[lang]);
}

function fmtAmount(value: BalanceAmount): string {
	const prefix = value.currency === "USD" ? "$" : value.currency === "CNY" ? "¥" : "";
	const suffix = value.currency && value.currency !== "USD" && value.currency !== "CNY" ? ` ${value.currency}` : "";
	return `${prefix}${value.amount}${suffix}`;
}

function amountValue(value: BalanceAmount | undefined): number {
	if (!value) return 0;
	const parsed = Number(value.amount);
	return Number.isFinite(parsed) ? parsed : 0;
}

function balanceDetailColor(key: BalanceDetailKey): string {
	if (key === "granted") return "var(--dsw-accent, #3b82f6)";
	if (key === "toppedUp") return "var(--dsw-success, #18a878)";
	if (key === "voucher") return "var(--dsw-warn, #f59e0b)";
	if (key === "limit") return "var(--dsw-border-l3)";
	return "var(--dsw-label-tertiary)";
}

function windowTagForQuotaWindow(w: QuotaWindow): string | null {
	if (w.limitWindowSeconds !== undefined) {
		const sec = w.limitWindowSeconds;
		if (sec === 7 * 86400) return "7D";
		if (sec === 30 * 86400) return "30D";
		if (sec >= 86400) return `${Math.round(sec / 86400)}D`;
		return `${Math.max(1, Math.round(sec / 3600))}H`;
	}
	if (w.variant) return w.variant.toUpperCase();
	return null;
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
	return (
		<svg
			className={`${styles.refreshIcon} ${spinning ? styles.refreshIconSpinning : ""}`}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65" />
			<path d="M13.5 2.5v2.75h-2.75" />
		</svg>
	);
}

function MiniRing({ pct, colorHex }: { pct: number; colorHex: string }) {
	const clamped = clampNumber(pct, 0, 100);
	const isZero = clamped <= 0.01;
	const offset = isZero ? QUOTA_MINI_C * 0.96 : QUOTA_MINI_C * (1 - clamped / 100);
	return (
		<svg className={styles.miniRing} viewBox="0 0 18 18" aria-hidden="true">
			<circle className={styles.miniRingTrack} cx="9" cy="9" r={QUOTA_MINI_R} />
			<circle
				className={styles.miniRingArc}
				cx="9"
				cy="9"
				r={QUOTA_MINI_R}
				transform="rotate(-90 9 9)"
				strokeDasharray={QUOTA_MINI_C.toFixed(3)}
				strokeDashoffset={offset.toFixed(3)}
				style={{ stroke: isZero ? RED_ALERT_HEX : colorHex }}
			/>
		</svg>
	);
}

function SegmentedBatteryBar({
	pct,
	paletteId,
	colorMode,
	isLight,
	customHex,
	scanning,
	label,
}: {
	pct: number | null;
	paletteId: QuotaPaletteId;
	colorMode: QuotaColorMode;
	isLight: boolean;
	customHex?: string;
	scanning?: boolean;
	label: string;
}) {
	const cellSpec = computeCellSpec(pct);
	const safePct = pct ?? 0;
	return (
		<div className={styles.segBarWrap}>
			<div
				className={`${styles.segGrid} ${scanning ? styles.segGridScanning : ""}`}
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={pct === null ? 0 : Math.round(clampNumber(safePct, 0, 100))}
				aria-label={label}
			>
				{Array.from({ length: QUOTA_CELL_COUNT }, (_, idx) => {
					const active = idx < cellSpec.activeCells;
					const isTail = idx === cellSpec.activeCells - 1 && cellSpec.fullCells < cellSpec.activeCells;
					const widthPct = active ? `${(isTail ? cellSpec.tailRatio : 1) * 100}%` : "0%";
					const bgHex = active
						? resolveCellColor(paletteId, idx, safePct, colorMode, { isLight, customHex })
						: "transparent";
					return (
						<div key={idx} className={styles.segCell}>
							<span
								className={styles.segFill}
								style={{
									width: widthPct,
									opacity: active ? 1 : 0,
									backgroundColor: bgHex,
								}}
							/>
						</div>
					);
				})}
			</div>
		</div>
	);
}

function BalanceStackedBatteryBar({
	stack,
	stackTotal,
	label,
	isZero,
}: {
	stack: Array<{ key: BalanceDetailKey } & BalanceAmount>;
	stackTotal: number;
	label: string;
	isZero: boolean;
}) {
	const cellColors = useMemo(() => {
		if (stackTotal <= 0) return Array.from({ length: QUOTA_CELL_COUNT }, () => null as string | null);
		const rawCounts = stack.map((detail) => {
			const val = amountValue(detail);
			return val > 0 ? (val / stackTotal) * QUOTA_CELL_COUNT : 0;
		});
		const assigned = rawCounts.map((c) => (c > 0 ? Math.max(1, Math.floor(c)) : 0));
		let totalAssigned = assigned.reduce((a, b) => a + b, 0);
		while (totalAssigned > QUOTA_CELL_COUNT) {
			const maxIdx = assigned.indexOf(Math.max(...assigned));
			if (assigned[maxIdx] > 1) {
				assigned[maxIdx] -= 1;
				totalAssigned -= 1;
			} else {
				break;
			}
		}
		while (totalAssigned < QUOTA_CELL_COUNT && stack.length > 0) {
			let bestIdx = 0;
			let bestFrac = -1;
			rawCounts.forEach((raw, idx) => {
				const frac = raw - assigned[idx];
				if (raw > 0 && frac > bestFrac) {
					bestFrac = frac;
					bestIdx = idx;
				}
			});
			assigned[bestIdx] += 1;
			totalAssigned += 1;
		}
		const out: Array<string | null> = [];
		stack.forEach((detail, idx) => {
			const color = balanceDetailColor(detail.key);
			for (let k = 0; k < assigned[idx]; k += 1) {
				if (out.length < QUOTA_CELL_COUNT) out.push(color);
			}
		});
		while (out.length < QUOTA_CELL_COUNT) out.push(null);
		return out;
	}, [stack, stackTotal]);

	return (
		<div className={styles.segBarWrap}>
			<div
				className={styles.segGrid}
				role="progressbar"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={isZero ? 0 : 100}
				aria-label={label}
			>
				{cellColors.map((color, idx) => (
					<div key={idx} className={styles.segCell}>
						<span
							className={styles.segFill}
							style={{
								width: color ? "100%" : "0%",
								opacity: color ? 1 : 0,
								backgroundColor: color ?? "transparent",
							}}
						/>
					</div>
				))}
			</div>
		</div>
	);
}

function CircularCountdownDial({
	remainSec,
	benchmarkPct,
	spec,
	tooltipText,
	busy,
	label,
}: {
	remainSec: number | undefined;
	benchmarkPct: number | undefined;
	spec: DecileSpec;
	tooltipText: string;
	busy: boolean;
	label: string;
}) {
	const gradId = useId();
	const pending = remainSec === undefined;
	const hasDialArc = !pending && benchmarkPct !== undefined;
	const dialPct = hasDialArc ? clampNumber(benchmarkPct, 0, 100) : 0;
	const offset = QUOTA_DIAL_C * (1 - dialPct / 100);
	const { left, right, threeDigits } = pending
		? { left: "--", right: "--", threeDigits: false }
		: splitDialTotalHours(remainSec);
	const rad = (dialPct / 100) * 2 * Math.PI - Math.PI / 2;
	const tipX = (QUOTA_DIAL_CX + QUOTA_DIAL_R * Math.cos(rad)).toFixed(2);
	const tipY = (QUOTA_DIAL_CY + QUOTA_DIAL_R * Math.sin(rad)).toFixed(2);

	return (
		<div className={styles.rowDialZone}>
			<div
				className={`${styles.dialWrapper} ${busy ? styles.dialWrapperFetching : ""}`}
				tabIndex={0}
				title={tooltipText}
				aria-label={`${label} ${left}:${right}`}
				data-dial-pending={pending ? "true" : undefined}
			>
				{tooltipText && (
					<div className={styles.dialTooltip} role="tooltip">
						{tooltipText}
					</div>
				)}
				<svg className={styles.dialSvg} viewBox={`0 0 ${QUOTA_DIAL_SIZE} ${QUOTA_DIAL_SIZE}`} aria-hidden="true">
					<defs>
						<linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
							<stop offset="0%" stopColor={spec.dialStart} />
							<stop offset="100%" stopColor={spec.dialEnd} />
						</linearGradient>
					</defs>
					<g>
						{DIAL_TICKS.map((tick, i) => (
							<line
								key={i}
								className={tick.isMajor ? styles.dialTickMajor : styles.dialTickMinor}
								x1={tick.x1}
								y1={tick.y1}
								x2={tick.x2}
								y2={tick.y2}
								strokeWidth={tick.isMajor ? 1.15 : 0.85}
								strokeLinecap="round"
							/>
						))}
					</g>
					<circle
						className={styles.dialOrbital}
						cx={QUOTA_DIAL_CX}
						cy={QUOTA_DIAL_CY}
						r="31.5"
						style={{ stroke: spec.orbitalStroke }}
					/>
					<circle className={styles.dialTrack} cx={QUOTA_DIAL_CX} cy={QUOTA_DIAL_CY} r={QUOTA_DIAL_R} />
					{hasDialArc && (
						<>
							<circle
								className={styles.dialArc}
								cx={QUOTA_DIAL_CX}
								cy={QUOTA_DIAL_CY}
								r={QUOTA_DIAL_R}
								transform={`rotate(-90 ${QUOTA_DIAL_CX} ${QUOTA_DIAL_CY})`}
								stroke={`url(#${gradId})`}
								strokeDasharray={QUOTA_DIAL_C.toFixed(3)}
								strokeDashoffset={offset.toFixed(3)}
							/>
							{dialPct > 0.5 && (
								<circle cx={tipX} cy={tipY} r="2.25" fill={spec.tipDot} />
							)}
						</>
					)}
				</svg>
				<div
					className={`${styles.dialDigits} ${threeDigits ? styles.dialDigitsThree : ""}`}
					style={{ color: spec.digitColor }}
				>
					<span>{left}</span>
					<span className={styles.dialColon}>:</span>
					<span>{right}</span>
				</div>
			</div>
		</div>
	);
}

function ColorDotPicker({
	colorHex,
	ariaLabel,
	onPick,
	onReset,
}: {
	colorHex: string;
	ariaLabel: string;
	onPick: (hex: string) => void;
	onReset: () => void;
}) {
	const inputRef = useRef<HTMLInputElement>(null);
	return (
		<>
			<button
				type="button"
				className={styles.colorDotBtn}
				style={{ backgroundColor: colorHex }}
				title={ariaLabel}
				aria-label={ariaLabel}
				onClick={() => inputRef.current?.click()}
				onDoubleClick={onReset}
			/>
			<input
				ref={inputRef}
				type="color"
				value={colorHex}
				tabIndex={-1}
				aria-hidden="true"
				className="sr-only"
				onChange={(e) => onPick(e.target.value)}
			/>
		</>
	);
}

export interface QuotaBoardProps {
	providerId: string;
	usage: ProviderUsage | null | undefined;
	busy: boolean;
	failed?: boolean;
	nowTick: number;
	isActiveProvider?: boolean;
	onRefresh: () => void;
}

export const QuotaBoard = memo(function QuotaBoard({
	providerId,
	usage,
	busy,
	failed = false,
	nowTick,
	isActiveProvider = false,
	onRefresh,
}: QuotaBoardProps) {
	const { t, lang } = useI18n();
	const isLight = useLightSurface();
	const [colorMode, setColorMode] = useState<QuotaColorMode>(readStoredColorMode);
	const [customColors, setCustomColors] = useState<Record<string, string>>(readStoredCustomColors);
	const [liveNowMs, setLiveNowMs] = useState<number>(() => nowTick);

	useEffect(() => {
		setLiveNowMs(nowTick);
	}, [nowTick]);

	const hasCountdownDials = Boolean(
		usage?.kind === "quota" && usage.windows.some((w) => Boolean(w.resetAt)),
	);

	useEffect(() => {
		if (!hasCountdownDials) return;
		return subscribeQuotaClock(setLiveNowMs);
	}, [hasCountdownDials]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onSync = () => {
			setColorMode(readStoredColorMode());
			setCustomColors(readStoredCustomColors());
		};
		window.addEventListener(VISUAL_SYNC_EVENT, onSync);
		return () => window.removeEventListener(VISUAL_SYNC_EVENT, onSync);
	}, []);

	const updateColorMode = (mode: QuotaColorMode) => {
		setColorMode(mode);
		safeLocalStorage.setItem(COLOR_MODE_STORAGE_KEY, mode);
		if (typeof window !== "undefined") window.dispatchEvent(new Event(VISUAL_SYNC_EVENT));
	};

	const setRowCustomColor = (rowKey: string, hex: string) => {
		const next = { ...readStoredCustomColors(), [rowKey]: hex.toUpperCase() };
		setCustomColors(next);
		safeLocalStorage.setItem(CUSTOM_COLORS_STORAGE_KEY, JSON.stringify(next));
		if (typeof window !== "undefined") window.dispatchEvent(new Event(VISUAL_SYNC_EVENT));
	};

	const resetRowCustomColor = (rowKey: string) => {
		const next = { ...readStoredCustomColors() };
		delete next[rowKey];
		setCustomColors(next);
		safeLocalStorage.setItem(CUSTOM_COLORS_STORAGE_KEY, JSON.stringify(next));
		if (typeof window !== "undefined") window.dispatchEvent(new Event(VISUAL_SYNC_EVENT));
	};

	const quotaWindowLabel = (seconds: number): string => {
		const kind = quotaWindowKind(seconds);
		if (kind === "weekly") return t.usageWindowWeekly;
		if (kind === "monthly") return t.usageWindowMonthly;
		return (kind === "hours" ? t.usageWindowHours : t.usageWindowDays).replace(
			"{n}",
			String(Math.round(seconds / (kind === "hours" ? 3600 : 86400))),
		);
	};

	const quotaWindowName = (name: string): string => {
		if (name === "premium") return t.usageWindowPremium;
		if (name === "chat") return t.usageWindowChat;
		if (name === "completions") return t.usageWindowCompletions;
		if (name === "rolling") return t.usageWindowRolling;
		if (name === "mcp") return t.usageWindowMcp;
		if (name === "codeReview") return t.usageWindowCodeReview;
		return titleCase(name);
	};

	const quotaVariantLabel = (variant: string): string => {
		if (variant === "opus") return t.usageVariantOpus;
		if (variant === "code") return t.usageVariantCode;
		return titleCase(variant);
	};

	const quotaWindowHeading = (w: QuotaWindow): string => {
		const parts: string[] = [];
		if (w.limitWindowSeconds !== undefined) parts.push(quotaWindowLabel(w.limitWindowSeconds));
		if (w.name) parts.push(quotaWindowName(w.name));
		return `${parts.join(" · ")}${w.variant ? ` (${quotaVariantLabel(w.variant)})` : ""}`;
	};

	const balanceDetailLabel = (key: BalanceDetailKey): string => {
		if (key === "granted") return t.usageBalanceGranted;
		if (key === "toppedUp") return t.usageBalanceToppedUp;
		if (key === "voucher") return t.usageBalanceVoucher;
		if (key === "cash") return t.usageBalanceCash;
		if (key === "used") return t.usageBalanceUsed;
		return t.usageBalanceLimit;
	};

	const resetCountdown = (value: string | undefined): { text?: string; title?: string; compact?: string } => {
		if (!value) return {};
		const at = new Date(value);
		if (Number.isNaN(at.getTime())) return {};
		const title = fmtQuotaReset(value, lang);
		const diff = at.getTime() - liveNowMs;
		if (diff <= 0) return { text: t.usageResetDueNow, title, compact: t.usageResetDueNow };
		const totalMins = Math.max(1, Math.floor(diff / 60000));
		const totalHours = Math.floor(totalMins / 60);
		const days = Math.floor(totalHours / 24);
		const remHours = totalHours % 24;
		const remMins = totalMins % 60;
		const compact = days >= 1
			? t.usageCompactDaysHours.replace("{d}", String(days)).replace("{h}", String(remHours))
			: totalHours >= 1
				? t.usageCompactHoursMins.replace("{h}", String(totalHours)).replace("{m}", String(remMins))
				: t.usageCompactMins.replace("{m}", String(totalMins));

		const roundedMinutes = Math.max(1, Math.round(diff / 60000));
		if (roundedMinutes < 60) {
			return { text: t.usageResetsInMinutes.replace("{n}", String(roundedMinutes)), title, compact };
		}
		const hours = Math.round(roundedMinutes / 60);
		if (hours < 48) {
			return { text: t.usageResetsInHours.replace("{n}", String(hours)), title, compact };
		}
		return { text: t.usageResetsInDays.replace("{n}", String(Math.round(hours / 24))), title, compact };
	};

	const stampLabel = (probedAt: number): string => {
		const minutes = Math.max(0, Math.round((nowTick - probedAt) / 60000));
		if (minutes < 1) return t.usageUpdatedJustNow;
		if (minutes < 60) return t.usageUpdatedMinutesAgo.replace("{n}", String(minutes));
		const hours = Math.round(minutes / 60);
		if (hours < 24) return t.usageUpdatedHoursAgo.replace("{n}", String(hours));
		return t.usageUpdatedDaysAgo.replace("{n}", String(Math.round(hours / 24)));
	};

	const pacePillLabel = (kind: PaceKind, diff: number | null): string => {
		if (kind === "exhausted") return t.usageLimitReached;
		if (kind === "red_alert") return t.usagePaceRedAlert;
		const signed = diff === null ? "" : diff > 0 ? `+${diff}%` : diff < 0 ? `${diff}%` : "";
		if (kind === "surplus") return `${t.usagePaceSurplus}${signed ? ` ${signed}` : ""}`;
		if (kind === "balanced") return `${t.usagePaceBalanced}${signed ? ` ${signed}` : ""}`;
		if (kind === "fast") return `${t.usagePaceFast}${signed ? ` ${signed}` : ""}`;
		return `${t.usagePaceOverburn}${signed ? ` ${signed}` : ""}`;
	};

	const isXai = providerId === "xai";
	const disclosureText = isXai ? t.usageProbeDisclosure : t.usageReadOnlyDisclosure;

	if (!usage) {
		return (
			<div className={styles.quotaPanel}>
				<div className={styles.pendingStrip}>
					<span>{failed ? t.usageProbeFailed : busy ? t.queryingQuota : disclosureText}</span>
					<button
						type="button"
						className={`pw-chip ${styles.refreshBtn}`}
						disabled={busy}
						title={disclosureText}
						onClick={onRefresh}
					>
						<RefreshIcon spinning={busy} />
						<span>{busy ? t.usageProbing : t.usageProbe}</span>
					</button>
				</div>
			</div>
		);
	}

	const quota: QuotaUsage | undefined = usage.kind === "quota" ? usage : undefined;
	const balance: BalanceUsage | undefined = usage.kind === "balance" ? usage : undefined;
	const xai: XaiUsage | undefined = usage.kind === "xai" ? usage : undefined;

	const headerDotColor = (() => {
		if (quota?.limitReached || balance?.available === false) return RED_ALERT_HEX;
		if (balance && balance.primary !== undefined && amountValue(balance.primary) <= 0) return RED_ALERT_HEX;
		const firstPalette = pickDefaultPaletteId(providerId, quota?.windows[0]?.limitWindowSeconds, 0);
		return resolveDecileSpec(firstPalette, 80, { isLight }).hex;
	})();

	const headerTitle = xai
		? t.usageQuotaLabel
		: balance
			? t.usageBalanceTitle
			: t.usageQuotaBoardTitle;

	const showModeToggle = Boolean(
		xai ||
			(quota && (quota.windows.length > 0 || (quota.extra?.remainingPercent !== undefined && !quota.extra.unlimited))) ||
			(balance && balance.details.some((d) => d.key === "limit") && balance.details.some((d) => d.key === "used")),
	);

	const showDialColumn = Boolean(quota && quota.windows.some((w) => Boolean(w.resetAt)));
	const hasBodyRows = Boolean(
		xai ||
			balance ||
			(quota && (quota.windows.length > 0 || quota.extra || quota.windows.length === 0)),
	);

	const renderQuotaWindowRow = (w: QuotaWindow, index: number) => {
		const rowKey = `${providerId}:win:${w.limitWindowSeconds ?? w.name ?? "window"}:${w.variant ?? ""}:${index}`;
		const paletteId = pickDefaultPaletteId(providerId, w.limitWindowSeconds, index);
		const customHex = customColors[rowKey];
		const spec = resolveDecileSpec(paletteId, w.remainingPercent, { isLight, customHex });
		const heading = quotaWindowHeading(w);
		const pctText = formatBoundaryPercent(w.remainingPercent);
		const tag = windowTagForQuotaWindow(w);
		const countdown = resetCountdown(w.resetAt);
		const shortReset = formatShortResetStamp(w.resetAt);
		const pacing = computeQuotaPacing(w.remainingPercent, w.limitWindowSeconds, w.resetAt, liveNowMs);
		const exact =
			w.remaining !== undefined && w.limit !== undefined
				? t.usageWindowExact.replace("{remaining}", String(w.remaining)).replace("{limit}", String(w.limit))
				: undefined;

		const benchPct = pacing?.benchmarkPct;
		const baseEnd = benchPct !== undefined ? Math.min(clampNumber(w.remainingPercent, 0, 100), benchPct) : 0;
		const deltaWidth = benchPct !== undefined ? Math.abs(benchPct - clampNumber(w.remainingPercent, 0, 100)) : 0;

		const dialTooltip = (() => {
			if (!pacing) return "";
			if (benchPct === undefined) return countdown.title || "";
			const elapsedPct = Math.round(100 - benchPct);
			const remPct = Math.round(benchPct);
			return t.usageDialTooltip
				.replace("{reset}", countdown.title || shortReset || "—")
				.replace("{elapsed}", String(elapsedPct))
				.replace("{pct}", String(remPct));
		})();

		return (
			<div key={rowKey} className={styles.quotaRow}>
				<div className={styles.rowMain}>
					<div className={styles.rowTop}>
						<div className={styles.rowTitleWrap}>
							<MiniRing pct={w.remainingPercent} colorHex={spec.hex} />
							<h4 className={styles.rowTitle}>{heading}</h4>
							{(tag || isActiveProvider) && (
								<span className={styles.badgeList}>
									{tag && <span className={styles.microBadge}>{tag}</span>}
									{isActiveProvider && (
										<span className={`${styles.microBadge} ${styles.microBadgeCurrent}`}>
											{t.usageCurrentTag}
										</span>
									)}
								</span>
							)}
						</div>
						<div className={styles.rowSummary}>
							<span className={`${styles.rowPct} ${spec.isRedAlert ? styles.rowPctAlert : ""}`}>
								{pctText}
							</span>
							{shortReset && (
								<>
									<span className={styles.rowSep} aria-hidden="true">·</span>
									<span className={styles.rowTimeSummary} title={countdown.title}>
										{shortReset}
									</span>
								</>
							)}
							{countdown.compact && (
								<>
									<span className={styles.rowSep} aria-hidden="true">·</span>
									<span className={styles.rowTimeSummary}>{countdown.compact}</span>
								</>
							)}
							<ColorDotPicker
								colorHex={customHex ?? spec.hex}
								ariaLabel={t.usagePickColorAria}
								onPick={(hex) => setRowCustomColor(rowKey, hex)}
								onReset={() => resetRowCustomColor(rowKey)}
							/>
						</div>
					</div>

					<SegmentedBatteryBar
						pct={w.remainingPercent}
						paletteId={paletteId}
						colorMode={colorMode}
						isLight={isLight}
						customHex={customHex}
						scanning={busy}
						label={heading}
					/>

					{pacing && benchPct !== undefined && (
						<div className={styles.pacingRailWrap} title={dialTooltip}>
							<div className={styles.pacingTrack}>
								<div
									className={styles.pacingBaseFill}
									style={{
										width: `${baseEnd.toFixed(2)}%`,
										backgroundColor: spec.baseRail,
									}}
								/>
								<div
									className={styles.pacingDeltaFill}
									style={{
										left: `${baseEnd.toFixed(2)}%`,
										width: `${deltaWidth.toFixed(2)}%`,
										backgroundColor: spec.hex,
									}}
								/>
							</div>
							<div
								className={styles.pacingMarker}
								style={{ left: `${clampNumber(benchPct, 0.8, 99.6).toFixed(2)}%` }}
							/>
						</div>
					)}

					{(countdown.text || exact || pacing?.paceKind) && (
						<div className={styles.rowMetaLine}>
							<div className={styles.rowSubtext}>
								{countdown.text && <span title={countdown.title}>{countdown.text}</span>}
								{pacing && w.limitWindowSeconds !== undefined && w.limitWindowSeconds >= 86400 && pacing.totalHoursFloor >= 1 && (
									<>
										<span aria-hidden="true"> · </span>
										<span>{t.usageEquivHours.replace("{n}", String(pacing.totalHoursFloor))}</span>
									</>
								)}
								{benchPct !== undefined && (
									<>
										<span aria-hidden="true"> · </span>
										<span>{t.usageTimeLeftPct.replace("{pct}", String(Math.round(benchPct)))}</span>
									</>
								)}
								{exact && (
									<>
										{countdown.text && <span aria-hidden="true"> · </span>}
										<span>{exact}</span>
									</>
								)}
							</div>
							{pacing?.paceKind && (
								<span
									className={styles.pacePill}
									style={{
										backgroundColor: spec.pillBg,
										borderColor: spec.pillBorder,
										color: spec.pillText,
									}}
								>
									{pacePillLabel(pacing.paceKind, pacing.paceDiff)}
								</span>
							)}
						</div>
					)}

					{(pacing?.earlyExhaustHours !== undefined || w.overagePermitted) && (
						<div className={styles.rowCaption}>
							{pacing?.earlyExhaustHours !== undefined
								? t.usageWeeklyPacingWarn
										.replace("{pace}", String(pacing.earlyExhaustMultiplier ?? 1))
										.replace("{hours}", String(pacing.earlyExhaustHours))
								: t.usageOveragePermitted}
						</div>
					)}
				</div>

				{showDialColumn && (
					<CircularCountdownDial
						remainSec={pacing?.remainSec}
						benchmarkPct={benchPct}
						spec={spec}
						tooltipText={dialTooltip}
						busy={busy}
						label={heading}
					/>
				)}
			</div>
		);
	};

	const renderExtraPoolRow = (extra: QuotaExtraUsage) => {
		const rowKey = `${providerId}:extra:${extra.kind}`;
		const paletteId = pickDefaultPaletteId(providerId, undefined, 2);
		const customHex = customColors[rowKey];
		const label = extra.kind === "credits" ? t.usageCredits : t.usageExtraUsage;
		const pct = extra.remainingPercent;
		const spec = resolveDecileSpec(paletteId, pct, {
			isLight,
			customHex,
			unknown: pct === undefined,
		});
		const parts: string[] = [];
		if (extra.used) parts.push(`${t.usageBalanceUsed} ${fmtAmount(extra.used)}`);
		if (extra.limit) parts.push(`${t.usageBalanceLimit} ${fmtAmount(extra.limit)}`);
		if (extra.balance) parts.push(`${t.usageQuotaRemaining} ${fmtAmount(extra.balance)}`);

		return (
			<div key={rowKey} className={styles.quotaRow}>
				<div className={styles.rowMain}>
					<div className={styles.rowTop}>
						<div className={styles.rowTitleWrap}>
							<MiniRing
								pct={extra.limitReached ? 0 : extra.unlimited ? 100 : (pct ?? 0)}
								colorHex={extra.limitReached ? RED_ALERT_HEX : spec.hex}
							/>
							<h4 className={styles.rowTitle}>{label}</h4>
							<span className={styles.badgeList}>
								<span className={styles.microBadge}>
									{extra.kind === "credits" ? "CREDITS" : "EXTRA"}
								</span>
							</span>
						</div>
						<div className={styles.rowSummary}>
							{extra.limitReached ? (
								<span className={`${styles.microBadge} ${styles.microBadgeDanger}`}>
									{t.usageLimitReached}
								</span>
							) : extra.unlimited ? (
								<span className={styles.microBadge}>{t.usageCreditsUnlimited}</span>
							) : pct !== undefined ? (
								<>
									<span className={`${styles.rowPct} ${spec.isRedAlert ? styles.rowPctAlert : ""}`}>
										{formatBoundaryPercent(pct)}
									</span>
									<ColorDotPicker
										colorHex={customHex ?? spec.hex}
										ariaLabel={t.usagePickColorAria}
										onPick={(hex) => setRowCustomColor(rowKey, hex)}
										onReset={() => resetRowCustomColor(rowKey)}
									/>
								</>
							) : extra.balance ? (
								<span className={styles.rowPrimaryBalance}>{fmtAmount(extra.balance)}</span>
							) : null}
						</div>
					</div>

					{pct !== undefined && !extra.unlimited && (
						<SegmentedBatteryBar
							pct={pct}
							paletteId={paletteId}
							colorMode={colorMode}
							isLight={isLight}
							customHex={customHex}
							scanning={busy}
							label={label}
						/>
					)}

					{parts.length > 0 && (
						<div className={styles.rowMetaLine}>
							<div className={styles.rowSubtext}>
								<span>{parts.join(" · ")}</span>
							</div>
						</div>
					)}
				</div>
			</div>
		);
	};

	const renderBalanceRow = (bal: BalanceUsage) => {
		const rowKey = `${providerId}:balance`;
		const stack = bal.details.filter(
			(d) => d.key === "granted" || d.key === "toppedUp" || d.key === "voucher" || d.key === "cash",
		);
		const stackTotal = stack.reduce((sum, d) => sum + amountValue(d), 0);
		const limit = bal.details.find((d) => d.key === "limit");
		const used = bal.details.find((d) => d.key === "used");
		const limitVal = amountValue(limit);
		const usedVal = amountValue(used);
		const hasCap = limitVal > 0 && used !== undefined;
		const capRemainingPct = hasCap ? Math.min(100, Math.max(0, Math.round(((limitVal - usedVal) / limitVal) * 100))) : undefined;
		const periods = bal.periodSpend ?? [];

		const primaryLabel = bal.primaryKey === "used" ? t.usageBalanceUsed : t.usageQuotaRemaining;
		const primaryNum = amountValue(bal.primary);
		const isDepleted = bal.primary !== undefined && primaryNum <= 0 && !hasCap;
		const paletteId = pickDefaultPaletteId(providerId, undefined, 0);
		const customHex = customColors[rowKey];
		const spec = resolveDecileSpec(paletteId, capRemainingPct ?? (isDepleted ? 0 : 80), {
			isLight,
			customHex,
		});

		const ringPct =
			capRemainingPct !== undefined
				? capRemainingPct
				: isDepleted
					? 0
					: stackTotal > 0 || primaryNum > 0
						? 100
						: 0;

		return (
			<div key={rowKey} className={styles.quotaRow}>
				<div className={styles.rowMain}>
					<div className={styles.rowTop}>
						<div className={styles.rowTitleWrap}>
							<MiniRing pct={ringPct} colorHex={isDepleted ? RED_ALERT_HEX : spec.hex} />
							<h4 className={styles.rowTitle}>{primaryLabel}</h4>
							<span className={styles.badgeList}>
								{bal.primary?.currency && <span className={styles.microBadge}>{bal.primary.currency}</span>}
								{isActiveProvider && (
									<span className={`${styles.microBadge} ${styles.microBadgeCurrent}`}>
										{t.usageCurrentTag}
									</span>
								)}
							</span>
						</div>
						<div className={styles.rowSummary}>
							<span className={styles.rowPrimaryBalance}>
								{bal.primary ? fmtAmount(bal.primary) : "—"}
							</span>
							{capRemainingPct !== undefined && (
								<>
									<span className={styles.rowSep} aria-hidden="true">·</span>
									<span className={`${styles.rowPct} ${spec.isRedAlert ? styles.rowPctAlert : ""}`}>
										{formatBoundaryPercent(capRemainingPct)}
									</span>
									<ColorDotPicker
										colorHex={customHex ?? spec.hex}
										ariaLabel={t.usagePickColorAria}
										onPick={(hex) => setRowCustomColor(rowKey, hex)}
										onReset={() => resetRowCustomColor(rowKey)}
									/>
								</>
							)}
						</div>
					</div>

					{capRemainingPct !== undefined ? (
						<SegmentedBatteryBar
							pct={capRemainingPct}
							paletteId={paletteId}
							colorMode={colorMode}
							isLight={isLight}
							customHex={customHex}
							scanning={busy}
							label={primaryLabel}
						/>
					) : stack.length > 0 ? (
						<BalanceStackedBatteryBar
							stack={stack}
							stackTotal={stackTotal}
							label={primaryLabel}
							isZero={stackTotal <= 0}
						/>
					) : (
						<SegmentedBatteryBar
							pct={isDepleted ? 0 : primaryNum > 0 ? 100 : 0}
							paletteId={paletteId}
							colorMode={colorMode}
							isLight={isLight}
							customHex={customHex}
							scanning={busy}
							label={primaryLabel}
						/>
					)}

					{(stack.length > 0 || used || periods.length > 0) && (
						<div className={styles.rowMetaLine}>
							<div className={styles.legendRow}>
								{stack.map((detail) => (
									<span key={detail.key} className={styles.legendItem}>
										<i className={styles.legendDot} style={{ background: balanceDetailColor(detail.key) }} />
										<span>{balanceDetailLabel(detail.key)}</span>
										<span style={{ color: "var(--qb-text-secondary)" }}>{fmtAmount(detail)}</span>
									</span>
								))}
								{hasCap && limit && used && (
									<span>
										{t.usageSpendOfLimit
											.replace("{used}", fmtAmount(used))
											.replace("{limit}", fmtAmount(limit))}
									</span>
								)}
								{!hasCap && used && (
									<span>
										{t.usageBalanceUsed} {fmtAmount(used)}
									</span>
								)}
							</div>
							{periods.length > 0 && (
								<div className={styles.legendRow}>
									{periods.map((period) => (
										<span key={period.period} className={styles.legendItem}>
											<span>
												{period.period === "daily"
													? t.usageSpendDaily
													: period.period === "weekly"
														? t.usageSpendWeekly
														: t.usageSpendMonthly}
											</span>
											<span style={{ color: "var(--qb-text-secondary)" }}>{fmtAmount(period)}</span>
										</span>
									))}
								</div>
							)}
						</div>
					)}
				</div>
			</div>
		);
	};

	const renderXaiRows = (xaiUsage: XaiUsage) => {
		const metrics = [
			{
				key: "requests",
				label: t.usageRequests,
				remaining: xaiUsage.requestRemaining,
				limit: xaiUsage.requestLimit,
				format: (v: number) => v.toLocaleString(),
			},
			{
				key: "tokens",
				label: "Tokens",
				remaining: xaiUsage.tokenRemaining,
				limit: xaiUsage.tokenLimit,
				format: (v: number) => fmtTokens(v),
			},
		];
		return metrics.map((m, idx) => {
			const rowKey = `${providerId}:xai:${m.key}`;
			const pct = m.limit > 0 ? Math.min(100, Math.max(0, Math.round((m.remaining / m.limit) * 100))) : 0;
			const paletteId = pickDefaultPaletteId(providerId, undefined, idx);
			const customHex = customColors[rowKey];
			const spec = resolveDecileSpec(paletteId, pct, { isLight, customHex });
			return (
				<div key={rowKey} className={styles.quotaRow}>
					<div className={styles.rowMain}>
						<div className={styles.rowTop}>
							<div className={styles.rowTitleWrap}>
								<MiniRing pct={pct} colorHex={spec.hex} />
								<h4 className={styles.rowTitle}>{m.label}</h4>
							</div>
							<div className={styles.rowSummary}>
								<span className={`${styles.rowPct} ${spec.isRedAlert ? styles.rowPctAlert : ""}`}>
									{formatBoundaryPercent(pct)}
								</span>
								<ColorDotPicker
									colorHex={customHex ?? spec.hex}
									ariaLabel={t.usagePickColorAria}
									onPick={(hex) => setRowCustomColor(rowKey, hex)}
									onReset={() => resetRowCustomColor(rowKey)}
								/>
							</div>
						</div>
						<SegmentedBatteryBar
							pct={pct}
							paletteId={paletteId}
							colorMode={colorMode}
							isLight={isLight}
							customHex={customHex}
							scanning={busy}
							label={m.label}
						/>
						<div className={styles.rowMetaLine}>
							<div className={styles.rowSubtext}>
								<span>
									{m.format(m.remaining)} / {m.format(m.limit)}
								</span>
							</div>
						</div>
					</div>
				</div>
			);
		});
	};

	return (
		<div className={styles.quotaPanel}>
			<div className={`${styles.groupHeader} ${!hasBodyRows ? styles.groupHeaderOnly : ""}`}>
				<div className={styles.groupHeaderLeft}>
					<span className={styles.groupDot} style={{ backgroundColor: headerDotColor }} />
					<span className={styles.groupTitle}>{headerTitle}</span>
					{quota?.planType && (
						<span className={styles.microBadge}>
							{t.usagePlan} {titleCase(quota.planType)}
						</span>
					)}
					{xai && (
						<>
							<span className={styles.microBadge}>{t.usageQuotaLabel}</span>
							<span className={styles.microBadge}>{xai.model}</span>
						</>
					)}
					{isActiveProvider && !quota?.windows.length && (
						<span className={`${styles.microBadge} ${styles.microBadgeCurrent}`}>
							{t.usageCurrentTag}
						</span>
					)}
					{quota?.limitReached && (
						<span className={`${styles.microBadge} ${styles.microBadgeDanger}`}>
							{t.usageLimitReached}
						</span>
					)}
					{balance?.isFreeTier && <span className={styles.microBadge}>{t.usageFreeTier}</span>}
					{balance?.available === false && (
						<span className={`${styles.microBadge} ${styles.microBadgeDanger}`}>
							{t.usageUnavailable}
						</span>
					)}
				</div>
				<div className={styles.groupHeaderRight}>
					{showModeToggle && (
						<div className={styles.colorModeSegmented} role="group" aria-label={headerTitle}>
							<button
								type="button"
								className={styles.segModeBtn}
								data-active={colorMode === "uniform" ? "true" : undefined}
								onClick={() => updateColorMode("uniform")}
							>
								{t.usageColorModeUniform}
							</button>
							<button
								type="button"
								className={styles.segModeBtn}
								data-active={colorMode === "progressive" ? "true" : undefined}
								onClick={() => updateColorMode("progressive")}
							>
								{t.usageColorModeProgressive}
							</button>
						</div>
					)}
					<span className={styles.updatedStamp}>{stampLabel(usage.probedAt)}</span>
					<button
						type="button"
						className={`pw-chip ${styles.refreshBtn}`}
						disabled={busy}
						title={disclosureText}
						onClick={onRefresh}
					>
						<RefreshIcon spinning={busy} />
						<span>{busy ? t.usageProbing : t.usageRefresh}</span>
					</button>
				</div>
			</div>

			{quota && quota.windows.length === 0 && !quota.extra && (
				<div className={styles.pendingStrip}>
					<span>{t.usageNoWindows}</span>
				</div>
			)}

			{quota && quota.windows.length > 0 && quota.windows.map((w, i) => renderQuotaWindowRow(w, i))}
			{quota && quota.windows.length === 0 && quota.extra && (
				<div className={styles.pendingStrip}>
					<span>{t.usageNoWindows}</span>
				</div>
			)}
			{quota?.extra && renderExtraPoolRow(quota.extra)}
			{balance && renderBalanceRow(balance)}
			{xai && renderXaiRows(xai)}
		</div>
	);
});
