"use client";

/**
 * 输入框托盘分支摘要浮窗（仅 compact && placement !== "bottom" 时由 BranchSelector 启用）：
 * - 顶部：分支切换入口（打开原有分支菜单）+ 刷新 + 斜边展开（进入完整 Git 面板）；
 * - 更改区：最多 6 条变更（文件图标 / 文件名 / 状态标签 / 低对比目录 / 增删行），点击预览 diff；
 *   「提交…」与下拉只负责把用户带到 Git 工作台（更改页并聚焦提交框 / 历史 / PR），不在此重复表单；
 * - 未推送区：最多 8 条真实提交时间线，点击定位到历史对应 hash；「发布分支 / 推送」必须经确认弹窗，
 *   仅在用户显式确认后调用 POST /api/git；「推送并创建 PR」只导航到工作台 PR 页，浮窗不直接创建 PR。
 * 所有 /api/git 请求均走 clientFetch；浮层内状态在关闭 / 切换 cwd 时重置，避免旧数据串台。
 */
import { clientFetch as fetch } from "@/lib/client-fetch";
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent as ReactKeyboardEvent,
	type MutableRefObject,
	type RefObject,
	type SVGProps,
} from "react";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronDown14,
	IconChevronRight14,
	IconClockOutline16,
	IconGitOutline16,
	IconRefreshOutline14,
	IconWarningOutline16,
} from "@/components/icons";
import { IconPRGit16 } from "@/components/icons-kettu";
import { fillBranchSummary, useBranchSummaryT } from "@/i18n-branch-summary";
import { fileIconSrc } from "@/lib/file-icons";
import type { GitDiffOpenTarget } from "@/lib/types";
import {
	apiErrorText,
	canCreatePr,
	diffTargetForFile,
	fileStatusLabelKey,
	normalizeSummaryInfo,
	splitDisplayPath,
	totalChanges,
	unpublishedCommitsOf,
	unpublishedCount,
	type BranchSummaryInfo,
} from "./BranchSummaryModel";
import css from "./BranchSummary.module.css";

export interface BranchSummaryPosition {
	top: number;
	left: number;
	width: number;
	maxHeight: number;
	placement: "up" | "down";
}

export interface BranchSummaryPopoverProps {
	cwd: string;
	info: BranchSummaryInfo | null;
	loading: boolean;
	error: string | null;
	branchLabel: string;
	branchName: string;
	detached: boolean;
	placement: "up" | "down";
	position: BranchSummaryPosition | null;
	cardRef: RefObject<HTMLDivElement | null>;
	branchRowRef: RefObject<HTMLButtonElement | null>;
	branchMenuOpen: boolean;
	onToggleBranchMenu: () => void;
	onRefresh: () => void;
	onOpenDrawer: (tab: "changes" | "history" | "pr", extra?: { focusCommit?: boolean; hash?: string }) => void;
	onOpenDiff: (target: GitDiffOpenTarget) => void;
	onInfoUpdate: (info: BranchSummaryInfo) => void;
	onBranchChanged?: () => void;
	/** BranchSelector 的统一 Esc 处理会先询问浮窗内部层（确认弹窗 / 下拉），返回 true 表示已消费 */
	escapeHandlerRef: MutableRefObject<(() => boolean) | null>;
}

const MAX_VISIBLE_CHANGES = 6;
const MAX_VISIBLE_COMMITS = 8;

async function readJson<T>(res: Response | null | undefined): Promise<T | null> {
	if (!res || typeof res.json !== "function") return null;
	try {
		return (await res.json()) as T;
	} catch {
		return null;
	}
}

/** 上下双折箭头（分支切换入口） */
function BranchChevronsIcon({ size = 12, ...rest }: { size?: number } & SVGProps<SVGSVGElement>) {
	return (
		<svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" {...rest}>
			<path d="M3.1 4.5 6 1.8l2.9 2.7" />
			<path d="M3.1 7.5 6 10.2l2.9-2.7" />
		</svg>
	);
}

/** 斜边展开（进入完整 Git 面板） */
function ExpandDiagonalIcon({ size = 14, ...rest }: { size?: number } & SVGProps<SVGSVGElement>) {
	return (
		<svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" {...rest}>
			<path d="M9.2 2.6h2.2v2.2" />
			<path d="M11.4 2.6 7.8 6.2" />
			<path d="M4.8 11.4H2.6V9.2" />
			<path d="M2.6 11.4 6.2 7.8" />
		</svg>
	);
}

export function BranchSummaryPopover({
	cwd,
	info,
	loading,
	error,
	branchLabel,
	branchName,
	detached,
	placement,
	position,
	cardRef,
	branchRowRef,
	branchMenuOpen,
	onToggleBranchMenu,
	onRefresh,
	onOpenDrawer,
	onOpenDiff,
	onInfoUpdate,
	onBranchChanged,
	escapeHandlerRef,
}: BranchSummaryPopoverProps) {
	const { t } = useBranchSummaryT();
	const idPrefix = useId();

	const files = useMemo(() => info?.files ?? [], [info]);
	const total = totalChanges(info);
	const unpublishedTotal = unpublishedCount(info);
	const commits = unpublishedCommitsOf(info);
	const visibleFiles = files.slice(0, MAX_VISIBLE_CHANGES);
	const visibleCommits = commits.slice(0, MAX_VISIBLE_COMMITS);
	const moreChanges = Math.max(0, total - visibleFiles.length);
	const moreCommits = Math.max(0, unpublishedTotal - visibleCommits.length);

	const branchNameClean = branchName.trim();
	const upstream = info?.upstream?.trim() || null;
	const hasUpstream = Boolean(upstream);
	const defaultBranch = info?.defaultBranch?.trim() || "";
	const githubRepo = info?.githubRepo?.trim() || "";
	const prAvailable = canCreatePr(info, branchNameClean, detached);
	const canPush = !detached && Boolean(branchNameClean) && (hasUpstream ? unpublishedTotal > 0 : true);
	const pushDisabledReason = detached
		? t.bsDetachedNoPush
		: hasUpstream && unpublishedTotal === 0
			? t.bsAllPushed
			: undefined;

	const [navMenuOpen, setNavMenuOpen] = useState(false);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [pushBusy, setPushBusy] = useState(false);
	const [pushError, setPushError] = useState<string | null>(null);
	const [note, setNote] = useState<string | null>(null);

	const aliveRef = useRef(true);
	const navMenuRef = useRef<HTMLDivElement>(null);
	const navCaretRef = useRef<HTMLButtonElement>(null);
	const navOpenedByKeyRef = useRef(false);
	const pushBtnRef = useRef<HTMLButtonElement>(null);
	const dialogRef = useRef<HTMLDivElement>(null);
	const dialogPrimaryRef = useRef<HTMLButtonElement>(null);
	const prevCwdRef = useRef(cwd);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	// 切换工作区：清空临时界面状态，避免把上一个仓库的提示 / 弹窗带过来
	useEffect(() => {
		if (prevCwdRef.current === cwd) return;
		prevCwdRef.current = cwd;
		setNavMenuOpen(false);
		setConfirmOpen(false);
		setPushBusy(false);
		setPushError(null);
		setNote(null);
	}, [cwd]);

	// Esc 先关确认弹窗、再关下拉。随 DOM 同步更新，避免错误已显示时仍按推送中处理。
	useLayoutEffect(() => {
		escapeHandlerRef.current = () => {
			if (confirmOpen) {
				if (!pushBusy) {
					setConfirmOpen(false);
					setPushError(null);
					pushBtnRef.current?.focus({ preventScroll: true });
				}
				return true;
			}
			if (navMenuOpen) {
				setNavMenuOpen(false);
				navCaretRef.current?.focus({ preventScroll: true });
				return true;
			}
			return false;
		};
		return () => {
			escapeHandlerRef.current = null;
		};
	}, [escapeHandlerRef, confirmOpen, pushBusy, navMenuOpen]);

	// 确认弹窗打开后聚焦主按钮
	useEffect(() => {
		if (!confirmOpen) return;
		dialogPrimaryRef.current?.focus({ preventScroll: true });
	}, [confirmOpen]);

	// 键盘打开提交下拉后聚焦第一项
	useEffect(() => {
		if (!navMenuOpen || !navOpenedByKeyRef.current) return;
		navOpenedByKeyRef.current = false;
		const first = navMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
		first?.focus({ preventScroll: true });
	}, [navMenuOpen]);

	// 点击提交下拉外部时关闭下拉（不关闭浮窗）
	useEffect(() => {
		if (!navMenuOpen) return;
		const onDown = (event: Event) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (navMenuRef.current?.contains(target) || navCaretRef.current?.contains(target)) return;
			setNavMenuOpen(false);
		};
		document.addEventListener("pointerdown", onDown);
		document.addEventListener("mousedown", onDown);
		return () => {
			document.removeEventListener("pointerdown", onDown);
			document.removeEventListener("mousedown", onDown);
		};
	}, [navMenuOpen]);

	const openPushDialog = useCallback(() => {
		if (!canPush) return;
		setNote(null);
		setPushError(null);
		setConfirmOpen(true);
	}, [canPush]);

	const confirmPush = useCallback(async () => {
		if (pushBusy || !cwd) return;
		setPushBusy(true);
		setPushError(null);
		try {
			const res = await fetch("/api/git", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "push", cwd }),
			});
			const json = await readJson<{ success?: boolean; data?: { info?: unknown }; error?: string }>(res);
			if (!aliveRef.current) return;
			if (!res || res.ok === false || !json?.success) {
				setPushError(apiErrorText(json, t.bsPushFailed));
				return;
			}
			const nextInfo = normalizeSummaryInfo(json.data?.info);
			if (nextInfo) onInfoUpdate(nextInfo);
			else onRefresh();
			setConfirmOpen(false);
			setPushError(null);
			setNote(hasUpstream ? t.bsPushed : t.bsPublished);
			onBranchChanged?.();
		} catch (err) {
			if (!aliveRef.current) return;
			setPushError(err instanceof Error ? err.message : t.bsPushFailed);
		} finally {
			if (aliveRef.current) setPushBusy(false);
		}
	}, [pushBusy, cwd, t, hasUpstream, onInfoUpdate, onRefresh, onBranchChanged]);

	const trapDialogFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "Tab") return;
		const root = dialogRef.current;
		if (!root) return;
		const focusables = Array.from(
			root.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'),
		).filter((element) => element.tabIndex !== -1);
		if (focusables.length === 0) return;
		const first = focusables[0]!;
		const last = focusables[focusables.length - 1]!;
		const active = document.activeElement;
		if (event.shiftKey) {
			if (active === first || !root.contains(active)) {
				event.preventDefault();
				last.focus();
			}
		} else if (active === last || !root.contains(active)) {
			event.preventDefault();
			first.focus();
		}
	};

	const onNavMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
		const root = navMenuRef.current;
		if (!root) return;
		const items = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
		if (items.length === 0) return;
		event.preventDefault();
		const index = items.indexOf(document.activeElement as HTMLButtonElement);
		let next = index;
		if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % items.length;
		else if (event.key === "ArrowUp") next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
		else if (event.key === "Home") next = 0;
		else next = items.length - 1;
		items[next]?.focus();
	};

	const closeDialog = () => {
		if (pushBusy) return;
		setConfirmOpen(false);
		setPushError(null);
		pushBtnRef.current?.focus({ preventScroll: true });
	};

	const diffLabels = { staged: t.gitStagedDiff, untracked: t.gitUntracked, worktree: t.gitWorktreeDiff };
	const activePlacement = position?.placement ?? placement;
	const cardStyle: CSSProperties = {
		top: position?.top ?? 0,
		left: position?.left ?? 0,
		width: position ? position.width : "min(450px, calc(100vw - 24px))",
		maxHeight: position ? position.maxHeight : "calc(100vh - 24px)",
		visibility: position ? "visible" : "hidden",
		transformOrigin: activePlacement === "down" ? "top left" : "bottom left",
	};
	const dialogTitleId = `${idPrefix}-branch-summary-dialog-title`;

	return (
		<>
			<div
				ref={cardRef}
				role="dialog"
				aria-label={`${t.gitBranch}: ${branchLabel}`}
				data-testid="branch-summary-popover"
				data-branch-summary-root="true"
				data-placement={activePlacement}
				data-loading={loading ? "true" : undefined}
				className={css.card}
				style={cardStyle}
			>
				<div className={css.header}>
					<button
						ref={branchRowRef}
						type="button"
						data-testid="branch-summary-branch-btn"
						aria-haspopup="dialog"
						aria-expanded={branchMenuOpen}
						title={`${t.gitBranch}: ${branchLabel}`}
						aria-label={`${t.gitBranch}: ${branchLabel}`}
						className={css.branchBtn}
						onClick={onToggleBranchMenu}
					>
						<IconBranchOutline16 size={15} className={css.branchIcon} aria-hidden="true" />
						<span className={css.branchName}>{branchLabel}</span>
						<BranchChevronsIcon className={css.chevrons} aria-hidden="true" />
					</button>
					<div className={css.headerActions}>
						<button
							type="button"
							data-testid="branch-summary-refresh"
							className={css.iconBtn}
							title={t.bsRefresh}
							aria-label={t.bsRefresh}
							disabled={loading}
							onClick={onRefresh}
						>
							<IconRefreshOutline14 size={14} className={loading ? css.spinner : undefined} aria-hidden="true" />
						</button>
						<button
							type="button"
							data-testid="branch-summary-expand"
							className={css.iconBtn}
							title={t.bsExpand}
							aria-label={t.bsExpand}
							onClick={() => onOpenDrawer("changes")}
						>
							<ExpandDiagonalIcon aria-hidden="true" />
						</button>
					</div>
				</div>
				<div className={css.divider} />
				<div className={css.body}>
					{error && info ? (
						<div style={{ padding: "8px 10px 0 10px" }}>
							<div className={css.alert} role="alert" data-testid="branch-summary-refresh-error">
								{error}
							</div>
						</div>
					) : null}
					{note ? (
						<div style={{ padding: "8px 10px 0 10px" }}>
							<div className={css.note} data-tone="ok" role="status" data-testid="branch-summary-note">
								<IconCheckOutline14 size={13} aria-hidden="true" />
								<span className={css.noteBody}>{note}</span>
							</div>
						</div>
					) : null}

					{!info && loading ? (
						<>
							<div className={css.loadingState} role="status" data-testid="branch-summary-loading">
								<IconRefreshOutline14 size={14} className={css.spinner} aria-hidden="true" />
								<span>{t.bsLoading}</span>
							</div>
							<div className={css.skeletonList} aria-hidden="true">
								{[62, 48, 72, 40].map((width, index) => (
									<div key={index} className={css.skeletonRow}>
										<span className={css.skeletonBar} style={{ width: 14, height: 14, flex: "none" }} />
										<span className={css.skeletonBar} style={{ width: `${width}%` }} />
									</div>
								))}
							</div>
						</>
					) : null}

					{!info && !loading && error ? (
						<div className={css.errorState} role="alert" data-testid="branch-summary-error">
							<IconWarningOutline16 size={15} aria-hidden="true" />
							<span className={css.errorStateText}>{error || t.bsLoadError}</span>
							<button type="button" className={css.retryBtn} data-testid="branch-summary-retry" onClick={onRefresh}>
								{t.bsRetry}
							</button>
						</div>
					) : null}

					{info ? (
						<>
							<section className={css.section} aria-label={t.bsChangesAria} data-testid="branch-summary-changes">
								<div className={css.sectionHead}>
									<div className={css.sectionTitle}>
										<span>{fillBranchSummary(t.bsChanges, { n: total })}</span>
									</div>
									<div className={css.splitWrap}>
										<div className={css.splitGroup}>
											<button
												type="button"
												data-testid="branch-summary-commit-btn"
												className={css.splitMain}
												title={t.bsCommitEllipsis}
												onClick={() => {
													setNavMenuOpen(false);
													onOpenDrawer("changes", { focusCommit: true });
												}}
											>
												{t.bsCommitEllipsis}
											</button>
											<button
												ref={navCaretRef}
												type="button"
												data-testid="branch-summary-commit-menu-btn"
												className={css.splitCaret}
												aria-haspopup="menu"
												aria-expanded={navMenuOpen}
												aria-label={t.bsMoreCommitActions}
												title={t.bsMoreCommitActions}
												onClick={() => {
													navOpenedByKeyRef.current = false;
													setNavMenuOpen((value) => !value);
												}}
												onKeyDown={(event) => {
													if (event.key === "ArrowDown" || event.key === "ArrowUp") {
														event.preventDefault();
														navOpenedByKeyRef.current = true;
														setNavMenuOpen(true);
													}
												}}
											>
												<IconChevronDown14 size={11} aria-hidden="true" />
											</button>
										</div>
										{navMenuOpen ? (
											<div
												ref={navMenuRef}
												role="menu"
												aria-label={t.bsMoreCommitActions}
												className={css.splitMenu}
												data-testid="branch-summary-commit-menu"
												onKeyDown={onNavMenuKeyDown}
											>
												<button
													type="button"
													role="menuitem"
													className={css.navItem}
													data-testid="branch-summary-nav-changes"
													onClick={() => {
														setNavMenuOpen(false);
														onOpenDrawer("changes");
													}}
												>
													<IconGitOutline16 size={14} aria-hidden="true" />
													{t.bsNavChanges}
												</button>
												<button
													type="button"
													role="menuitem"
													className={css.navItem}
													data-testid="branch-summary-nav-history"
													onClick={() => {
														setNavMenuOpen(false);
														onOpenDrawer("history");
													}}
												>
													<IconClockOutline16 size={14} aria-hidden="true" />
													{t.bsNavHistory}
												</button>
												<button
													type="button"
													role="menuitem"
													className={css.navItem}
													data-testid="branch-summary-nav-pr"
													onClick={() => {
														setNavMenuOpen(false);
														onOpenDrawer("pr");
													}}
												>
													<IconPRGit16 size={14} aria-hidden="true" />
													{t.bsNavPr}
												</button>
											</div>
										) : null}
									</div>
								</div>

								{info.statusError ? (
									<div className={css.emptyState} data-tone="warn" role="status" data-testid="branch-summary-status-warning">
										<IconWarningOutline16 size={14} aria-hidden="true" />
										<span>{t.bsStatusUnknown}</span>
									</div>
								) : null}

								{visibleFiles.length === 0 ? (
									!info.statusError ? (
										<div className={css.emptyState} data-testid="branch-summary-clean">
											<IconCheckOutline14 size={14} aria-hidden="true" />
											<span>{t.bsClean}</span>
										</div>
									) : null
								) : (
									<>
										<ul className={css.changeList} aria-label={t.bsChangesAria}>
											{visibleFiles.map((file) => {
												const { name, dir } = splitDisplayPath(file.path);
												return (
													<li key={file.path}>
														<button
															type="button"
															className={css.changeRow}
															data-testid="branch-summary-change-row"
															data-path={file.path}
															data-kind={file.kind}
															title={file.from ? `${file.from} → ${file.path}` : file.path}
															onClick={() => onOpenDiff(diffTargetForFile(file, diffLabels))}
														>
															{/* eslint-disable-next-line @next/next/no-img-element -- 本地静态 SVG 图标集，无需 next/image 优化 */}
															<img
																src={fileIconSrc(name)}
																alt=""
																width={16}
																height={16}
																className={css.fileIcon}
																draggable={false}
															/>
															<span className={css.fileName}>{name}</span>
															<span className={css.statusTag} data-kind={file.kind}>
																{t[fileStatusLabelKey(file.kind)]}
															</span>
															<span className={css.dirText}>{dir}</span>
															<span className={css.stats}>
																{file.binary ? (
																	<span className={css.statMuted}>{t.bsBinary}</span>
																) : (
																	<>
																		{typeof file.add === "number" ? (
																			<span className={css.statAdd}>+{file.add}</span>
																		) : null}
																		{typeof file.del === "number" ? (
																			<span className={css.statDel}>−{file.del}</span>
																		) : null}
																	</>
																)}
															</span>
														</button>
													</li>
												);
											})}
										</ul>
										{moreChanges > 0 ? (
											<button
												type="button"
												className={css.moreBtn}
												data-testid="branch-summary-more-changes"
												onClick={() => onOpenDrawer("changes")}
											>
												<span>{fillBranchSummary(t.bsMoreChanges, { n: moreChanges })}</span>
												<IconChevronRight14 size={12} aria-hidden="true" />
											</button>
										) : null}
									</>
								)}
							</section>

							<div className={css.divider} />

							<section className={css.section} aria-label={t.bsCommitsListAria} data-testid="branch-summary-unpublished">
								<div className={css.sectionHead}>
									<div className={css.sectionTitle} data-testid="branch-summary-unpublished-title">
										<span>{fillBranchSummary(t.bsUnpublished, { n: unpublishedTotal })}</span>
									</div>
									<button
										ref={pushBtnRef}
										type="button"
										data-testid="branch-summary-push-btn"
										className={css.pushBtn}
										disabled={!canPush}
										title={!canPush ? pushDisabledReason : hasUpstream ? t.bsPush : t.bsPublishBranch}
										onClick={openPushDialog}
									>
										{hasUpstream ? t.bsPush : t.bsPublishBranch}
									</button>
								</div>

								{visibleCommits.length > 0 ? (
									<>
										<ol className={css.commitList} aria-label={t.bsCommitsListAria}>
											{visibleCommits.map((commit) => (
												<li key={commit.hash} className={css.commitItem}>
													<button
														type="button"
														className={css.commitRow}
														data-testid="branch-summary-commit-row"
														data-hash={commit.hash}
														title={`${commit.hash.slice(0, 7)} · ${commit.subject}${commit.author ? ` · ${commit.author}` : ""}${commit.relative ? ` · ${commit.relative}` : ""}`}
														onClick={() => onOpenDrawer("history", { focusCommit: true, hash: commit.hash })}
													>
														<span className={css.commitRail} aria-hidden="true">
															<span className={css.commitDot} />
														</span>
														<span className={css.commitSubject}>{commit.subject || commit.hash.slice(0, 7)}</span>
														<span className={css.commitHash}>{commit.hash.slice(0, 7)}</span>
													</button>
												</li>
											))}
										</ol>
										{moreCommits > 0 ? (
											<button
												type="button"
												className={css.moreBtn}
												data-testid="branch-summary-more-commits"
												onClick={() => onOpenDrawer("history")}
											>
												<span>{fillBranchSummary(t.bsMoreCommits, { n: moreCommits })}</span>
												<IconChevronRight14 size={12} aria-hidden="true" />
											</button>
										) : null}
									</>
								) : unpublishedTotal > 0 ? (
									<button
										type="button"
										className={css.moreBtn}
										data-testid="branch-summary-view-all-commits"
										onClick={() => onOpenDrawer("history")}
									>
										<span>{t.bsViewAllCommits}</span>
										<IconChevronRight14 size={12} aria-hidden="true" />
									</button>
								) : (
									<div className={css.emptyState} data-testid="branch-summary-unpublished-empty">
										<IconGitOutline16 size={14} aria-hidden="true" />
										<span>{hasUpstream ? t.bsAllPushed : t.bsNotPublished}</span>
									</div>
								)}
							</section>
						</>
					) : null}

					{!info && !loading && !error ? (
						<div className={css.loadingState} role="status" data-testid="branch-summary-loading">
							<IconRefreshOutline14 size={14} className={css.spinner} aria-hidden="true" />
							<span>{t.bsLoading}</span>
						</div>
					) : null}
				</div>
			</div>

			{confirmOpen ? (
				<div
					className={css.overlay}
					data-branch-summary-root="true"
					data-testid="branch-summary-confirm"
					onMouseDown={(event) => {
						if (event.target === event.currentTarget) closeDialog();
					}}
				>
					<div
						ref={dialogRef}
						role="dialog"
						aria-modal="true"
						aria-labelledby={dialogTitleId}
						className={css.dialog}
						data-testid="branch-summary-confirm-dialog"
						data-kind="push"
						onKeyDown={trapDialogFocus}
					>
						<h2 id={dialogTitleId} className={css.dialogTitle}>
							{hasUpstream
								? fillBranchSummary(t.bsPushConfirmTitle, { n: unpublishedTotal })
								: fillBranchSummary(t.bsPublishConfirmTitle, { branch: branchNameClean })}
						</h2>
						<p className={css.dialogBody}>
							{hasUpstream
								? upstream
									? fillBranchSummary(t.bsPushConfirmBody, { branch: branchNameClean, upstream })
									: fillBranchSummary(t.bsPushConfirmBodyNoUpstream, { branch: branchNameClean })
								: t.bsPublishConfirmBody}
						</p>
						{pushError ? (
							<div className={css.alert} role="alert" data-testid="branch-summary-push-error">
								{pushError}
							</div>
						) : null}
						<div className={css.dialogActions}>
							<button
								type="button"
								className={`${css.btn} ${css.btnGhost}`}
								data-testid="branch-summary-confirm-cancel"
								disabled={pushBusy}
								onClick={closeDialog}
							>
								{t.bsCancel}
							</button>
							<button
								ref={dialogPrimaryRef}
								type="button"
								className={`${css.btn} ${css.btnPrimary}`}
								data-testid="branch-summary-confirm-push"
								disabled={pushBusy}
								onClick={() => void confirmPush()}
							>
								{pushBusy ? <IconRefreshOutline14 size={13} className={css.spinner} aria-hidden="true" /> : null}
								{pushBusy
									? hasUpstream
										? t.bsPushing
										: t.bsPublishing
									: hasUpstream
										? t.bsConfirmPush
										: t.bsConfirmPublish}
							</button>
						</div>
						{prAvailable ? (
							<>
								<div className={css.dialogDivider} />
								<div className={css.dialogSecondary}>
									<p className={css.dialogHint}>
										{fillBranchSummary(t.bsPrBody, {
											branch: branchNameClean,
											repo: githubRepo,
											base: defaultBranch || t.bsPrBasePlaceholder,
										})}
									</p>
									<div className={css.dialogActions}>
										<button
											type="button"
											className={css.btn}
											data-testid="branch-summary-confirm-pr"
											disabled={pushBusy}
											onClick={() => onOpenDrawer("pr")}
										>
											<IconPRGit16 size={14} aria-hidden="true" />
											{t.bsCreatePrOption}
										</button>
									</div>
								</div>
							</>
						) : null}
					</div>
				</div>
			) : null}
		</>
	);
}
