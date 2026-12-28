"use client";

import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 16, ...rest }: IconProps) {
	return {
		width: size,
		height: size,
		viewBox: "0 0 16 16",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.4,
		strokeLinecap: "round" as const,
		strokeLinejoin: "round" as const,
		"aria-hidden": true,
		focusable: "false" as const,
		...rest,
	};
}

export function LineChartIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="M2.5 13.2h11" />
			<path d="M3.6 10.4 6.4 7l2.4 2.1 3.6-4.2" />
		</svg>
	);
}

export function GaugeIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="M2.6 12.2a6.2 6.2 0 1 1 10.8 0" />
			<path d="M8 12.2 10.6 7.4" />
		</svg>
	);
}

export function RefreshIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="M13 8a5 5 0 1 1-1.55-3.65" />
			<path d="M13 2.9v2.6h-2.6" />
		</svg>
	);
}

export function ChevronRightIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="m6.2 3.8 4.2 4.2-4.2 4.2" />
		</svg>
	);
}

export function ChevronDownIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="m3.8 6.2 4.2 4.2 4.2-4.2" />
		</svg>
	);
}

export function CalendarIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<rect x="2.4" y="3.4" width="11.2" height="10" rx="2.2" />
			<path d="M2.4 6.6h11.2M5.4 2.2v2.4M10.6 2.2v2.4" />
		</svg>
	);
}

export function DownloadIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="M8 2.4v7.2M5.3 7l2.7 2.7L10.7 7" />
			<path d="M3 10.4v1.5c0 .9.7 1.6 1.6 1.6h6.8c.9 0 1.6-.7 1.6-1.6v-1.5" />
		</svg>
	);
}

export function TokenIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<ellipse cx="8" cy="3.9" rx="4.5" ry="1.9" />
			<path d="M3.5 3.9v4.1c0 1.05 2 1.9 4.5 1.9s4.5-.85 4.5-1.9V3.9" />
			<path d="M3.5 8v4.1c0 1.05 2 1.9 4.5 1.9s4.5-.85 4.5-1.9V8" />
		</svg>
	);
}

export function RequestIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="M2.6 7.7 13.2 2.8l-2.6 10.4-2.4-4.2-3.6-1.3Z" />
			<path d="m8.2 9 3.4-4.4" />
		</svg>
	);
}

export function CostIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<circle cx="8" cy="8" r="5.6" />
			<path d="M8 4.6v6.8M10 6.1c-.5-.5-1.2-.8-2-.8-1.1 0-1.9.6-1.9 1.4 0 .9.8 1.1 1.9 1.4 1.1.3 1.9.6 1.9 1.5 0 .9-.8 1.5-1.9 1.5-.9 0-1.7-.3-2.2-.9" />
		</svg>
	);
}

export function CacheIcon(props: IconProps) {
	return (
		<svg {...base(props)}>
			<path d="M8 2.2 13 4.6 8 7 3 4.6 8 2.2Z" />
			<path d="m3 7.7 5 2.4 5-2.4" />
			<path d="m3 10.5 5 2.4 5-2.4" />
		</svg>
	);
}
