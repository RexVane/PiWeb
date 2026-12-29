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

export type UsageMetric = "tokens" | "requests" | "cost" | "cache";

export interface UsageMetricsGridProps {
	metric: UsageMetric;
	onSelect: (value: UsageMetric) => void;
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

type MetricKind = Exclude<UsageMetric, "cache">;

/** 行 3：Token / 请求数 / 估算费用 / 来自缓存 四张指标卡。 */
export function UsageMetricsGrid({ payload, t, lang, metric, onSelect }: UsageMetricsGridProps) {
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
	const noPrice = totals.unpricedTokens > 0 && totals.cost === 0;
	const costSummary = noPrice ? t.uUnpriced : totals.unpricedTokens > 0 ? t.uPartiallyPriced
		: fill(t.uPerRequestCost, { cost: formatUsd(totals.requests > 0 ? totals.cost / totals.requests : 0) });

	const metrics = [
		{ key: "tokens", icon: TokenIcon, label: t.uMetricTokens, value: formatCompactNumber(totals.tokens, lang), summary: tokenSummary },
		{ key: "requests", icon: RequestIcon, label: t.uMetricRequests, value: formatCompactNumber(totals.requests, lang), summary: requestSummary },
		{ key: "cost", icon: CostIcon, label: t.uMetricCost, value: noPrice ? "—" : formatUsd(totals.cost), summary: costSummary },
	] as const;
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
			{metrics.map(({ key, icon: Icon, label, value, summary }) => {
				const compare = key === "cost" && totals.unpricedTokens > 0 ? null : compareText(key);
				const change = compare && previous ? formatChangePercent(totals[key], previous[key]) : null;
				return (
					<button type="button" key={key} className={styles.metricCard}
						aria-label={label} aria-pressed={metric === key} aria-controls="usage-trend"
						data-testid={`usage-metric-${key}`} onClick={() => onSelect(key)}>
						<span className={styles.metricHead}>
							<span className={styles.metricLabel}>
								<Icon size={15} className={styles.metricLabelIcon} />
								{label}
							</span>
							{compare && <span className={styles.metricCompare} title={compare}>
								<span className={styles.compareFull}>{compare}</span>
								{change && <span className={styles.compareShort} aria-hidden>{change}</span>}
							</span>}
						</span>
						<span className={styles.metricValue} title={value}>{value}</span>
						<MiniBars responsive values={buckets.map(bucket => bucket[key])} height={36} gap={sparkGap} className={styles.metricSpark} />
						<span className={styles.metricSummary} title={summary}>{summary}</span>
					</button>
				);
			})}

			<button type="button" className={styles.metricCard} aria-label={t.uMetricCache}
				aria-pressed={metric === "cache"} aria-controls="usage-trend"
				data-testid="usage-metric-cache" onClick={() => onSelect("cache")}>
				<span className={styles.metricHead}>
					<span className={styles.metricLabel}>
						<CacheIcon size={14} className={styles.metricLabelIcon} />
						{t.uMetricCache}
					</span>
					<span className={styles.cacheHit}>{fill(t.uCacheHit, { rate: Math.round(cacheRate) })}</span>
				</span>
				<span className={styles.metricValue} data-testid="usage-cache-rate">
					{cacheRate.toFixed(1)}%
				</span>
				<span className={styles.cacheStack} data-empty={mixTotal <= 0 ? "true" : undefined} aria-hidden="true">
					{mix.filter(item => item.value > 0).map(item => (
						<span key={item.key} className={`${styles.cacheSeg} ${item.className}`}
							style={{ flex: `${item.value} 1 0` }} data-segment={item.key} />
					))}
				</span>
				<span className={styles.cacheLegend}>
					{mix.map(item => (
						<span key={item.key} className={styles.cacheLegendItem} title={`${item.label} ${formatCompactNumber(item.value, lang)}`}>
							<span className={styles.cacheLegendDot} style={{ background: item.color }} />
							{item.label}
						</span>
					))}
				</span>
				<span className={styles.metricSummary}>
					{fill(t.uCacheBreakdown, {
						read: formatCompactNumber(totals.cacheRead, lang),
						write: formatCompactNumber(totals.cacheWrite, lang),
					})}
				</span>
			</button>
		</div>
	);
}
