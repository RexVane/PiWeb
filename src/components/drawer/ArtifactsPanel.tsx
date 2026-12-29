"use client";

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { IconChevronDown14, IconFileOutline16, IconRefreshOutline14 } from "@/components/icons";
import { useArtifactsT } from "@/i18n-artifacts";
import { safeLocalStorage } from "@/lib/browser-storage";
import { clientFetch } from "@/lib/client-fetch";
import {
	ARTIFACT_READ_STORAGE_KEY,
	artifactProjectKey,
	artifactProjectLabel,
	compactArtifactProjectPath,
	deriveArtifactsForProject,
	deriveCurrentSessionToolFiles,
	markArtifactRead,
	mergeGrowthRounds,
	parseArtifactReadMap,
	parseGrowthApiResponse,
	sortDrawerArtifacts,
	type ArtifactReadMap,
	type ArtifactScope,
	type ArtifactVersion,
	type DrawerArtifact,
	type ProjectGrowthData,
} from "@/lib/drawer-artifacts";
import { formatRelativeAgo } from "@/lib/kettu-board-client";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { GrowthRound, WebMessage } from "@/lib/types";
import css from "./ArtifactsPanel.module.css";

export interface ArtifactsPanelProps {
	cwd: string;
	sessionPath: string;
	knownCwds: readonly string[];
	rounds: readonly GrowthRound[];
	messages: WebMessage[];
	tools: Record<string, OverviewToolSnapshot>;
	onOpenArtifact: (cwd: string, path: string, tree?: string) => void;
	refreshKey?: string | number;
}

const SCOPES: readonly ArtifactScope[] = ["session", "project", "computer"];
const FETCH_CONCURRENCY = 4;
const EMPTY_ROUNDS: readonly GrowthRound[] = [];
const EMPTY_MESSAGES: WebMessage[] = [];
const EMPTY_TOOLS: Record<string, OverviewToolSnapshot> = {};
const EMPTY_KNOWN_CWDS: readonly string[] = [];

interface ProjectLoadState {
	status: "loading" | "ready" | "error";
	data?: ProjectGrowthData;
	error?: string;
}

interface NoticeItem {
	key: string;
	tone: "info" | "error";
	text: string;
	detail?: string;
	loading?: boolean;
	actionLabel?: string;
	onAction?: () => void;
}

interface RowLabels {
	unread: string;
	latestVersion: string;
	versionsToggle: string;
	versionsList: string;
	openVersion: string;
	justNow: string;
	minutesAgo: string;
	hoursAgo: string;
	daysAgo: string;
}

function errorMessageOf(error: unknown): string {
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === "string" && error.trim()) return error;
	return "";
}

async function runWithConcurrency<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
	let index = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (index < items.length) {
			const item = items[index];
			index += 1;
			if (item !== undefined) await worker(item);
		}
	});
	await Promise.all(workers);
}

function ArtifactRow({
	artifact,
	detail,
	readVersion,
	now,
	labels,
	onOpenLatest,
	onOpenVersion,
}: {
	artifact: DrawerArtifact;
	detail: string;
	readVersion: number | undefined;
	now: number;
	labels: RowLabels;
	onOpenLatest: (artifact: DrawerArtifact) => void;
	onOpenVersion: (artifact: DrawerArtifact, version: ArtifactVersion) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const versionsId = useId().replace(/:/g, "");
	const unread = readVersion !== undefined && artifact.version > readVersion;
	const relativeLabels = {
		justNow: labels.justNow,
		minutesAgo: labels.minutesAgo,
		hoursAgo: labels.hoursAgo,
		daysAgo: labels.daysAgo,
	};
	const age = artifact.latestTs ? formatRelativeAgo(artifact.latestTs, now, relativeLabels) : "";
	const titlePath = artifact.projectCwd
		? `${artifact.projectCwd.replace(/\\/g, "/").replace(/\/+$/, "")}/${artifact.path}`
		: artifact.path;
	const title = artifact.latestFrom ? `${titlePath} (${artifact.latestFrom} → ${artifact.path})` : titlePath;
	const hasVersions = artifact.versions.length > 1;
	const rowAriaLabel = [
		artifact.fileName,
		detail,
		artifact.version > 0 ? `v${artifact.version}` : "",
		age,
		unread ? labels.unread : "",
	].filter(Boolean).join(" · ");
	const openLatest = () => onOpenLatest(artifact);

	return (
		<li className={css.item} data-testid="artifact-row" data-path={artifact.path} data-project={artifact.projectCwd}>
			<div className={css.row} onClick={openLatest} title={title}>
				<button
					type="button"
					className={css.rowMain}
					data-testid="artifact-open"
					aria-label={rowAriaLabel}
					onClick={(event) => {
						event.stopPropagation();
						openLatest();
					}}
				>
					<span className={css.iconTile} aria-hidden="true">
						<IconFileOutline16 size={15} />
					</span>
					<span className={css.text}>
						<span className={css.name}>{artifact.fileName}</span>
						{detail && <span className={css.detail}>{detail}</span>}
					</span>
				</button>
				<div className={css.meta}>
					{unread && (
						<span
							className={css.unreadDot}
							data-testid="artifact-unread"
							role="img"
							aria-label={labels.unread}
							title={labels.unread}
						/>
					)}
					{artifact.version > 0 && (
						hasVersions ? (
							<button
								type="button"
								className={css.versionBtn}
								data-testid="artifact-versions-toggle"
								aria-expanded={expanded}
								aria-controls={expanded ? versionsId : undefined}
								aria-label={labels.versionsToggle.replace("{n}", String(artifact.version))}
								onClick={(event) => {
									event.stopPropagation();
									setExpanded((value) => !value);
								}}
							>
								<span>{`v${artifact.version}`}</span>
								<IconChevronDown14 size={10} className={css.chevron} aria-hidden="true" />
							</button>
						) : (
							<span className={css.versionText}>{`v${artifact.version}`}</span>
						)
					)}
					{artifact.version > 0 && age && <span className={css.separator} aria-hidden="true">·</span>}
					{age && <span className={css.age}>{age}</span>}
				</div>
			</div>
			{expanded && hasVersions && (
				<div id={versionsId} className={css.versions} role="group" aria-label={labels.versionsList}>
					{[...artifact.versions].reverse().map((version) => {
						const versionAge = version.ts ? formatRelativeAgo(version.ts, now, relativeLabels) : "";
						const isLatest = version.version === artifact.version;
						const openLabel = labels.openVersion.replace("{n}", String(version.version));
						return (
							<button
								key={`${version.commit}-${version.tree}-${version.version}`}
								type="button"
								className={css.versionItem}
								data-testid="artifact-version"
								data-version={version.version}
								data-current={isLatest ? "true" : undefined}
								aria-label={`${openLabel} · ${artifact.fileName}`}
								onClick={() => onOpenVersion(artifact, version)}
							>
								<span className={css.versionNumber}>{`v${version.version}`}</span>
								{isLatest && <span className={css.versionLatest}>{labels.latestVersion}</span>}
								<span className={css.versionAge}>{versionAge}</span>
							</button>
						);
					})}
				</div>
			)}
		</li>
	);
}

export const ArtifactsPanel = memo(function ArtifactsPanel({
	cwd,
	sessionPath,
	knownCwds,
	rounds,
	messages,
	tools,
	onOpenArtifact,
	refreshKey,
}: ArtifactsPanelProps) {
	const { t } = useArtifactsT();
	const baseId = useId().replace(/:/g, "");
	const [scope, setScope] = useState<ArtifactScope>("session");
	const [projectState, setProjectState] = useState<Record<string, ProjectLoadState>>({});
	const [readRecords, setReadRecords] = useState<ArtifactReadMap>({});
	const readRecordsRef = useRef<ArtifactReadMap>({});
	const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const cacheRef = useRef<Map<string, ProjectGrowthData>>(new Map());
	const controllersRef = useRef<Map<string, AbortController>>(new Map());
	const epochRef = useRef(0);
	const refreshKeyRef = useRef(refreshKey);

	const cwdValue = typeof cwd === "string" ? cwd.trim() : "";
	const sessionPathValue = typeof sessionPath === "string" ? sessionPath.trim() : "";
	const currentProjectKey = artifactProjectKey(cwdValue);

	useEffect(() => {
		const parsed = parseArtifactReadMap(safeLocalStorage.getItem(ARTIFACT_READ_STORAGE_KEY));
		readRecordsRef.current = parsed;
		setReadRecords(parsed);
	}, []);

	const recordRead = useCallback((key: string, version: number) => {
		const next = markArtifactRead(readRecordsRef.current, key, version);
		if (next === readRecordsRef.current) return;
		readRecordsRef.current = next;
		setReadRecords(next);
		safeLocalStorage.setItem(ARTIFACT_READ_STORAGE_KEY, JSON.stringify(next));
	}, []);

	const normalizedKnownCwds = useMemo(() => {
		const seen = new Set<string>();
		const list: string[] = [];
		for (const raw of knownCwds ?? EMPTY_KNOWN_CWDS) {
			if (typeof raw !== "string") continue;
			const value = raw.trim();
			if (!value) continue;
			const key = artifactProjectKey(value);
			if (!key || seen.has(key)) continue;
			seen.add(key);
			list.push(value);
		}
		return list;
	}, [knownCwds]);
	const knownCwdsKey = normalizedKnownCwds.join("\n");
	const knownCwdsRef = useRef(normalizedKnownCwds);
	knownCwdsRef.current = normalizedKnownCwds;

	const sessionRounds = useMemo(
		() => (sessionPathValue ? (rounds ?? EMPTY_ROUNDS) : EMPTY_ROUNDS),
		[rounds, sessionPathValue],
	);
	const sessionHasRecordedRounds = useMemo(
		() => sessionRounds.some((item) => item.kind === "round" && !item.initial),
		[sessionRounds],
	);
	const sessionToolFiles = useMemo(
		() => deriveCurrentSessionToolFiles({
			cwd: cwdValue,
			sessionPath: sessionPathValue,
			messages: messages ?? EMPTY_MESSAGES,
			tools: tools ?? EMPTY_TOOLS,
		}),
		[cwdValue, sessionPathValue, messages, tools],
	);
	const sessionArtifacts = useMemo(
		() => deriveArtifactsForProject({ cwd: cwdValue, rounds: sessionRounds, toolFiles: sessionToolFiles }),
		[cwdValue, sessionRounds, sessionToolFiles],
	);

	const projectLoad = currentProjectKey ? projectState[currentProjectKey] : undefined;
	const projectReadyData = projectLoad?.status === "ready" ? projectLoad.data : undefined;
	const projectData = projectLoad?.data;
	const projectRounds = useMemo(
		() => mergeGrowthRounds(projectData?.rounds ?? EMPTY_ROUNDS, sessionRounds),
		[projectData, sessionRounds],
	);
	const projectArtifacts = useMemo(
		() => deriveArtifactsForProject({ cwd: cwdValue, rounds: projectRounds, toolFiles: sessionToolFiles }),
		[cwdValue, projectRounds, sessionToolFiles],
	);
	const projectLoading = Boolean(cwdValue) && (projectLoad?.status === "loading" || !projectLoad);

	const computerCwds = useMemo(() => {
		const list = [...normalizedKnownCwds];
		if (cwdValue && !list.some((item) => artifactProjectKey(item) === currentProjectKey)) list.push(cwdValue);
		return list;
	}, [normalizedKnownCwds, cwdValue, currentProjectKey]);

	const computerArtifacts = useMemo(() => {
		const all: DrawerArtifact[] = [];
		for (const projectCwd of computerCwds) {
			const key = artifactProjectKey(projectCwd);
			const load = projectState[key];
			const fetchedRounds = load?.data?.rounds ?? EMPTY_ROUNDS;
			const isCurrent = key === currentProjectKey;
			const roundsForProject = isCurrent ? mergeGrowthRounds(fetchedRounds, sessionRounds) : fetchedRounds;
			const toolFiles = isCurrent ? sessionToolFiles : [];
			all.push(...deriveArtifactsForProject({ cwd: projectCwd, rounds: roundsForProject, toolFiles }));
		}
		return sortDrawerArtifacts(all);
	}, [computerCwds, projectState, currentProjectKey, sessionRounds, sessionToolFiles]);

	const projectLabels = useMemo(() => {
		const counts = new Map<string, number>();
		for (const projectCwd of computerCwds) {
			const label = artifactProjectLabel(projectCwd);
			counts.set(label, (counts.get(label) ?? 0) + 1);
		}
		const labels = new Map<string, string>();
		for (const projectCwd of computerCwds) {
			const key = artifactProjectKey(projectCwd);
			const label = artifactProjectLabel(projectCwd);
			labels.set(key, (counts.get(label) ?? 0) > 1 ? compactArtifactProjectPath(projectCwd) : label);
		}
		return labels;
	}, [computerCwds]);

	const abortAll = useCallback(() => {
		for (const controller of controllersRef.current.values()) controller.abort();
		controllersRef.current.clear();
	}, []);

	const loadProject = useCallback(async (projectCwd: string, epoch: number, force = false): Promise<void> => {
		const key = artifactProjectKey(projectCwd);
		if (!key) return;
		if (!force) {
			const cached = cacheRef.current.get(key);
			if (cached) {
				setProjectState((prev) => ({ ...prev, [key]: { status: "ready", data: cached } }));
				return;
			}
			if (controllersRef.current.has(key)) return;
		}
		const existing = controllersRef.current.get(key);
		if (existing) {
			existing.abort();
			controllersRef.current.delete(key);
		}
		const controller = new AbortController();
		controllersRef.current.set(key, controller);
		setProjectState((prev) => {
			const previousData = prev[key]?.data;
			return { ...prev, [key]: { status: "loading", ...(previousData ? { data: previousData } : {}) } };
		});
		try {
			const response = await clientFetch(`/api/growth?cwd=${encodeURIComponent(projectCwd)}`, {
				signal: controller.signal,
				cache: "no-store",
			});
			const payload: unknown = await response.json();
			if (controller.signal.aborted || epoch !== epochRef.current) return;
			if (!response.ok) {
				let message = `HTTP ${response.status}`;
				try {
					parseGrowthApiResponse(payload);
				} catch (error) {
					const detail = errorMessageOf(error);
					if (detail) message = detail;
				}
				throw new Error(message);
			}
			const data = parseGrowthApiResponse(payload);
			if (controller.signal.aborted || epoch !== epochRef.current) return;
			cacheRef.current.set(key, data);
			setProjectState((prev) => ({ ...prev, [key]: { status: "ready", data } }));
		} catch (error) {
			if (controller.signal.aborted || epoch !== epochRef.current) return;
			const message = errorMessageOf(error);
			setProjectState((prev) => {
				const previousData = prev[key]?.data;
				return { ...prev, [key]: { status: "error", error: message, ...(previousData ? { data: previousData } : {}) } };
			});
		} finally {
			if (controllersRef.current.get(key) === controller) controllersRef.current.delete(key);
		}
	}, []);

	const retryProjects = useCallback((targets: readonly string[]) => {
		const epoch = epochRef.current;
		const seen = new Set<string>();
		const unique: string[] = [];
		for (const target of targets) {
			const key = artifactProjectKey(target);
			if (!key || seen.has(key)) continue;
			seen.add(key);
			unique.push(target);
		}
		void runWithConcurrency(unique, FETCH_CONCURRENCY, async (target) => {
			const key = artifactProjectKey(target);
			cacheRef.current.delete(key);
			await loadProject(target, epoch, true);
		});
	}, [loadProject]);

	const networkCwd = scope === "project" ? cwdValue : "";
	const networkKnownKey = scope === "computer" ? knownCwdsKey : "";
	useEffect(() => {
		if (refreshKeyRef.current !== refreshKey) {
			refreshKeyRef.current = refreshKey;
			cacheRef.current.clear();
			setProjectState({});
		}
		epochRef.current += 1;
		const epoch = epochRef.current;
		abortAll();
		if (scope === "project") {
			if (networkCwd) void loadProject(networkCwd, epoch);
		} else if (scope === "computer") {
			void runWithConcurrency(knownCwdsRef.current, FETCH_CONCURRENCY, (target) => loadProject(target, epoch));
		}
		return () => {
			epochRef.current += 1;
			abortAll();
		};
	}, [scope, networkCwd, networkKnownKey, refreshKey, abortAll, loadProject]);

	const failedProjectCwds = useMemo(
		() => normalizedKnownCwds.filter((item) => projectState[artifactProjectKey(item)]?.status === "error"),
		[normalizedKnownCwds, projectState],
	);
	const retryProject = useCallback(() => {
		if (cwdValue) retryProjects([cwdValue]);
	}, [cwdValue, retryProjects]);
	const retryFailedProjects = useCallback(() => {
		if (failedProjectCwds.length > 0) retryProjects(failedProjectCwds);
	}, [failedProjectCwds, retryProjects]);

	const openLatest = useCallback((artifact: DrawerArtifact) => {
		recordRead(artifact.key, artifact.version);
		onOpenArtifact(artifact.projectCwd, artifact.path, artifact.latestTree);
	}, [onOpenArtifact, recordRead]);
	const openVersion = useCallback((artifact: DrawerArtifact, version: ArtifactVersion) => {
		recordRead(artifact.key, version.version);
		onOpenArtifact(artifact.projectCwd, artifact.path, version.tree);
	}, [onOpenArtifact, recordRead]);

	const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		let nextIndex: number | null = null;
		if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % SCOPES.length;
		else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + SCOPES.length) % SCOPES.length;
		else if (event.key === "Home") nextIndex = 0;
		else if (event.key === "End") nextIndex = SCOPES.length - 1;
		if (nextIndex === null) return;
		event.preventDefault();
		setScope(SCOPES[nextIndex]!);
		tabRefs.current[nextIndex]?.focus();
	};

	const scopeLabels: Record<ArtifactScope, string> = {
		session: t("artifactsScopeSession"),
		project: t("artifactsScopeProject"),
		computer: t("artifactsScopeComputer"),
	};
	const rowLabels = useMemo<RowLabels>(() => ({
		unread: t("artifactsUnread"),
		latestVersion: t("artifactsLatestVersion"),
		versionsToggle: t("artifactsVersionsToggle"),
		versionsList: t("artifactsVersionsList"),
		openVersion: t("artifactsOpenVersion"),
		justNow: t("artifactsJustNow"),
		minutesAgo: t("artifactsMinutesAgo"),
		hoursAgo: t("artifactsHoursAgo"),
		daysAgo: t("artifactsDaysAgo"),
	}), [t]);

	const computerLoading = normalizedKnownCwds.some((item) => {
		const load = projectState[artifactProjectKey(item)];
		return !load || load.status === "loading";
	});
	const artifacts = scope === "session" ? sessionArtifacts : scope === "project" ? projectArtifacts : computerArtifacts;
	const now = Date.now();

	const notices: NoticeItem[] = [];
	if (scope === "session") {
		if (sessionPathValue && sessionArtifacts.length > 0 && sessionArtifacts.every((item) => item.version === 0)) {
			notices.push({ key: "session-no-snapshot", tone: "info", text: t("artifactsNoSnapshotSession") });
		}
	} else if (scope === "project") {
		if (cwdValue) {
			if (projectLoading) {
				notices.push({ key: "project-loading", tone: "info", text: t("artifactsLoading"), loading: true });
			}
			if (projectLoad?.status === "error") {
				notices.push({
					key: "project-error",
					tone: "error",
					text: t("artifactsLoadFailed"),
					detail: projectLoad.error,
					actionLabel: t("artifactsRetry"),
					onAction: retryProject,
				});
			}
			if (projectReadyData?.available === false) {
				notices.push({ key: "project-git-unavailable", tone: "error", text: t("artifactsGitUnavailable") });
			} else if (projectReadyData && projectReadyData.hasSnapshot === false && projectArtifacts.length > 0) {
				notices.push({ key: "project-no-snapshot", tone: "info", text: t("artifactsNoSnapshotSession") });
			}
		}
	} else {
		if (computerLoading) {
			notices.push({ key: "computer-loading", tone: "info", text: t("artifactsLoading"), loading: true });
		}
		if (failedProjectCwds.length > 0) {
			const firstError = projectState[artifactProjectKey(failedProjectCwds[0] ?? "")]?.error;
			notices.push({
				key: "computer-errors",
				tone: "error",
				text: t("artifactsPartialErrors", { n: failedProjectCwds.length }),
				detail: firstError,
				actionLabel: t("artifactsRetry"),
				onAction: retryFailedProjects,
			});
		}
		if (computerArtifacts.length > 0 && computerArtifacts.every((item) => item.version === 0)) {
			notices.push({ key: "computer-no-snapshot", tone: "info", text: t("artifactsNoSnapshotSession") });
		}
	}

	let emptyState: ReactNode = null;
	if (scope === "session") {
		if (!sessionPathValue) {
			emptyState = (
				<div className={css.state} data-testid="artifacts-no-session" role="status">
					<span className={css.stateTitle}>{t("artifactsNoSession")}</span>
				</div>
			);
		} else if (sessionArtifacts.length === 0) {
			emptyState = (
				<div className={css.state} data-testid="artifacts-empty" role="status">
					<span className={css.stateTitle}>{t("artifactsEmptySession")}</span>
					{!sessionHasRecordedRounds && <span className={css.stateHint}>{t("artifactsNoSnapshot")}</span>}
				</div>
			);
		}
	} else if (scope === "project") {
		if (!cwdValue) {
			emptyState = (
				<div className={css.state} data-testid="artifacts-no-project" role="status">
					<span className={css.stateTitle}>{t("artifactsNoProject")}</span>
				</div>
			);
		} else if (projectArtifacts.length === 0 && !projectLoading && projectReadyData && projectReadyData.available !== false) {
			if (projectReadyData.hasSnapshot === false) {
				emptyState = (
					<div className={css.state} data-testid="artifacts-empty" role="status">
						<span className={css.stateTitle}>{t("artifactsProjectNoHistory")}</span>
					</div>
				);
			} else {
				emptyState = (
					<div className={css.state} data-testid="artifacts-empty" role="status">
						<span className={css.stateTitle}>{t("artifactsEmptyProject")}</span>
					</div>
				);
			}
		}
	} else if (computerCwds.length === 0) {
		emptyState = (
			<div className={css.state} data-testid="artifacts-no-projects" role="status">
				<span className={css.stateTitle}>{t("artifactsNoKnownProjects")}</span>
			</div>
		);
	} else if (computerArtifacts.length === 0 && !computerLoading && failedProjectCwds.length === 0) {
		const readyData = normalizedKnownCwds
			.map((item) => projectState[artifactProjectKey(item)])
			.filter((load): load is ProjectLoadState & { data: ProjectGrowthData } => load?.status === "ready" && Boolean(load.data))
			.map((load) => load.data);
		if (readyData.length > 0 && readyData.every((data) => !data.available)) {
			emptyState = (
				<div className={css.state} data-testid="artifacts-empty" role="status">
					<span className={css.stateTitle}>{t("artifactsGitUnavailable")}</span>
				</div>
			);
		} else if (readyData.length > 0 && readyData.every((data) => !data.hasSnapshot)) {
			emptyState = (
				<div className={css.state} data-testid="artifacts-empty" role="status">
					<span className={css.stateTitle}>{t("artifactsNoSnapshot")}</span>
				</div>
			);
		} else {
			emptyState = (
				<div className={css.state} data-testid="artifacts-empty" role="status">
					<span className={css.stateTitle}>{t("artifactsEmptyComputer")}</span>
				</div>
			);
		}
	}

	const detailFor = (artifact: DrawerArtifact): string => {
		if (scope === "computer") {
			const label = projectLabels.get(artifactProjectKey(artifact.projectCwd)) ?? artifact.projectLabel;
			return [label, artifact.dirPath].filter(Boolean).join(" · ");
		}
		return artifact.dirPath;
	};

	return (
		<div className={css.root} data-testid="artifacts-panel" data-scope={scope}>
			<div className={css.scopeTabs} role="tablist" aria-label={t("artifactsScopeLabel")}>
				{SCOPES.map((item, index) => (
					<button
						key={item}
						ref={(node) => {
							tabRefs.current[index] = node;
						}}
						type="button"
						role="tab"
						id={`${baseId}-tab-${item}`}
						aria-selected={scope === item}
						aria-controls={`${baseId}-panel`}
						tabIndex={scope === item ? 0 : -1}
						className={css.scopeTab}
						data-testid={`artifacts-scope-${item}`}
						onClick={() => setScope(item)}
						onKeyDown={(event) => handleTabKeyDown(event, index)}
					>
						<span className={css.scopeTabLabel}>{scopeLabels[item]}</span>
					</button>
				))}
			</div>
			<div
				id={`${baseId}-panel`}
				role="tabpanel"
				aria-labelledby={`${baseId}-tab-${scope}`}
				className={css.panel}
			>
				{notices.map((notice) => (
					<div
						key={notice.key}
						className={css.notice}
						data-tone={notice.tone}
						data-testid="artifacts-notice"
						role={notice.tone === "error" ? "alert" : "status"}
					>
						{notice.loading && <IconRefreshOutline14 size={13} className={css.spinner} aria-hidden="true" />}
						<div className={css.noticeBody}>
							<span className={css.noticeText}>{notice.text}</span>
							{notice.detail && <span className={css.noticeDetail}>{notice.detail}</span>}
						</div>
						{notice.actionLabel && notice.onAction && (
							<button type="button" className={css.retryBtn} onClick={notice.onAction}>
								{notice.actionLabel}
							</button>
						)}
					</div>
				))}
				{emptyState}
				{artifacts.length > 0 && (
					<ul className={css.list} data-testid="artifacts-list">
						{artifacts.map((artifact) => (
							<ArtifactRow
								key={artifact.key}
								artifact={artifact}
								detail={detailFor(artifact)}
								readVersion={readRecords[artifact.key]}
								now={now}
								labels={rowLabels}
								onOpenLatest={openLatest}
								onOpenVersion={openVersion}
							/>
						))}
					</ul>
				)}
			</div>
		</div>
	);
});
