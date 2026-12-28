"use client";

import {
	useRef,
	useState,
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
import css from "./BoardPanel.module.css";

function readInitialRailWidth(): number {
	try {
		return parseRailWidth(safeLocalStorage.getItem(BOARD_RAIL_WIDTH_KEY));
	} catch {
		return BOARD_RAIL_DEFAULT_WIDTH;
	}
}

/**
 * 右侧多卡悬浮轨容器：当 boardPlacement === "floating" 且 floatingBoardOpen 时显示在对话区右侧。
 * - 透明 overlay 定位，内部卡片可交互并带圆角阴影玻璃底；
 * - 左边缘拖拽手柄可在 272–480px 间调整宽度并持久化到 localStorage["piweb.boardRailWidth"]，双击恢复 320px；
 * - 内部直接渲染 `<BoardPanel {...props} placement="floating" />`。
 */
export function BoardFloatingRail(props: BoardPanelProps) {
	const store = useBoardStore();
	const { t } = useBoardT();
	const [width, setWidth] = useState<number>(() => readInitialRailWidth());
	const [dragging, setDragging] = useState(false);
	const widthRef = useRef(width);
	widthRef.current = width;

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
		event.preventDefault();
		const startX = event.clientX;
		const startWidth = widthRef.current;
		setDragging(true);
		const onMove = (moveEvent: PointerEvent) => {
			const next = clampRailWidth(startWidth + (startX - moveEvent.clientX));
			widthRef.current = next;
			setWidth(next);
		};
		const onUp = () => {
			setDragging(false);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onUp);
			try {
				safeLocalStorage.setItem(BOARD_RAIL_WIDTH_KEY, String(widthRef.current));
			} catch {
				/* ignore */
			}
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onUp);
	};

	const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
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

	if (store.boardPlacement !== "floating" || !store.floatingBoardOpen) return null;

	return (
		<aside
			className={css.rail}
			data-testid="board-floating-rail"
			style={{
				width,
				// 窄屏保护：无论持久化宽度多大，都不超出容器与视口（同时受 CSS 的 max-width / max-height 约束）。
				maxWidth: "min(calc(100% - 24px), calc(100vw - 24px))",
				maxHeight: "min(calc(100% - 24px), calc(100dvh - 24px))",
			}}
			aria-label={t("boardTitle")}
		>
			<div
				className={css.railResize}
				role="separator"
				aria-orientation="vertical"
				aria-label={t("boardTitle")}
				aria-valuemin={BOARD_RAIL_MIN_WIDTH}
				aria-valuemax={BOARD_RAIL_MAX_WIDTH}
				aria-valuenow={width}
				tabIndex={0}
				data-testid="board-rail-resize"
				data-dragging={dragging ? "true" : undefined}
				onPointerDown={beginResize}
				onDoubleClick={() => persistWidth(BOARD_RAIL_DEFAULT_WIDTH)}
				onKeyDown={onResizeKeyDown}
			/>
			<div className={css.railInner} data-testid="board-rail-inner">
				<BoardPanel {...props} placement="floating" />
			</div>
		</aside>
	);
}
