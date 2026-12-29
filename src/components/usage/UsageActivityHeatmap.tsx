"use client";

import { useMemo } from "react";
import { useChartTooltip } from "./useChartTooltip";
import type { UsageDayActivity, UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import {
	formatCompactNumber,
	formatInteger,
	localDateKey,
	localDayStart,
	makeLocalDayTs,
	shareToPercent,
	shiftLocalDays,
	WEEKDAY_KEYS,
	type CompactLang,
	type WeekdayKey,
} from "@/lib/usage-stats-shared";
import { LineChartIcon } from "./UsageIcons";
import { usePlotSize } from "./usePlotSize";
import styles from "./UsageWorkspaceView.module.css";

const ROWS = 7;
const COLS = 53;
const LEFT = 28;
const TOP = 16;
const EDGE_PAD = 1.5;
const WEEKDAY_ROWS = [0, 2, 4] as const;

interface HeatCell {
	dateKey: string;
	col: number;
	row: number;
	level: UsageDayActivity["level"];
	tokens: number;
	requests: number;
	future: boolean;
	today: boolean;
}

interface HeatTip {
	dateKey: string;
	tokens: number;
	requests: number;
	leftPct: number;
	topPct: number;
}

const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const RU_MONTHS = ["янв.", "февр.", "март", "апр.", "май", "июнь", "июль", "авг.", "сент.", "окт.", "нояб.", "дек."];

function monthShortLabel(monthIndex: number, lang: CompactLang): string {
	if (lang === "zh" || lang === "zh-Hant" || lang === "ja") return `${monthIndex + 1}月`;
	if (lang === "ru") return RU_MONTHS[monthIndex] ?? String(monthIndex + 1);
	return EN_MONTHS[monthIndex] ?? String(monthIndex + 1);
}

function weekdayAxisLabels(lang: CompactLang): string[] {
	if (lang === "zh" || lang === "zh-Hant") return ["一", "三", "五"];
	if (lang === "ja") return ["月", "水", "金"];
	if (lang === "ru") return ["Пн", "Ср", "Пт"];
	return ["Mon", "Wed", "Fri"];
}

const WEEKDAY_LABEL_KEY: Record<WeekdayKey, "uWeekdaySun" | "uWeekdayMon" | "uWeekdayTue" | "uWeekdayWed" | "uWeekdayThu" | "uWeekdayFri" | "uWeekdaySat"> = {
	sun: "uWeekdaySun",
	mon: "uWeekdayMon",
	tue: "uWeekdayTue",
	wed: "uWeekdayWed",
	thu: "uWeekdayThu",
	fri: "uWeekdayFri",
	sat: "uWeekdaySat",
};

export interface UsageActivityHeatmapProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

/** 行 5 左侧「活动」：GitHub 风格 53 周 × 7 天热力图 + 近一年统计。 */
export function UsageActivityHeatmap({ payload, t, lang }: UsageActivityHeatmapProps) {
	const { value: tip, setValue: setTip, wrapRef, touchStartRef } = useChartTooltip<HeatTip>("[data-date]");
	const days = payload.activityDaily;
	const stats = payload.stats;
	const { ref, width, height } = usePlotSize({ width: 714, height: 106 });
	// 横纵间距跟随可用区域变化，留出边线余量确保最近一周和轴文字在窄屏也不被切。
	const dx = Math.max(1, (width - LEFT - EDGE_PAD) / COLS);
	const dy = Math.max(1, (height - TOP - EDGE_PAD) / ROWS);
	const cellWidth = Math.max(1, dx - Math.min(dx * 0.21, 3));
	const cellHeight = Math.max(1, dy - Math.min(dy * 0.21, 3));
	const labelWidth = lang === "ru" ? 36 : 26;
	const weekdayFontSize = Math.max(6.5, Math.min(10.5, dy * 1.65));

	const { cells, monthLabels } = useMemo(() => {
		const byDate = new Map<string, UsageDayActivity>();
		for (const day of days) byDate.set(day.date, day);
		const lastDayKey = days.length > 0 ? days[days.length - 1]!.date : localDateKey(payload.generatedAt);
		const todayStartTs = makeLocalDayTs(lastDayKey, false) ?? localDayStart(payload.generatedAt);
		const mondayOffset = (new Date(todayStartTs).getDay() + 6) % 7;
		const currentMonday = shiftLocalDays(todayStartTs, -mondayOffset);
		const gridStart = shiftLocalDays(currentMonday, -(COLS - 1) * 7);
		const builtCells: HeatCell[] = [];
		for (let col = 0; col < COLS; col += 1) {
			for (let row = 0; row < ROWS; row += 1) {
				const ts = shiftLocalDays(gridStart, col * 7 + row);
				const dateKey = localDateKey(ts);
				const day = byDate.get(dateKey);
				builtCells.push({
					dateKey,
					col,
					row,
					level: day?.level ?? 0,
					tokens: day?.tokens ?? 0,
					requests: day?.requests ?? 0,
					future: ts > todayStartTs,
					today: dateKey === lastDayKey,
				});
			}
		}
		const labels: Array<{ col: number; text: string }> = [];
		let lastMonth = -1;
		let lastLabelCol = -99;
		for (let col = 0; col < COLS; col += 1) {
			const month = new Date(shiftLocalDays(gridStart, col * 7)).getMonth();
			if (month !== lastMonth) {
				lastMonth = month;
				if (col - lastLabelCol >= 3) {
					labels.push({ col, text: monthShortLabel(month, lang) });
					lastLabelCol = col;
				}
			}
		}
		return { cells: builtCells, monthLabels: labels };
	}, [days, payload.generatedAt, lang]);

	const visibleMonthLabels = useMemo(() => {
		const minGap = labelWidth + 6;
		const maxX = width - labelWidth;
		const out: Array<{ col: number; x: number; text: string }> = [];
		let lastX = -Infinity;
		for (const label of monthLabels) {
			const x = LEFT + label.col * dx;
			if (x > maxX || x - lastX < minGap) continue;
			out.push({ col: label.col, x, text: label.text });
			lastX = x;
		}
		return out;
	}, [monthLabels, dx, width, labelWidth]);

	const activeDays = days.filter((day) => day.tokens > 0).length;
	const totalDays = days.length;
	const yearTokens = days.reduce((sum, day) => sum + (Number.isFinite(day.tokens) ? day.tokens : 0), 0);
	const dailyAverage = activeDays > 0 ? Math.round(yearTokens / activeDays) : 0;
	const weekdayLabels = weekdayAxisLabels(lang);
	const mostActiveWeekday = (WEEKDAY_KEYS as readonly string[]).includes(stats.mostActiveWeekday) ? (stats.mostActiveWeekday as WeekdayKey) : "sun";
	const showTip = (cell: HeatCell) => {
		setTip({
			dateKey: cell.dateKey,
			tokens: cell.tokens,
			requests: cell.requests,
			leftPct: ((LEFT + cell.col * dx + cellWidth / 2) / width) * 100,
			topPct: ((TOP + cell.row * dy) / height) * 100,
		});
	};

	return (
		<section className={styles.activityCard} aria-labelledby="usage-activity-title" data-testid="usage-activity-card">
			<div className={styles.cardTitleRow}>
				<h2 id="usage-activity-title" className={styles.cardTitle}>
					<LineChartIcon size={15} className={styles.cardTitleIcon} />
					{t.uActivityTitle}
				</h2>
				<span className={styles.cardMeta}>{t.uActivityHint}</span>
				<span className={styles.heatLegend} aria-hidden="true">
					{t.uActivityLess}
					{[0, 1, 2, 3, 4].map((level) => (
						<span key={level} className={styles.heatLegendSwatch} data-level={level} />
					))}
					{t.uActivityMore}
				</span>
			</div>

			<div className={styles.heatWrap} ref={wrapRef}>
				<div className={styles.heatScroll} ref={ref}>
					<svg
						className={styles.heatSvg}
						viewBox={`0 0 ${width} ${height}`}
						role="img"
						aria-label={t.uActivityAria}
						onMouseLeave={() => setTip(null)}
					>
						{visibleMonthLabels.map((label) => (
							<text key={`month-${label.col}`} x={label.x} y={11} className={styles.heatMonthLabel}>
								{label.text}
							</text>
						))}
						{WEEKDAY_ROWS.map((row, index) => (
							<text
								key={`day-${row}`}
								x={0}
								y={TOP + row * dy + cellHeight / 2}
								dominantBaseline="middle"
								className={styles.heatDayLabel}
								style={{ fontSize: `${weekdayFontSize.toFixed(2)}px` }}
							>
								{weekdayLabels[index]}
							</text>
						))}
						{cells.map((cell) => {
							if (cell.future) return null;
							const className = cell.today ? `${styles.heatCell} ${styles.heatCellToday}` : styles.heatCell;
							return (
								<rect
									key={cell.dateKey}
									x={LEFT + cell.col * dx}
									y={TOP + cell.row * dy}
									width={cellWidth}
									height={cellHeight}
									rx={Math.min(2.5, cellWidth / 4, cellHeight / 4)}
									className={className}
									data-level={cell.level}
									data-date={cell.dateKey}
									data-testid={`usage-heat-cell-${cell.dateKey}`}
									onMouseEnter={() => showTip(cell)}
									onPointerDown={(event) => {
										if (event.pointerType !== "mouse") {
											touchStartRef.current = { x: event.clientX, y: event.clientY };
											showTip(cell);
										}
									}}
								/>
							);
						})}
					</svg>
				</div>
				{tip ? (
					<div
						className={styles.tooltip}
						role="tooltip"
						data-testid="usage-heat-tooltip"
						style={{ left: `clamp(96px, ${tip.leftPct}%, 100% - 96px)`, top: `${tip.topPct}%` }}
					>
						<div className={styles.tooltipTitle}>{tip.dateKey}</div>
						<div className={styles.tooltipRow}>
							<span>{t.uTooltipTokens}</span>
							<b>{formatInteger(tip.tokens)}</b>
						</div>
						<div className={styles.tooltipRow}>
							<span>{t.uTooltipRequests}</span>
							<b>{formatInteger(tip.requests)}</b>
						</div>
					</div>
				) : null}
			</div>

			<dl className={styles.activityStats}>
				<div className={styles.activityStat}>
					<dt className={styles.activityStatLabel}>{t.uStatActiveDays}</dt>
					<dd className={styles.activityStatValue} data-testid="usage-activity-active-days">
						{fill(t.uStatActiveDaysValue, { active: activeDays, total: totalDays })}
					</dd>
				</div>
				<div className={styles.activityStat}>
					<dt className={styles.activityStatLabel}>{t.uStatDailyAvg}</dt>
					<dd className={styles.activityStatValue}>
						{formatCompactNumber(dailyAverage, lang)}
						<span className={styles.activityStatTail}>{t.uStatDailyAvgTail}</span>
					</dd>
				</div>
				<div className={styles.activityStat}>
					<dt className={styles.activityStatLabel}>{t.uStatCurrentStreak}</dt>
					<dd className={styles.activityStatValue} data-testid="usage-activity-current-streak">
						{fill(t.uStatDays, { count: stats.currentStreak })}
					</dd>
				</div>
				<div className={styles.activityStat}>
					<dt className={styles.activityStatLabel}>{t.uStatLongestStreak}</dt>
					<dd className={styles.activityStatValue} data-testid="usage-activity-longest-streak">
						{fill(t.uStatDays, { count: stats.longestStreak })}
					</dd>
					{stats.longestStreakRange ? <span className={styles.activityStatSub}>{stats.longestStreakRange}</span> : null}
				</div>
				<div className={styles.activityStat}>
					<dt className={styles.activityStatLabel}>{t.uStatMostActiveWeekday}</dt>
					<dd className={styles.activityStatValue} data-testid="usage-activity-weekday">
						{`${t[WEEKDAY_LABEL_KEY[mostActiveWeekday]]} ${shareToPercent(stats.mostActiveWeekdayShare)}%`}
					</dd>
				</div>
			</dl>
		</section>
	);
}
