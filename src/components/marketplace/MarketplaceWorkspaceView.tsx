"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
	IconChevronRight14,
	IconCloseOutline14,
	IconExternalLink12,
	IconFileOutline16,
	IconOverviewOutline16,
	IconPluginOutline16,
	IconPlusOutline16,
	IconSearchOutline16,
	IconSkillOutline16,
	IconSparkOutline14,
} from "@/components/icons";
import { PluginsSection } from "@/components/settings/PluginsSection";
import { PromptTemplatesSection } from "@/components/settings/PromptTemplatesSection";
import { SkillsSection } from "@/components/settings/SkillsSection";
import { useMarketplaceT, type MarketplaceDict } from "@/i18n-marketplace";
import type { MarketplaceTabId } from "@/lib/contracts/marketplace-settings";
import { InstalledOverviewPanel } from "./InstalledOverviewPanel";
import { MarketplaceAddModal, type MarketplaceAddKind } from "./MarketplaceAddModal";
import { McpServersPanel } from "./McpServersPanel";
import { MemoriesPanel } from "./MemoriesPanel";
import styles from "./Marketplace.module.css";

export interface MarketplaceWorkspaceViewProps {
	knownCwds: string[];
	defaultCwd: string;
	getWorkspaceName?: (cwd: string) => string;
	initialTab?: MarketplaceTabId;
	promptsReloadSeq?: number;
	onOpenSkillFile?: (path: string, content: string) => void;
	onOpenTemplateFile?: (path: string, content: string, sourceCwd: string, editable?: boolean) => void;
}

const SEARCH_FILTER_TABS: ReadonlySet<MarketplaceTabId> = new Set(["mcp", "memories", "installed"]);

const STROKE_16 = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.4,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

function IconCompass16({ size = 16 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16}>
			<circle cx="8" cy="8" r="5.5" />
			<path d="m10.4 5.6-1.35 3.45L5.6 10.4l1.35-3.45Z" />
			<circle cx="8" cy="8" r="0.55" fill="currentColor" stroke="none" />
		</svg>
	);
}

function IconMcpPlug16({ size = 16 }: { size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d="M12 22v-5" />
			<path d="M9 8V2" />
			<path d="M15 8V2" />
			<path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
		</svg>
	);
}

function IconMemoryNote16({ size = 16 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} aria-hidden="true">
			<path d="M3.75 2.5h8.5a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z" />
			<path d="M5.5 5.4h5" />
			<path d="M5.5 7.9h5" />
			<path d="M5.5 10.4h3" />
		</svg>
	);
}

function kindForTab(tab: MarketplaceTabId): MarketplaceAddKind {
	if (tab === "skills") return "skill";
	if (tab === "plugins") return "package";
	if (tab === "prompts") return "template";
	return "mcp";
}

function DiscoverEmpty({
	t,
	onNavigate,
	onAdd,
}: {
	t: MarketplaceDict;
	onNavigate: (tab: MarketplaceTabId) => void;
	onAdd: () => void;
}) {
	const quickCards: {
		id: string;
		icon: ReactNode;
		tone: string;
		title: string;
		desc: string;
		onClick: () => void;
	}[] = [
		{
			id: "mcp",
			icon: <IconMcpPlug16 size={17} />,
			tone: styles.toneTeal,
			title: t.mDiscoverQuickMcp,
			desc: t.mDiscoverQuickMcpDesc,
			onClick: () => onNavigate("mcp"),
		},
		{
			id: "skills",
			icon: <IconSkillOutline16 size={17} />,
			tone: styles.toneBlue,
			title: t.mDiscoverQuickSkills,
			desc: t.mDiscoverQuickSkillsDesc,
			onClick: () => onNavigate("skills"),
		},
		{
			id: "plugins",
			icon: <IconPluginOutline16 size={17} />,
			tone: styles.toneAmber,
			title: t.mDiscoverQuickPlugins,
			desc: t.mDiscoverQuickPluginsDesc,
			onClick: () => onNavigate("plugins"),
		},
		{
			id: "prompts",
			icon: <IconFileOutline16 size={17} />,
			tone: styles.toneViolet,
			title: t.mDiscoverQuickPrompts,
			desc: t.mDiscoverQuickPromptsDesc,
			onClick: () => onNavigate("prompts"),
		},
		{
			id: "add",
			icon: <IconPlusOutline16 size={17} />,
			tone: styles.toneNeutral,
			title: t.mDiscoverQuickAdd,
			desc: t.mDiscoverQuickAddDesc,
			onClick: onAdd,
		},
	];

	return (
		<div className={styles.discover} data-testid="marketplace-discover">
			<section className={styles.discoverHero}>
				<span className={styles.discoverBadge}>
					<IconSparkOutline14 size={12} />
					{t.mDiscoverBadge}
				</span>
				<span className={`${styles.discoverGlyph} ${styles.toneTeal}`} aria-hidden="true">
					<IconCompass16 size={26} />
				</span>
				<h2 className={styles.discoverTitle}>{t.mDiscoverTitle}</h2>
				<p className={styles.discoverDesc}>{t.mDiscoverDesc}</p>
				<div className={styles.discoverActions}>
					<a
						className={styles.discoverLink}
						href="https://pi.dev/packages"
						target="_blank"
						rel="noreferrer"
					>
						{t.mDiscoverOpenCatalog}
						<IconExternalLink12 size={12} />
					</a>
					<button type="button" className={styles.outlineBtn} onClick={onAdd}>
						<IconPlusOutline16 size={14} />
						<span>{t.mAdd}</span>
					</button>
				</div>
			</section>

			<section className={styles.quickSection}>
				<h2 className={styles.quickHeading}>{t.mDiscoverQuickTitle}</h2>
				<div className={styles.quickGrid}>
					{quickCards.map((card) => (
						<button
							key={card.id}
							type="button"
							className={styles.quickCard}
							data-testid={`discover-quick-${card.id}`}
							onClick={card.onClick}
						>
							<span className={`${styles.quickIcon} ${card.tone}`} aria-hidden="true">
								{card.icon}
							</span>
							<span className={styles.quickText}>
								<span className={styles.quickTitle}>{card.title}</span>
								<span className={styles.quickDesc}>{card.desc}</span>
							</span>
							<IconChevronRight14 size={14} className={styles.quickChevron} />
						</button>
					))}
				</div>
			</section>
		</div>
	);
}

export function MarketplaceWorkspaceView({
	knownCwds,
	defaultCwd,
	getWorkspaceName,
	initialTab,
	promptsReloadSeq = 0,
	onOpenSkillFile,
	onOpenTemplateFile,
}: MarketplaceWorkspaceViewProps) {
	const { t } = useMarketplaceT();
	const [activeTab, setActiveTab] = useState<MarketplaceTabId>(initialTab ?? "discover");
	const [query, setQuery] = useState("");
	const [reloadSeq, setReloadSeq] = useState(0);
	const [addOpen, setAddOpen] = useState(false);
	const [addKind, setAddKind] = useState<MarketplaceAddKind>("mcp");
	const [selectedCwd, setSelectedCwd] = useState(() => defaultCwd || knownCwds[0] || "");
	const searchRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (initialTab) setActiveTab(initialTab);
	}, [initialTab]);

	useEffect(() => {
		if (!selectedCwd && (defaultCwd || knownCwds[0])) {
			setSelectedCwd(defaultCwd || knownCwds[0] || "");
		}
	}, [selectedCwd, defaultCwd, knownCwds]);

	useEffect(() => {
		if (!SEARCH_FILTER_TABS.has(activeTab)) setQuery("");
	}, [activeTab]);

	// 只在当前视图内拦截 Ctrl+F，避免抢走已打开弹窗的焦点。
	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
			if (event.key.toLowerCase() !== "f") return;
			if (document.querySelector('[role="dialog"][aria-modal="true"], [data-dialog-root]')) return;
			event.preventDefault();
			searchRef.current?.focus();
			searchRef.current?.select();
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, []);

	const cwd = selectedCwd || defaultCwd || knownCwds[0] || "";

	const workspaceOptions = useMemo(() => {
		const seen = new Set<string>();
		const options: { value: string; label: string }[] = [];
		for (const value of knownCwds) {
			if (!value || seen.has(value)) continue;
			seen.add(value);
			options.push({ value, label: getWorkspaceName?.(value) || value });
		}
		if (cwd && !seen.has(cwd)) {
			options.push({ value: cwd, label: getWorkspaceName?.(cwd) || cwd });
		}
		return options;
	}, [knownCwds, getWorkspaceName, cwd]);

	const tabDefs: { id: MarketplaceTabId; label: string; icon: ReactNode }[] = [
		{ id: "discover", label: t.mTabDiscover, icon: <IconCompass16 size={15} /> },
		{ id: "mcp", label: t.mTabMcp, icon: <IconMcpPlug16 size={15} /> },
		{ id: "skills", label: t.mTabSkills, icon: <IconSkillOutline16 size={15} /> },
		{ id: "plugins", label: t.mTabPlugins, icon: <IconPluginOutline16 size={15} /> },
		{ id: "prompts", label: t.mTabPrompts, icon: <IconFileOutline16 size={15} /> },
		{ id: "memories", label: t.mTabMemories, icon: <IconMemoryNote16 size={15} /> },
		{ id: "installed", label: t.mTabInstalled, icon: <IconOverviewOutline16 size={15} /> },
	];

	const searchEnabled = SEARCH_FILTER_TABS.has(activeTab);
	const searchPlaceholder =
		activeTab === "mcp" || activeTab === "installed"
			? t.mSearchPlaceholder
			: activeTab === "memories"
				? t.mMemoriesSearchPlaceholder
				: activeTab === "discover"
					? t.mSearchDiscoverHint
					: t.mSearchOwnHint;

	const openAdd = useCallback(
		(kind: MarketplaceAddKind) => {
			setAddKind(kind);
			setAddOpen(true);
		},
		[],
	);

	const closeAdd = useCallback(() => setAddOpen(false), []);

	const handleAdded = useCallback((tab: MarketplaceTabId) => {
		setAddOpen(false);
		setReloadSeq((value) => value + 1);
		setActiveTab(tab);
	}, []);

	const handleNavigate = useCallback((tab: MarketplaceTabId) => {
		setActiveTab(tab);
	}, []);

	return (
		<div className={`${styles.palette} ${styles.root}`} data-testid="marketplace-workspace-view">
			<header className={styles.header}>
				<div className={styles.headerInner}>
					<div className={styles.headerTop}>
						<div className={styles.brand}>
							<span className={styles.brandIcon} aria-hidden="true">
								<IconCompass16 size={18} />
							</span>
							<div className={styles.brandText}>
								<h1 className={styles.title}>{t.mTitle}</h1>
								<p className={styles.subtitle}>{t.mSubtitle}</p>
							</div>
						</div>
						<div className={styles.tools}>
							<div className={styles.searchBox} data-readonly={!searchEnabled ? "true" : undefined}>
								<IconSearchOutline16 size={15} className={styles.searchIcon} />
								<input
									ref={searchRef}
									type="search"
									className={styles.searchInput}
									value={searchEnabled ? query : ""}
									onChange={(event) => {
										if (searchEnabled) setQuery(event.target.value);
									}}
									readOnly={!searchEnabled}
									aria-label={t.mSearchAria}
									placeholder={searchPlaceholder}
									data-testid="marketplace-search"
								/>
								{searchEnabled && query ? (
									<button
										type="button"
										className={styles.searchClear}
										aria-label={t.mClearSearch}
										onClick={() => {
											setQuery("");
											searchRef.current?.focus();
										}}
									>
										<IconCloseOutline14 size={12} />
									</button>
								) : (
									<kbd className={styles.kbd} aria-hidden="true">
										{t.mShortcutHint}
									</kbd>
								)}
							</div>
							{activeTab !== "memories" ? (
								<button
									type="button"
									className={styles.primaryBtn}
									onClick={() => openAdd(kindForTab(activeTab))}
								>
									<IconPlusOutline16 size={14} />
									<span>{t.mAdd}</span>
								</button>
							) : null}
						</div>
					</div>

					<div className={styles.tabs} role="tablist" aria-label={t.mTabsAria}>
						{tabDefs.map((tab) => {
							const active = activeTab === tab.id;
							return (
								<button
									key={tab.id}
									type="button"
									role="tab"
									id={`mkt-tab-${tab.id}`}
									aria-selected={active}
									aria-controls={`mkt-panel-${tab.id}`}
									data-active={active ? "true" : undefined}
									className={styles.tab}
									onClick={() => setActiveTab(tab.id)}
								>
									<span className={styles.tabIcon} aria-hidden="true">
										{tab.icon}
									</span>
									<span>{tab.label}</span>
								</button>
							);
						})}
					</div>
				</div>
			</header>

			<div className={styles.scroll} data-testid="marketplace-scroll">
				<div
					className={styles.content}
					id={`mkt-panel-${activeTab}`}
					role="tabpanel"
					aria-labelledby={`mkt-tab-${activeTab}`}
				>
					{activeTab === "discover" ? (
						<DiscoverEmpty
							t={t}
							onNavigate={handleNavigate}
							onAdd={() => openAdd(kindForTab(activeTab))}
						/>
					) : null}

					{activeTab === "mcp" ? (
						<McpServersPanel
							cwd={cwd}
							workspaceOptions={workspaceOptions}
							onCwdChange={setSelectedCwd}
							query={query}
							reloadSeq={reloadSeq}
							onAdd={() => openAdd("mcp")}
						/>
					) : null}

					{activeTab === "skills" ? (
						<SkillsSection
							cwd={cwd}
							hideDesc
							reloadSeq={reloadSeq}
							workspaceOptions={workspaceOptions}
							onCwdChange={setSelectedCwd}
							onOpenFileContent={onOpenSkillFile}
						/>
					) : null}

					{activeTab === "plugins" ? (
						<PluginsSection
							cwd={cwd}
							hideHeader
							reloadSeq={reloadSeq}
							workspaceOptions={workspaceOptions}
							onCwdChange={setSelectedCwd}
						/>
					) : null}

					{activeTab === "prompts" ? (
						<PromptTemplatesSection
							cwd={cwd}
							reloadSeq={reloadSeq + promptsReloadSeq}
							workspaceOptions={workspaceOptions}
							onCwdChange={setSelectedCwd}
							onOpenFileContent={onOpenTemplateFile}
						/>
					) : null}

					{activeTab === "memories" ? (
						<MemoriesPanel
							cwd={cwd}
							workspaceOptions={workspaceOptions}
							getWorkspaceName={getWorkspaceName}
							query={query}
							reloadSeq={reloadSeq}
						/>
					) : null}

					{activeTab === "installed" ? (
						<InstalledOverviewPanel
							cwd={cwd}
							workspaceOptions={workspaceOptions}
							onCwdChange={setSelectedCwd}
							query={query}
							reloadSeq={reloadSeq}
							onNavigate={handleNavigate}
							onOpenSkillFile={onOpenSkillFile}
							onOpenTemplateFile={onOpenTemplateFile}
						/>
					) : null}
				</div>
			</div>

			<MarketplaceAddModal
				open={addOpen}
				cwd={cwd}
				initialKind={addKind}
				onClose={closeAdd}
				onAdded={handleAdded}
			/>
		</div>
	);
}

export default MarketplaceWorkspaceView;
