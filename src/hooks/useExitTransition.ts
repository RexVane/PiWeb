"use client";

import { useEffect, useState } from "react";

/** 保留正在退出的面板，快速重开时沿原来的过渡反向播放。交互和读屏状态始终取 open。 */
export function useExitTransition(open: boolean, duration = 180): boolean {
	const [retained, setRetained] = useState(false);
	useEffect(() => {
		if (open) {
			setRetained(window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches ?? false);
		} else if (retained) {
			const timer = window.setTimeout(() => setRetained(false), duration);
			return () => window.clearTimeout(timer);
		}
	}, [open, retained, duration]);
	return open || retained;
}
