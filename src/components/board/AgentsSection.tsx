"use client";

import { memo } from "react";
import { IconAlertCircle14, IconCheckOutline14, IconRefreshOutline14 } from "@/components/icons";
import { useBoardT } from "@/i18n-board";
import type { BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { buildAgentsRollup, type FinishedToolSummary } from "@/lib/kettu-board-client";
import { formatElapsedDuration, type DurationFormatLabels, type RunningToolSummary } from "@/lib/session-island";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import { StatusRow } from "./StatusRow";
import css from "./BoardPanel.module.css";

export interface AgentsSectionProps {
	shell: BoardSectionShellProps;
	attentionDialogs: NonNullable<BoardPanelProps["attentionDialogs"]>;
	runningTools: RunningToolSummary[];
	finishedTools: FinishedToolSummary[];
	now: number;
	durationLabels: DurationFormatLabels;
	onFocusAttention?: () => void;
}

/**
 * 智能体分区（适配 PiWeb 单智能体 + 工具调用模型）：
 * - 主区活跃行：待答确认对话框（警告瓷砖 + 待答圆点）与正在执行的顶层工具（旋转图标 + 计时）；
 * - 底部「已结束 · N」抽屉：最近 20 条已结束工具（✓ 成功 / ! 失败，失败带红点）；
 * - 主区为空且只有已结束工具时走单层回退，直接展示历史行。
 */
export const AgentsSection = memo(function AgentsSection({
	shell,
	attentionDialogs,
	runningTools,
	finishedTools,
	now,
	durationLabels,
	onFocusAttention,
}: AgentsSectionProps) {
	const { t } = useBoardT();

	const activeCount = attentionDialogs.length + runningTools.length;
	const foldedCount = finishedTools.length;
	const singleLayer = activeCount === 0 && foldedCount > 0;
	const hasMore = activeCount > 0 && foldedCount > 0;
	const hasFailure = finishedTools.some((tool) => tool.isError);

	const rollup = buildAgentsRollup(
		{ attentionCount: attentionDialogs.length, runningCount: runningTools.length, endedCount: foldedCount },
		{ idle: t("rollupIdle"), attention: t("rollupAttention"), running: t("rollupRunning"), ended: t("rollupEnded") },
	);
	const rollupDot = attentionDialogs.length > 0 || runningTools.length > 0 ? "live" : hasFailure ? "danger" : foldedCount > 0 ? "green" : null;

	const renderAttentionRow = (dialog: NonNullable<BoardPanelProps["attentionDialogs"]>[number]) => (
		<StatusRow
			key={`attention-${dialog.id}`}
			testId="board-agent-attention"
			icon={<IconAlertCircle14 size={13} />}
			iconTone="warn"
			badgeDot
			title={dialog.title || t("statusAttention")}
			metric={typeof dialog.ts === "number" ? formatElapsedDuration(now - dialog.ts, durationLabels) : undefined}
			label={t("statusAttention")}
			labelTone="warn"
			subtitle={<span className={css.subtitleText}>{dialog.message || t("waitingConfirm")}</span>}
			onClick={onFocusAttention ? () => onFocusAttention() : undefined}
			clickLabel={dialog.title || t("statusAttention")}
		/>
	);

	const renderRunningRow = (tool: RunningToolSummary) => (
		<StatusRow
			key={`tool-${tool.id}`}
			testId="board-agent-running"
			icon={<IconRefreshOutline14 size={13} />}
			iconTone="info"
			spin
			title={tool.name}
			metric={typeof tool.startedAt === "number" ? formatElapsedDuration(now - tool.startedAt, durationLabels) : undefined}
			label={t("statusRunning")}
			labelTone="info"
			subtitle={
				tool.detail ? (
					<span className={`${css.subtitleText} ${css.subtitleMono}`} title={tool.detail}>
						{tool.detail}
					</span>
				) : undefined
			}
		/>
	);

	const renderFinishedRow = (tool: FinishedToolSummary) => (
		<StatusRow
			key={`finished-${tool.id}`}
			testId="board-agent-ended-item"
			icon={tool.isError ? <IconAlertCircle14 size={12} /> : <IconCheckOutline14 size={12} />}
			iconTone={tool.isError ? "danger" : "success"}
			title={tool.name}
			metric={typeof tool.durationMs === "number" ? formatElapsedDuration(tool.durationMs, durationLabels) : undefined}
			label={tool.isError ? t("statusFailed") : t("statusDone")}
			labelTone={tool.isError ? "danger" : "neutral"}
			subtitle={
				tool.detail ? (
					<span className={`${css.subtitleText} ${css.subtitleMono}`} title={tool.detail}>
						{tool.detail}
					</span>
				) : undefined
			}
		/>
	);

	const activeRows = (
		<>
			{attentionDialogs.map(renderAttentionRow)}
			{runningTools.map(renderRunningRow)}
		</>
	);
	const emptyState = (
		<div className={css.empty} data-testid="board-agents-empty">
			{t("agentsEmpty")}
		</div>
	);

	return (
		<BoardSection
			id="agents"
			index={shell.index}
			title={t("sectionAgents")}
			open={shell.open}
			onToggleOpen={shell.onToggleOpen}
			rollup={rollup}
			rollupDot={rollupDot}
			remainingCount={hasMore ? foldedCount : 0}
			remainingHasFailure={hasFailure}
			moreLabel={t("moreEnded")}
			moreTitle={t("sectionHasFailed")}
			drawerOpen={shell.drawerOpen}
			onToggleDrawer={shell.onToggleDrawer}
			drawerContent={hasMore ? finishedTools.map(renderFinishedRow) : undefined}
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
			toggleLabel={t("sectionToggle", { section: t("sectionAgents") })}
			hasFailedLabel={t("sectionHasFailed")}
		>
			{singleLayer ? finishedTools.map(renderFinishedRow) : activeCount > 0 ? activeRows : emptyState}
		</BoardSection>
	);
});
