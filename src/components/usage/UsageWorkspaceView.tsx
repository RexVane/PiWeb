"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { UsageRangeKey, UsageViewProps } from "@/lib/contracts/kettu-refresh";
import { clientFetch } from "@/lib/client-fetch";
import { useExitTransition } from "@/hooks/useExitTransition";
import { compactLangOf, useUsageT, type UsageDict } from "@/i18n-usage";
import {
	buildUsageApiUrl,
	describeUsageWindow,
	isValidDateKey,
	localDateKey,
	makeLocalDayTs,
	usageExportSuffix,
	USAGE_RANGE_KEYS,
	type UsageStatsPayloadWithCustom,
} from "@/lib/usage-stats-shared";
import { UsageActivityHeatmap } from "./UsageActivityHeatmap";
import { UsageBreakdownDonut } from "./UsageBreakdownDonut";
import { UsageStatsHeroCard } from "./UsageHeroCards";
import { UsageHourDistribution } from "./UsageHourDistribution";
import { UsageMetricsGrid, type UsageMetric } from "./UsageMetricsGrid";
import { UsagePlanQuotaCard } from "./UsagePlanQuotaCard";
import { UsageTrendChart } from "./UsageTrendChart";
import { CalendarIcon, ChevronDownIcon, DownloadIcon, RefreshIcon } from "./UsageIcons";
import styles from "./UsageWorkspaceView.module.css";

function rangeLabel(range: UsageRangeKey, t: UsageDict): string {
	switch (range) {
		case "1":
			return t.uRangeToday;
		case "7":
			return t.uRange7;
		case "30":
			return t.uRange30;
		case "90":
			return t.uRange90;
		case "365":
			return t.uRange365;
		case "all":
			return t.uRangeAll;
	}
}

interface CustomRange {
	from: string;
	to: string;
}

function firstDayKeyOf(bucketKey: string, fallback: string): string {
	if (/^\d{4}-\d{2}-\d{2}/.test(bucketKey)) return bucketKey.slice(0, 10);
	if (/^\d{4}-\d{2}$/.test(bucketKey)) return `${bucketKey}-01`;
	return fallback;
}

function lastDayKeyOf(bucketKey: string, fallback: string): string {
	if (/^\d{4}-\d{2}-\d{2}/.test(bucketKey)) return bucketKey.slice(0, 10);
	return fallback;
}

/**
 * 用量工作区视图（仅统计本机 Pi 会话）：顶部两张大卡（用量统计 + 套餐额度）、筛选工具栏、
 * 4 张指标卡、趋势图 + 明细环图、活动热力图 + 按小时分布。数据来自 GET /api/usage。
 */
export function UsageWorkspaceView(props: UsageViewProps = {}) {
	const { t, lang } = useUsageT();
	const unitLang = compactLangOf(lang);

	const [range, setRange] = useState<UsageRangeKey>("1");
	const [metric, setMetric] = useState<UsageMetric>("tokens");
	const [customRange, setCustomRange] = useState<CustomRange | null>(null);
	const [payload, setPayload] = useState<UsageStatsPayloadWithCustom | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [syncedAt, setSyncedAt] = useState<number | null>(null);

	const [calendarOpen, setCalendarOpen] = useState(false);
	const [exportOpen, setExportOpen] = useState(false);
	const showCalendar = useExitTransition(calendarOpen);
	const showExport = useExitTransition(exportOpen);
	const [draftFrom, setDraftFrom] = useState("");
	const [draftTo, setDraftTo] = useState("");

	const requestSeq = useRef(0);
	const toolbarRef = useRef<HTMLDivElement | null>(null);
	const calendarTrigger = useRef<HTMLButtonElement>(null);
	const exportTrigger = useRef<HTMLButtonElement>(null);

	const fetchStats = useCallback(async (nextRange: UsageRangeKey, nextCustom: CustomRange | null, force: boolean) => {
		const seq = ++requestSeq.current;
		setBusy(true);
		try {
			const url = buildUsageApiUrl({
				range: nextRange,
				from: nextCustom?.from ?? null,
				to: nextCustom?.to ?? null,
				force,
			});
			const response = await clientFetch(url, { timeoutMs: 60_000 });
			const json = (await response.json().catch(() => null)) as
				| { success?: boolean; data?: UsageStatsPayloadWithCustom; error?: string }
				| null;
			if (seq !== requestSeq.current) return;
			if (!response.ok || !json || json.success === false || !json.data) throw new Error(json?.error || "usage request failed");
			setPayload(json.data);
			setError(null);
			setSyncedAt(Date.now());
		} catch {
			if (seq !== requestSeq.current) return;
			setError("usage request failed");
		} finally {
			if (seq === requestSeq.current) {
				setBusy(false);
				setLoading(false);
			}
		}
	}, []);

	useEffect(() => {
		void fetchStats(range, customRange, false);
	}, [range, customRange, fetchStats]);

	useEffect(() => {
		return () => {
			requestSeq.current += 1;
		};
	}, []);

	useEffect(() => {
		if (!calendarOpen && !exportOpen) return;
		const onMouseDown = (event: MouseEvent) => {
			const target = event.target;
			if (toolbarRef.current && target instanceof Node && toolbarRef.current.contains(target)) return;
			setCalendarOpen(false);
			setExportOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing) return;
			event.preventDefault();
			setCalendarOpen(false);
			setExportOpen(false);
			(calendarOpen ? calendarTrigger : exportTrigger).current?.focus({ preventScroll: true });
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [calendarOpen, exportOpen]);

	const retry = useCallback(() => {
		void fetchStats(range, customRange, true);
	}, [fetchStats, range, customRange]);

	const selectPreset = useCallback((next: UsageRangeKey) => {
		setCalendarOpen(false);
		setExportOpen(false);
		setCustomRange(null);
		setRange(next);
	}, []);

	const toggleCalendar = useCallback(() => {
		setExportOpen(false);
		setCalendarOpen((open) => {
			if (!open) {
				if (customRange) {
					setDraftFrom(customRange.from);
					setDraftTo(customRange.to);
				} else if (payload) {
					const buckets = payload.buckets;
					const fallback = localDateKey(payload.generatedAt);
					const first = buckets[0]?.key ?? "";
					const last = buckets[buckets.length - 1]?.key ?? "";
					setDraftFrom(firstDayKeyOf(first, fallback));
					setDraftTo(lastDayKeyOf(last, fallback));
				} else {
					const today = localDateKey(Date.now());
					setDraftFrom(today);
					setDraftTo(today);
				}
			}
			return !open;
		});
	}, [customRange, payload]);

	const fromTs = makeLocalDayTs(draftFrom, false);
	const toTs = makeLocalDayTs(draftTo, true);
	const draftValid = isValidDateKey(draftFrom) && isValidDateKey(draftTo) && fromTs !== null && toTs !== null && fromTs <= toTs;

	const applyCustom = useCallback(() => {
		if (!draftValid) return;
		setCalendarOpen(false);
		setCustomRange({ from: draftFrom, to: draftTo });
	}, [draftFrom, draftTo, draftValid]);

	const handleExport = useCallback(
		(format: "csv" | "json") => {
			setExportOpen(false);
			const from = payload?.customFrom ?? null;
			const to = payload?.customTo ?? null;
			const effectiveRange = payload?.range ?? range;
			const url = buildUsageApiUrl({ range: effectiveRange, from, to, format });
			const suffix = usageExportSuffix({
				range: effectiveRange,
				customFrom: from ?? undefined,
				customTo: to ?? undefined,
				isCustomRange: Boolean(from && to),
			});
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = `piweb-usage-${suffix}.${format}`;
			anchor.style.display = "none";
			document.body.appendChild(anchor);
			anchor.click();
			anchor.remove();
		},
		[payload, range],
	);

	const windowText = payload ? describeUsageWindow(payload, unitLang) : "";
	const emptyRange = Boolean(payload && payload.totals.requests === 0);
	const showSkeletonRows = !payload && loading;

	const toolbar = (
		<div className={styles.toolbar} data-testid="usage-toolbar" ref={toolbarRef}>
			<div className={styles.segmented} role="group" aria-label={t.uTitle}>
				{USAGE_RANGE_KEYS.map((key) => {
					const active = !customRange && range === key;
					return (
						<button
							key={key}
							type="button"
							className={styles.segButton}
							data-active={active ? "true" : undefined}
							data-range={key}
							aria-pressed={active}
							onClick={() => selectPreset(key)}
						>
							{rangeLabel(key, t)}
						</button>
					);
				})}
			</div>

			<div className={styles.popoverAnchor}>
				<button
					type="button"
					className={styles.toolButton}
					data-active={customRange ? "true" : undefined}
					data-testid="usage-calendar-button"
					ref={calendarTrigger}
					aria-label={t.uCustomRange}
					aria-expanded={calendarOpen}
					title={t.uCustomRange}
					onClick={toggleCalendar}
				>
					<CalendarIcon size={14} />
					{customRange ? <span>{`${customRange.from} ~ ${customRange.to}`}</span> : null}
				</button>
				{showCalendar ? (
					<div className={styles.popover + " pw-popup-motion"} role="dialog" aria-label={t.uCustomRange} data-testid="usage-calendar-popover"
						data-open={calendarOpen} aria-hidden={!calendarOpen || undefined} inert={!calendarOpen || undefined}>
						<div className={styles.dateFields}>
							<label className={styles.dateField}>
								{t.uFromDate}
								<input
									type="date"
									className={styles.dateInput}
									aria-label={t.uFromDate}
									value={draftFrom}
									onChange={(event) => setDraftFrom(event.target.value)}
								/>
							</label>
							<label className={styles.dateField}>
								{t.uToDate}
								<input
									type="date"
									className={styles.dateInput}
									aria-label={t.uToDate}
									value={draftTo}
									onChange={(event) => setDraftTo(event.target.value)}
								/>
							</label>
							<button type="button" className={styles.primaryButton} disabled={!draftValid} onClick={applyCustom}>
								{t.uApply}
							</button>
						</div>
					</div>
				) : null}
			</div>

			<div className={styles.toolbarRight}>
				<span className={styles.rangeText} data-testid="usage-window-text">
					{windowText}
				</span>
				<div className={styles.popoverAnchor}>
					<button
						type="button"
						className={styles.toolButton}
						data-testid="usage-export-button"
						ref={exportTrigger}
						disabled={busy || !payload}
						aria-haspopup="menu"
						aria-expanded={exportOpen}
						onClick={() => {
							setCalendarOpen(false);
							setExportOpen((open) => !open);
						}}
					>
						<DownloadIcon size={14} />
						{t.uExport}
						<ChevronDownIcon size={12} />
					</button>
					{showExport ? (
						<div className={styles.exportPopover + " pw-popup-motion"} role="menu" data-testid="usage-export-menu"
							data-open={exportOpen} aria-hidden={!exportOpen || undefined} inert={!exportOpen || undefined}>
							<button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleExport("csv")}>
								{t.uExportCsv}
							</button>
							<button type="button" role="menuitem" className={styles.menuItem} onClick={() => handleExport("json")}>
								{t.uExportJson}
							</button>
						</div>
					) : null}
				</div>
			</div>
		</div>
	);

	return (
		<div className={styles.root} data-testid="usage-workspace-view">
			<header className={styles.header}>
				<h1 className={styles.headerTitle}>{t.uTitle}</h1>
				<div className={styles.headerRight}>
					<span className={styles.syncText} data-testid="usage-sync-status">
						{busy ? t.uReading : syncedAt !== null ? t.uSynced : ""}
					</span>
					<button
						type="button"
						className={styles.iconButton}
						aria-label={t.uRefresh}
						title={t.uRefresh}
						disabled={busy}
						onClick={retry}
					>
						<RefreshIcon size={15} className={busy ? styles.spinning : undefined} />
					</button>
				</div>
			</header>

			<div className={styles.scroll} data-testid="usage-scroll">
				<div className={styles.content}>
					<div className={styles.rowHero}>
						{payload ? (
							<UsageStatsHeroCard payload={payload} t={t} lang={unitLang} />
						) : (
							<section className={`${styles.card} ${styles.skeletonHero}`} aria-hidden="true" data-testid="usage-hero-skeleton" />
						)}
						<UsagePlanQuotaCard t={t} onOpenSettings={props.onOpenSettings} />
					</div>

					{toolbar}

					{payload ? (
						<>
							{error ? (
								<div className={`${styles.banner} ${styles.bannerError}`} role="alert" data-testid="usage-refresh-error">
									<span>{t.uLoadError}</span>
									<button type="button" className={`${styles.ghostButton} ${styles.bannerSpacer}`} disabled={busy} onClick={retry}>
										{t.uRetry}
									</button>
								</div>
							) : null}
							{emptyRange ? (
								<div className={styles.banner} data-testid="usage-empty-banner">
									{t.uEmptyRange}
								</div>
							) : null}
							<UsageMetricsGrid payload={payload} t={t} lang={unitLang} metric={metric} onSelect={setMetric} />
							<div className={styles.rowCharts}>
								<UsageTrendChart payload={payload} t={t} lang={unitLang} metric={metric} />
								<UsageBreakdownDonut payload={payload} t={t} lang={unitLang} />
							</div>
							<div className={styles.rowActivity}>
								<UsageActivityHeatmap payload={payload} t={t} lang={unitLang} />
								<UsageHourDistribution payload={payload} t={t} lang={unitLang} />
							</div>
							<div className={styles.footer} data-testid="usage-footer">{t.uFooterNote}</div>
						</>
					) : showSkeletonRows ? (
						<div aria-busy="true" data-testid="usage-skeleton-rows">
							<span className={styles.srOnly}>{t.uLoading}</span>
							<div className={styles.rowMetrics}>
								{[0, 1, 2, 3].map((index) => (
									<div key={index} className={`${styles.card} ${styles.skeletonMetric}`} aria-hidden="true" />
								))}
							</div>
							<div className={styles.rowCharts}>
								<div className={`${styles.card} ${styles.skeletonChart}`} aria-hidden="true" />
								<div className={`${styles.card} ${styles.skeletonChart}`} aria-hidden="true" />
							</div>
							<div className={styles.rowActivity}>
								<div className={`${styles.card} ${styles.skeletonChart}`} aria-hidden="true" />
								<div className={`${styles.card} ${styles.skeletonChart}`} aria-hidden="true" />
							</div>
						</div>
					) : error ? (
						<div className={`${styles.card} ${styles.errorState}`} role="alert" data-testid="usage-error-state">
							<span>{t.uLoadError}</span>
							<button type="button" className={styles.ghostButton} disabled={busy} onClick={retry}>
								{t.uRetry}
							</button>
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}
