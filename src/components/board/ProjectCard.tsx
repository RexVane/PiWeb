"use client";

import { memo, useCallback, useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { ContextMeter } from "@/components/ContextMeter";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconCopyOutline16,
	IconFolderClose16,
	IconGitOutline16,
} from "@/components/icons";
import { IconChevronRightOutline12, IconFolderDashed16 } from "@/components/icons-kettu";
import type { BoardGitSummary, BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { copyText } from "@/lib/clipboard";
import { basenameOfPath, formatTokenCount, shortenDisplayPath } from "@/lib/kettu-board-client";
import { useBoardT } from "@/i18n-board";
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
	/** 悬浮模式使用独立卡片外观。 */
	card?: boolean;
}

/**
 * 顶部固定项目卡片：
 * - 收起时两行（项目图标 + 项目名 + 胶囊标签 + 分支胶囊 + 右侧上下文圆环 + 箭头 / 缩短路径 + Git 统计）；
 * - 点击原地展开详情抽屉（完整路径可复制、工作区、Git 状态、上下文，底部快捷按钮）；
 * - 无项目（cwd 为空或 __no_workspace__）时同样正常渲染，只是隐藏 Git 信息。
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
	card = false,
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
	const showAheadBehind = git.isRepo && (Boolean(git.upstream) || git.ahead > 0 || git.behind > 0);

	const percent = contextUsage && typeof contextUsage.percent === "number" ? contextUsage.percent : null;
	const hasMeter = Boolean(contextUsage && contextUsage.contextWindow > 0 && percent !== null);
	const pctRounded = percent !== null ? Math.round(percent) : 0;
	const ctxTitle = hasMeter
		? `${t("rowContext")} ${pctRounded}% · ${formatTokenCount(contextUsage?.tokens)} / ${formatTokenCount(contextUsage?.contextWindow)}`
		: t("contextUnavailable");

	const canOpenGit = Boolean(onOpenGitPane || onOpenDrawerSection);
	const canOpenTerminal = Boolean(onOpenTerminal || onOpenDrawerSection);

	const openGit = useCallback(() => {
		if (onOpenGitPane) onOpenGitPane();
		else onOpenDrawerSection?.("project");
	}, [onOpenDrawerSection, onOpenGitPane]);

	const openTerminal = useCallback(() => {
		if (onOpenTerminal) onOpenTerminal();
		else onOpenDrawerSection?.("terminal");
	}, [onOpenDrawerSection, onOpenTerminal]);

	const toggle = useCallback(() => setExpanded((value) => !value), []);

	return (
		<div className={css.projectCard} data-testid="board-project-card" data-card={card ? "true" : undefined}>
			<div className={css.projectHead}>
				<button
					type="button"
					className={css.projectToggle}
					data-testid="board-project-toggle"
					aria-expanded={expanded}
					aria-controls={detailsId}
					aria-label={expanded ? t("projectToggleCollapse") : t("projectToggleExpand")}
					onClick={toggle}
				>
					<span className={css.projectRow1} style={{ paddingRight: hasMeter ? 82 : 26 }}>
						<span className={css.projectIcon} aria-hidden="true">
							{git.isRepo ? (
								<IconGitOutline16 size={14} />
							) : hasWorkspace ? (
								<IconFolderClose16 size={14} />
							) : (
								<IconFolderDashed16 size={14} />
							)}
						</span>
						<span
							className={hasWorkspace ? css.projectName : `${css.projectName} ${css.projectNameEmpty}`}
							title={hasWorkspace ? projectName : t("noProject")}
							data-testid="board-project-name"
						>
							{projectName}
						</span>
						<span className={css.capsule} data-testid="board-project-capsule" title={capsuleText}>
							{capsuleText}
						</span>
						{git.isRepo && branchName && (
							<span className={css.branchPill} data-testid="board-project-branch" title={branchName}>
								<IconBranchOutline16 size={10} aria-hidden="true" />
								<span className={css.branchName}>{branchName}</span>
							</span>
						)}
					</span>
					<span className={css.projectRow2}>
						<span className={css.projectPath} title={hasWorkspace ? cwd : undefined} data-testid="board-project-path">
							{shortPath}
						</span>
						{git.isRepo && (
							<span className={css.projectStats} data-testid="board-project-stats">
								{git.statusError ? null : git.changesCount > 0 ? (
									<>
										{git.insertions > 0 && <span className={css.statAdd}>+{git.insertions}</span>}
										{git.deletions > 0 && <span className={css.statDel}>−{git.deletions}</span>}
										<span>{t("changesCount", { n: git.changesCount })}</span>
									</>
								) : (
									<span className={css.projectStatsClean}>{t("workspaceClean")}</span>
								)}
								{showAheadBehind && (
									<>
										<span className={css.statAhead}>↑{git.ahead}</span>
										<span className={css.statBehind}>↓{git.behind}</span>
									</>
								)}
							</span>
						)}
					</span>
				</button>
				<div className={css.projectSide}>
					{hasMeter && contextUsage && (
						<div className={css.projectCtx} title={ctxTitle} data-testid="board-project-context">
							<div className={css.ctxPill}>
								<ContextMeter
									percent={percent}
									tokens={contextUsage.tokens ?? null}
									contextWindow={contextUsage.contextWindow}
									model={contextModel ?? null}
									source={contextSource as ContextMeterSource}
								/>
								<span className={pctRounded > 85 ? `${css.ctxPct} ${css.ctxPctWarn}` : css.ctxPct}>{pctRounded}%</span>
							</div>
						</div>
					)}
					<span className={css.projectChevron} data-open={expanded ? "true" : "false"} aria-hidden="true">
						<IconChevronRightOutline12 size={12} />
					</span>
				</div>
			</div>

			{expanded && (
				<div id={detailsId} className={css.projectDetails} data-testid="board-project-details">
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
									{showAheadBehind && <span> ↑{git.ahead} ↓{git.behind}</span>}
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
				</div>
			)}
		</div>
	);
});
