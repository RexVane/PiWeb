"use client";

import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useExitTransition } from "@/hooks/useExitTransition";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronDown14,
	IconCloseOutline14,
	IconSearchOutline16,
} from "@/components/icons";
import type { GitWorkbenchTranslate } from "@/i18n-git-workbench";
import css from "./PrBaseBranchPicker.module.css";

const useWindowLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

interface PickerPosition {
	left: number;
	top: number;
	width: number;
	maxHeight: number;
	placement: "top" | "bottom";
}

export interface PrBaseBranchPickerProps {
	value: string;
	options: readonly string[];
	disabled: boolean;
	t: GitWorkbenchTranslate;
	onChange: (value: string) => void;
}

/**
 * PR 合并目标分支选择器：
 * - 触发按钮沿用 Git 工作台的分支胶囊外观（图标 + 当前分支 + 旋转小箭头）；
 * - 浮层挂到 body，避免被嵌套滚动面板裁切；下方空间不足时向上翻转，窄屏左右夹紧；
 * - 长列表可搜索、可滚动；支持悬浮、方向键 / Home / End / Enter / Esc / Tab、点击外部关闭。
 */
export function PrBaseBranchPicker({ value, options, disabled, t, onChange }: PrBaseBranchPickerProps) {
	const [open, setOpen] = useState(false);
	const present = useExitTransition(open);
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [position, setPosition] = useState<PickerPosition | null>(null);

	const triggerRef = useRef<HTMLButtonElement>(null);
	const popoverRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const listId = useId();

	const hasOptions = options.length > 0;
	const isDisabled = disabled || !hasOptions;
	const selectedLabel = value || t("prBaseEmpty");

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return [...options];
		return options.filter((option) => option.toLowerCase().includes(needle));
	}, [options, query]);

	const safeActiveIndex = filtered.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), filtered.length - 1);

	const closePopover = useCallback((restoreFocus: boolean) => {
		setOpen(false);
		if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
	}, []);

	const openPopover = useCallback(() => {
		if (isDisabled) return;
		setQuery("");
		const initialIndex = Math.max(0, options.findIndex((option) => option === value));
		setActiveIndex(initialIndex);
		setOpen(true);
	}, [isDisabled, options, value]);

	useEffect(() => {
		if (disabled || !hasOptions) setOpen(false);
	}, [disabled, hasOptions]);

	// 浮层定位：挂 body 后按真实尺寸与视口夹紧；滚动、缩放、容器变化时同步重算
	const measure = useCallback(() => {
		const trigger = triggerRef.current;
		const popover = popoverRef.current;
		if (!trigger) return;
		const rect = trigger.getBoundingClientRect();
		const viewport = window.visualViewport;
		const margin = 8;
		const vpLeft = viewport?.offsetLeft ?? 0;
		const vpTop = viewport?.offsetTop ?? 0;
		const vpWidth = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth || 1024);
		const vpHeight = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight || 768);
		const vpRight = vpLeft + vpWidth;
		const vpBottom = vpTop + vpHeight;
		const availableWidth = Math.max(0, vpWidth - margin * 2);
		const desiredWidth = Math.max(240, rect.width, popover?.offsetWidth || 0);
		const width = Math.min(desiredWidth, 320, availableWidth);
		const gap = 6;
		const topLimit = vpTop + margin;
		const bottomLimit = vpBottom - margin;
		const below = Math.max(0, bottomLimit - (rect.bottom + gap));
		const above = Math.max(0, rect.top - gap - topLimit);
		const list = listRef.current;
		const wantedHeight = Math.min(320, list?.scrollHeight ? list.offsetTop + list.scrollHeight + 6 : filtered.length * 32 + 70);
		const placement: "top" | "bottom" = below < wantedHeight && above > below ? "top" : "bottom";
		const maxHeight = Math.max(0, Math.min(Math.max(96, wantedHeight), Math.max(96, placement === "top" ? above : below), vpHeight - margin * 2));
		const renderedHeight = Math.min(wantedHeight, maxHeight);
		const rawTop = placement === "top" ? rect.top - gap - renderedHeight : rect.bottom + gap;
		const top = Math.max(topLimit, Math.min(rawTop, bottomLimit - renderedHeight));
		const left = Math.max(vpLeft + margin, Math.min(rect.left, vpRight - margin - width));
		const next: PickerPosition = { left, top, width, maxHeight: Math.min(maxHeight, bottomLimit - top), placement };
		setPosition((current) =>
			current &&
			current.left === next.left &&
			current.top === next.top &&
			current.width === next.width &&
			current.maxHeight === next.maxHeight &&
			current.placement === next.placement
				? current
				: next,
		);
	}, [filtered.length]);

	const positioned = position !== null;
	useWindowLayoutEffect(() => {
		if (!open) return;
		measure();
	}, [open, measure, filtered.length, positioned]);

	// 挂载时若父级容器/窗口在布局稳定前改变了尺寸，再补测一次
	useEffect(() => {
		if (!open) return;
		const frame = window.requestAnimationFrame(measure);
		return () => window.cancelAnimationFrame(frame);
	}, [open, measure]);

	useEffect(() => {
		if (!open) return;
		const onOutside = (event: Event) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
			closePopover(false);
		};
		const onScroll = (event: Event) => {
			if (event.target instanceof Node && popoverRef.current?.contains(event.target)) return;
			measure();
		};
		const onResize = () => measure();
		document.addEventListener("pointerdown", onOutside);
		document.addEventListener("mousedown", onOutside);
		window.addEventListener("scroll", onScroll, true);
		window.addEventListener("resize", onResize);
		window.visualViewport?.addEventListener("resize", onResize);
		window.visualViewport?.addEventListener("scroll", onResize);
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(onResize);
		if (triggerRef.current) observer?.observe(triggerRef.current);
		if (popoverRef.current) observer?.observe(popoverRef.current);
		return () => {
			document.removeEventListener("pointerdown", onOutside);
			document.removeEventListener("mousedown", onOutside);
			window.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("resize", onResize);
			window.visualViewport?.removeEventListener("resize", onResize);
			window.visualViewport?.removeEventListener("scroll", onResize);
			observer?.disconnect();
		};
	}, [open, closePopover, measure]);

	// 打开后聚焦搜索框（若支持输入），并把当前选中项滚入浮层可视区
	useWindowLayoutEffect(() => {
		if (open && positioned) searchRef.current?.focus({ preventScroll: true });
	}, [open, positioned]);

	useEffect(() => {
		if (!open) return;
		const active = optionRefs.current[safeActiveIndex];
		if (!active) return;
		const menu = listRef.current;
		if (!menu || menu.clientHeight === 0) return;
		const visibleTop = menu.getBoundingClientRect().top + menu.clientTop;
		const visibleBottom = visibleTop + menu.clientHeight;
		const rect = active.getBoundingClientRect();
		if (rect.top < visibleTop) menu.scrollTop += rect.top - visibleTop;
		else if (rect.bottom > visibleBottom) menu.scrollTop += rect.bottom - visibleBottom;
	}, [open, safeActiveIndex, filtered.length, position?.maxHeight]);

	const choose = useCallback(
		(next: string) => {
			if (disabled || !next) return;
			onChange(next);
			closePopover(true);
		},
		[closePopover, disabled, onChange],
	);

	const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
		if (isDisabled || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			event.stopPropagation();
			if (!open) {
				openPopover();
				return;
			}
			if (filtered.length === 0) return;
			const step = event.key === "ArrowDown" ? 1 : -1;
			setActiveIndex((safeActiveIndex + step + filtered.length) % filtered.length);
		} else if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			event.stopPropagation();
			if (open) {
				const next = filtered[safeActiveIndex];
				if (next) choose(next);
			} else {
				openPopover();
			}
		} else if (event.key === "Escape" && open) {
			event.preventDefault();
			event.stopPropagation();
			closePopover(true);
		} else if (event.key === "Tab" && open) {
			closePopover(false);
		}
	};

	const onPopoverKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closePopover(true);
			return;
		}
		if (event.key === "Tab") {
			event.preventDefault();
			closePopover(false);
			const selector = 'a[href], button, input, select, textarea, [tabindex]';
			const focusables = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((element) => {
				if (element === triggerRef.current) return true;
				if (element.tabIndex < 0 || element.matches(":disabled")) return false;
				if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
				return true;
			});
			const index = focusables.indexOf(triggerRef.current!);
			const next = focusables[index + (event.shiftKey ? -1 : 1)];
			(next ?? triggerRef.current)?.focus({ preventScroll: true });
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			event.stopPropagation();
			if (filtered.length === 0) return;
			const step = event.key === "ArrowDown" ? 1 : -1;
			setActiveIndex((safeActiveIndex + step + filtered.length) % filtered.length);
			return;
		}
		if (event.key === "Home" || event.key === "End") {
			if (event.target !== searchRef.current) return;
			event.preventDefault();
			event.stopPropagation();
			if (filtered.length === 0) return;
			setActiveIndex(event.key === "Home" ? 0 : filtered.length - 1);
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			const next = filtered[safeActiveIndex];
			if (next) choose(next);
		}
	};

	const onSearchChange = (next: string) => {
		setQuery(next);
		const needle = next.trim().toLowerCase();
		const nextFiltered = needle ? options.filter((option) => option.toLowerCase().includes(needle)) : options;
		const selectedIndex = nextFiltered.findIndex((option) => option === value);
		setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
	};

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				className={css.trigger}
				data-testid="git-workbench-pr-base"
				data-open={open ? "true" : undefined}
				aria-label={`${t("prBaseAria")}: ${selectedLabel}`}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={open ? listId : undefined}
				title={selectedLabel}
				disabled={isDisabled}
				onClick={() => {
					if (open) closePopover(true);
					else openPopover();
				}}
				onKeyDown={onTriggerKeyDown}
			>
				<IconBranchOutline16 size={13} className={css.triggerIcon} aria-hidden="true" />
				<span className={css.triggerLabel} data-testid="git-workbench-pr-base-label">
					{selectedLabel}
				</span>
				<IconChevronDown14
					size={11}
					className={`${css.chevron} ${open ? css.chevronOpen : ""}`}
					aria-hidden="true"
				/>
			</button>
			{present && typeof document !== "undefined" && createPortal(
				<div
					ref={popoverRef}
					className={css.popover + " pw-popup-motion"}
					data-open={open}
					aria-hidden={!open || undefined}
					inert={!open || undefined}
					data-testid="git-workbench-pr-base-popover"
					data-placement={position?.placement ?? "bottom"}
					data-positioned={position ? "true" : undefined}
					data-dialog-owner={triggerRef.current?.closest<HTMLElement>("[data-dialog-root]")?.dataset.dialogRoot}
					role="dialog"
					aria-label={t("prBaseAria")}
					style={{
						left: position?.left ?? -9999,
						top: position?.top ?? -9999,
						width: position?.width ?? 280,
						maxHeight: position?.maxHeight ?? 320,
						visibility: position ? undefined : "hidden",
					}}
					onKeyDown={onPopoverKeyDown}
				>
					<div className={css.searchRow}>
						<IconSearchOutline16 size={13} className={css.searchIcon} aria-hidden="true" />
						<input
							ref={searchRef}
							type="text"
							className={css.searchInput}
							data-testid="git-workbench-pr-base-search"
							role="combobox"
							aria-label={t("prBaseSearchAria")}
							aria-expanded="true"
							aria-controls={listId}
							aria-autocomplete="list"
							aria-activedescendant={
								safeActiveIndex >= 0 && filtered.length > 0 ? `${listId}-opt-${safeActiveIndex}` : undefined
							}
							placeholder={t("prBaseSearchPlaceholder")}
							value={query}
							onChange={(event) => onSearchChange(event.target.value)}
						/>
						{query.length > 0 && (
							<button
								type="button"
								className={css.searchClear}
								data-testid="git-workbench-pr-base-search-clear"
								aria-label={t("prBaseSearchClear")}
								title={t("prBaseSearchClear")}
								onClick={() => {
									onSearchChange("");
									searchRef.current?.focus({ preventScroll: true });
								}}
							>
								<IconCloseOutline14 size={11} aria-hidden="true" />
							</button>
						)}
					</div>
					<div id={listId} ref={listRef} className={css.list} role="listbox" aria-label={t("prBaseAria")}>
						{filtered.length === 0 ? (
							<div className={css.empty} role="status" data-testid="git-workbench-pr-base-no-match">
								{options.length === 0 ? t("prBaseEmpty") : t("prBaseNoMatch")}
							</div>
						) : (
							filtered.map((option, index) => {
								const selected = option === value;
								const active = index === safeActiveIndex;
								return (
									<button
										key={option}
										id={`${listId}-opt-${index}`}
										ref={(element) => {
											optionRefs.current[index] = element;
										}}
										type="button"
										role="option"
										aria-selected={selected}
										tabIndex={-1}
										className={css.option}
										data-active={active ? "true" : undefined}
										data-selected={selected ? "true" : undefined}
										data-testid={`git-workbench-pr-base-option-${option}`}
										title={option}
										onMouseEnter={() => setActiveIndex(index)}
										onMouseDown={(event) => event.preventDefault()}
										onClick={() => choose(option)}
									>
										<IconBranchOutline16
											size={13}
											className={css.optionIcon}
											data-selected={selected ? "true" : undefined}
											aria-hidden="true"
										/>
										<span className={css.optionLabel}>{option}</span>
										{selected && (
											<IconCheckOutline14
												size={13}
												className={css.optionCheck}
												data-testid="git-workbench-pr-base-check"
												aria-hidden="true"
											/>
										)}
									</button>
								);
							})
						)}
					</div>
				</div>,
				document.body,
			)}
		</>
	);
}
