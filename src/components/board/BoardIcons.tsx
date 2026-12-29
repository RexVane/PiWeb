/**
 * 看板模块本地补充图标（不修改外部 icons.tsx / icons-kettu.tsx），
 * 统一遵循圆润轻描边体系（1.4 strokeWidth, round caps/joins）。
 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

const STROKE = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.45,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

/** 逆时针历史时钟（用于提交记录与终端运行记录）。 */
export const IconHistoryClock14 = ({ size = 14, ...rest }: IconProps) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE} {...rest}>
		<path d="M3.15 5.4A5.45 5.45 0 1 1 3 10.1" />
		<path d="M2.45 2.75v2.7h2.7" />
		<path d="M8 5.15v3.1l2.15 1.3" />
	</svg>
);

/** 向下箭头（用于 Git 更新 / Pull）。 */
export const IconArrowDown14 = ({ size = 14, ...rest }: IconProps) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE} {...rest}>
		<path d="M7 2.6v8.6" />
		<path d="M3.85 8.15 7 11.3l3.15-3.15" />
	</svg>
);

/** 向上箭头（用于 Git 推送 / 发布分支）。 */
export const IconArrowUp14 = ({ size = 14, ...rest }: IconProps) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE} {...rest}>
		<path d="M7 11.4V2.8" />
		<path d="M3.85 5.85 7 2.7l3.15 3.15" />
	</svg>
);

/** 文件 Diff 图标（圆角方框内含 + / -）。 */
export const IconDiffFile14 = ({ size = 14, ...rest }: IconProps) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE} {...rest}>
		<rect x="2.35" y="2.35" width="11.3" height="11.3" rx="2.75" />
		<path d="M8 4.95v3.2M6.4 6.55h3.2M6.4 10.65h3.2" />
	</svg>
);
