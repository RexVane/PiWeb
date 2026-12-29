"use client";

/**
 * 输入框底部「输出速度」详情浮窗（参考 Kettu）：
 * - 紧贴速度胶囊向上弹出（空间不足自动翻下），300px 宽 × ~340px 高；
 * - 本轮总速率（含首字等待） + 近 12 次请求柱图（悬浮/点击/方向键查看单次）+ 均速虚线；
 * - 最近一次请求（tokens · 用时、黄蓝等待/生成比例条、只算生成）；
 * - 本会话均速 + 平均等首 token；缺失项全部显示 — 与原因，绝不混算或伪造分段。
 */
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { IconInfoOutline16 } from "@/components/icons";
import { useComposerT } from "@/i18n-composer-kettu";
import { useExitTransition } from "@/hooks/useExitTransition";
import {
	formatRequestCount,
	formatSpeedDuration,
	formatSpeedRate,
	formatTokenCount,
	type LatestRequestReason,
	type SpeedMetrics,
} from "./speed-metrics";
import css from "./SpeedPopover.module.css";

interface PopoverPosition {
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	placement: "up" | "down";
}

export interface SpeedPopoverProps {
	open: boolean;
	metrics: SpeedMetrics;
	triggerRef: RefObject<HTMLButtonElement | null>;
	onClose: (restoreFocus: boolean) => void;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function SpeedPopover({ open, metrics, triggerRef, onClose }: SpeedPopoverProps) {
	const { t } = useComposerT();
	const titleId = useId();
	const infoId = useId();
	const present = useExitTransition(open);

	const cardRef = useRef<HTMLDivElement>(null);
	const barRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const [pos, setPos] = useState<PopoverPosition | null>(null);
	const [infoOpen, setInfoOpen] = useState(false);
	const [hoveredSeq, setHoveredSeq] = useState<number | null>(null);
	const [focusedSeq, setFocusedSeq] = useState<number | null>(null);
	const [pinnedSeq, setPinnedSeq] = useState<number | null>(null);

	// 关闭时重置临时查看状态，避免下次打开残留上次悬停或选中项
	useEffect(() => {
		if (!present) {
			setInfoOpen(false);
			setHoveredSeq(null);
			setFocusedSeq(null);
			setPinnedSeq(null);
			setPos(null);
		}
	}, [present]);

	// 柱子集合变化（切会话或滑出 12 条窗口）时清理失效 seq
	useEffect(() => {
		const valid = new Set(metrics.turn.bars.map((bar) => bar.seq));
		setHoveredSeq((prev) => (prev !== null && valid.has(prev) ? prev : null));
		setFocusedSeq((prev) => (prev !== null && valid.has(prev) ? prev : null));
		setPinnedSeq((prev) => (prev !== null && valid.has(prev) ? prev : null));
	}, [metrics.turn.bars]);

	// Escape 关闭并恢复焦点到速度胶囊；点击外部关闭（不抢焦点）
	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: Event) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (triggerRef.current?.contains(target) || cardRef.current?.contains(target)) return;
			onClose(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
			event.preventDefault();
			event.stopPropagation();
			onClose(true);
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open, triggerRef, onClose]);

	// 自适应定位：紧贴速度按钮向上弹出，resize / scroll / 视口缩放时重新对齐，窄屏不裁切
	useIsoLayoutEffect(() => {
		if (!open) return;
		const align = () => {
			const triggerRect = triggerRef.current?.getBoundingClientRect();
			const viewport = window.visualViewport;
			const vpLeft = viewport?.offsetLeft ?? 0;
			const vpTop = viewport?.offsetTop ?? 0;
			const vpWidth = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth || 1024);
			const vpHeight = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight || 768);
			const margin = 8;
			const width = Math.max(240, Math.min(300, vpWidth - margin * 2));
			const vpMaxHeight = Math.max(160, vpHeight - margin * 2);
			const card = cardRef.current;
			const measuredH = card?.offsetHeight || 340;
			const hasTrigger = Boolean(triggerRect && (triggerRect.width > 0 || triggerRect.height > 0));
			const spaceAbove = hasTrigger ? triggerRect!.top - vpTop : 0;
			const spaceBelow = hasTrigger ? vpTop + vpHeight - triggerRect!.bottom : 0;
			let placement: "up" | "down" = "up";
			if (hasTrigger && spaceAbove < Math.min(measuredH + margin * 2, 260) && spaceBelow > spaceAbove) {
				placement = "down";
			}
			const sideSpace = hasTrigger
				? (placement === "up" ? spaceAbove : spaceBelow) - margin * 2
				: vpMaxHeight;
			const maxHeight = sideSpace >= 160 ? Math.min(vpMaxHeight, sideSpace) : vpMaxHeight;
			const renderedH = Math.min(measuredH, maxHeight);
			const minLeft = vpLeft + margin;
			const maxLeft = Math.max(minLeft, vpLeft + vpWidth - width - margin);
			const rawLeft = hasTrigger ? triggerRect!.right - width : maxLeft;
			const left = Math.max(minLeft, Math.min(rawLeft, maxLeft));
			const minTop = vpTop + margin;
			const maxTop = Math.max(minTop, vpTop + vpHeight - renderedH - margin);
			const rawTop = hasTrigger
				? placement === "up"
					? triggerRect!.top - renderedH - margin
					: triggerRect!.bottom + margin
				: minTop;
			const top = Math.max(minTop, Math.min(rawTop, maxTop));
			setPos((prev) =>
				prev &&
				prev.top === top &&
				prev.left === left &&
				prev.width === width &&
				prev.maxHeight === maxHeight &&
				prev.placement === placement
					? prev
					: { top, left, width, maxHeight, placement },
			);
		};
		align();
		const card = cardRef.current;
		const ro = typeof ResizeObserver !== "undefined" && card ? new ResizeObserver(align) : null;
		if (ro && card) ro.observe(card);
		const onScroll = (event: Event) => {
			if (event.target instanceof Node && cardRef.current?.contains(event.target)) return;
			align();
		};
		window.addEventListener("resize", align);
		window.addEventListener("scroll", onScroll, true);
		window.visualViewport?.addEventListener("resize", align);
		window.visualViewport?.addEventListener("scroll", align);
		return () => {
			ro?.disconnect();
			window.removeEventListener("resize", align);
			window.removeEventListener("scroll", onScroll, true);
			window.visualViewport?.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("scroll", align);
		};
	}, [open, triggerRef, infoOpen, metrics]);

	const durTemplates = { ms: t.speedDurMs, sec: t.speedDurSec, min: t.speedDurMin };
	const reqTemplates = { one: t.speedReqOne, few: t.speedReqFew, many: t.speedReqMany };
	const tokTemplates = { one: t.speedTokenOne, many: t.speedTokenMany };

	const latestReasonText = useCallback(
		(reason: LatestRequestReason | null): string => {
			switch (reason) {
				case "no_trajectory":
					return t.speedReasonNoTrajectory;
				case "cold_no_split":
					return t.speedReasonColdNoSplit;
				case "zero_decode":
					return t.speedReasonZeroDecode;
				case "missing_timing":
					return t.speedReasonMissingRequestTiming;
				case "no_completed_requests":
				default:
					return t.speedReasonNoTurnCompleted;
			}
		},
		[t],
	);

	const onBarKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
		const count = metrics.turn.bars.length;
		if (count === 0) return;
		let next: number | null = null;
		if (event.key === "ArrowRight") next = (index + 1) % count;
		else if (event.key === "ArrowLeft") next = (index - 1 + count) % count;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = count - 1;
		if (next === null) return;
		event.preventDefault();
		const nextBar = metrics.turn.bars[next];
		if (nextBar) setFocusedSeq(nextBar.seq);
		barRefs.current[next]?.focus();
	};

	if (!present || typeof document === "undefined") return null;

	const { turn, latest, latestReason, session } = metrics;
	const bars = turn.bars;
	const turnAvg = turn.rate ?? 0;
	const maxBarRate = bars.reduce((max, item) => Math.max(max, item.rate), turnAvg);
	const avgLineBottomPct =
		maxBarRate > 0 && turn.rate !== null
			? Math.max(2, Math.min(98, (turn.rate / maxBarRate) * 100))
			: null;

	const activeSeq = hoveredSeq ?? focusedSeq ?? pinnedSeq;
	const activeBar = activeSeq !== null ? bars.find((bar) => bar.seq === activeSeq) ?? null : null;

	const turnReasonText =
		turn.reason === "no_trajectory"
			? t.speedReasonNoTrajectory
			: turn.reason === "missing_turn_timing"
				? t.speedReasonNoTurnTiming
				: t.speedReasonNoTurnCompleted;

	const sessionReasonText =
		session.reason === "partial_summary_only"
			? t.speedReasonPartialSummaryOnly
			: t.speedReasonNoSessionTiming;

	const cardStyle: CSSProperties = {
		top: pos?.top ?? 8,
		left: pos?.left ?? 8,
		width: pos ? pos.width : "min(300px, calc(100vw - 16px))",
		maxHeight: pos ? pos.maxHeight : "calc(100vh - 16px)",
		visibility: pos ? "visible" : "hidden",
		transformOrigin: pos?.placement === "down" ? "top right" : "bottom right",
	};

	return createPortal(
		<div
			ref={cardRef}
			role="dialog"
			aria-labelledby={titleId}
			data-testid="speed-popover"
			data-placement={pos?.placement ?? "up"}
			className={css.card + " pw-popup-motion"}
			data-open={open}
			inert={!open || undefined}
			aria-hidden={!open || undefined}
			style={cardStyle}
		>
			{/* 头部：输出速度 + Info */}
			<div className={css.header}>
				<h2 id={titleId} className={css.title}>
					{t.speedPanelTitle}
				</h2>
				<button
					type="button"
					data-testid="speed-info-btn"
					className={css.infoBtn}
					aria-label={t.speedInfoLabel}
					aria-expanded={infoOpen}
					aria-controls={infoId}
					title={t.speedInfoLabel}
					onClick={() => setInfoOpen((prev) => !prev)}
				>
					<IconInfoOutline16 size={15} aria-hidden="true" />
				</button>
			</div>

			{infoOpen ? (
				<div id={infoId} data-testid="speed-info-box" className={css.infoBox}>
					{t.speedInfoBody}
				</div>
			) : null}

			{/* 本轮主指标 */}
			<div className={css.heroRow}>
				<span className={css.heroValue} data-testid="speed-hero-value">
					{formatSpeedRate(turn.rate)}
				</span>
				<span className={css.heroUnit}>tok/s</span>
			</div>

			<div className={css.turnSubtitle} data-testid="speed-turn-summary">
				{turn.measuredRequests > 0 ? (
					<>
						{t.speedTurnStats
							.replace("{requests}", formatRequestCount(turn.measuredRequests, reqTemplates))
							.replace("{tokens}", formatTokenCount(turn.tokens, tokTemplates))}
						{turn.totalRequests > turn.measuredRequests ? (
							<span className={css.reasonNote}>
								{" · "}
								{t.speedPartialGapNote
									.replace("{measured}", String(turn.measuredRequests))
									.replace("{total}", String(turn.totalRequests))}
							</span>
						) : null}
					</>
				) : (
					<span className={css.reasonNote}>{turnReasonText}</span>
				)}
			</div>

			{/* 最近 12 次请求迷你柱状图 */}
			<div className={css.chartBlock} data-testid="speed-mini-chart">
				<div className={css.barDetailRow} data-testid="speed-bar-detail" aria-live="polite">
					{activeBar ? (
						<span className={css.barDetailActive}>
							#{activeBar.index} · {formatSpeedRate(activeBar.rate)} tok/s ·{" "}
							{formatTokenCount(activeBar.tokens, tokTemplates)} ·{" "}
							{formatSpeedDuration(activeBar.durationMs, durTemplates)}
						</span>
					) : bars.length > 0 ? (
						<span>{t.speedBarHint}</span>
					) : null}
				</div>

				{bars.length > 0 ? (
					<div
						className={css.chartPlot}
						role="group"
						aria-label={t.speedChartAria.replace("{n}", String(bars.length))}
					>
						{avgLineBottomPct !== null ? (
							<div
								className={css.avgLine}
								data-testid="speed-avg-line"
								style={{ bottom: `${avgLineBottomPct}%` }}
								aria-hidden="true"
							/>
						) : null}
						{bars.map((bar, idx) => {
							const heightPct = maxBarRate > 0 ? Math.max(8, Math.round((bar.rate / maxBarRate) * 100)) : 8;
							const label = t.speedBarLabel
								.replace("{index}", String(bar.index))
								.replace("{rate}", formatSpeedRate(bar.rate))
								.replace("{tokens}", formatTokenCount(bar.tokens, tokTemplates))
								.replace("{duration}", formatSpeedDuration(bar.durationMs, durTemplates));
							const isActive = activeSeq === bar.seq;
							return (
								<button
									key={bar.seq}
									ref={(el) => {
										barRefs.current[idx] = el;
									}}
									type="button"
									data-testid="speed-bar"
									data-latest={bar.isLatest ? "true" : undefined}
									data-active={isActive ? "true" : undefined}
									aria-label={label}
									aria-pressed={pinnedSeq === bar.seq}
									title={label}
									className={css.barBtn}
									onMouseEnter={() => setHoveredSeq(bar.seq)}
									onMouseLeave={() => setHoveredSeq((prev) => (prev === bar.seq ? null : prev))}
									onFocus={() => setFocusedSeq(bar.seq)}
									onBlur={() => setFocusedSeq((prev) => (prev === bar.seq ? null : prev))}
									onClick={() => setPinnedSeq((prev) => (prev === bar.seq ? null : bar.seq))}
									onKeyDown={(event) => onBarKeyDown(event, idx)}
								>
									<span className={css.barFill} style={{ height: `${heightPct}%` }} />
								</button>
							);
						})}
					</div>
				) : (
					<div className={css.chartEmpty}>{turnReasonText}</div>
				)}

				<div className={css.chartFooter}>
					<span>
						{bars.length === 1
							? t.speedRecentRequestOne
							: t.speedRecentRequests.replace("{n}", String(bars.length > 0 ? bars.length : 12))}
					</span>
					<span className={css.chartLegend}>
						<span className={css.legendDash} aria-hidden="true" />
						<span>{t.speedTurnAverageLegend}</span>
					</span>
				</div>
			</div>

			<div className={css.divider} />

			{/* 最近一次请求 */}
			<div data-testid="speed-latest-request">
				<div className={css.rowBetween}>
					<span className={css.sectionTitle}>{t.speedLatestRequest}</span>
					<span className={css.rowValue}>
						{latest
							? `${formatTokenCount(latest.tokens, tokTemplates)} · ${formatSpeedDuration(latest.durationMs, durTemplates)}`
							: "—"}
					</span>
				</div>

				{latest ? (
					latest.hasSplit ? (
						<>
							<div
								className={css.splitBar}
								data-testid="speed-split-bar"
								data-single={
									latest.ttftShare === 0 ? "decode" : latest.decodeShare === 0 ? "wait" : undefined
								}
								aria-hidden="true"
							>
								{latest.ttftShare > 0 ? (
									<div
										className={css.segWait}
										style={{ width: `${latest.ttftShare}%`, minWidth: 3 }}
									/>
								) : null}
								{latest.decodeShare > 0 ? (
									<div
										className={css.segDecode}
										style={{ width: `${latest.decodeShare}%`, minWidth: 3 }}
									/>
								) : null}
							</div>
							<div className={css.splitLabels}>
								<span className={css.splitItem}>
									<span className={css.dotWait} aria-hidden="true" />
									<span>{t.speedWaitFirstToken}</span>
									<span>{formatSpeedDuration(latest.ttftMs, durTemplates)}</span>
								</span>
								<span className={css.splitItem}>
									<span className={css.dotDecode} aria-hidden="true" />
									<span>{t.speedDecodeDuration}</span>
									<span>{formatSpeedDuration(latest.decodeMs, durTemplates)}</span>
								</span>
							</div>
						</>
					) : (
						<div
							className={`${css.reasonNote} ${css.reasonNoteEllipsis}`}
							title={`${t.speedWaitFirstToken} / ${t.speedDecodeDuration} — ${latestReasonText(latest.splitReason)}`}
						>
							{t.speedWaitFirstToken} / {t.speedDecodeDuration} — {latestReasonText(latest.splitReason)}
						</div>
					)
				) : (
					<div className={css.reasonNote}>{latestReasonText(latestReason)}</div>
				)}

				<div className={`${css.rowBetween} ${css.decodeRow}`} data-testid="speed-decode-only">
					<span className={css.rowLabel}>{t.speedDecodeOnly}</span>
					<span className={latest?.decodeRate != null ? css.rowValueStrong : css.rowValue}>
						{latest?.decodeRate != null ? `${formatSpeedRate(latest.decodeRate)} tok/s` : "—"}
					</span>
				</div>
				{latest && latest.decodeRate === null && latest.hasSplit && latest.decodeReason === "zero_decode" ? (
					<div className={css.reasonNote}>{t.speedReasonZeroDecode}</div>
				) : null}
			</div>

			<div className={css.divider} />

			{/* 本会话均速 & 平均等首 token */}
			<div className={css.sessionRows}>
				<div data-testid="speed-session-avg">
					<div className={css.rowBetween}>
						<span className={css.rowLabel}>{t.speedSessionAverage}</span>
						<span className={session.rate !== null ? css.rowValueStrong : css.rowValue}>
							{session.rate !== null
								? `${formatSpeedRate(session.rate)} tok/s · ${formatRequestCount(session.requestCount, reqTemplates)}`
								: "—"}
						</span>
					</div>
					{session.rate === null ? (
						<div className={css.subMuted}>{sessionReasonText}</div>
					) : session.partial ? (
						<div className={css.subMuted}>
							{t.speedPartialGapNote
								.replace("{measured}", String(session.requestCount))
								.replace("{total}", String(session.totalAssistantCount))}
						</div>
					) : null}
				</div>

				<div data-testid="speed-session-ttft">
					<div className={css.rowBetween}>
						<span className={css.rowLabel}>{t.speedAvgTtft}</span>
						<span className={session.ttftMs !== null ? css.rowValueStrong : css.rowValue}>
							{session.ttftMs !== null
								? `${formatSpeedDuration(session.ttftMs, durTemplates)} · ${formatRequestCount(session.ttftCount, reqTemplates)}`
								: "—"}
						</span>
					</div>
					{session.ttftMs === null ? (
						<div className={css.subMuted}>{t.speedReasonNoTtft}</div>
					) : null}
				</div>
			</div>
		</div>,
		document.body,
	);
}
