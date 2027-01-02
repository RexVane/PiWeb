"use client";
import { safeLocalStorage } from "@/lib/browser-storage";
import { clientFetch as fetch } from "@/lib/client-fetch";


/**
 * AppShell：三栏网格（对齐 dsh ui-layout 几何）+ 拖拽调宽 + 侧栏窄条 +
 * 头部（对话/轨迹标签 + Session log）+ Hero 新会话页 + 设置弹窗。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties } from "react";
import shellStyles from "./AppShell.module.css";
import { HeroStage, type HeroRecentSession } from "@/components/hero/HeroStage";
import { ProjectPicker } from "@/components/chat-input/ProjectPicker";
import { ChatInput, EMPTY_CHAT_DRAFT, type ChatDraft, type ChatDraftUpdate, type DraftStore } from "@/components/ChatInput";
import { ErrorToast } from "@/components/ErrorToast";
import { ExtensionDialogHost, ExtensionNotices, ExtensionWidgets } from "@/components/ExtensionUI";
import { UpdateNotice } from "@/components/update/UpdateNotice";
import dynamic from "next/dynamic";
import { SessionSidebar, type WorkspaceView } from "@/components/SessionSidebar";
import { SessionTitleMenu } from "@/components/SessionTitleMenu";
import { SessionIslandToggle } from "@/components/SessionIslandToggle";
import type { DrawerSection } from "@/components/DrawerPanel";
import type { GitWorkbenchCommand, GitWorkbenchTab } from "@/components/git-workbench/types";
import { MessageEditor, type EditablePrompt } from "@/components/chat/MessageEditor";
import { preserveChatReadingPosition } from "@/components/chat/reading-anchor";
import { canonicalDraftPath, knownWorkspaceCwds, sameWorkspacePath } from "@/lib/workspace-path";
import { refreshTerminalState, setActiveTerminalId } from "@/lib/terminal-client";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";
import {
	RIGHT_DEFAULT_FALLBACK,
	RIGHT_MIN,
	SIDEBAR_DEFAULT_FALLBACK,
	SIDEBAR_MAX,
	SIDEBAR_MIN,
	resolveInitialColumnWidths,
	rightMaxForViewport,
} from "@/lib/layout-defaults";
import { getBoardStoreState, useBoardStore } from "@/lib/board-store";
import { isDrawerTabId } from "@/components/drawer/drawer-tabs";
import type { BoardExtraContextData, BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import { useShellKettuT } from "@/i18n-shell-kettu";
import { useExitTransition } from "@/hooks/useExitTransition";

function isDrawerSectionValue(value: unknown): value is DrawerSection {
	return value === "home" || isDrawerTabId(value);
}

// 首屏不需要的重组件按需加载（设置面板含供应商配置与代码高亮，轨迹/文件只在打开时才用）
const MarketplaceWorkspaceView = dynamic(() => import("@/components/marketplace/MarketplaceWorkspaceView").then((m) => m.MarketplaceWorkspaceView), { ssr: false, loading: WorkspaceViewLoading });
const UsageWorkspaceView = dynamic(() => import("@/components/usage/UsageWorkspaceView").then((m) => m.UsageWorkspaceView), { ssr: false, loading: WorkspaceViewLoading });
const BoardFloatingRail = dynamic(() => import("@/components/board/BoardFloatingRail").then((m) => m.BoardFloatingRail), { ssr: false });
const SettingsPanel = dynamic(() => import("@/components/SettingsPanel").then((m) => m.SettingsPanel), { ssr: false });
const DirectoryPicker = dynamic(() => import("@/components/DirectoryPicker").then((m) => m.DirectoryPicker), { ssr: false });
// Hero 页用不到聊天区，却会因为它静态依赖 Diff/高亮/消息渲染而背上整个分块。
// 只在真正进入会话时加载；空闲时会预取，点击会话通常已经就绪。
const ChatWindow = dynamic(() => import("@/components/ChatWindow").then((m) => m.ChatWindow), {
	ssr: false,
	loading: () => (
		<div className="flex min-h-0 flex-1 items-center justify-center" aria-label="loading">
			<span
				className="piweb-spin"
				style={{ width: 18, height: 18, borderRadius: "50%", border: "2px solid var(--dsw-border-l3)", borderTopColor: "var(--dsw-accent)", display: "inline-block" }}
			/>
		</div>
	),
});

const TrajInspector = dynamic(() => import("@/components/TrajectoryView").then((m) => m.TrajInspector), { ssr: false });

const samePath = sameWorkspacePath;
const DrawerPanel = dynamic(() => import("@/components/DrawerPanel").then((m) => m.DrawerPanel), { ssr: false });
const FileViewer = dynamic(() => import("@/components/FileViewer").then((m) => m.FileViewer), { ssr: false });
// Git 面板不再由 AppShell 直接渲染:它现在是抽屉里的一个入口(DrawerPanel 内部按需加载)
import {
	IconFolderClose16,
	IconFolderOpenOutline16,
	IconPanelLeftOutline16,
} from "@/components/icons";
import { IconSidebarSplit16 } from "@/components/icons-kettu";
import { IconRightPane16 } from "@/components/workspace-menu/shell-header-icons";
import { isNoWorkspaceSentinel, NO_WORKSPACE_CWD } from "@/lib/no-workspace";
import { useI18n } from "@/i18n";
import { usePiWeb } from "@/hooks/usePiWeb";
import { useGrowth } from "@/hooks/useGrowth";
import { useFileViewer } from "@/hooks/useFileViewer";
import { useAttentionNotifications } from "@/hooks/useAttentionNotifications";
import { requestAttentionPermissionOnce } from "@/lib/attention-notify";
import type { TreeNode } from "@/lib/growth-tree";
import { applyTypography, syncPebrelTheme } from "@/lib/theme";
import { applyPaneBorderStyle, getUiPrefs, UI_PREFS_CHANGED_EVENT, UI_PREFS_STORAGE_KEY } from "@/lib/ui-prefs";
import type { ModelChoice } from "@/components/ModelSelector";
import { OPEN_SETTINGS_EVENT } from "@/components/ModelSelector";
import type { SettingsSection } from "@/components/SettingsPanel";
import type { MarketplaceTabId } from "@/lib/contracts/marketplace-settings";
import type { NewSessionDefaults } from "@/lib/model-defaults";
import { readRememberedHeroModel, writeRememberedHeroModel } from "@/lib/hero-model-memory";
import { readRememberedModelThinking, writeRememberedModelThinking } from "@/lib/model-thinking-memory";
import { clampThinkingLevelTo, newSessionThinkingLevel } from "@/lib/thinking-level";
import { promptTitleText } from "@/lib/chat/skill-expansion";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { ContextResource, GitDiffOpenTarget, ImageAttachment, QueueEditRequest, TrajEntry, WebMessage, WebSnapshot } from "@/lib/types";

function WorkspaceViewLoading() {
	const { t } = useI18n();
	return <div className="flex min-h-0 flex-1 items-center justify-center p-4" role="status">{t.panelLoading}</div>;
}

/** 补全需要的资源清单；新会话页与冷会话都能从服务端单独发现，不必等快照 */
type WorkspaceCommands = Pick<WebSnapshot, "skills" | "promptTemplates" | "extensionCommands">;

// 布局列宽默认按 Kettu 20% : 48% : 32% 比例计算（见 @/lib/layout-defaults）。
const SIDEBAR_COLLAPSED = 0;
/** 稳定的空队列 / 思考档位兜底：流式期间不能每帧给输入区换新数组 */
const EMPTY_SESSION_QUEUE: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
const EMPTY_CONTEXT_FILES: Array<ContextResource | string> = [];
const EMPTY_OVERVIEW_MESSAGES: WebMessage[] = [];
const EMPTY_OVERVIEW_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_OVERVIEW_ATTENTION: NonNullable<BoardPanelProps["attentionDialogs"]> = [];
const EMPTY_STRING_LIST: string[] = [];
const DEFAULT_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const emptyDraftSnapshot = () => EMPTY_CHAT_DRAFT;
/** 未发送草稿的会话级存储键（sessionStorage：同一浏览器标签页内有效）。 */
const DRAFTS_STORAGE_KEY = "piweb.drafts";
/** 最近一次使用的真实工作区路径（localStorage：供「新建会话默认工作区 = 上次使用的工作区」恢复）。 */
const LAST_WORKSPACE_STORAGE_KEY = "piweb.lastWorkspace";

/**
 * 输入区渲染边界：AppShell 仍会随流式消息每帧渲染，但 ChatInput 只在草稿、
 * 模型、附件、流式状态等真正相关的 props 变化时渲染。所有回调必须保持稳定引用。
 * 草稿由这里订阅而不是作为 AppShell 的 state：否则每个字符都会让整个外壳和
 * ChatWindow 重新渲染，输入跟不上手。
 */
const DraftChatInput = memo(function DraftChatInput({
	draftStore,
	draftKey,
	...props
}: Omit<ComponentProps<typeof ChatInput>, "draft" | "initialDraft"> & { draftStore: DraftStore; draftKey: string }) {
	const draft = useSyncExternalStore(draftStore.subscribe, () => draftStore.get(draftKey), emptyDraftSnapshot);
	return <ChatInput {...props} draft={draft} />;
});
function persist(key: string, value: number) {
	safeLocalStorage.setItem(key, String(value));
}

export function AppShell() {
	const { t } = useI18n();
	const { t: shellT } = useShellKettuT();
	const { boardPlacement, floatingBoardOpen, setBoardPlacement, setFloatingBoardOpen } = useBoardStore();
	const {
		sessions,
		sessionListError,
		workspaceRegistryWarning,
		retrySessionList,
		searchSessions,
		loadMoreSessions,
		hasMoreSessions,
		sessionsLoadingMore,
		archivedSessions,
		archivedSessionPaths,
		pinnedSessionPaths,
		currentId,
		currentPath,
		state,
		hasEarlier,
		loadingEarlier,
		loadEarlierMessages,
		models,
		addedWorkspaces,
		removedWorkspaces = EMPTY_STRING_LIST,
		missingWorkspaces = EMPTY_STRING_LIST,
		noWorkspaceDir = "",
		getWorkspaceName: rawGetWorkspaceName,
		renameWorkspace,
		patchSessionName,
		archiveSession,
		unarchiveSession,
		pinSession,
		unpinSession,
		deleteSession,
		resync,
		groupBy,
		orderBy,
		setGroupBy,
		setOrderBy,
		addWorkspaceByPicker,
		dirPickerOpen,
		confirmDirPicker,
		cancelDirPicker,
		removeWorkspace,
		refreshModels,
		setModelCwd,
		workspaceRefreshNonce,
		pendingSessionCwd,
		sendCommand,
		newSession,
		openSession,
		closeSession,
		clearError,
		clearCompaction,
		setError,
		answerExtensionDialog,
		dismissExtensionNotice,
		changeWorkspaceFolderCheck,
		changeWorkspaceFolder,
		archiveWorkspaceProject,
	} = usePiWeb();

	const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_FALLBACK);
	const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
	/** 最右一列(轨迹详情 / 抽屉共用)的宽度 */
	const [rightWidth, setRightWidth] = useState(RIGHT_DEFAULT_FALLBACK);
	// Drafts are parent-owned data, never a replayable last insertion/upload event.
	// A hero draft keeps its identity when newSession switches the rendered composer.
	const composerDrafts = useRef(new Map<string, ChatDraft>());
	const sessionDraftKeys = useRef(new Map<string, string>());
	const draftSequence = useRef(0);
	const [heroDraftKey, setHeroDraftKey] = useState("__hero__:0");
	const heroStorage = useRef({ key: "__hero__:0", cwd: "" });
	const heroCwdExplicitRef = useRef(false);
	const draftStorageWarning = useRef(false);
	const draftListeners = useRef(new Set<() => void>());
	const draftPersistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const persistDraftsRef = useRef<() => void>(() => {});
	/** 「保留输入草稿」开关（设置 → 对话与输入）：关闭后既不恢复也不落盘，并清掉已存草稿。 */
	const draftPersistRef = useRef(true);
	/** 读取当前开关值并同步到 draftPersistRef；关闭时立即清空已落盘的草稿。 */
	const syncDraftPersist = useCallback(() => {
		const persist = getUiPrefs().draftPersist !== false;
		draftPersistRef.current = persist;
		if (persist) return;
		try {
			sessionStorage.removeItem(DRAFTS_STORAGE_KEY);
		} catch {
			/* 存储不可用时忽略 */
		}
	}, []);
	const draftStore = useMemo<DraftStore>(() => ({
		get: (key) => composerDrafts.current.get(key) ?? EMPTY_CHAT_DRAFT,
		subscribe: (listener) => {
			draftListeners.current.add(listener);
			return () => { draftListeners.current.delete(listener); };
		},
	}), []);
	/** 草稿内容变了：通知订阅的输入框，并在停手 300ms 后落盘。不触发 AppShell 渲染。 */
	const draftsChanged = useCallback(() => {
		for (const listener of [...draftListeners.current]) listener();
		if (draftPersistTimer.current) clearTimeout(draftPersistTimer.current);
		draftPersistTimer.current = setTimeout(() => {
			draftPersistTimer.current = null;
			persistDraftsRef.current();
		}, 300);
	}, []);
	const sessionDraftPath = currentPath ? canonicalDraftPath(currentPath) : null;
	const draftKey = sessionDraftPath ? sessionDraftKeys.current.get(sessionDraftPath) ?? sessionDraftPath : heroDraftKey;
	const [uploadCounts, setUploadCounts] = useState<Record<string, number>>({});
	const [uploadFailures, setUploadFailures] = useState<Record<string, string>>({});
	const [pendingSends, setPendingSends] = useState<Record<string, boolean>>({});
	const updateDraft = useCallback((key: string, update: ChatDraftUpdate) => {
		const previous = composerDrafts.current.get(key) ?? EMPTY_CHAT_DRAFT;
		composerDrafts.current.delete(key);
		composerDrafts.current.set(key, typeof update === "function" ? update(previous) : update);
		draftsChanged();
	}, [draftsChanged]);
	useEffect(() => {
		// 开关关闭时不从存储恢复草稿：未发送的输入不该在用户明确关掉后仍然复活。
		syncDraftPersist();
		if (!draftPersistRef.current) return;
		try {
			const raw = sessionStorage.getItem(DRAFTS_STORAGE_KEY) ?? "[]";
			if (raw.length > 10_000_000) throw new Error("Saved drafts exceed the restore limit");
			const saved = JSON.parse(raw);
			const items = Array.isArray(saved) ? saved : saved?.version === 1 && Array.isArray(saved.drafts) ? saved.drafts : [];
			for (const item of items) {
				// Queue recovery can merge several valid messages beyond the per-send limits.
				// Restore their editable contents within the total storage budget; doSend enforces submission limits.
				if (!Array.isArray(item) || typeof item[0] !== "string" || !item[1] || typeof item[1].text !== "string" || !Array.isArray(item[1].images) || !Array.isArray(item[1].uploads) || item[1].uploads.length > 16) continue;
				if (item[1].images.some((image: ImageAttachment) => image?.type !== "image" || typeof image.data !== "string" || image.data.length > 2_796_204 || typeof image.mimeType !== "string")) continue;
				if (item[1].uploads.some((upload: { path?: unknown; name?: unknown }) => typeof upload?.path !== "string" || typeof upload.name !== "string")) continue;
				if (item[1].references && (!Array.isArray(item[1].references) || item[1].references.length > 200 || item[1].references.some((ref: unknown) => typeof ref !== "string" || ref.length > 16_384))) continue;
				composerDrafts.current.set(canonicalDraftPath(item[0]), item[1]);
			}
			if (saved?.version === 1 && typeof saved.heroKey === "string" && /^__hero__:\d+$/.test(saved.heroKey)) {
				setHeroDraftKey(saved.heroKey);
				if (typeof saved.heroCwd === "string" && saved.heroCwd.trim()) {
					heroCwdExplicitRef.current = true;
					setHeroCwd(saved.heroCwd);
				}
				draftSequence.current = Number(saved.heroKey.split(":").pop()) || 0;
			}
			draftsChanged();
		} catch { /* drafts stay usable without storage */ }
	}, [draftsChanged, syncDraftPersist]);
	const persistDrafts = useCallback(() => {
		// 开关关闭后不再落盘（内存里的草稿照常可用，刷新即丢）。
		if (!draftPersistRef.current) return;
		try {
			const aliases = new Map([...sessionDraftKeys.current].map(([session, key]) => [key, session]));
			const drafts: string[] = [];
			const prefix = JSON.stringify({ version: 1, heroKey: heroStorage.current.key, heroCwd: heroStorage.current.cwd }).slice(0, -1) + ',"drafts":[';
			let total = prefix.length + 2;
			for (const [key, draft] of composerDrafts.current) {
				// Empty/sent drafts must never displace unsent text or attachments.
				if (!draft.text && !draft.images.length && !draft.uploads.length && !draft.references?.length) continue;
				const minimum = key.length + draft.text.length + draft.images.reduce((size, image) => size + image.data.length, 0)
					+ draft.uploads.reduce((size, upload) => size + upload.path.length + upload.name.length, 0)
					+ (draft.references ?? []).reduce((size, reference) => size + reference.length, 0);
				if (minimum > 10_000_000 - total) throw new Error("Draft storage limit exceeded");
				const entry = JSON.stringify([aliases.get(key) ?? key, draft]);
				total += entry.length + 1;
				if (total > 10_000_000) throw new Error("Draft storage limit exceeded");
				drafts.push(entry);
			}
			sessionStorage.setItem(DRAFTS_STORAGE_KEY, prefix + drafts.join(",") + "]}");
			draftStorageWarning.current = false;
		} catch {
			if (!draftStorageWarning.current) { draftStorageWarning.current = true; setError(t.draftPersistFailed); }
		}
	}, [setError, t.draftPersistFailed]);
	persistDraftsRef.current = persistDrafts;
	useEffect(() => {
		window.addEventListener("pagehide", persistDrafts);
		return () => { window.removeEventListener("pagehide", persistDrafts); persistDrafts(); };
	}, [persistDrafts]);
	// 「保留输入草稿」开关变化：立刻生效（关闭时清掉已落盘的草稿）。
	useEffect(() => {
		const onPrefsChanged = (event: Event) => {
			const key = (event as CustomEvent<{ key?: string }>).detail?.key;
			if (key && key !== "draftPersist") return;
			syncDraftPersist();
		};
		window.addEventListener(UI_PREFS_CHANGED_EVENT, onPrefsChanged);
		return () => window.removeEventListener(UI_PREFS_CHANGED_EVENT, onPrefsChanged);
	}, [syncDraftPersist]);
	useEffect(() => () => { if (draftPersistTimer.current) clearTimeout(draftPersistTimer.current); }, []);
	const trackUpload = useCallback((key: string, delta: 1 | -1) => {
		if (delta === 1) setUploadFailures((current) => ({ ...current, [key]: "" }));
		setUploadCounts((current) => ({ ...current, [key]: Math.max(0, (current[key] ?? 0) + delta) }));
	}, []);
	const failUpload = useCallback((key: string, message: string) => {
		setUploadFailures((current) => ({ ...current, [key]: message }));
	}, []);
	const clearUploadError = useCallback((key: string) => {
		setUploadFailures((current) => current[key] ? { ...current, [key]: "" } : current);
	}, []);
	const trackSend = useCallback((key: string, pending: boolean) => {
		setPendingSends((current) => ({ ...current, [key]: pending }));
	}, []);
	const saveSessionDraft = useCallback((update: ChatDraftUpdate) => updateDraft(draftKey, update), [draftKey, updateDraft]);
	const saveHeroDraft = useCallback((update: ChatDraftUpdate) => updateDraft(heroDraftKey, update), [heroDraftKey, updateDraft]);
	const sessionUploadError = useCallback((message: string) => failUpload(draftKey, message), [draftKey, failUpload]);
	const clearSessionUploadError = useCallback(() => clearUploadError(draftKey), [draftKey, clearUploadError]);
	const clearHeroUploadError = useCallback(() => clearUploadError(heroDraftKey), [heroDraftKey, clearUploadError]);
	const sessionUploadProgress = useCallback((delta: 1 | -1) => trackUpload(draftKey, delta), [draftKey, trackUpload]);
	const sessionSendPending = useCallback((pending: boolean) => trackSend(draftKey, pending), [draftKey, trackSend]);
	const [settingsOpen, setSettingsOpen] = useState(false);
	/** 从别处直达的设置分区（模型菜单「管理模型」）；从侧栏打开时为空，保留上次的分区。 */
	const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined);

	/** 第一次打开后才加载设置分块；关闭时保持挂载，设置页的当前分区不会每次重置。 */
	const [settingsLoaded, setSettingsLoaded] = useState(false);
	const [activeView, setActiveView] = useState<WorkspaceView>("chat");
	/** 从设置弹窗跳转市场指定页签时的一次性覆盖（如「记忆」）；侧栏切回市场时清空。 */
	const [marketplaceInitialTab, setMarketplaceInitialTab] = useState<MarketplaceTabId | null>(null);
	const [selected, setSelected] = useState<TrajEntry | null>(null);
	/** 抽屉当前入口(由这里持有:轨迹详情关掉后要回到同一个入口) */
	/** 抽屉入口保存在浏览器 */
	const [drawerSection, setDrawerSection] = useState<DrawerSection>("home");
	/** 外部（piweb:open-drawer-section）发给 Git 面板的切页 / 定位指令；id 递增，同页重按也会重新触发 */
	const [gitCommand, setGitCommand] = useState<GitWorkbenchCommand | null>(null);
	const gitCommandSeqRef = useRef(0);
	const chooseDrawerSection = useCallback((section: DrawerSection) => {
		// 悬浮看板打开时点抽屉里的看板入口：切回停靠，避免同时出现两个看板
		if (section === "board" && boardPlacement === "floating") {
			setBoardPlacement("side");
		}
		setDrawerSection(section);
		safeLocalStorage.setItem("piweb.drawerSection", section);
	}, [boardPlacement, setBoardPlacement]);
	/** 右侧抽屉(最右一列):入口列表 + 内容 */
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [drawerMaximized, setDrawerMaximized] = useState(false);
	const toggleDrawerMaximize = useCallback(() => setDrawerMaximized(value => !value), []);
	const [heroCwd, setHeroCwd] = useState("");
	const selectHeroCwd = useCallback((cwd: string) => {
		heroCwdExplicitRef.current = true;
		setHeroCwd(cwd);
	}, []);
	heroStorage.current = { key: heroDraftKey, cwd: heroCwd };
	const [heroModel, setHeroModel] = useState<{ provider: string; id: string } | null>(null);
	/** 当前工作区的新会话默认值（pi 的初始模型规则 + 设置里的思考档位），切换工作区时重新取 */
	const [heroDefaults, setHeroDefaults] = useState<NewSessionDefaults | null>(null);
	/** 按工作区缓存的命令清单：切会话时先用着，再后台刷新 */
	const [workspaceResources, setWorkspaceResources] = useState<Record<string, WorkspaceCommands>>({});
	const [resourcesVersion, setResourcesVersion] = useState(0);
	const [heroThinking, setHeroThinking] = useState("");
	const heroRecentSessions = useMemo<HeroRecentSession[]>(() => {
		const target = heroCwd && !isNoWorkspaceSentinel(heroCwd) ? heroCwd : "";
		return sessions
			.filter((s) => !archivedSessionPaths?.some((p) => samePath(p, s.path)))
			.filter((s) => !target || samePath(s.cwd, target))
			.slice(0, 3)
			.map((s) => ({
				path: s.path,
				title: s.name || s.firstMessage || "(untitled)",
				modified: s.modified,
			}));
	}, [sessions, archivedSessionPaths, heroCwd]);
	const [isNarrow, setIsNarrow] = useState(false);
	const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
	useEffect(() => {
		const initialWidths = resolveInitialColumnWidths(window.innerWidth, {
			sidebar: safeLocalStorage.getItem("piweb.sidebarW"),
			drawer: safeLocalStorage.getItem("piweb.drawerW"),
			details: safeLocalStorage.getItem("piweb.detailsW"),
		});
		setSidebarWidth(initialWidths.sidebarWidth);
		setRightWidth(initialWidths.rightWidth);
		setSidebarCollapsed(safeLocalStorage.getItem("piweb.sidebarCollapsed") === "1");
		const wasOpen = safeLocalStorage.getItem("piweb.drawerOpen") === "1";
		safeLocalStorage.removeItem("piweb.overviewOpen");
		const section = safeLocalStorage.getItem("piweb.drawerSection");
		// 升级时旧的“看板”标签跟着迁到聊天区内。手动停靠后的布局仍原样恢复。
		if ((section === "board" || section === "overview") && getBoardStoreState().boardPlacement === "floating") {
			if (wasOpen) getBoardStoreState().setFloatingBoardOpen(true);
			safeLocalStorage.setItem("piweb.drawerOpen", "0");
			safeLocalStorage.setItem("piweb.drawerSection", "home");
			return;
		}
		setDrawerOpen(wasOpen);
		if (isDrawerSectionValue(section)) setDrawerSection(section);
		else if (section === "overview") {
			setDrawerSection("board");
			safeLocalStorage.setItem("piweb.drawerSection", "board");
		} else if (section === "tree" || section === "prompts") {
			setDrawerSection("project");
			safeLocalStorage.setItem("piweb.drawerSection", "project");
		}
	}, []);
	/** 新会话时加载用户之前的选择；没有记住的，等 /api/models/defaults 回来用 pi 设置里的建议模型兜底 */
	useEffect(() => {
		if (!heroCwd) {
			setHeroModel(null);
			return;
		}
		// 优先这个工作区自己记住的模型；没有就先留空，交给下面的建议模型兜底
		setHeroModel(readRememberedHeroModel(safeLocalStorage, heroCwd));
	}, [heroCwd]);
	/**
	 * 兜底：这个工作区没记住过选择时，用 pi 设置里的建议模型（defaults.model，服务端按
	 * enabledModels + 认证状态挑出来的）。否则点「新会话」永远是「当前模型不可用，请先选择模型」，
	 * 明明有可用模型却要先手动选一次。用户显式选过（记住的）就不覆盖。
	 */
	useEffect(() => {
		const suggested = heroDefaults?.model;
		if (!heroCwd || !suggested) return;
		if (readRememberedHeroModel(safeLocalStorage, heroCwd)) {
			setHeroModel((current) => current ?? suggested);
			return;
		}
		setHeroModel(suggested);
	}, [heroCwd, heroDefaults]);
	useEffect(() => {
		setHeroDefaults(null);
	}, [heroCwd]);
	const heroDefaultsCwd = !currentId ? heroCwd : "";
	useEffect(() => {
		if (!heroDefaultsCwd) return;
		let stale = false;
		fetch(`/api/models/defaults?cwd=${encodeURIComponent(heroDefaultsCwd)}`, { cache: "no-store" })
			.then((r) => r.json() as Promise<{ success?: boolean; data?: NewSessionDefaults }>)
			.then((json) => {
				if (!stale && json.success && json.data) setHeroDefaults(json.data);
			})
			.catch(() => undefined);
		return () => {
			stale = true;
		};
	}, [heroDefaultsCwd, resourcesVersion, workspaceRefreshNonce, settingsOpen]);
	const isNoWorkspacePath = useCallback(
		(value: string | null | undefined) =>
			isNoWorkspaceSentinel(value) || (Boolean(value) && Boolean(noWorkspaceDir) && samePath(value!, noWorkspaceDir)),
		[noWorkspaceDir],
	);
	const activeSessionRecord = currentPath ? sessions.find((session) => samePath(session.path, currentPath)) : undefined;
	const activeSnapshotCwd = state.snapshot?.sessionPath && samePath(state.snapshot.sessionPath, currentPath ?? "")
		? state.snapshot.cwd
		: "";
	const activeSessionIsNoWorkspace = Boolean(currentId) && (
		isNoWorkspacePath(activeSnapshotCwd)
		|| isNoWorkspacePath(pendingSessionCwd)
		|| (Boolean(activeSessionRecord) && !activeSessionRecord!.cwd && (!activeSnapshotCwd || isNoWorkspacePath(activeSnapshotCwd)))
	);
	/** 补全数据归属的工作区：有会话看会话的 cwd，新会话看 Hero 选中的工作区；无文件夹模式走 NO_WORKSPACE_CWD 读取全局配置 */
	const resourceCwd = currentId
		? activeSessionIsNoWorkspace
			? NO_WORKSPACE_CWD
			: activeSessionRecord?.cwd || activeSnapshotCwd || pendingSessionCwd || ""
		: heroCwd;
	const isWorkspaceMissing = useCallback(
		(target: string | null | undefined) => Boolean(target && !isNoWorkspaceSentinel(target) && missingWorkspaces.some((m) => samePath(m, target))),
		[missingWorkspaces],
	);
	const effectiveResourceCwd = isWorkspaceMissing(resourceCwd) ? "" : resourceCwd;
	useEffect(() => { setModelCwd?.(effectiveResourceCwd); }, [effectiveResourceCwd, setModelCwd]);
	// 补全不能等历史快照或 session_start/MCP：按工作区单独发现并缓存，切会话/改设置时后台刷新（已知不存在的目录不发无意义请求）。
	useEffect(() => {
		if (!effectiveResourceCwd) return;
		let stale = false;
		fetch(`/api/agent/resources?cwd=${encodeURIComponent(effectiveResourceCwd)}`, { cache: "no-store" })
			.then((r) => r.json() as Promise<{ success?: boolean; data?: WorkspaceCommands; error?: string }>)
			.then((json) => {
				if (stale) return;
				if (!json.success || !json.data) throw new Error(json.error || "Failed to load workspace resources");
				const data = json.data;
				setWorkspaceResources((previous) => ({ ...previous, [effectiveResourceCwd]: data }));
			})
			.catch((error) => {
				if (!stale) setError(error instanceof Error ? error.message : String(error));
			});
		return () => {
			stale = true;
		};
	}, [currentId, effectiveResourceCwd, settingsOpen, resourcesVersion, workspaceRefreshNonce, setError]);
	/** 右侧抽屉开关(项目栏降级成抽屉入口后,它是"最右一列是否打开"唯一的开关) */
	const toggleDrawer = useCallback((next: boolean) => {
		preserveChatReadingPosition();
		if (!next) setDrawerMaximized(false);
		safeLocalStorage.setItem("piweb.drawerOpen", next ? "1" : "0");
		setDrawerOpen(next);
	}, []);
	/** 切到某个抽屉入口并打开抽屉(顶栏图标 / 点 badge / 看板跳转都用这条) */
	const openDrawerSection = useCallback(
		(section: DrawerSection) => {
			chooseDrawerSection(section);
			setSelected(null);
			toggleDrawer(true);
		},
		[toggleDrawer, chooseDrawerSection],
	);
	const openGitWorkbench = useCallback((tab?: GitWorkbenchTab, focusCommit = false, hash?: string) => {
		setGitCommand({
			id: ++gitCommandSeqRef.current,
			...(tab ? { tab } : {}),
			...(focusCommit ? { focusCommit: true } : {}),
			...(hash ? { hash } : {}),
		});
		openDrawerSection("git");
	}, [openDrawerSection]);
	// 侧栏「导入会话…」/看板内的窗口事件：切换并打开右侧抽屉对应入口；
	// 输入框分支浮窗发出的 { section: "git", tab?, focusCommit?, hash? } 还会转成 Git 面板指令（每次递增 id）。
	useEffect(() => {
		const onOpenSection = (event: Event) => {
			const detail = (event as CustomEvent<{ section?: string; tab?: unknown; focusCommit?: unknown; hash?: unknown }>).detail;
			const section = detail?.section;
			if (section === "git") {
				const tab: GitWorkbenchTab | undefined =
					detail?.tab === "changes" || detail?.tab === "history" || detail?.tab === "pr" ? detail.tab : undefined;
				const hash = typeof detail?.hash === "string" && detail.hash.trim() ? detail.hash.trim() : undefined;
				openGitWorkbench(tab, detail?.focusCommit === true, hash);
				return;
			}
			if (isDrawerSectionValue(section)) {
				openDrawerSection(section);
			}
		};
		const onDockRequested = () => openDrawerSection("board");
		// 切到悬浮看板时关闭已停靠的抽屉，避免同时显示两个看板
		const onCloseRequested = () => toggleDrawer(false);
		window.addEventListener("piweb:open-drawer-section", onOpenSection);
		window.addEventListener("piweb:board-dock-requested", onDockRequested);
		window.addEventListener("piweb:board-close-requested", onCloseRequested);
		return () => {
			window.removeEventListener("piweb:open-drawer-section", onOpenSection);
			window.removeEventListener("piweb:board-dock-requested", onDockRequested);
			window.removeEventListener("piweb:board-close-requested", onCloseRequested);
		};
	}, [openDrawerSection, openGitWorkbench, toggleDrawer]);
	// 项目更换文件夹后：Hero 里选中的若是旧路径，跟着换成新路径（当前会话由 usePiWeb 负责重载）
	useEffect(() => {
		const onFolderChanged = (event: Event) => {
			const detail = (event as CustomEvent<{ from?: string; to?: string }>).detail;
			if (!detail?.from || !detail?.to) return;
			setHeroCwd((current) => (current && samePath(current, detail.from!) ? detail.to! : current));
			const savedLast = safeLocalStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
			if (savedLast && samePath(savedLast, detail.from!)) {
				safeLocalStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, detail.to!);
			}
		};
		window.addEventListener("piweb:workspace-folder-changed", onFolderChanged);
		return () => window.removeEventListener("piweb:workspace-folder-changed", onFolderChanged);
	}, []);
	// Ctrl/⌘+Shift+E：打开抽屉并切到「项目」入口；已经停在该入口时再按收起。
	// 轨迹详情占着这一列时，按一下就把抽屉切回来。
	useEffect(() => {
		const h = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "e") {
				e.preventDefault();
				if (drawerOpen && !selected && drawerSection === "project") toggleDrawer(false);
				else openDrawerSection("project");
			}
		};
		document.addEventListener("keydown", h);
		return () => document.removeEventListener("keydown", h);
		// selected 必须在依赖里：漏了它，打开轨迹详情后闭包里仍是旧的 null，第一下被当成「收起」，要按两次
	}, [drawerOpen, drawerSection, selected, toggleDrawer, openDrawerSection]);

	useEffect(() => {
		const query = window.matchMedia("(max-width: 840px)");
		const sync = () => {
			setIsNarrow(query.matches);
			if (!query.matches) setMobileSidebarOpen(false);
		};
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, []);

	// 后台页面暂停装饰动画，返回时从原位置继续。
	useEffect(() => {
		const sync = () => document.documentElement.toggleAttribute("data-pw-background", document.hidden);
		sync();
		document.addEventListener("visibilitychange", sync);
		return () => {
			document.removeEventListener("visibilitychange", sync);
			document.documentElement.removeAttribute("data-pw-background");
		};
	}, []);

	// 全局 Pebrel 主题与分栏边框清晰度初始化，及系统亮暗/跨标签动态监听
	useEffect(() => {
		const sync = () => syncPebrelTheme();
		const syncBorder = () => applyPaneBorderStyle(getUiPrefs().paneBorderStyle);
		sync();
		syncBorder();
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		mq.addEventListener("change", sync);
		const onStorage = (e: StorageEvent) => {
			// 配色、亮暗任一变化或 storage 清空都重放（跨标签同步）
			if (e.key === null || e.key === "piweb.pebrelTheme" || e.key === "piweb.theme" || e.key === "piweb.pebrelThemeModes") sync();
			if (e.key === null || e.key === UI_PREFS_STORAGE_KEY) syncBorder();
			// 排版（字号 / 字体）跨标签同步：重放一次 CSS 变量，终端等订阅者也会收到通知。
			if (e.key === null || e.key === "piweb.typography") {
				try {
					applyTypography();
				} catch {
					/* 排版重放失败不影响其它同步 */
				}
			}
			// 「保留输入草稿」在别的标签页被关掉时，本页也要立刻停止落盘。
			if (e.key === null || e.key === UI_PREFS_STORAGE_KEY) syncDraftPersist();
		};
		window.addEventListener("storage", onStorage);
		return () => {
			mq.removeEventListener("change", sync);
			window.removeEventListener("storage", onStorage);
		};
	}, [syncDraftPersist]);

	// 切换会话时清掉轨迹详情的选中态(最右一列回落到抽屉;抽屉入口保持不变)
	useEffect(() => {
		setSelected(null);
	}, [currentPath]);

	// 已知工作区列表（给 Hero 建议）；
	// 已删除工作区要过滤（与会话栏分组同口径）：否则它下面残留的会话 cwd
	// 会把刚删掉的工作区重新加入项目菜单。
	const knownCwds = useMemo(
		() => knownWorkspaceCwds(addedWorkspaces, removedWorkspaces, sessions.map((s) => s.cwd)),
		[addedWorkspaces, sessions, removedWorkspaces],
	);
	const removedWorkspaceKeys = useMemo(
		() => new Set((removedWorkspaces ?? []).map(canonicalDraftPath).filter(Boolean)),
		[removedWorkspaces],
	);
	const isRemovedWorkspace = useCallback(
		(target: string | null | undefined) => {
			const key = canonicalDraftPath(target);
			return Boolean(key) && removedWorkspaceKeys.has(key);
		},
		[removedWorkspaceKeys],
	);
	const firstAliveWorkspace = useMemo(
		() => knownCwds.find((c) => !isWorkspaceMissing(c)) ?? "",
		[knownCwds, isWorkspaceMissing],
	);
	const activeRealWorkspaceCwd = useMemo(() => {
		if (!currentId || activeSessionIsNoWorkspace) return "";
		const candidate = activeSessionRecord?.cwd || activeSnapshotCwd || pendingSessionCwd || "";
		if (!candidate || isNoWorkspacePath(candidate) || isWorkspaceMissing(candidate) || isRemovedWorkspace(candidate)) return "";
		return candidate;
	}, [currentId, activeSessionIsNoWorkspace, activeSessionRecord?.cwd, activeSnapshotCwd, pendingSessionCwd, isNoWorkspacePath, isWorkspaceMissing, isRemovedWorkspace]);
	// 记录最近使用的真实工作区：打开真实会话或在 Hero 选定真实工作区时持久化
	useEffect(() => {
		if (activeRealWorkspaceCwd) safeLocalStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, activeRealWorkspaceCwd);
	}, [activeRealWorkspaceCwd]);
	useEffect(() => {
		if (currentId || !heroCwdExplicitRef.current) return;
		if (!heroCwd || isNoWorkspacePath(heroCwd) || isWorkspaceMissing(heroCwd) || isRemovedWorkspace(heroCwd)) return;
		safeLocalStorage.setItem(LAST_WORKSPACE_STORAGE_KEY, heroCwd);
	}, [currentId, heroCwd, isNoWorkspacePath, isWorkspaceMissing, isRemovedWorkspace]);
	// 首次进入 Hero 页（无 currentId 且未从 sessionStorage 恢复出明确 heroCwd）时，按偏好初始化默认工作区
	useEffect(() => {
		if (currentId || heroCwdExplicitRef.current) return;
		const mode = getUiPrefs().defaultNewSessionWorkspace;
		if (mode === "no-workspace") {
			if (heroCwd !== NO_WORKSPACE_CWD) setHeroCwd(NO_WORKSPACE_CWD);
			return;
		}
		const savedLast = safeLocalStorage.getItem(LAST_WORKSPACE_STORAGE_KEY)?.trim() ?? "";
		const pick = [savedLast, firstAliveWorkspace].find(
			(candidate) =>
				Boolean(candidate) &&
				!isNoWorkspacePath(candidate) &&
				!isWorkspaceMissing(candidate) &&
				!isRemovedWorkspace(candidate),
		) ?? "";
		if (pick && heroCwd !== pick) setHeroCwd(pick);
	}, [currentId, heroCwd, firstAliveWorkspace, isNoWorkspacePath, isWorkspaceMissing, isRemovedWorkspace]);

	// 模型目录派生值：数百个模型对象的映射只在目录变化时重算，
	// 不能跟着每次 token 增量 / 3 秒轮询重跑（usePiWeb 的 setState 都会触发本组件渲染）
	const { authByProvider, providerNames } = useMemo(() => {
		const auth: Record<string, boolean> = {};
		const names: Record<string, string> = {};
		for (const p of models?.providers ?? []) {
			auth[p.id] = p.authReady === true;
			names[p.id] = p.name;
		}
		return { authByProvider: auth, providerNames: names };
	}, [models]);
	const modelChoices: ModelChoice[] = useMemo(
		() =>
			(models?.models ?? []).map((m: any) => ({
				provider: m.provider,
				id: m.id,
				name: m.name,
				reasoning: m.reasoning,
				thinkingLevels: m.thinkingLevels,
					contextWindow: m.contextWindow,
					input: m.input,
			})),
		[models],
	);
	// 新会话页当前选中的模型：只有在这个工作区选过（或记住过）才有；没有就是 undefined，输入框保持禁用
	const heroChoice = useMemo(
		() => (heroModel ? modelChoices.find((m) => m.provider === heroModel.provider && m.id === heroModel.id) : undefined),
		[heroModel, modelChoices],
	);
	const heroModelLevels = useMemo(
		() => heroChoice?.thinkingLevels ?? ["off"],
		[heroChoice],
	);
	useEffect(() => {
		if (!models || !heroCwd || !heroModel || heroChoice) return;
		const suggested = heroDefaults?.model;
		const fallback = modelChoices.find((item) => suggested && item.provider === suggested.provider && item.id === suggested.id)
			?? modelChoices.find((item) => authByProvider[item.provider]);
		setHeroModel(fallback ? { provider: fallback.provider, id: fallback.id } : null);
	}, [models, heroCwd, heroModel, heroChoice, heroDefaults, modelChoices, authByProvider]);
	/**
	 * 新会话实际会用的思考档位：用户显式选过才算选择（下发时才带上）；界面平时只显示这里算出的生效值，
	 * 不把它当作选择发给服务端。
	 */
	const heroRememberedThinking = useMemo(
		() => (heroChoice ? readRememberedModelThinking(safeLocalStorage, heroChoice.provider, heroChoice.id) : null),
		[heroChoice],
	);
	const heroEffectiveThinking = useMemo(() => {
		const choice = heroChoice;
		return newSessionThinkingLevel({
			supported: heroModelLevels,
			requested: heroThinking || heroRememberedThinking || "",
			modelOverride: choice ? heroDefaults?.modelThinkingLevels?.[`${choice.provider}/${choice.id}`] : undefined,
			defaultLevel: heroDefaults?.defaultThinkingLevel,
		});
	}, [heroChoice, heroModelLevels, heroThinking, heroRememberedThinking, heroDefaults]);


	// ---------- 拖拽 ----------
	// pointermove 事件率（125~1000Hz）远高于帧率：事件里只记最新位置，rAF 里每帧
	// 最多提交一次 state，渲染+重排从事件率降到帧率；持久化推迟到松手一次完成。
	const onDrag = useCallback(
		(side: "sidebar" | "right") => (e: React.PointerEvent) => {
			e.preventDefault();
			const startX = e.clientX;
			const startW = side === "sidebar" ? sidebarWidth : rightWidth;
			const [min, max] = side === "sidebar"
				? [SIDEBAR_MIN, SIDEBAR_MAX]
				: [RIGHT_MIN, rightMaxForViewport(typeof window !== "undefined" ? window.innerWidth : 0)];
			// 最右一列:左缘往左拖是变宽(与原来的详情栏、抽屉同向)
			const sign = side === "right" ? -1 : 1;
			const commit = side === "sidebar" ? setSidebarWidth : setRightWidth;
			let frame = 0;
			let latest = startW;
			const move = (ev: PointerEvent) => {
				latest = Math.max(min, Math.min(max, startW + sign * (ev.clientX - startX)));
				if (!frame) {
					frame = requestAnimationFrame(() => {
						frame = 0;
						preserveChatReadingPosition();
						commit(latest);
					});
				}
			};
			const up = () => {
				if (frame) cancelAnimationFrame(frame);
				preserveChatReadingPosition();
				commit(latest);
				persist(side === "sidebar" ? "piweb.sidebarW" : "piweb.drawerW", latest);
				window.removeEventListener("pointermove", move);
				window.removeEventListener("pointerup", up);
				window.removeEventListener("pointercancel", up);
			};
			window.addEventListener("pointermove", move);
			window.addEventListener("pointerup", up);
			// 触摸/笔输入被系统手势打断时只触发 pointercancel，不处理会永久泄漏监听器
			window.addEventListener("pointercancel", up);
		},
		[sidebarWidth, rightWidth],
	);

	const toggleSidebar = useCallback(() => {
		preserveChatReadingPosition();
		const next = !sidebarCollapsed;
		setSidebarCollapsed(next);
		safeLocalStorage.setItem("piweb.sidebarCollapsed", next ? "1" : "0");
	}, [sidebarCollapsed]);

	// ---------- 会话操作 ----------
	const snapshot = state.snapshot?.sessionPath && currentPath && samePath(state.snapshot.sessionPath, currentPath) ? state.snapshot : null;
	const sessionContextWindow = useMemo(() => {
		const fromUsage = snapshot?.contextUsage?.contextWindow;
		if (typeof fromUsage === "number" && fromUsage > 0) return fromUsage;
		const sm = snapshot?.model;
		if (!sm) return null;
		const fromCatalog = modelChoices.find((m) => m.provider === sm.provider && m.id === sm.id)?.contextWindow;
		return typeof fromCatalog === "number" && fromCatalog > 0 ? fromCatalog : null;
	}, [snapshot?.contextUsage?.contextWindow, snapshot?.model, modelChoices]);
	const trajectoryRef = useRef(snapshot?.trajectory ?? []);
	useEffect(() => {
		trajectoryRef.current = snapshot?.trajectory ?? [];
	}, [snapshot?.trajectory]);
	const openToolTrajectory = useCallback((toolCallId: string) => {
		const entry = trajectoryRef.current.find((item) => item.toolCallId === toolCallId);
		if (!entry) return;
		preserveChatReadingPosition();
		// 最右一列与抽屉互斥:选中轨迹详情即接管这一列,关掉后回落回抽屉
		setSelected(entry);
	}, []);

	// 轨迹 context 条目的全文回查：快照只在轨迹里带资源头部（全文在 contextResources 一处）
	const contextResourcesRef = useRef(snapshot?.contextResources ?? []);
	useEffect(() => {
		contextResourcesRef.current = snapshot?.contextResources ?? [];
	}, [snapshot?.contextResources]);
	const contextLookup = useCallback((path: string) => contextResourcesRef.current.find((r) => r.path === path)?.content, []);

	// 上下文圆环不跟着消息数组换引用：弹窗打开时才通过 getter 读最新消息。
	// ref 每次渲染更新，getter 与 source 对象保持稳定，输入区因此不会被 token 流击穿。
	const latestMessagesRef = useRef(state.messages);
	latestMessagesRef.current = state.messages;
	const getComposerMessages = useCallback(() => latestMessagesRef.current, []);
	const loadFullContext = useCallback(() => sendCommand({ cmd: "prepare" }), [sendCommand]);
	const latestCompaction = state.messages.findLast((m) => m.role === "summary" && m.summaryKind === "compaction");
	const compactedRecently = Boolean((state.compaction?.phase === "end" && !state.compaction?.errorMessage) || latestCompaction);
	const composerContextSource = useMemo(
		() => ({
			getMessages: getComposerMessages,
			breakdown: snapshot?.contextBreakdown,
			compacted: compactedRecently,
			loadFull: loadFullContext,
			sessionId: currentId,
		}),
		[getComposerMessages, snapshot?.contextBreakdown, compactedRecently, loadFullContext, currentId],
	);
	const isStreaming = snapshot?.isStreaming ?? false;
	const archiveActivePathRef = useRef(currentPath);
	archiveActivePathRef.current = currentPath;
	const refreshModelConfiguration = useCallback(async () => {
		setResourcesVersion((version) => version + 1);
		const result = await refreshModels();
		if (result && !result.success) throw new Error(result.error || t.modelCatalogRefreshFailed);
	}, [refreshModels, t.modelCatalogRefreshFailed]);
	useEffect(() => {
		if (!state.error) return;
		const timer = setTimeout(clearError, 6000);
		return () => clearTimeout(timer);
	}, [state.error, clearError]);

	const doRename = useCallback(async (path: string, newName: string) => {
		if (!newName.trim()) return;
		// 冷会话：临时走命令路由（会按需打开，不启动 agent 的 rename 走 appendSessionInfo）
		const result = currentPath && samePath(path, currentPath)
			? await sendCommand({ cmd: "rename", text: newName.trim() })
			: await sendCommand({ cmd: "rename", text: newName.trim() }, encodeURIComponent(b64url(path)));
		if (!result?.success) {
			throw new Error(result?.error || "failed to rename session");
		}
		// 侧栏就地改名即可。不要 resync：它重连的是「当前」会话的事件流，与被改名的冷会话无关，
		// 正在流式输出时还会把眼前的对话整页重载一遍
		patchSessionName(path, newName.trim());
	}, [currentPath, sendCommand, patchSessionName]);

	const doForkSession = useCallback(
		async (path: string, _cwd: string) => {
			const targetId = currentPath && samePath(path, currentPath) && currentId ? currentId : encodeURIComponent(b64url(path));
			const r = await sendCommand({ cmd: "fork" }, targetId);
			if (r?.success && r.data?.sessionPath) {
				openSession(r.data.sessionPath);
				resync();
			}
		},
		[currentPath, currentId, sendCommand, openSession, resync],
	);

	// 取回的消息独立编辑，离开会话即销毁该临时编辑器。正常输入框草稿仍由 draftStore 保管。
	const [reedit, setReedit] = useState<{ session: string; source: EditablePrompt } | null>(null);
	const activeEdit = reedit && reedit.session === currentId ? reedit : null;
	useEffect(() => { setReedit(null); }, [currentId]);
	const startReedit = useCallback((source: EditablePrompt) => {
		if (currentId) setReedit({ session: currentId, source });
	}, [currentId]);

	// 只有确认重发后才通过 Pi 的会话树切换分支。原消息图片由服务端携带，不回滚磁盘文件。
	const doEditMessage = useCallback(
		async (entryId: string, text: string) => {
			if (!currentId) return false;
			const done = await sendCommand({ cmd: "editAndResend", entryId, text });
			if (!done?.success) {
				setError(done?.error ?? t.editMessageFailed);
				return false;
			}
			resync();
			return true;
		},
		[currentId, resync, sendCommand, setError, t.editMessageFailed],
	);

	const doArchiveSession = useCallback(
		async (path: string) => {
			await archiveSession(path);
			// 归档后会话立刻离开工作区列表（服务端同时让它收工）。正在看的会话被归档时
			// 必须切走：先取同一工作区的另一个可见会话，没有就回到空态（工作区仍留在侧栏）。
			if (!currentPath || !samePath(path, currentPath) || !archiveActivePathRef.current || !samePath(path, archiveActivePathRef.current)) return;
			const cwd = sessions.find((s) => samePath(s.path, currentPath))?.cwd;
			const next =
				sessions.find((s) => !samePath(s.path, path) && cwd && samePath(s.cwd, cwd)) ??
				sessions.find((s) => !samePath(s.path, path));
			if (next) openSession(next.path);
			else closeSession();
		},
		[archiveSession, closeSession, currentPath, openSession, sessions],
	);
	const doUnarchiveSession = useCallback(
		async (path: string) => {
			try {
				// 归档列表由 unarchiveSession 按服务端返回更新；不 resync 当前会话（同 doRename）
				await unarchiveSession(path);
			} catch {
				// usePiWeb exposes the request failure in the shared error banner.
			}
		},
		[unarchiveSession],
	);

	const doDeleteSession = useCallback(
		async (path: string) => {
			// 失败时让异常继续抛给侧栏的确认框显示（usePiWeb 同时写入共享错误横幅）
			await deleteSession(path);
			// 正在看的会话被物理删除后必须切走：逻辑同归档（同工作区另一个会话优先，没有就回空态）
			if (!currentPath || !samePath(path, currentPath) || !archiveActivePathRef.current || !samePath(path, archiveActivePathRef.current)) return;
			const cwd = sessions.find((s) => samePath(s.path, currentPath))?.cwd;
			const next =
				sessions.find((s) => !samePath(s.path, path) && cwd && samePath(s.cwd, cwd)) ??
				sessions.find((s) => !samePath(s.path, path));
			if (next) openSession(next.path);
			else closeSession();
		},
		[closeSession, currentPath, deleteSession, openSession, sessions],
	);

	// ---------- 侧栏回调：全部 useCallback，配合 SessionSidebar 的 memo ——
	// 流式期间 state.messages 每 16ms 换引用，AppShell 整树重渲染时侧栏不再跟着空转
	const openSessionAndCloseMobileNav = useCallback((path: string) => {
		openSession(path);
		setActiveView("chat");
		setMobileSidebarOpen(false);
	}, [openSession]);
	const closeMobileNav = useCallback(() => setMobileSidebarOpen(false), []);
	const selectWorkspaceView = useCallback((view: Exclude<WorkspaceView, "chat">) => {
		setMarketplaceInitialTab(null);
		setActiveView(view);
		setMobileSidebarOpen(false);
	}, []);
	const getWorkspaceName = rawGetWorkspaceName;
	const startNewSessionInCurrentWorkspace = useCallback(() => {
		heroCwdExplicitRef.current = true;
		const defaultMode = getUiPrefs().defaultNewSessionWorkspace;
		if (defaultMode === "no-workspace") {
			setHeroCwd(NO_WORKSPACE_CWD);
		} else if (activeSessionIsNoWorkspace) {
			setHeroCwd(NO_WORKSPACE_CWD);
		} else {
			const cur = currentPath ? (activeSessionRecord?.cwd || activeSnapshotCwd || pendingSessionCwd) : undefined;
			const savedLast = safeLocalStorage.getItem(LAST_WORKSPACE_STORAGE_KEY)?.trim() ?? "";
			const validHero = isNoWorkspacePath(heroCwd) ? "" : heroCwd;
			const pick = [cur, validHero, savedLast, firstAliveWorkspace].find(
				(candidate) =>
					Boolean(candidate) &&
					!isNoWorkspacePath(candidate) &&
					!isWorkspaceMissing(candidate) &&
					!isRemovedWorkspace(candidate),
			) ?? "";
			setHeroCwd(pick);
		}
		closeSession();
		setActiveView("chat");
		setMobileSidebarOpen(false);
	}, [
		activeSessionIsNoWorkspace,
		currentPath,
		activeSessionRecord?.cwd,
		activeSnapshotCwd,
		pendingSessionCwd,
		heroCwd,
		firstAliveWorkspace,
		isNoWorkspacePath,
		isWorkspaceMissing,
		isRemovedWorkspace,
		closeSession,
	]);
	const startNewSessionInWorkspace = useCallback((cwd: string) => {
		// dsh 惰性新建：只预选工作区进草稿态，发送第一条消息才真正创建会话
		heroCwdExplicitRef.current = true;
		setHeroCwd(cwd);
		closeSession();
		setActiveView("chat");
		setMobileSidebarOpen(false);
	}, [closeSession]);
	const startNewSessionInCurrentWorkspaceRef = useRef(startNewSessionInCurrentWorkspace);
	startNewSessionInCurrentWorkspaceRef.current = startNewSessionInCurrentWorkspace;

	const exportSessionFile = useCallback((path: string) => {
		window.open(`/api/sessions/${encodeURIComponent(b64url(path))}/export?format=jsonl`, "_blank");
	}, []);
	const openSettingsFromSidebar = useCallback(() => {
		setSettingsSection(undefined);
		setSettingsLoaded(true);
		setSettingsOpen(true);
		setMobileSidebarOpen(false);
	}, []);
	// 输入框模型菜单里的「管理模型」：用窗口事件通知，免得把回调一层层传进各个输入框。
	useEffect(() => {
		const onOpenSettings = (event: Event) => {
			const section = (event as CustomEvent<{ section?: SettingsSection }>).detail?.section;
			setSettingsSection(section);
			setSettingsLoaded(true);
			setSettingsOpen(true);
			setMobileSidebarOpen(false);
		};
		window.addEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
		return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenSettings);
	}, []);
	/** 所有「新建工作区 / 添加工作区」入口统一直接弹系统原生选择器（不再弹名称表单） */
	const handlePickWorkspaceDirect = useCallback(async (selectForHero: boolean) => {
		const path = await addWorkspaceByPicker();
		if (path && selectForHero) {
			heroCwdExplicitRef.current = true;
			setHeroCwd(path);
		}
	}, [addWorkspaceByPicker]);
	const addWorkspaceFromSidebar = useCallback(() => {
		setMobileSidebarOpen(false);
		void handlePickWorkspaceDirect(!currentId);
	}, [currentId, handlePickWorkspaceDirect]);
	const openCreateWorkspaceFromHero = useCallback(() => {
		void handlePickWorkspaceDirect(true);
	}, [handlePickWorkspaceDirect]);

	const doRenameWorkspace = useCallback(
		async (cwd: string, newName: string) => {
			await renameWorkspace(cwd, newName);
		},
		[renameWorkspace],
	);

	const doDeleteWorkspace = useCallback(
		async (cwd: string) => {
			// 工作区列表由 removeWorkspace 按服务端返回更新；不 resync 当前会话（同 doRename）
			await removeWorkspace(cwd);
			const savedLast = safeLocalStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
			if (savedLast && samePath(savedLast, cwd)) {
				safeLocalStorage.removeItem(LAST_WORKSPACE_STORAGE_KEY);
			}
			if (heroCwd && samePath(heroCwd, cwd)) {
				heroCwdExplicitRef.current = false;
				setHeroCwd("");
			}
		},
		[removeWorkspace, heroCwd],
	);

	const doArchiveWorkspaceProject = useCallback(
		async (cwd: string) => {
			const result = await archiveWorkspaceProject(cwd);
			// 正在看的会话属于被归档项目：切到其它项目的会话，没有就回到空态
			if (currentPath) {
				const currentCwd = sessions.find((session) => samePath(session.path, currentPath))?.cwd;
				if (currentCwd && samePath(currentCwd, cwd)) {
					const next = sessions.find((session) => !samePath(session.cwd, cwd));
					if (next) openSession(next.path);
					else closeSession();
				}
			}
			return result;
		},
		[archiveWorkspaceProject, currentPath, sessions, openSession, closeSession],
	);

	// Hero 发送：先完整应用新会话预设，再发第一条消息。
	const startHeroSession = async (command: Record<string, unknown>) => {
		// 启动不预选工作区：未选择或目录已删除时明确提示，不发无效 400 请求
		const cwd = heroCwd.trim();
		if (!cwd) {
			setError(t.pickWorkspaceFirst);
			return { success: false };
		}
		if (isWorkspaceMissing(cwd)) {
			setError(`${t.workspaceMissing}: ${cwd}`);
			return { success: false };
		}
		// 没选模型不建会话：输入框本来就禁用，这里再拦一次；模型一律显式下发，不让 SDK 自选
		if (!heroChoice) {
			setError(t.blockedComposer);
			return { success: false };
		}
		const p = await newSession(cwd, {
			provider: heroChoice.provider,
			modelId: heroChoice.id,
			thinking: heroThinking || (heroRememberedThinking ? clampThinkingLevelTo(heroModelLevels, heroRememberedThinking) : undefined),
		});
		if (!p) return { success: false };
		// Bind before the new-session render. In-flight ChatInput callbacks still own
		// this same key; a failed acceptance keeps the original text and attachments.
		sessionDraftKeys.current.set(canonicalDraftPath(p), heroDraftKey);
		setHeroDraftKey(`__hero__:${++draftSequence.current}`);
		return sendCommand(command, encodeURIComponent(b64url(p)));
	};
	// 发消息是用户操作：系统通知默认开启，浏览器还没给过权限就趁这一下问一次
	const heroSend = (text: string, images: ImageAttachment[]) => { requestAttentionPermissionOnce(); return startHeroSession({ cmd: "prompt", text, images }); };

	// 输入区是 memo 边界：这些回调在流式期间必须保持同一引用，否则每次 token 都会击穿它。
	const sendPrompt = useCallback((text: string, images: ImageAttachment[]) => { requestAttentionPermissionOnce(); return sendCommand({ cmd: "prompt", text, images }); }, [sendCommand]);
	const steerPrompt = useCallback((text: string, images: ImageAttachment[]) => { requestAttentionPermissionOnce(); return sendCommand({ cmd: "prompt", text, images, behavior: "steer" }); }, [sendCommand]);
	const followUpPrompt = useCallback((text: string, images: ImageAttachment[]) => { requestAttentionPermissionOnce(); return sendCommand({ cmd: "prompt", text, images, behavior: "followUp" }); }, [sendCommand]);
	const abortPrompt = useCallback(() => sendCommand({ cmd: "abort" }), [sendCommand]);
	const clearQueuePrompt = useCallback(() => sendCommand({ cmd: "clearQueue" }), [sendCommand]);
	const editQueuePrompt = useCallback((request: QueueEditRequest) => sendCommand({ cmd: "editQueue", queueKind: request.kind, queueIndex: request.index, queueRevision: request.revision, text: request.text }, undefined, { shouldReportError: () => false }), [sendCommand]);
	const sendQueueNowPrompt = useCallback(() => sendCommand({ cmd: "sendQueueNow" }), [sendCommand]);
	const activeModelRef = useRef(snapshot?.model);
	activeModelRef.current = snapshot?.model;
	const modelChoicesRef = useRef(modelChoices);
	modelChoicesRef.current = modelChoices;
	const selectSessionModel = useCallback(
		(provider: string, id: string) => {
			void sendCommand({ cmd: "setModel", provider, modelId: id }).then((res) => {
				if (!res?.success) return;
				const remembered = readRememberedModelThinking(safeLocalStorage, provider, id);
				if (!remembered) return;
				const levels = modelChoicesRef.current.find((model) => model.provider === provider && model.id === id)?.thinkingLevels ?? [];
				const target = levels.length ? clampThinkingLevelTo(levels, remembered) : remembered;
				void sendCommand({ cmd: "setThinkingLevel", level: target });
			});
		},
		[sendCommand],
	);
	const selectSessionLevel = useCallback(
		(level: string) => {
			const active = activeModelRef.current;
			if (active?.provider && active?.id) {
				writeRememberedModelThinking(safeLocalStorage, active.provider, active.id, level);
			}
			void sendCommand({ cmd: "setThinkingLevel", level }).then((r) => {
				// 后端按 pi 规则就近钳制；被调整时明确告知，不再“选了没反应”
				if (r?.success && r.data?.clamped) setError(t.thinkingClamped.replace("{requested}", level).replace("{level}", String(r.data.thinkingLevel)));
			});
		},
		[sendCommand, setError, t],
	);

	// 稳定引用：ChatWindow 行级 memo 依赖它，内联箭头函数会让 memo 全部失效
	const handleFork = useCallback(
		(entryId: string) =>
			sendCommand({ cmd: "fork", entryId }).then((result) => {
				if (result.success && result.data?.sessionPath) {
					openSession(result.data.sessionPath);
					resync();
				}
				return result;
			}),
		[sendCommand, openSession, resync],
	);

	const cachedCommands = workspaceResources[resourceCwd];
	const commandResources = useMemo(() => currentId && snapshot?.sessionPath && samePath(snapshot.sessionPath, currentPath ?? "")
		? { skills: snapshot.skills ?? cachedCommands?.skills, promptTemplates: snapshot.promptTemplates ?? cachedCommands?.promptTemplates, extensionCommands: snapshot.extensionCommands ?? cachedCommands?.extensionCommands }
		: cachedCommands,
		[currentId, currentPath, snapshot?.sessionPath, snapshot?.skills, snapshot?.promptTemplates, snapshot?.extensionCommands, cachedCommands]);
	// 斜杠命令：Web 内置 + pi 的技能 / 提示模板 / 扩展命令（后三类原样交给 SDK 展开或执行）
	const slashCommands = useMemo(() => {
		const list: { name: string; desc: string; kind: "builtin" | "skill" | "template" | "extension"; argumentHint?: string }[] = [
			{ name: "compact", desc: t.cmdCompact, kind: "builtin" },
			{ name: "export", desc: t.cmdExport, kind: "builtin" },
			{ name: "model", desc: t.cmdModel, kind: "builtin" },
			{ name: "new", desc: t.cmdNew, kind: "builtin" },
			{ name: "fork", desc: t.cmdFork, kind: "builtin" },
			{ name: "reload", desc: t.cmdReload, kind: "builtin" },
			...(commandResources?.promptTemplates ?? []).map((p) => ({ name: p.name, desc: p.description, kind: "template" as const, argumentHint: p.argumentHint })),
			...(commandResources?.extensionCommands ?? []).map((c) => ({ name: c.name, desc: c.description || c.source, kind: "extension" as const })),
			...(commandResources?.skills ?? []).map((s) => ({ name: `skill:${s.name}`, desc: s.description, kind: "skill" as const })),
		];
		return list.sort((a, b) => a.name.localeCompare(b.name));
	}, [commandResources, t]);

	const runSlashCommand = useCallback(
		async (name: string, args: string): Promise<{ success: boolean; error?: string }> => {
			if (name === "compact") {
				const r = await sendCommand({ cmd: "compact", instructions: args || undefined });
				return r?.success ? { success: true } : { success: false, error: r?.error };
			}
			if (name === "export") {
				if (!currentId) {
					const error = t.noSessions || "no session";
					setError(error);
					return { success: false, error };
				}
				window.open(`/api/sessions/${currentId}/export?format=jsonl`, "_blank");
				return { success: true };
			}
			if (name === "new") {
				startNewSessionInCurrentWorkspaceRef.current();
				return { success: true };
			}
			if (name === "fork") {
				if (!currentId) {
					const error = t.noSessions || "no session";
					setError(error);
					return { success: false, error };
				}
				const r = await sendCommand({ cmd: "fork" });
				if (r?.success && r.data?.sessionPath) {
					openSession(r.data.sessionPath);
					return { success: true };
				}
				return { success: false, error: r?.error };
			}
			if (name === "reload") {
				// 新会话页没有会话可重载：重新发现命令并刷模型目录即可
				if (currentId) {
					const r = await sendCommand({ cmd: "reload" });
					if (r?.success) void refreshModels();
					return r?.success ? { success: true } : { success: false, error: r?.error };
				}
				setResourcesVersion((version) => version + 1);
				void refreshModels();
				return { success: true };
			}
			const error = t.cmdUnknown.replace("{name}", name);
			setError(error);
			return { success: false, error };
		},
		[sendCommand, currentId, openSession, refreshModels, setError, t],
	);

	const projectTrust = snapshot?.projectTrust;
	const setProjectTrust = useCallback(
		async (decision: boolean | null) => {
			const cwd = snapshot?.cwd;
			if (!cwd) return;
			try {
				const r = await fetch("/api/security", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectTrust: { cwd, decision } }) });
				const j = await r.json();
				if (!j.success) throw new Error(j.error || "failed");
			} catch (e) {
				setError(e instanceof Error ? e.message : "failed");
			}
		},
		[snapshot?.cwd, setError],
	);

	// 当前会话名 / 工作区标题
	const currentSession = activeSessionRecord;
	const { pinned, archived } = useMemo(() => ({
		pinned: !!currentPath && !!pinnedSessionPaths?.some(path => samePath(path, currentPath)),
		archived: !!currentPath && !!archivedSessionPaths?.some(path => samePath(path, currentPath)),
	}), [currentPath, pinnedSessionPaths, archivedSessionPaths]);
	const firstUserText = (
		state.messages
			.find((m) => m.role === "user")
			?.content?.find((c: any) => c.type === "text" && c.text?.trim()) as any
	)?.text?.trim();
	// 技能展开的消息不能原样当标题（会露出 <skill name=…> 和 SKILL.md 正文）
	const firstUserMsgText = firstUserText ? promptTitleText(firstUserText) : firstUserText;
	const title =
		snapshot?.name ||
		currentSession?.name ||
		currentSession?.firstMessage ||
		firstUserMsgText ||
		currentPath?.split(/[\\/]/).pop() ||
		"pi";

	// 项目栏/文件查看器的工作区：当前会话的工作区优先，无文件夹会话与无文件夹 Hero 返回空串，回落时跳过已删除工作区
	const panelCwd = activeSessionIsNoWorkspace || (!currentId && isNoWorkspaceSentinel(heroCwd))
		? ""
		: (
			currentSession?.cwd
			|| (!isNoWorkspacePath(activeSnapshotCwd) ? activeSnapshotCwd : "")
			|| (!isNoWorkspacePath(pendingSessionCwd) ? pendingSessionCwd : "")
			|| (!isNoWorkspacePath(heroCwd) && !isWorkspaceMissing(heroCwd) ? heroCwd : "")
			|| firstAliveWorkspace
			|| ""
		);

	// Git 面板自动刷新：pi 每完成一个会改动文件的工具，或一轮结束时，静默重拉
	const mutatingDone = useMemo(
		() => Object.values(state.tools).filter((tool) => tool.state === "done" && ["edit", "write", "bash", "powershell", "pwsh"].includes(tool.name.toLowerCase())).length,
		[state.tools],
	);
	const [panelRefreshKey, setPanelRefreshKey] = useState(0);
	const [promptsReloadSeq, setPromptsReloadSeq] = useState(0);
	const bumpGitRefresh = useCallback(() => setPanelRefreshKey((k) => k + 1), []);
	// Git 面板完成提交 / 推送 / 拉取 / 切分支 / 创建 PR 后派发 piweb:git-mutated：
	// 递增 panelRefreshKey，让输入框分支托盘、看板、文件查看器与 Git 面板一起刷新。
	useEffect(() => {
		const onGitMutated = () => bumpGitRefresh();
		window.addEventListener("piweb:git-mutated", onGitMutated);
		return () => window.removeEventListener("piweb:git-mutated", onGitMutated);
	}, [bumpGitRefresh]);
	const prevMutatingSessionRef = useRef<string | null>(currentPath);
	const prevMutatingRef = useRef(mutatingDone);
	const prevStreamingRef = useRef(isStreaming);
	useEffect(() => {
		if (prevMutatingSessionRef.current !== currentPath) {
			prevMutatingSessionRef.current = currentPath;
			prevMutatingRef.current = mutatingDone;
			return;
		}
		if (prevMutatingRef.current !== mutatingDone) {
			prevMutatingRef.current = mutatingDone;
			setPanelRefreshKey((k) => k + 1);
		}
	}, [currentPath, mutatingDone]);
	useEffect(() => {
		if (prevStreamingRef.current && !isStreaming) setPanelRefreshKey((k) => k + 1);
		prevStreamingRef.current = isStreaming;
	}, [isStreaming]);

	/**
	 * 「引用到输入框」:引用存成草稿里的独立数组,输入框渲染成 @ 前缀的 chip
	 * (不再直接把路径混进正文——正文和引用在视觉上要能分开,发送时才拼成 @路径)。
	 */
	const insertIntoComposer = useCallback((text: string) => {
		// 存的是"裸路径"(不带 @):发送时统一拼 @路径,避免调用方已经带了 @ 就变成 @@
		const path = text.trim().replace(/^@+/, "");
		if (!path) return;
		setDrawerMaximized(false);
		updateDraft(draftKey, (previous) => {
			const references = previous.references ?? [];
			// 目录在 @ 选择器里存成 `src/lib/`：去重按去掉尾斜杠比较，避免同一目录两条
			const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");
			if (references.some((existing) => samePath(existing, path))) return previous;
			return { ...previous, references: [...references, path] };
		});
		requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer"] textarea')?.focus());
	}, [draftKey, updateDraft]);
	const openInEditor = useCallback(
		async (filePath: string) => {
			try {
				const r = await fetch("/api/files", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "open", cwd: panelCwd, path: filePath }),
				});
				const j = await r.json();
				if (!j.success) throw new Error(j.error || "failed to open file");
			} catch (e) {
				setError(e instanceof Error ? e.message : "failed to open file");
			}
		},
		[panelCwd, setError],
	);
	// ---------- 项目生长 ----------
	const viewerCwd = currentPath ? snapshot?.cwd || currentSession?.cwd || "" : panelCwd;
	const viewer = useFileViewer({ sessionPath: currentPath, cwd: viewerCwd });
	const { open: viewerOpen, openStatic: viewerOpenStatic } = viewer;
	const growth = useGrowth({
		cwd: panelCwd,
		sessionPath: currentPath,
		liveRounds: state.growth.rounds,
		runtimeError: state.growth.error,
		active: false,
		watchRounds: false,
		connected: state.connected,
	});
	const openFileNode = useCallback((node: TreeNode) => viewerOpen(node.path, { from: node.from, lazy: node.lazy, kind: node.kind }), [viewerOpen]);
	// 正文行内代码里的路径走页内查看器；工具行上那个按钮仍然是本机编辑器（openInEditor）
	const openPathInViewer = useCallback((filePath: string) => viewerOpen(filePath), [viewerOpen]);
	const openArtifact = useCallback((project: string, path: string, tree?: string) => {
		if (!project || (!samePath(project, panelCwd) && !knownCwds.some((cwd) => samePath(cwd, project)))) return;
		if (!tree && samePath(project, viewerCwd)) viewerOpen(path, { lazy: true });
		else viewerOpen(path, { artifact: { cwd: project, tree } });
	}, [panelCwd, knownCwds, viewerCwd, viewerOpen]);
	const growthChangesRef = useRef(growth.changes);
	growthChangesRef.current = growth.changes;
	const openOverviewFile = useCallback((filePath: string) => {
		const inChanges = growthChangesRef.current.some((c) => c.path === filePath);
		viewerOpen(filePath, inChanges ? undefined : { lazy: true });
	}, [viewerOpen]);
	/** 输入框里还没发出去的附件：不在工作区内，走 upload 预览分支 */
	const previewUploadInViewer = useCallback((filePath: string) => viewerOpen(filePath, { kind: "upload" }), [viewerOpen]);
	const openTemplateInViewer = useCallback(
		(path: string, content: string, sourceCwd?: string, editable?: boolean) =>
			viewerOpenStatic(path, content, path, sourceCwd, editable ? { editableTemplate: true } : undefined),
		[viewerOpenStatic],
	);
	const openGitDiffInViewer = useCallback((target: { path: string; from?: string; mode: "worktree" | "staged" | "untracked" | "commit"; hash?: string; label?: string }) => {
		viewerOpen(target.path, {
			...(target.from ? { from: target.from } : {}),
			git: {
				mode: target.mode,
				...(target.hash ? { hash: target.hash } : {}),
				...(target.label ? { label: target.label } : {}),
			},
		});
	}, [viewerOpen]);
	const openOverviewDiffInViewer = useCallback((target: { path: string; from?: string; mode: "worktree" | "staged" | "untracked" | "commit"; hash?: string; label?: string }) => {
		openGitDiffInViewer(target);
	}, [openGitDiffInViewer]);
	// 窗口事件 piweb:open-git-diff（detail 为 GitDiffOpenTarget）：交给既有页内文件查看器打开差异预览。
	useEffect(() => {
		const onOpenGitDiff = (event: Event) => {
			const detail = (event as CustomEvent<Partial<GitDiffOpenTarget> | undefined>).detail;
			if (!detail || typeof detail !== "object") return;
			if (typeof detail.path !== "string" || !detail.path) return;
			const mode = detail.mode;
			if (mode !== "worktree" && mode !== "staged" && mode !== "untracked" && mode !== "commit") return;
			openOverviewDiffInViewer({
				path: detail.path,
				mode,
				...(typeof detail.from === "string" && detail.from ? { from: detail.from } : {}),
				...(typeof detail.hash === "string" && detail.hash ? { hash: detail.hash } : {}),
				...(typeof detail.label === "string" && detail.label ? { label: detail.label } : {}),
			});
		};
		window.addEventListener("piweb:open-git-diff", onOpenGitDiff);
		return () => window.removeEventListener("piweb:open-git-diff", onOpenGitDiff);
	}, [openOverviewDiffInViewer]);
	const bumpPromptsReload = useCallback(() => setPromptsReloadSeq((k) => k + 1), []);
	const closeSettings = useCallback(() => {
		setSettingsOpen(false);
		// 模型配置可能在设置里被改动（API key / OAuth / 自定义 provider）：
		// 关闭时刷新全局模型目录，否则输入卡/新会话页的模型菜单停留在旧目录。
		void refreshModels();
	}, [refreshModels]);
	const openSessionFromSettings = useCallback((path: string) => {
		closeSettings();
		openSessionAndCloseMobileNav(path);
	}, [closeSettings, openSessionAndCloseMobileNav]);
	const openMarketplaceTabFromSettings = useCallback((tab: MarketplaceTabId) => {
		closeSettings();
		setMarketplaceInitialTab(tab);
		setActiveView("marketplace");
		setMobileSidebarOpen(false);
	}, [closeSettings]);
	const closeSelected = useCallback(() => setSelected(null), []);
	const closeDrawer = useCallback(() => toggleDrawer(false), [toggleDrawer]);
	const jumpToChat = useCallback((messageId: string) => {
		setDrawerMaximized(false);
		requestAnimationFrame(() => {
			const node = document.querySelector<HTMLElement>(`[data-role="user"][data-message-id="${CSS.escape(messageId)}"]`);
			if (!node) return;
			node.scrollIntoView({ block: "center", behavior: "smooth" });
			node.dataset.flash = "";
			setTimeout(() => delete node.dataset.flash, 1600);
		});
	}, []);

	useEffect(() => {
		// 扩展 setTitle 优先（pi 终端里它设的是窗口标题），否则用会话名
		const extensionTitle = state.extensionTitle?.trim();
		document.title = extensionTitle || (currentId && title && title !== "pi" ? `${title} · pi` : "pi");
	}, [currentId, title, state.extensionTitle]);

	useAttentionNotifications(state, title === "pi" ? "" : title);

	// 扩展 setEditorText：把文字放进输入框（每次请求只放一次，之后用户怎么改都不再覆盖）
	const appliedEditorText = useRef<string | null>(null);
	useEffect(() => {
		const request = state.editorText;
		if (!request || appliedEditorText.current === request.id) return;
		appliedEditorText.current = request.id;
		updateDraft(draftKey, (previous) => ({ ...previous, text: request.text }));
	}, [state.editorText, draftKey, updateDraft]);

	const preloadBoard = useCallback(() => {
		void import("@/components/board/BoardPanel").catch(() => {});
	}, []);

	const openOverviewTerminal = useCallback((terminalId?: string) => {
		if (terminalId) {
			const scopeKey = normalizeTerminalScopeKey(currentPath ?? "", panelCwd);
			if (scopeKey) setActiveTerminalId(scopeKey, terminalId);
		}
		openDrawerSection("terminal");
	}, [currentPath, openDrawerSection, panelCwd]);
	useEffect(() => {
		const onTerminalActivity = (event: Event) => {
			const detail = (event as CustomEvent<{
				terminalId?: string;
				scopeKey?: string;
				action?: "opened" | "url_detected" | "waiting_input" | "exited";
			}>).detail;
			if (!detail?.terminalId) return;
			const activeScope = normalizeTerminalScopeKey(currentPath ?? "", panelCwd);
			if (detail.scopeKey && activeScope && detail.scopeKey !== activeScope) return;
			const scopeKey = activeScope || detail.scopeKey || "";
			if (!scopeKey) return;
			void refreshTerminalState({ sessionPath: currentPath ?? "", cwd: panelCwd, scopeKey }).catch(() => {});
			setActiveTerminalId(scopeKey, detail.terminalId);
			if (detail.action === "opened" || detail.action === "waiting_input") {
				openDrawerSection("terminal");
			}
		};
		window.addEventListener("piweb:terminal-activity", onTerminalActivity);
		return () => window.removeEventListener("piweb:terminal-activity", onTerminalActivity);
	}, [currentPath, openDrawerSection, panelCwd]);

	const focusAttentionDialog = useCallback(() => {
		setDrawerMaximized(false);
		requestAnimationFrame(() => {
			const target = document.querySelector<HTMLElement>(".pw-extension-card button, .pw-extension-card input, .pw-extension-card textarea");
			target?.focus();
			target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
		});
	}, []);

	const overviewTools = currentId ? state.tools : EMPTY_OVERVIEW_TOOLS;
	const overviewAttentionDialogs = currentId ? state.extensionDialogs : EMPTY_OVERVIEW_ATTENTION;
	const rightColumnVisible = activeView === "chat" && (Boolean(selected) || drawerOpen);
	const maximized = drawerMaximized && rightColumnVisible && !selected;
	useEffect(() => {
		if (!maximized || settingsOpen || viewer.state.open) return;
		const restoreDrawer = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
			if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], .xterm')) return;
			if (document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]:not([hidden])')) return;
			event.preventDefault();
			setDrawerMaximized(false);
		};
		window.addEventListener("keydown", restoreDrawer);
		return () => window.removeEventListener("keydown", restoreDrawer);
	}, [maximized, settingsOpen, viewer.state.open]);
	const drawerPresent = useExitTransition(rightColumnVisible && !selected, 220);
	const showRightColumn = rightColumnVisible || (activeView === "chat" && drawerPresent);
	const filesDockedOpen = drawerOpen && !selected && drawerSection === "project";
	const workspaceRef = useRef<HTMLDivElement>(null);
	// 右栏打开或拖宽到看板只能浮在正文上时，让出正文，避免两层遮罩和焦点叠在一起。
	useEffect(() => {
		const surface = workspaceRef.current;
		if (!rightColumnVisible || !surface || boardPlacement !== "floating" || !floatingBoardOpen) return;
		const fit = () => {
			if (isNarrow || (surface.clientWidth > 0 && surface.clientWidth < 720)) setFloatingBoardOpen(false);
		};
		fit();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(fit);
		observer.observe(surface);
		return () => observer.disconnect();
	}, [rightColumnVisible, isNarrow, boardPlacement, floatingBoardOpen, setFloatingBoardOpen]);
	const boardDockedOpen = drawerOpen && !selected && drawerSection === "board";
	const boardOpen = activeView === "chat" && (boardPlacement === "floating" ? floatingBoardOpen : boardDockedOpen);
	const toggleBoardFromHeader = useCallback(() => {
		if (boardPlacement === "floating") {
			preserveChatReadingPosition();
			if (!floatingBoardOpen && rightColumnVisible && (isNarrow || (workspaceRef.current?.clientWidth ?? 0) < 720)) {
				setSelected(null);
				toggleDrawer(false);
			}
			setFloatingBoardOpen(!floatingBoardOpen);
			return;
		}
		if (drawerOpen && !selected && drawerSection === "board") toggleDrawer(false);
		else openDrawerSection("board");
	}, [
		boardPlacement,
		floatingBoardOpen,
		setFloatingBoardOpen,
		isNarrow,
		rightColumnVisible,
		drawerOpen,
		selected,
		drawerSection,
		toggleDrawer,
		openDrawerSection,
	]);
	/** 文件按钮：直接进项目文件树（project），同一按钮再点关掉 */
	const toggleFilesFromHeader = useCallback(() => {
		if (drawerOpen && !selected && drawerSection === "project") toggleDrawer(false);
		else openDrawerSection("project");
	}, [drawerOpen, selected, drawerSection, toggleDrawer, openDrawerSection]);
	/** 右栏按钮：优先打开 home 卡片首页；已在 home/terminal/import 时再点关闭；有选中轨迹时切到 home */
	const toggleRightColumnFromHeader = useCallback(() => {
		if (selected) {
			setSelected(null);
			chooseDrawerSection("home");
			toggleDrawer(true);
			return;
		}
		if (drawerOpen && drawerSection !== "board" && drawerSection !== "project") {
			toggleDrawer(false);
			return;
		}
		chooseDrawerSection("home");
		toggleDrawer(true);
	}, [selected, drawerOpen, drawerSection, chooseDrawerSection, toggleDrawer]);
	const boardData = useMemo<BoardExtraContextData>(() => ({
		messages: currentId ? state.messages : EMPTY_OVERVIEW_MESSAGES,
		tools: overviewTools,
		contextUsage: snapshot?.contextUsage ?? null,
		contextModel: snapshot?.model
			? { provider: snapshot.model.provider, id: snapshot.model.id }
			: (heroChoice ? { provider: heroChoice.provider, id: heroChoice.id } : null),
		contextSource: composerContextSource as unknown as BoardPanelProps["contextSource"],
		attentionDialogs: overviewAttentionDialogs,
		gitRefreshKey: panelRefreshKey,
	}), [currentId, state.messages, overviewTools, snapshot?.contextUsage, snapshot?.model, heroChoice, composerContextSource, overviewAttentionDialogs, panelRefreshKey]);
	const boardCallbacks = useMemo<Pick<BoardPanelProps, "onOpenFile" | "onOpenGitDiff" | "onOpenTerminal" | "onOpenDrawerSection" | "onFocusAttention" | "onOpenGitPane">>(() => ({
		onOpenFile: openOverviewFile,
		onOpenGitDiff: openOverviewDiffInViewer,
		onOpenTerminal: openOverviewTerminal,
		onOpenDrawerSection: openDrawerSection,
		onFocusAttention: focusAttentionDialog,
		onOpenGitPane: (tab) => tab ? openGitWorkbench(tab) : openDrawerSection("git"),
	}), [openOverviewFile, openOverviewDiffInViewer, openOverviewTerminal, openDrawerSection, focusAttentionDialog, openGitWorkbench]);
	const boardPanelBaseProps = useMemo<BoardPanelProps>(() => ({
		cwd: panelCwd,
		workspaceName: panelCwd ? getWorkspaceName(panelCwd) : "",
		sessionPath: currentPath ?? "",
		hasSession: Boolean(currentPath),
		...boardData,
		...boardCallbacks,
		active: activeView === "chat",
		placement: boardPlacement,
	}), [panelCwd, getWorkspaceName, currentPath, boardData, boardCallbacks, activeView, boardPlacement]);
	const overviewToggle = (
		<SessionIslandToggle
			open={boardOpen}
			controlsId={boardPlacement === "floating" ? "piweb-board-rail" : undefined}
			sessionKey={currentPath ?? ""}
			cwd={panelCwd}
			tools={overviewTools}
			attentionCount={overviewAttentionDialogs.length}
			onPreload={preloadBoard}
			onToggle={toggleBoardFromHeader}
		/>
	);
	const filesToggle = (
		<button
			type="button"
			className="icon-btn"
			style={{ width: 34, height: 34, borderRadius: 10, background: filesDockedOpen ? "var(--dsw-active)" : undefined }}
			title={shellT.filesPanel}
			aria-label={shellT.filesPanel}
			aria-expanded={filesDockedOpen}
			data-testid="files-toggle"
			onClick={toggleFilesFromHeader}
		>
			{filesDockedOpen ? <IconFolderOpenOutline16 size={19} /> : <IconFolderClose16 size={19} />}
		</button>
	);
	const drawerToggle = (
		<button
			type="button"
			className="icon-btn"
			style={{ width: 34, height: 34, borderRadius: 10, background: rightColumnVisible ? "var(--dsw-active)" : undefined }}
			title={t.drawerPanel}
			aria-label={t.drawerPanel}
			aria-expanded={rightColumnVisible}
			data-testid="drawer-toggle"
			onClick={toggleRightColumnFromHeader}
		>
			<IconRightPane16 size={19} active={rightColumnVisible} />
		</button>
	);
	const rightHeaderActions = (
		<div className="flex shrink-0 items-center gap-1">
			<div className="relative">{overviewToggle}</div>
			{filesToggle}
			{drawerToggle}
		</div>
	);
	const sidebarExpandBtn = !isNarrow && sidebarCollapsed ? (
		<button
			type="button"
			className="icon-btn flex-none"
			style={{ width: 34, height: 34, borderRadius: 10 }}
			title={shellT.expandSidebar}
			aria-label={shellT.expandSidebar}
			aria-expanded={false}
			aria-controls="piweb-session-sidebar"
			data-testid="sidebar-expand-toggle"
			onClick={toggleSidebar}
		>
			<IconSidebarSplit16 size={19} />
		</button>
	) : null;
	// 最右一列(宽屏是网格列,窄屏是贴左右的 fixed 覆盖层):轨迹详情 ⇄ 抽屉互斥。
	// selected(点对话里的工具行或轨迹步骤)优先——它临时接管这一列;关掉后自动回落回抽屉,
	// 并回到抽屉原本选中的入口(入口状态在 drawerSection,不随锁定/解锁重置)。
	const rightColumn = (
		<div
			className={`${shellStyles.rightColumn} flex min-h-0 flex-col overflow-hidden`}
			data-open={rightColumnVisible}
			data-maximized={maximized}
			inert={!rightColumnVisible || undefined}
			aria-hidden={!rightColumnVisible || undefined}
		>
			{selected ? (
				<div className={`${shellStyles.trajCard} flex min-h-0 flex-1 flex-col`}>
					<TrajInspector entry={selected} onClose={closeSelected} contextLookup={contextLookup} />
				</div>
			) : (
				<DrawerPanel
					cwd={panelCwd}
					sessionPath={currentPath ?? ""}
					section={drawerSection}
					onSectionChange={chooseDrawerSection}
					maximized={maximized}
					onToggleMaximize={toggleDrawerMaximize}
					onClose={closeDrawer}
					growth={growth}
					workspaceName={panelCwd ? getWorkspaceName(panelCwd) : ""}
					hasSession={Boolean(currentPath)}
					running={isStreaming}
					onOpenFileNode={openFileNode}
					onReference={insertIntoComposer}
					onOpenEditor={openInEditor}
					onJumpToChat={jumpToChat}
					onError={setError}
					messages={boardData.messages}
					tools={boardData.tools}
					contextUsage={boardData.contextUsage}
					contextModel={boardData.contextModel}
					contextSource={boardData.contextSource}
					gitRefreshKey={panelRefreshKey}
					attentionDialogs={boardData.attentionDialogs}
					onOpenGitDiff={openOverviewDiffInViewer}
					onOpenFile={openOverviewFile}
					onFocusAttention={focusAttentionDialog}
					onOpenTerminal={openOverviewTerminal}
					onOpenGitPane={boardCallbacks.onOpenGitPane}
					gitCommand={gitCommand}
					knownCwds={knownCwds}
					boardPlacement={boardPlacement}
					onOpenArtifact={openArtifact}
				/>
			)}
		</div>
	);

	return (
		<div
			className={`pw-app-shell ${shellStyles.shell} grid w-screen overflow-hidden`}
			style={{
				"--pw-sidebar-width": `${sidebarCollapsed ? SIDEBAR_COLLAPSED : sidebarWidth}px`,
				"--pw-right-width": rightColumnVisible ? `${rightWidth}px` : "0px",
				"--pw-drawer-width": `${rightWidth}px`,
				// 收起/展开不做过渡：grid-template-columns 是布局属性，动画它会让浏览器逐帧
				// 重排整棵布局树，而聊天列 minmax(0,1fr) 的宽度逐帧变化，正文/代码块每帧
				// 重新折行，长对话必然掉帧。瞬时切换只付一次重排；拖动改宽原本也是 none。
			} as CSSProperties}
		>
			{/* 侧栏 */}
			<div
				id="piweb-session-sidebar"
				className={`${shellStyles.sidebar} min-h-0 overflow-hidden`}
				data-mobile-open={mobileSidebarOpen}
				data-desktop-collapsed={!isNarrow && sidebarCollapsed ? "true" : undefined}
				inert={maximized || (isNarrow ? !mobileSidebarOpen : sidebarCollapsed)}
				aria-hidden={maximized || (isNarrow ? !mobileSidebarOpen : sidebarCollapsed) || undefined}
			>
				<SessionSidebar
					sessions={sessions}
					onSearchQuery={searchSessions}
					onLoadMore={loadMoreSessions}
					hasMore={hasMoreSessions}
					loadingMore={sessionsLoadingMore}
					sessionListError={sessionListError}
					workspaceRegistryWarning={workspaceRegistryWarning}
					onRetrySessionList={retrySessionList}
					archivedSessions={archivedSessions}
					archivedPaths={archivedSessionPaths}
					pinnedPaths={pinnedSessionPaths}
					addedWorkspaces={addedWorkspaces}
					removedWorkspaces={removedWorkspaces}
					missingWorkspaces={missingWorkspaces}
					currentPath={currentPath}
					groupBy={groupBy}
					orderBy={orderBy}
					setGroupBy={setGroupBy}
					setOrderBy={setOrderBy}
					collapsed={isNarrow ? false : sidebarCollapsed}
					onToggleCollapse={isNarrow ? closeMobileNav : toggleSidebar}
					onOpen={openSessionAndCloseMobileNav}
					onNew={startNewSessionInCurrentWorkspace}
					onNewInWorkspace={startNewSessionInWorkspace}
					onRename={doRename}
					onFork={doForkSession}
					onArchive={doArchiveSession}
					onUnarchive={doUnarchiveSession}
					onPin={pinSession}
					onUnpin={unpinSession}
					onDelete={doDeleteSession}
					onExport={exportSessionFile}
					getWorkspaceName={getWorkspaceName}
					onRenameWorkspace={doRenameWorkspace}
					onDeleteWorkspace={doDeleteWorkspace}
					onOpenSettings={openSettingsFromSidebar}
					onAddWorkspace={addWorkspaceFromSidebar}
					onChangeWorkspaceFolderCheck={changeWorkspaceFolderCheck}
					onChangeWorkspaceFolder={changeWorkspaceFolder}
					onArchiveWorkspaceProject={doArchiveWorkspaceProject}
					draftCwd={activeView === "chat" && !currentId ? (isNoWorkspaceSentinel(heroCwd) ? "__ungrouped__" : heroCwd || null) : null}
					activeView={activeView}
					onSelectView={selectWorkspaceView}
				/>
			</div>

			{/* 标题在工作区外，聊天与看板共用一块背景。 */}
			{activeView === "chat" && (
				<header className={shellStyles.chatHeader} data-testid="chat-header" inert={maximized || undefined}>
					{sidebarExpandBtn}
					{currentId && (
						<SessionTitleMenu
							key={currentId}
							title={title}
							path={currentPath ?? ""}
							cwd={panelCwd}
							project={panelCwd ? getWorkspaceName(panelCwd) : ""}
							model={snapshot?.model}
							providerName={snapshot?.model && providerNames[snapshot.model.provider]}
							pinned={pinned}
							archived={archived}
							running={isStreaming}
							onRename={doRename}
							onTogglePin={pinned ? unpinSession : pinSession}
							onToggleArchive={archived ? doUnarchiveSession : doArchiveSession}
							onFork={doForkSession}
							onTerminal={openOverviewTerminal}
							onExport={exportSessionFile}
							onLeave={startNewSessionInCurrentWorkspace}
							onStop={abortPrompt}
							onDelete={doDeleteSession}
						/>
					)}
					{rightHeaderActions}
				</header>
			)}
			<div ref={workspaceRef} className={shellStyles.mainCard} data-view={activeView} data-split={boardOpen || rightColumnVisible || undefined} inert={maximized || undefined}>
				<div className="pi-main flex min-h-0 min-w-0 flex-1 flex-col">
					{activeView !== "chat" && sidebarExpandBtn && (
						<div className="flex shrink-0 items-center px-5 pt-3">{sidebarExpandBtn}</div>
					)}
					{activeView === "marketplace" || activeView === "skills" || activeView === "plugins" || activeView === "prompts" ? (
						<MarketplaceWorkspaceView
							knownCwds={knownCwds}
							defaultCwd={panelCwd}
							getWorkspaceName={getWorkspaceName}
							initialTab={marketplaceInitialTab ?? (activeView === "skills" || activeView === "plugins" || activeView === "prompts" ? activeView : "discover")}
							promptsReloadSeq={promptsReloadSeq}
							onOpenSkillFile={viewer.openStatic}
							onOpenTemplateFile={openTemplateInViewer}
						/>
					) : activeView === "usage" ? (
						<UsageWorkspaceView />
					) : !currentId ? (
						<div className="flex min-h-0 flex-1 flex-col">
							<Hero
								draftStore={draftStore}
								draftKey={heroDraftKey}
								onDraftChange={saveHeroDraft}
								onUploadError={(message) => failUpload(heroDraftKey, message)}
								onClearUploadError={clearHeroUploadError}
								onUploadProgress={(delta) => trackUpload(heroDraftKey, delta)}
								uploadFailure={uploadFailures[heroDraftKey]}
								pendingUploadCount={uploadCounts[heroDraftKey] ?? 0}
								pendingSend={pendingSends[heroDraftKey] ?? false}
								onSendPendingChange={(pending) => trackSend(heroDraftKey, pending)}
								onPreviewFile={previewUploadInViewer}
								commands={slashCommands}
								onCommand={runSlashCommand}
								cwd={heroCwd}
								setCwd={selectHeroCwd}
								knownCwds={knownCwds}
								missingWorkspaces={missingWorkspaces}
								getWorkspaceName={getWorkspaceName}
								onSend={heroSend}
								models={modelChoices}
								providerNames={providerNames}
								authByProvider={authByProvider}
								onOpenCreateWorkspace={openCreateWorkspaceFromHero}
								onOpenWorkspaceFile={openOverviewFile}
								heroChoice={heroChoice}
								onSelectHeroModel={(provider, id) => {
									const choice = { provider, id };
									setHeroModel(choice);
									// 只记在当前工作区名下
									if (heroCwd) writeRememberedHeroModel(safeLocalStorage, heroCwd, choice);
									const levels = modelChoices.find((model) => model.provider === provider && model.id === id)?.thinkingLevels ?? [];
									const remembered = readRememberedModelThinking(safeLocalStorage, provider, id);
									if (remembered) {
										setHeroThinking(levels.length ? clampThinkingLevelTo(levels, remembered) : remembered);
									} else {
										setHeroThinking("");
									}
								}}
								heroModelLevels={heroModelLevels}
								heroEffectiveThinking={heroEffectiveThinking}
								onSelectHeroThinking={(level) => {
									setHeroThinking(level);
									if (heroChoice) writeRememberedModelThinking(safeLocalStorage, heroChoice.provider, heroChoice.id, level);
								}}
								gitRefreshKey={panelRefreshKey}
								onBranchChanged={bumpGitRefresh}
								recentSessions={heroRecentSessions}
								onOpenSession={openSessionAndCloseMobileNav}
							/>
							{/* 草稿阶段的错误行内显示 */}
							{state.error && (
								<div className="flex justify-center px-4 pb-3">
									<ErrorToast message={state.error} onDismiss={clearError} className="max-w-md" />
								</div>
							)}
						</div>
					) : (
						<>
								{projectTrust?.required && !projectTrust.trusted && (
									<div className="mx-5 mt-2 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }} role="status">
										<span style={{ color: "var(--dsw-warn)", fontWeight: 600 }}>⚠</span>
										<span className="min-w-0 flex-1">{projectTrust.source === "default-never" || projectTrust.source === "remembered" ? t.projectTrustBannerNever : t.projectTrustBanner}</span>
										<button className="btn-primary-white" style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)" }} onClick={() => void setProjectTrust(true)}>{t.projectTrustAllow}</button>
										{projectTrust.source === "undecided" && (
											<button className="btn-outline" style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)" }} onClick={() => void setProjectTrust(false)}>{t.projectTrustDeny}</button>
										)}
									</div>
								)}

							{/* 内容：只有对话区，轨迹按需在详情栏查看 */}
							{!snapshot ? (
								// 切换会话时快照未到：居中加载指示，避免空白/占位符闪现
								<div className="flex min-h-0 flex-1 flex-col gap-3 items-center justify-center" role="status">
										<span
											className="piweb-spin"
											style={{
												width: 18,
												height: 18,
												borderRadius: "50%",
												border: "2px solid var(--dsw-border-l3)",
												borderTopColor: "var(--dsw-accent)",
												display: "inline-block",
											}}
											aria-label="loading"
										/>
										{!state.connected ? <><span style={{ color: "var(--dsw-label-secondary)", fontSize: "var(--dsh-ui-font-sm)" }}>{t.connectionLost}</span><button className="btn-outline" onClick={resync}>{t.retry}</button></> : null}
									</div>
								) : (
								<div className="flex min-h-0 min-w-0 flex-1 flex-col justify-end">

									<ChatWindow
										key={currentId ?? "none"}
										messages={state.messages}
										tools={state.tools}
										contextFiles={snapshot?.contextResources ?? snapshot?.contextFiles ?? EMPTY_CONTEXT_FILES}
										isStreaming={isStreaming}
										error={state.error}
										connected={state.connected}
										onClearError={clearError}
										retryNotice={state.retryNotice}
										compaction={state.compaction}
										onClearCompaction={clearCompaction}
										workingMessage={state.workingMessage}
										stats={snapshot?.stats ?? null}
										cwd={panelCwd}
										onOpenTrajectory={openToolTrajectory}
										onOpenFile={openInEditor}
										onOpenPath={openPathInViewer}
										onFork={handleFork}
										onEditMessage={activeEdit ? undefined : doEditMessage}
										onReedit={activeEdit ? undefined : startReedit}
										hasEarlier={hasEarlier}
										loadingEarlier={loadingEarlier}
										onLoadEarlier={loadEarlierMessages}
									/>
									<div className="px-4 pb-3 pt-1">
										<div className="mx-auto w-full" style={{ maxWidth: "var(--dsh-composer-card-max-width)" }}>
											{/* 运行状态指示由 ChatWindow 内的 WorkingIndicator 承担（含工具/输出 token 信息） */}
											<ExtensionWidgets widgets={state.extensionWidgets} placement="aboveEditor" className="mb-2" />
											<ExtensionDialogHost
												embedded
												dialog={state.extensionDialogs[0] ?? null}
												queueCount={state.extensionDialogs.length}
												onAnswer={(id, response) => void answerExtensionDialog(id, response)}
											/>
											{activeEdit ? (
												<MessageEditor
													key={activeEdit.source.entryId}
													docked
													source={activeEdit.source}
													onResend={doEditMessage}
													onClose={() => setReedit(prev => prev === activeEdit ? null : prev)}
												/>
											) : (
												<DraftChatInput
													key={draftKey}
													stats={snapshot.stats}
													trajectory={snapshot.trajectory}
													onOpenWorkspaceFile={openOverviewFile}
													draftStore={draftStore}
													draftKey={draftKey}
													onDraftChange={saveSessionDraft}
													onUploadError={sessionUploadError}
													onClearUploadError={clearSessionUploadError}
													onUploadProgress={sessionUploadProgress}
													uploadFailure={uploadFailures[draftKey]}
													pendingUploadCount={uploadCounts[draftKey] ?? 0}
													pendingSend={pendingSends[draftKey] ?? false}
													onSendPendingChange={sessionSendPending}
													onPreviewFile={previewUploadInViewer}
													isStreaming={isStreaming}
													contextPercent={snapshot?.contextUsage?.percent ?? null}
													contextTokens={snapshot?.contextUsage?.tokens ?? null}
													contextWindow={sessionContextWindow}
													contextSource={composerContextSource}
													// 首条消息由增量事件写入 state.messages，初次快照可能一直为空。
													contextVisible={state.messages.length > 0}
													model={snapshot?.model}
													routedModel={snapshot?.routedModel}
													thinkingLevel={snapshot?.thinkingLevel}
													thinkingLevels={snapshot?.thinkingLevels ?? DEFAULT_THINKING_LEVELS}
													models={modelChoices}
													providerNames={providerNames}
													authByProvider={authByProvider}
													queue={snapshot?.queue ?? EMPTY_SESSION_QUEUE}
													commands={slashCommands}
													cwd={panelCwd}
													onCommand={runSlashCommand}
													onSend={sendPrompt}
													onSteer={steerPrompt}
													onFollowUp={followUpPrompt}
													onAbort={abortPrompt}
													onSelectModel={selectSessionModel}
													onSelectLevel={selectSessionLevel}
													onClearQueue={clearQueuePrompt}
													onEditQueue={editQueuePrompt}
													onSendQueueNow={sendQueueNowPrompt}
													gitRefreshKey={panelRefreshKey}
													onBranchChanged={bumpGitRefresh}
												/>
											)}
											<ExtensionWidgets widgets={state.extensionWidgets} placement="belowEditor" className="mt-1" />
											{Object.keys(state.extensionStatuses).length > 0 && (
												<div className="mx-auto mt-0.5 flex w-full flex-wrap justify-center gap-x-3 px-4" style={{ fontSize: 12, color: "var(--dsw-label-caption)" }} title={t.extensionStatus}>
													{Object.entries(state.extensionStatuses).map(([k, v]) => <span key={k}>{v}</span>)}
												</div>
											)}
											</div>
									</div>
									</div>
									)
							}
						</>
					)}
				</div>
				{activeView === "chat" && boardPlacement === "floating" && (
					<BoardFloatingRail {...boardPanelBaseProps} open={floatingBoardOpen} />
				)}
			</div>

			{/* 同一个抽屉在宽屏占列、窄屏覆盖；改变屏宽不会卸载其中的表单。 */}
			{showRightColumn ? rightColumn : <div className={shellStyles.rightPlaceholder} aria-hidden="true" />}

			{/* 手柄跨在区域交界线上，不单独留槽。 */}
			{!maximized && !sidebarCollapsed && (
				<div
					className={`${shellStyles.desktopResizeHandle} fixed w-2 cursor-col-resize`}
					style={{ left: sidebarWidth - 4, top: 44, bottom: 4, zIndex: 40 }}
					onPointerDown={onDrag("sidebar")}
				/>
			)}
			{!maximized && rightColumnVisible && (
				<div
					className={`${shellStyles.desktopResizeHandle} fixed w-2 cursor-col-resize`}
					style={{ left: `calc(100vw - ${rightWidth}px - 4px)`, top: 10, height: "calc(100% - 20px)", zIndex: 40 }}
					onPointerDown={onDrag("right")}
				/>
			)}
			{/* 窄屏最右一列:贴右边滑出(轨迹详情与抽屉共用,遮罩关闭回到对话) */}
			{!maximized && showRightColumn && (
				<button className={`${shellStyles.mobileBackdrop} fixed inset-0 z-[85]`} data-open={rightColumnVisible}
					inert={!rightColumnVisible || undefined} aria-hidden={!rightColumnVisible || undefined}
					style={{ background: "var(--dsw-mask)" }} onClick={() => (selected ? setSelected(null) : toggleDrawer(false))} aria-label={t.close} />
			)}
			{viewer.state.open && (!currentPath || Boolean(viewerCwd)) && (
				<FileViewer
					state={viewer.state}
					growth={growth}
					cwd={viewerCwd}
					gitRefreshKey={panelRefreshKey}
					onClose={viewer.close}
					onSelectTab={viewer.select}
					onCloseTab={viewer.closeTab}
					onOpen={viewer.open}
					onReplaceTab={viewer.replaceTab}
					onOpenContent={viewer.openStatic}
					onReference={insertIntoComposer}
					onOpenEditor={openInEditor}
					onGitMutated={bumpGitRefresh}
					onTemplateSaved={bumpPromptsReload}
				/>
			)}

			{!currentPath && (
				<ExtensionDialogHost
					dialog={state.extensionDialogs[0] ?? null}
					queueCount={state.extensionDialogs.length}
					onAnswer={(id, response) => void answerExtensionDialog(id, response)}
				/>
			)}

			{/* 只有远程设备（手机走 tailnet）会走到这里：本机仍然用系统原生对话框 */}
			{dirPickerOpen && <DirectoryPicker open onConfirm={(path) => void confirmDirPicker(path)} onCancel={cancelDirPicker} />}
			<ExtensionNotices notices={state.extensionNotices} onDismiss={dismissExtensionNotice} />
			{/* 每次启动在左下角轻量提醒有没有 PiWeb 新版本，不遮挡右侧对话与输入区 */}
			<UpdateNotice />
			{settingsLoaded && (
				<SettingsPanel
					open={settingsOpen}
					initialSection={settingsSection}
					activeProviderId={(currentPath ? snapshot?.model?.provider : undefined) ?? heroChoice?.provider}
					onModelsChanged={refreshModelConfiguration}
					onOpenSession={openSessionFromSettings}
					onOpenMarketplaceTab={openMarketplaceTabFromSettings}
					onClose={closeSettings}
				/>
			)}
			<button
				className={`${shellStyles.mobileMenu} pi-mobile-menu icon-btn fixed z-[70]`}
				inert={maximized || undefined}
				style={{
					width: 32,
					height: 32,
					borderRadius: 999,
					left: "calc(env(safe-area-inset-left, 0px) + 12px)",
					top: "calc(env(safe-area-inset-top, 0px) + 12px)",
					background: "var(--dsw-bg-elevated)",
					boxShadow: "var(--dsw-elevation-soft)",
				}}
				onClick={() => setMobileSidebarOpen(true)}
				aria-label={t.workspaces}
				aria-expanded={mobileSidebarOpen}
				aria-controls="piweb-session-sidebar"
			>
				<IconPanelLeftOutline16 size={19} />
			</button>
			{mobileSidebarOpen && (
				<button
					className={`${shellStyles.mobileBackdrop} fixed inset-0 z-[80]`}
					style={{ background: "var(--dsw-mask)" }}
					onClick={() => setMobileSidebarOpen(false)}
					aria-label={t.close}
				/>
			)}
		</div>
	);
}

function b64url(path: string): string {
	const bytes = new TextEncoder().encode(path);
	let bin = "";
	for (const b of bytes) bin += String.fromCharCode(b);
	return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function Hero({
	draftStore,
	draftKey,
	onDraftChange,
	onUploadError,
	onClearUploadError,
	onUploadProgress,
	uploadFailure,
	pendingUploadCount,
	pendingSend,
	onSendPendingChange,
	onPreviewFile,
	commands,
	onCommand,
	cwd,
	setCwd,
	knownCwds,
	missingWorkspaces = [],
	getWorkspaceName,
	onSend,
	models,
	providerNames,
	authByProvider,
	onOpenCreateWorkspace,
	onOpenWorkspaceFile,
	heroChoice,
	onSelectHeroModel,
	heroModelLevels,
	heroEffectiveThinking,
	onSelectHeroThinking,
	gitRefreshKey,
	onBranchChanged,
	recentSessions,
	onOpenSession,
}: {
	draftStore: DraftStore;
	draftKey: string;
	onDraftChange: (update: ChatDraftUpdate) => void;
	onUploadError: (message: string) => void;
	onClearUploadError: () => void;
	onUploadProgress: (delta: 1 | -1) => void;
	uploadFailure?: string;
	pendingUploadCount: number;
	pendingSend: boolean;
	onSendPendingChange: (pending: boolean) => void;
	/** 点输入框里的附件卡：用页内文件查看器预览 */
	onPreviewFile?: (path: string) => void;
	commands: Array<{ name: string; desc: string; kind: "builtin" | "skill" | "template" | "extension"; argumentHint?: string }>;
	onCommand: (name: string, args: string) => Promise<{ success: boolean; error?: string }> | void;
	cwd: string;
	setCwd: (v: string) => void;
	knownCwds: string[];
	missingWorkspaces?: string[];
	getWorkspaceName?: (cwd: string) => string;
	onSend: (text: string, images: ImageAttachment[]) => Promise<{ success: boolean }>;
	models: ModelChoice[];
	providerNames: Record<string, string>;
	authByProvider: Record<string, boolean>;
	onOpenCreateWorkspace: () => void;
	/** @文件 路径点击：打开页内查看器 */
	onOpenWorkspaceFile?: (path: string) => void;
	heroChoice?: ModelChoice;
	onSelectHeroModel: (provider: string, id: string) => void;
	heroModelLevels: string[];
	heroEffectiveThinking: string;
	onSelectHeroThinking: (level: string) => void;
	gitRefreshKey?: number;
	onBranchChanged?: () => void;
	recentSessions?: HeroRecentSession[];
	onOpenSession?: (path: string) => void;
}) {
	const noFolderActive = isNoWorkspaceSentinel(cwd);
	const workspaceName = cwd && !noFolderActive ? (getWorkspaceName ? getWorkspaceName(cwd) : undefined) : undefined;
	return (
		<HeroStage
			cwd={cwd}
			workspaceName={workspaceName}
			commands={commands}
			recentSessions={recentSessions}
			onOpenSession={onOpenSession}
			onPickSuggestion={(prompt) => {
				onDraftChange((prev) => ({ ...prev, text: prompt }));
				requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer"] textarea')?.focus());
			}}
			composer={
				<DraftChatInput
					{...{ stats: null, onOpenWorkspaceFile }}
					draftStore={draftStore}
					draftKey={draftKey}
					onDraftChange={onDraftChange}
					onUploadError={onUploadError}
					onClearUploadError={onClearUploadError}
					onUploadProgress={onUploadProgress}
					uploadFailure={uploadFailure}
					pendingUploadCount={pendingUploadCount}
					pendingSend={pendingSend}
					onSendPendingChange={onSendPendingChange}
					onPreviewFile={onPreviewFile}
					projectPicker={
						<ProjectPicker
							cwd={cwd}
							knownCwds={knownCwds}
							missingWorkspaces={missingWorkspaces}
							getWorkspaceName={getWorkspaceName}
							setCwd={setCwd}
							onOpenCreateWorkspace={onOpenCreateWorkspace}
						/>
					}
					// @ 引用来自托盘选中的工作区，无项目时不列目录。
					cwd={noFolderActive ? "" : cwd}
					commands={commands}
					onCommand={onCommand}
					isStreaming={false}
					contextPercent={null}
					contextTokens={null}
					contextWindow={null}
					contextVisible={false}
					model={heroChoice}
					thinkingLevel={heroEffectiveThinking}
					thinkingLevels={heroModelLevels}
					models={models}
					providerNames={providerNames}
					authByProvider={authByProvider}
					queue={{ steering: [], followUp: [] }}
					onSend={onSend}
					onSteer={() => ({ success: false })}
					onAbort={() => {}}
					onSelectModel={onSelectHeroModel}
					onSelectLevel={onSelectHeroThinking}
					gitRefreshKey={gitRefreshKey}
					onBranchChanged={onBranchChanged}
				/>
			}
		/>
	);
}
