"use client";
import { safeLocalStorage } from "@/lib/browser-storage";
import { clientFetch as fetch } from "@/lib/client-fetch";


/**
 * AppShell：三栏网格（对齐 dsh ui-layout 几何）+ 拖拽调宽 + 侧栏窄条 +
 * 头部（对话/轨迹标签 + Session log）+ Hero 新会话页 + 设置弹窗。
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties } from "react";
import shellStyles from "./AppShell.module.css";
import { PiMark } from "@/components/PiMark";
import { CreateWorkspaceModal, type CreateWorkspaceInput } from "@/components/CreateWorkspaceModal";
import { ChatInput, EMPTY_CHAT_DRAFT, type ChatDraft, type ChatDraftUpdate, type DraftStore } from "@/components/ChatInput";
import { ErrorToast } from "@/components/ErrorToast";
import { ExtensionDialogHost, ExtensionNotices, ExtensionWidgets } from "@/components/ExtensionUI";
import { UpdateNotice } from "@/components/update/UpdateNotice";
import dynamic from "next/dynamic";
import { SessionSidebar, type WorkspaceView } from "@/components/SessionSidebar";
import { SessionIslandToggle } from "@/components/SessionIslandToggle";
import type { OverviewAttentionDialog } from "@/components/OverviewPanel";
import type { DrawerSection } from "@/components/DrawerPanel";
import { preserveChatReadingPosition } from "@/components/chat/reading-anchor";
import { canonicalDraftPath, knownWorkspaceCwds, sameWorkspacePath } from "@/lib/workspace-path";
import { setActiveTerminalId } from "@/lib/terminal-client";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";

// 首屏不需要的重组件按需加载（设置面板含供应商配置与代码高亮，轨迹/文件只在打开时才用）
const SkillsWorkspaceView = dynamic(() => import("@/components/workspace/SkillsPluginsViews").then((m) => m.SkillsWorkspaceView), { ssr: false, loading: WorkspaceViewLoading });
const PluginsWorkspaceView = dynamic(() => import("@/components/workspace/SkillsPluginsViews").then((m) => m.PluginsWorkspaceView), { ssr: false, loading: WorkspaceViewLoading });
const PromptTemplatesWorkspaceView = dynamic(() => import("@/components/workspace/PromptTemplatesWorkspaceView").then((m) => m.PromptTemplatesWorkspaceView), { ssr: false, loading: WorkspaceViewLoading });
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
const SessionStatsBar = dynamic(() => import("@/components/ChatWindow").then((m) => m.SessionStatsBar), { ssr: false });

const TrajInspector = dynamic(() => import("@/components/TrajectoryView").then((m) => m.TrajInspector), { ssr: false });

const samePath = sameWorkspacePath;
const DrawerPanel = dynamic(() => import("@/components/DrawerPanel").then((m) => m.DrawerPanel), { ssr: false });
const OverviewPanel = dynamic(() => import("@/components/OverviewPanel").then((m) => m.OverviewPanel), {
	ssr: false,
	loading: () => (
		<div className="flex min-h-[120px] items-center justify-center p-6" aria-label="loading">
			<span
				className="piweb-spin"
				style={{ width: 16, height: 16, borderRadius: "50%", border: "2px solid var(--dsw-border-l3)", borderTopColor: "var(--dsw-accent)", display: "inline-block" }}
			/>
		</div>
	),
});
const FileViewer = dynamic(() => import("@/components/FileViewer").then((m) => m.FileViewer), { ssr: false });
// Git 面板不再由 AppShell 直接渲染:它现在是抽屉里的一个入口(DrawerPanel 内部按需加载)
import {
	IconCheckOutline14,
	IconChevronDown14,
	IconCloseOutline14,
	IconFolderClose16,
	IconPanelLeftOutline16,
	IconPanelRightOutline16,
	IconPlusOutline16,
	IconSearchOutline16,
} from "@/components/icons";
import { isNoWorkspaceSentinel, NO_WORKSPACE_CWD } from "@/lib/no-workspace";
import { useI18n } from "@/i18n";
import { usePiWeb } from "@/hooks/usePiWeb";
import { useGrowth } from "@/hooks/useGrowth";
import { useFileViewer } from "@/hooks/useFileViewer";
import { useAttentionNotifications } from "@/hooks/useAttentionNotifications";
import { requestAttentionPermissionOnce } from "@/lib/attention-notify";
import type { TreeNode } from "@/lib/growth-tree";
import { syncPebrelTheme } from "@/lib/theme";
import type { ModelChoice } from "@/components/ModelSelector";
import { OPEN_SETTINGS_EVENT } from "@/components/ModelSelector";
import type { SettingsSection } from "@/components/SettingsPanel";
import type { NewSessionDefaults } from "@/lib/model-defaults";
import { readRememberedHeroModel, writeRememberedHeroModel } from "@/lib/hero-model-memory";
import { newSessionThinkingLevel } from "@/lib/thinking-level";
import { promptTitleText } from "@/lib/chat/skill-expansion";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { ContextResource, ImageAttachment, QueueEditRequest, TrajEntry, WebMessage, WebSnapshot } from "@/lib/types";

function WorkspaceViewLoading() {
	const { t } = useI18n();
	return <div className="flex min-h-0 flex-1 items-center justify-center p-4" role="status">{t.panelLoading}</div>;
}

/** 补全需要的资源清单；新会话页与冷会话都能从服务端单独发现，不必等快照 */
type WorkspaceCommands = Pick<WebSnapshot, "skills" | "promptTemplates" | "extensionCommands">;

// dsh ui-layout columns.ts 几何常量
const SIDEBAR_MIN = 264;
const SIDEBAR_MAX = 420;
const SIDEBAR_DEFAULT = 280;
const SIDEBAR_COLLAPSED = 0;
// 最右一列(网格列,不是浮层):轨迹详情 ⇄ 抽屉共用同一列,所以宽度也只有一套。
// 下界取原抽屉(顶部入口列表 + 内容),上界取原详情栏(diff 与轨迹详情需要更宽)。
const RIGHT_MIN = 280;
const RIGHT_MAX = 760;
const RIGHT_DEFAULT = 360;
/** 稳定的空队列 / 思考档位兜底：流式期间不能每帧给输入区换新数组 */
const EMPTY_SESSION_QUEUE: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
const EMPTY_CONTEXT_FILES: Array<ContextResource | string> = [];
const EMPTY_OVERVIEW_MESSAGES: WebMessage[] = [];
const EMPTY_OVERVIEW_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_OVERVIEW_ATTENTION: OverviewAttentionDialog[] = [];
const DEFAULT_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const emptyDraftSnapshot = () => EMPTY_CHAT_DRAFT;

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
function restore(key: string, fallback: number): number {
	const v = parseInt(safeLocalStorage.getItem(key) ?? "", 10);
	return Number.isNaN(v) ? fallback : v;
}
/**
 * 最右一列的宽度:合并前有两个键(piweb.drawerW 抽屉 / piweb.detailsW 详情栏),
 * 现在同一列只写 piweb.drawerW(抽屉是这一列的常驻内容,详情栏已不再单独存在)。
 * 读取时先抽屉键、再回落到旧的详情栏键,最后夹到统一后的上下界——
 * 老用户拖过的那一列宽度不会被重置成默认值,两个键都写过时以较新的抽屉键为准。
 */
function restoreRightWidth(): number {
	for (const key of ["piweb.drawerW", "piweb.detailsW"]) {
		const v = parseInt(safeLocalStorage.getItem(key) ?? "", 10);
		if (!Number.isNaN(v)) return Math.max(RIGHT_MIN, Math.min(RIGHT_MAX, v));
	}
	return RIGHT_DEFAULT;
}

export function AppShell() {
	const { t } = useI18n();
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
		removedWorkspaces,
		missingWorkspaces = [],
		noWorkspaceDir = "",
		getWorkspaceName: rawGetWorkspaceName,
		createWorkspace,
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
	} = usePiWeb();

	const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT);
	const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
	/** 最右一列(轨迹详情 / 抽屉共用)的宽度 */
	const [rightWidth, setRightWidth] = useState(RIGHT_DEFAULT);
	// Drafts are parent-owned data, never a replayable last insertion/upload event.
	// A hero draft keeps its identity when newSession switches the rendered composer.
	const composerDrafts = useRef(new Map<string, ChatDraft>());
	const sessionDraftKeys = useRef(new Map<string, string>());
	const draftSequence = useRef(0);
	const [heroDraftKey, setHeroDraftKey] = useState("__hero__:0");
	const heroStorage = useRef({ key: "__hero__:0", cwd: "" });
	const draftStorageWarning = useRef(false);
	const draftListeners = useRef(new Set<() => void>());
	const draftPersistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const persistDraftsRef = useRef<() => void>(() => {});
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
		try {
			const raw = sessionStorage.getItem("piweb.drafts") ?? "[]";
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
				if (typeof saved.heroCwd === "string") setHeroCwd(saved.heroCwd);
				draftSequence.current = Number(saved.heroKey.split(":").pop()) || 0;
			}
			draftsChanged();
		} catch { /* drafts stay usable without storage */ }
	}, [draftsChanged]);
	const persistDrafts = useCallback(() => {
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
			sessionStorage.setItem("piweb.drafts", prefix + drafts.join(",") + "]}");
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
	const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
	const [createWorkspaceSelectHero, setCreateWorkspaceSelectHero] = useState(false);
	const [activeView, setActiveView] = useState<WorkspaceView>("chat");
	const [selected, setSelected] = useState<TrajEntry | null>(null);
	/** 抽屉当前入口(由这里持有:轨迹详情关掉后要回到同一个入口) */
	/** 抽屉入口保存在浏览器 */
	const [drawerSection, setDrawerSection] = useState<DrawerSection>("project");
	const chooseDrawerSection = useCallback((section: DrawerSection) => {
		setDrawerSection(section);
		safeLocalStorage.setItem("piweb.drawerSection", section);
	}, []);
	/** 右侧抽屉(最右一列):入口列表 + 内容 */
	const [drawerOpen, setDrawerOpen] = useState(false);
	/** 顶栏概述悬浮卡片（Popover 下拉浮层，独立于右抽屉与轨迹详情，不挤压中间聊天区） */
	const [overviewOpen, setOverviewOpen] = useState(false);
	const [overviewRendered, setOverviewRendered] = useState(false);
	const overviewPopoverId = useId();
	const overviewAnchorRef = useRef<HTMLDivElement>(null);
	const overviewBtnRef = useRef<HTMLButtonElement>(null);
	const overviewPopoverRef = useRef<HTMLDivElement>(null);
	/** useGrowth 的"落到最新轮":它在 AppShell 里、不随抽屉卸载,所以必须显式调用 */
	const growthSelectLatest = useRef<() => void>(() => {});
	const [heroCwd, setHeroCwd] = useState("");
	heroStorage.current = { key: heroDraftKey, cwd: heroCwd };
	const [heroModel, setHeroModel] = useState<{ provider: string; id: string } | null>(null);
	/** 当前工作区的新会话默认值（pi 的初始模型规则 + 设置里的思考档位），切换工作区时重新取 */
	const [heroDefaults, setHeroDefaults] = useState<NewSessionDefaults | null>(null);
	/** 按工作区缓存的命令清单：切会话时先用着，再后台刷新 */
	const [workspaceResources, setWorkspaceResources] = useState<Record<string, WorkspaceCommands>>({});
	const [resourcesVersion, setResourcesVersion] = useState(0);
	const [heroThinking, setHeroThinking] = useState("");
	const [isNarrow, setIsNarrow] = useState(false);
	const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
	useEffect(() => {
		setSidebarWidth(restore("piweb.sidebarW", SIDEBAR_DEFAULT));
		setRightWidth(restoreRightWidth());
		setSidebarCollapsed(safeLocalStorage.getItem("piweb.sidebarCollapsed") === "1");
		setDrawerOpen(safeLocalStorage.getItem("piweb.drawerOpen") === "1");
		safeLocalStorage.removeItem("piweb.overviewOpen");
		const section = safeLocalStorage.getItem("piweb.drawerSection");
		if (["project", "import", "terminal"].includes(section ?? "")) setDrawerSection(section as DrawerSection);
		else if (section === "tree" || section === "prompts" || section === "overview" || section === "git") {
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
	const toggleDrawer = useCallback((next?: boolean) => {
		preserveChatReadingPosition();
		setDrawerOpen((cur) => {
			const v = next ?? !cur;
			safeLocalStorage.setItem("piweb.drawerOpen", v ? "1" : "0");
			return v;
		});
	}, []);
	/** 切到某个抽屉入口并打开抽屉(顶栏图标 / 点 badge / 概述跳 Git 都用这条) */
	const openDrawerSection = useCallback(
		(section: DrawerSection) => {
			setOverviewOpen(false);
			chooseDrawerSection(section);
			setSelected(null);
			toggleDrawer(true);
		},
		[toggleDrawer, chooseDrawerSection],
	);
	const closeOverviewPopover = useCallback(() => {
		setOverviewOpen(false);
		overviewBtnRef.current?.focus({ preventScroll: true });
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

	// 全局 Pebrel 主题初始化与系统亮暗/跨标签动态监听
	useEffect(() => {
		const sync = () => syncPebrelTheme();
		sync();
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		mq.addEventListener("change", sync);
		const onStorage = (e: StorageEvent) => {
			// 配色、亮暗任一变化或 storage 清空都重放（跨标签同步）
			if (e.key === null || e.key === "piweb.pebrelTheme" || e.key === "piweb.theme") sync();
		};
		window.addEventListener("storage", onStorage);
		return () => {
			mq.removeEventListener("change", sync);
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	// 切换会话时清掉轨迹详情的选中态(最右一列回落到抽屉;抽屉入口保持不变)
	useEffect(() => {
		setSelected(null);
	}, [currentPath]);

	// 已知工作区列表（给 Hero 建议）；启动不预选任何工作区，
	// 未选择时输入框仍可用，发送会提示先选择工作区。
	// 已删除工作区要过滤（与会话栏分组同口径）：否则它下面残留的会话 cwd
	// 会把刚删掉的工作区重新喂回顶部下拉。
	const knownCwds = useMemo(
		() => knownWorkspaceCwds(addedWorkspaces, removedWorkspaces, sessions.map((s) => s.cwd)),
		[addedWorkspaces, sessions, removedWorkspaces],
	);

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
	const heroEffectiveThinking = useMemo(() => {
		const choice = heroChoice;
		return newSessionThinkingLevel({
			supported: heroModelLevels,
			requested: heroThinking,
			modelOverride: choice ? heroDefaults?.modelThinkingLevels?.[`${choice.provider}/${choice.id}`] : undefined,
			defaultLevel: heroDefaults?.defaultThinkingLevel,
		});
	}, [heroChoice, heroModelLevels, heroThinking, heroDefaults]);


	// ---------- 拖拽 ----------
	// pointermove 事件率（125~1000Hz）远高于帧率：事件里只记最新位置，rAF 里每帧
	// 最多提交一次 state，渲染+重排从事件率降到帧率；持久化推迟到松手一次完成。
	const onDrag = useCallback(
		(side: "sidebar" | "right") => (e: React.PointerEvent) => {
			e.preventDefault();
			const startX = e.clientX;
			const startW = side === "sidebar" ? sidebarWidth : rightWidth;
			const [min, max] = side === "sidebar" ? [SIDEBAR_MIN, SIDEBAR_MAX] : [RIGHT_MIN, RIGHT_MAX];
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

	/**
	 * 原地编辑用户消息后重新发送：服务端先停在跑的回合（用户改口即表示不要这一轮），
	 * 再在同一会话文件内回到该消息之前（navigateTree），用新文本重新提问——
	 * 被编辑消息之后的分支作废，模型从这里重新回答。旧的插话（steering）撤回/编辑/发送不变。
	 */
	const doEditMessage = useCallback(
		async (entryId: string, text: string) => {
			if (!currentId) return;
			const done = await sendCommand({ cmd: "editAndResend", entryId, text });
			if (!done?.success) {
				setError(done?.error ?? t.editMessageFailed);
				return;
			}
			// 被编辑消息之后的尾部要从视图里消失（服务端已切断该分支）
			resync();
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
		setActiveView(view);
		setMobileSidebarOpen(false);
	}, []);
	const getWorkspaceName = rawGetWorkspaceName;
	const startNewSessionInCurrentWorkspace = useCallback(() => {
		// 对齐 dsh startSession：新会话默认落在当前会话的可用工作区（跳过本地已删除目录；无文件夹会话继续保持无文件夹模式）
		if (activeSessionIsNoWorkspace) {
			setHeroCwd(NO_WORKSPACE_CWD);
		} else {
			const cur = currentPath ? sessions.find((s) => samePath(s.path, currentPath))?.cwd : undefined;
			const firstAlive = knownCwds.find((c) => !isWorkspaceMissing(c)) ?? "";
			const pick = [cur, heroCwd, firstAlive].find((candidate) => Boolean(candidate) && !isWorkspaceMissing(candidate)) ?? "";
			setHeroCwd(pick);
		}
		closeSession();
		setActiveView("chat");
		setMobileSidebarOpen(false);
	}, [activeSessionIsNoWorkspace, sessions, currentPath, heroCwd, knownCwds, isWorkspaceMissing, closeSession]);
	const startNewSessionInWorkspace = useCallback((cwd: string) => {
		// dsh 惰性新建：只预选工作区进草稿态，发送第一条消息才真正创建会话
		setHeroCwd(cwd);
		closeSession();
		setActiveView("chat");
		setMobileSidebarOpen(false);
	}, [closeSession]);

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
	const addWorkspaceFromSidebar = useCallback(() => {
		setCreateWorkspaceSelectHero(!currentId);
		setCreateWorkspaceOpen(true);
		setMobileSidebarOpen(false);
	}, [currentId]);
	const openCreateWorkspaceFromHero = useCallback(() => {
		setCreateWorkspaceSelectHero(true);
		setCreateWorkspaceOpen(true);
	}, []);
	const handleCreateWorkspace = useCallback(
		async (input: CreateWorkspaceInput): Promise<string | null> => {
			const created = createWorkspace
				? await createWorkspace(input)
				: await addWorkspaceByPicker();
			if (created && createWorkspaceSelectHero) {
				setHeroCwd(created);
			}
			return created;
		},
		[createWorkspace, addWorkspaceByPicker, createWorkspaceSelectHero],
	);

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
			if (heroCwd && samePath(heroCwd, cwd)) {
				setHeroCwd("");
			}
		},
		[removeWorkspace, heroCwd],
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
			thinking: heroThinking || undefined,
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
	const selectSessionModel = useCallback((provider: string, id: string) => void sendCommand({ cmd: "setModel", provider, modelId: id }), [sendCommand]);
	const selectSessionLevel = useCallback(
		(level: string) => {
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
		(name: string, args: string) => {
			if (name === "compact") void sendCommand({ cmd: "compact", instructions: args || undefined });
			else if (name === "export" && currentId) window.open(`/api/sessions/${currentId}/export?format=jsonl`, "_blank");
			else if (name === "new") {
				closeSession();
			} else if (name === "fork" && currentId) {
				void sendCommand({ cmd: "fork" }).then((r) => {
					if (r.success && r.data?.sessionPath) openSession(r.data.sessionPath);
				});
			} else if (name === "reload") {
				// 新会话页没有会话可重载：重新发现命令并刷模型目录即可
				if (currentId) void sendCommand({ cmd: "reload" }).then(() => refreshModels());
				else {
					setResourcesVersion((version) => version + 1);
					void refreshModels();
				}
			} else setError(t.cmdUnknown.replace("{name}", name));
		},
		[sendCommand, currentId, closeSession, openSession, refreshModels, setError, t],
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
	const currentSession = currentPath ? sessions.find((s) => samePath(s.path, currentPath)) : undefined;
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
	const firstAliveWorkspace = useMemo(
		() => knownCwds.find((c) => !isWorkspaceMissing(c)) ?? "",
		[knownCwds, isWorkspaceMissing],
	);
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
		active: drawerOpen || (viewer.state.open && Boolean(viewerCwd)),
		watchRounds: Boolean(currentPath),
		connected: state.connected,
	});
	const openFileNode = useCallback((node: TreeNode) => viewerOpen(node.path, { from: node.from, lazy: node.lazy, kind: node.kind }), [viewerOpen]);
	// 正文行内代码里的路径走页内查看器；工具行上那个按钮仍然是本机编辑器（openInEditor）
	const openPathInViewer = useCallback((filePath: string) => viewerOpen(filePath), [viewerOpen]);
	const growthChangesRef = useRef(growth.changes);
	growthChangesRef.current = growth.changes;
	const openOverviewFile = useCallback((filePath: string) => {
		setOverviewOpen(false);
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
		setOverviewOpen(false);
		openGitDiffInViewer(target);
	}, [openGitDiffInViewer]);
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
	const closeSelected = useCallback(() => setSelected(null), []);
	const closeDrawer = useCallback(() => toggleDrawer(false), [toggleDrawer]);
	// 打开面板时落在最新轮:useGrowth 活在 AppShell 里、不随抽屉卸载,state 不会自己回到最新,
	// 所以每次进入项目入口(或换了工作区)都显式选一次最新轮，并重置目录展开。
	// 新轮次出现时不再自动跳——用户打开面板后停在哪一轮就是哪一轮。
	growthSelectLatest.current = growth.selectLatest;
	useEffect(() => {
		if (!drawerOpen || drawerSection !== "project") return;
		growthSelectLatest.current();
	}, [drawerOpen, drawerSection, panelCwd]);
	const jumpToChat = useCallback((messageId: string) => {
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

	useEffect(() => {
		if (activeView !== "chat" || settingsOpen || dirPickerOpen || viewer.state.open) {
			setOverviewOpen(false);
		}
	}, [activeView, settingsOpen, dirPickerOpen, viewer.state.open]);

	useEffect(() => {
		if (!overviewOpen) return;
		let pointerStartedInside = false;
		let resetTimer: ReturnType<typeof setTimeout> | null = null;
		const isInsideOverview = (target: Node | null) => {
			if (!target) return false;
			if (overviewAnchorRef.current?.contains(target) || overviewPopoverRef.current?.contains(target)) return true;
			return target instanceof Element && Boolean(target.closest('[data-overview-branch-menu="true"]'));
		};
		const scheduleReset = () => {
			if (resetTimer) clearTimeout(resetTimer);
			resetTimer = setTimeout(() => {
				resetTimer = null;
				pointerStartedInside = false;
			}, 0);
		};
		const onPointerDown = (event: Event) => {
			const target = event.target as Node | null;
			if (isInsideOverview(target)) {
				pointerStartedInside = true;
				return;
			}
			pointerStartedInside = false;
			setOverviewOpen(false);
		};
		const onOutsideClick = (event: MouseEvent) => {
			if (pointerStartedInside) {
				pointerStartedInside = false;
				return;
			}
			if (!isInsideOverview(event.target as Node | null)) {
				setOverviewOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
			const activeInsideExtensionCard = Boolean(
				document.activeElement instanceof Element && document.activeElement.closest(".pw-extension-card"),
			);
			if (
				settingsOpen
				|| viewer.state.open
				|| dirPickerOpen
				|| activeInsideExtensionCard
				|| document.querySelector('[data-overview-branch-menu="true"]')
				|| document.querySelector('[role="dialog"][aria-modal="true"]')
			) {
				return;
			}
			event.preventDefault();
			event.stopImmediatePropagation();
			closeOverviewPopover();
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("pointerup", scheduleReset);
		document.addEventListener("dragend", scheduleReset);
		document.addEventListener("click", onOutsideClick);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			if (resetTimer) clearTimeout(resetTimer);
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("pointerup", scheduleReset);
			document.removeEventListener("dragend", scheduleReset);
			document.removeEventListener("click", onOutsideClick);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [overviewOpen, settingsOpen, viewer.state.open, dirPickerOpen, closeOverviewPopover]);

	useLayoutEffect(() => {
		if (!overviewOpen) return;
		let raf = 0;
		const align = () => {
			const pop = overviewPopoverRef.current;
			const btn = overviewBtnRef.current;
			if (!pop || !btn) return;
			pop.style.setProperty("--overview-popover-right", "0px");
			const rect = pop.getBoundingClientRect();
			const triggerRect = btn.getBoundingClientRect();
			const viewport = window.visualViewport;
			const vpLeft = viewport?.offsetLeft ?? 0;
			const vpTop = viewport?.offsetTop ?? 0;
			const vpWidth = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
			const vpHeight = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight);
			const mainEl = pop.closest(".pi-main") as HTMLElement | null;
			const mainRect = mainEl?.getBoundingClientRect() ?? null;

			if (rect.width > 0) {
				const minLeft = vpLeft + 12;
				const maxRight = vpLeft + vpWidth - 12;
				let shiftX = 0;
				if (mainRect && mainRect.width > 0) {
					const targetRight = Math.min(maxRight, mainRect.right - 12);
					shiftX = targetRight - rect.right;
					if (rect.left + shiftX < minLeft) shiftX = minLeft - rect.left;
					if (rect.right + shiftX > maxRight) shiftX = maxRight - rect.right;
				} else {
					if (rect.left < minLeft) shiftX = minLeft - rect.left;
					else if (rect.right > maxRight) shiftX = maxRight - rect.right;
				}
				pop.style.setProperty("--overview-popover-right", `${-shiftX}px`);
			}

			if (triggerRect.height > 0 && vpHeight > 0) {
				const availableHeight = Math.floor(vpTop + vpHeight - triggerRect.bottom - 20);
				const isMobileViewport = vpWidth <= 840;
				const cap = isMobileViewport ? Math.min(560, Math.floor(vpHeight * 0.72)) : Math.min(680, Math.floor(vpHeight * 0.78));
				const maxH = Math.max(120, Math.min(cap, availableHeight));
				pop.style.setProperty("--overview-popover-max-h", `${maxH}px`);
			} else {
				pop.style.removeProperty("--overview-popover-max-h");
			}
		};
		align();
		const scheduleAlign = () => {
			cancelAnimationFrame(raf);
			raf = requestAnimationFrame(align);
		};
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(scheduleAlign);
		if (overviewBtnRef.current) observer?.observe(overviewBtnRef.current);
		if (overviewPopoverRef.current) observer?.observe(overviewPopoverRef.current);
		const mainEl = overviewPopoverRef.current?.closest(".pi-main");
		if (mainEl) observer?.observe(mainEl);
		window.addEventListener("resize", align);
		window.visualViewport?.addEventListener("resize", align);
		window.visualViewport?.addEventListener("scroll", align);
		return () => {
			cancelAnimationFrame(raf);
			observer?.disconnect();
			window.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("scroll", align);
		};
	}, [overviewOpen, currentId, activeView, drawerOpen, selected, sidebarCollapsed, sidebarWidth, rightWidth, isNarrow]);

	const preloadOverview = useCallback(() => {
		void import("@/components/OverviewPanel").catch(() => {});
	}, []);

	// 网格列(宽屏):侧栏 | 对话区 | 最右一列(轨迹详情 ⇄ 抽屉)。项目栏已降级成
	// 抽屉里的一个入口,不再单独占一列,所以是 3 列而不是 4 列。
	// JSX 里各列的渲染顺序必须与这里严格一致,否则网格会把内容摆错列。
	// 最右一列只有一条宽度(rightWidth):详情栏与抽屉合并后不再各占一列。
	useEffect(() => {
		if (overviewOpen) {
			setOverviewRendered(true);
			return;
		}
		if (!overviewRendered) return;
		const reduced =
			typeof window !== "undefined"
			&& typeof window.matchMedia === "function"
			&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		if (reduced) {
			setOverviewRendered(false);
			return;
		}
		const timer = setTimeout(() => setOverviewRendered(false), 145);
		return () => clearTimeout(timer);
	}, [overviewOpen, overviewRendered]);

	const openOverviewTerminal = useCallback((terminalId?: string) => {
		if (terminalId) {
			const scopeKey = normalizeTerminalScopeKey(currentPath ?? "", panelCwd);
			if (scopeKey) setActiveTerminalId(scopeKey, terminalId);
		}
		openDrawerSection("terminal");
	}, [currentPath, openDrawerSection, panelCwd]);

	const focusAttentionDialog = useCallback(() => {
		setOverviewOpen(false);
		requestAnimationFrame(() => {
			const target = document.querySelector<HTMLElement>(".pw-extension-card button, .pw-extension-card input, .pw-extension-card textarea");
			target?.focus();
			target?.scrollIntoView({ block: "nearest", behavior: "smooth" });
		});
	}, []);

	const overviewTools = currentId ? state.tools : EMPTY_OVERVIEW_TOOLS;
	const overviewAttentionDialogs = currentId ? state.extensionDialogs : EMPTY_OVERVIEW_ATTENTION;
	const rightColumnVisible = activeView === "chat" && (Boolean(selected) || drawerOpen);
	const drawerActive = drawerOpen && !selected;
	const overviewToggle = (
		<SessionIslandToggle
			ref={overviewBtnRef}
			open={overviewOpen}
			controlsId={overviewPopoverId}
			sessionKey={currentPath ?? ""}
			cwd={panelCwd}
			tools={overviewTools}
			attentionCount={overviewAttentionDialogs.length}
			onPreload={preloadOverview}
			onToggle={() => setOverviewOpen((cur) => !cur)}
		/>
	);
	const overviewLeaving = !overviewOpen && overviewRendered;
	const overviewPopover = (
		<div
			ref={overviewPopoverRef}
			id={overviewOpen ? overviewPopoverId : undefined}
			role={overviewOpen ? "dialog" : undefined}
			aria-label={overviewOpen ? t.overviewPanel : undefined}
			aria-hidden={overviewLeaving ? true : undefined}
			inert={overviewLeaving || undefined}
			data-testid={overviewOpen ? "overview-popover" : undefined}
			data-leaving={overviewLeaving ? "true" : undefined}
			className="popover pw-overview-popover absolute top-full z-[95] mt-2 flex w-[288px] max-w-[calc(100vw-24px)] flex-col"
			style={{ right: "var(--overview-popover-right, 0px)" }}
			onAnimationEnd={(event) => {
				if (overviewLeaving && event.target === event.currentTarget && event.animationName === "pw-overview-popover-out") {
					setOverviewRendered(false);
				}
			}}
		>
			<OverviewPanel
				cwd={panelCwd}
				workspaceName={panelCwd ? getWorkspaceName(panelCwd) : ""}
				hasSession={Boolean(currentPath)}
				sessionKey={currentPath ?? ""}
				messages={currentId ? state.messages : EMPTY_OVERVIEW_MESSAGES}
				tools={overviewTools}
				attentionDialogs={overviewAttentionDialogs}
				gitRefreshKey={panelRefreshKey}
				active={overviewOpen}
				onOpenFile={openOverviewFile}
				onOpenGitDiff={openOverviewDiffInViewer}
				onOpenTerminal={openOverviewTerminal}
				onFocusAttention={focusAttentionDialog}
				onClose={closeOverviewPopover}
			/>
		</div>
	);
	const drawerToggle = (
		<button
			type="button"
			className="icon-btn"
			style={{ width: 30, height: 30, background: drawerActive ? "var(--dsw-active)" : undefined }}
			title={t.drawerPanel}
			aria-label={t.drawerPanel}
			aria-expanded={drawerActive}
			data-testid="drawer-toggle"
			onClick={() => {
				if (selected) {
					setSelected(null);
					toggleDrawer(true);
				} else toggleDrawer();
			}}
		>
			<IconPanelRightOutline16 size={15} />
		</button>
	);
	const rightHeaderActions = (
		<div className="flex shrink-0 items-center gap-1">
			<div ref={overviewAnchorRef} className="relative">
				{overviewToggle}
				{(overviewOpen || overviewRendered) && overviewPopover}
			</div>
			{drawerToggle}
		</div>
	);
	const sidebarExpandBtn = !isNarrow && sidebarCollapsed ? (
		<button
			type="button"
			className="icon-btn flex-none"
			style={{ width: 30, height: 30 }}
			title={t.workspaces}
			aria-label={t.workspaces}
			aria-expanded={false}
			aria-controls="piweb-session-sidebar"
			data-testid="sidebar-expand-toggle"
			onClick={toggleSidebar}
		>
			<IconPanelLeftOutline16 size={15} />
		</button>
	) : null;
	// 最右一列(宽屏是网格列,窄屏是贴左右的 fixed 覆盖层):轨迹详情 ⇄ 抽屉互斥。
	// selected(点对话里的工具行或概述步骤)优先——它临时接管这一列;关掉后自动回落回抽屉,
	// 并回到抽屉原本选中的入口(入口状态在 drawerSection,不随锁定/解锁重置)。
	const rightColumn = (
		<div
			className={`${shellStyles.rightColumn} flex min-h-0 flex-col overflow-hidden`}
		>
			{selected ? (
				<TrajInspector entry={selected} onClose={closeSelected} contextLookup={contextLookup} />
			) : (
				<DrawerPanel
					cwd={panelCwd}
					sessionPath={currentPath ?? ""}
					section={drawerSection}
					onSectionChange={chooseDrawerSection}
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
				inert={isNarrow ? !mobileSidebarOpen : sidebarCollapsed}
				aria-hidden={(isNarrow ? !mobileSidebarOpen : sidebarCollapsed) ? true : undefined}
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
					draftCwd={activeView === "chat" && !currentId ? (isNoWorkspaceSentinel(heroCwd) ? "__ungrouped__" : heroCwd || null) : null}
					activeView={activeView}
					onSelectView={selectWorkspaceView}
				/>
			</div>

			{/* 三列网格:侧栏 | 会话区 | 最右一列(项目栏已进抽屉,不再有独立的项目列) */}

			{/* 会话区 / 顶部工作区页面（技能 / 扩展 / 提示词模板） */}
			<div data-overview-open={overviewOpen ? "true" : undefined} className="pi-main flex min-h-0 min-w-0 flex-col">
				{activeView !== "chat" && sidebarExpandBtn && (
					<div className="flex shrink-0 items-center px-5 pt-3">{sidebarExpandBtn}</div>
				)}
				{activeView === "skills" ? (
					<SkillsWorkspaceView
						knownCwds={knownCwds}
						defaultCwd={panelCwd}
						getWorkspaceName={getWorkspaceName}
						onOpenFileContent={viewer.openStatic}
					/>
				) : activeView === "plugins" ? (
					<PluginsWorkspaceView
						knownCwds={knownCwds}
						defaultCwd={panelCwd}
						getWorkspaceName={getWorkspaceName}
					/>
				) : activeView === "prompts" ? (
					<PromptTemplatesWorkspaceView
						knownCwds={knownCwds}
						defaultCwd={panelCwd}
						getWorkspaceName={getWorkspaceName}
						externalReloadSeq={promptsReloadSeq}
						onOpenFileContent={openTemplateInViewer}
					/>
				 ) : !currentId ? (
					<div className="flex min-h-0 flex-1 flex-col">
						<div className="flex shrink-0 items-center justify-between px-5 pt-3">
							<div className="flex items-center">{sidebarExpandBtn}</div>
							{rightHeaderActions}
						</div>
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
							setCwd={setHeroCwd}
							knownCwds={knownCwds}
							missingWorkspaces={missingWorkspaces}
							getWorkspaceName={getWorkspaceName}
							onSend={heroSend}
							models={modelChoices}
							providerNames={providerNames}
							authByProvider={authByProvider}
							onOpenCreateWorkspace={openCreateWorkspaceFromHero}
							heroChoice={heroChoice}
							onSelectHeroModel={(provider, id) => {
								const choice = { provider, id };
								setHeroModel(choice);
								// 只记在当前工作区名下
								if (heroCwd) writeRememberedHeroModel(safeLocalStorage, heroCwd, choice);
								const levels = modelChoices.find((model) => model.provider === provider && model.id === id)?.thinkingLevels ?? [];
								if (heroThinking && !levels.includes(heroThinking)) setHeroThinking("");
							}}
							heroModelLevels={heroModelLevels}
							heroEffectiveThinking={heroEffectiveThinking}
							onSelectHeroThinking={setHeroThinking}
							gitRefreshKey={panelRefreshKey}
							onBranchChanged={bumpGitRefresh}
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
							{/* 头部：标题行 + 页签行（dsh 两行式） */}
							<div className="hairline-b px-5 pb-0 pt-3">
								<div className="flex items-center gap-2.5">
									{sidebarExpandBtn}
									<span className="min-w-0 flex-1 truncate" style={{ fontSize: "calc(14.5px + var(--dsh-content-font-delta))", fontWeight: 600 }}>
										{title}
									</span>
									{/* 右侧抽屉的入口与开关 */}
									{rightHeaderActions}
								</div>
							{projectTrust?.required && !projectTrust.trusted && (
								<div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }} role="status">
									<span style={{ color: "var(--dsw-warn)", fontWeight: 600 }}>⚠</span>
									<span className="min-w-0 flex-1">{projectTrust.source === "default-never" || projectTrust.source === "remembered" ? t.projectTrustBannerNever : t.projectTrustBanner}</span>
									<button className="btn-primary-white" style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)" }} onClick={() => void setProjectTrust(true)}>{t.projectTrustAllow}</button>
									{projectTrust.source === "undecided" && (
										<button className="btn-outline" style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)" }} onClick={() => void setProjectTrust(false)}>{t.projectTrustDeny}</button>
									)}
								</div>
							)}
							{/* 轨迹页签已移除：轨迹按需查看（对话里的工具行 → 轨迹详情），不再占用主区域 */}
						</div>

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
									onEditMessage={doEditMessage}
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
										<DraftChatInput
											key={draftKey}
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
										<SessionStatsBar stats={snapshot?.stats ?? null} />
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

			{/* 同一个抽屉在宽屏占列、窄屏覆盖；改变屏宽不会卸载其中的表单。 */}
			{rightColumnVisible ? rightColumn : <div className={shellStyles.rightPlaceholder} aria-hidden="true" />}

			{/* 拖拽手柄 */}
			{!sidebarCollapsed && (
				<div
					className={`${shellStyles.desktopResizeHandle} fixed top-0 h-full w-2 cursor-col-resize`}
					style={{ left: sidebarWidth - 4, zIndex: 40 }}
					onPointerDown={onDrag("sidebar")}
				/>
			)}
			{rightColumnVisible && (
				<div
					className={`${shellStyles.desktopResizeHandle} fixed top-0 h-full w-2 cursor-col-resize`}
					style={{ left: `calc(100vw - ${rightWidth}px - 4px)`, zIndex: 40 }}
					onPointerDown={onDrag("right")}
				/>
			)}
			{/* 窄屏最右一列:贴右边滑出(轨迹详情与抽屉共用,遮罩关闭回到对话) */}
			{rightColumnVisible && (
				<button className={`${shellStyles.mobileBackdrop} fixed inset-0 z-[85]`} style={{ background: "var(--dsw-mask)" }} onClick={() => (selected ? setSelected(null) : toggleDrawer(false))} aria-label={t.close} />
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

			<CreateWorkspaceModal
				open={createWorkspaceOpen}
				onClose={() => setCreateWorkspaceOpen(false)}
				onCreate={handleCreateWorkspace}
			/>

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
					onClose={closeSettings}
				/>
			)}
			<button
				className={`${shellStyles.mobileMenu} pi-mobile-menu icon-btn fixed z-[70]`}
				style={{
					width: 30,
					height: 30,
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
				<IconPanelLeftOutline16 size={16} />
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

function basename(p: string): string {
	const norm = p.replace(/\\/g, "/");
	return norm.split("/").filter(Boolean).pop() ?? norm;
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
	heroChoice,
	onSelectHeroModel,
	heroModelLevels,
	heroEffectiveThinking,
	onSelectHeroThinking,
	gitRefreshKey,
	onBranchChanged,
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
	onCommand: (name: string, args: string) => void;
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
	heroChoice?: ModelChoice;
	onSelectHeroModel: (provider: string, id: string) => void;
	heroModelLevels: string[];
	heroEffectiveThinking: string;
	onSelectHeroThinking: (level: string) => void;
	gitRefreshKey?: number;
	onBranchChanged?: () => void;
}) {
	const { t } = useI18n();
	const [wsMenu, setWsMenu] = useState(false);
	const [wsQuery, setWsQuery] = useState("");
	const [wsMenuMaxHeight, setWsMenuMaxHeight] = useState(340);
	const heroRef = useRef<HTMLDivElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const wsListRef = useRef<HTMLDivElement>(null);
	const wsSearchRef = useRef<HTMLInputElement>(null);

	// 向上展开的菜单不能只按视口高度限高：芯片上方才是实际可用空间。
	// 附件会改变芯片的位置，因此同时观察 Hero 和输入卡容器的尺寸。
	useLayoutEffect(() => {
		if (!wsMenu) return;
		const measure = () => {
			const trigger = triggerRef.current;
			const hero = heroRef.current;
			if (!trigger || !hero) return;
			const top = Math.max(hero.getBoundingClientRect().top, window.visualViewport?.offsetTop ?? 0);
			setWsMenuMaxHeight(Math.max(0, Math.min(340, trigger.getBoundingClientRect().top - top - 6 - 8)));
		};
		measure();
		const observer = new ResizeObserver(measure);
		if (heroRef.current) observer.observe(heroRef.current);
		if (menuRef.current?.parentElement) observer.observe(menuRef.current.parentElement);
		window.addEventListener("resize", measure);
		window.visualViewport?.addEventListener("resize", measure);
		window.visualViewport?.addEventListener("scroll", measure);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
			window.visualViewport?.removeEventListener("resize", measure);
			window.visualViewport?.removeEventListener("scroll", measure);
		};
	}, [wsMenu]);

	useLayoutEffect(() => {
		if (!wsMenu) return;
		const list = wsListRef.current;
		const selected = list?.querySelector<HTMLButtonElement>('[aria-current="true"]');
		// 只滚动列表，不能用 scrollIntoView 连带移动整页或输入卡。
		if (list && selected && list.clientHeight > 0) {
			list.scrollTop = Math.max(0, selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2);
		}
	}, [wsMenu, wsMenuMaxHeight, cwd, knownCwds.length]);

	useEffect(() => {
		if (!wsMenu) {
			setWsQuery("");
			return;
		}
		const h = (e: MouseEvent) => {
			if (!menuRef.current?.contains(e.target as Node)) {
				setWsMenu(false);
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				setWsMenu(false);
				triggerRef.current?.focus();
			}
		};
		document.addEventListener("mousedown", h);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("mousedown", h);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [wsMenu]);

	const noFolderActive = isNoWorkspaceSentinel(cwd);
	const isMissingCwd = useCallback(
		(target: string) => Boolean(target) && missingWorkspaces.some((m) => samePath(m, target)),
		[missingWorkspaces],
	);
	const currentLabel = noFolderActive
		? t.workWithoutFolder
		: cwd
			? (getWorkspaceName ? getWorkspaceName(cwd) : basename(cwd))
			: t.startWith;

	const filteredCwds = useMemo(() => {
		const q = wsQuery.trim().toLowerCase();
		if (!q) return knownCwds;
		return knownCwds.filter((c) => {
			const label = (getWorkspaceName ? getWorkspaceName(c) : basename(c)).toLowerCase();
			return label.includes(q) || c.toLowerCase().includes(q);
		});
	}, [knownCwds, wsQuery, getWorkspaceName]);

	const parentDirName = (p: string): string => {
		const parts = p.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
		return parts.length >= 2 ? parts[parts.length - 2]! : "";
	};
	const duplicateNames = useMemo(() => {
		const counts = new Map<string, number>();
		for (const c of knownCwds) {
			const label = getWorkspaceName ? getWorkspaceName(c) : basename(c);
			counts.set(label, (counts.get(label) ?? 0) + 1);
		}
		return counts;
	}, [knownCwds, getWorkspaceName]);

	return (
		<div ref={heroRef} className="flex min-h-0 flex-1 flex-col items-center justify-center px-6">
			{/* 品牌行：仅 π 标 */}
			<div className="mb-5 flex items-center justify-center gap-3">
				<PiMark size={40} />
			</div>

			{/* 工作区芯片行 + 输入卡 同宽容器（芯片行与卡片左对齐） */}
			<div className="w-full flex flex-col items-stretch mx-auto" style={{ maxWidth: "var(--dsh-composer-card-max-width)" }}>
				<div ref={menuRef} className="mb-3 flex items-center gap-3" style={{ paddingLeft: 7 }}>
					<div className="relative">
						<button
							ref={triggerRef}
							className="hero-chip"
							data-open={wsMenu}
							data-workspace-missing={!noFolderActive && isMissingCwd(cwd) ? "true" : undefined}
							aria-expanded={wsMenu}
							title={!noFolderActive && isMissingCwd(cwd) ? `${cwd} · ${t.workspaceMissing}` : undefined}
							style={!noFolderActive && isMissingCwd(cwd) ? { opacity: 0.48, color: "var(--dsw-label-caption)" } : undefined}
							onClick={() => setWsMenu((v) => !v)}
						>
							{noFolderActive
								? <IconCloseOutline14 className="hero-chip-icon" size={14} />
								: <IconFolderClose16 className="hero-chip-icon" size={16} />}
							<span className="max-w-[220px] truncate" suppressHydrationWarning>{currentLabel}</span>
							<span className="chevron">
								<IconChevronDown14 size={14} />
							</span>
						</button>
						{wsMenu && (
							<div
								data-testid="workspace-menu"
								className="popover absolute bottom-full left-0 z-[75] mb-1.5 flex w-64 max-w-[calc(100vw-48px)] flex-col"
								style={{ maxHeight: wsMenuMaxHeight, borderRadius: 16, padding: "6px 0" }}
							>
								{/* 顶部搜索框 */}
								<div className="shrink-0 px-3 pb-2 pt-1" style={{ borderBottom: "0.5px solid var(--dsw-border-l1)" }}>
									<div className="flex items-center gap-2">
										<IconSearchOutline16 size={14} style={{ flex: "none", color: "var(--dsw-label-caption)" }} />
										<input
											ref={wsSearchRef}
											type="text"
											value={wsQuery}
											onChange={(e) => setWsQuery(e.target.value)}
											placeholder={t.searchWorkspaces}
											aria-label={t.searchWorkspaces}
											className="min-w-0 flex-1 bg-transparent outline-none"
											style={{ fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-primary)" }}
										/>
									</div>
								</div>
								{/* 滚动放在内层，避免 .popover 的 overflow:hidden 覆盖滚动样式。 */}
								<div ref={wsListRef} data-testid="workspace-menu-list" className="relative min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain px-1.5 py-1">
									{filteredCwds.map((c) => {
										const itemLabel = getWorkspaceName ? getWorkspaceName(c) : basename(c);
										const active = Boolean(cwd) && !noFolderActive && samePath(cwd, c);
										const missing = isMissingCwd(c);
										const parentHint = (duplicateNames.get(itemLabel) ?? 0) > 1 ? parentDirName(c) : "";
										return (
											<button
												key={c}
												type="button"
												disabled={missing}
												title={missing ? `${c} · ${t.workspaceMissing}` : c}
												data-workspace-missing={missing ? "true" : undefined}
												aria-current={active ? "true" : undefined}
												className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed"
												style={{
													fontSize: "var(--dsh-ui-font-sm)",
													background: active ? "var(--dsw-active)" : "transparent",
													color: missing ? "var(--dsw-label-caption)" : "var(--dsw-label-primary)",
													opacity: missing ? 0.45 : undefined,
												}}
												onMouseEnter={(e) => {
													if (!active && !missing) e.currentTarget.style.background = "var(--dsw-hover)";
												}}
												onMouseLeave={(e) => {
													if (!active && !missing) e.currentTarget.style.background = "transparent";
												}}
												onClick={() => {
													if (missing) return;
													setCwd(c);
													setWsMenu(false);
												}}
											>
												<IconFolderClose16 size={14} style={{ flex: "none", color: missing ? "var(--dsw-label-caption)" : "var(--dsw-label-tertiary)" }} />
												<span className="min-w-0 flex-1 truncate">
													{itemLabel}
													{parentHint && (
														<span className="ml-1.5" style={{ color: "var(--dsw-label-caption)", fontWeight: 400 }}>
															{parentHint}
														</span>
													)}
												</span>
												{active && <IconCheckOutline14 size={13} style={{ flex: "none", color: missing ? "var(--dsw-label-caption)" : "var(--dsw-label-primary)" }} />}
											</button>
										);
									})}
								</div>
								<div className="shrink-0 px-1.5 pt-1" style={{ borderTop: "0.5px solid var(--dsw-border-l1)" }}>
									<button
										type="button"
										className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors"
										style={{ fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-primary)" }}
										onMouseEnter={(e) => { e.currentTarget.style.background = "var(--dsw-hover)"; }}
										onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
										onClick={() => {
											setWsMenu(false);
											onOpenCreateWorkspace();
										}}
									>
										<IconPlusOutline16 size={14} style={{ flex: "none", color: "var(--dsw-label-tertiary)" }} />
										<span className="min-w-0 flex-1 truncate">{t.addWorkspace}</span>
									</button>
									<button
										type="button"
										data-testid="workspace-none-option"
										aria-current={noFolderActive ? "true" : undefined}
										className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors"
										style={{
											fontSize: "var(--dsh-ui-font-sm)",
											background: noFolderActive ? "var(--dsw-active)" : "transparent",
											color: "var(--dsw-label-primary)",
										}}
										onMouseEnter={(e) => {
											if (!noFolderActive) e.currentTarget.style.background = "var(--dsw-hover)";
										}}
										onMouseLeave={(e) => {
											if (!noFolderActive) e.currentTarget.style.background = "transparent";
										}}
										onClick={() => {
											setCwd(NO_WORKSPACE_CWD);
											setWsMenu(false);
										}}
									>
										<IconCloseOutline14 size={13} style={{ flex: "none", color: "var(--dsw-label-tertiary)" }} />
										<span className="min-w-0 flex-1 truncate">{t.workWithoutFolder}</span>
										{noFolderActive && <IconCheckOutline14 size={13} style={{ flex: "none", color: "var(--dsw-label-primary)" }} />}
									</button>
								</div>
							</div>
						)}
					</div>
				</div>

				{/* 输入卡 */}
				<DraftChatInput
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
					// Hero 的附件占位，避免 @ 引用和图片盖住上方工作区选择器
					attachmentLayout="flow"
					// 新会话也能 @ 引用：候选来自上面选中的工作区（无文件夹模式不列目录）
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
			</div>
		</div>
	);
}
