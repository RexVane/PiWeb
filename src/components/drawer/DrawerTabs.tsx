"use client";

import { memo, useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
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
import { useBoardT } from "@/i18n-board";
import { nextSectionAfterClosingTab, type DrawerSectionValue, type DrawerTabId, type TerminalTabMeta } from "./drawer-tabs";
import css from "./Drawer.module.css";

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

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
	onSelect: (id: DrawerTabId) => void;
	onCloseTab: (id: DrawerTabId) => void;
	/** 回到工具卡片首页（不清空已有标签）。 */
	onGoHome: () => void;
	/** 收起整个右侧面板。 */
	onCollapse: () => void;
}

/**
 * 右侧面板顶部动态标签条：
 * - 只在打开过工具后出现对应标签（project 文件 / board 看板 / import 导入会话 / terminal 终端 / git Git）；
 * - 终端标签优先显示真实终端标题，运行中时带绿色小圆点；
 * - 每项带 ×（未选中悬浮/聚焦显现，选中常显），末尾 ＋ 回工具卡片首页，最右为收起面板；
 * - 键盘：←/→/Home/End 切换并聚焦，Delete/Backspace 关闭当前标签；标签过多或标题过长时横向滚动 + 省略。
 */
export const DrawerTabs = memo(function DrawerTabs({
	panelId,
	tabs,
	section,
	terminalMeta,
	onSelect,
	onCloseTab,
	onGoHome,
	onCollapse,
}: DrawerTabsProps) {
	const { t } = useBoardT();
	const tabRefs = useRef<Partial<Record<DrawerTabId, HTMLButtonElement | null>>>({});
	const itemRefs = useRef<Partial<Record<DrawerTabId, HTMLDivElement | null>>>({});
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const addBtnRef = useRef<HTMLButtonElement | null>(null);
	const activeId: DrawerTabId | null = section !== "home" ? section : null;
	const tabsKey = tabs.join("|");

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
		}
	};

	const iconOf = (id: DrawerTabId): ReactNode => {
		switch (id) {
			case "project":
				return <IconFolderOpenOutline16 size={13} />;
			case "board":
				return <IconOverviewOutline16 size={13} />;
			case "import":
				return <IconDownloadOutline16 size={13} />;
			case "terminal":
				return <IconTerminalOutline16 size={13} />;
			case "git":
				return <IconGitOutline16 size={13} />;
		}
	};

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
					<IconChevronLeft14 size={14} aria-hidden="true" />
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
								<IconCloseOutline14 size={10} aria-hidden="true" />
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
				data-active={section === "home" ? "true" : "false"}
				aria-label={t("drawerAddTool")}
				title={t("drawerAddTool")}
				onClick={onGoHome}
			>
				<IconPlusOutline16 size={14} aria-hidden="true" />
			</button>
			<button
				type="button"
				className={css.stripAction}
				data-testid="drawer-collapse-btn"
				aria-label={t("drawerCollapsePanel")}
				title={t("drawerCollapsePanel")}
				onClick={onCollapse}
			>
				<IconPanelRightOutline16 size={14} aria-hidden="true" />
			</button>
		</div>
	);
});
