"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconBranchOutline16, IconRefreshOutline14 } from "@/components/icons";
import { IconPRGit16 } from "@/components/icons-kettu";
import { useI18n } from "@/i18n";
import { useBoardT } from "@/i18n-board";
import type { BoardGitSummary, BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { diffModeForGitFile, runBoardGitAction } from "@/lib/kettu-board-client";
import type { OverviewGitFile } from "@/lib/overview-data";
import { deriveGitCardEligibility, type BoardGitPaneTab, type ExtendedGitInfo } from "./board-helpers";
import { IconArrowDown14, IconArrowUp14, IconDiffFile14, IconHistoryClock14 } from "./BoardIcons";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import css from "./BoardPanel.module.css";

export interface GitSectionProps {
	shell: BoardSectionShellProps;
	cwd: string;
	hasWorkspace: boolean;
	git: BoardGitSummary;
	gitInfo: ExtendedGitInfo | null;
	boardGithubRepo?: string | null;
	gitFiles: OverviewGitFile[];
	loading: boolean;
	error: string;
	onManualRefresh: () => void;
	onRefresh: () => void;
	onOpenGitDiff?: BoardPanelProps["onOpenGitDiff"];
	onOpenDrawerSection?: BoardPanelProps["onOpenDrawerSection"];
	onOpenGitPane?: BoardPanelProps["onOpenGitPane"];
}

interface GitActionNote {
	tone: "ok" | "error";
	text: string;
}

/**
 * 卡片 2 — Git 卡片（展开态约 201px）：
 * - 左上 `Git ⌄`，右上刷新按钮 + 「提交记录」图标文字链接（点开 history）；
 * - 中段：小绿底分支图标 + 等宽加粗分支名 + 真实工作区标签（非 detached 时显示「主工作区」），
 *   第二行灰色「工作区干净」或未提交增删统计，远端信息收敛到 title 提示，零值不展示；
 * - 下半部分 2×2 满宽按钮（高度 35px，间距 8px）：更新 / 推送（或发布分支）、创建 PR / Diff。
 *   只读展示态绝不自动发写操作；启用态细边描边，禁用态低对比实底。
 */
export const GitSection = memo(function GitSection({
	shell,
	cwd,
	hasWorkspace,
	git,
	gitInfo,
	boardGithubRepo,
	gitFiles,
	loading,
	error,
	onManualRefresh,
	onRefresh,
	onOpenGitDiff,
	onOpenDrawerSection,
	onOpenGitPane,
}: GitSectionProps) {
	const { t } = useBoardT();
	const { t: baseT } = useI18n();
	const [busy, setBusy] = useState<"pull" | "push" | null>(null);
	const [note, setNote] = useState<GitActionNote | null>(null);
	const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const aliveRef = useRef(true);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
			if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
		};
	}, []);

	useEffect(() => {
		setBusy(null);
		setNote(null);
		if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
	}, [cwd]);

	const showNote = useCallback((next: GitActionNote) => {
		setNote(next);
		if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
		noteTimerRef.current = setTimeout(() => {
			if (aliveRef.current) setNote(null);
		}, 4000);
	}, []);

	const runAction = useCallback(
		async (action: "pull" | "push") => {
			if (busy || !cwd) return;
			setBusy(action);
			setNote(null);
			const result = await runBoardGitAction(cwd, action);
			if (!aliveRef.current) return;
			setBusy(null);
			if (result.ok) {
				showNote({ tone: "ok", text: action === "pull" ? t("pullDone") : t("pushDone") });
				onRefresh();
			} else {
				showNote({ tone: "error", text: result.error || t("actionFailed") });
			}
		},
		[busy, cwd, onRefresh, showNote, t],
	);

	const firstChange = gitFiles[0];
	const conflicts = gitFiles.filter((file) => file.kind === "conflict").length;
	const branchName = git.branch ?? (git.detached ? t("detachedHead") : "—");
	const hasAheadBehind = git.ahead > 0 || git.behind > 0;

	const canOpenGitPanel = Boolean(onOpenGitPane || onOpenDrawerSection);
	const openGitPaneTab = useCallback(
		(tab: BoardGitPaneTab) => {
			if (onOpenGitPane) onOpenGitPane(tab);
			else onOpenDrawerSection?.("project");
		},
		[onOpenDrawerSection, onOpenGitPane],
	);

	const openDiff = useCallback(() => {
		if (firstChange && onOpenGitDiff) {
			const mode = diffModeForGitFile(firstChange);
			onOpenGitDiff({
				path: firstChange.path,
				...(firstChange.from ? { from: firstChange.from } : {}),
				mode,
				label: mode === "staged" ? baseT.gitStagedDiff : mode === "untracked" ? baseT.gitUntracked : baseT.gitWorktreeDiff,
			});
			return;
		}
		if (canOpenGitPanel) openGitPaneTab("changes");
	}, [baseT.gitStagedDiff, baseT.gitUntracked, baseT.gitWorktreeDiff, canOpenGitPanel, firstChange, onOpenGitDiff, openGitPaneTab]);

	const eligibility = useMemo(
		() => deriveGitCardEligibility({ git, gitInfo, boardGithubRepo }),
		[git, gitInfo, boardGithubRepo],
	);

	const remoteParts: string[] = [];
	if (git.upstream) remoteParts.push(git.upstream);
	else remoteParts.push(t("noUpstream"));
	if (git.ahead > 0) remoteParts.push(`↑${git.ahead}`);
	if (git.behind > 0) remoteParts.push(`↓${git.behind}`);
	const remoteTitle = remoteParts.join(" · ");

	const rollup = !hasWorkspace || !git.isRepo
		? t("rollupGitNoRepo")
		: git.changesCount > 0
			? t("rollupGitChanges", { n: git.changesCount })
			: t("rollupGitClean");
	const rollupDot = !hasWorkspace || !git.isRepo ? "muted" : git.changesCount > 0 ? "live" : "green";
	const errorText = error || git.statusError || "";

	const headerAction = hasWorkspace ? (
		<>
			<button
				type="button"
				className={css.headerIconBtn}
				title={t("refresh")}
				aria-label={t("refresh")}
				data-testid="board-refresh"
				onClick={onManualRefresh}
			>
				<IconRefreshOutline14 size={13} className={loading ? "piweb-spin" : undefined} aria-hidden="true" />
			</button>
			{git.isRepo && canOpenGitPanel && (
				<button
					type="button"
					className={css.headerLinkBtn}
					title={t("historyAction")}
					aria-label={t("historyAction")}
					data-testid="board-git-history"
					onClick={() => openGitPaneTab("history")}
				>
					<IconHistoryClock14 size={13} aria-hidden="true" />
					<span>{t("historyAction")}</span>
				</button>
			)}
		</>
	) : undefined;

	const pullDisabled = busy !== null || !eligibility.canPull;
	const pullTitle = eligibility.canPull
		? git.behind > 0
			? `${t("pullAction")} · ↓${git.behind} (${git.upstream})`
			: `${t("pullAction")} (${git.upstream})`
		: git.detached
			? t("detachedHead")
			: t("pullNeedsUpstream");

	const pushLabel = busy === "push" ? t("pushBusy") : eligibility.hasUpstream ? t("pushAction") : t("publishBranch");
	const pushDisabled = busy !== null || !eligibility.canPush;
	const pushTitle = git.detached
		? t("detachedHead")
		: eligibility.hasUpstream
			? eligibility.canPush
				? `${t("pushAction")} · ↑${git.ahead} (${git.upstream})`
				: t("pushUpToDate")
			: eligibility.publishNeedsCommit
				? t("publishNeedsCommit")
				: t("publishBranch");

	const prDisabled = busy !== null || !canOpenGitPanel || !eligibility.canCreatePr;
	const prTitle =
		eligibility.createPrDisableReason === "defaultBranch"
			? t("createPrDefaultBranch")
			: eligibility.createPrDisableReason === "detached"
				? t("createPrDetached")
				: eligibility.createPrDisableReason === "notGithub"
					? t("createPrNotGithub")
					: t("createPrAction");

	// 有本地文件改动时用 Diff 查看器或切到 changes；工作区干净时，仅当外部具备 onOpenGitPane 能力才启用并进 changes。
	const diffEnabled = busy === null && (firstChange ? Boolean(onOpenGitDiff || canOpenGitPanel) : Boolean(onOpenGitPane));
	const diffTitle = firstChange
		? `${t("diffAction")}: ${firstChange.path}`
		: onOpenGitPane
			? t("diffOpenChanges")
			: t("workspaceClean");

	return (
		<BoardSection
			id="git"
			index={shell.index}
			title={t("sectionGit")}
			open={shell.open}
			onToggleOpen={shell.onToggleOpen}
			rollup={rollup}
			rollupDot={rollupDot}
			rollupWarn={git.isRepo && git.changesCount > 0}
			headerAction={headerAction}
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
			toggleLabel={t("sectionToggle", { section: t("sectionGit") })}
			hasFailedLabel={t("sectionHasFailed")}
		>
			{!hasWorkspace ? (
				<div className={css.empty} data-testid="board-git-empty">
					{t("noWorkspaceNote")}
				</div>
			) : !git.isRepo ? (
				<>
					{loading ? (
						<div className={css.empty} data-testid="board-git-loading">
							{t("gitLoading")}
						</div>
					) : (
						<div className={css.empty} data-testid="board-git-empty">
							{t("gitNotRepo")}
						</div>
					)}
					{errorText && (
						<div className={css.gitWarn} role="status" title={errorText} data-testid="board-git-error">
							{t("gitStatusUnknown")}
						</div>
					)}
				</>
			) : (
				<>
					<div className={css.gitBranchWrap} data-clickable={canOpenGitPanel ? "true" : undefined} title={remoteTitle}>
						{canOpenGitPanel && (
							<button
								type="button"
								className={css.rowHit}
								data-testid="board-git-branch-hit"
								aria-label={`${t("openGit")}: ${branchName}`}
								title={`${t("openGit")}: ${branchName} (${remoteTitle})`}
								onClick={() => openGitPaneTab("changes")}
							/>
						)}
						<span className={css.gitBranchTile} aria-hidden="true">
							<IconBranchOutline16 size={13} />
						</span>
						<div className={css.gitBranchInfo}>
							<div className={css.gitBranchLine} data-testid="board-git-branch">
								<span className={css.gitBranchName}>{branchName}</span>
								<span className={css.gitWorkspaceTag} data-testid="board-git-workspace-tag">
									{git.detached ? t("detachedHead") : t("mainWorkspace")}
								</span>
							</div>
							<div className={css.gitStats} data-testid="board-git-stats">
								{git.statusError ? null : git.changesCount > 0 ? (
									<>
										<span className={css.gitStatsText}>{t("changesCount", { n: git.changesCount })}</span>
										{(git.insertions > 0 || git.deletions > 0) && (
											<span className={css.gitCounts}>
												{git.insertions > 0 && <span className={css.statAdd}>+{git.insertions}</span>}
												{git.deletions > 0 && <span className={css.statDel}>−{git.deletions}</span>}
											</span>
										)}
										{conflicts > 0 && <span className={css.gitConflict}>{t("conflictsCount", { n: conflicts })}</span>}
									</>
								) : (
									<span className={css.gitStatsClean}>{t("workspaceClean")}</span>
								)}
								{hasAheadBehind && (
									<>
										{!git.statusError && <span className={css.gitStatsDot} aria-hidden="true">·</span>}
										<span className={css.gitAheadBehind} data-testid="board-git-aheadbehind">
											{git.ahead > 0 ? `↑${git.ahead}` : null}
											{git.ahead > 0 && git.behind > 0 ? " " : null}
											{git.behind > 0 ? `↓${git.behind}` : null}
										</span>
									</>
								)}
							</div>
						</div>
					</div>

					<div className={css.gitActionsGrid} data-testid="board-git-actions">
						<button
							type="button"
							className={css.gitActionBtn}
							data-testid="board-git-pull"
							data-busy={busy === "pull" ? "true" : undefined}
							data-accent={!pullDisabled && busy !== "pull" && git.behind > 0 ? "true" : undefined}
							disabled={pullDisabled}
							title={pullTitle}
							onClick={() => void runAction("pull")}
						>
							{busy === "pull" ? (
								<IconRefreshOutline14 size={13} className={css.spin} aria-hidden="true" />
							) : (
								<IconArrowDown14 size={13} aria-hidden="true" />
							)}
							<span className={css.gitActionLabel}>{busy === "pull" ? t("pullBusy") : t("pullAction")}</span>
							{!pullDisabled && busy !== "pull" && git.behind > 0 && (
								<span className={css.gitActionCount} data-testid="board-git-pull-count">↓{git.behind}</span>
							)}
						</button>
						<button
							type="button"
							className={css.gitActionBtn}
							data-testid="board-git-push"
							data-busy={busy === "push" ? "true" : undefined}
							data-accent={!pushDisabled && busy !== "push" && git.ahead > 0 ? "true" : undefined}
							disabled={pushDisabled}
							title={pushTitle}
							onClick={() => void runAction("push")}
						>
							{busy === "push" ? (
								<IconRefreshOutline14 size={13} className={css.spin} aria-hidden="true" />
							) : (
								<IconArrowUp14 size={13} aria-hidden="true" />
							)}
							<span className={css.gitActionLabel}>{pushLabel}</span>
							{!pushDisabled && busy !== "push" && git.ahead > 0 && (
								<span className={css.gitActionCount} data-testid="board-git-push-count">↑{git.ahead}</span>
							)}
						</button>
						<button
							type="button"
							className={css.gitActionBtn}
							data-testid="board-git-create-pr"
							disabled={prDisabled}
							title={prTitle}
							onClick={() => openGitPaneTab("pr")}
						>
							<IconPRGit16 size={13} aria-hidden="true" />
							<span className={css.gitActionLabel}>{t("createPrAction")}</span>
						</button>
						<button
							type="button"
							className={css.gitActionBtn}
							data-testid="board-git-diff"
							disabled={!diffEnabled}
							title={diffTitle}
							onClick={openDiff}
						>
							<IconDiffFile14 size={13} aria-hidden="true" />
							<span className={css.gitActionLabel}>
								{git.changesCount > 0 ? t("diffActionCount", { n: git.changesCount }) : t("diffAction")}
							</span>
						</button>
					</div>

					{note && (
						<div className={css.gitNote} data-tone={note.tone} role="status" data-testid="board-git-note">
							{note.text}
						</div>
					)}
					{errorText && (
						<div className={css.gitWarn} role="status" title={errorText} data-testid="board-git-error">
							{t("gitStatusUnknown")}
						</div>
					)}
				</>
			)}
		</BoardSection>
	);
});
