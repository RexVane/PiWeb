"use client";

import styles from "./UsageWorkspaceView.module.css";

export interface MiniBarsProps {
	values: readonly number[];
	/** 固定像素宽高（顶部大卡）。 */
	width?: number;
	height?: number;
	gap?: number;
	/** true 时宽度撑满容器（指标卡），使用 viewBox 缩放。 */
	responsive?: boolean;
	highlightLast?: boolean;
	className?: string;
	"data-testid"?: string;
}

/** 迷你柱状 sparkline：灰阶小柱 + 末根（今天）用强调色。 */
export function MiniBars({ values, width = 180, height = 44, gap = 2, responsive = false, highlightLast = true, className, ...rest }: MiniBarsProps) {
	const viewWidth = responsive ? Math.max(160, values.length * 3) : width;
	const count = Math.max(1, values.length);
	const max = values.reduce((m, v) => (Number.isFinite(v) && v > m ? v : m), 0);
	const slot = viewWidth / count;
	const barWidth = responsive ? Math.max(1, Math.min(slot - gap, Math.max(3, slot * 0.62))) : Math.max(1, slot - gap);
	return (
		<svg
			className={className}
			width={responsive ? "100%" : width}
			height={height}
			viewBox={`0 0 ${viewWidth} ${height}`}
			preserveAspectRatio={responsive ? "none" : undefined}
			aria-hidden="true"
			focusable="false"
			data-testid={rest["data-testid"]}
		>
			{values.map((raw, index) => {
				const value = Number.isFinite(raw) && raw > 0 ? raw : 0;
				const barHeight = max > 0 && value > 0 ? Math.max(2, (value / max) * (height - 2)) : 2;
				const isLast = highlightLast && index === values.length - 1;
				const x = index * slot + (slot - barWidth) / 2;
				return (
					<rect
						key={index}
						x={x}
						y={height - barHeight}
						width={barWidth}
						height={barHeight}
						rx={Math.min(1.5, barWidth / 2)}
						className={isLast ? styles.sparkBarToday : styles.sparkBar}
						data-today={isLast ? "true" : undefined}
					/>
				);
			})}
		</svg>
	);
}
