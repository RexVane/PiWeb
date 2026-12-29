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

const ENDED_ONLY_PREVIEW_LIMIT = 5;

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
 * 智能体活动分区（表达 PiWeb 当前会话的模型工具活动与待答确认；无有效内容时由 BoardPanel 自动隐藏）：
 * - 主区活跃行：待答确认对话框与正在执行的顶层工具调用；
 * - 仅剩已结束工具且数量 ≤ 5 时按最近优先单层展示；超过 5 条时保留最近 3 条在主区、其余折叠进「已结束」抽屉。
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
	const totalEnded = finishedTools.length;
	const singleLayer = activeCount === 0 && totalEnded > 0 && totalEnded <= ENDED_ONLY_PREVIEW_LIMIT;

	const primaryEnded = activeCount === 0 && totalEnded > ENDED_ONLY_PREVIEW_LIMIT ? finishedTools.slice(0, 3) : [];
	const foldedEnded =
		activeCount > 0
			? finishedTools
			: totalEnded > ENDED_ONLY_PREVIEW_LIMIT
				? finishedTools.slice(3)
				: [];

	const hasMore = foldedEnded.length > 0;
	const hasFailure = foldedEnded.some((tool) => tool.isError);

	const rollup = buildAgentsRollup(
		{ attentionCount: attentionDialogs.length, runningCount: runningTools.length, endedCount: totalEnded },
		{ idle: t("rollupIdle"), attention: t("rollupAttention"), running: t("rollupRunning"), ended: t("rollupEnded") },
	);
	const rollupDot =
		attentionDialogs.length > 0 || runningTools.length > 0
			? "live"
			: finishedTools.some((tool) => tool.isError)
				? "danger"
				: totalEnded > 0
					? "green"
					: "muted";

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

	const mainRows =
		activeCount > 0 ? (
			<>
				{attentionDialogs.map(renderAttentionRow)}
				{runningTools.map(renderRunningRow)}
			</>
		) : singleLayer ? (
			finishedTools.map(renderFinishedRow)
		) : primaryEnded.length > 0 ? (
			primaryEnded.map(renderFinishedRow)
		) : (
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
			remainingCount={hasMore ? foldedEnded.length : 0}
			remainingHasFailure={hasFailure}
			moreLabel={t("moreEnded")}
			moreTitle={t("sectionHasFailed")}
			drawerOpen={shell.drawerOpen}
			onToggleDrawer={shell.onToggleDrawer}
			drawerContent={hasMore ? foldedEnded.map(renderFinishedRow) : undefined}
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
			{mainRows}
		</BoardSection>
	);
});
