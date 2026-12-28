"use client";

import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import { formatCompactNumber, formatInteger, formatUsd, localizeHourLabel, type CompactLang } from "@/lib/usage-stats-shared";
import { LineChartIcon } from "./UsageIcons";
import styles from "./UsageWorkspaceView.module.css";

const CHART_HEIGHT = 220;
const FALLBACK_WIDTH = 720;
const MARGIN = { top: 16, right: 10, bottom: 26, left: 48 };

function clamp(value: number, min: number, max: number): number {
	if (max < min) return min;
	return Math.max(min, Math.min(max, value));
}

/** 容器宽度测量：jsdom 或首屏 SSR 时回退到固定宽度，保证图表始终可渲染。 */
function useContainerWidth(fallback: number): [RefObject<HTMLDivElement | null>, number] {
	const ref = useRef<HTMLDivElement | null>(null);
	const [width, setWidth] = useState(fallback);
	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = () => {
			const next = element.clientWidth;
			if (next > 0) setWidth(next);
		};
		measure();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", measure);
			return () => window.removeEventListener("resize", measure);
		}
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return [ref, width];
}

function roundedTopBarPath(x: number, y: number, width: number, height: number, radius: number): string {
	if (height <= 0 || width <= 0) return "";
	const r = Math.max(0, Math.min(radius, width / 2, height));
	if (r <= 0.01) return `M${x},${y}h${width}v${height}h${-width}Z`;
	return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

/** 抽取互不重叠的 X 轴标签下标。 */
function pickLabelIndices(count: number, hourly: boolean, plotWidth: number): number[] {
	if (count <= 0) return [];
	if (hourly) {
		const out: number[] = [];
		for (let hour = 0; hour < count; hour += 3) out.push(hour);
		return out;
	}
	const maxLabels = Math.max(2, Math.min(8, Math.floor(plotWidth / 72)));
	if (count <= maxLabels) return Array.from({ length: count }, (_, index) => index);
	const step = Math.ceil((count - 1) / (maxLabels - 1));
	const out: number[] = [];
	for (let index = 0; index < count; index += step) out.push(index);
	return out;
}

export interface UsageTrendChartProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

/** 行 4 左侧趋势柱状图：纯 SVG 自绘，带 Y/X 轴、平均虚线、最大柱高亮与 hover tooltip。 */
export function UsageTrendChart({ payload, t, lang }: UsageTrendChartProps) {
	const buckets = payload.buckets;
	const hourly = payload.range === "1" && !payload.customFrom;
	const isCustom = Boolean(payload.customFrom && payload.customTo);
	const [wrapRef, width] = useContainerWidth(FALLBACK_WIDTH);
	const [hover, setHover] = useState<number | null>(null);

	const peak = useMemo(() => buckets.reduce((max, bucket) => (bucket.tokens > max ? bucket.tokens : max), 0), [buckets]);
	const maxIndex = useMemo(() => (peak > 0 ? buckets.findIndex((bucket) => bucket.tokens === peak) : -1), [buckets, peak]);
	const averageLine = Number.isFinite(payload.averageLinePerBucket) && payload.averageLinePerBucket > 0 ? payload.averageLinePerBucket : 0;
	const maxValue = Math.max(peak, averageLine, 0);
	const yScaleMax = maxValue > 0 ? maxValue : 1;

	const innerWidth = Math.max(60, width - MARGIN.left - MARGIN.right);
	const innerHeight = CHART_HEIGHT - MARGIN.top - MARGIN.bottom;
	const count = Math.max(1, buckets.length);
	const slotWidth = innerWidth / count;
	const barGap = count <= 12 ? Math.min(7, slotWidth * 0.28) : count <= 40 ? Math.min(3, slotWidth * 0.22) : slotWidth > 2.5 ? 1 : 0.4;
	const barWidth = Math.max(1, slotWidth - barGap);

	const yOf = (value: number) => MARGIN.top + innerHeight - (value / yScaleMax) * innerHeight;
	const ticks = maxValue > 0 ? [0, maxValue / 2, maxValue] : [0];
	const labelIndices = pickLabelIndices(buckets.length, hourly, innerWidth);
	const title = hourly ? t.uTrendHourly : t.uTrendDaily;
	const avgLegend = !isCustom && payload.range !== "all" ? t.uLegendAvg30 : t.uLegendAvg;

	const displayLabel = (label: string) => localizeHourLabel(label, lang);
	const peakTokens = maxIndex >= 0 ? buckets[maxIndex]!.tokens : 0;

	const avgText = hourly
		? fill(t.uTrendAvgHourly, { avg: formatCompactNumber(averageLine, lang) })
		: !isCustom && payload.range !== "all"
			? fill(t.uTrendAvgDaily, { avg: formatCompactNumber(averageLine, lang) })
			: fill(t.uTrendAvgBucket, { avg: formatCompactNumber(averageLine, lang) });

	const hovered = hover !== null && hover >= 0 && hover < buckets.length ? buckets[hover]! : null;

	return (
		<section className={styles.chartCard} aria-labelledby="usage-trend-title" data-testid="usage-trend-card">
			<div className={styles.chartHead}>
				<h2 id="usage-trend-title" className={styles.cardTitle}>
					<LineChartIcon size={15} className={styles.cardTitleIcon} />
					{title}
				</h2>
				<div className={styles.legend}>
					<span className={styles.legendItem}>
						<span className={styles.legendDot} />
						{fill(t.uLegendPi, { tokens: formatCompactNumber(payload.totals.tokens, lang) })}
					</span>
					<span className={styles.legendItem}>
						<span className={styles.legendDash} />
						{avgLegend}
					</span>
				</div>
			</div>

			<div className={styles.trendPlotWrap} ref={wrapRef}>
				{buckets.length === 0 ? (
					<div className={styles.bdEmpty}>{t.uEmptyRange}</div>
				) : (
					<svg className={styles.trendSvg} width={width} height={CHART_HEIGHT} viewBox={`0 0 ${width} ${CHART_HEIGHT}`} role="img" aria-label={t.uTrendAria}>
						{/* 横向网格线与 Y 轴刻度 */}
						{ticks.map((tick, index) => {
							const y = yOf(tick);
							return (
								<g key={`tick-${index}`}>
									<line x1={MARGIN.left} x2={MARGIN.left + innerWidth} y1={y} y2={y} className={styles.gridLine} />
									<text x={MARGIN.left - 8} y={y + 3.5} textAnchor="end" className={styles.axisLabel}>
										{formatCompactNumber(tick, lang)}
									</text>
								</g>
							);
						})}

						{/* 平均线 */}
						{averageLine > 0 ? (
							<line
								x1={MARGIN.left}
								x2={MARGIN.left + innerWidth}
								y1={clamp(yOf(averageLine), MARGIN.top, MARGIN.top + innerHeight)}
								y2={clamp(yOf(averageLine), MARGIN.top, MARGIN.top + innerHeight)}
								className={styles.avgLine}
								data-testid="usage-trend-average"
							/>
						) : null}

						{/* hover 背景条 */}
						{hover !== null && hover >= 0 && hover < buckets.length ? (
							<rect
								x={MARGIN.left + hover * slotWidth}
								y={MARGIN.top}
								width={slotWidth}
								height={innerHeight}
								className={styles.hoverBand}
								aria-hidden="true"
							/>
						) : null}

						{/* 柱子 */}
						{buckets.map((bucket, index) => {
							if (bucket.tokens <= 0) return null;
							const height = Math.max(1.5, (bucket.tokens / yScaleMax) * innerHeight);
							const x = MARGIN.left + index * slotWidth + (slotWidth - barWidth) / 2;
							const y = MARGIN.top + innerHeight - height;
							const highlighted = index === maxIndex || (hourly && index === buckets.length - 1) || index === hover;
							return (
								<path
									key={bucket.key}
									d={roundedTopBarPath(x, y, barWidth, height, 3)}
									className={highlighted ? styles.barHigh : styles.barLow}
									data-testid={`usage-trend-bar-${index}`}
									data-highlighted={highlighted ? "true" : undefined}
								/>
							);
						})}

						{/* X 轴标签 */}
						{labelIndices.map((index) => {
							const bucket = buckets[index];
							if (!bucket) return null;
							const isFirst = index === 0;
							const isLast = index === buckets.length - 1;
							const anchor = isFirst ? "start" : isLast ? "end" : "middle";
							const x = isFirst ? MARGIN.left + index * slotWidth : isLast ? MARGIN.left + (index + 1) * slotWidth : MARGIN.left + (index + 0.5) * slotWidth;
							return (
								<text key={bucket.key} x={x} y={CHART_HEIGHT - 7} textAnchor={anchor} className={styles.axisLabel}>
									{displayLabel(bucket.label)}
								</text>
							);
						})}

						{/* 透明热区 */}
						{buckets.map((bucket, index) => (
							<rect
								key={`hit-${bucket.key}`}
								x={MARGIN.left + index * slotWidth}
								y={MARGIN.top}
								width={slotWidth}
								height={innerHeight}
								className={styles.hitRect}
								data-testid={`usage-trend-hit-${index}`}
								onMouseEnter={() => setHover(index)}
								onMouseMove={() => setHover(index)}
								onMouseLeave={() => setHover((current) => (current === index ? null : current))}
							/>
						))}
					</svg>
				)}

				{hovered && hover !== null ? (
					<div
						className={styles.tooltip}
						data-testid="usage-trend-tooltip"
						role="tooltip"
						style={{
							left: `${clamp(MARGIN.left + (hover + 0.5) * slotWidth, 80, Math.max(80, width - 80))}px`,
							top: `${clamp(yOf(hovered.tokens) - 10, 58, CHART_HEIGHT - 4)}px`,
						}}
					>
						<div className={styles.tooltipTitle}>{displayLabel(hovered.label)}</div>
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

			<div className={styles.chartFoot}>
				<span className={styles.chartFootStrong}>
					{fill(t.uTrendBusiest, { label: displayLabel(payload.stats.mostActiveLabel), tokens: formatCompactNumber(peakTokens, lang) })}
				</span>
				<span>{avgText}</span>
			</div>
		</section>
	);
}
