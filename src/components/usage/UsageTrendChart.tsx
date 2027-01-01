"use client";

import { useMemo, useState, type KeyboardEvent } from "react";
import { usePlotSize } from "./usePlotSize";
import type { UsageBucket, UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import { cacheHitRatePercent, formatCompactNumber, formatDecimal, formatInteger, formatUsd, localizeHourLabel, usageModelLabels, type CompactLang } from "@/lib/usage-stats-shared";
import type { UsageMetric } from "./UsageMetricsGrid";
import { LineChartIcon } from "./UsageIcons";
import styles from "./UsageWorkspaceView.module.css";

const COLORS = ["var(--usage-c1)", "var(--usage-c2)", "var(--usage-c3)", "var(--usage-other)"];

function clamp(value: number, min: number, max: number): number {
	if (max < min) return min;
	return Math.max(min, Math.min(max, value));
}

function roundedTopBarPath(x: number, y: number, width: number, height: number, radius: number): string {
	if (height <= 0 || width <= 0) return "";
	const r = Math.max(0, Math.min(radius, width / 2, height));
	if (r <= 0.01) return `M${x},${y}h${width}v${height}h${-width}Z`;
	return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

function tickScale(max: number, metric: UsageMetric) {
	if (metric === "cache") return { max: 100, ticks: [0, 25, 50, 75, 100] };
	if (!max) return { max: 1, ticks: [0] };
	const unit = 10 ** Math.floor(Math.log10(max / 4));
	const step = Math.max(metric === "cost" ? 0 : 1, (unit * ([1, 2, 2.5, 5, 10].find(n => n * unit >= max / 4) ?? 10)));
	const count = Math.ceil(max / step);
	return { max: count * step, ticks: Array.from({ length: count + 1 }, (_, i) => i * step) };
}

function labelIndices(count: number, hourly: boolean, width: number) {
	if (hourly) {
		const step = width < 220 ? 8 : width < 420 ? 6 : 3;
		return Array.from({ length: 24 / step }, (_, i) => i * step);
	}
	const n = Math.min(count, Math.max(2, Math.floor(width / 66)));
	if (n === 1) return [0];
	return Array.from({ length: n }, (_, i) => Math.round(i * (count - 1) / (n - 1)));
}

function valueOf(item: Pick<UsageBucket, "cacheRead" | "input" | "cacheWrite" | "tokens" | "cost" | "requests">, metric: UsageMetric) {
	return metric === "cache" ? cacheHitRatePercent(item.cacheRead, item.input, item.cacheWrite ?? 0) : item[metric];
}

type Series = { name: string; label?: string; total: number; color: string };

function modelSeries(payload: UsageStatsPayload, t: UsageDict): Series[] {
	const models = payload.breakdownByModel;
	const size = payload.buckets.find(bucket => bucket.modelTokens?.length)?.modelTokens?.length;
	if (!size || size > models.length) return [];
	const labels = usageModelLabels(models);
	const series: Series[] = models.slice(0, size).map((row, index) => ({
		name: row.label, label: labels.get(row.key), total: row.tokens, color: COLORS[index]!,
	}));
	if (models.length > size) {
		const remaining = models.slice(size).reduce((total, row) => total + row.tokens, 0);
		series.push({ name: t.uOther, total: remaining, color: COLORS[3]! });
	}
	return series;
}

function parts(bucket: UsageBucket, series: Series[]) {
	const values = bucket.modelTokens;
	if (!values || !series.length) return [];
	const other = bucket.tokens - values.reduce((sum, n) => sum + n, 0);
	return series.map((item, i) => ({ ...item, value: values[i] ?? other })).filter(item => item.value > 0);
}

export interface UsageTrendChartProps {
	payload: UsageStatsPayload;
	metric: UsageMetric;
	t: UsageDict;
	lang: CompactLang;
}

export function UsageTrendChart({ payload, metric, t, lang }: UsageTrendChartProps) {
	const buckets = payload.buckets;
	const granularity = payload.granularity ?? (payload.range === "1" && !payload.customFrom ? "hour"
		: /^\d{4}-\d{2}$/.test(buckets[0]?.key ?? "") ? "month" : "day");
	const hourly = granularity === "hour";
	const title = { hour: t.uTrendHourly, day: t.uTrendDaily, week: t.uTrendWeekly, month: t.uTrendMonthly }[granularity];
	const metricLabel = { tokens: t.uMetricTokens, requests: t.uMetricRequests, cost: t.uMetricCost, cache: t.uMetricCache }[metric];
	const { ref, width, height } = usePlotSize();
	const [hover, setHover] = useState<number | null>(null);
	const [selected, setSelected] = useState<number | null>(null);
	const [resetKey, setResetKey] = useState(() => ({ payload, metric }));
	if (resetKey.payload !== payload || resetKey.metric !== metric) {
		setResetKey({ payload, metric });
		if (hover !== null) setHover(null);
		if (selected !== null) setSelected(null);
	}

	const values = buckets.map(bucket => valueOf(bucket, metric));
	const total = valueOf(payload.totals, metric);
	const peak = Math.max(0, ...values);
	const peakIndex = peak ? values.indexOf(peak) : -1;
	const hasPrice = metric !== "cost" || !payload.totals.unpricedTokens || total > 0;
	const average = metric === "tokens" ? payload.averageLinePerBucket
		: metric === "cache" ? total : total / Math.max(1, buckets.length);
	const avgLabel = metric === "tokens" && payload.range !== "all" && !payload.customFrom ? t.uLegendAvg30 : t.uLegendAvg;
	const series = useMemo(() => metric === "tokens" ? modelSeries(payload, t) : [], [metric, payload, t]);
	const display = (value: number) => metric === "cost" ? formatUsd(value)
		: metric === "cache" ? `${formatDecimal(value)}%` : formatCompactNumber(value, lang);
	// 桶自带标签（服务端给的是中文「14时」）按界面语言本地化；缺标签时用词典兜底，不再硬编码「时」。
	const label = (index: number) => {
		const bucketLabel = buckets[index]?.label;
		if (bucketLabel) return localizeHourLabel(bucketLabel, lang);
		return fill(t.uHourLabel, { h: String(index) });
	};
	const scale = tickScale(Math.max(peak, average), metric);
	const left = clamp(Math.max(...scale.ticks.map(tick => display(tick).length)) * 6.5 + 12, 32, 82);
	const top = 31;
	const base = height - 30;
	const plotHeight = Math.max(1, base - top);
	const plotWidth = Math.max(1, width - left - 8);
	// 今天始终按完整的一天定位。未来时段只画轴，不制造零用量记录或可交互的柱子。
	const count = hourly ? 24 : Math.max(1, buckets.length);
	const step = plotWidth / count;
	const barWidth = Math.min(42, step * (count < 10 ? .65 : count < 60 ? .78 : .86));
	const middle = (index: number) => left + (index + .5) * step;
	const yOf = (value: number) => base - plotHeight * value / scale.max;
	const nowX = left + step * (buckets.length - 1 + new Date(payload.generatedAt).getMinutes() / 60);
	const active = hover ?? selected;
	const detail = active === null ? undefined : buckets[active];
	const tipWidth = Math.min(208, width);
	const pointer = detail && active !== null ? active : Math.max(0, buckets.length - 1);

	const navigate = (event: KeyboardEvent) => {
		let next = selected ?? pointer;
		switch (event.key) {
			case "ArrowLeft": case "ArrowDown": next--; break;
			case "ArrowRight": case "ArrowUp": next++; break;
			case "Home": next = 0; break;
			case "End": next = buckets.length - 1; break;
			case "Escape": setSelected(null); setHover(null); return;
			default: return;
		}
		event.preventDefault();
		setHover(null);
		setSelected(clamp(next, 0, buckets.length - 1));
	};

	return (
		<section id="usage-trend" className={styles.chartCard + " " + styles.trendCard} aria-labelledby="usage-trend-title"
			data-testid="usage-trend-card" data-metric={metric} data-granularity={granularity}>
			<div className={styles.chartHead}>
				<h2 id="usage-trend-title" className={styles.cardTitle}>
					<LineChartIcon size={15} className={styles.cardTitleIcon} />
					{title}
				</h2>
				<div className={styles.legend}>
					{series.length ? series.map((item, i) => (
						<span key={i} className={styles.legendItem} title={item.name + " · " + display(item.total)}>
							<span className={styles.legendDot} style={{ background: item.color }} />
							<span className={styles.legendName}>{item.label ?? item.name}</span>
							<span className={styles.legendTotal}>{display(item.total)}</span>
						</span>
					)) : (
						<span className={styles.legendItem}>
							<span className={styles.legendDot} />
							{metric === "tokens" ? fill(t.uLegendPi, { tokens: display(total) }) : `${metricLabel} ${hasPrice ? display(total) : "—"}`}
						</span>
					)}
					{average > 0 && <span className={styles.legendItem}><span className={styles.legendDash} />{avgLabel}</span>}
				</div>
			</div>

			<div className={styles.trendPlotWrap} ref={ref} tabIndex={buckets.length ? 0 : undefined}
				role={buckets.length ? "slider" : undefined} aria-label={t.uTrendAria + " · " + metricLabel}
				aria-valuemin={0} aria-valuemax={Math.max(0, buckets.length - 1)} aria-valuenow={pointer}
				aria-valuetext={`${label(pointer)} · ${hasPrice ? display(values[pointer] ?? 0) : t.uUnpriced}`}
				onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setSelected(pointer); }}
				onBlur={() => setSelected(null)} onKeyDown={navigate}>
				<svg className={styles.trendSvg} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
					{scale.ticks.map(tick => (
						<g key={tick}>
							<line x1={left} x2={left + plotWidth} y1={yOf(tick)} y2={yOf(tick)} className={styles.gridLine} />
							<text x={left - 8} y={yOf(tick) + 3.5} textAnchor="end" className={styles.axisLabel}>{display(tick)}</text>
						</g>
					))}
					{detail && <rect x={left + pointer * step} y={top} width={step} height={plotHeight} className={styles.hoverBand} />}
					<g key={metric + "-" + granularity + "-" + buckets[0]?.key} className={styles.barGroup}>
						{buckets.map((bucket, index) => {
							const value = values[index]!;
							if (value <= 0) return null;
							const x = middle(index) - barWidth / 2;
							const pieces = parts(bucket, series);
							if (!pieces.length) pieces.push({ value, name: metric, color: "var(--usage-c1)", total });
							let offset = 0;
							return (
								<g key={bucket.key} data-testid={`usage-trend-bar-${index}`} data-dim={detail && index !== pointer || undefined}>
									{pieces.map((part, i) => {
										const h = plotHeight * part.value / scale.max;
										offset += part.value;
										return <path key={i} fill={part.color} data-model={series.length ? part.name : undefined}
											d={roundedTopBarPath(x, yOf(offset), barWidth, h, i === pieces.length - 1 ? 3 : 0)} />;
									})}
								</g>
							);
						})}
					</g>
					{average > 0 && <line x1={left} x2={left + plotWidth} y1={yOf(average)} y2={yOf(average)}
						className={styles.avgLine} data-testid="usage-trend-average" />}
					{hourly && buckets.length > 0 && (
						<g data-testid="usage-trend-now">
							<line x1={nowX} x2={nowX} y1={top - 8} y2={base} className={styles.nowLine} />
							<text x={clamp(nowX, left, width - 24)} y={14} textAnchor="middle" className={styles.axisLabel}>{t.uNow}</text>
						</g>
					)}
					{peakIndex >= 0 && <text className={styles.peakLabel} data-testid="usage-trend-peak"
						x={clamp(middle(peakIndex), left + 18, width - 32)}
						y={Math.max(hourly && Math.abs(middle(peakIndex) - nowX) < 64 ? 28 : 14, yOf(peak) - 8)}
						textAnchor="middle" aria-label={fill(t.uPeak, { value: display(peak) })}>{display(peak)}</text>}
					{labelIndices(count, hourly, plotWidth).map(index => (
						<text key={index} x={middle(index)} y={height - 7} textAnchor={index === count - 1 && step < 55 ? "end" : "middle"}
							className={styles.axisLabel}>{label(index)}</text>
					))}
					{buckets.map((bucket, index) => (
						<rect key={bucket.key} x={left + index * step} y={top} width={step} height={plotHeight} className={styles.hitRect}
							data-testid={`usage-trend-hit-${index}`} onMouseEnter={() => setHover(index)}
							onMouseLeave={() => setHover(current => current === index ? null : current)}
							onClick={() => { ref.current?.focus({ preventScroll: true }); setSelected(selected === index ? null : index); setHover(null); }}
						/>
					))}
				</svg>
				{(!hasPrice || !buckets.length) && <div className={styles.emptyChart}>{hasPrice ? t.uEmptyRange : t.uUnpriced}</div>}
				{detail && (
					<div className={styles.tooltip + " " + styles.trendTip} data-testid="usage-trend-tooltip" role="tooltip"
						style={{ width: tipWidth, left: clamp(middle(pointer) + (middle(pointer) < width / 2 ? 12 : -tipWidth - 12), 0, width - tipWidth),
							top: clamp(yOf(values[pointer]!) - 60, 4, height - 208) }}>
						<div className={styles.tooltipTitle}>{label(pointer)}</div>
						<div className={styles.tooltipRow}><span>{t.uTooltipTokens}</span><b>{formatInteger(detail.tokens)}</b></div>
						{parts(detail, series).map((item, i) => (
							<div key={i} className={styles.tooltipRow}>
								<span title={item.name}><i className={styles.legendDot} style={{ background: item.color }} /> {item.label ?? item.name}</span><b>{formatInteger(item.value)}</b>
							</div>
						))}
						<div className={styles.tooltipRow}><span>{t.uTooltipRequests}</span><b>{formatInteger(detail.requests)}</b></div>
						<div className={styles.tooltipRow}><span>{t.uTooltipCost}</span><b>{detail.unpricedTokens && !detail.cost ? "—" : formatUsd(detail.cost)}</b></div>
						<div className={styles.tooltipRow}><span>{t.uMetricCache}</span><b>{valueOf(detail, "cache").toFixed(1)}%</b></div>
						{metric === "cache" && <div className={styles.tooltipRow}><span>{t.uCacheTokens}</span><b>{formatInteger(detail.cacheRead)}</b></div>}
						{Boolean(detail.unpricedTokens) && <div>{detail.cost ? t.uPartiallyPriced : t.uUnpriced}</div>}
					</div>
				)}
			</div>
			<div className={styles.chartFoot}>
				{peakIndex >= 0 && <span className={styles.chartFootStrong}>{fill(t.uTrendBusiest, { label: label(peakIndex), tokens: display(peak) })}</span>}
				{hasPrice && <span>{fill(metric === "cache" ? t.uTrendAvgBucket : hourly ? t.uTrendAvgHourly
					: granularity === "day" ? t.uTrendAvgDaily : t.uTrendAvgBucket, { avg: display(average) })}</span>}
				{metric === "cost" && payload.totals.unpricedTokens > 0 && <span>{hasPrice ? t.uPartiallyPriced : t.uUnpriced}</span>}
			</div>
		</section>
	);
}
