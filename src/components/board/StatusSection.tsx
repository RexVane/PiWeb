"use client";

import { memo, useMemo, type ReactNode } from "react";
import { IconIssueGit16, IconPRGit16 } from "@/components/icons-kettu";
import { useBoardT } from "@/i18n-board";
import type { BoardStatusItem } from "@/lib/contracts/kettu-refresh";
import {
	buildStatusRollup,
	formatRelativeAgo,
	statusItemIconTone,
	statusItemLabelTone,
} from "@/lib/kettu-board-client";
import type { CompactStatusPartitionResult } from "./board-helpers";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import { BranchPair, DotSep, StatusRow, TagPill } from "./StatusRow";
import css from "./BoardPanel.module.css";

export interface StatusSectionProps {
	shell: BoardSectionShellProps;
	items: BoardStatusItem[];
	partition: CompactStatusPartitionResult;
	/** 后端返回的错误信息（仅放在 title 提示里，不显示报错红字）。 */
	error?: string;
	now: number;
}

/**
 * 状态分区（GitHub PR / Issue，无内容时由 BoardPanel 自动隐藏）：
 * - 当前分支 PR 与活跃 PR / 近期 Issue 优先展示在主区（最多 3 条）；
 * - 久未更新且无活跃 PR 的旧 Issue 自动收起整张卡片并紧凑限制预览数，避免撑满看板；
 * - 溢出项与已归档项收进次级折叠抽屉。
 */
export const StatusSection = memo(function StatusSection({ shell, items, partition, error, now }: StatusSectionProps) {
	const { t } = useBoardT();
	const { active, folded, singleLayer, hasMore, hasOpenFolded } = partition;

	const rollup = buildStatusRollup(items, { none: t("rollupStatusNone"), open: t("rollupStatusOpen"), settled: t("rollupStatusSettled") });
	const rollupDot = items.length === 0 ? "muted" : active.length > 0 ? "live" : "green";

	const agoLabels = useMemo(
		() => ({ justNow: t("justNow"), minutesAgo: t("minutesAgo"), hoursAgo: t("hoursAgo"), daysAgo: t("daysAgo") }),
		[t],
	);

	const renderItem = (item: BoardStatusItem) => {
		const isPull = item.kind === "pull";
		const ago = formatRelativeAgo(item.updatedAt, now, agoLabels);
		let subtitle: ReactNode;
		if (isPull) {
			const hasBranches = Boolean(item.head && item.base);
			subtitle = (
				<>
					{hasBranches && <BranchPair head={item.head!} base={item.base!} />}
					{hasBranches && ago && <DotSep />}
					{ago && <span className={css.subtitleText}>{ago}</span>}
				</>
			);
		} else {
			const labels = (item.labels ?? []).filter((label) => Boolean(label && label.trim())).slice(0, 2);
			const comments = typeof item.comments === "number" && item.comments > 0 ? item.comments : 0;
			subtitle = (
				<>
					{labels.map((label) => (
						<TagPill key={label}>{label}</TagPill>
					))}
					{labels.length > 0 && (comments > 0 || ago) && <DotSep />}
					{comments > 0 && <span className={css.subtitleText}>{t("commentsCount", { n: comments })}</span>}
					{comments > 0 && ago && <DotSep />}
					{ago && <span className={css.subtitleText}>{ago}</span>}
				</>
			);
		}
		return (
			<StatusRow
				key={item.key}
				testId={singleLayer ? "board-status-single-item" : active.includes(item) ? "board-status-item" : "board-status-folded-item"}
				icon={isPull ? <IconPRGit16 size={13} /> : <IconIssueGit16 size={13} />}
				iconTone={statusItemIconTone(item)}
				title={item.title}
				subinfo={`#${item.number}`}
				label={item.stateLabel}
				labelTone={statusItemLabelTone(item)}
				subtitle={subtitle}
				onClick={item.url ? () => window.open(item.url, "_blank", "noopener,noreferrer") : undefined}
				clickLabel={item.title}
			/>
		);
	};

	const emptyState = (
		<div className={css.empty} data-testid="board-status-empty" title={error || undefined}>
			{t("statusEmpty")}
		</div>
	);

	return (
		<BoardSection
			id="status"
			index={shell.index}
			title={t("sectionStatus")}
			open={shell.open}
			onToggleOpen={shell.onToggleOpen}
			rollup={rollup}
			rollupDot={rollupDot}
			remainingCount={hasMore ? folded.length : 0}
			moreLabel={hasOpenFolded ? t("moreStatusItems") : t("moreArchived")}
			drawerOpen={shell.drawerOpen}
			onToggleDrawer={shell.onToggleDrawer}
			drawerContent={hasMore ? folded.map(renderItem) : undefined}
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
			toggleLabel={t("sectionToggle", { section: t("sectionStatus") })}
			hasFailedLabel={t("sectionHasFailed")}
		>
			{singleLayer ? folded.map(renderItem) : active.length > 0 ? active.map(renderItem) : emptyState}
		</BoardSection>
	);
});
