"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	IconChevronDown14,
	IconFileOutline16,
	IconInfoOutline16,
	IconRefreshOutline14,
	IconSparkOutline14,
	IconWarningOutline16,
} from "@/components/icons";
import { useI18n } from "@/i18n";
import type { GitWorkbenchI18nKey, GitWorkbenchTranslate } from "@/i18n-git-workbench";
import { fileIconSrc, folderIconSrc } from "@/lib/file-icons";
import type { GitDiffOpenTarget } from "@/lib/types";
import { runCommitSelected } from "./api";
import {
	buildGitDiffTarget,
	buildGitTree,
	collectDirPaths,
	isPartiallyStaged,
	mergeSelectionWithFiles,
	splitGitPath,
	statusKindOf,
	suggestCommitMessage,
	togglePathSelection,
	type GitDiffLabels,
	type GitFileStatusKind,
	type GitTreeDir,
} from "./changes";
import { NoticeBanner, TriCheckbox, type GitNoticeData } from "./parts";
import type { GitWorkbenchCommand, WorkbenchGitFile, WorkbenchGitInfo } from "./types";
import css from "./GitWorkbench.module.css";

const EMPTY_FILES: WorkbenchGitFile[] = [];

const STATUS_LABEL_KEYS: Record<GitFileStatusKind, GitWorkbenchI18nKey> = {
	new: "statusNew",
	modified: "statusModified",
	deleted: "statusDeleted",
	renamed: "statusRenamed",
	conflict: "statusConflict",
	copied: "statusCopied",
};

export interface GitChangesTabProps {
	active: boolean;
	cwd: string;
	info: WorkbenchGitInfo;
	t: GitWorkbenchTranslate;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	onInfoUpdate: (info: WorkbenchGitInfo) => void;
	onMutated: () => void;
	writeLocked: boolean;
	acquireWrite: () => number;
	releaseWrite: (token: number) => void;
	/** 外部（AppShell 转交）发来的更改页指令：focusCommit 时聚焦提交说明输入框 */
	command: GitWorkbenchCommand | null;
	onCommandHandled: (commandId: number) => void;
}

/** 当前焦点是否位于可输入文本的控件里（输入中不抢焦点；复选框/按钮不算）。 */
function isTypingTarget(element: Element | null): boolean {
	if (!(element instanceof HTMLElement)) return false;
	if (element.isContentEditable) return true;
	const tag = element.tagName;
	if (tag === "TEXTAREA" || tag === "SELECT") return true;
	if (tag === "INPUT") {
		const type = (element as HTMLInputElement).type.toLowerCase();
		return type !== "checkbox" && type !== "radio" && type !== "button" && type !== "submit" && type !== "reset" && type !== "file" && type !== "range" && type !== "color";
	}
	return false;
}

/**
 * 更改页：按可折叠目录树展示改动（勾选整组/文件、图标、路径、状态、+N/−N），
 * 底部固定提交框支持本地星光建议、全选/部分选、提交与下拉「提交并推送」。
 * 只把明确勾选的 paths 交给 commitSelected，绝不隐式全量提交。
 */
export function GitChangesTab({
	active,
	cwd,
	info,
	t,
	onOpenGitDiff,
	onInfoUpdate,
	onMutated,
	writeLocked,
	acquireWrite,
	releaseWrite,
	command,
	onCommandHandled,
}: GitChangesTabProps) {
	const { t: baseT } = useI18n();
	const files = info.files ?? EMPTY_FILES;
	const tree = useMemo(() => buildGitTree(files), [files]);
	const diffLabels = useMemo<GitDiffLabels>(
		() => ({ staged: baseT.gitStagedDiff, worktree: baseT.gitWorktreeDiff, untracked: baseT.gitUntracked }),
		[baseT.gitStagedDiff, baseT.gitWorktreeDiff, baseT.gitUntracked],
	);
	const unavailable = Boolean(info.statusError) || !info.isRepo || !info.available;

	// ---------- 勾选状态：首次/从干净状态出现改动时全选；刷新时保留原勾选，新文件不自动勾选 ----------
	// 以「文件列表来源 + 上次同步数量」为快照，在渲染期间同步派生，避免先以 0 勾选提交一帧再被 effect 修正。
	const [selectionState, setSelectionState] = useState<{ source: WorkbenchGitFile[]; paths: Set<string>; count: number }>(() => ({
		source: files,
		paths: new Set(files.map((file) => file.path)),
		count: files.length,
	}));
	let selected = selectionState.paths;
	if (selectionState.source !== files) {
		const next = mergeSelectionWithFiles(selectionState.paths, files, selectionState.count);
		selected = next;
		setSelectionState({ source: files, paths: next, count: files.length });
	}
	const updateSelection = useCallback((updater: (previous: Set<string>) => Set<string>) => {
		setSelectionState((previous) => ({ ...previous, paths: updater(previous.paths) }));
	}, []);

	const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
	const handleToggleDir = useCallback((dirPath: string) => {
		setCollapsed((prev) => {
			const next = new Set(prev);
			if (next.has(dirPath)) next.delete(dirPath);
			else next.add(dirPath);
			return next;
		});
	}, []);
	const handleTogglePaths = useCallback(
		(paths: readonly string[], checked: boolean) => {
			updateSelection((prev) => togglePathSelection(prev, paths, checked));
		},
		[updateSelection],
	);

	const selectedCount = useMemo(() => {
		let count = 0;
		for (const file of files) if (selected.has(file.path)) count += 1;
		return count;
	}, [files, selected]);
	const allSelected = files.length > 0 && selectedCount === files.length;
	const someSelected = selectedCount > 0 && !allSelected;
	// 同文件同时有已暂存与未暂存改动：勾选提交按整个文件进行，提示用户未暂存部分也会一起提交
	const partialSelectedCount = useMemo(() => {
		let count = 0;
		for (const file of files) if (selected.has(file.path) && isPartiallyStaged(file)) count += 1;
		return count;
	}, [files, selected]);

	const toggleAll = useCallback(
		(checked: boolean) => {
			if (unavailable) return;
			updateSelection(() => togglePathSelection(new Set(), files.map((file) => file.path), checked));
		},
		[files, unavailable, updateSelection],
	);

	// ---------- 提交草稿与动作 ----------
	const [message, setMessage] = useState("");
	const [busy, setBusy] = useState<"commit" | "commitPush" | null>(null);
	const [notice, setNotice] = useState<GitNoticeData | null>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const busyRef = useRef(false);
	const aliveRef = useRef(true);
	const seqRef = useRef(0);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const menuWrapRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
			seqRef.current += 1;
			busyRef.current = false;
		};
	}, []);

	// ---------- 外部指令：提交说明聚焦 ----------
	// 外层只把 tab:"changes"（且带 focusCommit）转交到这里；每次指令 id 递增，同页重按也重新执行。
	const [pendingFocus, setPendingFocus] = useState<{ token: number } | null>(null);
	const commandRef = useRef<number | null>(null);
	useEffect(() => {
		if (!command) return;
		if (commandRef.current === command.id) return;
		commandRef.current = command.id;
		onCommandHandled(command.id);
		if (command.focusCommit) setPendingFocus({ token: command.id });
	}, [command, onCommandHandled]);

	useEffect(() => {
		if (!pendingFocus) return;
		if (unavailable) {
			setPendingFocus(null);
			return;
		}
		// 面板未激活或本页被隐藏时先等待（首次挂载 / 数据仍在加载时指令保留到界面真正可见）
		if (!active) return;
		// 提交等写操作进行中：等结束后再聚焦
		if (busy !== null) return;
		const token = pendingFocus.token;
		const run = () => {
			if (!aliveRef.current) return;
			const element = textareaRef.current;
			// 用户正在输入（任意输入框/文本域/可编辑区，含提交说明自身）时绝不抢焦点或移动光标
			if (element && !element.disabled && !isTypingTarget(document.activeElement)) {
				element.focus();
			}
			setPendingFocus((prev) => (prev && prev.token === token ? null : prev));
		};
		if (typeof requestAnimationFrame === "function") {
			const raf = requestAnimationFrame(run);
			return () => cancelAnimationFrame(raf);
		}
		const timer = setTimeout(run, 0);
		return () => clearTimeout(timer);
	}, [pendingFocus, active, busy, unavailable]);

	const noSelection = selectedCount === 0;
	const noMessage = message.trim().length === 0;
	let disabledReason = "";
	if (unavailable) disabledReason = t("commitDisabledUnavailable");
	else if (noSelection) disabledReason = t("commitDisabledNoSelection");
	else if (noMessage) disabledReason = t("commitDisabledNoMessage");
	else if (writeLocked && busy === null) disabledReason = t("commitDisabledUnavailable");
	const commitDisabled = Boolean(disabledReason) || busy !== null;

	useEffect(() => {
		if (menuOpen && commitDisabled) setMenuOpen(false);
	}, [menuOpen, commitDisabled]);

	useEffect(() => {
		if (!menuOpen) return;
		const outside = (event: Event) => {
			if (menuWrapRef.current && event.target instanceof Node && !menuWrapRef.current.contains(event.target)) {
				setMenuOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
				event.preventDefault();
				setMenuOpen(false);
			}
		};
		document.addEventListener("pointerdown", outside);
		document.addEventListener("mousedown", outside);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("mousedown", outside);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [menuOpen]);

	const applySuggestion = useCallback(() => {
		if (unavailable || selectedCount === 0) return;
		const chosen = files.filter((file) => selected.has(file.path));
		const suggestion = suggestCommitMessage(chosen, t);
		if (!suggestion) return;
		setMessage(suggestion);
		const focus = () => {
			const element = textareaRef.current;
			if (!element) return;
			element.focus();
			const end = element.value.length;
			element.setSelectionRange?.(end, end);
		};
		if (typeof requestAnimationFrame === "function") requestAnimationFrame(focus);
		else setTimeout(focus, 0);
	}, [files, selected, selectedCount, t, unavailable]);

	const runCommit = useCallback(
		async (push: boolean) => {
			if (busyRef.current || unavailable) return;
			const trimmed = message.trim();
			const paths = files.filter((file) => selected.has(file.path)).map((file) => file.path);
			if (paths.length === 0 || !trimmed) return;
			const lock = acquireWrite();
			if (!lock) return;
			const submittedMessage = message;
			busyRef.current = true;
			const seq = ++seqRef.current;
			setBusy(push ? "commitPush" : "commit");
			setMenuOpen(false);
			setNotice(null);
			const result = await runCommitSelected({
				cwd,
				paths,
				message: trimmed,
				push,
				...(info.branch ? { branch: info.branch } : {}),
			});
			if (!aliveRef.current || seq !== seqRef.current) {
				releaseWrite(lock);
				return;
			}
			busyRef.current = false;
			setBusy(null);
			releaseWrite(lock);
			if (!result.ok || !result.data) {
				if (result.aborted) return;
				setNotice({ tone: "error", text: t("commitFailed", { error: result.error || t("actionFailed") }) });
				return;
			}
			const data = result.data;
			if (data.info) onInfoUpdate(data.info);
			setMessage((current) => (current === submittedMessage ? "" : current));
			if (push && data.pushed === false) {
				setNotice({
					tone: "warn",
					text: t("commitPushPartial", { hash: data.hash, error: data.pushError || t("unknownPushError") }),
				});
			} else if (data.pushed === true) {
				setNotice({ tone: "ok", text: t("commitAndPushSucceeded", { hash: data.hash, summary: data.summary }) });
			} else {
				setNotice({ tone: "ok", text: t("commitSucceeded", { hash: data.hash, summary: data.summary }) });
			}
			onMutated();
		},
		[acquireWrite, cwd, files, info.branch, message, onInfoUpdate, onMutated, releaseWrite, selected, t, unavailable],
	);

	return (
		<div className={css.changesPane} data-testid="git-workbench-changes">
			<div className={css.changesListWrap} data-testid="git-workbench-changes-scroll">
				{info.statusError ? (
					<div className={css.warningCard} role="status" data-testid="git-workbench-status-error">
						<span className={css.warningIcon} aria-hidden="true">
							<IconWarningOutline16 size={15} />
						</span>
						<span className={css.warningBody}>
							<span className={css.warningTitle}>{t("statusUnknown")}</span>
							<span className={css.warningText}>{t("statusUnknownHint")}</span>
						</span>
					</div>
				) : files.length === 0 ? (
					<div className={css.emptyState} data-testid="git-workbench-changes-empty">
						<span className={css.emptyIcon} aria-hidden="true">
							<IconFileOutline16 size={20} />
						</span>
						<span className={css.emptyTitle}>{t("changesEmptyTitle")}</span>
						<span className={css.emptyHint}>{t("changesEmptyHint")}</span>
					</div>
				) : (
					<div className={css.tree} data-testid="git-workbench-file-tree">
						{tree.dirs.map((dir) => (
							<DirBranch
								key={dir.path}
								dir={dir}
								depth={0}
								collapsed={collapsed}
								onToggleDir={handleToggleDir}
								selected={selected}
								onTogglePaths={handleTogglePaths}
								t={t}
								onOpenGitDiff={onOpenGitDiff}
								diffLabels={diffLabels}
							/>
						))}
						{tree.files.map((file) => (
							<FileRow
								key={file.path}
								file={file}
								depth={0}
								selected={selected}
								onTogglePaths={handleTogglePaths}
								t={t}
								onOpenGitDiff={onOpenGitDiff}
								diffLabels={diffLabels}
							/>
						))}
					</div>
				)}
			</div>

			<div className={css.commitDock}>
				{partialSelectedCount > 0 && !unavailable && (
					<div className={css.partialHint} role="note" data-testid="git-workbench-partial-staged-hint">
						<IconInfoOutline16 size={13} className={css.partialHintIcon} aria-hidden="true" />
						<span>{t("partialStagedHint", { n: partialSelectedCount })}</span>
					</div>
				)}
				{notice && (
					<div className={css.commitNoticeWrap}>
						<NoticeBanner
							notice={notice}
							onDismiss={() => setNotice(null)}
							dismissLabel={t("dismiss")}
							testId="git-workbench-commit-notice"
							ariaLabel={t("commitNoticeAria")}
						/>
					</div>
				)}
				<div className={css.commitBox} data-testid="git-workbench-commit-box">
					<div className={css.commitInputRow}>
						<textarea
							ref={textareaRef}
							className={css.commitTextarea}
							data-testid="git-workbench-commit-message"
							aria-label={t("commitMessageAria")}
							placeholder={t("commitPlaceholder")}
							value={message}
							rows={2}
							disabled={unavailable}
							onChange={(event) => setMessage(event.target.value)}
							onKeyDown={(event) => {
								if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
									event.preventDefault();
									if (!commitDisabled) void runCommit(false);
								}
							}}
						/>
						<button
							type="button"
							className={css.sparkleBtn}
							data-testid="git-workbench-suggest-btn"
							aria-label={t("suggestMessage")}
							title={t("suggestMessage")}
							disabled={unavailable || noSelection || busy !== null}
							onClick={applySuggestion}
						>
							<IconSparkOutline14 size={15} aria-hidden="true" />
						</button>
					</div>
					<div className={css.commitFooter}>
						<span className={css.selectAllWrap}>
							<TriCheckbox
								checked={allSelected}
								indeterminate={someSelected}
								disabled={files.length === 0 || unavailable || busy !== null}
								onChange={toggleAll}
								ariaLabel={t("selectAllAria", { selected: selectedCount, total: files.length })}
								testId="git-workbench-select-all"
							/>
							<span
								className={css.checkText}
								onClick={() => {
									if (files.length === 0 || unavailable || busy !== null) return;
									toggleAll(!allSelected);
								}}
							>
								{t("selectAll")}
							</span>
						</span>
						<span
							className={css.selectionCount}
							data-testid="git-workbench-selection-count"
							data-state={allSelected ? "all" : someSelected ? "partial" : "none"}
							title={t("selectAllAria", { selected: selectedCount, total: files.length })}
						>
							{selectedCount}/{files.length}
						</span>
						<div className={css.splitBtnWrap} ref={menuWrapRef}>
							<button
								type="button"
								className={css.commitBtn}
								data-testid="git-workbench-commit-btn"
								disabled={commitDisabled}
								title={disabledReason || t("commit")}
								onClick={() => void runCommit(false)}
							>
								{busy === "commit" && <IconRefreshOutline14 size={12} className="piweb-spin" aria-hidden="true" />}
								<span>{busy === "commit" ? t("commitBusy") : t("commit")}</span>
							</button>
							<button
								type="button"
								className={css.commitMenuBtn}
								data-testid="git-workbench-commit-menu-btn"
								aria-label={t("commitMenu")}
								aria-haspopup="menu"
								aria-expanded={menuOpen}
								title={disabledReason || t("commitMenu")}
								disabled={commitDisabled}
								onClick={() => setMenuOpen((open) => !open)}
							>
								<IconChevronDown14 size={12} aria-hidden="true" />
							</button>
							{menuOpen && (
								<div className={css.commitMenu} role="menu" aria-label={t("commitMenu")} data-testid="git-workbench-commit-menu">
									<button
										type="button"
										role="menuitem"
										className={css.menuItem}
										data-testid="git-workbench-commit-push-btn"
										disabled={commitDisabled}
										onClick={() => void runCommit(true)}
									>
										<IconRefreshOutline14 size={12} aria-hidden="true" />
										<span>{busy === "commitPush" ? t("commitAndPushBusy") : t("commitAndPush")}</span>
									</button>
								</div>
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

interface DirBranchProps {
	dir: GitTreeDir;
	depth: number;
	collapsed: ReadonlySet<string>;
	onToggleDir: (dirPath: string) => void;
	selected: ReadonlySet<string>;
	onTogglePaths: (paths: readonly string[], checked: boolean) => void;
	t: GitWorkbenchTranslate;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	diffLabels: GitDiffLabels;
}

function DirBranch({ dir, depth, collapsed, onToggleDir, selected, onTogglePaths, t, onOpenGitDiff, diffLabels }: DirBranchProps) {
	const allPaths = useMemo(() => collectDirPaths(dir), [dir]);
	let selectedCount = 0;
	for (const path of allPaths) if (selected.has(path)) selectedCount += 1;
	const allSelected = allPaths.length > 0 && selectedCount === allPaths.length;
	const someSelected = selectedCount > 0 && !allSelected;
	const isCollapsed = collapsed.has(dir.path);
	const indent = 6 + Math.min(depth, 5) * 14;
	return (
		<>
			<div className={css.treeRow} data-testid={`git-workbench-dir-${dir.path}`} data-depth={depth} style={{ paddingLeft: indent }}>
				<TriCheckbox
					checked={allSelected}
					indeterminate={someSelected}
					onChange={(checked) => onTogglePaths(allPaths, checked)}
					ariaLabel={t("selectDirAria", { path: dir.path })}
					testId={`git-workbench-dir-check-${dir.path}`}
				/>
				<button
					type="button"
					className={css.dirToggle}
					data-testid={`git-workbench-dir-toggle-${dir.path}`}
					aria-expanded={!isCollapsed}
					aria-label={isCollapsed ? t("expandDirAria", { path: dir.path }) : t("collapseDirAria", { path: dir.path })}
					title={dir.path}
					onClick={() => onToggleDir(dir.path)}
				>
					<span className={css.chevron} data-open={!isCollapsed} aria-hidden="true">
						<IconChevronDown14 size={11} />
					</span>
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img className={css.folderIcon} src={folderIconSrc(dir.name, !isCollapsed)} alt="" width={15} height={15} />
					<span className={css.dirName}>{dir.name}</span>
				</button>
				<span className={css.dirMeta} data-testid={`git-workbench-dir-count-${dir.path}`}>
					{allPaths.length}
				</span>
			</div>
			{!isCollapsed && dir.dirs.map((child) => (
				<DirBranch
					key={child.path}
					dir={child}
					depth={depth + 1}
					collapsed={collapsed}
					onToggleDir={onToggleDir}
					selected={selected}
					onTogglePaths={onTogglePaths}
					t={t}
					onOpenGitDiff={onOpenGitDiff}
					diffLabels={diffLabels}
				/>
			))}
			{!isCollapsed && dir.files.map((file) => (
				<FileRow
					key={file.path}
					file={file}
					depth={depth + 1}
					selected={selected}
					onTogglePaths={onTogglePaths}
					t={t}
					onOpenGitDiff={onOpenGitDiff}
					diffLabels={diffLabels}
				/>
			))}
		</>
	);
}

interface FileRowProps {
	file: WorkbenchGitFile;
	depth: number;
	selected: ReadonlySet<string>;
	onTogglePaths: (paths: readonly string[], checked: boolean) => void;
	t: GitWorkbenchTranslate;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	diffLabels: GitDiffLabels;
}

function FileRow({ file, depth, selected, onTogglePaths, t, onOpenGitDiff, diffLabels }: FileRowProps) {
	const parts = splitGitPath(file.path);
	const statusKind = statusKindOf(file);
	const statusLabel = t(STATUS_LABEL_KEYS[statusKind]);
	const isChecked = selected.has(file.path);
	const indent = 6 + Math.min(depth, 5) * 14;
	const hasAdd = typeof file.add === "number" && file.add > 0;
	const hasDel = typeof file.del === "number" && file.del > 0;
	const renameTitle = file.from ? t("renamedFromHint", { from: file.from }) : "";
	const partial = isPartiallyStaged(file);
	const fileTitleBase = renameTitle ? `${file.from} → ${file.path}` : file.path;
	const fileTitle = partial ? `${fileTitleBase} · ${t("partialStagedBadge")}` : fileTitleBase;
	return (
		<div
			className={css.treeRow}
			data-testid={`git-workbench-file-${file.path}`}
			data-kind={file.kind}
			data-selected={isChecked ? "true" : "false"}
			data-partial={partial ? "true" : undefined}
			data-depth={depth}
			style={{ paddingLeft: indent }}
		>
			<TriCheckbox
				checked={isChecked}
				onChange={(checked) => onTogglePaths([file.path], checked)}
				ariaLabel={t("selectFileAria", { path: file.path })}
				testId={`git-workbench-file-check-${file.path}`}
			/>
			{/* eslint-disable-next-line @next/next/no-img-element */}
			<img className={css.fileIcon} src={fileIconSrc(parts.base || file.path)} alt="" width={15} height={15} />
			{onOpenGitDiff ? (
				<button
					type="button"
					className={css.fileLink}
					data-testid={`git-workbench-file-open-${file.path}`}
					title={fileTitle}
					onClick={() => onOpenGitDiff(buildGitDiffTarget(file, diffLabels))}
				>
					<span className={css.filePath}>
						{parts.dir ? <span className={css.fileDir}>{parts.dir}</span> : null}
						<span className={css.fileName}>{parts.base || file.path}</span>
					</span>
					{file.from ? <span className={css.renameFrom}>{renameTitle}</span> : null}
				</button>
			) : (
				<span className={css.fileLink} title={fileTitle}>
					<span className={css.filePath}>
						{parts.dir ? <span className={css.fileDir}>{parts.dir}</span> : null}
						<span className={css.fileName}>{parts.base || file.path}</span>
					</span>
					{file.from ? <span className={css.renameFrom}>{renameTitle}</span> : null}
				</span>
			)}
			<span
				className={css.statusBadge}
				data-kind={statusKind}
				data-testid={`git-workbench-file-status-${file.path}`}
				title={partial ? t("partialStagedBadge") : undefined}
			>
				{statusLabel}
			</span>
			{partial && (
				<span
					className={css.partialMark}
					data-testid={`git-workbench-file-partial-${file.path}`}
					title={t("partialStagedBadge")}
					aria-label={t("partialStagedBadge")}
				/>
			)}
			<span className={css.stats}>
				{file.binary ? (
					<span className={css.binaryTag}>{t("binary")}</span>
				) : (
					<>
						{hasAdd && <span className={css.statAdd} data-testid={`git-workbench-file-add-${file.path}`}>+{file.add}</span>}
						{hasDel && <span className={css.statDel} data-testid={`git-workbench-file-del-${file.path}`}>−{file.del}</span>}
					</>
				)}
			</span>
		</div>
	);
}
