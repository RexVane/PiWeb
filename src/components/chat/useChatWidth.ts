"use client";

import { useEffect, useRef, type HTMLAttributes, type PointerEvent, type RefObject } from "react";
import { safeLocalStorage } from "@/lib/browser-storage";
import { preserveChatReadingPosition } from "./reading-anchor";

const WIDTH_KEY = "piweb.chatContentWidth";
const MIN = 480;
// 两侧抓手和滚动条的空间。宽屏上限随聊天列变化。
const MARGIN = 64;
type Width = number | "fill" | null;
type Drag = {
	pointerId: number;
	origin: number;
	start: number;
	target: number;
	applied: number;
	frame: number | null;
};

function maxWidth(root: HTMLElement) {
	return Math.max(0, root.clientWidth - MARGIN);
}

function clamp(width: number, max: number) {
	return Math.min(max, Math.max(MIN, width));
}

function applyWidth(root: HTMLElement, width: Width, max = maxWidth(root)) {
	const scope = root.closest<HTMLElement>(".pi-main");
	if (!scope) return;
	if (width === null || window.innerWidth <= 840 || max <= MIN) {
		scope.style.removeProperty("--dsh-chat-content-width");
		scope.style.removeProperty("--dsh-composer-card-max-width");
		return;
	}
	const resolved = width === "fill" ? max : clamp(width, max);
	scope.style.setProperty("--dsh-chat-content-width", `${resolved}px`);
	scope.style.setProperty("--dsh-composer-card-max-width", resolved === max ? "100%" : `max(var(--dsh-composer-default-width), ${resolved + MARGIN}px)`);
}

function loadWidth(): Width {
	const saved = safeLocalStorage.getItem(WIDTH_KEY);
	// 旧版的宽度上限为 1200，新版自定义值加上单位以区分。
	if (saved === "fill" || saved === "1200") return "fill";
	const value = Number(saved?.replace(/px$/, ""));
	return Number.isFinite(value) && value >= MIN ? value : null;
}

export function useChatWidth(rootRef: RefObject<HTMLElement | null>, contentRef: RefObject<HTMLElement | null>) {
	const preference = useRef<Width>(null);
	const dragRef = useRef<Drag | null>(null);

	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		preference.current = loadWidth();
		const sync = () => {
			const max = maxWidth(root);
			root.dataset.resizable = String(max > MIN);
			applyWidth(root, dragRef.current?.applied ?? preference.current, max);
		};
		const observer = new ResizeObserver(sync);
		observer.observe(root);
		window.addEventListener("resize", sync);
		sync();
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", sync);
			const drag = dragRef.current;
			if (drag && drag.frame !== null) cancelAnimationFrame(drag.frame);
			dragRef.current = null;
			applyWidth(root, null);
		};
	}, [rootRef]);

	function readWidth(root: HTMLElement) {
		return clamp(contentRef.current?.getBoundingClientRect().width || root.clientWidth, maxWidth(root));
	}

	function save(root: HTMLElement, width: number | null) {
		const max = maxWidth(root);
		const next = width === null ? null : width >= max ? "fill" : clamp(width, max);
		preference.current = next;
		if (next === null) safeLocalStorage.removeItem(WIDTH_KEY);
		else safeLocalStorage.setItem(WIDTH_KEY, next === "fill" ? next : `${next}px`);
		applyWidth(root, next, max);
	}

	// 高频 pointermove 只更新目标值。仅在新一帧且宽度确实变化时定位正文。
	function flush(root: HTMLElement, drag: Drag) {
		drag.frame = null;
		const max = maxWidth(root);
		const width = clamp(drag.target, max);
		if (width === drag.applied) return;
		preserveChatReadingPosition();
		drag.applied = width;
		applyWidth(root, width === drag.start ? preference.current : width, max);
	}

	function finish(event: PointerEvent<HTMLDivElement>, cancel: boolean) {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		dragRef.current = null;
		if (drag.frame !== null) cancelAnimationFrame(drag.frame);
		event.currentTarget.removeAttribute("data-dragging");
		const root = rootRef.current;
		if (!root) return;
		if (cancel) {
			if (drag.applied !== drag.start) preserveChatReadingPosition();
			applyWidth(root, preference.current);
		} else {
			flush(root, drag);
			if (drag.applied !== drag.start) save(root, drag.applied);
		}
	}

	return (side: "left" | "right"): HTMLAttributes<HTMLDivElement> => {
		const sign = side === "right" ? 1 : -1;
		return {
			onPointerDown(event) {
				const root = rootRef.current;
				if (event.button !== 0 || !root || dragRef.current || maxWidth(root) <= MIN) return;
				event.preventDefault();
				const start = readWidth(root);
				event.currentTarget.setPointerCapture(event.pointerId);
				event.currentTarget.dataset.dragging = "true";
				dragRef.current = { origin: event.clientX, pointerId: event.pointerId, start, target: start, applied: start, frame: null };
			},
			onPointerMove(event) {
				const root = rootRef.current;
				const drag = dragRef.current;
				if (!root || !drag || drag.pointerId !== event.pointerId) return;
				drag.target = drag.start + (event.clientX - drag.origin) * sign * 2;
				if (drag.frame === null) drag.frame = requestAnimationFrame(() => flush(root, drag));
			},
			onPointerUp: (event) => finish(event, false),
			onPointerCancel: (event) => finish(event, true),
			onLostPointerCapture: (event) => finish(event, true),
			onDoubleClick() {
				if (!rootRef.current) return;
				preserveChatReadingPosition();
				save(rootRef.current, null);
			},
			onKeyDown(event) {
				const root = rootRef.current;
				if (!root || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
				event.preventDefault();
				const delta = (event.key === "ArrowRight" ? 24 : -24) * sign;
				const next = event.key === "Home" ? MIN : event.key === "End" ? maxWidth(root) : readWidth(root) + delta;
				preserveChatReadingPosition();
				save(root, next);
			},
		};
	};
}
