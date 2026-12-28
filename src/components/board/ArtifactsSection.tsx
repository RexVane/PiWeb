"use client";

import { memo, useMemo } from "react";
import { useBoardT } from "@/i18n-board";
import { buildArtifactsRollup, gitKindBadge, partitionArtifacts } from "@/lib/kettu-board-client";
import { fileIconSrc } from "@/lib/file-icons";
import type { OverviewOutputItem } from "@/lib/overview-data";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import css from "./BoardPanel.module.css";

export interface ArtifactsSectionProps {
	shell: BoardSectionShellProps;
	items: OverviewOutputItem[];
	onOpenItem: (item: OverviewOutputItem) => void;
	/** 该条目在当前 props 下是否真的可打开；不可打开的条目渲染为静态行，不保留无效按钮。 */
	isItemOpenable: (item: OverviewOutputItem) => boolean;
}

/**
 * 产物分区：Git 改动文件与会话写入文件合并清单。
 * 主区最多展示前 5 个，其余收进底部「展开其余产物 · N」抽屉；行内展示文件图标、目录、行数统计与 Git 状态徽标。
 */
export const ArtifactsSection = memo(function ArtifactsSection({ shell, items, onOpenItem, isItemOpenable }: ArtifactsSectionProps) {
	const { t } = useBoardT();
	const partition = useMemo(() => partitionArtifacts(items), [items]);
	const { active, folded, singleLayer, hasMore } = partition;

	const rollup = buildArtifactsRollup({ total: items.length }, { none: t("rollupArtifactsNone"), count: t("rollupArtifacts") });
	const rollupDot = items.length > 0 ? "green" : null;

	const renderRow = (item: OverviewOutputItem) => {
		const badge = gitKindBadge(item.gitKind);
		const title = item.from ? `${item.from} → ${item.path}` : item.path;
		const content = (
			<>
				{/* eslint-disable-next-line @next/next/no-img-element */}
				<img src={fileIconSrc(item.fileName)} alt="" className={css.artIcon} draggable={false} />
				<span className={css.artName}>{item.fileName}</span>
				{item.dirPath && <span className={css.artDir}>{item.dirPath}</span>}
				{item.counts && (item.counts.add > 0 || item.counts.del > 0) && (
					<span className={css.artCounts}>
						{item.counts.add > 0 && <span className={css.statAdd}>+{item.counts.add}</span>}
						{item.counts.add > 0 && item.counts.del > 0 ? " " : null}
						{item.counts.del > 0 && <span className={css.statDel}>−{item.counts.del}</span>}
					</span>
				)}
				{badge && item.gitKind ? (
					<span className={css.artBadge} data-kind={item.gitKind} data-testid="board-artifact-badge">
						{badge}
					</span>
				) : item.writtenInSession ? (
					<span className={css.artSession} data-testid="board-artifact-session">
						{t("artifactSessionBadge")}
					</span>
				) : null}
			</>
		);
		if (!isItemOpenable(item)) {
			return (
				<div key={item.path} className={css.artRow} data-testid="board-artifact-item" data-static="true" title={title}>
					{content}
				</div>
			);
		}
		return (
			<button
				key={item.path}
				type="button"
				className={css.artRow}
				data-testid="board-artifact-item"
				title={title}
				onClick={() => onOpenItem(item)}
			>
				{content}
			</button>
		);
	};

	const emptyState = (
		<div className={css.empty} data-testid="board-artifacts-empty">
			{t("artifactsEmpty")}
		</div>
	);

	return (
		<BoardSection
			id="artifacts"
			index={shell.index}
			title={t("sectionArtifacts")}
			open={shell.open}
			onToggleOpen={shell.onToggleOpen}
			rollup={rollup}
			rollupDot={rollupDot}
			remainingCount={hasMore ? folded.length : 0}
			moreLabel={t("moreArtifacts")}
			drawerOpen={shell.drawerOpen}
			onToggleDrawer={shell.onToggleDrawer}
			drawerContent={hasMore ? folded.map(renderRow) : undefined}
			dragging={shell.dragging}
			dropPosition={shell.dropPosition}
			onDragStart={shell.onDragStart}
			onDragEnd={shell.onDragEnd}
			onDragOver={shell.onDragOver}
			onDragLeave={shell.onDragLeave}
			onDrop={shell.onDrop}
			gripRef={shell.gripRef}
			onGripKeyDown={shell.onGripKeyDown}
			gripLabel={t("sectionDragHint")}
			toggleLabel={t("sectionToggle", { section: t("sectionArtifacts") })}
			hasFailedLabel={t("sectionHasFailed")}
		>
			{singleLayer ? folded.map(renderRow) : active.length > 0 ? active.map(renderRow) : emptyState}
		</BoardSection>
	);
});
