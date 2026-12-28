"use client";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { IconBranchOutline16 } from "@/components/icons";
import { useI18n } from "@/i18n";
import { useBoardT } from "@/i18n-board";
import type { BoardGitSummary, BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { diffModeForGitFile, runBoardGitAction } from "@/lib/kettu-board-client";
import type { OverviewGitFile } from "@/lib/overview-data";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import { StatusRow } from "./StatusRow";
import css from "./BoardPanel.module.css";

export interface GitSectionProps {
	shell: BoardSectionShellProps;
	cwd: string;
	hasWorkspace: boolean;
	git: BoardGitSummary;
	gitFiles: OverviewGitFile[];
	loading: boolean;
	error: string;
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
 * Git 分区：分支行（点击打开项目面板）+ 改动统计 + Diff / 更新 / 推送快捷药丸按钮。
 * pull / push 只在用户主动点击时发起请求，带 busy 防重复与行内结果提示。
 */
export const GitSection = memo(function GitSection({
	shell,
	cwd,
	hasWorkspace,
	git,
	gitFiles,
	loading,
	error,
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
	const showAheadBehind = Boolean(git.upstream) || git.ahead > 0 || git.behind > 0;

	const canOpenGitPanel = Boolean(onOpenGitPane || onOpenDrawerSection);
	const openGitPanel = useCallback(() => {
		if (onOpenGitPane) onOpenGitPane();
		else onOpenDrawerSection?.("project");
	}, [onOpenDrawerSection, onOpenGitPane]);

	const openDiff = useCallback(() => {
		if (!firstChange || !onOpenGitDiff) return;
		const mode = diffModeForGitFile(firstChange);
		onOpenGitDiff({
			path: firstChange.path,
			...(firstChange.from ? { from: firstChange.from } : {}),
			mode,
			label: mode === "staged" ? baseT.gitStagedDiff : mode === "untracked" ? baseT.gitUntracked : baseT.gitWorktreeDiff,
		});
	}, [baseT.gitStagedDiff, baseT.gitUntracked, baseT.gitWorktreeDiff, firstChange, onOpenGitDiff]);

	const rollup = !hasWorkspace || !git.isRepo
		? t("rollupGitNoRepo")
		: git.changesCount > 0
			? t("rollupGitChanges", { n: git.changesCount })
			: t("rollupGitClean");
	const rollupDot = !hasWorkspace || !git.isRepo ? null : git.changesCount > 0 ? "live" : "green";

	const errorText = error || git.statusError || "";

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
			headerAction={shell.headerAction}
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
					<StatusRow
						testId="board-git-branch"
						icon={<IconBranchOutline16 size={13} />}
						iconTone="info"
						title={branchName}
						titleText={branchName}
						metric={showAheadBehind ? <span data-testid="board-git-aheadbehind">↑{git.ahead} ↓{git.behind}</span> : undefined}
						label={git.upstream ? undefined : t("noUpstream")}
						labelTone="draft"
						subtitle={
							git.upstream ? (
								<span className={`${css.subtitleText} ${css.subtitleMono}`} data-testid="board-git-upstream">
									{git.upstream}
								</span>
							) : undefined
						}
						onClick={canOpenGitPanel ? openGitPanel : undefined}
						clickLabel={`${t("openGit")}: ${branchName}`}
					/>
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
					</div>
					<div className={css.gitActions} data-testid="board-git-actions">
						{onOpenGitDiff && (
							<button
								type="button"
								className={`${css.pillBtn} ${css.pillPrimary}`}
								data-testid="board-git-diff"
								disabled={!firstChange}
								title={firstChange ? `${t("diffAction")}: ${firstChange.path}` : t("diffAction")}
								onClick={openDiff}
							>
								{git.changesCount > 0 ? t("diffActionCount", { n: git.changesCount }) : t("diffAction")}
							</button>
						)}
						<button
							type="button"
							className={css.pillBtn}
							data-testid="board-git-pull"
							data-busy={busy === "pull" ? "true" : undefined}
							disabled={busy !== null}
							onClick={() => void runAction("pull")}
						>
							{busy === "pull" ? t("pullBusy") : t("pullAction")}
						</button>
						<button
							type="button"
							className={css.pillBtn}
							data-testid="board-git-push"
							data-busy={busy === "push" ? "true" : undefined}
							disabled={busy !== null}
							onClick={() => void runAction("push")}
						>
							{busy === "push" ? t("pushBusy") : git.upstream ? t("pushAction") : t("publishBranch")}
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
