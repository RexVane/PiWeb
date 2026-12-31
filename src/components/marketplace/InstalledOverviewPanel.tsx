"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clientFetch } from "@/lib/client-fetch";
import {
	IconAlertCircle14,
	IconChevronRight14,
	IconCubeOutline16,
	IconFileOutline16,
	IconRefreshOutline14,
	IconSkillOutline16,
} from "@/components/icons";
import { SelectOption } from "@/components/settings/SharedControls";
import { useMarketplaceT } from "@/i18n-marketplace";
import type { MarketplaceTabId, McpServerView } from "@/lib/contracts/marketplace-settings";
import styles from "./Marketplace.module.css";

export interface InstalledOverviewPanelProps {
	cwd: string;
	workspaceOptions?: { value: string; label: string }[];
	onCwdChange?: (cwd: string) => void;
	query?: string;
	reloadSeq?: number;
	onNavigate?: (tab: MarketplaceTabId) => void;
}

interface InstalledSkillItem {
	name: string;
	scope: string;
	disabled?: boolean;
}

interface InstalledTemplateItem {
	name: string;
	scope: string;
	disabled?: boolean;
}

interface InstalledPackageItem {
	source: string;
	scope: "user" | "project";
	disabled?: boolean;
	resources?: { extensions: number; skills: number; prompts: number; themes: number };
}

interface FailedFlags {
	mcp: boolean;
	skills: boolean;
	plugins: boolean;
	prompts: boolean;
}

const INITIAL_FAILED: FailedFlags = { mcp: false, skills: false, plugins: false, prompts: false };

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
			aria-hidden="true"
		>
			<path d="M12 22v-5" />
			<path d="M9 8V2" />
			<path d="M15 8V2" />
			<path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
		</svg>
	);
}

function packageShortName(source: string): string {
	if (!/^(?:npm:|git[^:]*:|github:|https?:|ssh:|builtin:)/i.test(source)) {
		return source.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || source;
	}
	return source.replace(/^npm:/, "").replace(/^git[^:]*:/, "");
}

function countScopes(items: { scope: string }[]): { user: number; project: number } {
	let user = 0;
	let project = 0;
	for (const item of items) {
		if (item.scope === "user") user += 1;
		else if (item.scope === "project") project += 1;
	}
	return { user, project };
}

export function InstalledOverviewPanel({
	cwd,
	workspaceOptions,
	onCwdChange,
	query = "",
	reloadSeq = 0,
	onNavigate,
}: InstalledOverviewPanelProps) {
	const { t } = useMarketplaceT();

	const [mcpServers, setMcpServers] = useState<McpServerView[] | null>(null);
	const [skills, setSkills] = useState<InstalledSkillItem[] | null>(null);
	const [packages, setPackages] = useState<InstalledPackageItem[] | null>(null);
	const [extensionsCount, setExtensionsCount] = useState<number | null>(null);
	const [templates, setTemplates] = useState<InstalledTemplateItem[] | null>(null);
	const [failed, setFailed] = useState<FailedFlags>(INITIAL_FAILED);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const workspaceSeqRef = useRef(0);
	const loadSeqRef = useRef(0);

	const load = useCallback(
		async (showRefreshing: boolean) => {
			const workspaceSeq = workspaceSeqRef.current;
			const loadSeq = ++loadSeqRef.current;
			if (showRefreshing) setRefreshing(true);
			const getJson = async (path: string): Promise<Record<string, unknown> | null> => {
				try {
					const response = await clientFetch(`${path}?cwd=${encodeURIComponent(cwd)}`);
					const result = (await response.json().catch(() => null)) as
						| { success?: boolean; data?: unknown; error?: string }
						| null;
					if (!result || result.success !== true || !result.data || typeof result.data !== "object") return null;
					return result.data as Record<string, unknown>;
				} catch {
					return null;
				}
			};
			const [mcpData, skillsData, pluginsData, promptsData] = await Promise.all([
				getJson("/api/mcp"),
				getJson("/api/skills"),
				getJson("/api/plugins"),
				getJson("/api/prompt-templates"),
			]);
			if (workspaceSeq !== workspaceSeqRef.current || loadSeq !== loadSeqRef.current) return;
			const nextFailed: FailedFlags = {
				mcp: !mcpData || !Array.isArray(mcpData.servers),
				skills: !skillsData || !Array.isArray(skillsData.skills),
				plugins: !pluginsData || !Array.isArray(pluginsData.packages),
				prompts: !promptsData || !Array.isArray(promptsData.templates),
			};
			setMcpServers(nextFailed.mcp ? null : (mcpData!.servers as McpServerView[]));
			setSkills(nextFailed.skills ? null : (skillsData!.skills as InstalledSkillItem[]));
			setPackages(nextFailed.plugins ? null : (pluginsData!.packages as InstalledPackageItem[]));
			setExtensionsCount(
				nextFailed.plugins
					? null
					: Array.isArray(pluginsData!.extensions)
						? (pluginsData!.extensions as unknown[]).length
						: 0,
			);
			setTemplates(nextFailed.prompts ? null : (promptsData!.templates as InstalledTemplateItem[]));
			setFailed(nextFailed);
			setError(
				nextFailed.mcp && nextFailed.skills && nextFailed.plugins && nextFailed.prompts
					? t.mInstalledAllError
					: null,
			);
			setLoading(false);
			setRefreshing(false);
		},
		[cwd, t.mInstalledAllError],
	);

	useEffect(() => {
		workspaceSeqRef.current += 1;
		setMcpServers(null);
		setSkills(null);
		setPackages(null);
		setExtensionsCount(null);
		setTemplates(null);
		setFailed(INITIAL_FAILED);
		setError(null);
		setLoading(true);
		setRefreshing(false);
		return () => {
			workspaceSeqRef.current += 1;
			loadSeqRef.current += 1;
		};
	}, [cwd]);

	useEffect(() => {
		void load(false);
	}, [load, reloadSeq]);

	const normalizedQuery = query.trim().toLowerCase();

	const filteredServers = useMemo(
		() =>
			(mcpServers ?? []).filter((server) => {
				if (!normalizedQuery) return true;
				const haystack = `${server.name} ${server.description ?? ""} ${server.command ?? ""} ${server.url ?? ""} ${server.transport}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[mcpServers, normalizedQuery],
	);

	const filteredPackages = useMemo(
		() =>
			(packages ?? []).filter((pkg) => {
				if (!normalizedQuery) return true;
				const haystack = `${packageShortName(pkg.source)} ${pkg.source} ${pkg.scope}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[packages, normalizedQuery],
	);

	const skillCounts = useMemo(() => countScopes(skills ?? []), [skills]);
	const templateCounts = useMemo(() => countScopes(templates ?? []), [templates]);
	const mcpEnabledCount = mcpServers ? mcpServers.filter((server) => server.effectiveEnabled).length : 0;

	const pendingAll = loading && !mcpServers && !skills && !packages && !templates;

	const statValue = (count: number | null, isFailed: boolean): string => {
		if (count !== null) return String(count);
		return pendingAll && !isFailed ? "…" : "—";
	};
	const statHint = (count: number | null, isFailed: boolean, hint: string): string => {
		if (count !== null) return hint;
		if (isFailed) return t.mStatUnavailable;
		return pendingAll ? "" : t.mStatUnavailable;
	};

	const stats: OverviewStatItem[] = [
		{
			id: "mcp",
			label: t.mStatMcp,
			value: statValue(mcpServers ? mcpServers.length : null, failed.mcp),
			hint: statHint(
				mcpServers ? mcpServers.length : null,
				failed.mcp,
				t.mStatMcpHint.replace("{enabled}", String(mcpEnabledCount)),
			),
			icon: <IconMcpPlug16 size={17} />,
			tone: styles.toneTeal,
		},
		{
			id: "skills",
			label: t.mStatSkills,
			value: statValue(skills ? skills.length : null, failed.skills),
			hint: statHint(
				skills ? skills.length : null,
				failed.skills,
				t.mStatSkillsHint
					.replace("{user}", String(skillCounts.user))
					.replace("{project}", String(skillCounts.project)),
			),
			icon: <IconSkillOutline16 size={17} />,
			tone: styles.toneBlue,
		},
		{
			id: "plugins",
			label: t.mStatPlugins,
			value: statValue(packages ? packages.length : null, failed.plugins),
			hint: statHint(
				packages ? packages.length : null,
				failed.plugins,
				t.mStatPluginsHint.replace("{extensions}", String(extensionsCount ?? 0)),
			),
			icon: <IconCubeOutline16 size={17} />,
			tone: styles.toneAmber,
		},
		{
			id: "prompts",
			label: t.mStatPrompts,
			value: statValue(templates ? templates.length : null, failed.prompts),
			hint: statHint(
				templates ? templates.length : null,
				failed.prompts,
				t.mStatPromptsHint
					.replace("{user}", String(templateCounts.user))
					.replace("{project}", String(templateCounts.project)),
			),
			icon: <IconFileOutline16 size={17} />,
			tone: styles.toneViolet,
		},
	];

	const anyFailed = failed.mcp || failed.skills || failed.plugins || failed.prompts;

	return (
		<div className={`${styles.palette} ${styles.overview}`} data-testid="installed-overview">
			<div className={styles.overviewToolbar}>
				<div className={styles.overviewIntro}>
					<h2 className={styles.panelHeading}>{t.mInstalledTitle}</h2>
					<p className={styles.panelSub}>{t.mInstalledDesc}</p>
				</div>
				<div className={styles.panelToolbarActions}>
					{workspaceOptions && workspaceOptions.length > 0 && onCwdChange ? (
						<div className={styles.workspaceInline}>
							<span className={styles.workspaceInlineLabel}>{t.mWorkspaceLabel}</span>
							<SelectOption
								value={cwd}
								label={t.mWorkspaceLabel}
								options={workspaceOptions}
								onChange={onCwdChange}
								width={180}
							/>
						</div>
					) : null}
					<button
						type="button"
						className={styles.outlineBtn}
						disabled={loading || refreshing}
						aria-busy={refreshing || undefined}
						onClick={() => void load(true)}
					>
						<IconRefreshOutline14 size={13} className={refreshing ? styles.spinning : undefined} />
						<span>{t.mRefresh}</span>
					</button>
				</div>
			</div>

			{error ? (
				<div role="alert" className={styles.errorBanner}>
					<IconAlertCircle14 size={15} />
					<span className={styles.errorBannerText}>{error}</span>
				</div>
			) : null}
			{!loading && !error && anyFailed ? (
				<div role="status" className={styles.bannerWarn}>
					<span className={styles.bannerText}>{t.mInstalledPartialError}</span>
				</div>
			) : null}

			<div className={styles.statGrid} aria-busy={pendingAll || undefined}>
				{stats.map((stat) => (
					<button
						key={stat.id}
						type="button"
						className={styles.statCard}
						data-testid={`installed-stat-${stat.id}`}
						title={t.mStatView}
						onClick={() => onNavigate?.(stat.id)}
					>
						<span className={styles.statTop}>
							<span className={`${styles.statIcon} ${stat.tone}`} aria-hidden="true">
								{stat.icon}
							</span>
							<IconChevronRight14 size={15} className={styles.statArrow} />
						</span>
						<span className={styles.statLabel}>{stat.label}</span>
						<span className={styles.statValue}>{stat.value}</span>
						<span className={styles.statHint}>{stat.hint}</span>
					</button>
				))}
			</div>

			<div className={styles.overviewLists}>
				<section className={styles.overviewSection}>
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionHeading}>
							{t.mInstalledSectionMcp}
							<span className={styles.countBadge}>{mcpServers ? filteredServers.length : "—"}</span>
						</h3>
						<button type="button" className={styles.linkBtn} onClick={() => onNavigate?.("mcp")}>
							{t.mInstalledViewAll}
							<IconChevronRight14 size={12} />
						</button>
					</div>
					<div className={styles.listCard}>
						{!mcpServers && loading ? (
							<div className={styles.listPlaceholder} aria-busy="true">
								{t.mLoading}
							</div>
						) : !mcpServers ? (
							<div className={styles.listPlaceholder}>{t.mStatUnavailable}</div>
						) : mcpServers.length === 0 ? (
							<div className={styles.listPlaceholder}>{t.mInstalledNoMcp}</div>
						) : filteredServers.length === 0 ? (
							<div className={styles.listPlaceholder}>{t.mInstalledNoMatch}</div>
						) : (
							filteredServers.map((server) => (
								<div
									key={`${server.scope}:${server.name}`}
									className={styles.listRow}
									data-testid={`installed-mcp-${server.scope}-${server.name}`}
								>
									<div className={styles.listMain}>
										<span
											className={`${styles.listDot} ${server.effectiveEnabled ? styles.dotOn : styles.dotOff}`}
											aria-hidden="true"
										/>
										<div className={styles.listText}>
											<span className={styles.listName} title={server.name}>
												{server.name}
											</span>
											<span className={styles.listSub}>
												{`${server.transport === "http" ? t.mMcpTransportHttp : t.mMcpTransportStdio} · ${
													server.scope === "user" ? t.mScopeUserShort : t.mScopeProjectShort
												}`}
											</span>
										</div>
									</div>
									<span
										className={`${styles.badge} ${
											server.effectiveEnabled ? styles.badgeSuccess : styles.badgeMuted
										}`}
									>
										{server.effectiveEnabled ? t.mEnabled : t.mDisabled}
									</span>
								</div>
							))
						)}
					</div>
				</section>

				<section className={styles.overviewSection}>
					<div className={styles.sectionHeader}>
						<h3 className={styles.sectionHeading}>
							{t.mInstalledSectionPackages}
							<span className={styles.countBadge}>{packages ? filteredPackages.length : "—"}</span>
						</h3>
						<button type="button" className={styles.linkBtn} onClick={() => onNavigate?.("plugins")}>
							{t.mInstalledViewAll}
							<IconChevronRight14 size={12} />
						</button>
					</div>
					<div className={styles.listCard}>
						{!packages && loading ? (
							<div className={styles.listPlaceholder} aria-busy="true">
								{t.mLoading}
							</div>
						) : !packages ? (
							<div className={styles.listPlaceholder}>{t.mStatUnavailable}</div>
						) : packages.length === 0 ? (
							<div className={styles.listPlaceholder}>{t.mInstalledNoPackages}</div>
						) : filteredPackages.length === 0 ? (
							<div className={styles.listPlaceholder}>{t.mInstalledNoMatch}</div>
						) : (
							filteredPackages.map((pkg) => {
								const disabled = pkg.disabled === true;
								const shortName = packageShortName(pkg.source);
								return (
									<div
										key={`${pkg.scope}:${pkg.source}`}
										className={styles.listRow}
										data-testid={`installed-package-${pkg.scope}-${pkg.source}`}
									>
										<div className={styles.listMain}>
											<span
												className={`${styles.listDot} ${disabled ? styles.dotOff : styles.dotOn}`}
												aria-hidden="true"
											/>
											<div className={styles.listText}>
												<span className={styles.listName} title={shortName}>
													{shortName}
												</span>
												<span className={styles.listSub} title={pkg.source}>
													{pkg.source}
												</span>
											</div>
										</div>
										<span
											className={`${styles.badge} ${
												pkg.scope === "user" ? styles.badgeUser : styles.badgeProject
											}`}
										>
											{pkg.scope === "user" ? t.mScopeUserShort : t.mScopeProjectShort}
										</span>
										<span className={`${styles.badge} ${disabled ? styles.badgeMuted : styles.badgeSuccess}`}>
											{disabled ? t.mDisabled : t.mEnabled}
										</span>
									</div>
								);
							})
						)}
					</div>
				</section>
			</div>
		</div>
	);
}

interface OverviewStatItem {
	id: MarketplaceTabId;
	label: string;
	value: string;
	hint: string;
	icon: ReactNode;
	tone: string;
}
