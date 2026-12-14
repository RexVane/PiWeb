/**
 * 小巧圆润的极简 π 矢量徽标与品牌字标（PiWeb）
 */
"use client";

export function PiMark({
	size = 20,
	className,
	style,
}: {
	size?: number;
	className?: string;
	style?: React.CSSProperties;
}) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={2.15}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden
			className={className}
			style={{ display: "block", flex: "none", ...style }}
		>
			{/* 圆润平衡的几何 π：轻盈水平顶梁 + 微曲双支腿 */}
			<path d="M4.75 7.25H19.25" />
			<path d="M8.85 7.25v7.75c0 1.45-.72 2.55-1.95 3.1" />
			<path d="M15.15 7.25v8.05c0 1.5.95 2.55 2.35 2.55.55 0 1.05-.16 1.45-.45" />
		</svg>
	);
}

/** 品牌字标：无底框极简纯文字 Piweb，自动适配深浅色与各外观背景 */
export function BrandPi({ compact = false }: { compact?: boolean }) {
	if (compact) {
		return <PiMark size={18} style={{ color: "var(--dsw-label-primary)" }} />;
	}
	return (
		<span
			className="inline-flex select-none items-center"
			style={{
				fontSize: 18,
				fontWeight: 700,
				letterSpacing: "-0.03em",
				color: "var(--dsw-label-primary)",
				lineHeight: 1.1,
			}}
		>
			Piweb
		</span>
	);
}
