"use client";

import { clientFetch as fetch } from "@/lib/client-fetch";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { GitDiffOpenTarget } from "@/lib/types";
import {
	IconAlertCircle14,
	IconCheckOutline14,
	IconChevronDown14,
	IconCloseOutline14,
	IconCopyOutline16,
	IconFolderClose16,
	IconGripVertical14,
	IconLaptopOutline16,
	IconRefreshOutline14,
	IconTerminalOutline14,
} from "@/components/icons";
import { fetchCoalescedJson } from "@/lib/git-client-cache";
import { useI18n } from "@/i18n";
import {
	closeTerminalTab,
	refreshTerminalState,
	retainTerminalStream,
	terminalsForScope,
	useTerminalStore,
} from "@/lib/terminal-client";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";
import { safeLocalStorage } from "@/lib/browser-storage";
import { copyText } from "@/lib/clipboard";
import { fileIconSrc } from "@/lib/file-icons";
import { fmtDuration } from "@/lib/format";
import {
	DEFAULT_OVERVIEW_ORDER,
	OVERVIEW_SECTION_IDS,
	deriveOverviewOutputs,
	deriveOverviewProgress,
	isDefaultOverviewOrder,
	moveOverviewSection,
	resolveOverviewOrder,
	type OverviewGitFile,
	type OverviewOutputItem,
	type OverviewSectionId,
	type OverviewStepItem,
	type OverviewToolSnapshot,
} from "@/lib/overview-data";
import { displayToolName } from "@/lib/process-format";
import type { TrajEntry, WebMessage } from "@/lib/types";

const ORDER_STORAGE_KEY = "piweb.overviewOrder";
const COLLAPSED_STORAGE_KEY = "piweb.overviewCollapsed";
const PREVIEW_LIMIT = 5;

interface OverviewGitInfo {
	available?: boolean;
	isRepo?: boolean;
	root?: string | null;
	files?: OverviewGitFile[];
	statusError?: string;
}

interface OverviewGithubIdentity {
	login: string;
	name?: string;
	avatar?: string;
	url?: string;
	repo?: string;
}

const GIT_KIND_META: Record<OverviewGitFile["kind"], { badge: string; color: string }> = {
	modified: { badge: "M", color: "var(--dsw-warn)" },
	added: { badge: "A", color: "var(--dsw-success)" },
	deleted: { badge: "D", color: "var(--dsw-danger)" },
	renamed: { badge: "R", color: "var(--dsw-accent)" },
	untracked: { badge: "?", color: "var(--dsw-label-caption)" },
	conflict: { badge: "!", color: "var(--dsw-danger)" },
};

function isOverviewSection(value: unknown): value is OverviewSectionId {
	return typeof value === "string" && (OVERVIEW_SECTION_IDS as readonly string[]).includes(value);
}

function readSavedOrder(): OverviewSectionId[] {
	try {
		const raw = safeLocalStorage.getItem(ORDER_STORAGE_KEY);
		if (!raw) return [...DEFAULT_OVERVIEW_ORDER];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [...DEFAULT_OVERVIEW_ORDER];
		return resolveOverviewOrder(parsed.filter((item): item is string => typeof item === "string"));
	} catch {
		return [...DEFAULT_OVERVIEW_ORDER];
	}
}

function readSavedCollapsed(): Partial<Record<OverviewSectionId, boolean>> {
	try {
		const raw = safeLocalStorage.getItem(COLLAPSED_STORAGE_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		const result: Partial<Record<OverviewSectionId, boolean>> = {};
		if (Array.isArray(parsed)) {
			for (const id of parsed) {
				if (isOverviewSection(id)) result[id] = true;
			}
			return result;
		}
		if (parsed && typeof parsed === "object") {
			for (const id of OVERVIEW_SECTION_IDS) {
				if ((parsed as Record<string, unknown>)[id] === true) result[id] = true;
			}
		}
		return result;
	} catch {
		return {};
	}
}

function writeSavedOrder(order: readonly OverviewSectionId[]): void {
	try {
		if (isDefaultOverviewOrder(order)) safeLocalStorage.removeItem(ORDER_STORAGE_KEY);
		else safeLocalStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(order));
	} catch {
		/* ignore storage quota/access errors */
	}
}

function writeSavedCollapsed(collapsed: Partial<Record<OverviewSectionId, boolean>>): void {
	try {
		const list = OVERVIEW_SECTION_IDS.filter((id) => collapsed[id] === true);
		if (list.length === 0) safeLocalStorage.removeItem(COLLAPSED_STORAGE_KEY);
		else safeLocalStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(list));
	} catch {
		/* ignore storage quota/access errors */
	}
}

function workspaceBasename(cwd: string): string {
	const norm = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
	return norm.split("/").filter(Boolean).pop() ?? cwd;
}

function stepDurationText(step: OverviewStepItem): string | null {
	if (typeof step.durationMs === "number" && Number.isFinite(step.durationMs)) {
		return fmtDuration(step.durationMs);
	}
	if (
		typeof step.startedAt === "number"
		&& typeof step.endedAt === "number"
		&& step.endedAt >= step.startedAt
	) {
		return fmtDuration(step.endedAt - step.startedAt);
	}
	return null;
}

export interface OverviewPanelProps {
	cwd: string;
	workspaceName: string;
	hasSession: boolean;
	sessionKey?: string;
	messages?: WebMessage[];
	tools?: Record<string, OverviewToolSnapshot>;
	trajectory?: TrajEntry[];
	isStreaming?: boolean;
	workingMessage?: string | null;
	retryNotice?: string | null;
	compacting?: boolean;
	extensionStatuses?: Record<string, string>;
	gitRefreshKey?: number;
	onOpenFile?: (path: string) => void;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	onOpenTrajectory?: (toolCallId: string) => void;
	onOpenTerminal?: (terminalId?: string) => void;
	onClose: () => void;
}

const EMPTY_MESSAGES: WebMessage[] = [];
const EMPTY_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_TRAJECTORY: TrajEntry[] = [];
const EMPTY_STATUSES: Record<string, string> = {};

export function OverviewPanel({
	cwd,
	workspaceName,
	hasSession,
	sessionKey = "",
	messages = EMPTY_MESSAGES,
	tools = EMPTY_TOOLS,
	trajectory = EMPTY_TRAJECTORY,
	isStreaming = false,
	workingMessage = null,
	retryNotice = null,
	compacting = false,
	extensionStatuses = EMPTY_STATUSES,
	gitRefreshKey = 0,
	onOpenFile,
	onOpenGitDiff,
	onOpenTrajectory,
	onOpenTerminal,
	onClose,
}: OverviewPanelProps) {
	const { t } = useI18n();
	const panelId = useId();
	const terminalState = useTerminalStore();
	const terminalScopeKey = normalizeTerminalScopeKey(sessionKey, cwd);
	const backgroundTerminals = useMemo(
		() => (terminalScopeKey ? terminalsForScope(terminalState, terminalScopeKey) : []),
		[terminalState, terminalScopeKey],
	);
	const runningBgCount = backgroundTerminals.filter((item) => item.state === "running").length;

	const [sectionOrder, setSectionOrder] = useState<OverviewSectionId[]>(() => readSavedOrder());
	const [collapsed, setCollapsed] = useState<Partial<Record<OverviewSectionId, boolean>>>(() => readSavedCollapsed());
	const [stepsExpanded, setStepsExpanded] = useState(false);
	const [outputsExpanded, setOutputsExpanded] = useState(false);
	const [copiedPath, setCopiedPath] = useState(false);

	const [draggingId, setDraggingId] = useState<OverviewSectionId | null>(null);
	const draggingRef = useRef<OverviewSectionId | null>(null);
	const [dropTarget, setDropTarget] = useState<{ id: OverviewSectionId; after: boolean } | null>(null);
	const dragHandleRefs = useRef<Partial<Record<OverviewSectionId, HTMLButtonElement | null>>>({});

	const [gitInfo, setGitInfo] = useState<OverviewGitInfo | null>(null);
	const [githubIdentity, setGithubIdentity] = useState<OverviewGithubIdentity | null>(null);
	const [gitLoading, setGitLoading] = useState(false);
	const [gitError, setGitError] = useState("");
	const [localRefresh, setLocalRefresh] = useState(0);
	const gitReqRef = useRef<{ version: number; controller?: AbortController }>({ version: 0 });
	const githubReqRef = useRef<{ version: number; controller?: AbortController }>({ version: 0 });
	const prevCwdRef = useRef(cwd);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
		};
	}, []);

	useEffect(() => {
		setStepsExpanded(false);
		setOutputsExpanded(false);
	}, [cwd, hasSession, sessionKey]);

	const loadGitStatus = useCallback(async (targetCwd: string) => {
		gitReqRef.current.controller?.abort();
		const version = ++gitReqRef.current.version;
		if (!targetCwd) {
			setGitInfo(null);
			setGitError("");
			setGitLoading(false);
			return;
		}
		const controller = new AbortController();
		gitReqRef.current.controller = controller;
		const isCurrent = () => !controller.signal.aborted && gitReqRef.current.version === version;
		setGitLoading(true);
		setGitError("");
		try {
			const res = await fetch(`/api/git?cwd=${encodeURIComponent(targetCwd)}`, { signal: controller.signal, cache: "no-store" });
			if (!res || typeof res.json !== "function") return;
			const json = await res.json();
			if (!isCurrent()) return;
			if (!res.ok || !json?.success) throw new Error(json?.error || t.gitStatusUnknown);
			setGitInfo((json.data ?? null) as OverviewGitInfo | null);
		} catch (error) {
			if (!isCurrent()) return;
			setGitError(error instanceof Error ? error.message : t.gitStatusUnknown);
		} finally {
			if (isCurrent()) setGitLoading(false);
		}
	}, [t.gitStatusUnknown]);

	useEffect(() => {
		if (typeof EventSource === "undefined") return;
		return retainTerminalStream();
	}, []);

	useEffect(() => {
		if (!terminalScopeKey) return;
		void refreshTerminalState({ sessionPath: sessionKey, cwd, scopeKey: terminalScopeKey }).catch(() => {});
	}, [terminalScopeKey, sessionKey, cwd, localRefresh]);

	useEffect(() => {
		if (!terminalScopeKey || runningBgCount === 0) return;
		const timer = setInterval(() => {
			void refreshTerminalState({ sessionPath: sessionKey, cwd, scopeKey: terminalScopeKey }).catch(() => {});
		}, 3000);
		return () => clearInterval(timer);
	}, [terminalScopeKey, sessionKey, cwd, runningBgCount]);

	useEffect(() => {
		if (prevCwdRef.current !== cwd) {
			prevCwdRef.current = cwd;
			setGitInfo(null);
			setGithubIdentity(null);
			setGitError("");
		}
		void loadGitStatus(cwd);
		const req = gitReqRef.current;
		return () => {
			req.controller?.abort();
			req.version += 1;
		};
	}, [cwd, gitRefreshKey, localRefresh, loadGitStatus]);

	useEffect(() => {
		const githubReq = githubReqRef.current;
		githubReq.controller?.abort();
		const version = ++githubReq.version;
		if (!cwd || gitInfo?.isRepo !== true) {
			if (gitInfo?.isRepo === false || !cwd) setGithubIdentity(null);
			return;
		}
		const controller = new AbortController();
		githubReq.controller = controller;
		const isCurrent = () => !controller.signal.aborted && githubReq.version === version;
		const url = `/api/github?cwd=${encodeURIComponent(cwd)}`;
		void fetchCoalescedJson<{ ok: boolean; json: { success?: boolean; data?: { identity?: OverviewGithubIdentity | null } } | null }>(
			url,
			async (sharedSignal) => {
				const res = await fetch(url, { signal: sharedSignal });
				if (!res || typeof res.json !== "function") return { ok: false, json: null };
				return { ok: res.ok, json: await res.json() };
			},
			controller.signal,
		)
			.then(({ ok, json }) => {
				if (!isCurrent()) return;
				if (ok && json?.success && json.data?.identity) setGithubIdentity(json.data.identity);
				else setGithubIdentity(null);
			})
			.catch(() => {
				/* 身份只是装饰：拉不到只显示分支和上游，不报错 */
			});
		return () => {
			controller.abort();
			githubReq.version += 1;
		};
	}, [cwd, gitInfo?.isRepo, gitRefreshKey, localRefresh]);

	const handleRefresh = useCallback(() => {
		setLocalRefresh((n) => n + 1);
	}, []);

	const copyWorkspacePath = useCallback(() => {
		if (!cwd) return;
		void copyText(cwd).then((ok) => {
			if (!ok) return;
			setCopiedPath(true);
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
			copyTimerRef.current = setTimeout(() => setCopiedPath(false), 1600);
		});
	}, [cwd]);

	const toggleCollapsed = useCallback((id: OverviewSectionId) => {
		setCollapsed((prev) => {
			const next = { ...prev, [id]: !prev[id] };
			writeSavedCollapsed(next);
			return next;
		});
	}, []);

	const applyOrder = useCallback((next: OverviewSectionId[]) => {
		const resolved = resolveOverviewOrder(next);
		setSectionOrder(resolved);
		writeSavedOrder(resolved);
	}, []);

	const clearDrag = useCallback(() => {
		draggingRef.current = null;
		setDraggingId(null);
		setDropTarget(null);
	}, []);

	const resolveDropAfter = (targetId: OverviewSectionId, event: DragEvent<HTMLElement>, sourceId: OverviewSectionId): boolean => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.height > 0 && Number.isFinite(event.clientY)) {
			return event.clientY >= rect.top + rect.height / 2;
		}
		if (Number.isFinite(event.clientY) && event.clientY > 0) return true;
		return sectionOrder.indexOf(sourceId) < sectionOrder.indexOf(targetId);
	};

	const handleDragStart = (id: OverviewSectionId, event: DragEvent<HTMLElement>) => {
		draggingRef.current = id;
		setDraggingId(id);
		try {
			event.dataTransfer.effectAllowed = "move";
			event.dataTransfer.setData("text/plain", id);
		} catch {
			/* synthetic events in tests may omit dataTransfer */
		}
	};

	const handleDragOver = (targetId: OverviewSectionId, event: DragEvent<HTMLElement>) => {
		const sourceId = draggingRef.current;
		if (!sourceId || sourceId === targetId) return;
		event.preventDefault();
		try {
			event.dataTransfer.dropEffect = "move";
		} catch {
			/* ignore synthetic event dataTransfer restrictions */
		}
		const after = resolveDropAfter(targetId, event, sourceId);
		const candidate = moveOverviewSection(sectionOrder, sourceId, targetId, after);
		const changesOrder = candidate.some((item, index) => item !== sectionOrder[index]);
		if (!changesOrder) {
			setDropTarget((prev) => (prev?.id === targetId ? null : prev));
			return;
		}
		setDropTarget((prev) => (prev?.id === targetId && prev.after === after ? prev : { id: targetId, after }));
	};

	const handleDragLeave = (targetId: OverviewSectionId, event: DragEvent<HTMLElement>) => {
		const related = event.relatedTarget as Node | null;
		if (related && event.currentTarget.contains(related)) return;
		if (!related) {
			const rect = event.currentTarget.getBoundingClientRect();
			if (
				rect.width > 0
				&& rect.height > 0
				&& event.clientX >= rect.left
				&& event.clientX <= rect.right
				&& event.clientY >= rect.top
				&& event.clientY <= rect.bottom
			) {
				return;
			}
		}
		setDropTarget((prev) => (prev?.id === targetId ? null : prev));
	};

	const handleDrop = (targetId: OverviewSectionId, event: DragEvent<HTMLElement>) => {
		event.preventDefault();
		let transferred = "";
		try {
			transferred = event.dataTransfer.getData("text/plain");
		} catch {
			/* ignore */
		}
		const sourceId = draggingRef.current ?? (isOverviewSection(transferred) ? transferred : null);
		if (sourceId && sourceId !== targetId) {
			const after = resolveDropAfter(targetId, event, sourceId);
			const nextOrder = moveOverviewSection(sectionOrder, sourceId, targetId, after);
			if (nextOrder.some((item, index) => item !== sectionOrder[index])) {
				applyOrder(nextOrder);
			}
		}
		clearDrag();
	};

	const handleReorderKeyDown = (id: OverviewSectionId, event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		const index = sectionOrder.indexOf(id);
		if (index < 0) return;
		if (event.key === "ArrowUp" && index > 0) {
			event.preventDefault();
			applyOrder(moveOverviewSection(sectionOrder, id, sectionOrder[index - 1], false));
			requestAnimationFrame(() => dragHandleRefs.current[id]?.focus({ preventScroll: true }));
		} else if (event.key === "ArrowDown" && index < sectionOrder.length - 1) {
			event.preventDefault();
			applyOrder(moveOverviewSection(sectionOrder, id, sectionOrder[index + 1], true));
			requestAnimationFrame(() => dragHandleRefs.current[id]?.focus({ preventScroll: true }));
		}
	};

	const progress = useMemo(
		() => deriveOverviewProgress({
			messages,
			tools,
			trajectory,
			isStreaming,
			workingMessage,
			extensionStatuses,
			cwd,
			repoRoot: gitInfo?.root,
		}),
		[messages, tools, trajectory, isStreaming, workingMessage, extensionStatuses, cwd, gitInfo?.root],
	);

	const gitFiles = useMemo(() => (Array.isArray(gitInfo?.files) ? gitInfo.files : []), [gitInfo?.files]);

	const outputs = useMemo(
		() => deriveOverviewOutputs({ gitFiles, messages, tools, cwd, repoRoot: gitInfo?.root }),
		[gitFiles, messages, tools, cwd, gitInfo?.root],
	);

	const openOutputItem = useCallback(
		(item: OverviewOutputItem) => {
			if (item.diffMode && onOpenGitDiff) {
				onOpenGitDiff({
					path: item.path,
					...(item.from ? { from: item.from } : {}),
					mode: item.diffMode,
					label: item.diffMode === "staged"
						? t.gitStagedDiff
						: item.diffMode === "untracked"
							? t.gitUntracked
							: t.gitWorktreeDiff,
				});
				return;
			}
			onOpenFile?.(item.path);
		},
		[onOpenFile, onOpenGitDiff, t.gitStagedDiff, t.gitUntracked, t.gitWorktreeDiff],
	);

	const displayWorkspace = cwd ? (workspaceName.trim() || workspaceBasename(cwd)) : "";

	const hasTurnProgress = progress.isRunning
		|| compacting
		|| Boolean(retryNotice)
		|| Boolean(progress.turnOutcome)
		|| progress.steps.length > 0
		|| progress.extensions.length > 0;
	const hasActiveProgress = hasTurnProgress || backgroundTerminals.length > 0;
	const hiddenStepCount = !stepsExpanded && progress.steps.length > PREVIEW_LIMIT ? progress.steps.length - PREVIEW_LIMIT : 0;
	const visibleSteps = hiddenStepCount > 0 ? progress.steps.slice(-PREVIEW_LIMIT) : progress.steps;
	const progressRatio = progress.totalCount > 0
		? Math.min(100, Math.round(((progress.doneCount + progress.errorCount) / progress.totalCount) * 100))
		: 0;

	const hiddenOutputCount = !outputsExpanded && outputs.items.length > PREVIEW_LIMIT ? outputs.items.length - PREVIEW_LIMIT : 0;
	const visibleOutputs = hiddenOutputCount > 0 ? outputs.items.slice(0, PREVIEW_LIMIT) : outputs.items;

	const orderCustomized = !isDefaultOverviewOrder(sectionOrder);
	const outputErrorText = gitError || gitInfo?.statusError || "";
	const githubSummary = cwd && gitInfo?.isRepo && githubIdentity ? `@${githubIdentity.login}` : "";
	const envCompactSummary = [
		cwd ? displayWorkspace : t.overviewNoWorkspace,
		githubSummary,
	].filter(Boolean).join(" · ");

	const renderEnvironmentBody = () => (
		<div className="flex flex-col gap-1.5 px-3.5 pb-2.5 pt-0.5" style={{ fontSize: 12.5 }}>
			{/* 本机 */}
			<div className="flex items-center gap-2" data-testid="overview-env-host">
				<IconLaptopOutline16 size={14} className="flex-none" style={{ color: "var(--dsw-label-tertiary)" }} aria-hidden="true" />
				<span className="truncate" style={{ color: "var(--dsw-label-primary)" }}>{t.overviewHostLocal}</span>
			</div>

			{/* 工作区路径 */}
			<div className="group/ws flex min-w-0 items-center gap-2" data-testid="overview-env-workspace">
				<IconFolderClose16 size={14} className="flex-none" style={{ color: "var(--dsw-label-tertiary)" }} aria-hidden="true" />
				{cwd ? (
					<>
						<span className="max-w-[44%] flex-none truncate font-medium" style={{ color: "var(--dsw-label-primary)" }} title={displayWorkspace}>
							{displayWorkspace}
						</span>
						{displayWorkspace !== cwd && (
							<>
								<span className="flex-none" style={{ color: "var(--dsw-label-caption)" }}>·</span>
								<span
									className="min-w-0 flex-1 truncate"
									style={{ fontSize: 12, color: "var(--dsw-label-caption)" }}
									title={cwd}
									data-testid="overview-workspace-path"
								>
									{cwd}
								</span>
							</>
						)}
						<button
							type="button"
							className="icon-btn pw-touch-reveal flex-none opacity-0 group-hover/ws:opacity-100 focus-visible:opacity-100"
							style={{ width: 22, height: 22, opacity: copiedPath ? 1 : undefined }}
							title={copiedPath ? t.updateCopied : t.copy}
							aria-label={copiedPath ? t.updateCopied : t.copy}
							onClick={copyWorkspacePath}
						>
							{copiedPath
								? <IconCheckOutline14 size={12} style={{ color: "var(--dsw-success)" }} aria-hidden="true" />
								: <IconCopyOutline16 size={12} aria-hidden="true" />}
						</button>
					</>
				) : (
					<span className="truncate" style={{ color: "var(--dsw-label-caption)" }}>{t.overviewNoWorkspace}</span>
				)}
			</div>

			{/* GitHub 账号与仓库（仅在工作区存在且为 Git 仓库时显示） */}
			{cwd && gitInfo?.isRepo && githubIdentity && (
				<div className="flex min-w-0 items-center gap-2" data-testid="overview-env-github">
					{githubIdentity.avatar ? (
						// eslint-disable-next-line @next/next/no-img-element
						<img src={githubIdentity.avatar} alt="" width={16} height={16} className="h-4 w-4 flex-none rounded-full" />
					) : (
						<span
							className="grid h-4 w-4 flex-none place-items-center rounded-full"
							style={{ background: "var(--dsw-selector)", fontSize: 9.5, fontWeight: 600, color: "var(--dsw-label-secondary)" }}
							aria-hidden="true"
						>
							{githubIdentity.login.slice(0, 1).toUpperCase()}
						</span>
					)}
					<a
						href={githubIdentity.url ?? `https://github.com/${githubIdentity.login}`}
						target="_blank"
						rel="noreferrer"
						className="max-w-[50%] flex-none truncate hover:underline"
						style={{ fontSize: 12, color: "var(--dsw-label-secondary)", textDecoration: "none" }}
						title={githubIdentity.name ? `${githubIdentity.name} (@${githubIdentity.login})` : `@${githubIdentity.login}`}
					>
						@{githubIdentity.login}
					</a>
					{githubIdentity.repo && (
						<span className="min-w-0 flex-1 truncate" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }} title={githubIdentity.repo}>
							· {githubIdentity.repo}
						</span>
					)}
				</div>
			)}
		</div>
	);

	const renderProgressBody = () => {
		if (!hasActiveProgress) {
			return (
				<div className="px-3.5 pb-2.5 pt-0.5" style={{ fontSize: 12, color: "var(--dsw-label-caption)" }} data-testid="overview-progress-idle">
					{t.overviewProgressIdle}
				</div>
			);
		}

		const statusHeadline = compacting
			? t.compacting
			: retryNotice
				? retryNotice
				: progress.statusText
					? progress.statusText
					: progress.isRunning
						? t.overviewTurnRunning
						: progress.turnOutcome === "aborted"
							? t.turnAborted
							: progress.errorCount > 0
								? t.overviewTurnWithErrors.replace("{n}", String(progress.errorCount))
								: progress.turnOutcome === "error"
									? t.modelError
									: t.overviewTurnCompleted;

		const isTurnAborted = !progress.isRunning && progress.turnOutcome === "aborted";
		const isTurnFailed = !progress.isRunning && !isTurnAborted && (progress.errorCount > 0 || progress.turnOutcome === "error");
		const barColor = isTurnFailed
			? "var(--dsw-danger)"
			: isTurnAborted
				? "var(--dsw-warn)"
				: progress.isRunning || compacting
					? "var(--dsw-accent)"
					: "var(--dsw-success)";

		return (
			<div className="flex flex-col gap-1.5 px-3.5 pb-2.5 pt-0.5" data-testid="overview-progress-active">
				{hasTurnProgress && (
					<>
						<div className="flex items-center gap-2" style={{ fontSize: 12.5 }}>
							{progress.isRunning || compacting ? (
								<span className="pw-tree-pulse" aria-hidden="true" />
							) : isTurnFailed ? (
								<IconAlertCircle14 size={13} className="flex-none" style={{ color: "var(--dsw-danger)" }} aria-hidden="true" />
							) : isTurnAborted ? (
								<IconAlertCircle14 size={13} className="flex-none" style={{ color: "var(--dsw-warn)" }} aria-hidden="true" />
							) : (
								<IconCheckOutline14 size={13} className="flex-none" style={{ color: "var(--dsw-success)" }} aria-hidden="true" />
							)}
							<span
								className="min-w-0 flex-1 truncate"
								style={{ color: "var(--dsw-label-primary)", fontWeight: 500 }}
								title={statusHeadline}
							>
								{statusHeadline}
							</span>
							{progress.totalCount > 0 && (
								<span
									className="flex-none"
									style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}
									data-testid="overview-progress-count"
								>
									{t.overviewStepsProgress
										.replace("{done}", String(progress.doneCount + progress.errorCount))
										.replace("{total}", String(progress.totalCount))}
								</span>
							)}
						</div>

						{progress.totalCount > 0 && (
							<div
								className="pw-overview-progress-track"
								role="progressbar"
								aria-valuenow={progressRatio}
								aria-valuemin={0}
								aria-valuemax={100}
							>
								<div className="pw-overview-progress-bar" style={{ width: `${progressRatio}%`, background: barColor }} />
							</div>
						)}

						{progress.extensions.length > 0 && (
							<div className="flex flex-wrap gap-1.5">
								{progress.extensions.map((ext) => (
									<span
										key={ext.key}
										className="max-w-full truncate rounded-md px-2 py-0.5"
										style={{ fontSize: 11.5, background: "var(--dsw-hover)", color: "var(--dsw-label-secondary)" }}
										title={ext.text}
									>
										{ext.text}
									</span>
								))}
							</div>
						)}

						{progress.steps.length > 0 && (
							<div className="flex flex-col gap-0.5">
								{hiddenStepCount > 0 && (
									<button
										type="button"
										data-testid="overview-steps-toggle"
										className="pw-overview-item rounded-lg px-2 py-1 text-left"
										style={{ fontSize: 12, color: "var(--dsw-label-caption)" }}
										onClick={() => setStepsExpanded(true)}
									>
										{t.overviewStepsMore.replace("{n}", String(hiddenStepCount))}
									</button>
								)}
								{visibleSteps.map((step) => {
									const duration = stepDurationText(step);
									const rowContent = (
										<>
											{step.status === "running" ? (
												<IconRefreshOutline14 size={12} className="piweb-spin flex-none" style={{ color: "var(--dsw-accent)" }} aria-hidden="true" />
											) : step.status === "error" ? (
												<IconAlertCircle14 size={12} className="flex-none" style={{ color: "var(--dsw-danger)" }} aria-hidden="true" />
											) : (
												<IconCheckOutline14 size={12} className="flex-none" style={{ color: "var(--dsw-success)" }} aria-hidden="true" />
											)}
											<span className="flex-none font-medium" style={{ fontSize: 12, color: "var(--dsw-label-primary)" }}>
												{displayToolName(step.name)}
											</span>
											{step.summary && (
												<span
													className="min-w-0 flex-1 truncate"
													style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--dsw-label-caption)" }}
													title={step.summary}
												>
													{step.summary}
												</span>
											)}
											{!step.summary && <span className="flex-1" />}
											{duration && (
												<span className="flex-none" style={{ fontSize: 11, color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}>
													{duration}
												</span>
											)}
										</>
									);
									return step.hasTrajectory && onOpenTrajectory ? (
										<button
											key={step.id}
											type="button"
											data-testid="overview-step-item"
											className="pw-overview-item -mx-1.5 flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-left"
											title={t.viewInTrajectory}
											onClick={() => onOpenTrajectory(step.id)}
										>
											{rowContent}
										</button>
									) : (
										<div
											key={step.id}
											data-testid="overview-step-item"
											className="-mx-1.5 flex items-center gap-1.5 rounded-lg px-1.5 py-1"
										>
											{rowContent}
										</div>
									);
								})}
								{stepsExpanded && progress.steps.length > PREVIEW_LIMIT && (
									<button
										type="button"
										data-testid="overview-steps-toggle"
										className="pw-overview-item rounded-lg px-2 py-1 text-left"
										style={{ fontSize: 12, color: "var(--dsw-label-caption)" }}
										onClick={() => setStepsExpanded(false)}
									>
										{t.chipCollapse}
									</button>
								)}
							</div>
						)}
					</>
				)}

				{backgroundTerminals.length > 0 && (
					<div
						className={hasTurnProgress ? "hairline-t mt-1 flex flex-col gap-0.5 pt-2" : "flex flex-col gap-0.5"}
						data-testid="overview-bg-tasks"
					>
						<div className="mb-0.5 flex items-center justify-between gap-2">
							<span style={{ fontSize: 11, fontWeight: 550, color: "var(--dsw-label-caption)" }}>
								{t.overviewBackgroundTasks}
							</span>
							{runningBgCount > 0 && (
								<span
									className="rounded px-1.5 py-0.5 tabular-nums"
									style={{ fontSize: 10.5, color: "var(--dsw-accent)", background: "var(--dsw-accent-soft)" }}
								>
									{t.overviewBackgroundActive.replace("{n}", String(runningBgCount))}
								</span>
							)}
						</div>
						{backgroundTerminals.map((term) => {
							const activeCmd = term.state === "running" && term.processName && term.processName.toLowerCase() !== term.shell.name.toLowerCase()
								? term.processName
								: null;
							const primary = activeCmd || term.title;
							const metaParts: string[] = [];
							if (activeCmd) metaParts.push(term.shell.name);
							else if (term.state === "running") metaParts.push(t.overviewBackgroundIdleShell);
							else if (term.state === "exited") metaParts.push(t.terminalExited.replace("{code}", String(term.exitCode ?? 0)));
							else if (term.state === "failed") metaParts.push(term.error || t.terminalFailed);
							if (term.pid) metaParts.push(`PID ${term.pid}`);
							const meta = metaParts.join(" · ");
							const failedExit = term.state === "failed" || (term.state === "exited" && (term.exitCode ?? 0) !== 0);
							return (
								<div
									key={term.id}
									data-testid="overview-bg-task"
									className="pw-overview-item group -mx-1.5 flex items-center gap-1 rounded-lg pr-1 transition-colors"
								>
									<button
										type="button"
										className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-1.5 py-1 text-left"
										title={`${t.overviewOpenTerminal} · ${term.shell.path} · ${term.cwd}`}
										onClick={() => onOpenTerminal?.(term.id)}
									>
										{activeCmd ? (
											<IconRefreshOutline14 size={12} className="piweb-spin flex-none" style={{ color: "var(--dsw-accent)" }} aria-hidden="true" />
										) : term.state === "running" ? (
											<IconTerminalOutline14 size={12} className="flex-none" style={{ color: "var(--dsw-success)" }} aria-hidden="true" />
										) : failedExit ? (
											<IconAlertCircle14 size={12} className="flex-none" style={{ color: "var(--dsw-danger)" }} aria-hidden="true" />
										) : (
											<IconCheckOutline14 size={12} className="flex-none" style={{ color: "var(--dsw-label-caption)" }} aria-hidden="true" />
										)}
										<span className="max-w-[50%] flex-none truncate font-medium" style={{ fontSize: 12, color: "var(--dsw-label-primary)" }}>
											{primary}
										</span>
										{meta && (
											<span className="min-w-0 flex-1 truncate font-mono" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}>
												{meta}
											</span>
										)}
									</button>
									<button
										type="button"
										data-testid={`overview-bg-stop-${term.id}`}
										aria-label={t.overviewStopTask}
										title={t.overviewStopTask}
										className="icon-btn flex-none opacity-65 hover:opacity-100"
										style={{ width: 20, height: 20 }}
										onClick={() => void closeTerminalTab(terminalScopeKey, term.id).catch(() => {})}
									>
										<IconCloseOutline14 size={11} />
									</button>
								</div>
							);
						})}
					</div>
				)}
			</div>
		);
	};

	const renderOutputsBody = () => (
		<div className="flex flex-col gap-0.5 px-3.5 pb-2.5 pt-0.5" data-testid="overview-outputs-body">
			{outputErrorText && (
				<div
					role="status"
					className="mb-1 rounded-lg px-2.5 py-1.5"
					style={{ fontSize: 11.5, background: "var(--dsw-hover)", color: "var(--dsw-warn-text)", wordBreak: "break-word" }}
				>
					{t.gitStatusUnknown}
				</div>
			)}

			{outputs.items.length === 0 ? (
				!outputErrorText && (
					<div style={{ fontSize: 12, color: "var(--dsw-label-caption)" }} data-testid="overview-outputs-empty">
						{t.overviewOutputsEmpty}
					</div>
				)
			) : (
				<>
					{visibleOutputs.map((item) => {
						const gitMeta = item.gitKind ? GIT_KIND_META[item.gitKind] : null;
						const title = item.from ? `${item.from} → ${item.path}` : item.path;
						return (
							<button
								key={item.path}
								type="button"
								data-testid="overview-output-item"
								className="pw-overview-item -mx-1.5 flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-left"
								title={title}
								onClick={() => openOutputItem(item)}
							>
								{/* eslint-disable-next-line @next/next/no-img-element */}
								<img src={fileIconSrc(item.fileName)} alt="" className="h-3.5 w-3.5 flex-none" draggable={false} />
								<span
									className={item.dirPath ? "max-w-[56%] flex-none truncate font-medium" : "min-w-0 flex-1 truncate font-medium"}
									style={{ fontSize: 12, color: "var(--dsw-label-primary)" }}
								>
									{item.fileName}
								</span>
								{item.dirPath && (
									<span
										className="min-w-0 flex-1 truncate"
										style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}
									>
										{item.dirPath}
									</span>
								)}
								{item.counts && (item.counts.add > 0 || item.counts.del > 0) && (
									<span
										className="flex-none"
										style={{ fontSize: 11, fontFamily: "var(--font-mono)", fontVariantNumeric: "tabular-nums" }}
									>
										{item.counts.add > 0 && <span style={{ color: "var(--dsw-success-text)" }}>+{item.counts.add}</span>}
										{item.counts.add > 0 && item.counts.del > 0 ? " " : null}
										{item.counts.del > 0 && <span style={{ color: "var(--dsw-danger)" }}>−{item.counts.del}</span>}
									</span>
								)}
								{gitMeta ? (
									<span
										className="flex-none rounded px-1 text-center"
										style={{
											minWidth: 16,
											fontSize: 10,
											fontFamily: "var(--font-mono)",
											fontWeight: 700,
											color: gitMeta.color,
											background: "var(--dsw-hover)",
										}}
									>
										{gitMeta.badge}
									</span>
								) : item.writtenInSession ? (
									<span
										className="flex-none rounded px-1.5 py-0.5"
										style={{ fontSize: 10, color: "var(--dsw-accent)", background: "var(--dsw-accent-soft)" }}
									>
										{t.overviewSessionEditBadge}
									</span>
								) : null}
							</button>
						);
					})}

					{outputs.items.length > PREVIEW_LIMIT && (
						<button
							type="button"
							data-testid="overview-outputs-toggle"
							className="pw-overview-item -mx-1.5 rounded-lg px-2 py-1 text-left"
							style={{ fontSize: 12, color: "var(--dsw-label-caption)" }}
							onClick={() => setOutputsExpanded((prev) => !prev)}
						>
							{outputsExpanded
								? t.chipCollapse
								: t.overviewOutputsMore.replace("{n}", String(hiddenOutputCount))}
						</button>
					)}
				</>
			)}
		</div>
	);

	const sectionMetaFor = (
		id: OverviewSectionId,
	): { title: string; badge: ReactNode; flexibleBadge?: boolean; action?: ReactNode; body: () => ReactNode } => {
		switch (id) {
			case "environment": {
				const showCompact = collapsed.environment === true && Boolean(envCompactSummary);
				return {
					title: t.overviewSectionEnvironment,
					flexibleBadge: showCompact,
					badge: showCompact ? (
						<span
							className="min-w-0 flex-1 truncate"
							style={{ fontSize: 11.5, fontWeight: 400, color: "var(--dsw-label-caption)" }}
							title={envCompactSummary}
							data-testid="overview-env-compact"
						>
							{envCompactSummary}
						</span>
					) : null,
					body: renderEnvironmentBody,
				};
			}
			case "progress": {
				const badgeText = progress.totalCount > 0
					? `${progress.doneCount + progress.errorCount}/${progress.totalCount}`
					: backgroundTerminals.length > 0
						? String(runningBgCount > 0 ? runningBgCount : backgroundTerminals.length)
						: null;
				return {
					title: t.overviewSectionProgress,
					badge: badgeText ? (
						<span className="flex-none" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}>
							{badgeText}
						</span>
					) : null,
					body: renderProgressBody,
				};
			}
			case "outputs":
				return {
					title: t.overviewSectionOutputs,
					badge: outputs.items.length > 0 ? (
						<span className="flex-none" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}>
							{outputs.items.length}
						</span>
					) : null,
					body: renderOutputsBody,
				};
		}
	};

	return (
		<div className="flex h-full min-h-0 flex-col" data-testid="overview-panel">
			<div className="pw-overview-popover-head hairline-b flex shrink-0 items-center gap-1.5 px-3.5 py-2">
				<span className="min-w-0 flex-1 truncate" style={{ fontSize: 13.5, fontWeight: 600 }}>
					{t.overviewPanel}
				</span>
				{orderCustomized && (
					<button
						type="button"
						className="pw-chip flex-none"
						style={{ fontSize: 11 }}
						data-testid="overview-reset-order"
						onClick={() => applyOrder([...DEFAULT_OVERVIEW_ORDER])}
					>
						{t.overviewResetOrder}
					</button>
				)}
				{cwd && (
					<button
						type="button"
						className="icon-btn flex-none"
						style={{ width: 24, height: 24 }}
						title={t.panelRefresh}
						aria-label={t.panelRefresh}
						onClick={handleRefresh}
					>
						<IconRefreshOutline14 size={13} className={gitLoading ? "piweb-spin" : undefined} />
					</button>
				)}
				<button
					type="button"
					className="icon-btn flex-none"
					style={{ width: 24, height: 24 }}
					title={t.close}
					aria-label={t.close}
					data-testid="overview-close"
					onClick={onClose}
				>
					<IconCloseOutline14 size={13} />
				</button>
			</div>

			<div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
				{sectionOrder.map((id, index) => {
					const isCollapsed = collapsed[id] === true;
					const meta = sectionMetaFor(id);
					return (
						<section
							key={id}
							data-testid={`overview-section-${id}`}
							data-overview-section={id}
							data-dragging={draggingId === id ? "true" : undefined}
							data-drop-position={dropTarget?.id === id ? (dropTarget.after ? "after" : "before") : undefined}
							className={`pw-overview-section group/section relative ${index > 0 ? "hairline-t" : ""}`}
							onDragOver={(event) => handleDragOver(id, event)}
							onDragLeave={(event) => handleDragLeave(id, event)}
							onDrop={(event) => handleDrop(id, event)}
						>
							<div
								draggable
								data-testid={`overview-section-header-${id}`}
								className="pw-overview-section-head flex items-center gap-1 px-3.5 py-2"
								onDragStart={(event) => handleDragStart(id, event)}
								onDragEnd={clearDrag}
							>
								<button
									type="button"
									data-testid={`overview-toggle-${id}`}
									aria-expanded={!isCollapsed}
									aria-controls={`${panelId}-${id}-body`}
									className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
									onClick={() => toggleCollapsed(id)}
								>
									<span className={meta.flexibleBadge ? "flex-none" : "truncate"} style={{ fontSize: 12.5, fontWeight: 600, color: "var(--dsw-label-primary)" }}>
										{meta.title}
									</span>
									<IconChevronDown14
										size={12}
										className="flex-none transition-transform duration-150"
										style={{
											color: "var(--dsw-label-caption)",
											transform: isCollapsed ? "rotate(-90deg)" : "rotate(0deg)",
										}}
										aria-hidden="true"
									/>
									{meta.badge}
								</button>
								{meta.action}
								<button
									ref={(el) => { dragHandleRefs.current[id] = el; }}
									type="button"
									data-testid={`overview-drag-${id}`}
									className="pw-overview-drag-handle icon-btn flex-none"
									style={{ width: 22, height: 22 }}
									title={t.overviewDragToReorder}
									aria-label={t.overviewDragToReorder}
									onKeyDown={(event) => handleReorderKeyDown(id, event)}
								>
									<IconGripVertical14 size={12} aria-hidden="true" />
								</button>
							</div>
							{!isCollapsed && (
								<div id={`${panelId}-${id}-body`}>
									{meta.body()}
								</div>
							)}
						</section>
					);
				})}
			</div>
		</div>
	);
}
