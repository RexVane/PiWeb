"use client";

import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
	IconChevronLeft14,
	IconCloseOutline14,
	IconDownloadOutline16,
	IconFolderOpenOutline16,
	IconGitOutline16,
	IconOverviewOutline16,
	IconPanelRightOutline16,
	IconPlusOutline16,
	IconTerminalOutline16,
} from "@/components/icons";
import { useExitTransition } from "@/hooks/useExitTransition";
import { useI18n } from "@/i18n";
import { useBoardT } from "@/i18n-board";
import { terminalTabLabel, type TerminalInfo } from "@/lib/terminal-types";
import { ToolbarMenu, type ToolbarGroup } from "@/components/ToolbarMenu";
import { IconArtifacts } from "./IconArtifacts";
import {
	nextSectionAfterClosingTab,
	type DrawerHomeTool,
	type DrawerSectionValue,
	type DrawerTabId,
	type TerminalTabMeta,
} from "./drawer-tabs";
import css from "./Drawer.module.css";

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** `+` 弹出菜单 ONLY 包含 4 个右栏工具（不含文件 / 看板），按固定顺序展示带快捷键角标。 */
const ADD_TOOL_ORDER: readonly DrawerHomeTool[] = ["terminal", "git", "artifacts", "import"];
const ADD_TOOL_SHORTCUTS: Record<DrawerHomeTool, string> = {
	terminal: "T",
	git: "G",
	artifacts: "A",
	import: "I",
};
const ADD_MENU_WIDTH = 216;
const ADD_MENU_GAP = 6;
const ADD_MENU_EDGE = 8;

/**
 * 计算把选中标签（含其右侧 ×）滚进标签条可见区域所需的 scrollLeft 增量：
 * - 返回 0 表示整项已完全可见，不改滚动位置（不打断用户手动滚动）；
 * - 负值向左滚，正值向右滚；左右各留 `edge` 像素呼吸边距。
 * 只作用于标签条自身的横向滚动，不触碰页面滚动与键盘焦点。
 */
export function tabScrollDelta(
	view: { left: number; right: number },
	item: { left: number; right: number },
	edge = 4,
): number {
	if (view.right - view.left <= 0 || item.right - item.left <= 0) return 0;
	const minLeft = view.left + edge;
	const maxRight = view.right - edge;
	if (item.left < minLeft) return -(minLeft - item.left);
	if (item.right > maxRight) return item.right - maxRight;
	return 0;
}

export interface DrawerTabsProps {
	/** 关联的 tabpanel 容器 id。 */
	panelId: string;
	/** 已打开的工具标签（按打开顺序，无重复）。 */
	tabs: readonly DrawerTabId[];
	/** 当前激活视图：home 或某个工具标签。 */
	section: DrawerSectionValue;
	/** 终端标签的真实标题与运行圆点。 */
	terminalMeta: TerminalTabMeta;
	terminals?: readonly TerminalInfo[];
	onSelectTerminal?: (id: string) => void;
	maximized?: boolean;
	onToggleMaximize?: () => void;
	onSelect: (id: DrawerTabId) => void;
	onCloseTab: (id: DrawerTabId) => void;
	/** 选择 `终端` 时优先创建/打开新终端；未提供时回落为 onSelect("terminal")。 */
	onNewTerminal?: () => void;
	/** 回到工具卡片首页（不清空已有标签）。 */
	onGoHome: () => void;
	/** 收起整个右侧面板。 */
	onCollapse: () => void;
}

/**
 * 右侧面板顶部动态标签条：
 * - 只在打开过工具后出现对应标签。
 * - 终端标签优先显示真实终端标题，运行中时带绿色小圆点；
 * - 每项带 ×（未选中悬浮/聚焦显现，选中常显），末尾 ＋ 打开添加工具弹出菜单（仅 4 个右栏工具），最右为收起面板；
 * - 键盘：←/→/Home/End 切换并聚焦，Delete/Backspace 关闭当前标签；标签过多或标题过长时横向滚动 + 省略。
 */
export const DrawerTabs = memo(function DrawerTabs({
	panelId,
	tabs,
	section,
	terminalMeta,
	terminals = [],
	onSelectTerminal,
	maximized = false,
	onToggleMaximize,
	onSelect,
	onCloseTab,
	onNewTerminal,
	onGoHome,
	onCollapse,
}: DrawerTabsProps) {
	const { t } = useBoardT();
	const { t: i18nT } = useI18n();
	const tabRefs = useRef<Partial<Record<DrawerTabId, HTMLButtonElement | null>>>({});
	const itemRefs = useRef<Partial<Record<DrawerTabId, HTMLDivElement | null>>>({});
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const addBtnRef = useRef<HTMLButtonElement | null>(null);
	const addMenuRef = useRef<HTMLDivElement | null>(null);
	const addMenuFocusLastRef = useRef(false);
	const addMenuId = useId();
	const [addMenuOpen, setAddMenuOpen] = useState(false);
	const addMenuPresent = useExitTransition(addMenuOpen);
	const [addMenuPosition, setAddMenuPosition] = useState<CSSProperties>({});
	const activeId: DrawerTabId | null = section !== "home" ? section : null;
	const tabsKey = tabs.join("|");

	const closeAddMenu = useCallback((restoreFocus: boolean) => {
		setAddMenuOpen(false);
		if (restoreFocus) addBtnRef.current?.focus({ preventScroll: true });
	}, []);

	// 菜单渲染在 body 的固定定位浮层里，锚定在 ＋ 按钮下方（空间不足时翻到上方），不裁剪于标签条滚动容器。
	useIsoLayoutEffect(() => {
		if (!addMenuOpen) return;
		const anchor = addBtnRef.current;
		const menu = addMenuRef.current;
		if (!anchor || !menu) return;
		const viewport = window.visualViewport;
		const positionMenu = () => {
			const rect = anchor.getBoundingClientRect();
			const offsetX = viewport?.offsetLeft ?? 0;
			const offsetY = viewport?.offsetTop ?? 0;
			const width = viewport?.width ?? window.innerWidth;
			const height = viewport?.height ?? window.innerHeight;
			const menuWidth = Math.min(ADD_MENU_WIDTH, Math.max(0, width - ADD_MENU_EDGE * 2));
			const left = Math.max(offsetX + ADD_MENU_EDGE, Math.min(rect.right - menuWidth, offsetX + width - menuWidth - ADD_MENU_EDGE));
			const spaceBelow = offsetY + height - (rect.bottom + ADD_MENU_GAP) - ADD_MENU_EDGE;
			const spaceAbove = rect.top - ADD_MENU_GAP - ADD_MENU_EDGE - offsetY;
			const menuHeight = menu.offsetHeight;
			const openUp = menuHeight > 0 && spaceBelow < menuHeight && spaceAbove > spaceBelow;
			setAddMenuPosition(openUp
				? {
					left,
					bottom: Math.max(ADD_MENU_EDGE, offsetY + height - rect.top + ADD_MENU_GAP),
					width: menuWidth,
					transformOrigin: "right bottom",
				}
				: {
					left,
					top: rect.bottom + ADD_MENU_GAP,
					width: menuWidth,
					maxHeight: Math.max(0, spaceBelow),
					transformOrigin: "right top",
				});
		};
		positionMenu();
		const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
		const initial = addMenuFocusLastRef.current ? items[items.length - 1] : items[0];
		initial?.focus({ preventScroll: true });
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(positionMenu);
		observer?.observe(anchor);
		window.addEventListener("resize", positionMenu);
		viewport?.addEventListener("resize", positionMenu);
		viewport?.addEventListener("scroll", positionMenu);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", positionMenu);
			viewport?.removeEventListener("resize", positionMenu);
			viewport?.removeEventListener("scroll", positionMenu);
		};
	}, [addMenuOpen]);

	// 点击外部或焦点移出菜单时收起。
	useEffect(() => {
		if (!addMenuOpen) return;
		const handleOutside = (event: Event) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (addBtnRef.current?.contains(target) || addMenuRef.current?.contains(target)) return;
			setAddMenuOpen(false);
		};
		document.addEventListener("pointerdown", handleOutside, true);
		document.addEventListener("mousedown", handleOutside, true);
		document.addEventListener("focusin", handleOutside);
		return () => {
			document.removeEventListener("pointerdown", handleOutside, true);
			document.removeEventListener("mousedown", handleOutside, true);
			document.removeEventListener("focusin", handleOutside);
		};
	}, [addMenuOpen]);

	// 选中的标签（连同 ×）在打开 / 键盘选择 / 切换 / 关闭后自动进入标签条可见区域。
	// 只调整标签条自身的 scrollLeft（不调用 scrollIntoView、不移动焦点、不滚动页面）；
	// 仅在选中项或标签集合变化时触发，用户手动横向滚动时不会被无关重渲染拉回。
	useIsoLayoutEffect(() => {
		if (!activeId) return;
		const container = scrollRef.current;
		const item = itemRefs.current[activeId];
		if (!container || !item) return;
		const view = container.getBoundingClientRect();
		const rect = item.getBoundingClientRect();
		if (view.width <= 0 || rect.width <= 0) return;
		const delta = tabScrollDelta(view, rect);
		if (delta !== 0) container.scrollLeft = Math.max(0, container.scrollLeft + delta);
	}, [activeId, tabsKey]);

	const labelOf = (id: DrawerTabId): string => {
		switch (id) {
			case "project":
				return t("drawerTabProject");
			case "board":
				return t("boardTitle");
			case "import":
				return t("drawerTabImport");
			case "terminal":
				return terminalMeta.label || t("drawerTabTerminal");
			case "git":
				return t("drawerTabGit");
			case "artifacts":
				return t("sectionArtifacts");
		}
	};

	const iconOf = (id: DrawerTabId): ReactNode => {
		switch (id) {
			case "project":
				return <IconFolderOpenOutline16 size={19} />;
			case "board":
				return <IconOverviewOutline16 size={19} />;
			case "import":
				return <IconDownloadOutline16 size={19} />;
			case "terminal":
				return <IconTerminalOutline16 size={19} />;
			case "git":
				return <IconGitOutline16 size={19} />;
			case "artifacts":
				return <IconArtifacts size={19} />;
		}
	};

	// 一个终端工具标签可能承载多个终端，展开成可直接切换的独立条目，不能再把容器算一次。
	const terminalGroup: ToolbarGroup = { label: t("sectionTerminals"), items: [] };
	const toolGroup: ToolbarGroup = { label: t("drawerTools"), items: [] };
	for (const id of tabs) {
		if (id === "terminal" && terminals.length && onSelectTerminal) {
			terminalGroup.items = terminals.map((term, index) => ({
				id: `terminal-${term.id}`,
				label: terminalTabLabel(terminals, index, t("drawerTabTerminal")),
				icon: (
					<span className={css.terminalIcon} data-state={term.state} data-error={Boolean(term.exitCode)}>
						<IconTerminalOutline16 />
					</span>
				),
				checked: activeId === id && terminalMeta.terminalId === term.id,
				onSelect: () => onSelectTerminal(term.id),
			}));
		} else {
			toolGroup.items.push({
				id, label: labelOf(id), icon: iconOf(id), checked: activeId === id, onSelect: () => onSelect(id),
			});
		}
	}
	const count = terminalGroup.items.length + toolGroup.items.length;
	const countLabel = t("drawerTabCount", { n: count });
	const sizeLabel = t(maximized ? "drawerRestore" : "drawerMaximize");

	const handleTabKeyDown = (id: DrawerTabId, index: number, event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		const count = tabs.length;
		if (count === 0) return;
		let nextIndex: number | null = null;
		if (event.key === "ArrowRight") nextIndex = (index + 1) % count;
		else if (event.key === "ArrowLeft") nextIndex = (index - 1 + count) % count;
		else if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = count - 1;
		else if (event.key === "Delete" || event.key === "Backspace") {
			event.preventDefault();
			const nextSection = nextSectionAfterClosingTab(tabs, id, section);
			onCloseTab(id);
			setTimeout(() => {
				if (nextSection === "home") addBtnRef.current?.focus({ preventScroll: true });
				else tabRefs.current[nextSection]?.focus({ preventScroll: true });
			}, 0);
			return;
		} else {
			return;
		}
		if (nextIndex === null) return;
		event.preventDefault();
		const nextId = tabs[nextIndex];
		if (!nextId) return;
		onSelect(nextId);
		tabRefs.current[nextId]?.focus({ preventScroll: true });
	};

	// `+` 菜单只列出 4 个右栏工具，标签固定用工具名（不随真实终端标题变化）。
	const addToolLabelOf = (id: DrawerHomeTool): string => {
		switch (id) {
			case "terminal":
				return t("drawerTabTerminal");
			case "git":
				return t("drawerTabGit");
			case "artifacts":
				return t("sectionArtifacts");
			case "import":
				return t("drawerTabImport");
		}
	};

	const handleAddToolPick = (id: DrawerHomeTool) => {
		closeAddMenu(true);
		onSelect(id);
		if (id === "terminal" && onNewTerminal) onNewTerminal();
	};

	const handleAddButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			addMenuFocusLastRef.current = event.key === "ArrowUp";
			setAddMenuOpen(true);
			return;
		}
		if ((event.key === "Enter" || event.key === " ") && !addMenuOpen) {
			// 显式打开，保证脚本派发 keydown 时也走与真实按钮一致的路径。
			event.preventDefault();
			addMenuFocusLastRef.current = false;
			setAddMenuOpen(true);
			return;
		}
		if (event.key === "Escape" && addMenuOpen) {
			event.preventDefault();
			closeAddMenu(true);
		}
	};

	const handleAddMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Tab") {
			closeAddMenu(false);
			return;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeAddMenu(true);
			return;
		}
		if (event.key === "Enter" || event.key === " ") {
			const focused = document.activeElement as HTMLElement | null;
			if (focused?.getAttribute("role") === "menuitem" && event.currentTarget.contains(focused)) {
				event.preventDefault();
				event.stopPropagation();
				focused.click();
			}
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
		event.preventDefault();
		event.stopPropagation();
		const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
		if (items.length === 0) return;
		const current = items.indexOf(document.activeElement as HTMLButtonElement);
		const next = event.key === "Home"
			? 0
			: event.key === "End"
				? items.length - 1
				: current < 0
					? (event.key === "ArrowDown" ? 0 : items.length - 1)
					: (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
		items[next]?.focus();
	};

	return (
		<div className={css.strip} data-testid="drawer-strip">
			{section !== "home" && (
				<button
					type="button"
					className={css.backBtn}
					data-testid="drawer-back-home"
					title={t("drawerBackHome")}
					aria-label={t("drawerBackHome")}
					onClick={onGoHome}
				>
					<IconChevronLeft14 size={19} aria-hidden="true" />
				</button>
			)}
			<div ref={scrollRef} className={css.tabsScroll} role="tablist" aria-label={t("drawerTabsLabel")} data-testid="drawer-tablist">
				{tabs.map((id, index) => {
					const active = section === id;
					const label = labelOf(id);
					const closeLabel = t("drawerCloseTab", { name: label });
					return (
						<div
							key={id}
							ref={(element) => {
								itemRefs.current[id] = element;
							}}
							className={css.tabItem}
							data-active={active ? "true" : "false"}
							data-testid={`drawer-tab-item-${id}`}
						>
							<button
								ref={(element) => {
									tabRefs.current[id] = element;
								}}
								type="button"
								role="tab"
								aria-selected={active}
								aria-controls={panelId}
								tabIndex={active ? 0 : -1}
								className={css.tabMain}
								data-testid={`drawer-tab-${id}`}
								title={label}
								onClick={() => onSelect(id)}
								onKeyDown={(event) => handleTabKeyDown(id, index, event)}
							>
								<span className={css.tabIcon} aria-hidden="true">
									{iconOf(id)}
								</span>
								<span className={css.tabLabel}>{label}</span>
								{id === "terminal" && terminalMeta.running && (
									<span className={css.tabDot} data-testid="drawer-tab-terminal-dot" aria-hidden="true" />
								)}
							</button>
							<button
								type="button"
								className={css.tabClose}
								data-testid={`drawer-tab-close-${id}`}
								tabIndex={active ? 0 : -1}
								aria-label={closeLabel}
								title={closeLabel}
								onClick={(event) => {
									event.stopPropagation();
									onCloseTab(id);
								}}
							>
								<IconCloseOutline14 size={13} aria-hidden="true" />
							</button>
						</div>
					);
				})}
			</div>
			<button
				ref={addBtnRef}
				type="button"
				className={css.stripAction}
				data-testid="drawer-add-tool"
				data-active={addMenuOpen || section === "home" ? "true" : "false"}
				aria-haspopup="menu"
				aria-expanded={addMenuOpen}
				aria-controls={addMenuPresent ? addMenuId : undefined}
				aria-label={i18nT.drawerAddToolLabel}
				title={i18nT.drawerAddToolLabel}
				onClick={() => {
					addMenuFocusLastRef.current = false;
					setAddMenuOpen((open) => !open);
				}}
				onKeyDown={handleAddButtonKeyDown}
			>
				<IconPlusOutline16 size={19} aria-hidden="true" />
			</button>
			{addMenuPresent && typeof document !== "undefined" && createPortal(
				<div
					ref={addMenuRef}
					id={addMenuId}
					role="menu"
					aria-label={i18nT.drawerAddToolLabel}
					data-testid="drawer-add-tool-menu"
					data-open={addMenuOpen}
					aria-hidden={!addMenuOpen || undefined}
					inert={!addMenuOpen || undefined}
					className={`${css.addMenu} pw-popup-motion`}
					style={addMenuPosition}
					onKeyDown={handleAddMenuKeyDown}
				>
					{ADD_TOOL_ORDER.map((id) => {
						const label = addToolLabelOf(id);
						const shortcut = ADD_TOOL_SHORTCUTS[id];
						return (
							<button
								key={id}
								type="button"
								role="menuitem"
								tabIndex={-1}
								className={css.addMenuItem}
								data-testid={`drawer-add-tool-${id}`}
								title={label}
								onClick={() => handleAddToolPick(id)}
							>
								<span className={css.addMenuIcon} aria-hidden="true">{iconOf(id)}</span>
								<span className={css.addMenuLabel}>{label}</span>
								<span className={css.addMenuKey} aria-hidden="true">{shortcut}</span>
							</button>
						);
					})}
				</div>,
				document.body,
			)}
			{count > 0 && (
				<ToolbarMenu
					key={panelId}
					testId="drawer-tabs-menu"
					className={css.tabCount}
					label={countLabel}
					trigger={count}
					heading={<div className={css.countHeading}>{countLabel}</div>}
					align="end"
					width={284}
					groups={[terminalGroup, toolGroup]}
				/>
			)}
			{onToggleMaximize && (
				<button
					type="button"
					className={css.stripAction}
					data-testid="drawer-maximize"
					aria-label={sizeLabel}
					aria-pressed={maximized}
					title={sizeLabel}
					onClick={onToggleMaximize}
				>
					<svg width="19" height="19" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
						<path d={maximized
							? "M10.5 3v4.5H15m-4.5 0L15.5 2.5M7.5 15v-4.5H3m4.5 0L2.5 15.5"
							: "M11 2.5h4.5V7m0-4.5-5 5M7 15.5H2.5V11m0 4.5 5-5"} />
					</svg>
				</button>
			)}
			<button
				type="button"
				className={css.stripAction}
				data-testid="drawer-collapse-btn"
				aria-label={t("drawerCollapsePanel")}
				title={t("drawerCollapsePanel")}
				onClick={onCollapse}
			>
				<IconPanelRightOutline16 size={19} aria-hidden="true" />
			</button>
		</div>
	);
});
