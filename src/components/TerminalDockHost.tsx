"use client";

import {
	useCallback,
	useEffect,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
	type PointerEvent as ReactPointerEvent,
} from "react";
import { IconGripVertical14, IconTerminalOutline16 } from "@/components/icons";
import { TerminalPanel, type TerminalPanelProps } from "@/components/TerminalPanel";
import { useI18n } from "@/i18n";
import { safeLocalStorage } from "@/lib/browser-storage";
import { loadTerminalPlacement, saveTerminalPlacement } from "@/lib/terminal-client";
import type { TerminalPlacement } from "@/lib/terminal-types";
import css from "./TerminalDockHost.module.css";

export const TERMINAL_BOTTOM_HEIGHT_STORAGE_KEY = "piweb.terminalBottomH";
export const TERMINAL_FLOATING_BOUNDS_STORAGE_KEY = "piweb.terminalFloatingBounds";
export const TERMINAL_BOTTOM_MIN_HEIGHT = 180;
export const TERMINAL_BOTTOM_MAX_VIEWPORT_RATIO = 0.7;
export const TERMINAL_BOTTOM_DEFAULT_HEIGHT = 320;
export const TERMINAL_FLOAT_MIN_WIDTH = 360;
export const TERMINAL_FLOAT_MIN_HEIGHT = 220;
export const TERMINAL_FLOAT_DEFAULT_WIDTH = 620;
export const TERMINAL_FLOAT_DEFAULT_HEIGHT = 420;
const TERMINAL_FLOAT_MARGIN = 24;

const FALLBACK_VIEWPORT = { width: 1280, height: 720 };

export interface TerminalFloatBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

type FloatResizeDirection = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const FLOAT_RESIZE_DIRECTIONS: readonly FloatResizeDirection[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function viewportSize(): { width: number; height: number } {
	if (typeof window === "undefined") return FALLBACK_VIEWPORT;
	const width = window.innerWidth || document.documentElement?.clientWidth || FALLBACK_VIEWPORT.width;
	const height = window.innerHeight || document.documentElement?.clientHeight || FALLBACK_VIEWPORT.height;
	return {
		width: Number.isFinite(width) && width > 0 ? width : FALLBACK_VIEWPORT.width,
		height: Number.isFinite(height) && height > 0 ? height : FALLBACK_VIEWPORT.height,
	};
}

/** Clamp docked-bottom height to [180px, 70vh]. */
export function clampTerminalBottomHeight(height: number, viewportHeight: number): number {
	const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : FALLBACK_VIEWPORT.height;
	const max = Math.max(TERMINAL_BOTTOM_MIN_HEIGHT, Math.floor(vh * TERMINAL_BOTTOM_MAX_VIEWPORT_RATIO));
	const value = Number.isFinite(height) ? height : TERMINAL_BOTTOM_DEFAULT_HEIGHT;
	return Math.min(max, Math.max(TERMINAL_BOTTOM_MIN_HEIGHT, Math.round(value)));
}

/** Clamp floating window bounds inside the visible viewport, auto-placing near the bottom-right when x/y are absent. */
export function clampTerminalFloatBounds(bounds: TerminalFloatBounds, viewportWidth: number, viewportHeight: number): TerminalFloatBounds {
	const vw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? Math.round(viewportWidth) : FALLBACK_VIEWPORT.width;
	const vh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? Math.round(viewportHeight) : FALLBACK_VIEWPORT.height;
	const minW = Math.min(TERMINAL_FLOAT_MIN_WIDTH, vw);
	const minH = Math.min(TERMINAL_FLOAT_MIN_HEIGHT, vh);
	const rawWidth = Number.isFinite(bounds.width) ? bounds.width : TERMINAL_FLOAT_DEFAULT_WIDTH;
	const rawHeight = Number.isFinite(bounds.height) ? bounds.height : TERMINAL_FLOAT_DEFAULT_HEIGHT;
	const width = Math.min(vw, Math.max(minW, Math.round(rawWidth)));
	const height = Math.min(vh, Math.max(minH, Math.round(rawHeight)));
	const rawX = Number.isFinite(bounds.x) ? bounds.x : vw - width - TERMINAL_FLOAT_MARGIN;
	const rawY = Number.isFinite(bounds.y) ? bounds.y : vh - height - TERMINAL_FLOAT_MARGIN;
	return {
		x: Math.min(vw - width, Math.max(0, Math.round(rawX))),
		y: Math.min(vh - height, Math.max(0, Math.round(rawY))),
		width,
		height,
	};
}

export function loadTerminalBottomHeight(viewportHeight = viewportSize().height): number {
	let stored = Number.NaN;
	try {
		const raw = safeLocalStorage.getItem(TERMINAL_BOTTOM_HEIGHT_STORAGE_KEY);
		if (raw !== null && raw.trim() !== "") stored = Number.parseFloat(raw);
	} catch {
		// Blocked storage: use the default height.
	}
	return clampTerminalBottomHeight(stored, viewportHeight);
}

export function saveTerminalBottomHeight(height: number): void {
	if (!Number.isFinite(height)) return;
	try {
		safeLocalStorage.setItem(TERMINAL_BOTTOM_HEIGHT_STORAGE_KEY, String(Math.round(height)));
	} catch {
		// safeLocalStorage keeps an in-memory fallback; ignore unexpected failures.
	}
}

export function loadTerminalFloatBounds(
	viewportWidth = viewportSize().width,
	viewportHeight = viewportSize().height,
): TerminalFloatBounds {
	const fallback: Partial<TerminalFloatBounds> = {};
	try {
		const raw = safeLocalStorage.getItem(TERMINAL_FLOATING_BOUNDS_STORAGE_KEY);
		if (raw) {
			const parsed: unknown = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				const record = parsed as Record<string, unknown>;
				for (const key of ["x", "y", "width", "height"] as const) {
					const value = record[key];
					if (typeof value === "number" && Number.isFinite(value)) fallback[key] = value;
				}
			}
		}
	} catch {
		// Corrupted JSON or blocked storage: fall through to safe defaults.
	}
	return clampTerminalFloatBounds({
		x: fallback.x ?? Number.NaN,
		y: fallback.y ?? Number.NaN,
		width: fallback.width ?? TERMINAL_FLOAT_DEFAULT_WIDTH,
		height: fallback.height ?? TERMINAL_FLOAT_DEFAULT_HEIGHT,
	}, viewportWidth, viewportHeight);
}

export function saveTerminalFloatBounds(bounds: TerminalFloatBounds): void {
	if (![bounds.x, bounds.y, bounds.width, bounds.height].every((value) => Number.isFinite(value))) return;
	try {
		safeLocalStorage.setItem(
			TERMINAL_FLOATING_BOUNDS_STORAGE_KEY,
			JSON.stringify({
				x: Math.round(bounds.x),
				y: Math.round(bounds.y),
				width: Math.round(bounds.width),
				height: Math.round(bounds.height),
			}),
		);
	} catch {
		// Ignore unexpected storage failures.
	}
}

export interface TerminalDockHostProps extends Omit<TerminalPanelProps, "placement" | "onPlacementChange"> {
	/** side = fill parent drawer; bottom = docked panel; floating = draggable/resizable window. */
	placement?: TerminalPlacement;
	onPlacementChange?: (next: TerminalPlacement) => void;
}

/**
 * Reusable 3-state host for the Kettu terminal:
 * - side: plain in-flow panel (right drawer);
 * - bottom: bottom-docked panel with a top resize handle persisted in `piweb.terminalBottomH`;
 * - floating: draggable window clamped to the viewport with edge/corner resize handles.
 */
export function TerminalDockHost({
	placement: controlledPlacement,
	onPlacementChange,
	...panelProps
}: TerminalDockHostProps) {
	const { t } = useI18n();
	const [internalPlacement, setInternalPlacement] = useState<TerminalPlacement>(() => loadTerminalPlacement());
	const placement = controlledPlacement ?? internalPlacement;

	const [bottomHeight, setBottomHeight] = useState(TERMINAL_BOTTOM_DEFAULT_HEIGHT);
	const [floatBounds, setFloatBounds] = useState<TerminalFloatBounds>({
		x: 0,
		y: 0,
		width: TERMINAL_FLOAT_DEFAULT_WIDTH,
		height: TERMINAL_FLOAT_DEFAULT_HEIGHT,
	});
	const bottomHeightRef = useRef(bottomHeight);
	bottomHeightRef.current = bottomHeight;
	const boundsRef = useRef(floatBounds);
	boundsRef.current = floatBounds;
	const activePointerCleanupRef = useRef<(() => void) | null>(null);

	// Hydrate persisted metrics after mount so SSR and the first client render match.
	useEffect(() => {
		const viewport = viewportSize();
		setBottomHeight(loadTerminalBottomHeight(viewport.height));
		setFloatBounds(loadTerminalFloatBounds(viewport.width, viewport.height));
	}, []);

	useEffect(() => {
		const handleResize = () => {
			const viewport = viewportSize();
			setBottomHeight((prev) => clampTerminalBottomHeight(prev, viewport.height));
			setFloatBounds((prev) => clampTerminalFloatBounds(prev, viewport.width, viewport.height));
		};
		window.addEventListener("resize", handleResize);
		return () => window.removeEventListener("resize", handleResize);
	}, []);

	useEffect(() => () => {
		activePointerCleanupRef.current?.();
		activePointerCleanupRef.current = null;
	}, []);

	const commitPlacement = useCallback((next: TerminalPlacement) => {
		saveTerminalPlacement(next);
		setInternalPlacement(next);
		onPlacementChange?.(next);
	}, [onPlacementChange]);
	const panelPlacementChange = controlledPlacement !== undefined && !onPlacementChange ? undefined : commitPlacement;

	const pushBottomHeight = useCallback((next: number) => {
		const clamped = clampTerminalBottomHeight(next, viewportSize().height);
		bottomHeightRef.current = clamped;
		setBottomHeight(clamped);
		saveTerminalBottomHeight(clamped);
	}, []);

	const beginBottomResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.pointerType === "mouse" && event.button !== 0) return;
		event.preventDefault();
		const target = event.currentTarget;
		const pointerId = event.pointerId;
		const startY = event.clientY;
		const startHeight = bottomHeightRef.current;
		try {
			if (typeof target.setPointerCapture === "function") target.setPointerCapture(pointerId);
		} catch {
			// Pointer capture is best-effort (jsdom / older browsers).
		}
		activePointerCleanupRef.current?.();
		function handleMove(moveEvent: PointerEvent) {
			const delta = startY - moveEvent.clientY;
			const next = clampTerminalBottomHeight(startHeight + delta, viewportSize().height);
			bottomHeightRef.current = next;
			setBottomHeight(next);
		}
		function detach() {
			window.removeEventListener("pointermove", handleMove);
			window.removeEventListener("pointerup", handleUp);
			window.removeEventListener("pointercancel", handleUp);
			try {
				if (typeof target.releasePointerCapture === "function") target.releasePointerCapture(pointerId);
			} catch {
				// Already released.
			}
			if (activePointerCleanupRef.current === detach) activePointerCleanupRef.current = null;
		}
		function handleUp() {
			saveTerminalBottomHeight(bottomHeightRef.current);
			detach();
		}
		window.addEventListener("pointermove", handleMove);
		window.addEventListener("pointerup", handleUp);
		window.addEventListener("pointercancel", handleUp);
		activePointerCleanupRef.current = detach;
	};

	const handleBottomKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && event.key !== "Home" && event.key !== "End") return;
		event.preventDefault();
		const viewportHeight = viewportSize().height;
		const step = event.shiftKey ? 80 : 24;
		let next = bottomHeightRef.current;
		if (event.key === "ArrowUp") next += step;
		else if (event.key === "ArrowDown") next -= step;
		else if (event.key === "Home") next = TERMINAL_BOTTOM_MIN_HEIGHT;
		else next = viewportHeight;
		pushBottomHeight(next);
	};

	const beginFloatInteraction = (event: ReactPointerEvent<HTMLElement>, mode: "move" | FloatResizeDirection) => {
		if (event.pointerType === "mouse" && event.button !== 0) return;
		event.preventDefault();
		const target = event.currentTarget;
		const pointerId = event.pointerId;
		const startX = event.clientX;
		const startY = event.clientY;
		const start = boundsRef.current;
		const viewportAtStart = viewportSize();
		const minWidth = Math.min(TERMINAL_FLOAT_MIN_WIDTH, viewportAtStart.width);
		const minHeight = Math.min(TERMINAL_FLOAT_MIN_HEIGHT, viewportAtStart.height);
		try {
			if (typeof target.setPointerCapture === "function") target.setPointerCapture(pointerId);
		} catch {
			// Pointer capture is best-effort.
		}
		activePointerCleanupRef.current?.();
		function handleMove(moveEvent: PointerEvent) {
			const dx = moveEvent.clientX - startX;
			const dy = moveEvent.clientY - startY;
			const viewport = viewportSize();
			let next: TerminalFloatBounds;
			if (mode === "move") {
				next = clampTerminalFloatBounds({ ...start, x: start.x + dx, y: start.y + dy }, viewport.width, viewport.height);
			} else {
				const boundsMinW = Math.min(minWidth, viewport.width);
				const boundsMinH = Math.min(minHeight, viewport.height);
				let left = start.x;
				let top = start.y;
				let right = Math.min(viewport.width, start.x + start.width);
				let bottom = Math.min(viewport.height, start.y + start.height);
				if (mode.includes("e")) right = Math.min(viewport.width, Math.max(left + boundsMinW, start.x + start.width + dx));
				if (mode.includes("s")) bottom = Math.min(viewport.height, Math.max(top + boundsMinH, start.y + start.height + dy));
				if (mode.includes("w")) left = Math.max(0, Math.min(right - boundsMinW, start.x + dx));
				if (mode.includes("n")) top = Math.max(0, Math.min(bottom - boundsMinH, start.y + dy));
				next = clampTerminalFloatBounds({ x: left, y: top, width: right - left, height: bottom - top }, viewport.width, viewport.height);
			}
			boundsRef.current = next;
			setFloatBounds(next);
		}
		function detach() {
			window.removeEventListener("pointermove", handleMove);
			window.removeEventListener("pointerup", handleUp);
			window.removeEventListener("pointercancel", handleUp);
			try {
				if (typeof target.releasePointerCapture === "function") target.releasePointerCapture(pointerId);
			} catch {
				// Already released.
			}
			if (activePointerCleanupRef.current === detach) activePointerCleanupRef.current = null;
		}
		function handleUp() {
			saveTerminalFloatBounds(boundsRef.current);
			detach();
		}
		window.addEventListener("pointermove", handleMove);
		window.addEventListener("pointerup", handleUp);
		window.addEventListener("pointercancel", handleUp);
		activePointerCleanupRef.current = detach;
	};

	if (placement === "side") {
		return (
			<div className={css.side} data-testid="terminal-dock-host" data-placement="side">
				<TerminalPanel {...panelProps} placement="side" onPlacementChange={panelPlacementChange} />
			</div>
		);
	}

	if (placement === "bottom") {
		const viewportHeight = viewportSize().height;
		const maxHeight = Math.max(TERMINAL_BOTTOM_MIN_HEIGHT, Math.floor(viewportHeight * TERMINAL_BOTTOM_MAX_VIEWPORT_RATIO));
		return (
			<div
				className={css.bottom}
				data-testid="terminal-dock-bottom"
				data-placement="bottom"
				style={{ height: bottomHeight }}
			>
				<div
					className={css.bottomHandle}
					role="separator"
					aria-orientation="horizontal"
					aria-label={t.terminalDockResize}
					aria-valuemin={TERMINAL_BOTTOM_MIN_HEIGHT}
					aria-valuemax={maxHeight}
					aria-valuenow={Math.round(bottomHeight)}
					tabIndex={0}
					title={t.terminalDockResize}
					data-testid="terminal-dock-bottom-handle"
					onPointerDown={beginBottomResize}
					onKeyDown={handleBottomKeyDown}
				>
					<span className={css.bottomGrip} aria-hidden="true" />
				</div>
				<div className={css.bottomBody}>
					<TerminalPanel {...panelProps} placement="bottom" onPlacementChange={panelPlacementChange} />
				</div>
			</div>
		);
	}

	return (
		<div
			className={css.floating}
			data-testid="terminal-dock-floating"
			data-placement="floating"
			style={{ left: floatBounds.x, top: floatBounds.y, width: floatBounds.width, height: floatBounds.height }}
		>
			<div
				className={css.floatHeader}
				data-testid="terminal-dock-float-handle"
				title={t.terminalFloatMove}
				onPointerDown={(event) => beginFloatInteraction(event, "move")}
			>
				<IconGripVertical14 size={13} aria-hidden="true" />
				<IconTerminalOutline16 size={13} aria-hidden="true" />
				<span className={css.floatTitle}>{t.terminalPanel}</span>
			</div>
			<div className={css.floatBody}>
				<TerminalPanel {...panelProps} placement="floating" onPlacementChange={panelPlacementChange} />
			</div>
			{FLOAT_RESIZE_DIRECTIONS.map((direction) => (
				<div
					key={direction}
					className={css.resizeHandle}
					data-dir={direction}
					data-testid={`terminal-dock-resize-${direction}`}
					aria-hidden="true"
					onPointerDown={(event) => beginFloatInteraction(event, direction)}
				/>
			))}
		</div>
	);
}
