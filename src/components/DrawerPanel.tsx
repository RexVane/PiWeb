"use client";

import { memo, useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";

/**
 * 右侧抽屉：顶部动态标签条 + 工具卡片首页（home）+ 各工具面板。
 *
 * - home 展示终端 T / Git G / 产物 A / 导入会话 I，首次打开不挂载终端。
 * - 点卡片或顶栏直达按钮（文件 project / 看板 board）会把对应工具插入动态标签（不重复），
 *   已有标签点击切回；× 可关当前或非活动标签，关最后一页回到 home；＋ 回 home 且不清空已有标签；
 * - 文件（project）、导入（import）与 Git（git）面板一旦打开就保持挂载、隐藏时用 visibility + inert 隔离：
 *   保留滚动位置、导入状态与提交/PR 草稿，同时不偷焦点（Git 面板隐藏时 active=false 暂停读取）；
 *   看板与终端面板只在激活时挂载（避免隐藏时轮询/心跳/xterm 开销），
 *   终端 PTY 由 terminal-client 管理，切走只断开视图不会 kill 终端；
 * - 已打开标签列表按当前 sessionPath（无会话时退回 cwd）隔离并持久化，右栏收起重开或切轨迹再切回都能恢复；
 * - 活动视图（section）与切换回调（onSectionChange）仍由外层（AppShell）持有；
 * - AppShell 可传入 gitCommand（来自 piweb:open-drawer-section 的切页 / 定位指令）直达 Git 子页。
 */
import { BoardPanel } from "@/components/board/BoardPanel";
import { ArtifactsPanel } from "@/components/drawer/ArtifactsPanel";
import { DrawerHome } from "@/components/drawer/DrawerHome";
import { DrawerTabs } from "@/components/drawer/DrawerTabs";
import {
	DRAWER_TABS_STORAGE_KEY,
	addDrawerTab,
	drawerTabScopeKey,
	isDrawerTabId,
	nextSectionAfterClosingTab,
	normalizeDrawerTabs,
	parseDrawerTabStore,
	readScopeTabsFromStore,
	removeDrawerTab,
	terminalTabMeta,
	writeScopeTabs,
	type DrawerSectionValue,
	type DrawerTabId,
} from "@/components/drawer/drawer-tabs";
import { IconCloseOutline14 } from "@/components/icons";
import { GitWorkbench, type GitWorkbenchCommand } from "@/components/git-workbench";
import { ProjectPanel } from "@/components/ProjectPanel";
import { SessionImportSection } from "@/components/SessionImportSection";
import { TerminalPanel } from "@/components/TerminalPanel";
import type { GrowthApi } from "@/hooks/useGrowth";
import { useI18n } from "@/i18n";
import { useBoardT } from "@/i18n-board";
import { safeLocalStorage } from "@/lib/browser-storage";
import type { BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import type { TreeNode } from "@/lib/growth-tree";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import { isTerminalOngoing } from "@/lib/session-island";
import { refreshTerminalState, retainTerminalStream, terminalsForScope, useTerminalStore } from "@/lib/terminal-client";
import { normalizeTerminalScopeKey, type TerminalPlacement } from "@/lib/terminal-types";
import type { WebMessage, WebSnapshot } from "@/lib/types";
import css from "@/components/drawer/Drawer.module.css";

/** 右侧抽屉视图包括工具卡片首页和各工具标签。 */
export type DrawerSection = DrawerSectionValue;

const EMPTY_BOARD_MESSAGES: WebMessage[] = [];
const EMPTY_BOARD_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_TABS: DrawerTabId[] = [];
const EMPTY_MOUNTED: Partial<Record<DrawerTabId, boolean>> = {};
const EMPTY_WORKSPACES: string[] = [];
/** 终端标签绿色圆点的低频刷新间隔（仅 home / 文件 / 导入视图下运行）。 */
const TERMINAL_TAB_POLL_MS = 3000;

function readStoredTabs(scopeKey: string): DrawerTabId[] {
	if (!scopeKey) return [];
	try {
		const store = parseDrawerTabStore(safeLocalStorage.getItem(DRAWER_TABS_STORAGE_KEY));
		return readScopeTabsFromStore(store, scopeKey);
	} catch {
		return [];
	}
}

function persistStoredTabs(scopeKey: string, tabs: readonly DrawerTabId[]): void {
	if (!scopeKey) return;
	try {
		const store = parseDrawerTabStore(safeLocalStorage.getItem(DRAWER_TABS_STORAGE_KEY));
		safeLocalStorage.setItem(DRAWER_TABS_STORAGE_KEY, JSON.stringify(writeScopeTabs(store, scopeKey, tabs)));
	} catch {
		/* ignore storage quota / access errors */
	}
}

export const DrawerPanel = memo(function DrawerPanel({
	cwd,
	sessionPath = "",
	section,
	onSectionChange,
	onClose,
	maximized,
	onToggleMaximize,
	growth,
	fileHistoryOpen,
	onFileHistoryChange,
	workspaceName,
	hasSession,
	running,
	onOpenFileNode,
	onReference,
	onOpenEditor,
	onJumpToChat,
	onError,
	messages,
	tools,
	contextUsage,
	contextModel,
	contextSource,
	gitRefreshKey,
	attentionDialogs,
	onOpenGitDiff,
	onOpenFile,
	onFocusAttention,
	onOpenTerminal,
	onOpenGitPane,
	knownCwds = EMPTY_WORKSPACES,
	onOpenArtifact,
	boardPlacement,
	terminalPlacement = "side",
	onTerminalPlacementChange,
	onOpenDetachedTerminal,
	gitCommand = null,
}: {
	cwd: string;
	/** 当前会话文件路径（新会话 Hero 阶段为空字符串） */
	sessionPath?: string;
	/** 当前视图（由 AppShell 持有：轨迹详情关掉后要回到这个视图） */
	section: DrawerSection;
	onSectionChange: (section: DrawerSection) => void;
	onClose: () => void;
	maximized?: boolean;
	onToggleMaximize?: () => void;
	/** 项目入口用的生长视图状态(AppShell 里 useGrowth 不随抽屉卸载) */
	growth: GrowthApi;
	fileHistoryOpen?: boolean;
	onFileHistoryChange?: (open: boolean) => void;
	workspaceName: string;
	hasSession: boolean;
	/** 本会话正在运行:时间轴末尾显示「本轮进行中」 */
	running?: boolean;
	/** 项目树打开文件(打开居中查看器) */
	onOpenFileNode: (node: TreeNode) => void;
	/** 项目树的「引用到输入框」 */
	onReference?: (path: string) => void;
	/** 项目树的「在本机编辑器打开」(相对仓库根的路径) */
	onOpenEditor?: (path: string) => void;
	/** 跳到对话里这一轮的提问(用户消息 entryId) */
	onJumpToChat?: (messageId: string) => void;
	onError: (message: string) => void;
	/** 看板入口可选数据：不传时 BoardPanel 内部走只读兜底拉取 */
	messages?: WebMessage[];
	tools?: Record<string, OverviewToolSnapshot>;
	contextUsage?: WebSnapshot["contextUsage"];
	contextModel?: { provider: string; id: string } | null;
	contextSource?: BoardPanelProps["contextSource"];
	gitRefreshKey?: string | number;
	attentionDialogs?: BoardPanelProps["attentionDialogs"];
	onOpenGitDiff?: BoardPanelProps["onOpenGitDiff"];
	/** 看板产物（会话写入文件）打开回调；不传时仅 Git 改动文件可点开 diff */
	onOpenFile?: BoardPanelProps["onOpenFile"];
	/** 看板待答确认点击定位；不传时回落为关闭抽屉（露出待答对话框 / 对话输入区） */
	onFocusAttention?: BoardPanelProps["onFocusAttention"];
	/** 看板终端行点击选中终端；不传时回落为切到抽屉的终端标签 */
	onOpenTerminal?: BoardPanelProps["onOpenTerminal"];
	/** 看板项目 / Git 跳转；不传时回落为切到抽屉的 Git 标签 */
	onOpenGitPane?: BoardPanelProps["onOpenGitPane"];
	knownCwds?: readonly string[];
	onOpenArtifact?: (cwd: string, path: string, tree?: string) => void;
	boardPlacement?: BoardPanelProps["placement"];
	/** 终端三态停靠位置与切换回调（桌面端支持 side / bottom / floating）。 */
	terminalPlacement?: TerminalPlacement;
	onTerminalPlacementChange?: (next: TerminalPlacement) => void;
	/** 当终端处于底部或悬浮窗时，从 `+` 菜单直接唤醒独立终端容器。 */
	onOpenDetachedTerminal?: () => void;
	/** 来自 AppShell（piweb:open-drawer-section）的 Git 切页 / 定位指令 */
	gitCommand?: GitWorkbenchCommand | null;
}) {
	const { t } = useI18n();
	const { t: bt } = useBoardT();
	const panelId = useId();
	const scopeKey = drawerTabScopeKey(sessionPath, cwd);
	// 运行期兜底：未知 section（例如旧版持久化的历史值）按 home 处理，避免渲染出空面板
	const activeTool: DrawerTabId | null = isDrawerTabId(section) ? section : null;
	const safeSection: DrawerSectionValue = activeTool ?? "home";

	// ---------- 动态标签页（按作用域隔离 + 持久化） ----------
	const [tabState, setTabState] = useState<{ scopeKey: string; tabs: DrawerTabId[] }>({ scopeKey: "", tabs: [] });
	const tabs = useMemo(() => {
		if (tabState.scopeKey !== scopeKey) return EMPTY_TABS;
		// 看板回到聊天区后，旧的停靠标签不应再抢占工具栏位置。
		return boardPlacement === "floating" ? removeDrawerTab(tabState.tabs, "board") : tabState.tabs;
	}, [tabState, scopeKey, boardPlacement]);

	// 挂载 / 作用域切换：从持久化恢复该作用域的已打开标签。
	// 首屏（含 SSR 与首次 hydration）保持空列表，挂载后再加载，避免服务端与客户端首屏不一致。
	useEffect(() => {
		setTabState({ scopeKey, tabs: readStoredTabs(scopeKey) });
	}, [scopeKey]);

	// 标签变化时持久化当前作用域（空列表会移除该作用域条目，避免残留）。
	useEffect(() => {
		if (tabState.scopeKey !== scopeKey) return;
		persistStoredTabs(scopeKey, tabState.tabs);
	}, [tabState, scopeKey]);

	const updateTabs = useCallback(
		(updater: (current: DrawerTabId[]) => DrawerTabId[]) => {
			setTabState((prev) => {
				const base = prev.scopeKey === scopeKey ? prev.tabs : readStoredTabs(scopeKey);
				const next = normalizeDrawerTabs(updater(base));
				if (next.length === base.length && next.every((id, index) => id === base[index])) {
					return prev.scopeKey === scopeKey ? prev : { scopeKey, tabs: base };
				}
				return { scopeKey, tabs: next };
			});
		},
		[scopeKey],
	);

	// 顶栏直达（文件 / 看板）或卡片 / 标签切换：把当前工具插入标签列表（已存在则原样保留，不重复）
	useEffect(() => {
		if (!activeTool) return;
		updateTabs((current) => addDrawerTab(current, activeTool));
	}, [activeTool, updateTabs]);

	const handleSelectTab = useCallback(
		(id: DrawerTabId) => {
			onSectionChange(id);
		},
		[onSectionChange],
	);

	const handleGoHome = useCallback(() => {
		onSectionChange("home");
	}, [onSectionChange]);

	const handleCloseTab = useCallback(
		(id: DrawerTabId) => {
			const nextSection = nextSectionAfterClosingTab(tabs, id, safeSection);
			updateTabs((current) => removeDrawerTab(current, id));
			if (nextSection !== safeSection) onSectionChange(nextSection);
		},
		[onSectionChange, safeSection, tabs, updateTabs],
	);

	// 看板「收起看板」按钮在停靠模式下派发该事件，由抽屉关闭自身。
	useEffect(() => {
		if (typeof window === "undefined") return;
		const handleCloseRequested = () => onClose();
		window.addEventListener("piweb:board-close-requested", handleCloseRequested);
		return () => window.removeEventListener("piweb:board-close-requested", handleCloseRequested);
	}, [onClose]);

	// ---------- 终端标签的真实标题 / 运行圆点（按当前作用域隔离，不泄露其他 scope 数据） ----------
	const terminalState = useTerminalStore();
	const terminalScopeKey = normalizeTerminalScopeKey(sessionPath, cwd);
	const scopeTerminals = useMemo(
		() => (terminalScopeKey ? terminalsForScope(terminalState, terminalScopeKey) : []),
		[terminalState, terminalScopeKey],
	);
	const terminalMeta = useMemo(
		() => terminalTabMeta(scopeTerminals, terminalState.activeIdByScope[terminalScopeKey], bt("drawerTabTerminal")),
		[scopeTerminals, terminalState.activeIdByScope, terminalScopeKey, bt],
	);

	useEffect(() => {
		if (typeof EventSource === "undefined") return;
		return retainTerminalStream(terminalScopeKey);
	}, [terminalScopeKey]);

	useEffect(() => {
		if (!terminalScopeKey) return;
		void refreshTerminalState({ sessionPath, cwd, scopeKey: terminalScopeKey }).catch(() => {});
	}, [terminalScopeKey, sessionPath, cwd]);

	const hasOngoingTerminal = scopeTerminals.some(isTerminalOngoing);
	// 仅 home / 文件 / 导入视图下为终端标签圆点做低频刷新：
	// 看板视图由 BoardPanel 自己轮询、终端视图由 TerminalPanel 的流与心跳维护，避免重复轮询。
	useEffect(() => {
		if (!terminalScopeKey || !hasOngoingTerminal) return;
		if (safeSection === "board" || safeSection === "terminal" || safeSection === "git") return;
		const timer = setInterval(() => {
			if (typeof document !== "undefined" && document.hidden) return;
			void refreshTerminalState({ sessionPath, cwd, scopeKey: terminalScopeKey }).catch(() => {});
		}, TERMINAL_TAB_POLL_MS);
		return () => clearInterval(timer);
	}, [terminalScopeKey, sessionPath, cwd, hasOngoingTerminal, safeSection]);

	// ---------- home 视图的工具快捷键（避开输入框 / IME / 修饰键） ----------
	useEffect(() => {
		if (safeSection !== "home" || typeof document === "undefined") return;
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
			if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
			const target = event.target;
			if (target instanceof HTMLElement) {
				const tag = target.tagName;
				if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable || target.closest('[role="menu"]')) return;
			}
			const key = event.key.toLowerCase();
			if (key === "t") {
				event.preventDefault();
				onSectionChange("terminal");
			} else if (key === "g") {
				event.preventDefault();
				onSectionChange("git");
			} else if (key === "a") {
				event.preventDefault();
				onSectionChange("artifacts");
			} else if (key === "i") {
				event.preventDefault();
				onSectionChange("import");
			}
		};
		document.addEventListener("keydown", handleKeyDown);
		return () => document.removeEventListener("keydown", handleKeyDown);
	}, [safeSection, onSectionChange]);

	// ---------- 面板挂载策略 ----------
	// 文件 / 导入 / Git：首次打开后保持挂载（隐藏槽用 visibility + inert），保留滚动位置、导入状态与草稿；
	// 看板 / 终端：只在激活时挂载（终端 PTY 由 terminal-client 持有，切走不 kill）。
	const [mountedState, setMountedState] = useState<{ scopeKey: string; map: Partial<Record<DrawerTabId, boolean>> }>({
		scopeKey: "",
		map: EMPTY_MOUNTED,
	});
	const mounted = mountedState.scopeKey === scopeKey ? mountedState.map : EMPTY_MOUNTED;
	useEffect(() => {
		if (activeTool !== "project" && activeTool !== "import" && activeTool !== "git") return;
		setMountedState((prev) => {
			const base = prev.scopeKey === scopeKey ? prev.map : EMPTY_MOUNTED;
			if (base[activeTool]) return prev;
			return { scopeKey, map: { ...base, [activeTool]: true } };
		});
	}, [activeTool, scopeKey]);

	const shouldRenderPanel = (id: DrawerTabId): boolean => {
		if (activeTool === id) return true;
		if (id === "project" || id === "import" || id === "git") return Boolean(mounted[id]);
		return false;
	};

	const renderSlot = (id: DrawerTabId, content: ReactNode) => {
		if (!shouldRenderPanel(id)) return null;
		const active = activeTool === id;
		return (
			<div
				key={`${scopeKey}:${id}`}
				className={active ? css.slot : `${css.slot} ${css.slotHidden}`}
				data-testid={`drawer-slot-${id}`}
				data-active={active ? "true" : "false"}
				inert={!active}
				aria-hidden={!active}
			>
				{content}
			</div>
		);
	};

	return (
		<div className={css.root} data-testid="drawer-panel" data-section={safeSection} data-scope={scopeKey}>
			<DrawerTabs
				panelId={`${panelId}-content`}
				tabs={tabs}
				section={safeSection}
				terminalMeta={terminalMeta}
				terminals={scopeTerminals}
				onSelectTerminal={onOpenTerminal}
				maximized={maximized}
				onToggleMaximize={onToggleMaximize}
				onSelect={handleSelectTab}
				onCloseTab={handleCloseTab}
				onNewTerminal={terminalPlacement !== "side" ? onOpenDetachedTerminal : undefined}
				onGoHome={handleGoHome}
				onCollapse={onClose}
			/>

			<div id={`${panelId}-content`} className={css.panels} data-testid="drawer-content">
				{safeSection === "home" && (
					<DrawerHome cwd={cwd} workspaceName={workspaceName} gitRefreshKey={gitRefreshKey} onSelect={onSectionChange} />
				)}

				{renderSlot(
					"project",
					<ProjectPanel
						active={activeTool === "project"}
						historyOpen={fileHistoryOpen}
						onHistoryChange={onFileHistoryChange}
						refreshKey={gitRefreshKey}
						growth={growth}
						workspaceName={workspaceName}
						cwd={cwd}
						hasSession={hasSession}
						running={running}
						onOpenFile={onOpenFileNode}
						onReference={onReference}
						onOpenEditor={onOpenEditor}
						onJumpToChat={onJumpToChat}
						onClose={onClose}
						onError={onError}
					/>,
				)}

				{renderSlot(
					"import",
					<>
						<div className="hairline-b flex items-center gap-2 px-4 py-2.5" data-testid="drawer-import-header">
							<span className="min-w-0 flex-1 truncate" style={{ fontSize: 13.5, fontWeight: 600 }}>
								{t.importSessions}
							</span>
							<button type="button" className="icon-btn" style={{ width: 26, height: 26 }} title={t.close} aria-label={t.close} onClick={onClose}>
								<IconCloseOutline14 size={14} />
							</button>
						</div>
						<div className="min-h-0 flex-1">
							<SessionImportSection />
						</div>
					</>,
				)}

				{activeTool === "board" && (
					<div key={`${scopeKey}:board`} className={css.slot} data-testid="drawer-slot-board" data-active="true">
						<BoardPanel
							cwd={cwd}
							workspaceName={workspaceName}
							sessionPath={sessionPath}
							hasSession={hasSession}
							messages={messages ?? EMPTY_BOARD_MESSAGES}
							tools={tools ?? EMPTY_BOARD_TOOLS}
							attentionDialogs={attentionDialogs}
							contextUsage={contextUsage}
							contextModel={contextModel}
							contextSource={contextSource}
							gitRefreshKey={gitRefreshKey}
							active
							placement="side"
							onOpenFile={onOpenFile}
							onOpenGitDiff={onOpenGitDiff}
							onFocusAttention={onFocusAttention ?? onClose}
							onOpenTerminal={onOpenTerminal ?? (() => onSectionChange("terminal"))}
							onOpenDrawerSection={(next) => onSectionChange(next)}
							onOpenGitPane={onOpenGitPane ?? (() => onSectionChange("git"))}
						/>
					</div>
				)}

				{renderSlot(
					"git",
					<div className={css.gitPanel} data-testid="drawer-git-panel">
						<GitWorkbench
							cwd={cwd}
							active={activeTool === "git"}
							gitRefreshKey={gitRefreshKey}
							command={gitCommand}
							onOpenGitDiff={onOpenGitDiff}
						/>
					</div>,
				)}

				{activeTool === "artifacts" && renderSlot("artifacts",
					<ArtifactsPanel
						cwd={cwd}
						sessionPath={sessionPath}
						knownCwds={knownCwds}
						rounds={growth.rounds ?? []}
						messages={messages ?? EMPTY_BOARD_MESSAGES}
						tools={tools ?? EMPTY_BOARD_TOOLS}
						refreshKey={gitRefreshKey}
						onOpenArtifact={onOpenArtifact ?? ((directory, path) => {
							if (directory === cwd) onOpenFile?.(path);
						})}
					/>,
				)}

				{activeTool === "terminal" && (
					<div key={`${scopeKey}:terminal`} className={css.slot} data-testid="drawer-slot-terminal" data-active="true">
						{terminalPlacement === "side" ? (
							<TerminalPanel
								cwd={cwd}
								sessionPath={sessionPath}
								placement="side"
								onPlacementChange={onTerminalPlacementChange}
								onClose={onClose}
								onError={onError}
							/>
						) : (
							<div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center" data-testid="terminal-detached-notice" style={{ color: "var(--dsw-label-caption)", fontSize: "var(--dsh-ui-font-sm)" }}>
								<span>{terminalPlacement === "bottom" ? t.terminalPlacementBottom : t.terminalPlacementFloating}</span>
								<button
									type="button"
									className="pw-chip cursor-pointer px-3 py-1.5"
									style={{ fontSize: 12.5 }}
									onClick={() => onTerminalPlacementChange?.("side")}
								>
									{t.terminalPlacementSide}
								</button>
							</div>
						)}
					</div>
				)}
			</div>
		</div>
	);
});
