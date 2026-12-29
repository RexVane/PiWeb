"use client";

import { memo, useCallback, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { ContextMeter } from "@/components/ContextMeter";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronDown14,
	IconCloseOutline14,
	IconCopyOutline16,
	IconFolderClose16,
	IconPanelRightOutline16,
	IconRefreshOutline14,
} from "@/components/icons";
import { IconFloatPanel16, IconFolderDashed16 } from "@/components/icons-kettu";
import { useBoardT } from "@/i18n-board";
import { copyText } from "@/lib/clipboard";
import type { BoardGitSummary, BoardPanelProps, BoardPlacement } from "@/lib/contracts/kettu-refresh";
import { basenameOfPath, formatTokenCount, shortenDisplayPath } from "@/lib/kettu-board-client";
import css from "./BoardPanel.module.css";

type ContextMeterSource = ComponentProps<typeof ContextMeter>["source"];

export interface ProjectCardProps {
	cwd: string;
	workspaceName: string;
	hasWorkspace: boolean;
	git: BoardGitSummary;
	contextUsage?: BoardPanelProps["contextUsage"];
	contextModel?: BoardPanelProps["contextModel"];
	contextSource?: BoardPanelProps["contextSource"];
	onOpenDrawerSection?: BoardPanelProps["onOpenDrawerSection"];
	onOpenTerminal?: BoardPanelProps["onOpenTerminal"];
	onOpenGitPane?: BoardPanelProps["onOpenGitPane"];
	placement?: BoardPlacement;
	orderCustomized?: boolean;
	onTogglePlacement?: () => void;
	onCloseBoard?: () => void;
	onResetOrder?: () => void;
}

/**
 * 顶部独立项目卡片（收起态约 110px）：
 * - 首行：小蓝底项目文件夹图标 + 项目名 + 真实上下文百分比小胶囊内嵌进度条（无数据不编）+ 最右向下展开箭头；
 * - 第二行：两个紧凑弱底徽章（「本机 · 主工作区」与 分支图标 + 分支名）；
 * - 第三行：等宽路径（不重复显示 Git 净状态或 ↑0 ↓0）；
 * - 展开详情：完整路径复制、工作区、Git 状态、上下文详情、快捷入口，以及看板停靠/悬浮、重置顺序、收起看板控制。
 */
export const ProjectCard = memo(function ProjectCard({
	cwd,
	workspaceName,
	hasWorkspace,
	git,
	contextUsage,
	contextModel,
	contextSource,
	onOpenDrawerSection,
	onOpenTerminal,
	onOpenGitPane,
	placement = "side",
	orderCustomized = false,
	onTogglePlacement,
	onCloseBoard,
	onResetOrder,
}: ProjectCardProps) {
	const { t } = useBoardT();
	const detailsId = useId();
	const [expanded, setExpanded] = useState(false);
	const [copied, setCopied] = useState(false);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
		};
	}, []);

	const copyPath = useCallback(() => {
		if (!hasWorkspace || !cwd) return;
		void copyText(cwd).then((ok) => {
			if (!ok) return;
			setCopied(true);
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
			copyTimerRef.current = setTimeout(() => setCopied(false), 1600);
		});
	}, [cwd, hasWorkspace]);

	const projectName = hasWorkspace ? workspaceName.trim() || basenameOfPath(cwd) : t("noProject");
	const capsuleText = hasWorkspace ? `${t("localMachine")} · ${t("mainWorkspace")}` : t("localMachine");
	const shortPath = hasWorkspace ? shortenDisplayPath(cwd) : t("noWorkspaceNote");
	const branchName = git.isRepo ? git.branch ?? (git.detached ? t("detachedHead") : null) : null;
	const showAheadBehind = git.isRepo && (git.ahead > 0 || git.behind > 0);

	const percent =
		contextUsage && typeof contextUsage.percent === "number" && Number.isFinite(contextUsage.percent)
			? contextUsage.percent
			: null;
	const hasMeter = Boolean(contextUsage && contextUsage.contextWindow > 0 && percent !== null);
	const pctClamped = percent !== null ? Math.max(0, Math.min(100, percent)) : 0;
	const pctRounded = Math.round(pctClamped);
	const ctxTone = pctRounded > 95 ? "danger" : pctRounded > 85 ? "warn" : "normal";
	const ctxTitle = hasMeter
		? `${t("rowContext")} ${pctRounded}% · ${formatTokenCount(contextUsage?.tokens)} / ${formatTokenCount(contextUsage?.contextWindow)}`
		: t("contextUnavailable");

	const canOpenGit = Boolean(onOpenGitPane || onOpenDrawerSection);
	const canOpenTerminal = Boolean(onOpenTerminal || onOpenDrawerSection);

	const openGit = useCallback(() => {
		if (onOpenGitPane) onOpenGitPane("changes");
		else onOpenDrawerSection?.("project");
	}, [onOpenDrawerSection, onOpenGitPane]);

	const openTerminal = useCallback(() => {
		if (onOpenTerminal) onOpenTerminal();
		else onOpenDrawerSection?.("terminal");
	}, [onOpenDrawerSection, onOpenTerminal]);

	const toggle = useCallback(() => setExpanded((value) => !value), []);
	const placementLabel = placement === "floating" ? t("dockToSide") : t("floatBoard");

	return (
		<div className={`${css.card} ${css.projectCard}`} data-testid="board-project-card" data-card="true">
			<div className={css.projectSummary}>
				<div className={css.projectRow1}>
					<div className={css.projectTitleGroup}>
						<span className={css.projectTile} data-empty={!hasWorkspace ? "true" : undefined} aria-hidden="true">
							{hasWorkspace ? <IconFolderClose16 size={14} /> : <IconFolderDashed16 size={14} />}
						</span>
						<span
							className={hasWorkspace ? css.projectName : `${css.projectName} ${css.projectNameEmpty}`}
							title={hasWorkspace ? projectName : t("noProject")}
							data-testid="board-project-name"
						>
							{projectName}
						</span>
					</div>

					<div className={css.projectSide}>
						{hasMeter && contextUsage && (
							<div className={css.ctxPill} title={ctxTitle} data-testid="board-project-context">
								<span className={css.ctxTrack} aria-hidden="true">
									<span
										className={css.ctxFill}
										data-tone={ctxTone}
										style={{ width: `${pctClamped > 0 ? Math.max(4, pctClamped) : 0}%` }}
									/>
								</span>
								<span className={pctRounded > 85 ? `${css.ctxPct} ${css.ctxPctWarn}` : css.ctxPct}>{pctRounded}%</span>
								<div className={css.ctxMeterOverlay}>
									<ContextMeter
										percent={percent}
										tokens={contextUsage.tokens ?? null}
										contextWindow={contextUsage.contextWindow}
										model={contextModel ?? null}
										source={contextSource as ContextMeterSource}
									/>
								</div>
							</div>
						)}
						<button
							type="button"
							className={css.projectToggle}
							data-testid="board-project-toggle"
							aria-expanded={expanded}
							aria-controls={detailsId}
							aria-label={expanded ? t("projectToggleCollapse") : t("projectToggleExpand")}
							title={expanded ? t("projectToggleCollapse") : t("projectToggleExpand")}
							onClick={toggle}
						>
							<IconChevronDown14 size={14} className={css.projectChevron} data-open={expanded ? "true" : "false"} aria-hidden="true" />
						</button>
					</div>
				</div>

				<div className={css.projectRow2}>
					<span className={css.metaBadge} data-testid="board-project-capsule" title={capsuleText}>
						<span className={css.metaBadgeText}>{capsuleText}</span>
					</span>
					{hasWorkspace && git.isRepo && branchName && (
						<span className={`${css.metaBadge} ${css.metaBadgeMono}`} data-testid="board-project-branch" title={branchName}>
							<IconBranchOutline16 size={11} aria-hidden="true" />
							<span className={css.metaBadgeText}>{branchName}</span>
						</span>
					)}
				</div>

				<div className={css.projectPath} title={hasWorkspace ? cwd : undefined} data-testid="board-project-path">
					{shortPath}
				</div>
			</div>

			<div
				id={detailsId}
				className={css.collapseWrap}
				data-open={expanded ? "true" : "false"}
				data-testid="board-project-details"
				inert={!expanded}
				aria-hidden={!expanded}
			>
				<div className={css.collapseInner}>
					<div className={css.projectDetails}>
						<div className={css.detailRow}>
							<span className={css.detailLabel}>{t("rowFullPath")}</span>
							<span className={css.detailValueRow} style={{ flex: 1, minWidth: 0 }}>
								<span className={`${css.detailValue} ${css.detailMono}`} data-testid="board-project-fullpath">
									{hasWorkspace ? cwd : "—"}
								</span>
								{hasWorkspace && (
									<button
										type="button"
										className={css.copyBtn}
										data-testid="board-project-copy-inline"
										title={copied ? t("copied") : t("copyPath")}
										aria-label={copied ? t("copied") : t("copyPath")}
										onClick={copyPath}
									>
										{copied ? <IconCheckOutline14 size={11} aria-hidden="true" /> : <IconCopyOutline16 size={12} aria-hidden="true" />}
										<span>{copied ? t("copied") : t("copy")}</span>
									</button>
								)}
							</span>
						</div>
						<div className={css.detailRow}>
							<span className={css.detailLabel}>{t("rowWorkspace")}</span>
							<span className={css.detailValue} data-testid="board-project-workspace-detail">
								{capsuleText}
							</span>
						</div>
						<div className={css.detailRow}>
							<span className={css.detailLabel}>{t("rowGitStatus")}</span>
							<span className={css.detailValue} data-testid="board-project-git-detail">
								{!hasWorkspace ? (
									"—"
								) : !git.isRepo ? (
									<span className={css.detailMuted}>{t("notGitRepo")}</span>
								) : (
									<>
										<span className={css.detailMono}>{branchName ?? "—"}</span>
										{showAheadBehind && (
											<span>
												{git.ahead > 0 ? ` ↑${git.ahead}` : ""}
												{git.behind > 0 ? ` ↓${git.behind}` : ""}
											</span>
										)}
										<span>
											{" · "}
											{git.changesCount > 0 ? t("uncommittedCount", { n: git.changesCount }) : t("workspaceClean")}
										</span>
									</>
								)}
							</span>
						</div>
						<div className={css.detailRow}>
							<span className={css.detailLabel}>{t("rowContext")}</span>
							<span className={css.detailValue} data-testid="board-project-context-detail">
								{hasMeter && contextUsage ? (
									<span className={pctRounded > 85 ? css.detailWarn : undefined}>
										{pctRounded}% · {formatTokenCount(contextUsage.tokens)} / {formatTokenCount(contextUsage.contextWindow)}
									</span>
								) : (
									<span className={css.detailMuted}>{t("contextUnavailable")}</span>
								)}
							</span>
						</div>

						{(canOpenGit || canOpenTerminal || hasWorkspace) && (
							<div className={css.quickRow}>
								{canOpenGit && (
									<button type="button" className={css.quickBtn} data-testid="board-project-open-git" onClick={openGit}>
										{t("openGit")}
									</button>
								)}
								{canOpenTerminal && (
									<button type="button" className={css.quickBtn} data-testid="board-project-open-terminal" onClick={openTerminal}>
										{t("openTerminal")}
									</button>
								)}
								{hasWorkspace && (
									<button type="button" className={css.quickBtn} data-testid="board-project-copy" onClick={copyPath}>
										{copied ? t("copied") : t("copyPath")}
									</button>
								)}
							</div>
						)}

						{(onTogglePlacement || onCloseBoard || (orderCustomized && onResetOrder)) && (
							<div className={css.boardControlsRow} data-testid="board-project-controls">
								{onTogglePlacement && (
									<button
										type="button"
										className={css.quickBtn}
										data-testid="board-placement-toggle"
										title={placementLabel}
										aria-label={placementLabel}
										onClick={onTogglePlacement}
									>
										{placement === "floating" ? (
											<IconPanelRightOutline16 size={13} aria-hidden="true" />
										) : (
											<IconFloatPanel16 size={13} aria-hidden="true" />
										)}
										<span>{placementLabel}</span>
									</button>
								)}
								{orderCustomized && onResetOrder && (
									<button
										type="button"
										className={css.quickBtn}
										data-testid="board-reset-order"
										title={t("resetOrder")}
										aria-label={t("resetOrder")}
										onClick={onResetOrder}
									>
										<IconRefreshOutline14 size={12} aria-hidden="true" />
										<span>{t("resetOrder")}</span>
									</button>
								)}
								{onCloseBoard && (
									<button
										type="button"
										className={css.quickBtn}
										data-testid="board-close"
										title={t("closeBoard")}
										aria-label={t("closeBoard")}
										onClick={onCloseBoard}
									>
										<IconCloseOutline14 size={12} aria-hidden="true" />
										<span>{t("closeBoard")}</span>
									</button>
								)}
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
});
