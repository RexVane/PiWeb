"use client";

import { useMemo, useState } from "react";
import type { UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import { formatCompactNumber, formatUsd, shareToPercent, type CompactLang } from "@/lib/usage-stats-shared";
import styles from "./UsageWorkspaceView.module.css";
import { LineChartIcon } from "./UsageIcons";

const DONUT_SIZE = 148;
const DONUT_CENTER = DONUT_SIZE / 2;
const DONUT_RADIUS = 56;
const DONUT_STROKE = 15;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;
const TOP_DONUT_SLICES = 3;
const MAX_TABLE_ROWS = 8;
/** CVD 友好分类色：第 1 蓝、第 2 橙、第 3 青绿，第 4 名起统一为灰色「其它」。 */
const SERIES_COLORS = ["var(--usage-c1)", "var(--usage-c2)", "var(--usage-c3)"] as const;
const OTHER_COLOR = "var(--usage-other)";

type BreakdownMode = "model" | "project" | "type";

/** 类型明细的标签由服务端以中文 key 给出，界面按当前语言重新翻译（模型/项目名是数据，不翻译）。 */
const TYPE_LABEL_KEYS: Record<string, keyof UsageDict> = {
	cacheRead: "uTypeCacheRead",
	input: "uTypeInput",
	output: "uTypeOutput",
	cacheWrite: "uTypeCacheWrite",
};

export interface UsageBreakdownDonutProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

/** 行 4 右侧「明细」：模型 / 项目 / 类型切换，Top3 + 其它的环形图与 Top8 + 其它的列表。 */
export function UsageBreakdownDonut({ payload, t, lang }: UsageBreakdownDonutProps) {
	const [mode, setMode] = useState<BreakdownMode>("model");
	const [hoverKey, setHoverKey] = useState<string | null>(null);

	const rows = useMemo(() => {
		if (mode === "model") return payload.breakdownByModel;
		if (mode === "project") return payload.breakdownByProject;
		return payload.breakdownByType.map((row) => {
			const labelKey = TYPE_LABEL_KEYS[row.key];
			return labelKey ? { ...row, label: t[labelKey] } : row;
		});
	}, [mode, payload.breakdownByModel, payload.breakdownByProject, payload.breakdownByType, t]);

	const slices = useMemo(() => {
		const list: Array<{ key: string; tokens: number; color: string }> = rows.slice(0, TOP_DONUT_SLICES).map((row, index) => ({
			key: `row:${row.key}`,
			tokens: Math.max(0, Number.isFinite(row.tokens) ? row.tokens : 0),
			color: SERIES_COLORS[index] ?? OTHER_COLOR,
		}));
		const rest = rows.slice(TOP_DONUT_SLICES);
		if (rest.length > 0) {
			list.push({
				key: "other",
				tokens: rest.reduce((sum, row) => sum + (Number.isFinite(row.tokens) ? Math.max(0, row.tokens) : 0), 0),
				color: OTHER_COLOR,
			});
		}
		return list;
	}, [rows]);

	const sliceTotal = slices.reduce((sum, slice) => sum + slice.tokens, 0);
	const positiveCount = slices.filter((slice) => slice.tokens > 0).length;
	let offset = 0;
	const segments = slices.map((slice) => {
		const fraction = sliceTotal > 0 ? slice.tokens / sliceTotal : 0;
		const arc = fraction * DONUT_CIRCUMFERENCE;
		const gap = positiveCount > 1 ? 2.5 : 0;
		const dash = Math.max(0, arc - gap);
		const element =
			slice.tokens > 0 && arc > 0 ? (
				<circle
					key={slice.key}
					cx={DONUT_CENTER}
					cy={DONUT_CENTER}
					r={DONUT_RADIUS}
					fill="none"
					stroke={slice.color}
					strokeWidth={DONUT_STROKE}
					strokeDasharray={`${dash} ${Math.max(0, DONUT_CIRCUMFERENCE - dash)}`}
					strokeDashoffset={-offset}
					transform={`rotate(-90 ${DONUT_CENTER} ${DONUT_CENTER})`}
					className={styles.donutSeg}
					data-dim={hoverKey !== null && hoverKey !== slice.key ? "true" : undefined}
					data-slice={slice.key}
					onMouseEnter={() => setHoverKey(slice.key)}
					onMouseLeave={() => setHoverKey((current) => (current === slice.key ? null : current))}
				/>
			) : null;
		offset += arc;
		return element;
	});

	const tableRows = rows.slice(0, MAX_TABLE_ROWS).map((row, index) => ({
		key: `row:${row.key}`,
		sliceKey: index < TOP_DONUT_SLICES ? `row:${row.key}` : "other",
		label: row.label,
		title: mode === "project" ? row.key : undefined,
		tokens: Math.max(0, Number.isFinite(row.tokens) ? row.tokens : 0),
		cost: Number.isFinite(row.cost) ? row.cost : 0,
		share: Number.isFinite(row.share) ? row.share : 0,
		color: index < TOP_DONUT_SLICES ? SERIES_COLORS[index]! : OTHER_COLOR,
	}));
	if (rows.length > MAX_TABLE_ROWS) {
		const remaining = rows.slice(MAX_TABLE_ROWS);
		tableRows.push({
			key: "rest",
			sliceKey: "other",
			label: t.uOther,
			title: undefined,
			tokens: remaining.reduce((sum, row) => sum + (Number.isFinite(row.tokens) ? Math.max(0, row.tokens) : 0), 0),
			cost: remaining.reduce((sum, row) => sum + (Number.isFinite(row.cost) ? row.cost : 0), 0),
			share: remaining.reduce((sum, row) => sum + (Number.isFinite(row.share) ? row.share : 0), 0),
			color: OTHER_COLOR,
		});
	}

	const countText = mode === "model" ? fill(t.uModelCount, { count: rows.length }) : mode === "project" ? fill(t.uProjectCount, { count: rows.length }) : fill(t.uTypeCount, { count: rows.length });
	const priceText = mode === "type" ? null : fill(t.uByApiPrice, { cost: formatUsd(payload.totals.cost) });
	const firstColumn = mode === "model" ? t.uColModel : mode === "project" ? t.uColProject : t.uColType;
	const gridClass = mode === "type" ? `${styles.bdGrid} ${styles.bdGridType}` : styles.bdGrid;

	return (
		<section className={styles.chartCard} aria-labelledby="usage-breakdown-title" data-testid="usage-breakdown-card">
			<div className={styles.chartHead}>
				<h2 id="usage-breakdown-title" className={styles.cardTitle}>
					<LineChartIcon size={15} className={styles.cardTitleIcon} />
					{t.uBreakdownTitle}
				</h2>
				<div className={styles.segmentedSmall} role="tablist" aria-label={t.uBreakdownTitle}>
					{(["model", "project", "type"] as const).map((tab) => (
						<button
							key={tab}
							type="button"
							role="tab"
							aria-selected={mode === tab}
							data-active={mode === tab ? "true" : undefined}
							data-testid={`usage-breakdown-tab-${tab}`}
							className={styles.segButtonSmall}
							onClick={() => {
								setMode(tab);
								setHoverKey(null);
							}}
						>
							{tab === "model" ? t.uTabModel : tab === "project" ? t.uTabProject : t.uTabType}
						</button>
					))}
				</div>
			</div>

			<div className={styles.breakdownBody}>
				<div className={styles.donutRow}>
					<svg className={styles.donutSvg} width={DONUT_SIZE} height={DONUT_SIZE} viewBox={`0 0 ${DONUT_SIZE} ${DONUT_SIZE}`} role="img" aria-label={t.uDonutAria}>
						<circle cx={DONUT_CENTER} cy={DONUT_CENTER} r={DONUT_RADIUS} fill="none" stroke="var(--usage-track)" strokeWidth={DONUT_STROKE} />
						{segments}
					</svg>
					<div className={styles.donutSummary}>
						<span className={styles.donutTotal} data-testid="usage-breakdown-total">
							{formatCompactNumber(payload.totals.tokens, lang)}
						</span>
						<span className={styles.donutSub} data-testid="usage-breakdown-count">
							{countText}
						</span>
						{priceText ? (
							<span className={styles.donutSub} data-testid="usage-breakdown-price">
								{priceText}
							</span>
						) : null}
					</div>
				</div>

				{rows.length === 0 ? (
					<div className={styles.bdEmpty}>{t.uBreakdownEmpty}</div>
				) : (
					<div role="table" aria-label={t.uBreakdownTitle}>
						<div className={`${gridClass} ${styles.bdHead}`} role="row">
							<span role="columnheader">{firstColumn}</span>
							<span role="columnheader" className={styles.bdColRight}>
								{t.uColTokens}
							</span>
							{mode !== "type" ? (
								<span role="columnheader" className={styles.bdColRight}>
									{t.uColCost}
								</span>
							) : null}
							<span role="columnheader" className={styles.bdColRight}>
								{t.uColShare}
							</span>
						</div>
						{tableRows.map((row) => {
							const dim = hoverKey !== null && hoverKey !== row.sliceKey;
							return (
								<div
									key={row.key}
									role="row"
									className={`${gridClass} ${styles.bdRow}`}
									data-dim={dim ? "true" : undefined}
									data-testid={`usage-breakdown-row-${row.key}`}
									title={row.title}
									onMouseEnter={() => setHoverKey(row.sliceKey)}
									onMouseLeave={() => setHoverKey((current) => (current === row.sliceKey ? null : current))}
								>
									<span role="cell" className={styles.bdNameCell}>
										<span className={styles.bdDot} style={{ background: row.color }} />
										<span className={styles.bdName} title={row.title ?? row.label}>
											{row.label}
										</span>
									</span>
									<span role="cell" className={styles.bdNum}>
										{formatCompactNumber(row.tokens, lang)}
									</span>
									{mode !== "type" ? (
										<span role="cell" className={styles.bdNum}>
											{formatUsd(row.cost)}
										</span>
									) : null}
									<span role="cell" className={styles.bdShare}>
										{shareToPercent(row.share)}%
									</span>
								</div>
							);
						})}
					</div>
				)}
			</div>
		</section>
	);
}
