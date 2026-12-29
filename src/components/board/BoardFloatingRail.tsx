"use client";

import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
} from "react";
import { useBoardStore } from "@/lib/board-store";
import { safeLocalStorage } from "@/lib/browser-storage";
import {
	BOARD_RAIL_DEFAULT_WIDTH,
	BOARD_RAIL_MAX_WIDTH,
	BOARD_RAIL_MIN_WIDTH,
	BOARD_RAIL_WIDTH_KEY,
	clampRailWidth,
	parseRailWidth,
} from "@/lib/kettu-board-client";
import type { BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { useBoardT } from "@/i18n-board";
import { BoardPanel } from "./BoardPanel";
import css from "./BoardFloatingRail.module.css";

const RAIL_CLOSE_DURATION_MS = 240;

export interface BoardFloatingRailProps extends BoardPanelProps {
	open?: boolean;
}

function readInitialRailWidth(): number {
	try {
		return parseRailWidth(safeLocalStorage.getItem(BOARD_RAIL_WIDTH_KEY));
	} catch {
		return BOARD_RAIL_DEFAULT_WIDTH;
	}
}

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/**
 * 在对话右边给卡片留出一列，仅在工作区过窄时浮在对话上。
 * - 左边缘拖拽手柄可在 272–480px 间调整宽度并持久化到 localStorage["piweb.boardRailWidth"]，双击恢复 320px；
 * - 接受 `open?: boolean`（默认 true），收起态保持零宽与 inert / aria-hidden，动画结束后卸载内部 `<BoardPanel />`。
 */
export function BoardFloatingRail({ open = true, ...panelProps }: BoardFloatingRailProps) {
	const store = useBoardStore();
	const { t } = useBoardT();
	const isFloating = store.boardPlacement === "floating";
	const isOpen = isFloating && open && store.floatingBoardOpen;
	const [retained, setRetained] = useState(isOpen);
	const [width, setWidth] = useState<number>(() => readInitialRailWidth());
	const [dragging, setDragging] = useState(false);
	const widthRef = useRef(width);
	widthRef.current = width;
	const railRef = useRef<HTMLElement | null>(null);
	const cancelResize = useRef<(() => void) | null>(null);

	useEffect(() => () => cancelResize.current?.(), []);

	useEffect(() => {
		if (!isFloating) {
			setRetained(false);
			return;
		}
		if (isOpen) {
			setRetained(true);
			return;
		}
		if (!retained) return;
		if (prefersReducedMotion()) {
			setRetained(false);
			return;
		}
		const timer = setTimeout(() => setRetained(false), RAIL_CLOSE_DURATION_MS);
		return () => clearTimeout(timer);
	}, [isFloating, isOpen, retained]);

	useEffect(() => {
		if (isOpen) return;
		cancelResize.current?.();
		setDragging(false);
		if (typeof document === "undefined") return;
		const active = document.activeElement;
		if (active instanceof HTMLElement && railRef.current?.contains(active)) {
			const toggle = document.getElementById("piweb-board-toggle");
			if (toggle) toggle.focus({ preventScroll: true });
			else active.blur();
		}
	}, [isOpen]);

	const persistWidth = (next: number) => {
		const clamped = clampRailWidth(next);
		widthRef.current = clamped;
		setWidth(clamped);
		try {
			safeLocalStorage.setItem(BOARD_RAIL_WIDTH_KEY, String(clamped));
		} catch {
			/* ignore storage quota / access errors */
		}
	};

	const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (!isOpen || event.button !== 0) return;
		event.preventDefault();
		cancelResize.current?.();
		const startX = event.clientX;
		const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width || widthRef.current;
		setDragging(true);
		let frame = 0;
		const onMove = (moveEvent: PointerEvent) => {
			const next = clampRailWidth(startWidth + (startX - moveEvent.clientX));
			widthRef.current = next;
			if (!frame) frame = requestAnimationFrame(() => {
				frame = 0;
				setWidth(widthRef.current);
			});
		};
		const cleanup = () => {
			if (frame) cancelAnimationFrame(frame);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			cancelResize.current = null;
		};
		const onUp = () => {
			cleanup();
			setDragging(false);
			persistWidth(widthRef.current);
		};
		cancelResize.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	};

	const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (!isOpen) return;
		if (event.key === "ArrowLeft") {
			event.preventDefault();
			persistWidth(widthRef.current + 16);
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			persistWidth(widthRef.current - 16);
		} else if (event.key === "Home") {
			event.preventDefault();
			persistWidth(BOARD_RAIL_DEFAULT_WIDTH);
		}
	};

	const closeBoard = useCallback(() => {
		cancelResize.current?.();
		setDragging(false);
		store.setFloatingBoardOpen(false);
		const toggle = document.getElementById("piweb-board-toggle");
		if (toggle) {
			toggle.focus({ preventScroll: true });
			return;
		}
		if (typeof document !== "undefined") {
			const active = document.activeElement;
			if (active instanceof HTMLElement && railRef.current?.contains(active)) {
				active.blur();
			}
		}
	}, [store]);

	if (!isFloating) return null;

	const showPanel = isOpen || retained;

	return (
		<>
			<button
				className={css.backdrop}
				type="button"
				aria-label={t("closeBoard")}
				data-testid="board-rail-backdrop"
				data-open={isOpen ? "true" : "false"}
				data-retained={retained ? "true" : undefined}
				inert={!isOpen || undefined}
				aria-hidden={!isOpen || undefined}
				onClick={isOpen ? closeBoard : undefined}
				tabIndex={-1}
			/>
			<aside
				ref={railRef}
				className={css.rail}
				id="piweb-board-rail"
				data-testid="board-floating-rail"
				data-open={isOpen ? "true" : "false"}
				data-retained={retained ? "true" : undefined}
				data-dragging={dragging ? "true" : undefined}
				inert={!isOpen || undefined}
				aria-hidden={!isOpen || undefined}
				style={{
					"--board-rail-width": `${width}px`,
					width: isOpen ? width : undefined,
					// 窄屏保护：无论持久化宽度多大，都不超出容器与视口（同时受 CSS 的 max-width / max-height 约束）。
					maxWidth: "min(calc(100% - 24px), calc(100vw - 24px), var(--board-max-width))",
					maxHeight: "min(calc(100% - 24px), calc(100dvh - 24px))",
				} as CSSProperties}
				aria-label={t("boardTitle")}
				onKeyDown={(event) => {
					if (!isOpen || event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
					event.stopPropagation();
					closeBoard();
				}}
			>
				<div
					className={css.railResize}
					role="separator"
					aria-orientation="vertical"
					aria-label={t("boardTitle")}
					aria-valuemin={BOARD_RAIL_MIN_WIDTH}
					aria-valuemax={BOARD_RAIL_MAX_WIDTH}
					aria-valuenow={width}
					tabIndex={isOpen ? 0 : -1}
					data-testid="board-rail-resize"
					data-dragging={dragging ? "true" : undefined}
					onPointerDown={beginResize}
					onDoubleClick={() => {
						if (isOpen) persistWidth(BOARD_RAIL_DEFAULT_WIDTH);
					}}
					onKeyDown={onResizeKeyDown}
				/>
				<div className={css.railInner} data-testid="board-rail-inner">
					<div className={css.railStage} data-testid="board-rail-stage">
						{showPanel ? <BoardPanel {...panelProps} placement="floating" /> : null}
					</div>
				</div>
			</aside>
		</>
	);
}
