"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import { formatCompactNumber, formatUsd, shareToPercent, usageModelLabels, type CompactLang } from "@/lib/usage-stats-shared";
import { ChevronDownIcon, LineChartIcon } from "./UsageIcons";
import sharedStyles from "./UsageWorkspaceView.module.css";
import localStyles from "./UsageBreakdownDonut.module.css";

const DONUT_SIZE = 116;
const DONUT_CENTER = DONUT_SIZE / 2;
const DONUT_RADIUS = 46;
const DONUT_STROKE = 13;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

const TOP_COLOR_COUNT = 5;
const COMPACT_ROW_LIMIT = 5;
/** 超过 6 项才折叠并显示「其他 N 个模型 / 项目」与展开按钮，避免 6 项时用两行代替最后 1 项。 */
const COLLAPSE_THRESHOLD = 6;

/** 前 5 项使用独立主题变量色，第 6 项起统一为灰色「其它」。 */
const SERIES_COLORS = [
	"var(--usage-c1, var(--bd-c1))",
	"var(--usage-c2, var(--bd-c2))",
	"var(--usage-c3, var(--bd-c3))",
	"var(--usage-c4, var(--bd-c4))",
	"var(--usage-c5, var(--bd-c5))",
] as const;
const OTHER_COLOR = "var(--usage-other, var(--bd-other))";

const MODES: readonly BreakdownMode[] = ["model", "project", "type"];
type BreakdownMode = "model" | "project" | "type";

/** 类型明细的标签由服务端以中文 key 给出，界面按当前语言重新翻译（模型/项目名是数据，不翻译）。 */
const TYPE_LABEL_KEYS: Record<string, keyof UsageDict> = {
	cacheRead: "uTypeCacheRead",
	input: "uTypeInput",
	output: "uTypeOutput",
	cacheWrite: "uTypeCacheWrite",
};

function safeNonNeg(value: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function safeFinite(value: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

interface TableRowView {
	key: string;
	sliceKey: string;
	label: string;
	title: string;
	tokens: number;
	cost: number;
	unpricedTokens: number;
	share: number;
	color: string;
	isRest: boolean;
}

export interface UsageBreakdownDonutProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

/** 行 4 右侧「明细」：模型 / 项目 / 类型切换，Top5 + 灰色的紧凑环图与可展开内部滚动列表。 */
export function UsageBreakdownDonut({ payload, t, lang }: UsageBreakdownDonutProps) {
	const [mode, setMode] = useState<BreakdownMode>("model");
	const [hoverKey, setHoverKey] = useState<string | null>(null);
	const [hoverRowKey, setHoverRowKey] = useState<string | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [lockedHeight, setLockedHeight] = useState<number | null>(null);
	const [scrollState, setScrollState] = useState<{ hasOverflow: boolean; canScrollDown: boolean }>({
		hasOverflow: false,
		canScrollDown: false,
	});

	const cardRef = useRef<HTMLElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const tabRefs = useRef<Record<BreakdownMode, HTMLButtonElement | null>>({
		model: null,
		project: null,
		type: null,
	});
	const listId = useId();

	const rows = useMemo(() => {
		if (mode === "model") return payload.breakdownByModel;
		if (mode === "project") return payload.breakdownByProject;
		return payload.breakdownByType.map((row) => {
			const labelKey = TYPE_LABEL_KEYS[row.key];
			return labelKey ? { ...row, label: t[labelKey] } : row;
		});
	}, [mode, payload.breakdownByModel, payload.breakdownByProject, payload.breakdownByType, t]);

	const canExpand = rows.length > COLLAPSE_THRESHOLD;
	const isExpanded = expanded && canExpand;

	const slices = useMemo(() => {
		const list: Array<{ key: string; tokens: number; share: number; color: string }> = rows
			.slice(0, TOP_COLOR_COUNT)
			.map((row, index) => ({
				key: `row:${row.key}`,
				tokens: safeNonNeg(row.tokens),
				share: safeNonNeg(row.share),
				color: SERIES_COLORS[index] ?? OTHER_COLOR,
			}));
		const rest = rows.slice(TOP_COLOR_COUNT);
		if (rest.length > 0) {
			list.push({
				key: "other",
				tokens: rest.reduce((sum, row) => sum + safeNonNeg(row.tokens), 0),
				share: rest.reduce((sum, row) => sum + safeNonNeg(row.share), 0),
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
		const gap = positiveCount > 1 ? Math.min(2.2, arc * 0.35) : 0;
		const dash = positiveCount > 1 ? Math.max(0, arc - gap) : arc;
		const isActive = hoverKey !== null && hoverKey === slice.key;
		const isDim = hoverKey !== null && hoverKey !== slice.key;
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
					className={localStyles.donutSeg}
					data-active={isActive ? "true" : undefined}
					data-dim={isDim ? "true" : undefined}
					data-slice={slice.key}
					onMouseEnter={() => {
						setHoverKey(slice.key);
						setHoverRowKey(null);
					}}
					onMouseLeave={() =>
						setHoverKey((current) => {
							if (current !== slice.key) return current;
							setHoverRowKey(null);
							return null;
						})
					}
				/>
			) : null;
		offset += arc;
		return element;
	});

	const { uOtherModels: otherModelsTpl, uOtherProjects: otherProjectsTpl, uShowAll: showAllTpl,
		uShowLess: showLessText, uUnpriced: unpricedText, uPartiallyPriced: partiallyPricedText } = t;

	const tableRows = useMemo<TableRowView[]>(() => {
		const visibleRows = isExpanded || !canExpand ? rows : rows.slice(0, COMPACT_ROW_LIMIT);
		const modelLabels = mode === "model" ? usageModelLabels(rows) : undefined;
		const list: TableRowView[] = visibleRows.map((row, index) => ({
			key: `row:${row.key}`,
			sliceKey: index < TOP_COLOR_COUNT ? `row:${row.key}` : "other",
			label: modelLabels?.get(row.key) ?? row.label,
			title: mode === "project" ? row.key : row.label,
			tokens: safeNonNeg(row.tokens),
			cost: safeFinite(row.cost),
			unpricedTokens: safeNonNeg(row.unpricedTokens ?? 0),
			share: safeNonNeg(row.share),
			color: index < TOP_COLOR_COUNT ? SERIES_COLORS[index]! : OTHER_COLOR,
			isRest: false,
		}));
		if (canExpand && !isExpanded) {
			const remaining = rows.slice(COMPACT_ROW_LIMIT);
			const otherLabel =
				mode === "model"
					? fill(otherModelsTpl, { count: remaining.length })
					: mode === "project"
						? fill(otherProjectsTpl, { count: remaining.length })
						: t.uOther;
			list.push({
				key: "rest",
				sliceKey: "other",
				label: otherLabel,
				title: remaining.map((row) => row.label).join(" · "),
				tokens: remaining.reduce((sum, row) => sum + safeNonNeg(row.tokens), 0),
				cost: remaining.reduce((sum, row) => sum + safeFinite(row.cost), 0),
				unpricedTokens: remaining.reduce((sum, row) => sum + safeNonNeg(row.unpricedTokens ?? 0), 0),
				share: remaining.reduce((sum, row) => sum + safeNonNeg(row.share), 0),
				color: OTHER_COLOR,
				isRest: true,
			});
		}
		return list;
	}, [canExpand, isExpanded, mode, otherModelsTpl, otherProjectsTpl, rows, t.uOther]);

	const activeSlice = hoverKey ? slices.find((slice) => slice.key === hoverKey) ?? null : null;
	const hoveredPercentText = activeSlice ? `${shareToPercent(sliceTotal > 0 ? activeSlice.tokens / sliceTotal : activeSlice.share)}%` : null;

	const countText =
		mode === "model"
			? fill(t.uModelCount, { count: rows.length })
			: mode === "project"
				? fill(t.uProjectCount, { count: rows.length })
				: fill(t.uTypeCount, { count: rows.length });
	const totalUnpriced = safeNonNeg(payload.totals.unpricedTokens);
	const totalCost = safeFinite(payload.totals.cost);
	const priceText =
		mode === "type"
			? null
			: totalUnpriced > 0 && totalCost <= 0
				? unpricedText
				: totalUnpriced > 0
					? `${fill(t.uByApiPrice, { cost: formatUsd(totalCost) })} · ${partiallyPricedText}`
					: fill(t.uByApiPrice, { cost: formatUsd(totalCost) });
	const firstColumn = mode === "model" ? t.uColModel : mode === "project" ? t.uColProject : t.uColType;
	const gridClass = mode === "type" ? `${localStyles.grid} ${localStyles.gridType}` : localStyles.grid;

	const switchMode = (nextMode: BreakdownMode) => {
		setMode(nextMode);
		setHoverKey(null);
		setHoverRowKey(null);
		setExpanded(false);
		setLockedHeight(null);
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
	};

	const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
		let targetIndex: number | null = null;
		if (event.key === "ArrowRight") targetIndex = (currentIndex + 1) % MODES.length;
		else if (event.key === "ArrowLeft") targetIndex = (currentIndex - 1 + MODES.length) % MODES.length;
		else if (event.key === "Home") targetIndex = 0;
		else if (event.key === "End") targetIndex = MODES.length - 1;
		if (targetIndex === null) return;
		event.preventDefault();
		const nextMode = MODES[targetIndex]!;
		switchMode(nextMode);
		tabRefs.current[nextMode]?.focus();
	};

	const handleToggleExpand = () => {
		if (!canExpand) return;
		if (isExpanded) {
			setExpanded(false);
			setLockedHeight(null);
			setHoverKey(null);
			setHoverRowKey(null);
			if (scrollRef.current) scrollRef.current.scrollTop = 0;
			return;
		}
		const measured = cardRef.current?.getBoundingClientRect().height ?? 0;
		setLockedHeight(measured > 0 ? Math.round(measured) : null);
		setExpanded(true);
	};

	const cardStyle = isExpanded && lockedHeight !== null ? { height: `${lockedHeight}px`, maxHeight: `${lockedHeight}px` } : undefined;
	const toggleLabel = isExpanded ? showLessText : fill(showAllTpl, { count: rows.length });
	const scrollable = isExpanded || scrollState.hasOverflow;

	const updateScrollHint = useCallback(() => {
		const el = scrollRef.current;
		if (!el) {
			setScrollState((prev) => (prev.hasOverflow || prev.canScrollDown ? { hasOverflow: false, canScrollDown: false } : prev));
			return;
		}
		const hasOverflow = el.scrollHeight > el.clientHeight + 1;
		const canScrollDown = hasOverflow && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
		setScrollState((prev) =>
			prev.hasOverflow === hasOverflow && prev.canScrollDown === canScrollDown ? prev : { hasOverflow, canScrollDown },
		);
	}, []);

	useEffect(() => {
		updateScrollHint();
		const el = scrollRef.current;
		if (!el) return;
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", updateScrollHint);
			return () => window.removeEventListener("resize", updateScrollHint);
		}
		const observer = new ResizeObserver(updateScrollHint);
		observer.observe(el);
		return () => observer.disconnect();
	}, [updateScrollHint, mode, isExpanded, tableRows.length]);

	return (
		<section
			ref={cardRef}
			className={`${sharedStyles.chartCard} ${localStyles.card}`}
			style={cardStyle}
			aria-labelledby="usage-breakdown-title"
			data-testid="usage-breakdown-card"
			data-expanded={isExpanded ? "true" : undefined}
		>
			<div className={`${sharedStyles.chartHead} ${localStyles.head}`}>
				<h2 id="usage-breakdown-title" className={sharedStyles.cardTitle}>
					<LineChartIcon size={15} className={sharedStyles.cardTitleIcon} />
					{t.uBreakdownTitle}
				</h2>
				<div className={`${sharedStyles.segmentedSmall} ${localStyles.segmented}`} role="tablist" aria-label={t.uBreakdownTitle}>
					{MODES.map((tab, index) => (
						<button
							key={tab}
							ref={(el) => {
								tabRefs.current[tab] = el;
							}}
							type="button"
							role="tab"
							aria-selected={mode === tab}
							data-active={mode === tab ? "true" : undefined}
							data-testid={`usage-breakdown-tab-${tab}`}
							className={`${sharedStyles.segButtonSmall} ${localStyles.segButton}`}
							onClick={() => switchMode(tab)}
							onKeyDown={(event) => handleTabKeyDown(event, index)}
						>
							{tab === "model" ? t.uTabModel : tab === "project" ? t.uTabProject : t.uTabType}
						</button>
					))}
				</div>
			</div>

			<div className={localStyles.body}>
				<div className={localStyles.donutRow}>
					<div className={localStyles.donutSvgWrap}>
						<svg
							className={localStyles.donutSvg}
							width={DONUT_SIZE}
							height={DONUT_SIZE}
							viewBox={`0 0 ${DONUT_SIZE} ${DONUT_SIZE}`}
							role="img"
							aria-label={t.uDonutAria}
						>
							<circle
								cx={DONUT_CENTER}
								cy={DONUT_CENTER}
								r={DONUT_RADIUS}
								strokeWidth={DONUT_STROKE}
								className={localStyles.donutTrack}
							/>
							{segments}
						</svg>
						{hoveredPercentText ? (
							<span className={localStyles.donutCenter} aria-hidden="true">
								{hoveredPercentText}
							</span>
						) : null}
					</div>
					<div className={localStyles.donutSummary}>
						<span className={localStyles.donutTotal} data-testid="usage-breakdown-total">
							{formatCompactNumber(payload.totals.tokens, lang)}
						</span>
						<span className={localStyles.donutSub} title={countText} data-testid="usage-breakdown-count">
							{countText}
						</span>
						{priceText ? (
							<span className={localStyles.donutSub} title={priceText} data-testid="usage-breakdown-price">
								{priceText}
							</span>
						) : null}
					</div>
				</div>

				{rows.length === 0 ? (
					<div className={sharedStyles.bdEmpty}>{t.uBreakdownEmpty}</div>
				) : (
					<div className={localStyles.tableWrap}>
						<div className={localStyles.table} role="table" aria-label={t.uBreakdownTitle}>
							<div role="rowgroup" className={localStyles.tableHeadGroup} data-scrollable={scrollable ? "true" : undefined}>
								<div className={`${gridClass} ${localStyles.tableHead}`} role="row">
									<span role="columnheader">{firstColumn}</span>
									<span role="columnheader" className={localStyles.colRight}>
										{t.uColTokens}
									</span>
									{mode !== "type" ? (
										<span role="columnheader" className={localStyles.colRight}>
											{t.uColCost}
										</span>
									) : null}
									<span role="columnheader" className={localStyles.colRight}>
										{t.uColShare}
									</span>
								</div>
							</div>
							<div
								id={listId}
								ref={scrollRef}
								role="rowgroup"
								className={localStyles.tableBody}
								data-scrollable={scrollable ? "true" : undefined}
								data-scroll-bottom={scrollState.canScrollDown ? "true" : undefined}
								data-testid="usage-breakdown-list"
								onScroll={updateScrollHint}
							>
								{tableRows.map((row) => {
									const isDim = hoverKey !== null && hoverKey !== row.sliceKey;
									const isActive =
										hoverKey !== null &&
										hoverKey === row.sliceKey &&
										(hoverRowKey === null || hoverRowKey === row.key);
									return (
										<div
											key={row.key}
											role="row"
											tabIndex={0}
											className={`${gridClass} ${localStyles.row}${row.isRest ? ` ${localStyles.rowRest}` : ""}`}
											data-active={isActive ? "true" : undefined}
											data-dim={isDim ? "true" : undefined}
											data-testid={`usage-breakdown-row-${row.key}`}
											title={row.title}
											onMouseEnter={() => {
												setHoverKey(row.sliceKey);
												setHoverRowKey(row.key);
											}}
											onMouseLeave={() => {
												setHoverKey((current) => (current === row.sliceKey ? null : current));
												setHoverRowKey((current) => (current === row.key ? null : current));
											}}
											onFocus={() => {
												setHoverKey(row.sliceKey);
												setHoverRowKey(row.key);
											}}
											onBlur={() => {
												setHoverKey((current) => (current === row.sliceKey ? null : current));
												setHoverRowKey((current) => (current === row.key ? null : current));
											}}
											onKeyDown={(event) => {
												if (event.key === "Escape") {
													setHoverKey(null);
													setHoverRowKey(null);
												}
											}}
										>
											<span role="cell" className={localStyles.nameCell}>
												<span className={localStyles.dot} style={{ background: row.color }} aria-hidden="true" />
												<span className={localStyles.name} title={row.title}>
													{row.label}
												</span>
											</span>
											<span role="cell" className={localStyles.num}>
												{formatCompactNumber(row.tokens, lang)}
											</span>
											{mode !== "type" ? (
												<span
													role="cell"
													className={
														row.unpricedTokens > 0 && row.cost <= 0
															? `${localStyles.num} ${localStyles.numMuted}`
															: localStyles.num
													}
													title={
														row.unpricedTokens > 0
															? row.cost <= 0
																? unpricedText
																: partiallyPricedText
															: undefined
													}
												>
													{row.unpricedTokens > 0 && row.cost <= 0 ? "—" : formatUsd(row.cost)}
												</span>
											) : null}
											<span role="cell" className={localStyles.share}>
												{shareToPercent(row.share)}%
											</span>
										</div>
									);
								})}
							</div>
						</div>

						{canExpand ? (
							<div className={localStyles.expandBar}>
								<button
									type="button"
									className={localStyles.expandButton}
									aria-expanded={isExpanded}
									aria-controls={listId}
									data-testid="usage-breakdown-toggle"
									onClick={handleToggleExpand}
								>
									<span>{toggleLabel}</span>
									<ChevronDownIcon
										size={12}
										className={localStyles.expandChevron}
										data-expanded={isExpanded ? "true" : undefined}
									/>
								</button>
							</div>
						) : null}
					</div>
				)}
			</div>
		</section>
	);
}
