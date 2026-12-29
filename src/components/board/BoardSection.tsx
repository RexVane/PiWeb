"use client";

import { memo, useId, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { BoardSectionId } from "@/lib/contracts/kettu-refresh";
import { IconChevronDown14, IconGripVertical14 } from "@/components/icons";
import { IconChevronRightOutline12 } from "@/components/icons-kettu";
import css from "./BoardPanel.module.css";

export type BoardRollupDot = "live" | "green" | "danger" | "muted" | null;

export interface BoardSectionShellProps {
	index: number;
	open: boolean;
	onToggleOpen: () => void;
	drawerOpen: boolean;
	onToggleDrawer: () => void;
	dragging: boolean;
	dropPosition: "before" | "after" | null;
	onDragStart: (event: DragEvent<HTMLElement>) => void;
	onDragEnd: () => void;
	onDragOver: (event: DragEvent<HTMLElement>) => void;
	onDragLeave: (event: DragEvent<HTMLElement>) => void;
	onDrop: (event: DragEvent<HTMLElement>) => void;
	gripRef: (element: HTMLButtonElement | null) => void;
	onGripKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
	headerAction?: ReactNode;
}

export interface BoardSectionProps {
	id: BoardSectionId;
	title: string;
	open: boolean;
	onToggleOpen: () => void;
	rollup?: ReactNode;
	rollupDot?: BoardRollupDot;
	rollupWarn?: boolean;
	remainingCount?: number;
	remainingHasFailure?: boolean;
	moreLabel?: string;
	moreTitle?: string;
	drawerOpen?: boolean;
	onToggleDrawer?: () => void;
	headerAction?: ReactNode;
	children: ReactNode;
	drawerContent?: ReactNode;
	// 拖拽与键盘重排（由 BoardPanel 注入）
	index: number;
	dragging?: boolean;
	dropPosition?: "before" | "after" | null;
	onDragStart?: (event: DragEvent<HTMLElement>) => void;
	onDragEnd?: () => void;
	onDragOver?: (event: DragEvent<HTMLElement>) => void;
	onDragLeave?: (event: DragEvent<HTMLElement>) => void;
	onDrop?: (event: DragEvent<HTMLElement>) => void;
	gripRef?: (element: HTMLButtonElement | null) => void;
	onGripKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
	gripLabel: string;
	toggleLabel: string;
	hasFailedLabel: string;
}

/**
 * 看板独立圆角卡片外壳：
 * - 标题行左侧 gutter 内是六点拖拽手柄（hover/focus 显现，可聚焦并用 ↑↓ 重排）；
 * - 折叠态箭头指向右（›），展开态旋转 90° 指向下（⌄）；
 * - 主体与次级「+N」抽屉统一使用 CSS Grid 0fr → 1fr + opacity 过渡 + inert / aria-hidden 隔离隐藏焦点。
 */
export const BoardSection = memo(function BoardSection({
	id,
	index,
	title,
	open,
	onToggleOpen,
	rollup,
	rollupDot = null,
	rollupWarn = false,
	remainingCount = 0,
	remainingHasFailure = false,
	moreLabel,
	moreTitle,
	drawerOpen = false,
	onToggleDrawer,
	headerAction,
	children,
	drawerContent,
	dragging = false,
	dropPosition = null,
	onDragStart,
	onDragEnd,
	onDragOver,
	onDragLeave,
	onDrop,
	gripRef,
	onGripKeyDown,
	gripLabel,
	toggleLabel,
	hasFailedLabel,
}: BoardSectionProps) {
	const bodyId = useId();
	const drawerId = useId();
	const hasDrawer = remainingCount > 0 && drawerContent !== undefined && onToggleDrawer !== undefined;
	const hasRollup = rollup !== undefined && rollup !== null && rollup !== "";

	return (
		<section
			className={`${css.card} ${css.section}`}
			data-testid={`board-section-${id}`}
			data-board-section={id}
			data-open={open ? "true" : "false"}
			data-first={index === 0 ? "true" : "false"}
			data-dragging={dragging ? "true" : undefined}
			data-drop-position={dropPosition ?? undefined}
			aria-label={title}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
		>
			<div className={css.secTop} data-testid={`board-section-head-${id}`}>
				<button
					ref={gripRef}
					type="button"
					className={css.secGrip}
					data-testid={`board-drag-${id}`}
					draggable
					title={gripLabel}
					aria-label={`${gripLabel}: ${title}`}
					onDragStart={onDragStart}
					onDragEnd={onDragEnd}
					onKeyDown={onGripKeyDown}
				>
					<IconGripVertical14 size={12} aria-hidden="true" />
				</button>
				<button
					type="button"
					className={css.secTrigger}
					data-testid={`board-toggle-${id}`}
					aria-expanded={open}
					aria-controls={bodyId}
					aria-label={toggleLabel}
					onClick={onToggleOpen}
				>
					<span className={css.secTitle}>{title}</span>
					<IconChevronRightOutline12 size={11} className={css.secCaret} aria-hidden="true" />
					{hasRollup && (
						<span
							className={rollupWarn ? `${css.rollup} ${css.rollupWarn}` : css.rollup}
							aria-hidden={open}
							data-testid={`board-rollup-${id}`}
						>
							{rollupDot && <span className={css.rollupDot} data-tone={rollupDot} aria-hidden="true" />}
							<span className={css.rollupText}>{rollup}</span>
						</span>
					)}
				</button>
				{headerAction ? <div className={css.headerAction}>{headerAction}</div> : null}
			</div>

			<div
				id={bodyId}
				className={css.collapseWrap}
				data-open={open ? "true" : "false"}
				data-testid={`board-body-${id}`}
				inert={!open}
				aria-hidden={!open}
			>
				<div className={css.collapseInner}>
					<div className={css.secBodyInner}>
						{children}
						{hasDrawer && (
							<div className={css.moreBlock}>
								<button
									type="button"
									className={css.moreBtn}
									data-testid={`board-more-${id}`}
									aria-expanded={drawerOpen}
									aria-controls={drawerId}
									title={moreTitle}
									onClick={onToggleDrawer}
								>
									{remainingHasFailure && (
										<span className={css.moreDot} data-testid={`board-more-dot-${id}`} title={hasFailedLabel} aria-hidden="true" />
									)}
									<span className={css.moreLabel}>{moreLabel}</span>
									<span className={css.moreCount}>· {remainingCount}</span>
									<IconChevronDown14 size={11} className={css.moreChev} aria-hidden="true" />
								</button>
								<div
									id={drawerId}
									className={css.collapseWrap}
									data-open={drawerOpen ? "true" : "false"}
									data-testid={`board-drawer-${id}`}
									inert={!drawerOpen}
									aria-hidden={!drawerOpen}
								>
									<div className={css.collapseInner}>
										<div className={css.moreDrawer}>{drawerContent}</div>
									</div>
								</div>
							</div>
						)}
					</div>
				</div>
			</div>
		</section>
	);
});
