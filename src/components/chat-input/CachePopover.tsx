"use client";

/**
 * 输入框托盘「缓存命中率」详情浮窗（参考 SpeedPopover）：
 * - 紧贴缓存胶囊向上弹出（空间不足自动翻下），窄屏不裁切，不遮挡同排其他胶囊；
 * - 展示命中率、缓存读 / 写 / 输入 token 用量与组成比例，数据来自最后一次真实 Pi 用量；
 * - 上游未上报或暂无用量时显示 — 与原因；Esc / 关闭按钮 / 点外关闭，Esc 恢复焦点到触发器。
 */
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
	type CSSProperties,
	type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { IconCloseOutline14 } from "@/components/icons";
import { useComposerT } from "@/i18n-composer-kettu";
import { useUsageT } from "@/i18n-usage";
import { fmtTokens } from "@/lib/format";
import { useExitTransition } from "@/hooks/useExitTransition";
import type { CacheMetrics } from "./cache-metrics";
import { formatTokenCount } from "./speed-metrics";
import css from "./CachePopover.module.css";

interface PopoverPosition {
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	placement: "up" | "down";
}

export interface CachePopoverProps {
	open: boolean;
	metrics: CacheMetrics;
	triggerRef: RefObject<HTMLButtonElement | null>;
	onClose: (restoreFocus: boolean) => void;
}

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function CachePopover({ open, metrics, triggerRef, onClose }: CachePopoverProps) {
	const { t } = useComposerT();
	const { t: usageT } = useUsageT();
	const titleId = useId();
	const present = useExitTransition(open);

	const cardRef = useRef<HTMLDivElement>(null);
	const [pos, setPos] = useState<PopoverPosition | null>(null);

	useEffect(() => {
		if (!present) setPos(null);
	}, [present]);

	// Escape 关闭并恢复焦点到缓存胶囊；点击外部关闭（不抢焦点）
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

	// 自适应定位：紧贴缓存按钮向上弹出，resize / scroll / 视口缩放时重新对齐，窄屏不裁切
	const alignSignature = `${metrics.hitPercent ?? "n"}:${metrics.hasUsage ? 1 : 0}:${metrics.cacheRead}:${metrics.cacheWrite}:${metrics.input}`;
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
			const width = Math.max(240, Math.min(280, vpWidth - margin * 2));
			const vpMaxHeight = Math.max(160, vpHeight - margin * 2);
			const card = cardRef.current;
			const measuredH = card?.offsetHeight || 200;
			const hasTrigger = Boolean(triggerRect && (triggerRect.width > 0 || triggerRect.height > 0));
			const spaceAbove = hasTrigger ? triggerRect!.top - vpTop : 0;
			const spaceBelow = hasTrigger ? vpTop + vpHeight - triggerRect!.bottom : 0;
			let placement: "up" | "down" = "up";
			if (hasTrigger && spaceAbove < Math.min(measuredH + margin * 2, 200) && spaceBelow > spaceAbove) {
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
	}, [open, triggerRef, alignSignature]);

	const handleCloseClick = useCallback(() => onClose(true), [onClose]);

	if (!present || typeof document === "undefined") return null;

	const tokTemplates = { one: t.speedTokenOne, many: t.speedTokenMany };
	const percentText = metrics.hitPercent !== null ? `${metrics.hitPercent}%` : "—";
	const summary = metrics.reported
		? `${t.contextCacheFromCache.replace("{n}", fmtTokens(metrics.cacheRead))} · ${t.contextCacheAdded.replace("{n}", fmtTokens(metrics.addedTokens))}`
		: metrics.totalInputTokens > 0
			? t.contextCacheUnreported
			: t.contextCacheNone;
	const tokenValue = (value: number) => (metrics.hasUsage ? formatTokenCount(value, tokTemplates) : "—");
	const readPct = metrics.totalInputTokens > 0 ? (metrics.cacheRead / metrics.totalInputTokens) * 100 : 0;
	const writePct = metrics.totalInputTokens > 0 ? (metrics.cacheWrite / metrics.totalInputTokens) * 100 : 0;
	const inputPct = metrics.totalInputTokens > 0 ? (metrics.input / metrics.totalInputTokens) * 100 : 0;
	const exactTitle = `cacheRead: ${metrics.cacheRead} · cacheWrite: ${metrics.cacheWrite} · input: ${metrics.input}`;

	const cardStyle: CSSProperties = {
		top: pos?.top ?? 8,
		left: pos?.left ?? 8,
		width: pos ? pos.width : "min(280px, calc(100vw - 16px))",
		maxHeight: pos ? pos.maxHeight : "calc(100vh - 16px)",
		visibility: pos ? "visible" : "hidden",
		transformOrigin: pos?.placement === "down" ? "top right" : "bottom right",
	};

	return createPortal(
		<div
			ref={cardRef}
			role="dialog"
			aria-labelledby={titleId}
			data-testid="cache-popover"
			data-placement={pos?.placement ?? "up"}
			className={css.card + " pw-popup-motion"}
			data-open={open}
			inert={!open || undefined}
			aria-hidden={!open || undefined}
			style={cardStyle}
		>
			<div className={css.header}>
				<h2 id={titleId} className={css.title}>
					{t.trayCacheHit}
				</h2>
				<button
					type="button"
					data-testid="cache-close-btn"
					className={css.closeBtn}
					aria-label={t.close}
					title={t.close}
					onClick={handleCloseClick}
				>
					<IconCloseOutline14 size={14} aria-hidden="true" />
				</button>
			</div>

			<div className={css.heroRow} title={exactTitle} data-testid="cache-hero">
				<span className={css.heroValue} data-testid="cache-hero-value">
					{percentText}
				</span>
				{metrics.hitPercent !== null ? <span className={css.heroUnit}>{t.contextCacheHit}</span> : null}
			</div>
			<div className={css.summary} data-testid="cache-summary">
				{summary}
			</div>

			{metrics.totalInputTokens > 0 ? (
				<div className={css.bar} data-testid="cache-composition-bar" aria-hidden="true">
					{readPct > 0 ? (
						<span className={css.segRead} style={{ width: `${readPct}%`, minWidth: 3 }} />
					) : null}
					{writePct > 0 ? (
						<span className={css.segWrite} style={{ width: `${writePct}%`, minWidth: 3 }} />
					) : null}
					{inputPct > 0 ? (
						<span className={css.segInput} style={{ width: `${inputPct}%`, minWidth: 3 }} />
					) : null}
				</div>
			) : null}

			<div className={css.rows}>
				<div className={css.rowBetween} data-testid="cache-detail-read">
					<span className={css.rowLabel}>
						<span className={`${css.dot} ${css.dotRead}`} aria-hidden="true" />
						{usageT.uTypeCacheRead}
					</span>
					<span className={metrics.hasUsage ? css.rowValueStrong : css.rowValue}>{tokenValue(metrics.cacheRead)}</span>
				</div>
				<div className={css.rowBetween} data-testid="cache-detail-write">
					<span className={css.rowLabel}>
						<span className={`${css.dot} ${css.dotWrite}`} aria-hidden="true" />
						{usageT.uTypeCacheWrite}
					</span>
					<span className={metrics.hasUsage ? css.rowValueStrong : css.rowValue}>{tokenValue(metrics.cacheWrite)}</span>
				</div>
				<div className={css.rowBetween} data-testid="cache-detail-input">
					<span className={css.rowLabel}>
						<span className={`${css.dot} ${css.dotInput}`} aria-hidden="true" />
						{usageT.uCacheInput}
					</span>
					<span className={metrics.hasUsage ? css.rowValueStrong : css.rowValue}>{tokenValue(metrics.input)}</span>
				</div>
			</div>
		</div>,
		document.body,
	);
}
