"use client";

/**
 * 顶栏紧凑图标（与左侧抽屉图标 IconSidebarSplit16 同一圆润轻描边体系）：
 * - 看板：线框四方块 / 非等高圆角网格
 * - 右栏：右侧分栏（active 时右栏填色，表示右栏已展开）
 */
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const STROKE = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.4,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

export function IconBoardGrid16({ size = 17, ...rest }: P) {
	return (
		<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE} {...rest}>
			<rect x="2.1" y="2.4" width="5.1" height="6.6" rx="1.5" />
			<rect x="8.8" y="2.4" width="5.1" height="4.2" rx="1.5" />
			<rect x="2.1" y="10.6" width="5.1" height="3" rx="1.4" />
			<rect x="8.8" y="8.2" width="5.1" height="5.4" rx="1.5" />
		</svg>
	);
}

export function IconRightPane16({ size = 17, active = false, ...rest }: P & { active?: boolean }) {
	return (
		<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE} {...rest}>
			{active && <rect x="10.2" y="3.4" width="3.5" height="9.2" rx="1.2" fill="currentColor" stroke="none" opacity="0.32" />}
			<rect x="2.1" y="3.1" width="11.8" height="9.8" rx="2.8" />
			<path d="M10.2 3.1v9.8" />
		</svg>
	);
}
