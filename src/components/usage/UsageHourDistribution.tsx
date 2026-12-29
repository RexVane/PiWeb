"use client";

import { useMemo } from "react";
import { useChartTooltip } from "./useChartTooltip";
import type { UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import {
	computeHourStats,
	formatInteger,
	formatUsd,
	hourBucketLabel,
	localizeHourLabel,
	shareToPercent,
	type CompactLang,
} from "@/lib/usage-stats-shared";
import { LineChartIcon } from "./UsageIcons";
import styles from "./UsageWorkspaceView.module.css";

const AXIS_HOURS = [0, 6, 12, 18] as const;

export interface UsageHourDistributionProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

/** 行 5 右侧「按小时的分布」：近 30 天 24 根暖橙柱，最忙的连续 2 小时窗口背后铺柔色背景块。 */
export function UsageHourDistribution({ payload, t, lang }: UsageHourDistributionProps) {
	const { value: hover, setValue: setHover, wrapRef: plotRef, touchStartRef } = useChartTooltip<number>("[data-hour]");
	const distribution = useMemo(() => {
		const list = payload.hourDistribution;
		return Array.from({ length: 24 }, (_, hour) => {
			const bucket = list.find((item) => item.key === String(hour));
			return {
				hour,
				label: bucket?.label ?? hourBucketLabel(hour),
				tokens: bucket && Number.isFinite(bucket.tokens) && bucket.tokens > 0 ? bucket.tokens : 0,
				requests: bucket?.requests ?? 0,
				cost: bucket?.cost ?? 0,
			};
		});
	}, [payload.hourDistribution]);

	const stats = useMemo(() => computeHourStats(payload.hourDistribution), [payload.hourDistribution]);
	const maxTokens = distribution.reduce((max, item) => (item.tokens > max ? item.tokens : max), 0);
	const peakHour = maxTokens > 0 ? distribution.find((item) => item.tokens === maxTokens)?.hour ?? -1 : -1;
	const topStart = stats.topHoursStart;

	const bands = useMemo(() => {
		if (topStart === null) return [] as Array<{ left: number; width: number }>;
		if (topStart === 23) {
			return [
				{ left: (23 / 24) * 100, width: (1 / 24) * 100 },
				{ left: 0, width: (1 / 24) * 100 },
			];
		}
		return [{ left: (topStart / 24) * 100, width: (2 / 24) * 100 }];
	}, [topStart]);

	const hovered = hover !== null ? distribution[hover] : undefined;
	const summary = fill(t.uHourDistSummary, {
		busiest: localizeHourLabel(stats.busiestHourLabel, lang),
		range: localizeHourLabel(stats.topHoursRangeLabel, lang),
		share: shareToPercent(stats.topHoursShare),
		quietest: localizeHourLabel(stats.quietestHourLabel, lang),
	});

	return (
		<section className={styles.hourCard} aria-labelledby="usage-hour-title" data-testid="usage-hour-card">
			<div className={styles.cardTitleRow}>
				<h2 id="usage-hour-title" className={styles.cardTitle}>
					<LineChartIcon size={15} className={styles.cardTitleIcon} />
					{t.uHourDistTitle}
				</h2>
				<span className={styles.cardMeta}>{t.uHourDistRange}</span>
			</div>

			<div className={styles.hourPlot} ref={plotRef}>
				<div className={styles.hourBars} role="img" aria-label={t.uHourDistAria}>
					{bands.map((band, index) => (
						<span
							key={`band-${index}`}
							className={styles.hourBand}
							data-testid={`usage-hour-band-${index}`}
							style={{ left: `${band.left}%`, width: `${band.width}%` }}
							aria-hidden="true"
						/>
					))}
					{distribution.map((item) => {
						const heightPct = maxTokens > 0 && item.tokens > 0 ? Math.max(4, (item.tokens / maxTokens) * 100) : 0;
						return (
							<span
								key={item.hour}
								className={styles.hourBarSlot}
								data-hour={item.hour}
								data-peak={item.hour === peakHour ? "true" : undefined}
								data-testid={`usage-hour-slot-${item.hour}`}
								onMouseEnter={() => setHover(item.hour)}
								onPointerDown={(event) => {
									if (event.pointerType !== "mouse") {
										touchStartRef.current = { x: event.clientX, y: event.clientY };
										setHover(item.hour);
									}
								}}
								onMouseLeave={() => setHover((current) => (current === item.hour ? null : current))}
							>
								{item.tokens > 0 ? <span className={styles.hourBar} style={{ height: `${heightPct}%` }} /> : null}
							</span>
						);
					})}
				</div>
				<div className={styles.hourAxis} aria-hidden="true">
					{AXIS_HOURS.map((hour) => (
						<span key={hour} className={styles.hourAxisTick} style={{ left: `${(hour / 24) * 100}%` }}>
							{localizeHourLabel(hourBucketLabel(hour), lang)}
						</span>
					))}
				</div>
				{hovered ? (
					<div
						className={styles.tooltip}
						role="tooltip"
						data-testid="usage-hour-tooltip"
						style={{
							left: `clamp(96px, ${((hovered.hour + 0.5) / 24) * 100}%, 100% - 96px)`,
							top: `max(40px, calc((100% - 22px) * ${maxTokens > 0 ? 1 - hovered.tokens / maxTokens : 0}))`,
						}}
					>
						<div className={styles.tooltipTitle}>{localizeHourLabel(hovered.label, lang)}</div>
						<div className={styles.tooltipRow}>
							<span>{t.uTooltipTokens}</span>
							<b>{formatInteger(hovered.tokens)}</b>
						</div>
						<div className={styles.tooltipRow}>
							<span>{t.uTooltipRequests}</span>
							<b>{formatInteger(hovered.requests)}</b>
						</div>
						<div className={styles.tooltipRow}>
							<span>{t.uTooltipCost}</span>
							<b>{formatUsd(hovered.cost)}</b>
						</div>
					</div>
				) : null}
			</div>

			<div className={styles.hourSummary} data-testid="usage-hour-summary">
				{summary}
			</div>
		</section>
	);
}
