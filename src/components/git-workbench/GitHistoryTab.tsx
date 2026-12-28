"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	IconChevronDown14,
	IconChevronRight14,
	IconCloseOutline14,
	IconRefreshOutline14,
	IconSearchOutline16,
} from "@/components/icons";
import type { GitWorkbenchI18nKey, GitWorkbenchTranslate } from "@/i18n-git-workbench";
import { formatRelativeAgo, normalizeTimestamp } from "@/lib/kettu-board-client";
import type { GitDiffOpenTarget } from "@/lib/types";
import { fetchGitCommitFiles, fetchGitHistory } from "./api";
import { filterHistoryCommits, findCommitByHash } from "./history";
import { NoticeBanner } from "./parts";
import type {
	GitHistoryScope,
	GitWorkbenchCommand,
	WorkbenchCommitFile,
	WorkbenchGitCommit,
	WorkbenchGitInfo,
} from "./types";
import css from "./GitWorkbench.module.css";

const HISTORY_PAGE_SIZE = 80;
const MAX_AUTO_LOADS = 12;
const EMPTY_COMMITS: WorkbenchGitCommit[] = [];

const COMMIT_FILE_STATUS_KEYS: Record<string, GitWorkbenchI18nKey> = {
	A: "commitFileStatusA",
	M: "commitFileStatusM",
	D: "commitFileStatusD",
	R: "commitFileStatusR",
	C: "commitFileStatusC",
};

interface HistoryState {
	key: string;
	commits: WorkbenchGitCommit[];
	hasMore: boolean;
	status: "loading" | "ready" | "error";
	error: string;
	loadingMore: boolean;
	loadMoreError: string;
}

interface CommitFilesState {
	hash: string;
	loading: boolean;
	error: string;
	files: WorkbenchCommitFile[];
}

const INITIAL_HISTORY: HistoryState = {
	key: "",
	commits: [],
	hasMore: false,
	status: "loading",
	error: "",
	loadingMore: false,
	loadMoreError: "",
};

export interface GitHistoryTabProps {
	active: boolean;
	cwd: string;
	info: WorkbenchGitInfo;
	refreshKey: string | number;
	scope: GitHistoryScope;
	onScopeChange: (scope: GitHistoryScope) => void;
	command: GitWorkbenchCommand | null;
	onCommandHandled: (commandId: number) => void;
	t: GitWorkbenchTranslate;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	onShowChanges: () => void;
}

/**
 * 历史页：蓝色时间线 + 顶部「未提交的更改」行、提交消息/refs 徽标/作者首字头像/相对时间、
 * 此分支/全部与搜索、加载更多；点提交展开文件列表，点文件走既有 commit diff 预览。
 * 同时响应外部指令定位提交（hash / focusCommit），同页重按会重新滚动并聚焦。
 */
export function GitHistoryTab({
	active,
	cwd,
	info,
	refreshKey,
	scope,
	onScopeChange,
	command,
	onCommandHandled,
	t,
	onOpenGitDiff,
	onShowChanges,
}: GitHistoryTabProps) {
	const [query, setQuery] = useState("");
	const [retrySeq, setRetrySeq] = useState(0);
	const [hist, setHist] = useState<HistoryState>(INITIAL_HISTORY);
	const [expandedHash, setExpandedHash] = useState<string | null>(null);
	const [highlightHash, setHighlightHash] = useState<string | null>(null);
	const [commitFiles, setCommitFiles] = useState<CommitFilesState | null>(null);
	const [filesRetrySeq, setFilesRetrySeq] = useState(0);
	const [locateError, setLocateError] = useState("");
	const [pendingLocate, setPendingLocate] = useState<{ token: number; hash: string; triedAll: boolean } | null>(null);
	const [locateFocus, setLocateFocus] = useState<{ token: number; hash: string } | null>(null);
	const [pendingFocusList, setPendingFocusList] = useState<number | null>(null);

	const dataKey = `${cwd}|${scope}|${String(refreshKey)}|${retrySeq}`;
	const dataKeyRef = useRef(dataKey);
	dataKeyRef.current = dataKey;
	const histRef = useRef(hist);
	histRef.current = hist;
	const aliveRef = useRef(true);
	const loadingMoreRef = useRef(false);
	const filesCacheRef = useRef(new Map<string, WorkbenchCommitFile[]>());
	const commandRef = useRef<number | null>(null);
	const autoLoadsRef = useRef(0);
	const timelineRef = useRef<HTMLDivElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	// ---------- 首次加载 / scope / 刷新 / 重试 ----------
	useEffect(() => {
		if (!active) return;
		const controller = new AbortController();
		const requestKey = dataKey;
		setHist({
			key: requestKey,
			commits: [],
			hasMore: false,
			status: "loading",
			error: "",
			loadingMore: false,
			loadMoreError: "",
		});
		void fetchGitHistory(cwd, { scope, skip: 0, limit: HISTORY_PAGE_SIZE }, controller.signal).then((result) => {
			if (!aliveRef.current || controller.signal.aborted || dataKeyRef.current !== requestKey) return;
			if (result.aborted) return;
			if (result.ok && result.data) {
				setHist({
					key: requestKey,
					commits: result.data.commits ?? [],
					hasMore: Boolean(result.data.hasMore),
					status: "ready",
					error: "",
					loadingMore: false,
					loadMoreError: "",
				});
			} else {
				setHist({
					key: requestKey,
					commits: [],
					hasMore: false,
					status: "error",
					error: result.error || "",
					loadingMore: false,
					loadMoreError: "",
				});
			}
		});
		return () => controller.abort();
	}, [active, cwd, scope, refreshKey, dataKey]);

	// scope / 仓库变化时清理临时高亮与定位错误（定位中的 pending 保留，交由 scope=all 回退继续）
	useEffect(() => {
		setExpandedHash(null);
		setHighlightHash(null);
		setLocateError("");
	}, [scope, cwd]);

	const current = hist.key === dataKey ? hist : null;
	const status: "loading" | "ready" | "error" | "idle" = current ? current.status : active ? "loading" : "idle";
	const commits = current?.commits ?? EMPTY_COMMITS;

	const loadMore = useCallback(async () => {
		if (loadingMoreRef.current) return;
		const requestKey = dataKeyRef.current;
		const snapshot = histRef.current;
		if (snapshot.key !== requestKey || snapshot.status !== "ready" || !snapshot.hasMore) return;
		const skip = snapshot.commits.length;
		loadingMoreRef.current = true;
		setHist((prev) => (prev.key === requestKey ? { ...prev, loadingMore: true, loadMoreError: "" } : prev));
		const result = await fetchGitHistory(cwd, { scope, skip, limit: HISTORY_PAGE_SIZE });
		loadingMoreRef.current = false;
		if (!aliveRef.current || dataKeyRef.current !== requestKey) return;
		if (!result.ok || !result.data) {
			if (result.aborted) {
				setHist((prev) => (prev.key === requestKey ? { ...prev, loadingMore: false } : prev));
				return;
			}
			setHist((prev) =>
				prev.key === requestKey ? { ...prev, loadingMore: false, loadMoreError: result.error || "" } : prev,
			);
			return;
		}
		const incoming = result.data.commits ?? [];
		const nextHasMore = Boolean(result.data.hasMore);
		setHist((prev) => {
			if (prev.key !== requestKey) return prev;
			const seen = new Set(prev.commits.map((commit) => commit.hash));
			const appended = incoming.filter((commit) => !seen.has(commit.hash));
			return {
				...prev,
				commits: [...prev.commits, ...appended],
				hasMore: nextHasMore,
				loadingMore: false,
				loadMoreError: "",
			};
		});
	}, [cwd, scope]);

	// ---------- 外部定位指令（切换已由外层处理，这里负责定位/聚焦） ----------
	useEffect(() => {
		if (!command) return;
		const wantsListFocus = command.focusCommit === true || (!command.hash && command.tab === "history");
		if (!command.hash && !wantsListFocus) return;
		if (commandRef.current === command.id) return;
		commandRef.current = command.id;
		onCommandHandled(command.id);
		setQuery("");
		setLocateError("");
		autoLoadsRef.current = 0;
		const hash = typeof command.hash === "string" ? command.hash.trim() : "";
		if (hash) {
			setPendingFocusList(null);
			setPendingLocate({ token: command.id, hash, triedAll: false });
		} else if (wantsListFocus) {
			setPendingLocate(null);
			setPendingFocusList(command.id);
		}
	}, [command, onCommandHandled]);

	useEffect(() => {
		if (!pendingLocate || !active) return;
		if (status === "loading" || status === "idle") return;
		if (status === "error") {
			setLocateError(t("locateFailed"));
			setPendingLocate(null);
			return;
		}
		if (current?.loadingMore) return;
		const found = findCommitByHash(commits, pendingLocate.hash);
		if (found) {
			setExpandedHash(found.hash);
			setHighlightHash(found.hash);
			setLocateFocus({ token: pendingLocate.token, hash: found.hash });
			setPendingLocate(null);
			return;
		}
		if (current?.hasMore) {
			if (autoLoadsRef.current < MAX_AUTO_LOADS) {
				autoLoadsRef.current += 1;
				void loadMore();
			} else {
				setLocateError(t("locateNotFound", { hash: pendingLocate.hash }));
				setPendingLocate(null);
			}
			return;
		}
		if (scope === "current" && !pendingLocate.triedAll) {
			autoLoadsRef.current = 0;
			setPendingLocate({ ...pendingLocate, triedAll: true });
			onScopeChange("all");
			return;
		}
		setLocateError(t("locateNotFound", { hash: pendingLocate.hash }));
		setPendingLocate(null);
	}, [pendingLocate, active, status, current, commits, scope, loadMore, onScopeChange, t]);

	// 定位成功后滚动到提交、高亮并聚焦（同一提交重按会拿到新 token 再执行一次）
	useEffect(() => {
		if (!locateFocus || !active) return;
		const root = timelineRef.current;
		if (!root) return;
		const element = root.querySelector<HTMLButtonElement>(`[data-testid="git-workbench-commit-${locateFocus.hash}"]`);
		if (!element) return;
		const token = locateFocus.token;
		const run = () => {
			if (!aliveRef.current) return;
			element.scrollIntoView?.({ block: "center" });
			element.focus({ preventScroll: true });
			setLocateFocus((prev) => (prev && prev.token === token ? null : prev));
		};
		if (typeof requestAnimationFrame === "function") {
			const raf = requestAnimationFrame(run);
			return () => cancelAnimationFrame(raf);
		}
		const timer = setTimeout(run, 0);
		return () => clearTimeout(timer);
	}, [locateFocus, active]);

	// focusCommit（无 hash）：聚焦列表第一条提交；没有提交时把焦点放到搜索框
	useEffect(() => {
		if (pendingFocusList === null || !active) return;
		if (status === "loading" || status === "idle") return;
		if (status === "error") {
			setLocateError(t("locateFailed"));
			setPendingFocusList(null);
			return;
		}
		const token = pendingFocusList;
		const run = () => {
			if (!aliveRef.current) return;
			const first = timelineRef.current?.querySelector<HTMLButtonElement>('button[data-commit-row="true"]');
			if (first) {
				first.scrollIntoView?.({ block: "start" });
				first.focus({ preventScroll: true });
			} else {
				searchInputRef.current?.focus();
			}
			setPendingFocusList((prev) => (prev === token ? null : prev));
		};
		if (typeof requestAnimationFrame === "function") {
			const raf = requestAnimationFrame(run);
			return () => cancelAnimationFrame(raf);
		}
		const timer = setTimeout(run, 0);
		return () => clearTimeout(timer);
	}, [pendingFocusList, active, status, t]);

	// ---------- 提交文件列表 ----------
	useEffect(() => {
		if (!active || !expandedHash) return;
		const hash = expandedHash;
		const cached = filesCacheRef.current.get(hash);
		if (cached) {
			setCommitFiles({ hash, loading: false, error: "", files: cached });
			return;
		}
		const controller = new AbortController();
		let mounted = true;
		setCommitFiles({ hash, loading: true, error: "", files: [] });
		void fetchGitCommitFiles(cwd, hash, controller.signal).then((result) => {
			if (!mounted || controller.signal.aborted) return;
			if (result.ok && result.data) {
				const files = result.data.files ?? [];
				filesCacheRef.current.set(hash, files);
				setCommitFiles({ hash, loading: false, error: "", files });
			} else if (!result.aborted) {
				setCommitFiles({ hash, loading: false, error: result.error || "", files: [] });
			}
		});
		return () => {
			mounted = false;
			controller.abort();
		};
	}, [active, cwd, expandedHash, filesRetrySeq]);

	const filtered = useMemo(() => filterHistoryCommits(commits, query), [commits, query]);
	const now = Date.now();
	const timeLabels = useMemo(
		() => ({
			justNow: t("justNow"),
			minutesAgo: t("minutesAgo"),
			hoursAgo: t("hoursAgo"),
			daysAgo: t("daysAgo"),
		}),
		[t],
	);

	const toggleCommit = (commit: WorkbenchGitCommit) => {
		setHighlightHash(null);
		setExpandedHash((prev) => (prev === commit.hash ? null : commit.hash));
	};

	const openCommitFile = (commit: WorkbenchGitCommit, file: WorkbenchCommitFile) => {
		if (!onOpenGitDiff) return;
		onOpenGitDiff({
			path: file.path,
			...(file.from ? { from: file.from } : {}),
			mode: "commit",
			hash: commit.hash,
			label: `${commit.hash} ${commit.subject}`,
		});
	};

	const uncommittedCount = info.statusError ? 0 : (info.counts?.total ?? info.files?.length ?? 0);
	const retryHistory = () => setRetrySeq((value) => value + 1);

	return (
		<div className={css.historyPane} data-testid="git-workbench-history">
			<div className={css.historySearchRow}>
				<div className={css.searchBox}>
					<IconSearchOutline16 size={13} className={css.searchIcon} aria-hidden="true" />
					<input
						ref={searchInputRef}
						type="text"
						className={css.searchInput}
						data-testid="git-workbench-history-search"
						placeholder={t("historySearchPlaceholder")}
						aria-label={t("historySearchAria")}
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setPendingLocate(null);
						}}
					/>
					{query.length > 0 && (
						<button
							type="button"
							className={css.searchClear}
							data-testid="git-workbench-history-search-clear"
							aria-label={t("historyClearSearch")}
							title={t("historyClearSearch")}
							onClick={() => setQuery("")}
						>
							<IconCloseOutline14 size={11} aria-hidden="true" />
						</button>
					)}
				</div>
			</div>

			{locateError && (
				<div className={css.historyBanner}>
					<NoticeBanner
						notice={{ tone: "warn", text: locateError }}
						onDismiss={() => setLocateError("")}
						dismissLabel={t("dismiss")}
						testId="git-workbench-history-locate-error"
					/>
				</div>
			)}

			<div className={css.timelineScroll} data-testid="git-workbench-history-scroll">
				<div className={css.timeline} ref={timelineRef} data-testid="git-workbench-timeline">
					<div className={css.timelineEntry}>
						<span className={css.timelineDot} data-empty={uncommittedCount === 0 ? "true" : undefined} aria-hidden="true" />
						<button
							type="button"
							className={css.uncommittedRow}
							data-testid="git-workbench-history-uncommitted"
							aria-label={t("uncommittedAria")}
							onClick={onShowChanges}
						>
							<span className={css.uncommittedLabel}>{t("uncommittedChanges")}</span>
							<span className={css.uncommittedMeta}>
								{info.statusError ? (
									<span className={css.uncommittedWarn}>{t("statusUnknown")}</span>
								) : uncommittedCount > 0 ? (
									<>
										<span>{t("uncommittedFileCount", { n: uncommittedCount })}</span>
										{(info.insertions ?? 0) > 0 && <span className={css.statAdd}>+{info.insertions}</span>}
										{(info.deletions ?? 0) > 0 && <span className={css.statDel}>−{info.deletions}</span>}
									</>
								) : (
									<span>{t("uncommittedClean")}</span>
								)}
							</span>
							<IconChevronRight14 size={12} className={css.uncommittedChevron} aria-hidden="true" />
						</button>
					</div>

					{status === "loading" || status === "idle" ? (
						<div className={css.historyLoading} role="status" data-testid="git-workbench-history-loading">
							<IconRefreshOutline14 size={13} className="piweb-spin" aria-hidden="true" />
							<span>{t("loadingMore")}</span>
						</div>
					) : status === "error" ? (
						<div className={css.errorCard} role="alert" data-testid="git-workbench-history-error">
							<span className={css.errorText}>
								{t("historyLoadFailed", { error: current?.error ? current.error : t("actionFailed") })}
							</span>
							<button type="button" className={css.linkBtn} data-testid="git-workbench-history-retry" onClick={retryHistory}>
								{t("retry")}
							</button>
						</div>
					) : filtered.length === 0 ? (
						<div className={css.emptyInline} data-testid="git-workbench-history-empty">
							{query.trim() ? t("historyNoMatches") : t("historyEmpty")}
						</div>
					) : (
						filtered.map((commit) => {
							const expanded = expandedHash === commit.hash;
							const refs = commit.refs ?? [];
							const timestamp = normalizeTimestamp(commit.timestamp);
							const timeText = timestamp ? formatRelativeAgo(timestamp, now, timeLabels) : (commit.relative ?? "");
							const authorName = commit.author.trim() || "—";
							const avatar = Array.from(commit.author.trim())[0]?.toUpperCase() ?? "?";
							const details = commitFiles && commitFiles.hash === commit.hash ? commitFiles : null;
							return (
								<div className={css.timelineEntry} key={commit.hash} data-commit-hash={commit.hash}>
									<span className={css.timelineDot} data-active={highlightHash === commit.hash ? "true" : undefined} aria-hidden="true" />
									<div className={css.commitCard}>
										<button
											type="button"
											className={css.commitHead}
											data-testid={`git-workbench-commit-${commit.hash}`}
											data-commit-row="true"
											data-highlighted={highlightHash === commit.hash ? "true" : undefined}
											aria-expanded={expanded}
											aria-label={t("commitRowAria", { hash: commit.hash, subject: commit.subject })}
											onClick={() => toggleCommit(commit)}
										>
											<span className={css.commitMain}>
												<span className={css.commitSubject}>{commit.subject}</span>
												{refs.length > 0 && (
													<span className={css.refsRow}>
														{refs.map((ref) => {
															const isTag = ref.toLowerCase().startsWith("tag:");
															const refLabel = isTag ? ref.slice(4).trim() : ref;
															return (
																<span key={ref} className={css.refBadge} data-kind={isTag ? "tag" : "branch"} title={refLabel}>
																	{refLabel}
																</span>
															);
														})}
													</span>
												)}
												<span className={css.commitMeta}>
													<span className={css.avatar} aria-hidden="true">
														{avatar}
													</span>
													<span className={css.authorName} title={commit.author}>
														{authorName}
													</span>
													<span className={css.commitHash}>{commit.hash}</span>
													{timeText && <span className={css.commitTime}>{timeText}</span>}
												</span>
											</span>
											<span className={css.commitChevron} data-open={expanded} aria-hidden="true">
												<IconChevronDown14 size={12} />
											</span>
										</button>
										{expanded && (
											<div className={css.commitDetails} data-testid={`git-workbench-commit-details-${commit.hash}`}>
												{details === null || details.loading ? (
													<div className={css.commitFilesState} role="status" data-testid="git-workbench-commit-files-loading">
														<IconRefreshOutline14 size={12} className="piweb-spin" aria-hidden="true" />
														<span>{t("commitFilesLoading")}</span>
													</div>
												) : details.error ? (
													<div className={css.commitFilesError} role="alert" data-testid="git-workbench-commit-files-error">
														<span>{t("commitFilesFailed", { error: details.error })}</span>
														<button
															type="button"
															className={css.linkBtn}
															data-testid="git-workbench-commit-files-retry"
															onClick={() => setFilesRetrySeq((value) => value + 1)}
														>
															{t("retry")}
														</button>
													</div>
												) : details.files.length === 0 ? (
													<div className={css.commitFilesState} data-testid="git-workbench-commit-files-empty">
														{t("commitFilesEmpty")}
													</div>
												) : (
													<>
														<div className={css.commitDetailsHead}>
															<span>{t("commitFilesCount", { n: details.files.length })}</span>
														</div>
														{details.files.map((file) => {
															const badgeLabel = t(COMMIT_FILE_STATUS_KEYS[file.status] ?? "commitFileStatusM");
															const body = (
																<>
																	<span className={css.commitFileBadge} data-status={file.status} title={badgeLabel} aria-label={badgeLabel}>
																		{file.status}
																	</span>
																	<span
																		className={css.commitFilePath}
																		title={file.from ? `${file.from} → ${file.path}` : file.path}
																	>
																		{file.from ? <span className={css.commitFileFrom}>{file.from} → </span> : null}
																		{file.path}
																	</span>
																	<span className={css.commitFileStats}>
																		{file.binary ? (
																			<span className={css.binaryTag}>{t("binary")}</span>
																		) : (
																			<>
																				{file.add > 0 && <span className={css.statAdd}>+{file.add}</span>}
																				{file.del > 0 && <span className={css.statDel}>−{file.del}</span>}
																			</>
																		)}
																	</span>
																</>
															);
															return onOpenGitDiff ? (
																<button
																	key={`${file.status}:${file.from ?? ""}:${file.path}`}
																	type="button"
																	className={css.commitFileBtn}
																	data-testid={`git-workbench-commit-file-${file.path}`}
																	onClick={() => openCommitFile(commit, file)}
																>
																	{body}
																</button>
															) : (
																<div
																	key={`${file.status}:${file.from ?? ""}:${file.path}`}
																	className={css.commitFileRow}
																	data-testid={`git-workbench-commit-file-${file.path}`}
																>
																	{body}
																</div>
															);
														})}
													</>
												)}
											</div>
										)}
									</div>
								</div>
							);
						})
					)}

					{status === "ready" && current?.hasMore && (
						<div className={css.loadMoreWrap}>
							{current.loadMoreError && (
								<div className={css.inlineError} role="alert" data-testid="git-workbench-load-more-error">
									{t("loadMoreFailed", { error: current.loadMoreError })}
								</div>
							)}
							<button
								type="button"
								className={css.loadMoreBtn}
								data-testid="git-workbench-load-more"
								disabled={current.loadingMore}
								onClick={() => void loadMore()}
							>
								{current.loadingMore ? t("loadingMore") : t("loadMore")}
							</button>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
