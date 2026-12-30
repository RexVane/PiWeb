"use client";

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { IconChevronDown14, IconFileOutline16 } from "@/components/icons";
import { useArtifactsT } from "@/i18n-artifacts";
import { safeLocalStorage } from "@/lib/browser-storage";
import {
	ARTIFACT_READ_STORAGE_KEY,
	deriveArtifactsForProject,
	deriveCurrentSessionToolFiles,
	markArtifactRead,
	parseArtifactReadMap,
	type ArtifactReadMap,
	type ArtifactVersion,
	type DrawerArtifact,
} from "@/lib/drawer-artifacts";
import { formatRelativeAgo } from "@/lib/kettu-board-client";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { GrowthRound, WebMessage } from "@/lib/types";
import css from "./ArtifactsPanel.module.css";

export interface ArtifactsPanelProps {
	cwd: string;
	sessionPath: string;
	knownCwds?: readonly string[];
	rounds?: readonly GrowthRound[];
	messages: WebMessage[];
	tools: Record<string, OverviewToolSnapshot>;
	onOpenArtifact: (cwd: string, path: string, tree?: string) => void;
	refreshKey?: string | number;
}

const EMPTY_ROUNDS: readonly GrowthRound[] = [];
const EMPTY_MESSAGES: WebMessage[] = [];
const EMPTY_TOOLS: Record<string, OverviewToolSnapshot> = {};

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

/**
 * 产物面板仅展示当前会话产生的文件产物（不发起 /api/growth 请求、不显示作用域切换与快照横幅）。
 */
export const ArtifactsPanel = memo(function ArtifactsPanel({
	cwd,
	sessionPath,
	rounds,
	messages,
	tools,
	onOpenArtifact,
}: ArtifactsPanelProps) {
	const { t } = useArtifactsT();
	const [readRecords, setReadRecords] = useState<ArtifactReadMap>({});
	const readRecordsRef = useRef<ArtifactReadMap>({});

	const cwdValue = typeof cwd === "string" ? cwd.trim() : "";
	const sessionPathValue = typeof sessionPath === "string" ? sessionPath.trim() : "";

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

	const sessionRounds = useMemo(
		() => (sessionPathValue ? (rounds ?? EMPTY_ROUNDS) : EMPTY_ROUNDS),
		[rounds, sessionPathValue],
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
	const artifacts = useMemo(
		() => deriveArtifactsForProject({ cwd: cwdValue, rounds: sessionRounds, toolFiles: sessionToolFiles }),
		[cwdValue, sessionRounds, sessionToolFiles],
	);

	const openLatest = useCallback((artifact: DrawerArtifact) => {
		recordRead(artifact.key, artifact.version);
		onOpenArtifact(artifact.projectCwd, artifact.path, artifact.latestTree);
	}, [onOpenArtifact, recordRead]);
	const openVersion = useCallback((artifact: DrawerArtifact, version: ArtifactVersion) => {
		recordRead(artifact.key, version.version);
		onOpenArtifact(artifact.projectCwd, artifact.path, version.tree);
	}, [onOpenArtifact, recordRead]);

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

	const now = Date.now();

	let emptyState: ReactNode = null;
	if (!sessionPathValue) {
		emptyState = (
			<div className={css.state} data-testid="artifacts-no-session" role="status">
				<span className={css.stateTitle}>{t("artifactsNoSession")}</span>
			</div>
		);
	} else if (artifacts.length === 0) {
		emptyState = (
			<div className={css.state} data-testid="artifacts-empty" role="status">
				<span className={css.stateTitle}>{t("artifactsEmptySession")}</span>
			</div>
		);
	}

	return (
		<div className={css.root} data-testid="artifacts-panel" data-scope="session">
			<div className={css.panel}>
				{emptyState}
				{artifacts.length > 0 && (
					<ul className={css.list} data-testid="artifacts-list">
						{artifacts.map((artifact) => (
							<ArtifactRow
								key={artifact.key}
								artifact={artifact}
								detail={artifact.dirPath}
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
