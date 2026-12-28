"use client";

import type { UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import {
	cacheHitRatePercent,
	formatChangePercent,
	formatCompactNumber,
	formatDecimal,
	formatUsd,
	USAGE_RANGE_DAYS,
	type CompactLang,
} from "@/lib/usage-stats-shared";
import { CacheIcon, CostIcon, RequestIcon, TokenIcon } from "./UsageIcons";
import { MiniBars } from "./UsageSparkline";
import styles from "./UsageWorkspaceView.module.css";

export interface UsageMetricsGridProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

type MetricKind = "tokens" | "requests" | "cost";

/** 行 3：Token / 请求数 / 估算费用 / 来自缓存 四张指标卡。 */
export function UsageMetricsGrid({ payload, t, lang }: UsageMetricsGridProps) {
	const hourly = payload.range === "1" && !payload.customFrom;
	const previous = payload.previousTotals;
	const totals = payload.totals;
	const buckets = payload.buckets;
	const windowDays = payload.range === "1" || payload.range === "all" ? null : USAGE_RANGE_DAYS[payload.range];

	const compareText = (kind: MetricKind): string | null => {
		if (!previous) return null;
		if (kind === "cost" && previous.unpricedTokens > 0) return t.uCostPrevUnpriced;
		const current = kind === "tokens" ? totals.tokens : kind === "requests" ? totals.requests : totals.cost;
		const before = kind === "tokens" ? previous.tokens : kind === "requests" ? previous.requests : previous.cost;
		const change = formatChangePercent(current, before);
		if (change === null) return hourly ? t.uNoYesterday : fill(t.uNoPrevDays, { days: windowDays ?? 0 });
		return hourly ? fill(t.uVsYesterday, { change }) : fill(t.uVsPrevDays, { days: windowDays ?? 0, change });
	};

	const activeHours = buckets.filter((bucket) => bucket.tokens > 0).length;
	const tokenSummary = hourly
		? fill(t.uPerHourSummary, {
				avg: formatCompactNumber(activeHours > 0 ? totals.tokens / activeHours : 0, lang),
				active: activeHours,
				total: buckets.length,
			})
		: fill(t.uPerDaySummary, {
				avg: formatCompactNumber(payload.stats.dailyAverageActiveTokens, lang),
				active: payload.stats.activeDays,
				total: payload.stats.totalDaysWindow,
			});

	const perRequestTokens = totals.requests > 0 ? Math.round(totals.tokens / totals.requests) : 0;
	const requestAverage = hourly
		? activeHours > 0
			? totals.requests / activeHours
			: 0
		: payload.stats.activeDays > 0
			? totals.requests / payload.stats.activeDays
			: 0;
	const requestSummary = hourly
		? fill(t.uPerHourRequests, { avg: formatDecimal(requestAverage, 1), per: formatCompactNumber(perRequestTokens, lang) })
		: fill(t.uPerDayRequests, { avg: formatDecimal(requestAverage, 1), per: formatCompactNumber(perRequestTokens, lang) });
	const costSummary = fill(t.uPerRequestCost, { cost: formatUsd(totals.requests > 0 ? totals.cost / totals.requests : 0) });

	const cacheRate = cacheHitRatePercent(totals.cacheRead, totals.input, totals.cacheWrite);
	const mix = [
		{ key: "read", value: Math.max(0, totals.cacheRead), color: "var(--usage-c1)", label: t.uCacheRead, className: styles.cacheSegRead },
		{ key: "input", value: Math.max(0, totals.input), color: "var(--usage-c3)", label: t.uCacheInput, className: styles.cacheSegInput },
		{ key: "output", value: Math.max(0, totals.output), color: "var(--usage-c2)", label: t.uCacheOutput, className: styles.cacheSegOutput },
	];
	const mixTotal = mix.reduce((sum, item) => sum + item.value, 0);
	const sparkGap = buckets.length > 120 ? 1 : buckets.length > 40 ? 1.6 : 2.4;

	return (
		<div className={styles.rowMetrics} data-testid="usage-metrics-grid">
			<section className={styles.metricCard} aria-label={t.uMetricTokens} data-testid="usage-metric-tokens">
				<div className={styles.metricHead}>
					<span className={styles.metricLabel}>
						<TokenIcon size={14} className={styles.metricLabelIcon} />
						{t.uMetricTokens}
					</span>
					{compareText("tokens") ? <span className={styles.metricCompare}>{compareText("tokens")}</span> : null}
				</div>
				<span className={styles.metricValue}>{formatCompactNumber(totals.tokens, lang)}</span>
				<span className={styles.metricSummary}>{tokenSummary}</span>
				<MiniBars responsive values={buckets.map((bucket) => bucket.tokens)} height={34} gap={sparkGap} className={styles.metricSpark} />
			</section>

			<section className={styles.metricCard} aria-label={t.uMetricRequests} data-testid="usage-metric-requests">
				<div className={styles.metricHead}>
					<span className={styles.metricLabel}>
						<RequestIcon size={14} className={styles.metricLabelIcon} />
						{t.uMetricRequests}
					</span>
					{compareText("requests") ? <span className={styles.metricCompare}>{compareText("requests")}</span> : null}
				</div>
				<span className={styles.metricValue}>{formatCompactNumber(totals.requests, lang)}</span>
				<span className={styles.metricSummary}>{requestSummary}</span>
				<MiniBars responsive values={buckets.map((bucket) => bucket.requests)} height={34} gap={sparkGap} className={styles.metricSpark} />
			</section>

			<section className={styles.metricCard} aria-label={t.uMetricCost} data-testid="usage-metric-cost">
				<div className={styles.metricHead}>
					<span className={styles.metricLabel}>
						<CostIcon size={14} className={styles.metricLabelIcon} />
						{t.uMetricCost}
					</span>
					{compareText("cost") ? <span className={styles.metricCompare}>{compareText("cost")}</span> : null}
				</div>
				<span className={styles.metricValue}>{formatUsd(totals.cost)}</span>
				<span className={styles.metricSummary}>{costSummary}</span>
				<MiniBars responsive values={buckets.map((bucket) => bucket.cost)} height={34} gap={sparkGap} className={styles.metricSpark} />
			</section>

			<section className={styles.metricCard} aria-label={t.uMetricCache} data-testid="usage-metric-cache">
				<div className={styles.metricHead}>
					<span className={styles.metricLabel}>
						<CacheIcon size={14} className={styles.metricLabelIcon} />
						{t.uMetricCache}
					</span>
					<span className={styles.cacheHit}>{fill(t.uCacheHit, { rate: Math.round(cacheRate) })}</span>
				</div>
				<span className={styles.metricValue} data-testid="usage-cache-rate">
					{cacheRate.toFixed(1)}%
				</span>
				<div className={styles.cacheStack} data-empty={mixTotal <= 0 ? "true" : undefined} aria-hidden="true">
					{mixTotal > 0
						? mix
								.filter((item) => item.value > 0)
								.map((item) => (
									<span
										key={item.key}
										className={`${styles.cacheSeg} ${item.className}`}
										style={{ flex: `${item.value} 1 0` }}
										data-segment={item.key}
									/>
								))
						: null}
				</div>
				<div className={styles.cacheLegend}>
					{mix.map((item) => (
						<span key={item.key} className={styles.cacheLegendItem}>
							<span className={styles.cacheLegendDot} style={{ background: item.color }} />
							{item.label}
						</span>
					))}
				</div>
				<span className={styles.metricSummary}>
					{fill(t.uCacheBreakdown, {
						read: formatCompactNumber(totals.cacheRead, lang),
						write: formatCompactNumber(totals.cacheWrite, lang),
					})}
				</span>
			</section>
		</div>
	);
}
