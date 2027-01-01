"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clientFetch } from "@/lib/client-fetch";
import {
	IconAlertCircle14,
	IconChevronRight14,
	IconCloseOutline14,
	IconCubeOutline16,
	IconFileOutline16,
	IconOverviewOutline16,
	IconRefreshOutline14,
	IconSkillOutline16,
	IconWarningOutline16,
} from "@/components/icons";
import { SelectOption } from "@/components/settings/SharedControls";
import { useI18n } from "@/i18n";
import { useMarketplaceT } from "@/i18n-marketplace";
import type { MarketplaceTabId, McpServerView } from "@/lib/contracts/marketplace-settings";
import styles from "./InstalledOverviewPanel.module.css";

export interface InstalledOverviewPanelProps {
	cwd: string;
	workspaceOptions?: { value: string; label: string }[];
	onCwdChange?: (cwd: string) => void;
	query?: string;
	reloadSeq?: number;
	onNavigate?: (tab: MarketplaceTabId) => void;
	onOpenSkillFile?: (path: string, content: string) => void;
	onOpenTemplateFile?: (path: string, content: string, sourceCwd: string, editable?: boolean) => void;
}

type PluginScope = "user" | "project" | "temporary";
type PluginOrigin = "builtin" | "top-level" | "package";
type InstalledCategory = "mcp" | "skills" | "plugins" | "prompts";
type CategoryFilter = "all" | InstalledCategory;
type StatusFilter = "all" | "enabled" | "disabled";

interface InstalledSkillItem {
	name: string;
	description?: string;
	filePath: string;
	scope: string;
	origin?: string;
	sourceLabel?: string;
	disabled?: boolean;
}

interface InstalledTemplateItem {
	name: string;
	description?: string;
	argumentHint?: string;
	filePath: string;
	scope: string;
	origin?: string;
	sourceLabel?: string;
	disabled?: boolean;
	canToggle?: boolean;
	canEdit?: boolean;
	canDelete?: boolean;
}

interface InstalledPackageItem {
	source: string;
	scope: "user" | "project";
	disabled?: boolean;
	resources?: { extensions: number; skills: number; prompts: number; themes: number };
	types?: string[];
}

interface InstalledExtensionItem {
	name: string;
	path: string;
	disabled?: boolean;
	error?: string;
	scope?: PluginScope;
	origin?: PluginOrigin;
	sourceInfo?: { source: string; scope: PluginScope; origin: "package" | "top-level" };
}

interface Placement {
	scope: PluginScope;
	origin: PluginOrigin;
}

interface FailedFlags {
	mcp: boolean;
	skills: boolean;
	plugins: boolean;
	prompts: boolean;
}

interface PostResult {
	ok: boolean;
	data?: unknown;
	error?: string;
}

interface SectionState {
	id: InstalledCategory;
	title: string;
	icon: ReactNode;
	tone: string;
	failed: boolean;
	pending: boolean;
	total: number;
	filteredCount: number;
	emptyText: string;
	rows: ReactNode;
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

/**
 * 与 PluginsSection 保持一致：作用域（个人/项目）与来源（内置/本地/包）由服务端算好，
 * 缺失时按路径与 sourceInfo 兜底推断，避免旧快照或老字段在界面上渲染成空白。
 */
function placementOf(extension: InstalledExtensionItem): Placement {
	if (extension.scope && extension.origin) return { scope: extension.scope, origin: extension.origin };
	if (extension.path.startsWith("builtin:")) return { scope: "user", origin: "builtin" };
	if (extension.sourceInfo?.origin === "package") return { scope: extension.sourceInfo.scope, origin: "package" };
	return { scope: extension.sourceInfo?.scope ?? "user", origin: "top-level" };
}

function StateBadge({ enabled }: { enabled: boolean }) {
	const { t } = useMarketplaceT();
	return (
		<span className={`${styles.badge} ${enabled ? styles.badgeSuccess : styles.badgeMuted}`}>
			{enabled ? t.mEnabled : t.mDisabled}
		</span>
	);
}

function RowSwitch({
	label,
	checked,
	disabled,
	testId,
	onToggle,
}: {
	label: string;
	checked: boolean;
	disabled?: boolean;
	testId: string;
	onToggle: () => void;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			data-testid={testId}
			data-on={checked ? "true" : undefined}
			className={styles.switch}
			disabled={disabled}
			onClick={onToggle}
		>
			<span className={styles.switchThumb} aria-hidden="true" />
		</button>
	);
}

export function InstalledOverviewPanel({
	cwd,
	workspaceOptions,
	onCwdChange,
	query = "",
	reloadSeq = 0,
	onNavigate,
	onOpenSkillFile,
	onOpenTemplateFile,
}: InstalledOverviewPanelProps) {
	const { t } = useMarketplaceT();
	const { t: appT } = useI18n();

	const [mcpServers, setMcpServers] = useState<McpServerView[] | null>(null);
	const [skills, setSkills] = useState<InstalledSkillItem[] | null>(null);
	const [packages, setPackages] = useState<InstalledPackageItem[] | null>(null);
	const [extensions, setExtensions] = useState<InstalledExtensionItem[] | null>(null);
	const [templates, setTemplates] = useState<InstalledTemplateItem[] | null>(null);
	const [failed, setFailed] = useState<FailedFlags>(INITIAL_FAILED);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
	const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
	const [busyKey, setBusyKey] = useState<string | null>(null);

	const busyRef = useRef(false);
	const workspaceSeqRef = useRef(0);
	const loadSeqRef = useRef(0);

	const load = useCallback(
		async (showRefreshing: boolean) => {
			const workspaceSeq = workspaceSeqRef.current;
			const loadSeq = ++loadSeqRef.current;
			if (showRefreshing) {
				setRefreshing(true);
				setActionError(null);
			}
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
			setExtensions(
				nextFailed.plugins
					? null
					: Array.isArray(pluginsData!.extensions)
						? (pluginsData!.extensions as InstalledExtensionItem[])
						: [],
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
		busyRef.current = false;
		setMcpServers(null);
		setSkills(null);
		setPackages(null);
		setExtensions(null);
		setTemplates(null);
		setFailed(INITIAL_FAILED);
		setError(null);
		setActionError(null);
		setLoading(true);
		setRefreshing(false);
		setBusyKey(null);
		setCategoryFilter("all");
		setStatusFilter("all");
		return () => {
			workspaceSeqRef.current += 1;
			loadSeqRef.current += 1;
		};
	}, [cwd]);

	useEffect(() => {
		void load(false);
	}, [load, reloadSeq]);

	const postJson = useCallback(
		async (path: string, body: Record<string, unknown>): Promise<PostResult> => {
			try {
				const response = await clientFetch(path, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				});
				const result = (await response.json().catch(() => null)) as
					| { success?: boolean; data?: unknown; error?: string }
					| null;
				if (!result || result.success !== true) {
					return { ok: false, error: result?.error || t.mInstalledToggleError };
				}
				return { ok: true, data: result.data };
			} catch (failure) {
				return { ok: false, error: failure instanceof Error ? failure.message : t.mInstalledToggleError };
			}
		},
		[t.mInstalledToggleError],
	);

	const runToggle = async (key: string, path: string, body: Record<string, unknown>) => {
		if (busyRef.current) return;
		const workspaceSeq = workspaceSeqRef.current;
		busyRef.current = true;
		setBusyKey(key);
		setActionError(null);
		try {
			const result = await postJson(path, body);
			if (workspaceSeq !== workspaceSeqRef.current) return;
			if (!result.ok) {
				setActionError(t.mInstalledToggleError);
				return;
			}
			await load(false);
		} finally {
			if (workspaceSeq === workspaceSeqRef.current) {
				busyRef.current = false;
				setBusyKey(null);
			}
		}
	};

	const runRead = async (key: string, path: string, filePath: string, onContent: (content: string) => void) => {
		if (busyRef.current) return;
		const workspaceSeq = workspaceSeqRef.current;
		busyRef.current = true;
		setBusyKey(key);
		setActionError(null);
		try {
			const result = await postJson(path, { action: "read", filePath, cwd });
			if (workspaceSeq !== workspaceSeqRef.current) return;
			const data = result.data as { content?: unknown } | undefined;
			if (!result.ok || typeof data?.content !== "string") {
				setActionError(result.error || t.mInstalledToggleError);
				return;
			}
			onContent(data.content);
		} finally {
			if (workspaceSeq === workspaceSeqRef.current) {
				busyRef.current = false;
				setBusyKey(null);
			}
		}
	};

	const handleToggleMcp = async (server: McpServerView) => {
		await runToggle(`mcp:${server.scope}:${server.name}`, "/api/mcp", {
			action: "toggle",
			name: server.name,
			scope: server.scope,
			enabled: !server.effectiveEnabled,
			cwd,
			...(server.scope === "user" && server.projectOverrideEnabled !== undefined ? { projectOverride: true } : {}),
		});
	};

	const handleToggleSkill = async (skill: InstalledSkillItem) => {
		await runToggle(`skill:${skill.filePath}`, "/api/skills", {
			action: "toggle",
			filePath: skill.filePath,
			disabled: skill.disabled !== true,
			cwd,
		});
	};

	const handleTogglePackage = async (pkg: InstalledPackageItem) => {
		await runToggle(`package:${pkg.scope}:${pkg.source}`, "/api/plugins", {
			action: "toggle",
			kind: "package",
			source: pkg.source,
			scope: pkg.scope,
			disabled: pkg.disabled !== true,
			cwd,
		});
	};

	const handleToggleExtension = async (extension: InstalledExtensionItem) => {
		await runToggle(`extension:${extension.path}`, "/api/plugins", {
			action: "toggle",
			kind: "extension",
			path: extension.path,
			disabled: extension.disabled !== true,
			cwd,
		});
	};

	const handleToggleTemplate = async (template: InstalledTemplateItem) => {
		await runToggle(`template:${template.filePath}`, "/api/prompt-templates", {
			action: "toggle",
			filePath: template.filePath,
			disabled: template.disabled !== true,
			cwd,
		});
	};

	const handleOpenSkill = async (skill: InstalledSkillItem) => {
		if (!onOpenSkillFile) return;
		await runRead(`skill:${skill.filePath}`, "/api/skills", skill.filePath, (content) => {
			onOpenSkillFile(skill.filePath, content);
		});
	};

	const handleOpenTemplate = async (template: InstalledTemplateItem) => {
		if (!onOpenTemplateFile) return;
		await runRead(`template:${template.filePath}`, "/api/prompt-templates", template.filePath, (content) => {
			onOpenTemplateFile(
				template.filePath,
				content,
				cwd,
				Boolean(template.canEdit ?? template.canDelete),
			);
		});
	};

	const normalizedQuery = query.trim().toLowerCase();

	const matchesStatus = useCallback(
		(enabled: boolean) => statusFilter === "all" || (statusFilter === "enabled" ? enabled : !enabled),
		[statusFilter],
	);

	// 包带入的扩展由所属扩展包行代表，只单独展示内置与本地扩展，避免重复计数。
	const standaloneExtensions = useMemo(
		() => (extensions ?? []).filter((extension) => placementOf(extension).origin !== "package"),
		[extensions],
	);

	const filteredMcp = useMemo(
		() =>
			(mcpServers ?? []).filter((server) => {
				if (!matchesStatus(server.effectiveEnabled)) return false;
				if (!normalizedQuery) return true;
				const haystack = `${server.name} ${server.description ?? ""} ${server.command ?? ""} ${(server.args ?? []).join(" ")} ${server.url ?? ""} ${server.transport} ${server.scope}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[mcpServers, normalizedQuery, matchesStatus],
	);

	const filteredSkills = useMemo(
		() =>
			(skills ?? []).filter((skill) => {
				if (!matchesStatus(skill.disabled !== true)) return false;
				if (!normalizedQuery) return true;
				const haystack = `${skill.name} ${skill.description ?? ""} ${skill.filePath} ${skill.scope} ${skill.sourceLabel ?? ""}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[skills, normalizedQuery, matchesStatus],
	);

	const filteredPackages = useMemo(
		() =>
			(packages ?? []).filter((pkg) => {
				if (!matchesStatus(pkg.disabled !== true)) return false;
				if (!normalizedQuery) return true;
				const haystack = `${packageShortName(pkg.source)} ${pkg.source} ${pkg.scope}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[packages, normalizedQuery, matchesStatus],
	);

	const filteredExtensions = useMemo(
		() =>
			standaloneExtensions.filter((extension) => {
				if (!matchesStatus(extension.disabled !== true)) return false;
				if (!normalizedQuery) return true;
				const placement = placementOf(extension);
				const originLabel =
					placement.origin === "builtin"
						? t.mInstalledOriginBuiltin
						: placement.origin === "package"
							? t.mInstalledOriginPackage
							: t.mInstalledOriginLocal;
				const haystack = `${extension.name} ${extension.path} ${originLabel} ${placement.origin} ${placement.scope} ${extension.error ?? ""}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[standaloneExtensions, normalizedQuery, matchesStatus, t.mInstalledOriginBuiltin, t.mInstalledOriginPackage, t.mInstalledOriginLocal],
	);

	const filteredTemplates = useMemo(
		() =>
			(templates ?? []).filter((template) => {
				if (!matchesStatus(template.disabled !== true)) return false;
				if (!normalizedQuery) return true;
				const haystack = `${template.name} ${template.description ?? ""} ${template.filePath} ${template.scope} ${template.sourceLabel ?? ""}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[templates, normalizedQuery, matchesStatus],
	);

	const scopeShortLabel = useCallback(
		(scope: string) =>
			scope === "project"
				? t.mScopeProjectShort
				: scope === "temporary"
					? appT.skillScopeTemporary
					: t.mScopeUserShort,
		[t.mScopeProjectShort, t.mScopeUserShort, appT.skillScopeTemporary],
	);

	const originLabelOf = useCallback(
		(origin: PluginOrigin) =>
			origin === "builtin"
				? t.mInstalledOriginBuiltin
				: origin === "package"
					? t.mInstalledOriginPackage
					: t.mInstalledOriginLocal,
		[t.mInstalledOriginBuiltin, t.mInstalledOriginPackage, t.mInstalledOriginLocal],
	);

	const scopeBadgeClass = (scope: string) =>
		scope === "project"
			? styles.badgeScopeProject
			: scope === "temporary"
				? styles.badgeMuted
				: styles.badgeScopeUser;

	const renderSwitch = (
		key: string,
		label: string,
		checked: boolean,
		onToggle: () => void,
		extraDisabled = false,
	) => (
		<RowSwitch
			testId={`installed-toggle-${key}`}
			label={label}
			checked={checked}
			disabled={extraDisabled || busyKey === key}
			onToggle={onToggle}
		/>
	);

	const mcpRows = filteredMcp.map((server) => {
		const key = `mcp:${server.scope}:${server.name}`;
		const enabled = server.effectiveEnabled;
		const invalid = Boolean(server.invalidError);
		const subtitle = [
			server.transport === "http" ? t.mMcpTransportHttp : t.mMcpTransportStdio,
			scopeShortLabel(server.scope),
			server.url || server.command || "",
		]
			.filter(Boolean)
			.join(" · ");
		return (
			<div
				key={key}
				className={styles.row}
				data-testid={`installed-mcp-${server.scope}-${server.name}`}
				data-disabled={!enabled ? "true" : undefined}
			>
				<span
					className={`${styles.statusDot} ${invalid ? styles.dotError : enabled ? styles.dotOn : styles.dotOff}`}
					aria-hidden="true"
				/>
				<div className={styles.rowMain}>
					<div className={styles.rowTitleLine}>
						<span className={styles.rowName} title={server.name}>
							{server.name}
						</span>
						<StateBadge enabled={enabled} />
						<span className={`${styles.badge} ${scopeBadgeClass(server.scope)}`}>
							{scopeShortLabel(server.scope)}
						</span>
						{server.projectOverrideEnabled !== undefined ? (
							<span
								className={`${styles.badge} ${styles.badgeOverride}`}
								title={t.mMcpProjectOverrideDesc}
							>
								{t.mMcpProjectOverrideBadge}
							</span>
						) : null}
						{invalid ? (
							<span className={`${styles.badge} ${styles.badgeDanger}`}>{t.mMcpInvalidTitle}</span>
						) : null}
					</div>
					<span className={styles.rowSub} title={subtitle}>
						{subtitle}
					</span>
					{server.invalidError ? <span className={styles.rowError}>{server.invalidError}</span> : null}
				</div>
				<div className={styles.rowActions}>
					<button type="button" className={styles.rowBtn} onClick={() => onNavigate?.("mcp")}>
						{t.mInstalledManage}
					</button>
					{renderSwitch(key, server.name, enabled, () => void handleToggleMcp(server))}
				</div>
			</div>
		);
	});

	const skillRows = filteredSkills.map((skill) => {
		const key = `skill:${skill.filePath}`;
		const enabled = skill.disabled !== true;
		const subtitle = skill.description || skill.filePath;
		return (
			<div
				key={key}
				className={styles.row}
				data-testid={`installed-skill-${skill.scope}-${skill.name}`}
				data-disabled={!enabled ? "true" : undefined}
			>
				<span className={`${styles.statusDot} ${enabled ? styles.dotOn : styles.dotOff}`} aria-hidden="true" />
				<div className={styles.rowMain}>
					<div className={styles.rowTitleLine}>
						<span className={styles.rowName} title={skill.name}>
							{skill.name}
						</span>
						<StateBadge enabled={enabled} />
						<span className={`${styles.badge} ${scopeBadgeClass(skill.scope)}`}>
							{scopeShortLabel(skill.scope)}
						</span>
						{skill.origin === "package" ? (
							<span className={`${styles.badge} ${styles.badgeOriginPackage}`}>
								{t.mInstalledOriginPackage}
							</span>
						) : null}
					</div>
					<span className={styles.rowSub} title={skill.filePath}>
						{subtitle}
					</span>
				</div>
				<div className={styles.rowActions}>
					{onOpenSkillFile ? (
						<button
							type="button"
							className={styles.rowBtn}
							disabled={busyKey === key}
							onClick={() => void handleOpenSkill(skill)}
						>
							{t.mInstalledOpenFile}
						</button>
					) : null}
					<button type="button" className={styles.rowBtn} onClick={() => onNavigate?.("skills")}>
						{t.mInstalledManage}
					</button>
					{renderSwitch(key, skill.name, enabled, () => void handleToggleSkill(skill))}
				</div>
			</div>
		);
	});

	const extensionRows = filteredExtensions.map((extension) => {
		const key = `extension:${extension.path}`;
		const enabled = extension.disabled !== true;
		const placement = placementOf(extension);
		const originClass =
			placement.origin === "builtin"
				? styles.badgeOriginBuiltin
				: placement.origin === "package"
					? styles.badgeOriginPackage
					: styles.badgeOriginLocal;
		return (
			<div
				key={key}
				className={styles.row}
				data-testid={`installed-extension-${placement.scope}-${extension.name}`}
				data-disabled={!enabled ? "true" : undefined}
			>
				<span
					className={`${styles.statusDot} ${extension.error ? styles.dotError : enabled ? styles.dotOn : styles.dotOff}`}
					aria-hidden="true"
				/>
				<div className={styles.rowMain}>
					<div className={styles.rowTitleLine}>
						<span className={styles.rowName} title={extension.name}>
							{extension.name}
						</span>
						<StateBadge enabled={enabled} />
						<span className={`${styles.badge} ${originClass}`}>{originLabelOf(placement.origin)}</span>
						<span className={`${styles.badge} ${scopeBadgeClass(placement.scope)}`}>
							{scopeShortLabel(placement.scope)}
						</span>
					</div>
					<span className={`${styles.rowSub} ${styles.rowSubMono}`} title={extension.path}>
						{extension.path}
					</span>
					{extension.error ? <span className={styles.rowError}>{extension.error}</span> : null}
				</div>
				<div className={styles.rowActions}>
					<button type="button" className={styles.rowBtn} onClick={() => onNavigate?.("plugins")}>
						{t.mInstalledManage}
					</button>
					{renderSwitch(key, extension.name, enabled, () => void handleToggleExtension(extension))}
				</div>
			</div>
		);
	});

	const packageRows = filteredPackages.map((pkg) => {
		const key = `package:${pkg.scope}:${pkg.source}`;
		const enabled = pkg.disabled !== true;
		const shortName = packageShortName(pkg.source);
		return (
			<div
				key={key}
				className={styles.row}
				data-testid={`installed-package-${pkg.scope}-${pkg.source}`}
				data-disabled={!enabled ? "true" : undefined}
			>
				<span className={`${styles.statusDot} ${enabled ? styles.dotOn : styles.dotOff}`} aria-hidden="true" />
				<div className={styles.rowMain}>
					<div className={styles.rowTitleLine}>
						<span className={styles.rowName} title={shortName}>
							{shortName}
						</span>
						<StateBadge enabled={enabled} />
						<span className={`${styles.badge} ${styles.badgeOriginPackage}`}>
							{t.mInstalledOriginPackage}
						</span>
						<span className={`${styles.badge} ${scopeBadgeClass(pkg.scope)}`}>
							{scopeShortLabel(pkg.scope)}
						</span>
					</div>
					<span className={`${styles.rowSub} ${styles.rowSubMono}`} title={pkg.source}>
						{pkg.source}
					</span>
				</div>
				<div className={styles.rowActions}>
					<button type="button" className={styles.rowBtn} onClick={() => onNavigate?.("plugins")}>
						{t.mInstalledManage}
					</button>
					{renderSwitch(key, shortName, enabled, () => void handleTogglePackage(pkg))}
				</div>
			</div>
		);
	});

	const templateRows = filteredTemplates.map((template) => {
		const key = `template:${template.filePath}`;
		const enabled = template.disabled !== true;
		const canToggle = template.canToggle !== false;
		const subtitle = template.description || template.filePath;
		return (
			<div
				key={key}
				className={styles.row}
				data-testid={`installed-template-${template.scope}-${template.name}`}
				data-disabled={!enabled ? "true" : undefined}
			>
				<span className={`${styles.statusDot} ${enabled ? styles.dotOn : styles.dotOff}`} aria-hidden="true" />
				<div className={styles.rowMain}>
					<div className={styles.rowTitleLine}>
						<span className={styles.rowName} title={template.name}>
							{template.name}
						</span>
						<StateBadge enabled={enabled} />
						<span className={`${styles.badge} ${scopeBadgeClass(template.scope)}`}>
							{scopeShortLabel(template.scope)}
						</span>
						{template.origin === "package" ? (
							<span className={`${styles.badge} ${styles.badgeOriginPackage}`}>
								{t.mInstalledOriginPackage}
							</span>
						) : null}
					</div>
					<span className={styles.rowSub} title={template.filePath}>
						{subtitle}
					</span>
				</div>
				<div className={styles.rowActions}>
					{onOpenTemplateFile ? (
						<button
							type="button"
							className={styles.rowBtn}
							disabled={busyKey === key}
							onClick={() => void handleOpenTemplate(template)}
						>
							{t.mInstalledOpenFile}
						</button>
					) : null}
					<button type="button" className={styles.rowBtn} onClick={() => onNavigate?.("prompts")}>
						{t.mInstalledManage}
					</button>
					{renderSwitch(key, template.name, enabled, () => void handleToggleTemplate(template), !canToggle)}
				</div>
			</div>
		);
	});

	const pluginRows = [...extensionRows, ...packageRows];

	const mcpTotal = mcpServers ? mcpServers.length : 0;
	const skillsTotal = skills ? skills.length : 0;
	const pluginsTotal = (packages ? packages.length : 0) + standaloneExtensions.length;
	const promptsTotal = templates ? templates.length : 0;

	const totalLoaded = mcpTotal + skillsTotal + pluginsTotal + promptsTotal;
	const enabledCount =
		(mcpServers ? mcpServers.filter((server) => server.effectiveEnabled).length : 0) +
		(skills ? skills.filter((skill) => skill.disabled !== true).length : 0) +
		(packages ? packages.filter((pkg) => pkg.disabled !== true).length : 0) +
		standaloneExtensions.filter((extension) => extension.disabled !== true).length +
		(templates ? templates.filter((template) => template.disabled !== true).length : 0);

	const anyFailed = failed.mcp || failed.skills || failed.plugins || failed.prompts;
	const pendingAll =
		loading &&
		mcpServers === null &&
		skills === null &&
		packages === null &&
		extensions === null &&
		templates === null;
	const hasActiveFilter = normalizedQuery.length > 0 || statusFilter !== "all";

	const showCategory = (id: InstalledCategory) => categoryFilter === "all" || categoryFilter === id;
	const visibleMatchedTotal =
		(showCategory("mcp") ? filteredMcp.length : 0) +
		(showCategory("skills") ? filteredSkills.length : 0) +
		(showCategory("plugins") ? filteredPackages.length + filteredExtensions.length : 0) +
		(showCategory("prompts") ? filteredTemplates.length : 0);

	const showEmptyState =
		!loading && !anyFailed && categoryFilter === "all" && (totalLoaded === 0 || visibleMatchedTotal === 0);
	const emptyStateText =
		totalLoaded === 0 && !hasActiveFilter ? t.mInstalledEmptyAll : t.mInstalledEmptyFiltered;

	const summaryText = pendingAll
		? "…"
		: t.mInstalledSummary.replace("{total}", String(totalLoaded)).replace("{enabled}", String(enabledCount));

	const pillCount = (value: number | null, isFailed: boolean): string => {
		if (isFailed) return "—";
		if (value === null) return pendingAll ? "…" : "—";
		return String(value);
	};

	const categoryFilters: { id: CategoryFilter; label: string; count: string }[] = [
		{ id: "all", label: t.mInstalledFilterAll, count: pendingAll ? "…" : String(totalLoaded) },
		{ id: "mcp", label: t.mInstalledFilterMcp, count: pillCount(mcpServers ? mcpServers.length : null, failed.mcp) },
		{
			id: "skills",
			label: t.mInstalledFilterSkills,
			count: pillCount(skills ? skills.length : null, failed.skills),
		},
		{
			id: "plugins",
			label: t.mInstalledFilterExtensions,
			count: pillCount(packages ? packages.length + standaloneExtensions.length : null, failed.plugins),
		},
		{
			id: "prompts",
			label: t.mInstalledFilterPrompts,
			count: pillCount(templates ? templates.length : null, failed.prompts),
		},
	];

	const statusOptions: { id: StatusFilter; label: string }[] = [
		{ id: "all", label: t.mInstalledStatusAll },
		{ id: "enabled", label: t.mInstalledStatusEnabled },
		{ id: "disabled", label: t.mInstalledStatusDisabled },
	];

	const sections: SectionState[] = [
		{
			id: "mcp",
			title: t.mInstalledSectionMcp,
			icon: <IconMcpPlug16 size={13} />,
			tone: styles.toneTeal,
			failed: failed.mcp,
			pending: loading && mcpServers === null,
			total: mcpTotal,
			filteredCount: filteredMcp.length,
			emptyText: t.mInstalledNoMcp,
			rows: mcpRows,
		},
		{
			id: "skills",
			title: t.mInstalledSectionSkills,
			icon: <IconSkillOutline16 size={13} />,
			tone: styles.toneBlue,
			failed: failed.skills,
			pending: loading && skills === null,
			total: skillsTotal,
			filteredCount: filteredSkills.length,
			emptyText: t.mInstalledNoSkills,
			rows: skillRows,
		},
		{
			id: "plugins",
			title: t.mInstalledSectionExtensions,
			icon: <IconCubeOutline16 size={13} />,
			tone: styles.toneAmber,
			failed: failed.plugins,
			pending: loading && packages === null && extensions === null,
			total: pluginsTotal,
			filteredCount: filteredExtensions.length + filteredPackages.length,
			emptyText: t.mInstalledNoExtensions,
			rows: pluginRows,
		},
		{
			id: "prompts",
			title: t.mInstalledSectionPrompts,
			icon: <IconFileOutline16 size={13} />,
			tone: styles.toneViolet,
			failed: failed.prompts,
			pending: loading && templates === null,
			total: promptsTotal,
			filteredCount: filteredTemplates.length,
			emptyText: t.mInstalledNoPrompts,
			rows: templateRows,
		},
	];

	const renderSection = (section: SectionState) => {
		const { id, title, icon, tone, failed: isFailed, pending, total, filteredCount, emptyText, rows } = section;
		const collapsed = pending || isFailed || total === 0;
		const state = isFailed
			? "failed"
			: pending
				? "loading"
				: total === 0
					? "empty"
					: filteredCount === 0
						? "no-match"
						: "ready";
		const hint = isFailed ? t.mStatUnavailable : pending ? t.mLoading : total === 0 ? emptyText : null;
		const countText = isFailed ? "—" : pending ? "…" : String(filteredCount);
		return (
			<section
				key={id}
				className={`${styles.section} ${collapsed ? styles.sectionCollapsed : ""}`}
				data-testid={`installed-section-${id}`}
				data-state={state}
				aria-busy={pending || undefined}
			>
				<div className={styles.sectionHeader}>
					<div className={styles.sectionTitleGroup}>
						<span className={`${styles.sectionIcon} ${tone}`} aria-hidden="true">
							{icon}
						</span>
						<h3 className={styles.sectionTitle}>{title}</h3>
						<span className={styles.countBadge} data-testid={`installed-count-${id}`}>
							{countText}
						</span>
						{hint ? (
							<span className={`${styles.sectionHint} ${isFailed ? styles.sectionHintDanger : ""}`}>
								{hint}
							</span>
						) : null}
					</div>
					<button
						type="button"
						className={styles.manageAllBtn}
						onClick={() => onNavigate?.(id)}
					>
						{t.mInstalledViewAll}
						<IconChevronRight14 size={12} />
					</button>
				</div>
				{!collapsed ? (
					filteredCount === 0 ? (
						<div className={styles.listCard}>
							<div className={styles.noMatchRow}>{t.mInstalledNoMatch}</div>
						</div>
					) : (
						<div className={styles.listCard}>{rows}</div>
					)
				) : null}
			</section>
		);
	};

	return (
		<div className={styles.panel} data-testid="installed-overview">
			<div className={styles.header}>
				<div className={styles.headerLeft}>
					<div className={styles.titleRow}>
						<h2 className={styles.heading}>{t.mInstalledTitle}</h2>
						<span className={styles.summaryPill} data-testid="installed-summary">
							{summaryText}
						</span>
					</div>
					<p className={styles.subtitle}>{t.mInstalledDesc}</p>
				</div>
				<div className={styles.headerActions}>
					{workspaceOptions && workspaceOptions.length > 0 && onCwdChange ? (
						<div className={styles.workspaceInline}>
							<span className={styles.workspaceLabel}>{t.mWorkspaceLabel}</span>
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
						className={styles.refreshBtn}
						disabled={loading || refreshing}
						aria-busy={refreshing || undefined}
						onClick={() => void load(true)}
					>
						<IconRefreshOutline14 size={13} className={refreshing ? styles.spinning : undefined} />
						<span>{t.mRefresh}</span>
					</button>
				</div>
			</div>

			<div className={styles.filterBar}>
				<div role="tablist" aria-label={t.mTabsAria} className={styles.filterPills}>
					{categoryFilters.map((item) => {
						const active = categoryFilter === item.id;
						return (
							<button
								key={item.id}
								type="button"
								role="tab"
								aria-selected={active}
								data-active={active ? "true" : undefined}
								className={styles.filterPill}
								data-testid={`installed-filter-${item.id}`}
								onClick={() => setCategoryFilter(item.id)}
							>
								<span>{item.label}</span>
								<span className={styles.filterCount}>{item.count}</span>
							</button>
						);
					})}
				</div>
				<div
					role="group"
					aria-label={`${t.mEnabled} / ${t.mDisabled}`}
					className={styles.statusSegment}
				>
					{statusOptions.map((option) => {
						const active = statusFilter === option.id;
						return (
							<button
								key={option.id}
								type="button"
								aria-pressed={active}
								data-active={active ? "true" : undefined}
								className={styles.statusBtn}
								data-testid={`installed-status-${option.id}`}
								onClick={() => setStatusFilter(option.id)}
							>
								{option.label}
							</button>
						);
					})}
				</div>
			</div>

			{error ? (
				<div role="alert" className={`${styles.banner} ${styles.bannerError}`} data-testid="installed-all-error">
					<span className={styles.bannerIcon} aria-hidden="true">
						<IconAlertCircle14 size={14} />
					</span>
					<span className={styles.bannerText}>{error}</span>
				</div>
			) : null}
			{!loading && !error && anyFailed ? (
				<div
					role="status"
					className={`${styles.banner} ${styles.bannerWarn}`}
					data-testid="installed-partial-error"
				>
					<span className={styles.bannerIcon} aria-hidden="true">
						<IconWarningOutline16 size={14} />
					</span>
					<span className={styles.bannerText}>{t.mInstalledPartialError}</span>
				</div>
			) : null}
			{actionError ? (
				<div
					role="alert"
					className={`${styles.banner} ${styles.bannerError}`}
					data-testid="installed-action-error"
				>
					<span className={styles.bannerIcon} aria-hidden="true">
						<IconAlertCircle14 size={14} />
					</span>
					<span className={styles.bannerText}>{actionError}</span>
					<button
						type="button"
						className={styles.bannerDismiss}
						aria-label={t.mClose}
						onClick={() => setActionError(null)}
					>
						<IconCloseOutline14 size={12} />
					</button>
				</div>
			) : null}

			{showEmptyState ? (
				<div className={styles.emptyState} data-testid="installed-empty-state">
					<span className={styles.emptyStateIcon} aria-hidden="true">
						<IconOverviewOutline16 size={19} />
					</span>
					<p className={styles.emptyStateText}>{emptyStateText}</p>
				</div>
			) : (
				<div className={styles.sections}>
					{sections.filter((section) => showCategory(section.id)).map((section) => renderSection(section))}
				</div>
			)}
		</div>
	);
}

export default InstalledOverviewPanel;
