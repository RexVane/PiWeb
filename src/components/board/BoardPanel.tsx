"use client";

import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type DragEvent,
	type KeyboardEvent,
	type ReactNode,
} from "react";
import { IconCloseOutline14, IconPanelRightOutline16, IconRefreshOutline14 } from "@/components/icons";
import { IconFloatPanel16 } from "@/components/icons-kettu";
import { useI18n } from "@/i18n";
import { useBoardT } from "@/i18n-board";
import { useBoardStore } from "@/lib/board-store";
import {
	BOARD_SECTION_IDS,
	type BoardGitSummary,
	type BoardPanelProps,
	type BoardSectionId,
	type BoardStatusItem,
	type BoardStatusPayload,
} from "@/lib/contracts/kettu-refresh";
import {
	AUTO_PEEK_MS,
	BOARD_AGENT_ENDED_LIMIT,
	collectFinishedTools,
	deriveBoardGitSummary,
	fetchBoardGitInfo,
	fetchBoardPayload,
	fetchBoardSessionMessages,
	isDefaultBoardOrder,
	moveBoardSectionOrder,
	partitionArtifacts,
	partitionStatusItems,
	partitionTerminals,
	shouldAutoPeekDrawer,
	type BoardGitInfoLike,
	type FinishedToolSummary,
} from "@/lib/kettu-board-client";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import { deriveOverviewOutputs, type OverviewGitFile, type OverviewToolSnapshot, type OverviewOutputItem } from "@/lib/overview-data";
import { extractRunningTools, type DurationFormatLabels, type RunningToolSummary } from "@/lib/session-island";
import { refreshTerminalState, retainTerminalStream, terminalsForScope, useTerminalStore } from "@/lib/terminal-client";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";
import type { WebMessage } from "@/lib/types";
import { AgentsSection } from "./AgentsSection";
import { ArtifactsSection } from "./ArtifactsSection";
import type { BoardSectionShellProps } from "./BoardSection";
import { GitSection } from "./GitSection";
import { ProjectCard } from "./ProjectCard";
import { StatusSection } from "./StatusSection";
import { TerminalsSection } from "./TerminalsSection";
import css from "./BoardPanel.module.css";

const EMPTY_MESSAGES: WebMessage[] = [];
const EMPTY_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_ATTENTION: NonNullable<BoardPanelProps["attentionDialogs"]> = [];
const EMPTY_GIT_FILES: OverviewGitFile[] = [];
const EMPTY_STATUS_ITEMS: BoardStatusItem[] = [];
/** 状态分区后台低频刷新间隔（页面不可见时跳过）。 */
const BOARD_STATUS_POLL_MS = 60_000;

function isBoardSectionId(value: unknown): value is BoardSectionId {
	return typeof value === "string" && (BOARD_SECTION_IDS as readonly string[]).includes(value);
}

/**
 * Kettu 风格看板主面板（用于右侧抽屉标签页 / 停靠 Side / 悬浮轨）：
 * 顶部固定项目卡片 + 五个可拖拽排序分区（Git / 智能体 / 终端 / 状态 / 产物）。
 *
 * 数据来源：
 * - Git 摘要与 PR / Issue：`GET /api/board?cwd=`（失败时用 `GET /api/git` 兜底，绝不白屏）；
 * - 终端：复用 terminal-client 的 store / SSE / 快照；
 * - 产物：`deriveOverviewOutputs`（props 未传 messages 时按 sessionPath 冷读兜底）；
 * - 分区顺序、折叠态、底部抽屉开关、显示位置：全部来自 board-store 持久化状态。
 */
export function BoardPanel({
	cwd,
	workspaceName = "",
	sessionPath = "",
	hasSession,
	messages,
	tools,
	attentionDialogs = EMPTY_ATTENTION,
	contextUsage,
	contextModel,
	contextSource,
	gitRefreshKey,
	active = true,
	placement = "side",
	onOpenFile,
	onOpenGitDiff,
	onOpenTerminal,
	onOpenDrawerSection,
	onFocusAttention,
	onOpenGitPane,
}: BoardPanelProps) {
	const { t } = useBoardT();
	const { t: baseT } = useI18n();
	const store = useBoardStore();
	const hasWorkspace = Boolean(cwd) && !isNoWorkspaceSentinel(cwd);
	const order = store.sectionOrder;

	// ---------- 时间滴答（仅存在计时项时每秒刷新） ----------
	const [now, setNow] = useState(() => Date.now());

	// ---------- Git / 看板后端数据 ----------
	// 数据与所属 cwd / sessionPath 绑定存储：切换工作区或会话时，旧响应与旧状态在渲染层立即失效，绝不串旧数据。
	const [boardTick, setBoardTick] = useState(0);
	const [boardState, setBoardState] = useState<{ cwd: string; payload: BoardStatusPayload | null; error: string }>({
		cwd: "",
		payload: null,
		error: "",
	});
	const [gitState, setGitState] = useState<{ cwd: string; info: BoardGitInfoLike | null; error: string; loading: boolean }>({
		cwd: "",
		info: null,
		error: "",
		loading: false,
	});
	const boardReqRef = useRef<{ version: number; controller?: AbortController }>({ version: 0 });
	const gitReqRef = useRef<{ version: number; controller?: AbortController }>({ version: 0 });

	// 手动/动作触发的请求都走这两个命令式加载器：后发请求会中止先发请求，过期响应直接丢弃。
	const loadBoardPayload = useCallback((targetCwd: string, options: { force?: boolean } = {}) => {
		boardReqRef.current.controller?.abort();
		const version = ++boardReqRef.current.version;
		const controller = new AbortController();
		boardReqRef.current.controller = controller;
		const isCurrent = () => !controller.signal.aborted && boardReqRef.current.version === version;
		void fetchBoardPayload(targetCwd, { signal: controller.signal, force: options.force === true }).then((result) => {
			if (!isCurrent()) return;
			if (result.ok && result.data) setBoardState({ cwd: targetCwd, payload: result.data, error: "" });
			else setBoardState({ cwd: targetCwd, payload: null, error: result.error || "" });
		});
	}, []);

	const loadGitInfo = useCallback((targetCwd: string) => {
		gitReqRef.current.controller?.abort();
		const version = ++gitReqRef.current.version;
		const controller = new AbortController();
		gitReqRef.current.controller = controller;
		const isCurrent = () => !controller.signal.aborted && gitReqRef.current.version === version;
		// 同一 cwd 刷新时保留旧摘要直到新结果返回，避免分支/统计闪空。
		setGitState((prev) => ({ cwd: targetCwd, info: prev.cwd === targetCwd ? prev.info : null, error: "", loading: true }));
		void fetchBoardGitInfo(targetCwd, controller.signal).then((result) => {
			if (!isCurrent()) return;
			if (result.ok && result.data) setGitState({ cwd: targetCwd, info: result.data, error: "", loading: false });
			else setGitState({ cwd: targetCwd, info: null, error: result.error || "", loading: false });
		});
	}, []);

	// 自动加载：挂载 / cwd 变化 / gitRefreshKey 变化（更新 Git 摘要）/ 60 秒低频轮询（不带 force=1）
	useEffect(() => {
		if (!active || !hasWorkspace) {
			boardReqRef.current.controller?.abort();
			boardReqRef.current.version += 1;
			setBoardState({ cwd: "", payload: null, error: "" });
			return;
		}
		loadBoardPayload(cwd, { force: false });
	}, [active, hasWorkspace, cwd, gitRefreshKey, boardTick, loadBoardPayload]);

	useEffect(() => {
		if (!active || !hasWorkspace) {
			gitReqRef.current.controller?.abort();
			gitReqRef.current.version += 1;
			setGitState({ cwd: "", info: null, error: "", loading: false });
			return;
		}
		loadGitInfo(cwd);
	}, [active, hasWorkspace, cwd, gitRefreshKey, loadGitInfo]);

	// 卸载时中止在途请求，避免对已卸载组件 setState。
	useEffect(() => {
		const boardReq = boardReqRef;
		const gitReq = gitReqRef;
		return () => {
			boardReq.current.controller?.abort();
			boardReq.current.version += 1;
			gitReq.current.controller?.abort();
			gitReq.current.version += 1;
		};
	}, []);

	// 状态分区低频刷新（60 秒；页面不可见时不轮询）
	useEffect(() => {
		if (!active || !hasWorkspace) return;
		const timer = setInterval(() => {
			if (typeof document !== "undefined" && document.hidden) return;
			setBoardTick((count) => count + 1);
		}, BOARD_STATUS_POLL_MS);
		return () => clearInterval(timer);
	}, [active, hasWorkspace]);

	// 只有属于当前 cwd 的响应才会被采用
	const boardPayload = hasWorkspace && boardState.cwd === cwd ? boardState.payload : null;
	const boardError = hasWorkspace && boardState.cwd === cwd ? boardState.error : "";
	const gitInfo = hasWorkspace && gitState.cwd === cwd ? gitState.info : null;
	const gitError = hasWorkspace && gitState.cwd === cwd ? gitState.error : "";
	const loading = active && hasWorkspace && (gitState.cwd !== cwd || gitState.loading);

	// ---------- 独立兜底：props 未传 messages 时按 sessionPath 冷读只读会话 ----------
	const providedMessages = messages ?? EMPTY_MESSAGES;
	const messagesEmpty = providedMessages.length === 0;
	const [fallbackState, setFallbackState] = useState<{ sessionPath: string; messages: WebMessage[] }>({
		sessionPath: "",
		messages: [],
	});
	useEffect(() => {
		if (!active || !messagesEmpty || !hasSession || !sessionPath) return;
		const controller = new AbortController();
		void fetchBoardSessionMessages(sessionPath, controller.signal).then((list) => {
			if (!controller.signal.aborted) setFallbackState({ sessionPath, messages: list });
		});
		return () => controller.abort();
	}, [active, messagesEmpty, hasSession, sessionPath]);
	const fallbackMessages = hasSession && fallbackState.sessionPath === sessionPath ? fallbackState.messages : EMPTY_MESSAGES;
	const effectiveMessages = messagesEmpty ? fallbackMessages : providedMessages;
	const effectiveTools = tools ?? EMPTY_TOOLS;

	// ---------- 终端 store（复用 OverviewPanel 的 scope / SSE / 刷新逻辑） ----------
	const terminalState = useTerminalStore();
	const terminalScopeKey = normalizeTerminalScopeKey(sessionPath, cwd);
	const rawTerminals = useMemo(
		() => (terminalScopeKey ? terminalsForScope(terminalState, terminalScopeKey) : []),
		[terminalState, terminalScopeKey],
	);
	const terminalPartition = useMemo(() => partitionTerminals(rawTerminals), [rawTerminals]);

	useEffect(() => {
		if (typeof EventSource === "undefined") return;
		return retainTerminalStream(terminalScopeKey);
	}, [terminalScopeKey]);

	useEffect(() => {
		if (!active || !terminalScopeKey) return;
		void refreshTerminalState({ sessionPath, cwd, scopeKey: terminalScopeKey }).catch(() => {});
	}, [active, terminalScopeKey, sessionPath, cwd]);

	const activeTerminalCount = terminalPartition.active.length;
	useEffect(() => {
		if (!active || !terminalScopeKey || activeTerminalCount === 0) return;
		const timer = setInterval(() => {
			void refreshTerminalState({ sessionPath, cwd, scopeKey: terminalScopeKey }).catch(() => {});
		}, 3000);
		return () => clearInterval(timer);
	}, [active, terminalScopeKey, sessionPath, cwd, activeTerminalCount]);

	// ---------- 派生数据 ----------
	const gitSummary: BoardGitSummary = useMemo(
		() => deriveBoardGitSummary(boardPayload?.git, gitInfo),
		[boardPayload?.git, gitInfo],
	);
	const gitFiles = useMemo<OverviewGitFile[]>(
		() => (Array.isArray(gitInfo?.files) ? gitInfo.files : EMPTY_GIT_FILES),
		[gitInfo],
	);
	const outputs = useMemo(
		() => deriveOverviewOutputs({ gitFiles, messages: effectiveMessages, tools: effectiveTools, cwd: hasWorkspace ? cwd : "", repoRoot: gitSummary.root }),
		[gitFiles, effectiveMessages, effectiveTools, cwd, hasWorkspace, gitSummary.root],
	);
	const artifactPartition = useMemo(() => partitionArtifacts(outputs.items), [outputs.items]);
	const statusItems = boardPayload?.items ?? EMPTY_STATUS_ITEMS;
	const statusPartition = useMemo(() => partitionStatusItems(statusItems), [statusItems]);
	const runningTools = useMemo<RunningToolSummary[]>(() => extractRunningTools(effectiveTools), [effectiveTools]);
	const finishedTools = useMemo<FinishedToolSummary[]>(() => collectFinishedTools(effectiveTools, BOARD_AGENT_ENDED_LIMIT), [effectiveTools]);

	const hasTimedActive = useMemo(
		() =>
			terminalPartition.active.some((item) => typeof item.startedAt === "number")
			|| runningTools.some((item) => typeof item.startedAt === "number")
			|| attentionDialogs.some((item) => typeof item.ts === "number"),
		[terminalPartition.active, runningTools, attentionDialogs],
	);
	useEffect(() => {
		if (!hasTimedActive) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasTimedActive]);

	const durationLabels = useMemo<DurationFormatLabels>(
		() => ({
			seconds: t("durationSeconds"),
			minutes: t("durationMinutes"),
			hours: t("durationHours"),
			days: t("durationDays"),
		}),
		[t],
	);

	// ---------- 底部「+N」抽屉自动 peek（条目从主区移入折叠区时短暂展开 4 秒） ----------
	const [autoPeek, setAutoPeek] = useState<Partial<Record<BoardSectionId, number>>>({});
	const userTouchedRef = useRef<Partial<Record<BoardSectionId, boolean>>>({});
	const prevFoldedRef = useRef<Partial<Record<BoardSectionId, string[] | null>>>({});
	const prevActiveRef = useRef<Partial<Record<BoardSectionId, string[] | null>>>({});

	const foldedKeysBySection = useMemo<Record<BoardSectionId, string[]>>(
		() => ({
			git: [],
			agents: finishedTools.map((tool) => tool.id),
			terminals: terminalPartition.folded.map((term) => term.id),
			status: statusPartition.folded.map((item) => item.key),
			artifacts: artifactPartition.folded.map((item) => item.path),
		}),
		[finishedTools, terminalPartition.folded, statusPartition.folded, artifactPartition.folded],
	);
	const activeKeysBySection = useMemo<Record<BoardSectionId, string[]>>(
		() => ({
			git: [],
			agents: [...attentionDialogs.map((dialog) => `attention:${dialog.id}`), ...runningTools.map((tool) => tool.id)],
			terminals: terminalPartition.active.map((term) => term.id),
			status: statusPartition.active.map((item) => item.key),
			artifacts: artifactPartition.active.map((item) => item.path),
		}),
		[attentionDialogs, runningTools, terminalPartition.active, statusPartition.active, artifactPartition.active],
	);
	const foldedSignature = BOARD_SECTION_IDS.map((id) => `${id}:${foldedKeysBySection[id].join(",")}`).join("|");
	const activeSignature = BOARD_SECTION_IDS.map((id) => `${id}:${activeKeysBySection[id].join(",")}`).join("|");
	const singleLayerBySection: Record<BoardSectionId, boolean> = {
		git: false,
		agents: attentionDialogs.length === 0 && runningTools.length === 0 && finishedTools.length > 0,
		terminals: terminalPartition.singleLayer,
		status: statusPartition.singleLayer,
		artifacts: artifactPartition.singleLayer,
	};
	const singleLayerSignature = BOARD_SECTION_IDS.map((id) => (singleLayerBySection[id] ? "1" : "0")).join("");
	const moreDrawerOpen = store.moreDrawerOpen;

	// 切换工作区 / 会话时重置自动 peek 基线与状态，避免上一项目的折叠键污染新项目。
	useEffect(() => {
		prevFoldedRef.current = {};
		prevActiveRef.current = {};
		userTouchedRef.current = {};
		setAutoPeek({});
	}, [cwd, sessionPath]);

	useEffect(() => {
		const toPeek: BoardSectionId[] = [];
		for (const id of BOARD_SECTION_IDS) {
			const nextKeys = foldedKeysBySection[id];
			const prevKeys = prevFoldedRef.current[id] ?? null;
			const prevActive = prevActiveRef.current[id] ?? null;
			const peek = shouldAutoPeekDrawer({
				prevActiveKeys: prevActive,
				prevFoldedKeys: prevKeys,
				nextFoldedKeys: nextKeys,
				drawerOpen: Boolean(moreDrawerOpen[id]),
				userTouched: Boolean(userTouchedRef.current[id]),
				singleLayer: singleLayerBySection[id],
			});
			prevFoldedRef.current[id] = nextKeys;
			prevActiveRef.current[id] = activeKeysBySection[id];
			if (peek) toPeek.push(id);
		}
		if (toPeek.length > 0) {
			const until = Date.now() + AUTO_PEEK_MS;
			setAutoPeek((prev) => {
				const next = { ...prev };
				for (const id of toPeek) next[id] = until;
				return next;
			});
		}
		// 签名覆盖了实际读取的数据变化（active / folded / singleLayer）
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [foldedSignature, activeSignature, singleLayerSignature]);

	useEffect(() => {
		const activePeeks = Object.entries(autoPeek).filter((entry): entry is [BoardSectionId, number] => typeof entry[1] === "number");
		if (activePeeks.length === 0) return;
		const nearest = Math.min(...activePeeks.map(([, until]) => until));
		const delay = Math.max(0, nearest - Date.now()) + 30;
		const timer = setTimeout(() => {
			const current = Date.now();
			setAutoPeek((prev) => {
				let changed = false;
				const next = { ...prev };
				for (const id of Object.keys(next) as BoardSectionId[]) {
					const until = next[id];
					if (typeof until === "number" && until <= current) {
						delete next[id];
						changed = true;
					}
				}
				return changed ? next : prev;
			});
		}, delay);
		return () => clearTimeout(timer);
	}, [autoPeek]);

	const isDrawerOpen = useCallback(
		(id: BoardSectionId) => moreDrawerOpen[id] === true || typeof autoPeek[id] === "number",
		[moreDrawerOpen, autoPeek],
	);

	const handleToggleMore = (id: BoardSectionId) => {
		userTouchedRef.current[id] = true;
		if (typeof autoPeek[id] === "number") {
			// 当前抽屉是自动 peek 打开的：点击视为收起，不再把 store 开关翻成打开。
			setAutoPeek((prev) => {
				if (prev[id] === undefined) return prev;
				const next = { ...prev };
				delete next[id];
				return next;
			});
			if (moreDrawerOpen[id]) store.toggleMoreDrawer(id);
			return;
		}
		store.toggleMoreDrawer(id);
	};

	// ---------- 拖拽与键盘重排 ----------
	const [draggingId, setDraggingId] = useState<BoardSectionId | null>(null);
	const draggingRef = useRef<BoardSectionId | null>(null);
	const [dropTarget, setDropTarget] = useState<{ id: BoardSectionId; after: boolean } | null>(null);
	const gripRefs = useRef<Partial<Record<BoardSectionId, HTMLButtonElement | null>>>({});

	const clearDrag = useCallback(() => {
		draggingRef.current = null;
		setDraggingId(null);
		setDropTarget(null);
	}, []);

	const resolveDropAfter = (targetId: BoardSectionId, event: DragEvent<HTMLElement>, sourceId: BoardSectionId): boolean => {
		const rect = event.currentTarget.getBoundingClientRect();
		if (rect.height > 0 && Number.isFinite(event.clientY)) {
			return event.clientY >= rect.top + rect.height / 2;
		}
		if (Number.isFinite(event.clientY) && event.clientY > 0) return true;
		return order.indexOf(sourceId) < order.indexOf(targetId);
	};

	const handleDragStart = (id: BoardSectionId, event: DragEvent<HTMLElement>) => {
		draggingRef.current = id;
		setDraggingId(id);
		try {
			event.dataTransfer.effectAllowed = "move";
			event.dataTransfer.setData("text/plain", id);
		} catch {
			/* synthetic events in tests may omit dataTransfer */
		}
	};

	const handleDragOver = (targetId: BoardSectionId, event: DragEvent<HTMLElement>) => {
		const sourceId = draggingRef.current;
		if (!sourceId || sourceId === targetId) return;
		event.preventDefault();
		try {
			event.dataTransfer.dropEffect = "move";
		} catch {
			/* ignore synthetic event dataTransfer restrictions */
		}
		const after = resolveDropAfter(targetId, event, sourceId);
		const candidate = moveBoardSectionOrder(order, sourceId, targetId, after);
		const changesOrder = candidate.some((item, index) => item !== order[index]);
		if (!changesOrder) {
			setDropTarget((prev) => (prev?.id === targetId ? null : prev));
			return;
		}
		setDropTarget((prev) => (prev?.id === targetId && prev.after === after ? prev : { id: targetId, after }));
	};

	const handleDragLeave = (targetId: BoardSectionId, event: DragEvent<HTMLElement>) => {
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

	const handleDrop = (targetId: BoardSectionId, event: DragEvent<HTMLElement>) => {
		event.preventDefault();
		let transferred = "";
		try {
			transferred = event.dataTransfer.getData("text/plain");
		} catch {
			/* ignore */
		}
		const sourceId = draggingRef.current ?? (isBoardSectionId(transferred) ? transferred : null);
		if (sourceId && sourceId !== targetId) {
			const after = resolveDropAfter(targetId, event, sourceId);
			const nextOrder = moveBoardSectionOrder(order, sourceId, targetId, after);
			if (nextOrder.some((item, index) => item !== order[index])) {
				store.moveBoardSection(nextOrder);
			}
		}
		clearDrag();
	};

	const handleReorderKeyDown = (id: BoardSectionId, event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		const index = order.indexOf(id);
		if (index < 0) return;
		if (event.key === "ArrowUp" && index > 0) {
			event.preventDefault();
			store.moveBoardSection(moveBoardSectionOrder(order, id, order[index - 1]!, false));
			setTimeout(() => gripRefs.current[id]?.focus({ preventScroll: true }), 0);
		} else if (event.key === "ArrowDown" && index < order.length - 1) {
			event.preventDefault();
			store.moveBoardSection(moveBoardSectionOrder(order, id, order[index + 1]!, true));
			setTimeout(() => gripRefs.current[id]?.focus({ preventScroll: true }), 0);
		}
	};

	// ---------- 工具栏动作 ----------
	// 手动刷新：仅这一次请求给 /api/board 带上 force=1（跳过服务端 GitHub 引用缓存），并重拉 /api/git 文件清单。
	const handleManualRefresh = useCallback(() => {
		if (!active || !hasWorkspace) return;
		loadBoardPayload(cwd, { force: true });
		loadGitInfo(cwd);
	}, [active, cwd, hasWorkspace, loadBoardPayload, loadGitInfo]);

	// Git 写操作（pull / push）成功后的刷新：不带 force=1，只更新看板与 Git 数据。
	const handleActionRefresh = useCallback(() => {
		if (!active || !hasWorkspace) return;
		loadBoardPayload(cwd, { force: false });
		loadGitInfo(cwd);
	}, [active, cwd, hasWorkspace, loadBoardPayload, loadGitInfo]);

	const handlePlacementToggle = () => {
		if (placement === "floating") {
			// 悬浮 → 停靠：关闭悬浮轨并通知外层打开右侧抽屉的看板标签。
			store.setBoardPlacement("side");
			store.setFloatingBoardOpen(false);
			if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("piweb:board-dock-requested"));
			return;
		}
		// 停靠 → 悬浮：先让 DrawerPanel 关闭抽屉里的看板，避免同时出现两份看板。
		store.setBoardPlacement("floating");
		store.setFloatingBoardOpen(true);
		if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("piweb:board-close-requested"));
	};

	const handleCloseBoard = () => {
		if (placement === "floating") {
			store.setFloatingBoardOpen(false);
			return;
		}
		// 停靠模式由外层（DrawerPanel）监听并关闭自身；同时确保悬浮轨不残留。
		store.setFloatingBoardOpen(false);
		if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("piweb:board-close-requested"));
	};

	// 产物条目是否真的可打开：Git 改动需要 onOpenGitDiff，会话写入文件需要 onOpenFile；都没有时渲染为静态行。
	const isOutputOpenable = useCallback(
		(item: OverviewOutputItem) => Boolean((item.diffMode && onOpenGitDiff) || onOpenFile),
		[onOpenFile, onOpenGitDiff],
	);

	const openOutputItem = useCallback(
		(item: OverviewOutputItem) => {
			if (item.diffMode && onOpenGitDiff) {
				onOpenGitDiff({
					path: item.path,
					...(item.from ? { from: item.from } : {}),
					mode: item.diffMode,
					label:
						item.diffMode === "staged"
							? baseT.gitStagedDiff
							: item.diffMode === "untracked"
								? baseT.gitUntracked
								: baseT.gitWorktreeDiff,
				});
				return;
			}
			onOpenFile?.(item.path);
		},
		[baseT.gitStagedDiff, baseT.gitUntracked, baseT.gitWorktreeDiff, onOpenFile, onOpenGitDiff],
	);

	const refreshAction = (
		<button
			type="button"
			className="icon-btn"
			style={{ width: 22, height: 22, color: "var(--dsw-label-tertiary)" }}
			title={t("refresh")}
			aria-label={t("refresh")}
			data-testid="board-refresh"
			onClick={handleManualRefresh}
		>
			<IconRefreshOutline14 size={12} className={loading ? "piweb-spin" : undefined} aria-hidden="true" />
		</button>
	);

	const makeShell = (id: BoardSectionId, index: number, headerAction?: ReactNode): BoardSectionShellProps => ({
		index,
		open: store.collapsedSections[id] !== true,
		onToggleOpen: () => store.toggleBoardSection(id),
		drawerOpen: isDrawerOpen(id),
		onToggleDrawer: () => handleToggleMore(id),
		dragging: draggingId === id,
		dropPosition: dropTarget?.id === id ? (dropTarget.after ? "after" : "before") : null,
		onDragStart: (event) => handleDragStart(id, event),
		onDragEnd: clearDrag,
		onDragOver: (event) => handleDragOver(id, event),
		onDragLeave: (event) => handleDragLeave(id, event),
		onDrop: (event) => handleDrop(id, event),
		gripRef: (element) => {
			gripRefs.current[id] = element;
		},
		onGripKeyDown: (event) => handleReorderKeyDown(id, event),
		headerAction,
	});

	const renderSection = (id: BoardSectionId, index: number) => {
		switch (id) {
			case "git":
				return (
					<GitSection
						key={id}
						shell={makeShell(id, index, refreshAction)}
						cwd={cwd}
						hasWorkspace={hasWorkspace}
						git={gitSummary}
						gitFiles={gitFiles}
						loading={loading}
						error={gitError}
						onRefresh={handleActionRefresh}
						onOpenGitDiff={onOpenGitDiff}
						onOpenDrawerSection={onOpenDrawerSection}
						onOpenGitPane={onOpenGitPane}
					/>
				);
			case "agents":
				return (
					<AgentsSection
						key={id}
						shell={makeShell(id, index)}
						attentionDialogs={attentionDialogs}
						runningTools={runningTools}
						finishedTools={finishedTools}
						now={now}
						durationLabels={durationLabels}
						onFocusAttention={onFocusAttention}
					/>
				);
			case "terminals":
				return (
					<TerminalsSection
						key={id}
						shell={makeShell(id, index)}
						partition={terminalPartition}
						scopeKey={terminalScopeKey}
						active={active}
						now={now}
						durationLabels={durationLabels}
						onOpenTerminal={onOpenTerminal}
					/>
				);
			case "status":
				return (
					<StatusSection
						key={id}
						shell={makeShell(id, index)}
						items={statusItems}
						error={boardError || boardPayload?.error || ""}
						now={now}
					/>
				);
			case "artifacts":
				return (
					<ArtifactsSection
						key={id}
						shell={makeShell(id, index)}
						items={outputs.items}
						onOpenItem={openOutputItem}
						isItemOpenable={isOutputOpenable}
					/>
				);
		}
	};

	const orderCustomized = !isDefaultBoardOrder(order);
	const placementLabel = placement === "floating" ? t("dockToSide") : t("floatBoard");

	return (
		<div className={css.panel} data-testid="board-panel" data-placement={placement} data-cwd={cwd}>
			<div className={css.toolbar} data-testid="board-toolbar">
				{orderCustomized && (
					<button
						type="button"
						className={css.toolBtn}
						data-testid="board-reset-order"
						title={t("resetOrder")}
						aria-label={t("resetOrder")}
						onClick={() => store.resetBoardOrder()}
					>
						<span>{t("resetOrder")}</span>
					</button>
				)}
				<button
					type="button"
					className={css.toolBtn}
					data-testid="board-placement-toggle"
					title={placementLabel}
					aria-label={placementLabel}
					onClick={handlePlacementToggle}
				>
					{placement === "floating" ? <IconPanelRightOutline16 size={14} aria-hidden="true" /> : <IconFloatPanel16 size={14} aria-hidden="true" />}
				</button>
				<button
					type="button"
					className={css.toolBtn}
					data-testid="board-close"
					title={t("closeBoard")}
					aria-label={t("closeBoard")}
					onClick={handleCloseBoard}
				>
					<IconCloseOutline14 size={13} aria-hidden="true" />
				</button>
			</div>

			<ProjectCard
				cwd={cwd}
				workspaceName={workspaceName}
				hasWorkspace={hasWorkspace}
				git={gitSummary}
				contextUsage={contextUsage}
				contextModel={contextModel}
				contextSource={contextSource}
				onOpenDrawerSection={onOpenDrawerSection}
				onOpenTerminal={onOpenTerminal}
				onOpenGitPane={onOpenGitPane}
				card={placement === "floating"}
			/>

			<div className={css.scroll} data-testid="board-scroll">
				<div className={placement === "floating" ? css.sectionsCard : undefined} data-testid="board-sections">
					{order.map((id, index) => renderSection(id, index))}
				</div>
			</div>
		</div>
	);
}
