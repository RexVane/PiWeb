"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
	IconDownloadOutline16,
	IconEllipsisOutline16,
	IconExternalLink12,
	IconGitOutline16,
	IconRefreshOutline14,
	IconWarningOutline16,
} from "@/components/icons";
import { useGitWorkbenchT } from "@/i18n-git-workbench";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import type { GitDiffOpenTarget } from "@/lib/types";
import { fetchGitBranches, fetchGitInfo, runGitPull, runGitPush } from "./api";
import { GitBranchMenu } from "./GitBranchMenu";
import { GitChangesTab } from "./GitChangesTab";
import { GitHistoryTab } from "./GitHistoryTab";
import { GitPrTab } from "./GitPrTab";
import { NoticeBanner, type GitNoticeData } from "./parts";
import { normalizeGithubRepo } from "./pr";
import type {
	GitActionResult,
	GitBusyAction,
	GitHistoryScope,
	GitWorkbenchCommand,
	GitWorkbenchTab,
	SwitchBranchResult,
	WorkbenchBranches,
	WorkbenchGitInfo,
} from "./types";
import css from "./GitWorkbench.module.css";

const LOAD_FAILED = "__load_failed__";

export interface GitWorkbenchProps {
	cwd: string;
	/** 面板当前是否可见（隐藏时暂停读取，不轮询、不抢聚焦） */
	active?: boolean;
	/** 外部刷新版本号（AppShell 在 piweb:git-mutated / agent 改文件时递增） */
	gitRefreshKey?: string | number;
	/** AppShell 从 piweb:open-drawer-section 收到的切页 / 定位指令 */
	command?: GitWorkbenchCommand | null;
	/** 打开文件差异（复用 AppShell 的 openOverviewDiffInViewer） */
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
}

interface InfoState {
	cwd: string;
	data: WorkbenchGitInfo | null;
	error: string;
	loading: boolean;
}

const INITIAL_INFO: InfoState = { cwd: "", data: null, error: "", loading: false };

/**
 * Git 标签页工作台：
 * 顶栏（分支下拉 + 发布/推送 + … 菜单）→ 分段控件（更改 / 历史 / PR）→ 三页内容。
 * 只读 /api/git 与 /api/board；所有写操作仅在用户显式点击后发起，同一时刻只允许一个写操作占锁。
 */
export function GitWorkbench({ cwd, active = true, gitRefreshKey, command, onOpenGitDiff }: GitWorkbenchProps) {
	const { t } = useGitWorkbenchT();
	const hasWorkspace = Boolean(cwd && cwd.trim()) && !isNoWorkspaceSentinel(cwd);

	const [tab, setTab] = useState<GitWorkbenchTab>("changes");
	const [historyScope, setHistoryScope] = useState<GitHistoryScope>("current");
	const [manualReload, setManualReload] = useState(0);
	const [infoState, setInfoState] = useState<InfoState>(INITIAL_INFO);
	const [branchesState, setBranchesState] = useState<{ cwd: string; data: WorkbenchBranches | null }>({
		cwd: "",
		data: null,
	});
	const [epoch, setEpoch] = useState(0);
	const [notice, setNotice] = useState<GitNoticeData | null>(null);
	const [busy, setBusy] = useState<GitBusyAction>(null);
	const [menuOpen, setMenuOpen] = useState(false);
	const [writeLocked, setWriteLocked] = useState(false);
	const [historyCommand, setHistoryCommand] = useState<GitWorkbenchCommand | null>(null);
	const [changesCommand, setChangesCommand] = useState<GitWorkbenchCommand | null>(null);

	const cwdRef = useRef(cwd);
	cwdRef.current = cwd;
	const aliveRef = useRef(true);
	const infoSeqRef = useRef(0);
	const branchesSeqRef = useRef(0);
	const menuWrapRef = useRef<HTMLDivElement>(null);
	const writeLockRef = useRef(false);
	const writeTokenRef = useRef(0);
	const prevBranchRef = useRef<{ cwd: string; id: string }>({ cwd: "", id: "" });

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
			infoSeqRef.current += 1;
			branchesSeqRef.current += 1;
		};
	}, []);

	// ---------- 写操作互斥锁（提交 / 推送 / 拉取 / 切分支 / 创建 PR 任一进行时只允许一个） ----------
	const acquireWrite = useCallback((): number => {
		if (writeLockRef.current) return 0;
		writeLockRef.current = true;
		writeTokenRef.current += 1;
		const token = writeTokenRef.current;
		setWriteLocked(true);
		return token;
	}, []);
	const releaseWrite = useCallback((token: number) => {
		if (!token || token !== writeTokenRef.current) return;
		writeLockRef.current = false;
		setWriteLocked(false);
	}, []);

	// 切换仓库 / 分支：作废进行中的动作、释放锁、清空提示与历史范围（各子页由 key 重新挂载，草稿不串）
	useEffect(() => {
		writeTokenRef.current += 1;
		writeLockRef.current = false;
		setWriteLocked(false);
		setBusy(null);
		setNotice(null);
		setHistoryScope("current");
		setMenuOpen(false);
		setHistoryCommand(null);
		setChangesCommand(null);
	}, [cwd, epoch]);

	// ---------- 读取 Git 状态 ----------
	useEffect(() => {
		if (!active || !hasWorkspace) return;
		const targetCwd = cwd;
		const controller = new AbortController();
		const seq = ++infoSeqRef.current;
		setInfoState((prev) => ({
			cwd: targetCwd,
			data: prev.cwd === targetCwd ? prev.data : null,
			error: "",
			loading: true,
		}));
		void fetchGitInfo(targetCwd, controller.signal).then((result: GitActionResult<WorkbenchGitInfo>) => {
			if (!aliveRef.current || seq !== infoSeqRef.current || controller.signal.aborted) return;
			if (result.ok && result.data) {
				setInfoState({ cwd: targetCwd, data: result.data, error: "", loading: false });
				return;
			}
			if (result.aborted) return;
			setInfoState((prev) => ({
				cwd: targetCwd,
				data: prev.cwd === targetCwd ? prev.data : null,
				error: result.error || LOAD_FAILED,
				loading: false,
			}));
		});
		return () => controller.abort();
	}, [active, hasWorkspace, cwd, gitRefreshKey, manualReload, epoch]);

	// ---------- 读取真实分支列表（分支下拉 + PR 基分支共用） ----------
	useEffect(() => {
		if (!active || !hasWorkspace) return;
		const targetCwd = cwd;
		const controller = new AbortController();
		const seq = ++branchesSeqRef.current;
		void fetchGitBranches(targetCwd, controller.signal).then((result) => {
			if (!aliveRef.current || seq !== branchesSeqRef.current || controller.signal.aborted) return;
			if (result.ok && result.data) setBranchesState({ cwd: targetCwd, data: result.data });
		});
		return () => controller.abort();
	}, [active, hasWorkspace, cwd, gitRefreshKey, manualReload, epoch]);

	const sameCwd = infoState.cwd === cwd;
	const info = hasWorkspace && sameCwd ? infoState.data : null;
	const infoError = hasWorkspace && sameCwd && !info ? infoState.error : "";
	const infoErrorText = infoError === LOAD_FAILED ? t("loadFailed") : infoError;
	const refreshError = hasWorkspace && sameCwd && info && infoState.error ? infoState.error : "";
	const refreshErrorText = refreshError === LOAD_FAILED ? t("loadFailed") : refreshError;
	const infoLoading = hasWorkspace && sameCwd ? infoState.loading : false;
	const branches = hasWorkspace && branchesState.cwd === cwd ? branchesState.data : null;

	const applyInfo = useCallback((next: WorkbenchGitInfo, targetCwd: string) => {
		setInfoState({ cwd: targetCwd, data: next, error: "", loading: false });
	}, []);

	const notifyMutated = useCallback(() => {
		if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("piweb:git-mutated"));
		setManualReload((value) => value + 1);
	}, []);

	const refreshNow = useCallback(() => {
		setManualReload((value) => value + 1);
	}, []);

	// 外部切分支后（或分支变化时）重置草稿作用域
	const branchIdentity = info ? `${info.branch ?? ""}|${info.detached ? "detached" : "branch"}` : "";
	useEffect(() => {
		if (!info) return;
		const prev = prevBranchRef.current;
		if (prev.cwd === cwd && prev.id && prev.id !== branchIdentity) {
			setEpoch((value) => value + 1);
			setNotice(null);
		}
		prevBranchRef.current = { cwd, id: branchIdentity };
	}, [cwd, info, branchIdentity]);

	const handleBranchSwitched = useCallback(
		(result: SwitchBranchResult) => {
			const targetCwd = cwdRef.current;
			if (result.branches) setBranchesState({ cwd: targetCwd, data: result.branches });
			if (result.info) {
				const next = result.info;
				const nextId = `${next.branch ?? ""}|${next.detached ? "detached" : "branch"}`;
				const prev = prevBranchRef.current;
				if (prev.cwd === targetCwd && prev.id !== nextId) {
					prevBranchRef.current = { cwd: targetCwd, id: nextId };
					setEpoch((value) => value + 1);
				} else {
					prevBranchRef.current = { cwd: targetCwd, id: nextId };
				}
				applyInfo(next, targetCwd);
			}
			setNotice(null);
			notifyMutated();
		},
		[applyInfo, notifyMutated],
	);

	// ---------- 外部指令：切页 / 定位提交 / 聚焦提交说明 ----------
	useEffect(() => {
		if (!command) return;
		const hash = typeof command.hash === "string" ? command.hash.trim() : "";
		// 1) 带 hash：始终定位到历史页的对应提交
		if (hash) {
			setTab("history");
			setHistoryCommand(command);
			return;
		}
		// 2) 显式 tab 优先于 focusCommit：
		//    - tab:"changes"（如分支浮窗「提交…」带 focusCommit）→ 更改页并聚焦提交说明；
		//    - tab:"pr" → PR 表单（不因 focusCommit 被带去历史）；
		//    - tab:"history" → 历史页并聚焦/定位。
		if (command.tab === "pr") {
			setTab("pr");
			return;
		}
		if (command.tab === "changes") {
			setTab("changes");
			if (command.focusCommit) setChangesCommand(command);
			return;
		}
		if (command.tab === "history") {
			setTab("history");
			setHistoryCommand(command);
			return;
		}
		// 3) 兼容无 tab 的 focusCommit：定位到历史提交列表
		if (command.focusCommit) {
			setTab("history");
			setHistoryCommand(command);
		}
	}, [command]);

	const handleHistoryCommandHandled = useCallback((commandId: number) => {
		setHistoryCommand((prev) => (prev && prev.id === commandId ? null : prev));
	}, []);
	const handleChangesCommandHandled = useCallback((commandId: number) => {
		setChangesCommand((prev) => (prev && prev.id === commandId ? null : prev));
	}, []);

	// ---------- 顶栏写操作（仅显式点击；执行前占锁） ----------
	const runPush = useCallback(async () => {
		if (!info || !info.isRepo || !info.available) return;
		const targetCwd = cwdRef.current;
		const wasPublish = !info.upstream;
		const publishReady = Boolean(info.branch) && !info.detached && ((info.commits?.length ?? 0) > 0 || (info.unpublished ?? 0) > 0);
		const ready = wasPublish ? publishReady : info.ahead > 0;
		if (!ready) return;
		const lock = acquireWrite();
		if (!lock) return;
		setBusy("push");
		setNotice(null);
		const result = await runGitPush(targetCwd);
		if (!aliveRef.current || cwdRef.current !== targetCwd || lock !== writeTokenRef.current) return;
		releaseWrite(lock);
		setBusy(null);
		if (!result.ok || !result.data) {
			if (!result.aborted) setNotice({ tone: "error", text: result.error || t("actionFailed") });
			return;
		}
		if (result.data.info) applyInfo(result.data.info, targetCwd);
		setNotice({ tone: "ok", text: wasPublish ? t("publishDone") : t("pushDone") });
		notifyMutated();
	}, [acquireWrite, applyInfo, info, notifyMutated, releaseWrite, t]);

	const runPull = useCallback(async () => {
		if (!info || !info.isRepo || !info.available || !info.upstream) return;
		const targetCwd = cwdRef.current;
		const lock = acquireWrite();
		if (!lock) return;
		setBusy("pull");
		setNotice(null);
		const result = await runGitPull(targetCwd);
		if (!aliveRef.current || cwdRef.current !== targetCwd || lock !== writeTokenRef.current) return;
		releaseWrite(lock);
		setBusy(null);
		if (!result.ok || !result.data) {
			if (!result.aborted) setNotice({ tone: "error", text: result.error || t("actionFailed") });
			return;
		}
		if (result.data.info) applyInfo(result.data.info, targetCwd);
		setNotice({ tone: "ok", text: t("pullDone") });
		notifyMutated();
	}, [acquireWrite, applyInfo, info, notifyMutated, releaseWrite, t]);

	// ---------- … 菜单点击外部 / Escape 关闭 ----------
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

	const hasUpstream = Boolean(info?.upstream);
	const detached = Boolean(info?.detached) || !info?.branch;
	const publishReady = Boolean(info) && !detached && ((info?.commits?.length ?? 0) > 0 || (info?.unpublished ?? 0) > 0);
	const pushReady = Boolean(info?.isRepo) && !detached && (hasUpstream ? (info?.ahead ?? 0) > 0 : publishReady);
	const canPush = pushReady && !writeLocked;
	let pushTitle = t("push");
	if (info?.isRepo) {
		if (busy === "push") pushTitle = hasUpstream ? t("pushBusy") : t("publishBusy");
		else if (detached) pushTitle = t("detachedHead");
		else if (hasUpstream) pushTitle = pushReady ? `${t("push")} · ↑${info?.ahead ?? 0}` : t("pushUpToDate");
		else pushTitle = publishReady ? t("publishBranch") : t("publishNeedsCommit");
	}
	const githubRepo = normalizeGithubRepo(info?.githubRepo);
	const showAheadBehind = Boolean(info?.upstream) && ((info?.ahead ?? 0) > 0 || (info?.behind ?? 0) > 0);
	const changeCount = info ? (info.counts?.total ?? info.files?.length ?? 0) : 0;
	const showCount = Boolean(info?.isRepo) && !info?.statusError;
	const tabRefreshKey = `${String(gitRefreshKey ?? 0)}|${manualReload}`;

	const initialLoading = !info && !infoError;
	const tabScopeKey = info ? `${cwd}|${info.branch ?? ""}|${info.detached ? "detached" : "branch"}|${epoch}` : "";

	let content: ReactNode;
	if (!hasWorkspace) {
		content = (
			<StateView
				testId="git-workbench-no-workspace"
				icon={<IconGitOutline16 size={22} />}
				title={t("noWorkspace")}
				hint={t("noWorkspaceHint")}
			/>
		);
	} else if (initialLoading) {
		content = (
			<div className={css.stateWrap} role="status" data-testid="git-workbench-loading">
				<span className={css.stateIcon} aria-hidden="true">
					<IconRefreshOutline14 size={18} className="piweb-spin" />
				</span>
				<span className={css.stateHint}>{t("loadingStatus")}</span>
			</div>
		);
	} else if (!info) {
		content = (
			<StateView
				testId="git-workbench-error"
				tone="error"
				icon={<IconWarningOutline16 size={22} />}
				title={infoErrorText || t("loadFailed")}
				action={
					<button type="button" className={css.retryBtn} data-testid="git-workbench-retry" onClick={refreshNow}>
						{t("retry")}
					</button>
				}
			/>
		);
	} else if (!info.available) {
		content = (
			<StateView
				testId="git-workbench-unavailable"
				icon={<IconGitOutline16 size={22} />}
				title={t("gitUnavailable")}
				hint={t("gitUnavailableHint")}
			/>
		);
	} else if (!info.isRepo) {
		content = (
			<StateView
				testId="git-workbench-not-repo"
				icon={<IconGitOutline16 size={22} />}
				title={t("notRepo")}
				hint={t("notRepoHint")}
			/>
		);
	} else {
		content = (
			<>
				<div className={css.topBar} data-testid="git-workbench-topbar">
					<div className={css.branchArea}>
						<GitBranchMenu
							key={cwd}
							cwd={cwd}
							info={info}
							branches={branches}
							t={t}
							disabled={writeLocked}
							acquireWrite={acquireWrite}
							releaseWrite={releaseWrite}
							onSwitched={handleBranchSwitched}
						/>
						{showAheadBehind && (
							<span
								className={css.upstreamBadge}
								data-testid="git-workbench-ahead-behind"
								title={t("aheadBehindAria", { ahead: info.ahead ?? 0, behind: info.behind ?? 0 })}
							>
								<span>↑{info.ahead ?? 0}</span>
								<span>↓{info.behind ?? 0}</span>
							</span>
						)}
					</div>
					<div className={css.topActions}>
						<button
							type="button"
							className={css.primaryBtn}
							data-testid="git-workbench-push-btn"
							data-kind={hasUpstream ? "push" : "publish"}
							disabled={!canPush}
							title={pushTitle}
							onClick={() => void runPush()}
						>
							{busy === "push" && <IconRefreshOutline14 size={12} className="piweb-spin" aria-hidden="true" />}
							<span className={css.primaryBtnText}>
								{busy === "push"
									? hasUpstream
										? t("pushBusy")
										: t("publishBusy")
									: hasUpstream
										? t("push")
										: t("publishBranch")}
							</span>
						</button>
						<div className={css.menuWrap} ref={menuWrapRef}>
							<button
								type="button"
								className={css.ghostBtn}
								data-testid="git-workbench-actions-btn"
								aria-label={t("actionsMenu")}
								aria-haspopup="menu"
								aria-expanded={menuOpen}
								title={t("actionsMenu")}
								onClick={() => setMenuOpen((open) => !open)}
							>
								<IconEllipsisOutline16 size={15} aria-hidden="true" />
							</button>
							{menuOpen && (
								<div className={css.actionMenu} role="menu" aria-label={t("actionsMenu")} data-testid="git-workbench-actions-menu">
									<button
										type="button"
										role="menuitem"
										className={css.menuItem}
										data-testid="git-workbench-refresh-menu-item"
										onClick={() => {
											setMenuOpen(false);
											refreshNow();
										}}
									>
										<IconRefreshOutline14 size={13} aria-hidden="true" />
										<span>{t("refresh")}</span>
									</button>
									<button
										type="button"
										role="menuitem"
										className={css.menuItem}
										data-testid="git-workbench-pull-btn"
										disabled={!info.upstream || writeLocked}
										title={!info.upstream ? t("pullNeedsUpstream") : t("pull")}
										onClick={() => {
											setMenuOpen(false);
											void runPull();
										}}
									>
										{busy === "pull" ? (
											<IconRefreshOutline14 size={13} className="piweb-spin" aria-hidden="true" />
										) : (
											<IconDownloadOutline16 size={13} aria-hidden="true" />
										)}
										<span>{busy === "pull" ? t("pullBusy") : t("pull")}</span>
									</button>
									{githubRepo && (
										<a
											className={css.menuItem}
											data-testid="git-workbench-github-link"
											href={`https://github.com/${githubRepo}`}
											target="_blank"
											rel="noopener noreferrer"
											role="menuitem"
											onClick={() => setMenuOpen(false)}
										>
											<IconExternalLink12 size={12} aria-hidden="true" />
											<span>{t("openOnGithub")}</span>
										</a>
									)}
								</div>
							)}
						</div>
					</div>
				</div>

				{notice && (
					<div className={css.bannerWrap}>
						<NoticeBanner
							notice={notice}
							onDismiss={() => setNotice(null)}
							dismissLabel={t("dismiss")}
							testId="git-workbench-action-notice"
						/>
					</div>
				)}
				{refreshErrorText && (
					<div className={css.bannerWrap} role="alert" data-testid="git-workbench-refresh-error">
						<NoticeBanner notice={{ tone: "error", text: refreshErrorText }}>
							<button type="button" className={css.inlineRetry} onClick={refreshNow}>
								{t("retry")}
							</button>
						</NoticeBanner>
					</div>
				)}

				<div className={css.subBar}>
					<div className={css.segmented} role="tablist" aria-label={t("tabsAria")}>
						<button
							type="button"
							role="tab"
							className={css.segBtn}
							data-testid="git-workbench-tab-changes"
							aria-selected={tab === "changes"}
							aria-label={showCount ? t("tabChangesAria", { n: changeCount }) : t("tabChanges")}
							onClick={() => setTab("changes")}
						>
							<span>{t("tabChanges")}</span>
							{showCount && changeCount > 0 && (
								<span className={css.segCount} data-testid="git-workbench-changes-count">
									{changeCount}
								</span>
							)}
						</button>
						<button
							type="button"
							role="tab"
							className={css.segBtn}
							data-testid="git-workbench-tab-history"
							aria-selected={tab === "history"}
							onClick={() => setTab("history")}
						>
							<span>{t("tabHistory")}</span>
						</button>
						<button
							type="button"
							role="tab"
							className={css.segBtn}
							data-testid="git-workbench-tab-pr"
							aria-selected={tab === "pr"}
							onClick={() => setTab("pr")}
						>
							<span>{t("tabPr")}</span>
						</button>
					</div>
					<div className={css.subTools}>
						{tab === "history" ? (
							<div className={css.scopeToggle} role="group" aria-label={t("scopeAria")} data-testid="git-workbench-history-scope">
								<button
									type="button"
									className={css.scopeBtn}
									data-testid="git-workbench-history-scope-current"
									aria-pressed={historyScope === "current"}
									data-active={historyScope === "current" ? "true" : "false"}
									onClick={() => setHistoryScope("current")}
								>
									{t("scopeCurrent")}
								</button>
								<button
									type="button"
									className={css.scopeBtn}
									data-testid="git-workbench-history-scope-all"
									aria-pressed={historyScope === "all"}
									data-active={historyScope === "all" ? "true" : "false"}
									onClick={() => setHistoryScope("all")}
								>
									{t("scopeAll")}
								</button>
							</div>
						) : (
							<button
								type="button"
								className={css.ghostBtn}
								data-testid="git-workbench-refresh-btn"
								aria-label={t("refresh")}
								title={t("refresh")}
								disabled={infoLoading}
								onClick={refreshNow}
							>
								<IconRefreshOutline14 size={13} className={infoLoading ? "piweb-spin" : undefined} aria-hidden="true" />
							</button>
						)}
					</div>
				</div>

				<div className={css.body}>
					<div key={tabScopeKey} className={css.panes} data-testid="git-workbench-panes">
						<div className={css.pane} hidden={tab !== "changes"} data-testid="git-workbench-pane-changes">
							<GitChangesTab
								active={active && tab === "changes"}
								cwd={cwd}
								info={info}
								t={t}
								onOpenGitDiff={onOpenGitDiff}
								onInfoUpdate={(next) => applyInfo(next, cwdRef.current)}
								onMutated={notifyMutated}
								writeLocked={writeLocked}
								acquireWrite={acquireWrite}
								releaseWrite={releaseWrite}
								command={changesCommand}
								onCommandHandled={handleChangesCommandHandled}
							/>
						</div>
						<div className={css.pane} hidden={tab !== "history"} data-testid="git-workbench-pane-history">
							<GitHistoryTab
								active={active && tab === "history"}
								cwd={cwd}
								info={info}
								refreshKey={tabRefreshKey}
								scope={historyScope}
								onScopeChange={setHistoryScope}
								command={historyCommand}
								onCommandHandled={handleHistoryCommandHandled}
								t={t}
								onOpenGitDiff={onOpenGitDiff}
								onShowChanges={() => setTab("changes")}
							/>
						</div>
						<div className={css.pane} hidden={tab !== "pr"} data-testid="git-workbench-pane-pr">
							<GitPrTab
								active={active && tab === "pr"}
								cwd={cwd}
								info={info}
								branches={branches}
								refreshKey={tabRefreshKey}
								t={t}
								onMutated={notifyMutated}
								writeLocked={writeLocked}
								acquireWrite={acquireWrite}
								releaseWrite={releaseWrite}
							/>
						</div>
					</div>
				</div>
			</>
		);
	}

	const stateAttr = !hasWorkspace
		? "no-workspace"
		: initialLoading
			? "loading"
			: !info
				? "error"
				: !info.available
					? "unavailable"
					: !info.isRepo
						? "not-repo"
						: "ready";

	return (
		<div
			className={css.root}
			data-testid="git-workbench"
			data-tab={tab}
			data-state={stateAttr}
			data-active={active ? "true" : "false"}
		>
			{content}
		</div>
	);
}

function StateView({
	testId,
	icon,
	title,
	hint,
	action,
	tone,
}: {
	testId: string;
	icon: ReactNode;
	title: string;
	hint?: string;
	action?: ReactNode;
	tone?: "error";
}) {
	return (
		<div className={css.stateWrap} data-testid={testId} data-tone={tone} role={tone === "error" ? "alert" : "status"}>
			<span className={css.stateIcon} aria-hidden="true">
				{icon}
			</span>
			<span className={css.stateTitle}>{title}</span>
			{hint && <span className={css.stateHint}>{hint}</span>}
			{action}
		</div>
	);
}
