"use client";

/**
 * 输入框模型菜单（对齐 ZCode）：顶部一行是当前查看的提供方，点开侧边浮层切换提供方 / 管理模型；
 * 中间「模型」一行带搜索，列表只列当前提供方的模型；有搜索词时跨全部提供方匹配并标出所属提供方。
 * 思考档位保持原样：底部一行进入单独一页选择。
 */
import { memo, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { IconCheckOutline14, IconChevronDown14, IconChevronLeft14, IconChevronRight14, IconSearchOutline16 } from "@/components/icons";
import { ProviderBrand } from "@/components/ProviderBrand";
import { useI18n } from "@/i18n";
import { formatCompactModelLabel, formatContextWindowShort } from "@/lib/model-label";
import styles from "./ModelSelector.module.css";

export interface ModelChoice {
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	thinkingLevels?: string[];
	contextWindow: number;
	input?: string[];
}

/** 「管理模型」通过这个窗口事件请求打开设置（AppShell 监听），detail: { section } */
export const OPEN_SETTINGS_EVENT = "piweb:open-settings";

type Candidate = { key: string; model: ModelChoice | null; selected: boolean };
type Group = { provider: string; label: string; models: ModelChoice[] };
const DEFAULT_KEY = "default";
const modelKey = (model: { provider: string; id: string }) => JSON.stringify([model.provider, model.id]);
const byName = (a: ModelChoice, b: ModelChoice) => (a.name || a.id).localeCompare(b.name || b.id);

export const ModelSelector = memo(function ModelSelector({
	model, thinkingLevel, thinkingLevels, models, providerNames, authByProvider,
	onSelectModel, onSelectLevel, open: openProp, onOpenChange,
	modelOnly = false, disabled = false, defaultOption, routedModel,
}: {
	model?: { provider: string; id: string; name: string };
	thinkingLevel?: string;
	thinkingLevels: string[];
	models: ModelChoice[];
	providerNames: Record<string, string>;
	authByProvider: Record<string, boolean>;
	onSelectModel: (provider: string, id: string) => void;
	onSelectLevel: (level: string) => void;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	/** Compact consumers can show just the model list. */
	modelOnly?: boolean;
	disabled?: boolean;
	defaultOption?: { label: string; selected: boolean; onSelect: () => void };
	/** 虚拟模型：最近一次回复实际路由到的物理模型（与选中项相同就不显示） */
	routedModel?: { provider: string; id: string; thinkingLevel?: string } | null;
}) {
	const { t } = useI18n();
	const id = useId();
	const [openState, setOpenState] = useState(false);
	const open = !disabled && (openProp ?? openState);
	const [pane, setPane] = useState<"model" | "effort">("model");
	const [query, setQuery] = useState("");
	/** 列表正在查看的提供方；只影响列出哪些模型，不会改动当前模型。 */
	const [viewProvider, setViewProvider] = useState<string | null>(model?.provider ?? null);
	const [providerMenuOpen, setProviderMenuOpen] = useState(false);
	const [flyoutSide, setFlyoutSide] = useState<"right" | "left" | "inside">("right");
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const ref = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const providerRowRef = useRef<HTMLButtonElement>(null);
	const flyoutRef = useRef<HTMLDivElement>(null);
	const flyoutItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const effortRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const wasOpenRef = useRef(open);
	const pendingSearchFocusRef = useRef(false);
	const effortFocusIndexRef = useRef(0);
	effortFocusIndexRef.current = Math.max(0, thinkingLevels.indexOf(thinkingLevel ?? ""));
	const setOpen = useCallback((value: boolean) => {
		setOpenState(value);
		onOpenChange?.(value);
	}, [onOpenChange]);
	const closeMenu = () => {
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
	};

	useEffect(() => {
		const justOpened = !wasOpenRef.current && open;
		wasOpenRef.current = open;
		if (!open || justOpened) {
			setViewProvider(model?.provider ?? null);
			setProviderMenuOpen(false);
			pendingSearchFocusRef.current = false;
		}
		if (!open) {
			setPane("model");
			setQuery("");
			setActiveKey(null);
			return;
		}
		const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
		if (pane === "model") {
			if (!coarse) searchRef.current?.focus({ preventScroll: true });
		} else effortRefs.current[effortFocusIndexRef.current]?.focus({ preventScroll: true });
	}, [open, pane, model?.provider]);

	useEffect(() => {
		if (!open) return;
		const outside = (event: MouseEvent) => {
			if (!ref.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("mousedown", outside);
		return () => document.removeEventListener("mousedown", outside);
	}, [open, setOpen]);

	useLayoutEffect(() => {
		if (!open || !menuRef.current) return;
		const menu = menuRef.current;
		const align = () => {
			// Preserve the trigger's vertical anchor while keeping every consumer inside the viewport.
			menu.style.setProperty("--model-menu-offset", "0px");
			const rect = menu.getBoundingClientRect();
			const viewport = window.visualViewport;
			const left = (viewport?.offsetLeft ?? 0) + 12;
			const right = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth)) - 12;
			const offset = rect.left < left ? left - rect.left : rect.right > right ? right - rect.right : 0;
			menu.style.setProperty("--model-menu-offset", `${offset}px`);
		};
		align();
		window.addEventListener("resize", align);
		window.visualViewport?.addEventListener("resize", align);
		window.visualViewport?.addEventListener("scroll", align);
		const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(align);
		observer?.observe(menu);
		if (ref.current) observer?.observe(ref.current);
		return () => {
			window.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("scroll", align);
			observer?.disconnect();
		};
	}, [open]);

	// 提供方浮层：优先放在菜单右侧，右边放不下换左侧，两边都放不下（手机）就盖在菜单上方。
	useLayoutEffect(() => {
		if (!providerMenuOpen || !menuRef.current) return;
		const menu = menuRef.current;
		const place = () => {
			const menuRect = menu.getBoundingClientRect();
			const width = flyoutRef.current?.offsetWidth || 220;
			const viewport = window.visualViewport;
			const left = viewport?.offsetLeft ?? 0;
			const right = left + (viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth));
			setFlyoutSide(menuRect.right + 6 + width <= right - 8 ? "right" : menuRect.left - 6 - width >= left + 8 ? "left" : "inside");
		};
		place();
		window.addEventListener("resize", place);
		window.visualViewport?.addEventListener("resize", place);
		return () => {
			window.removeEventListener("resize", place);
			window.visualViewport?.removeEventListener("resize", place);
		};
	}, [providerMenuOpen]);

	const deferredQuery = useDeferredValue(query);
	const words = useMemo(() => deferredQuery.trim().toLowerCase().split(/\s+/).filter(Boolean), [deferredQuery]);
	/** 已授权的提供方：当前模型所在的排最前，其余按名称。 */
	const providers = useMemo(() => {
		const counts = new Map<string, number>();
		for (const entry of models) {
			if (authByProvider[entry.provider] === false) continue;
			counts.set(entry.provider, (counts.get(entry.provider) ?? 0) + 1);
		}
		const list = [...counts].map(([provider, count]) => ({ provider, label: providerNames[provider] ?? provider, count }));
		list.sort((a, b) => a.label.localeCompare(b.label));
		const selectedIndex = list.findIndex((entry) => entry.provider === model?.provider);
		if (selectedIndex > 0) list.unshift(...list.splice(selectedIndex, 1));
		return list;
	}, [models, providerNames, authByProvider, model?.provider]);
	const currentProvider = providers.find((entry) => entry.provider === viewProvider) ?? providers[0];
	const flyoutFocusIndexRef = useRef(0);
	flyoutFocusIndexRef.current = Math.max(0, providers.findIndex((entry) => entry.provider === currentProvider?.provider));
	useEffect(() => {
		if (!open || pane !== "model") return;
		if (providerMenuOpen) {
			flyoutItemRefs.current[flyoutFocusIndexRef.current]?.focus({ preventScroll: true });
		} else if (pendingSearchFocusRef.current) {
			pendingSearchFocusRef.current = false;
			if (listRef.current) listRef.current.scrollTop = 0;
			if (!window.matchMedia?.("(pointer: coarse)").matches) searchRef.current?.focus({ preventScroll: true });
		}
	}, [open, pane, providerMenuOpen]);
	const searching = words.length > 0;
	const groups: Group[] = useMemo(() => {
		if (!searching) {
			if (!currentProvider) return [];
			const list = models.filter((entry) => entry.provider === currentProvider.provider).sort(byName);
			return [{ provider: currentProvider.provider, label: currentProvider.label, models: list }];
		}
		// 搜索时跨全部已授权提供方匹配：名称、ID、提供方都算。
		const byProvider = new Map<string, ModelChoice[]>();
		for (const entry of models) {
			if (authByProvider[entry.provider] === false) continue;
			const label = providerNames[entry.provider] ?? entry.provider;
			const searchable = `${entry.name} ${entry.id} ${entry.provider} ${label}`.toLowerCase();
			if (!words.every((word) => searchable.includes(word))) continue;
			if (!byProvider.has(entry.provider)) byProvider.set(entry.provider, []);
			byProvider.get(entry.provider)!.push(entry);
		}
		return providers
			.filter((entry) => byProvider.has(entry.provider))
			.map((entry) => ({ provider: entry.provider, label: entry.label, models: byProvider.get(entry.provider)!.sort(byName) }));
	}, [searching, currentProvider, models, authByProvider, providerNames, providers, words]);
	const showDefault = Boolean(defaultOption && words.every((word) => defaultOption.label.toLowerCase().includes(word)));
	const defaultSelected = Boolean(defaultOption?.selected);
	const candidates: Candidate[] = useMemo(() => [
		...(showDefault ? [{ key: DEFAULT_KEY, model: null, selected: defaultSelected }] : []),
		...groups.flatMap((group) => group.models.map((entry) => ({
			key: modelKey(entry), model: entry,
			selected: !defaultSelected && model?.provider === entry.provider && model?.id === entry.id,
		}))),
	], [groups, showDefault, defaultSelected, model?.provider, model?.id]);
	const candidateByKey = useMemo(() => new Map(candidates.map((candidate) => [candidate.key, candidate])), [candidates]);
	const active = (activeKey ? candidateByKey.get(activeKey) : undefined)
		?? (!searching ? candidates.find((candidate) => candidate.selected) : undefined)
		?? candidates[0];
	const optionIds = useMemo(
		() => new Map(candidates.map((candidate, index) => [candidate.key, `${id}-model-${index}`])),
		[candidates, id],
	);

	useEffect(() => {
		if (!open || pane !== "model" || !active || !listRef.current?.clientHeight) return;
		const activeId = optionIds.get(active.key);
		const option = activeId ? document.getElementById(activeId) : null;
		if (!option) return;
		// Keep scrolling local to the list; opening a menu must not move the conversation.
		const list = listRef.current;
		const top = list.getBoundingClientRect().top + list.clientTop;
		const bottom = top + list.clientHeight;
		const rect = option.getBoundingClientRect();
		if (rect.top < top) list.scrollTop += rect.top - top;
		else if (rect.bottom > bottom) list.scrollTop += rect.bottom - bottom;
	}, [open, pane, active, optionIds, query, currentProvider?.provider]);

	const choose = (candidate: Candidate | undefined) => {
		if (disabled || !candidate) return;
		if (candidate.model) onSelectModel(candidate.model.provider, candidate.model.id);
		else defaultOption?.onSelect();
		closeMenu();
	};
	const openProviderMenu = () => setProviderMenuOpen(true);
	const closeProviderMenu = (focusRow = true) => {
		setProviderMenuOpen(false);
		if (focusRow) providerRowRef.current?.focus({ preventScroll: true });
	};
	const viewProviderModels = (provider: string) => {
		pendingSearchFocusRef.current = true;
		setViewProvider(provider);
		setQuery("");
		setActiveKey(null);
		setProviderMenuOpen(false);
	};
	const manageModels = () => {
		closeMenu();
		window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { section: "models" } }));
	};
	const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		if (pane === "model" && providerMenuOpen) {
			const items = flyoutItemRefs.current.slice(0, providers.length + 1).filter((item): item is HTMLButtonElement => Boolean(item));
			if (event.key === "Escape" || event.key === "ArrowLeft") {
				event.preventDefault();
				event.stopPropagation();
				closeProviderMenu();
			} else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && items.length) {
				event.preventDefault();
				event.stopPropagation();
				const index = items.indexOf(document.activeElement as HTMLButtonElement);
				const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
					: index < 0 ? 0 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
				items[next]?.focus();
			} else if (event.key === "Enter" || event.key === " ") {
				event.stopPropagation();
			}
			return;
		}
		if (event.key === "Escape" || (pane === "effort" && event.key === "ArrowLeft")) {
			event.preventDefault();
			event.stopPropagation();
			if (pane === "effort") setPane("model");
			else closeMenu();
			return;
		}
		if (pane === "effort") {
			const index = effortRefs.current.indexOf(document.activeElement as HTMLButtonElement);
			if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && thinkingLevels.length) {
				event.preventDefault();
				event.stopPropagation();
				const next = event.key === "Home" ? 0 : event.key === "End" ? thinkingLevels.length - 1
					: index < 0 ? (event.key === "ArrowDown" ? 0 : thinkingLevels.length - 1)
						: (index + (event.key === "ArrowDown" ? 1 : -1) + thinkingLevels.length) % thinkingLevels.length;
				effortRefs.current[next]?.focus();
			} else if ((event.key === "Enter" || event.key === " ") && index >= 0) {
				event.preventDefault();
				event.stopPropagation();
				onSelectLevel(thinkingLevels[index]);
				closeMenu();
			}
			return;
		}
		const target = event.target as HTMLElement;
		if (target === providerRowRef.current && event.key === "ArrowRight") {
			event.preventDefault();
			event.stopPropagation();
			openProviderMenu();
			return;
		}
		if (target !== searchRef.current && !target.closest('[role="option"]')) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			event.stopPropagation();
			if (candidates.length) {
				const index = candidates.findIndex((candidate) => candidate.key === active?.key);
				setActiveKey(candidates[(index + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length].key);
			}
			searchRef.current?.focus({ preventScroll: true });
		} else if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			choose(active);
		}
	};

	const hasModel = Boolean(model?.id);
	const modelName = hasModel ? (model?.name || model?.id || "") : "";
	const compactModelName = hasModel ? formatCompactModelLabel(model!) : "";
	const effortLabel = !modelOnly && hasModel && thinkingLevel && thinkingLevel !== "off" ? thinkingLevel : undefined;
	// 虚拟模型（如按任务路由的 hero model）会让实际后端和选中项不同：显示出来，用户才知道到底是谁在回答
	const routed = routedModel && (routedModel.provider !== model?.provider || routedModel.id !== model?.id) ? routedModel : null;
	const routedLabel = routed ? t.routedModel.replace("{model}", routed.id) : "";
	const triggerAriaLabel = (defaultOption?.selected ? `${defaultOption.label} · ` : "") + (hasModel
		? `${providerNames[model?.provider ?? ""] ?? model?.provider}/${modelName}${effortLabel ? ` · ${effortLabel}` : ""}${routed ? ` · ${routedLabel}` : ""}`
		: t.selectModel);
	const activeModelChoice = hasModel ? models.find((entry) => entry.provider === model?.provider && entry.id === model?.id) : undefined;
	const triggerContext = formatContextWindowShort(activeModelChoice?.contextWindow);
	const triggerTooltip = triggerContext && hasModel ? `${triggerAriaLabel} · ${triggerContext}` : triggerAriaLabel;

	const renderOption = (entry: ModelChoice) => {
		const key = modelKey(entry);
		const candidate = candidateByKey.get(key)!;
		const vision = entry.input?.includes("image");
		const ctx = formatContextWindowShort(entry.contextWindow);
		const levels = entry.thinkingLevels && entry.thinkingLevels.length > 1 ? entry.thinkingLevels.join("/") : null;
		const optionTitle = [
			entry.name || entry.id,
			entry.id,
			ctx ? `Context: ${ctx}` : null,
			levels ? `Thinking: ${levels}` : null,
		].filter(Boolean).join("\n");
		return <button key={key} id={optionIds.get(key)} type="button" role="option" tabIndex={-1}
			aria-selected={candidate.selected} aria-label={entry.name && entry.name !== entry.id ? `${entry.name} · ${entry.id}` : entry.id}
			data-selected={candidate.selected} data-focused={active?.key === key}
			className={styles.option} title={optionTitle}
			onFocus={() => setActiveKey(key)} onClick={() => choose(candidate)}>
			<span className={styles.optionCopy}>
				<span className={styles.optionTitle}>
					<span className={styles.optionName}>{entry.name || entry.id}</span>
					{vision && <span className={styles.badge}>{t.visionLabel}</span>}
				</span>
				{entry.name && entry.name !== entry.id && <span className={styles.optionId}>{entry.id}</span>}
			</span>
			{candidate.selected && <IconCheckOutline14 size={15} />}
		</button>;
	};

	const inlineFlyout = pane === "model" && providerMenuOpen && flyoutSide === "inside";
	const providerFlyout = (
		<div ref={flyoutRef} id={`${id}-providers`} className={inlineFlyout ? styles.flyout : `popover ${styles.flyout}`} data-side={flyoutSide}
			role="menu" aria-label={t.selectProvider}>
			{providers.map((entry, index) => {
				const checked = entry.provider === currentProvider?.provider;
				return <button key={entry.provider} ref={(element) => { flyoutItemRefs.current[index] = element; }}
					type="button" role="menuitemradio" aria-checked={checked} className={styles.flyoutItem}
					onClick={() => viewProviderModels(entry.provider)}>
					<ProviderBrand id={entry.provider} name={entry.label} size={18} />
					<span className={styles.flyoutLabel}>{entry.label}</span>
					<span className={styles.count} aria-hidden="true">{entry.count}</span>
					{checked && <IconCheckOutline14 size={14} />}
				</button>;
			})}
			<div className={styles.separator} role="separator" />
			<button ref={(element) => { flyoutItemRefs.current[providers.length] = element; }} type="button"
				role="menuitem" className={styles.flyoutItem} onClick={manageModels}>
				<span className={styles.flyoutLabel}>{t.manageModels}</span>
			</button>
		</div>
	);

	return (
		<div ref={ref} className="relative" onBlurCapture={(event) => {
			if (event.relatedTarget instanceof Node && !ref.current?.contains(event.relatedTarget)) setOpen(false);
		}}>
			<button ref={triggerRef} type="button" className={`chip pw-model-trigger ${styles.trigger}`} data-open={open}
				title={triggerTooltip} aria-label={triggerAriaLabel} aria-haspopup="dialog" aria-expanded={open}
				aria-controls={open ? `${id}-popup` : undefined} disabled={disabled}
				onClick={() => { setPane("model"); setOpen(!open); }}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
					if (event.key === "ArrowDown" || event.key === "ArrowUp") {
						event.preventDefault();
						event.stopPropagation();
						setPane("model");
						setOpen(true);
					} else if (event.key === "Escape" && open) {
						event.preventDefault();
						event.stopPropagation();
						closeMenu();
					}
				}}>
				<span className={`pw-model-name ${styles.triggerName}`} suppressHydrationWarning>{hasModel ? compactModelName : t.selectModel}</span>
				{routed && <span className={styles.routedLabel} title={routedLabel}>→ {routed.id}</span>}
				{effortLabel && <span className={styles.effortLabel}>{effortLabel}</span>}
				<span className="chevron"><IconChevronDown14 size={14} /></span>
			</button>
			{open && (
				<div ref={menuRef} id={`${id}-popup`} className={styles.popupShell} role="dialog" aria-label={t.selectModel}
					onMouseDown={(event) => {
						if (!providerMenuOpen) return;
						const target = event.target as Node;
						if (!providerRowRef.current?.contains(target) && !flyoutRef.current?.contains(target)) setProviderMenuOpen(false);
					}}
					onKeyDown={onMenuKeyDown}>
					<div className={`popover ${styles.menu}`}>
					{pane === "effort" ? (
						<div className={styles.effortPage}>
							<button type="button" className={styles.back} onClick={() => setPane("model")}>
								<IconChevronLeft14 size={14} /><span>{t.thinking}</span>
							</button>
							<div role="menu" aria-label={t.thinking}>
								{thinkingLevels.length === 0 && <p className={styles.empty}>{t.emptyEfforts}</p>}
								{thinkingLevels.map((level, index) => (
									<button key={level} ref={(element) => { effortRefs.current[index] = element; }} type="button"
										role="menuitemradio" aria-checked={thinkingLevel === level} className={styles.option}
										onClick={() => { onSelectLevel(level); closeMenu(); }}>
										<span className={styles.optionCopy}>{level}</span>
										{thinkingLevel === level && <IconCheckOutline14 size={15} />}
									</button>
								))}
							</div>
						</div>
					) : (
						<>
							{currentProvider && (
								<div className={styles.providerHeader}>
									<button ref={providerRowRef} type="button" className={styles.providerRow} data-open={providerMenuOpen}
										data-inside={inlineFlyout ? "true" : undefined}
										aria-label={`${t.selectProvider}: ${currentProvider.label}`} aria-haspopup="menu" aria-expanded={providerMenuOpen}
										aria-controls={providerMenuOpen ? `${id}-providers` : undefined}
										onClick={() => (providerMenuOpen ? closeProviderMenu() : openProviderMenu())}>
										<ProviderBrand id={currentProvider.provider} name={currentProvider.label} size={20} />
										<span className={styles.providerName}>{currentProvider.label}</span>
										<IconChevronRight14 className={styles.providerChevron} size={14} />
									</button>
								</div>
							)}
							{inlineFlyout ? providerFlyout : (
								<>
									<div className={styles.search}>
										<span className={styles.searchLabel}>{t.model}</span>
										<IconSearchOutline16 size={14} />
										<input ref={searchRef} type="search" role="combobox" aria-label={t.modelSearchPlaceholder}
											placeholder={t.modelSearchPlaceholder} value={query} autoComplete="off" spellCheck={false}
											aria-expanded="true" aria-autocomplete="list" aria-controls={`${id}-list`}
											aria-activedescendant={active ? optionIds.get(active.key) : undefined}
											onFocus={() => setProviderMenuOpen(false)}
											onChange={(event) => { setQuery(event.target.value); setActiveKey(null); }} />
									</div>
									<div ref={listRef} id={`${id}-list`} className={styles.list} role="listbox" aria-label={t.selectModel}>
										{showDefault && <button id={optionIds.get(DEFAULT_KEY)} type="button" role="option" tabIndex={-1}
											aria-selected={defaultOption!.selected} data-selected={defaultOption!.selected} data-focused={active?.key === DEFAULT_KEY}
											className={styles.option} onFocus={() => setActiveKey(DEFAULT_KEY)} onClick={() => choose(candidates.find((candidate) => candidate.key === DEFAULT_KEY))}>
											<span className={styles.optionCopy}>{defaultOption!.label}</span>
											{defaultOption!.selected && <IconCheckOutline14 size={15} />}
										</button>}
										{candidates.length === 0 && (
											<div className={styles.emptyState}>
												<p className={styles.empty} role="status">{searching ? t.modelSearchEmpty : t.emptyModels}</p>
												{!searching && !currentProvider && (
													<button type="button" className={styles.emptyAction} onClick={manageModels}>{t.manageModels}</button>
												)}
											</div>
										)}
										{searching
											? groups.map((group, groupIndex) => (
												<section key={group.provider} role="group" aria-labelledby={`${id}-provider-${groupIndex}`} className={styles.group}>
													<div id={`${id}-provider-${groupIndex}`} className={styles.groupLabel} title={group.label}>
														<ProviderBrand id={group.provider} name={group.label} size={16} />
														<span>{group.label}</span>
													</div>
													{group.models.map(renderOption)}
												</section>
											))
											: groups[0]?.models.map(renderOption)}
									</div>
									{hasModel && !modelOnly && (thinkingLevels.length > 1 ? (
										<button type="button" className={styles.effortLink} aria-label={`${t.thinking}: ${thinkingLevel ?? t.thinkingOff}`} onClick={() => setPane("effort")}>
											<span>{t.thinking}</span><span className={styles.effortValue}>{thinkingLevel ?? t.thinkingOff}<IconChevronRight14 size={14} /></span>
										</button>
									) : <div className={styles.unsupported} title={t.thinkingUnsupportedHint}>
										<span>{t.thinking}</span><span>{t.thinkingUnsupported}</span>
									</div>)}
								</>
							)}
						</>
					)}
					</div>
					{/* 放在主弹层外面当兄弟节点：globals.css 给 .popover 设了 overflow: hidden，放里面会把侧边浮层整个裁掉；窄屏退回内嵌列表。 */}
					{pane === "model" && providerMenuOpen && !inlineFlyout && providerFlyout}
				</div>
			)}
		</div>
	);
});
