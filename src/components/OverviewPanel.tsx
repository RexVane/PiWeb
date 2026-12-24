"use client";

import { clientFetch as fetch } from "@/lib/client-fetch";
import {
	memo,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type DragEvent,
	type KeyboardEvent,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { GitDiffOpenTarget, WebMessage } from "@/lib/types";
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
import { normalizeTerminalScopeKey, type TerminalInfo } from "@/lib/terminal-types";
import { safeLocalStorage } from "@/lib/browser-storage";
import { copyText } from "@/lib/clipboard";
import { fileIconSrc } from "@/lib/file-icons";
import {
	DEFAULT_OVERVIEW_ORDER,
	OVERVIEW_SECTION_IDS,
	deriveOverviewOutputs,
	isDefaultOverviewOrder,
	moveOverviewSection,
	resolveOverviewOrder,
	type OverviewGitFile,
	type OverviewOutputItem,
	type OverviewSectionId,
	type OverviewToolSnapshot,
} from "@/lib/overview-data";
import {
	extractRunningTools,
	formatElapsedDuration,
	isTerminalOngoing,
	sortBackgroundTerminals,
	type DurationFormatLabels,
	type RunningToolSummary,
} from "@/lib/session-island";
import css from "./OverviewPanel.module.css";

const ORDER_STORAGE_KEY = "piweb.overviewOrder";
const COLLAPSED_STORAGE_KEY = "piweb.overviewCollapsed";
const PREVIEW_LIMIT = 5;
const HOVER_OPEN_DELAY_MS = 450;
const HOVER_SWITCH_DELAY_MS = 120;
const HOVER_CLOSE_GRACE_MS = 100;
const STOP_ARM_TOUCH_MS = 4000;
const STOP_FAILED_MS = 4000;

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

export interface OverviewAttentionDialog {
	id: string;
	title: string;
	message?: string;
	ts?: number;
}

interface HoverTarget {
	kind: "tool" | "term";
	id: string;
	anchorRect: { top: number; bottom: number; left: number; right: number };
	panelLeft: number;
}

interface HoverDetailModel {
	id: string;
	title: string;
	statusColor: string;
	statusLabel: string;
	startedAt?: number;
	code?: string;
	metaLines: string[];
	anchorRect: { top: number; bottom: number; left: number; right: number };
	panelLeft: number;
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

function useCanHover(): boolean {
	const [canHover, setCanHover] = useState(true);
	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mq = window.matchMedia("(hover: hover)");
		setCanHover(mq.matches);
		const onChange = (event: MediaQueryListEvent) => setCanHover(event.matches);
		if (typeof mq.addEventListener === "function") {
			mq.addEventListener("change", onChange);
			return () => mq.removeEventListener("change", onChange);
		}
		mq.addListener(onChange);
		return () => mq.removeListener(onChange);
	}, []);
	return canHover;
}

function computeHoverCardPosition(detail: HoverDetailModel, measuredHeight = 148): { left: number; top: number } {
	const cardWidth = 256;
	const gap = 10;
	const pad = 12;
	const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
	const vh = typeof window !== "undefined" ? window.innerHeight : 800;

	const preferLeft = detail.panelLeft - cardWidth - gap;
	const hasRoomOnLeft = preferLeft >= pad;
	const left = hasRoomOnLeft
		? preferLeft
		: Math.max(pad, Math.min(vw - cardWidth - pad, detail.anchorRect.left));
	const cardHeight = Math.max(72, measuredHeight);
	const rawTop = hasRoomOnLeft ? detail.anchorRect.top - 8 : detail.anchorRect.bottom + 6;
	const top = Math.max(pad, Math.min(vh - cardHeight - pad, rawTop));
	return { left, top };
}

export interface OverviewPanelProps {
	cwd: string;
	workspaceName: string;
	hasSession: boolean;
	sessionKey?: string;
	messages?: WebMessage[];
	tools?: Record<string, OverviewToolSnapshot>;
	attentionDialogs?: OverviewAttentionDialog[];
	gitRefreshKey?: number;
	active?: boolean;
	onOpenFile?: (path: string) => void;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	onOpenTerminal?: (terminalId?: string) => void;
	onFocusAttention?: () => void;
	onClose?: () => void;
}

const EMPTY_MESSAGES: WebMessage[] = [];
const EMPTY_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_ATTENTION: OverviewAttentionDialog[] = [];

export const OverviewPanel = memo(function OverviewPanel({
	cwd,
	workspaceName,
	hasSession,
	sessionKey = "",
	messages = EMPTY_MESSAGES,
	tools = EMPTY_TOOLS,
	attentionDialogs = EMPTY_ATTENTION,
	gitRefreshKey = 0,
	active = true,
	onOpenFile,
	onOpenGitDiff,
	onOpenTerminal,
	onFocusAttention,
	onClose,
}: OverviewPanelProps) {
	const { t } = useI18n();
	const panelId = useId();
	const panelRootRef = useRef<HTMLDivElement>(null);
	const canHover = useCanHover();
	const terminalState = useTerminalStore();
	const terminalScopeKey = normalizeTerminalScopeKey(sessionKey, cwd);

	const rawTerminals = useMemo(
		() => (terminalScopeKey ? terminalsForScope(terminalState, terminalScopeKey) : []),
		[terminalState, terminalScopeKey],
	);
	const backgroundTerminals = useMemo(() => sortBackgroundTerminals(rawTerminals), [rawTerminals]);
	const runningBgCount = useMemo(
		() => backgroundTerminals.filter(isTerminalOngoing).length,
		[backgroundTerminals],
	);
	const runningTools = useMemo(() => extractRunningTools(tools), [tools]);

	const durationLabels = useMemo<DurationFormatLabels>(
		() => ({
			seconds: t.overviewDurationSeconds,
			minutes: t.overviewDurationMinutes,
			hours: t.overviewDurationHours,
			days: t.overviewDurationDays,
		}),
		[t.overviewDurationSeconds, t.overviewDurationMinutes, t.overviewDurationHours, t.overviewDurationDays],
	);

	// 仅存在运行中计时项时每秒更新一次耗时，空闲零开销。
	const hasTimedActive = useMemo(
		() =>
			backgroundTerminals.some((item) => isTerminalOngoing(item) && typeof item.startedAt === "number")
			|| runningTools.some((item) => typeof item.startedAt === "number")
			|| attentionDialogs.some((item) => typeof item.ts === "number"),
		[backgroundTerminals, runningTools, attentionDialogs],
	);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!hasTimedActive) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasTimedActive]);

	const [sectionOrder, setSectionOrder] = useState<OverviewSectionId[]>(() => readSavedOrder());
	const [collapsed, setCollapsed] = useState<Partial<Record<OverviewSectionId, boolean>>>(() => readSavedCollapsed());
	const [outputsExpanded, setOutputsExpanded] = useState(false);
	const [bgTasksExpanded, setBgTasksExpanded] = useState(false);
	const [copiedPath, setCopiedPath] = useState(false);

	// 两击确认停止状态（armed -> 二次点击触发 closeTerminalTab -> stopping / failed）。
	const [stopPhase, setStopPhase] = useState<{ id: string; state: "armed" | "failed" } | null>(null);
	const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());

	// 左侧悬停详情卡：只存悬停目标标识与锚点，内容实时从当前行推导，行卸载或退场时自动消失不残留。
	const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);
	const [hoverCardHeight, setHoverCardHeight] = useState(148);
	const hoverCardRef = useRef<HTMLDivElement>(null);
	const hoverOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const hoverWasOpenRef = useRef(false);

	const clearHoverTimers = useCallback(() => {
		if (hoverOpenTimerRef.current) {
			clearTimeout(hoverOpenTimerRef.current);
			hoverOpenTimerRef.current = null;
		}
		if (hoverCloseTimerRef.current) {
			clearTimeout(hoverCloseTimerRef.current);
			hoverCloseTimerRef.current = null;
		}
	}, []);

	const dismissHoverCardNow = useCallback(() => {
		clearHoverTimers();
		hoverWasOpenRef.current = false;
		setHoverTarget(null);
	}, [clearHoverTimers]);

	const scheduleHoverClose = useCallback(() => {
		if (hoverOpenTimerRef.current) {
			clearTimeout(hoverOpenTimerRef.current);
			hoverOpenTimerRef.current = null;
		}
		if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
		hoverCloseTimerRef.current = setTimeout(() => {
			hoverWasOpenRef.current = false;
			setHoverTarget(null);
		}, HOVER_CLOSE_GRACE_MS);
	}, []);

	const scheduleHoverOpen = useCallback(
		(kind: HoverTarget["kind"], id: string, targetEl: HTMLElement) => {
			if (!canHover || !active) return;
			clearHoverTimers();
			const delay = hoverWasOpenRef.current ? HOVER_SWITCH_DELAY_MS : HOVER_OPEN_DELAY_MS;
			hoverOpenTimerRef.current = setTimeout(() => {
				const rect = targetEl.getBoundingClientRect();
				const panelRect = panelRootRef.current?.getBoundingClientRect();
				if (rect.width === 0 && rect.height === 0) return;
				hoverWasOpenRef.current = true;
				setHoverTarget({
					kind,
					id,
					anchorRect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
					panelLeft: panelRect?.left ?? rect.left,
				});
			}, delay);
		},
		[active, canHover, clearHoverTimers],
	);

	useEffect(() => clearHoverTimers, [clearHoverTimers]);

	useEffect(() => {
		if (!active) dismissHoverCardNow();
	}, [active, dismissHoverCardNow]);

	useEffect(() => {
		if (!hoverTarget || typeof window === "undefined") return;
		const dismiss = () => dismissHoverCardNow();
		window.addEventListener("blur", dismiss);
		window.addEventListener("resize", dismiss);
		return () => {
			window.removeEventListener("blur", dismiss);
			window.removeEventListener("resize", dismiss);
		};
	}, [hoverTarget, dismissHoverCardNow]);

	// 自动复位触屏确认态与失败提示态。
	useEffect(() => {
		if (!stopPhase) return;
		if (stopPhase.state === "armed" && canHover) return;
		const delay = stopPhase.state === "armed" ? STOP_ARM_TOUCH_MS : STOP_FAILED_MS;
		const timer = setTimeout(() => {
			setStopPhase((cur) => (cur?.id === stopPhase.id && cur.state === stopPhase.state ? null : cur));
		}, delay);
		return () => clearTimeout(timer);
	}, [stopPhase, canHover]);

	// 任务退出或移除后自动清理残留的确认/停止态。
	useEffect(() => {
		if (stopPhase && !backgroundTerminals.some((item) => item.id === stopPhase.id && isTerminalOngoing(item))) {
			if (stopPhase.state === "armed") setStopPhase(null);
		}
		if (stoppingIds.size > 0) {
			const alive = new Set(backgroundTerminals.filter(isTerminalOngoing).map((item) => item.id));
			let changed = false;
			const next = new Set<string>();
			for (const id of stoppingIds) {
				if (alive.has(id)) next.add(id);
				else changed = true;
			}
			if (changed) setStoppingIds(next);
		}
	}, [backgroundTerminals, stopPhase, stoppingIds]);

	const disarmStop = useCallback((id: string) => {
		setStopPhase((cur) => (cur?.id === id && cur.state === "armed" ? null : cur));
	}, []);

	const executeStopTerminal = useCallback(
		(termId: string) => {
			dismissHoverCardNow();
			setStopPhase(null);
			setStoppingIds((prev) => {
				const next = new Set(prev);
				next.add(termId);
				return next;
			});
			void closeTerminalTab(terminalScopeKey, termId, { optimistic: false })
				.then(() => {
					setStoppingIds((prev) => {
						if (!prev.has(termId)) return prev;
						const next = new Set(prev);
						next.delete(termId);
						return next;
					});
				})
				.catch(() => {
					setStoppingIds((prev) => {
						const next = new Set(prev);
						next.delete(termId);
						return next;
					});
					setStopPhase({ id: termId, state: "failed" });
				});
		},
		[dismissHoverCardNow, terminalScopeKey],
	);

	const handleStopButtonClick = useCallback(
		(term: TerminalInfo) => {
			dismissHoverCardNow();
			// 已退出的终端直接关闭清理；运行中的终端走两击确认防误杀。
			if (!isTerminalOngoing(term)) {
				executeStopTerminal(term.id);
				return;
			}
			if (stopPhase?.id === term.id && stopPhase.state === "armed") {
				executeStopTerminal(term.id);
				return;
			}
			setStopPhase({ id: term.id, state: "armed" });
		},
		[dismissHoverCardNow, executeStopTerminal, stopPhase],
	);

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
		setOutputsExpanded(false);
		setBgTasksExpanded(false);
		dismissHoverCardNow();
	}, [cwd, hasSession, sessionKey, dismissHoverCardNow]);

	const loadGitStatus = useCallback(
		async (targetCwd: string) => {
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
		},
		[t.gitStatusUnknown],
	);

	useEffect(() => {
		if (typeof EventSource === "undefined") return;
		return retainTerminalStream(terminalScopeKey);
	}, [terminalScopeKey]);

	useEffect(() => {
		if (!active || !terminalScopeKey) return;
		void refreshTerminalState({ sessionPath: sessionKey, cwd, scopeKey: terminalScopeKey }).catch(() => {});
	}, [active, terminalScopeKey, sessionKey, cwd, localRefresh]);

	useEffect(() => {
		if (!active || !terminalScopeKey || runningBgCount === 0) return;
		const timer = setInterval(() => {
			void refreshTerminalState({ sessionPath: sessionKey, cwd, scopeKey: terminalScopeKey }).catch(() => {});
		}, 3000);
		return () => clearInterval(timer);
	}, [active, terminalScopeKey, sessionKey, cwd, runningBgCount]);

	useEffect(() => {
		if (!active) return;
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
	}, [active, cwd, gitRefreshKey, localRefresh, loadGitStatus]);

	useEffect(() => {
		const githubReq = githubReqRef.current;
		githubReq.controller?.abort();
		const version = ++githubReq.version;
		if (!active || !cwd || gitInfo?.isRepo !== true) {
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
				/* 身份只是装饰：拉不到不报错 */
			});
		return () => {
			controller.abort();
			githubReq.version += 1;
		};
	}, [active, cwd, gitInfo?.isRepo, gitRefreshKey, localRefresh]);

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

	const toggleCollapsed = useCallback(
		(id: OverviewSectionId) => {
			dismissHoverCardNow();
			setCollapsed((prev) => {
				const next = { ...prev, [id]: !prev[id] };
				writeSavedCollapsed(next);
				return next;
			});
		},
		[dismissHoverCardNow],
	);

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
		dismissHoverCardNow();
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

	const gitFiles = useMemo(() => (Array.isArray(gitInfo?.files) ? gitInfo.files : []), [gitInfo?.files]);

	const outputs = useMemo(
		() => deriveOverviewOutputs({ gitFiles, messages, tools, cwd, repoRoot: gitInfo?.root }),
		[gitFiles, messages, tools, cwd, gitInfo?.root],
	);

	const openOutputItem = useCallback(
		(item: OverviewOutputItem) => {
			dismissHoverCardNow();
			if (item.diffMode && onOpenGitDiff) {
				onOpenGitDiff({
					path: item.path,
					...(item.from ? { from: item.from } : {}),
					mode: item.diffMode,
					label:
						item.diffMode === "staged"
							? t.gitStagedDiff
							: item.diffMode === "untracked"
								? t.gitUntracked
								: t.gitWorktreeDiff,
				});
				return;
			}
			onOpenFile?.(item.path);
		},
		[dismissHoverCardNow, onOpenFile, onOpenGitDiff, t.gitStagedDiff, t.gitUntracked, t.gitWorktreeDiff],
	);

	const displayWorkspace = cwd ? workspaceName.trim() || workspaceBasename(cwd) : "";

	const hiddenOutputCount = !outputsExpanded && outputs.items.length > PREVIEW_LIMIT ? outputs.items.length - PREVIEW_LIMIT : 0;
	const visibleOutputs = hiddenOutputCount > 0 ? outputs.items.slice(0, PREVIEW_LIMIT) : outputs.items;

	const hiddenBgCount = !bgTasksExpanded && backgroundTerminals.length > PREVIEW_LIMIT ? backgroundTerminals.length - PREVIEW_LIMIT : 0;
	const visibleBgTerminals = hiddenBgCount > 0 ? backgroundTerminals.slice(0, PREVIEW_LIMIT) : backgroundTerminals;

	const orderCustomized = !isDefaultOverviewOrder(sectionOrder);
	const outputErrorText = gitError || gitInfo?.statusError || "";
	const githubSummary = cwd && gitInfo?.isRepo && githubIdentity ? `@${githubIdentity.login}` : "";
	const envCompactSummary = [cwd ? displayWorkspace : t.overviewNoWorkspace, githubSummary].filter(Boolean).join(" · ");

	const buildToolHoverDetail = useCallback(
		(tool: RunningToolSummary): Omit<HoverDetailModel, "anchorRect" | "panelLeft"> => ({
			id: `tool:${tool.id}`,
			title: tool.name,
			statusColor: "var(--dsw-accent)",
			statusLabel: t.overviewStatusRunning,
			startedAt: tool.startedAt,
			code: tool.detail || undefined,
			metaLines: [],
		}),
		[t.overviewStatusRunning],
	);

	const buildTerminalHoverDetail = useCallback(
		(term: TerminalInfo): Omit<HoverDetailModel, "anchorRect" | "panelLeft"> => {
			const ongoing = isTerminalOngoing(term);
			const activeCmd =
				ongoing && term.processName && term.processName.toLowerCase() !== term.shell.name.toLowerCase()
					? term.processName
					: null;
			const failedExit = term.state === "failed" || (term.state === "exited" && (term.exitCode ?? 0) !== 0);
			const statusLabel = ongoing
				? activeCmd
					? t.overviewStatusRunning
					: t.overviewBackgroundIdleShell
				: failedExit
					? t.overviewStatusFailed
					: t.overviewStatusDone;
			const statusColor = ongoing
				? activeCmd
					? "var(--dsw-accent)"
					: "var(--dsw-success)"
				: failedExit
					? "var(--dsw-danger)"
					: "var(--dsw-label-caption)";
			const metaLines: string[] = [];
			if (term.cwd) metaLines.push(term.cwd);
			const shellMeta = [term.shell.path || term.shell.name, term.pid ? `PID ${term.pid}` : ""].filter(Boolean).join(" · ");
			if (shellMeta) metaLines.push(shellMeta);
			if (term.state === "exited") metaLines.push(t.terminalExited.replace("{code}", String(term.exitCode ?? 0)));
			if (term.state === "failed" && term.error) metaLines.push(term.error);
			return {
				id: `term:${term.id}`,
				title: activeCmd || term.title,
				statusColor,
				statusLabel,
				startedAt: ongoing ? term.startedAt : undefined,
				metaLines,
			};
		},
		[t.overviewBackgroundIdleShell, t.overviewStatusDone, t.overviewStatusFailed, t.overviewStatusRunning, t.terminalExited],
	);

	const renderEnvironmentBody = () => (
		<div className="flex flex-col gap-2 px-4 pb-3 pt-1" style={{ fontSize: 13 }}>
			{/* 本机 */}
			<div className="flex items-center gap-2" data-testid="overview-env-host">
				<IconLaptopOutline16 size={14} className="flex-none" style={{ color: "var(--dsw-label-tertiary)" }} aria-hidden="true" />
				<span className="truncate" style={{ color: "var(--dsw-label-primary)" }}>
					{t.overviewHostLocal}
				</span>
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
								<span className="flex-none" style={{ color: "var(--dsw-label-caption)" }}>
									·
								</span>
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
							{copiedPath ? (
								<IconCheckOutline14 size={12} style={{ color: "var(--dsw-success)" }} aria-hidden="true" />
							) : (
								<IconCopyOutline16 size={12} aria-hidden="true" />
							)}
						</button>
					</>
				) : (
					<span className="truncate" style={{ color: "var(--dsw-label-caption)" }}>
						{t.overviewNoWorkspace}
					</span>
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

			{/* 待处理确认（仅存在挂起的扩展交互对话框时展示，与会话岛实时一致） */}
			{attentionDialogs.length > 0 && (
				<div className="hairline-t mt-1 flex flex-col gap-0.5 pt-2" data-testid="overview-attention-tasks">
					<div className="mb-0.5 flex items-center justify-between gap-2">
						<span style={{ fontSize: 11, fontWeight: 550, color: "var(--dsw-label-caption)" }}>
							{t.overviewIslandAttention}
						</span>
						<span
							className="rounded px-1.5 py-0.5 tabular-nums"
							style={{
								fontSize: 10.5,
								color: "var(--dsw-warn)",
								background: "color-mix(in srgb, var(--dsw-warn) 12%, transparent)",
							}}
						>
							{attentionDialogs.length}
						</span>
					</div>
					{attentionDialogs.map((dialog) => (
						<div key={dialog.id} className={css.taskRow} data-testid="overview-attention-task">
							<button
								type="button"
								className={css.taskMainBtn}
								onClick={() => {
									dismissHoverCardNow();
									if (onFocusAttention) onFocusAttention();
									else onClose?.();
								}}
							>
								<IconAlertCircle14 size={12} className="flex-none" style={{ color: "var(--dsw-warn)" }} aria-hidden="true" />
								<span className="min-w-0 flex-1 truncate font-medium" style={{ fontSize: 12, color: "var(--dsw-label-primary)" }}>
									{dialog.title || t.overviewStatusAttention}
								</span>
								{typeof dialog.ts === "number" && (
									<span className={css.taskTime}>{formatElapsedDuration(now - dialog.ts, durationLabels)}</span>
								)}
							</button>
						</div>
					))}
				</div>
			)}

			{/* 当前会话执行中的工具（仅存在运行中顶层工具时展示，与会话岛实时一致） */}
			{runningTools.length > 0 && (
				<div className="hairline-t mt-1 flex flex-col gap-0.5 pt-2" data-testid="overview-running-tools">
					<div className="mb-0.5 flex items-center justify-between gap-2">
						<span style={{ fontSize: 11, fontWeight: 550, color: "var(--dsw-label-caption)" }}>
							{t.overviewIslandRunningTools}
						</span>
						<span
							className="rounded px-1.5 py-0.5 tabular-nums"
							style={{ fontSize: 10.5, color: "var(--dsw-accent)", background: "var(--dsw-accent-soft)" }}
						>
							{t.overviewBackgroundActive.replace("{n}", String(runningTools.length))}
						</span>
					</div>
					{runningTools.map((tool) => (
						<div
							key={tool.id}
							className={css.taskRow}
							data-testid="overview-running-tool"
							onMouseEnter={(event) => scheduleHoverOpen("tool", tool.id, event.currentTarget)}
							onMouseLeave={scheduleHoverClose}
						>
							<button
								type="button"
								className={css.taskMainBtn}
								title={tool.detail ? `${tool.name} · ${tool.detail}` : tool.name}
								onClick={() => {
									dismissHoverCardNow();
									onClose?.();
								}}
							>
								<IconRefreshOutline14 size={12} className="piweb-spin flex-none" style={{ color: "var(--dsw-accent)" }} aria-hidden="true" />
								<span className="max-w-[46%] flex-none truncate font-medium" style={{ fontSize: 12, color: "var(--dsw-label-primary)" }}>
									{tool.name}
								</span>
								{tool.detail && (
									<span className="min-w-0 flex-1 truncate font-mono" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}>
										{tool.detail}
									</span>
								)}
								{typeof tool.startedAt === "number" && (
									<span className={css.taskTime}>{formatElapsedDuration(now - tool.startedAt, durationLabels)}</span>
								)}
							</button>
						</div>
					))}
				</div>
			)}

			{/* 后台任务（带实时耗时、左侧悬停详情卡、两击确认停止与超 5 项折叠） */}
			{backgroundTerminals.length > 0 && (
				<div className="hairline-t mt-1 flex flex-col gap-0.5 pt-2" data-testid="overview-bg-tasks">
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
					{visibleBgTerminals.map((term) => {
						const ongoing = isTerminalOngoing(term);
						const activeCmd =
							ongoing && term.processName && term.processName.toLowerCase() !== term.shell.name.toLowerCase()
								? term.processName
								: null;
						const primary = activeCmd || term.title;
						const metaParts: string[] = [];
						if (activeCmd) metaParts.push(term.shell.name);
						else if (ongoing) metaParts.push(t.overviewBackgroundIdleShell);
						else if (term.state === "exited") metaParts.push(t.terminalExited.replace("{code}", String(term.exitCode ?? 0)));
						else if (term.state === "failed") metaParts.push(term.error || t.terminalFailed);
						if (term.pid) metaParts.push(`PID ${term.pid}`);
						const meta = metaParts.join(" · ");
						const failedExit = term.state === "failed" || (term.state === "exited" && (term.exitCode ?? 0) !== 0);

						const isStopping = stoppingIds.has(term.id);
						const isArmed = !isStopping && stopPhase?.id === term.id && stopPhase.state === "armed";
						const isFailedStop = !isStopping && stopPhase?.id === term.id && stopPhase.state === "failed";
						const elapsed = ongoing && typeof term.startedAt === "number" ? formatElapsedDuration(now - term.startedAt, durationLabels) : "";

						return (
							<div
								key={term.id}
								data-testid="overview-bg-task"
								data-has-stop="true"
								data-stop-armed={isArmed ? "true" : undefined}
								className={css.taskRow}
								onMouseEnter={(event) => scheduleHoverOpen("term", term.id, event.currentTarget)}
								onMouseLeave={() => {
									scheduleHoverClose();
									if (canHover) disarmStop(term.id);
								}}
								onBlur={(event) => {
									const next = event.relatedTarget as Node | null;
									if (!next || !event.currentTarget.contains(next)) disarmStop(term.id);
								}}
							>
								<button
									type="button"
									className={css.taskMainBtn}
									title={`${t.overviewOpenTerminal} · ${term.shell.path} · ${term.cwd}`}
									onClick={() => {
										dismissHoverCardNow();
										onOpenTerminal?.(term.id);
									}}
								>
									{activeCmd ? (
										<IconRefreshOutline14 size={12} className="piweb-spin flex-none" style={{ color: "var(--dsw-accent)" }} aria-hidden="true" />
									) : ongoing ? (
										<IconTerminalOutline14 size={12} className="flex-none" style={{ color: "var(--dsw-success)" }} aria-hidden="true" />
									) : failedExit ? (
										<IconAlertCircle14 size={12} className="flex-none" style={{ color: "var(--dsw-danger)" }} aria-hidden="true" />
									) : (
										<IconCheckOutline14 size={12} className="flex-none" style={{ color: "var(--dsw-label-caption)" }} aria-hidden="true" />
									)}
									<span className="max-w-[46%] flex-none truncate font-medium" style={{ fontSize: 12, color: "var(--dsw-label-primary)" }}>
										{primary}
									</span>
									{meta && (
										<span className="min-w-0 flex-1 truncate font-mono" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}>
											{meta}
										</span>
									)}
								</button>
								<div className={css.taskTrailing}>
									{isStopping ? (
										<span className={css.taskStatusNote} data-testid={`overview-bg-stopping-${term.id}`}>
											{t.overviewStopping}
										</span>
									) : isFailedStop ? (
										<span className={css.taskStatusError} data-testid={`overview-bg-stop-failed-${term.id}`}>
											{t.overviewStopFailed}
										</span>
									) : (
										<>
											{elapsed && (
												<span className={css.taskTime} data-testid={`overview-bg-time-${term.id}`}>
													{elapsed}
												</span>
											)}
											<button
												type="button"
												data-testid={`overview-bg-stop-${term.id}`}
												data-stop-state={isArmed ? "armed" : "idle"}
												aria-label={isArmed ? t.overviewStopConfirmTip : t.overviewStopTask}
												title={isArmed ? t.overviewStopConfirmTip : t.overviewStopTask}
												className={css.stopBtn}
												onMouseEnter={dismissHoverCardNow}
												onClick={(event) => {
													event.stopPropagation();
													handleStopButtonClick(term);
												}}
											>
												{isArmed ? t.overviewStopConfirm : <IconCloseOutline14 size={11} />}
											</button>
										</>
									)}
								</div>
							</div>
						);
					})}

					{backgroundTerminals.length > PREVIEW_LIMIT && (
						<button
							type="button"
							data-testid="overview-bg-tasks-toggle"
							className="pw-overview-item -mx-1.5 rounded-lg px-2 py-1 text-left"
							style={{ fontSize: 12, color: "var(--dsw-label-caption)" }}
							onClick={() => setBgTasksExpanded((prev) => !prev)}
						>
							{bgTasksExpanded ? t.chipCollapse : t.overviewTasksMore.replace("{n}", String(hiddenBgCount))}
						</button>
					)}
				</div>
			)}
		</div>
	);

	const renderOutputsBody = () => (
		<div className="flex flex-col gap-0.5 px-4 pb-3 pt-1" data-testid="overview-outputs-body">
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
									<span className="min-w-0 flex-1 truncate" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}>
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
							{outputsExpanded ? t.chipCollapse : t.overviewOutputsMore.replace("{n}", String(hiddenOutputCount))}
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
			case "outputs":
				return {
					title: t.overviewSectionOutputs,
					badge:
						outputs.items.length > 0 ? (
							<span className="flex-none" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}>
								{outputs.items.length}
							</span>
						) : null,
					body: renderOutputsBody,
				};
		}
	};

	const hoverDetail = useMemo<HoverDetailModel | null>(() => {
		if (!active || !hoverTarget) return null;
		if (hoverTarget.kind === "tool") {
			const tool = runningTools.find((item) => item.id === hoverTarget.id);
			if (!tool) return null;
			return { ...buildToolHoverDetail(tool), anchorRect: hoverTarget.anchorRect, panelLeft: hoverTarget.panelLeft };
		}
		const term = visibleBgTerminals.find((item) => item.id === hoverTarget.id);
		if (!term) return null;
		return { ...buildTerminalHoverDetail(term), anchorRect: hoverTarget.anchorRect, panelLeft: hoverTarget.panelLeft };
	}, [active, hoverTarget, runningTools, visibleBgTerminals, buildToolHoverDetail, buildTerminalHoverDetail]);

	useEffect(() => {
		if (hoverTarget && !hoverDetail) {
			hoverWasOpenRef.current = false;
			setHoverTarget(null);
		}
	}, [hoverTarget, hoverDetail]);

	useLayoutEffect(() => {
		if (!hoverDetail || !hoverCardRef.current) return;
		const measured = hoverCardRef.current.offsetHeight;
		if (measured > 0 && Math.abs(measured - hoverCardHeight) > 1) {
			setHoverCardHeight(measured);
		}
	}, [hoverDetail, hoverCardHeight]);

	const hoverCardPos = hoverDetail ? computeHoverCardPosition(hoverDetail, hoverCardHeight) : null;

	return (
		<div ref={panelRootRef} className="flex h-full min-h-0 flex-col py-1.5" data-testid="overview-panel">
			<div
				className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
				onScroll={dismissHoverCardNow}
			>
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
							className="pw-overview-section group/section relative"
							onDragOver={(event) => handleDragOver(id, event)}
							onDragLeave={(event) => handleDragLeave(id, event)}
							onDrop={(event) => handleDrop(id, event)}
						>
							{index > 0 && (
								<div className="mx-4 my-0.5 border-t" style={{ borderColor: "var(--dsw-border-l1)" }} aria-hidden="true" />
							)}
							<div
								draggable
								data-testid={`overview-section-header-${id}`}
								className="pw-overview-section-head flex items-center gap-1 px-4 pb-1.5 pt-2.5"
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
									<span
										className={meta.flexibleBadge ? "flex-none" : "truncate"}
										style={{ fontSize: 12.5, fontWeight: 500, color: "var(--dsw-label-tertiary)" }}
									>
										{meta.title}
									</span>
									<IconChevronDown14
										size={11}
										className="flex-none opacity-60 transition-transform duration-150"
										style={{
											color: "var(--dsw-label-caption)",
											transform: isCollapsed ? "rotate(-90deg)" : "rotate(0deg)",
										}}
										aria-hidden="true"
									/>
									{meta.badge}
								</button>
								{meta.action}
								{index === 0 && orderCustomized && (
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
								{index === 0 && cwd && (
									<button
										type="button"
										className="icon-btn flex-none"
										style={{ width: 22, height: 22, color: "var(--dsw-label-tertiary)" }}
										title={t.panelRefresh}
										aria-label={t.panelRefresh}
										onClick={handleRefresh}
									>
										<IconRefreshOutline14 size={13} className={gitLoading ? "piweb-spin" : undefined} />
									</button>
								)}
								<button
									ref={(el) => {
										dragHandleRefs.current[id] = el;
									}}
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
								<div id={`${panelId}-${id}-body`} className={css.sectionBody}>
									{meta.body()}
								</div>
							)}
						</section>
					);
				})}
			</div>

			{hoverDetail && hoverCardPos && typeof document !== "undefined"
				? createPortal(
						<div
							ref={hoverCardRef}
							role="tooltip"
							data-testid="overview-hover-card"
							className={css.hoverCard}
							style={{ left: hoverCardPos.left, top: hoverCardPos.top }}
						>
							<div className={css.hoverTitle}>{hoverDetail.title}</div>
							<div className={css.hoverStatus}>
								<span className={css.hoverStatusDot} style={{ background: hoverDetail.statusColor }} aria-hidden="true" />
								<span>{hoverDetail.statusLabel}</span>
								{typeof hoverDetail.startedAt === "number" && (
									<span className="ml-auto font-mono tabular-nums" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}>
										{formatElapsedDuration(now - hoverDetail.startedAt, durationLabels)}
									</span>
								)}
							</div>
							{hoverDetail.code && <div className={css.hoverCode}>{hoverDetail.code}</div>}
							{hoverDetail.metaLines.length > 0 && (
								<div className={css.hoverMeta}>
									{hoverDetail.metaLines.map((line, idx) => (
										<span key={idx}>{line}</span>
									))}
								</div>
							)}
						</div>,
						document.body,
					)
				: null}
		</div>
	);
});
