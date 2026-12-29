"use client";

import { useEffect, useRef, useState } from "react";

/** SVG 脱离文档流，尺寸跟随实际绘图区，不参与父级高度计算。 */
export function usePlotSize(initial = { width: 600, height: 300 }) {
	const ref = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState(initial);
	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		const measure = () => {
			const { clientWidth: width, clientHeight: height } = element;
			if (width && height) setSize(prev => prev.width === width && prev.height === height ? prev : { width, height });
		};
		measure();
		if (typeof ResizeObserver === "undefined") {
			window.addEventListener("resize", measure);
			return () => window.removeEventListener("resize", measure);
		}
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return { ref, ...size };
}
