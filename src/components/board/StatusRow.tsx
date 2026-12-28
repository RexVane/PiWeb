"use client";

import { memo, type ReactNode } from "react";
import type { BoardRefTone } from "@/lib/contracts/kettu-refresh";
import css from "./BoardPanel.module.css";

export type StatusRowTone = BoardRefTone | "neutral";

export interface StatusRowProps {
	/** 左列 22×22 图标瓷砖里的图标。 */
	icon: ReactNode;
	iconTone?: StatusRowTone;
	/** 图标右上角的待关注小圆点。 */
	badgeDot?: boolean;
	title: ReactNode;
	/** 主标题纯文本（用于 title 悬浮提示）。 */
	titleText?: string;
	subinfo?: ReactNode;
	metric?: ReactNode;
	label?: ReactNode;
	labelTone?: StatusRowTone;
	subtitle?: ReactNode;
	trailing?: ReactNode;
	/** Row 3 补充信息（空时不渲染，不占高度）。 */
	subother?: ReactNode;
	/** 整行可点击时渲染覆盖热区按钮。 */
	onClick?: () => void;
	clickLabel?: string;
	testId?: string;
	/** 图标是否旋转（仅活跃运行态；prefers-reduced-motion 下静止）。 */
	spin?: boolean;
}

/**
 * 看板 Agents / Terminals / Status 共用的统一三行视觉语法：
 * 左列 22×22 图标瓷砖（可带状态圆点），右列三行（标题 + 指标/标签 | 副标题 + 操作槽 | 可选补充行）。
 */
export const StatusRow = memo(function StatusRow({
	icon,
	iconTone = "neutral",
	badgeDot = false,
	title,
	titleText,
	subinfo,
	metric,
	label,
	labelTone = "info",
	subtitle,
	trailing,
	subother,
	onClick,
	clickLabel,
	testId,
	spin = false,
}: StatusRowProps) {
	const hasRight = (metric !== undefined && metric !== null) || (label !== undefined && label !== null);
	const hasSubtitle = subtitle !== undefined && subtitle !== null;
	const hasTrailing = trailing !== undefined && trailing !== null;
	const hasSubother = subother !== undefined && subother !== null && subother !== "";
	const titleAttr = titleText ?? (typeof title === "string" ? title : undefined);

	return (
		<div
			className={css.statusRow}
			data-testid={testId}
			data-clickable={onClick ? "true" : undefined}
			data-tone={iconTone}
		>
			{onClick && (
				<button
					type="button"
					className={css.rowHit}
					data-testid={testId ? `${testId}-hit` : undefined}
					aria-label={clickLabel ?? titleAttr}
					title={clickLabel ?? titleAttr}
					onClick={onClick}
				/>
			)}
			<span className={css.mark} data-tone={iconTone} aria-hidden="true">
				<span className={spin ? `${css.markIcon} ${css.spin}` : css.markIcon}>{icon}</span>
				{badgeDot && <i className={css.markBadge} />}
			</span>
			<div className={css.main}>
				<div className={css.row1}>
					<div className={css.head}>
						<span className={css.title} title={titleAttr}>
							{title}
						</span>
						{subinfo !== undefined && subinfo !== null && subinfo !== "" && <span className={css.subinfo}>{subinfo}</span>}
					</div>
					{hasRight && (
						<div className={css.right}>
							{metric !== undefined && metric !== null && <span className={css.metric}>{metric}</span>}
							{label !== undefined && label !== null && (
								<span className={css.label} data-tone={labelTone}>
									{label}
								</span>
							)}
						</div>
					)}
				</div>
				{(hasSubtitle || hasTrailing) && (
					<div className={css.row2}>
						{hasSubtitle && <div className={css.subtitle}>{subtitle}</div>}
						{hasTrailing && <div className={css.trailing}>{trailing}</div>}
					</div>
				)}
				{hasSubother && <div className={css.subother}>{subother}</div>}
			</div>
		</div>
	);
});

/** 三段的 PR 分支对：仅来源分支 `head` 可省略，箭头与目标分支 `base` 始终完整可读。 */
export function BranchPair({ head, base }: { head: string; base: string }) {
	return (
		<span className={css.branchPair} title={`${head} → ${base}`}>
			<code className={css.branchHead}>{head}</code>
			<span className={css.branchArrow} aria-hidden="true">
				→
			</span>
			<code className={css.branchBase}>{base}</code>
		</span>
	);
}

/** 小胶囊标签（Issue labels 等）。 */
export function TagPill({ children }: { children: ReactNode }) {
	return <span className={css.tagPill}>{children}</span>;
}

export function DotSep() {
	return (
		<span className={css.dotSep} aria-hidden="true">
			·
		</span>
	);
}
