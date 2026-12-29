"use client";

import { useEffect, useRef, useState } from "react";

/** 只在提示可见时监听外点和滚动，跨越相邻数据点时复用同一组监听器。 */
export function useChartTooltip<T>(selector: string) {
	const [value, setValue] = useState<T | null>(null);
	const wrapRef = useRef<HTMLDivElement>(null);
	const touchStartRef = useRef<{ x: number; y: number } | null>(null);
	const active = value !== null;

	useEffect(() => {
		if (!active) return;
		const dismiss = () => setValue(null);
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node) || !wrapRef.current?.contains(target)) {
				dismiss();
				return;
			}
			if (!(target instanceof Element) || !target.closest(selector)) {
				dismiss();
			}
		};
		const onTouchStart = (event: TouchEvent) => {
			const touch = event.touches[0];
			touchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
		};
		const onTouchMove = (event: TouchEvent) => {
			const start = touchStartRef.current;
			const touch = event.touches[0];
			if (!start || !touch || Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 8) {
				touchStartRef.current = null;
				dismiss();
			}
		};
		const clearTouchStart = () => {
			touchStartRef.current = null;
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("scroll", dismiss, { capture: true, passive: true });
		document.addEventListener("touchstart", onTouchStart, { passive: true });
		document.addEventListener("touchmove", onTouchMove, { passive: true });
		document.addEventListener("touchend", clearTouchStart, { passive: true });
		document.addEventListener("touchcancel", clearTouchStart, { passive: true });
		window.addEventListener("resize", dismiss, { passive: true });
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("scroll", dismiss, true);
			document.removeEventListener("touchstart", onTouchStart);
			document.removeEventListener("touchmove", onTouchMove);
			document.removeEventListener("touchend", clearTouchStart);
			document.removeEventListener("touchcancel", clearTouchStart);
			window.removeEventListener("resize", dismiss);
		};
	}, [active, selector, setValue]);

	return { value, setValue, wrapRef, touchStartRef };
}
