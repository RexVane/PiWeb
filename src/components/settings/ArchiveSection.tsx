"use client";

/**
 * 归档管理（设置里的一节）：自动归档开关与保留时长，加上按项目分组的已归档会话列表。
 * 列表数据来自 GET /api/sessions?archived=only；取消归档走已有的 /api/workspaces，
 * 永久删除走 /api/session-archive（服务端只对已归档会话放行）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconSearchOutline16 } from "@/components/icons";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import { AUTO_ARCHIVE_OPTIONS_DAYS, type AutoArchivePolicy } from "@/lib/archive-policy";
import { UNGROUPED_ARCHIVE_KEY, buildArchiveGroups, type ArchiveGroup, type ArchiveSessionRow, type ArchiveSort } from "@/lib/archive-groups";
import { clientFetch } from "@/lib/client-fetch";
import { notifySessionsChanged } from "@/lib/session-change-events";
import type { SessionSummary } from "@/lib/types";
import { htmlLangOf, localizeApiError, useI18n } from "@/i18n";
import { ArchiveGroupCard } from "./ArchiveGroupCard";
import { SelectOption } from "./SharedControls";
import styles from "./ArchiveSection.module.css";

const POST = { method: "POST", headers: { "Content-Type": "application/json" } };

/** 把词典里的 {占位符} 换成实际值。 */
function fill(template: string, values: Record<string, string | number>): string {
	return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

/** 数量为 1 时用词典里的单数词条（…1），沿用仓库里 webSourcesCount / webSourcesCount1 的约定。 */
const countText = (count: number, many: string, one: string) => fill(count === 1 ? one : many, { count });

interface ArchiveRegistry {
	aliases?: Record<string, string>;
	removedWorkspaces?: string[];
	autoArchive?: AutoArchivePolicy;
}

export function ArchiveSection({ onOpenSession }: { onOpenSession?: (path: string) => void } = {}) {
	const { t, lang } = useI18n();
	const { confirm, confirmDialog } = useConfirmDialog();
	const [sessions, setSessions] = useState<SessionSummary[]>([]);
	const [aliases, setAliases] = useState<Record<string, string>>({});
	const [removedWorkspaces, setRemovedWorkspaces] = useState<string[]>([]);
	const [policy, setPolicy] = useState<AutoArchivePolicy | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [notice, setNotice] = useState<{ error?: boolean; text: string } | null>(null);
	const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<ArchiveSort>("updated");
	const [project, setProject] = useState("");
	const loadSeq = useRef(0);
	const busyRef = useRef(false);
	// 请求与批次里用最新的词典，但切换语言不该触发重新请求。
	const textRef = useRef({ t, lang });
	textRef.current = { t, lang };

	const load = useCallback(async () => {
		const seq = ++loadSeq.current;
		try {
			const response = await clientFetch("/api/sessions?archived=only");
			const body = await response.json();
			if (!response.ok || !body.success) throw new Error(localizeApiError(textRef.current.lang, body.errorCode, textRef.current.t.archiveLoadFailed));
			if (seq !== loadSeq.current) return;
			const data = body.data ?? {};
			const registry: ArchiveRegistry = data.workspaceRegistry ?? {};
			setSessions(Array.isArray(data.sessions) ? data.sessions : []);
			setAliases(registry.aliases ?? {});
			setRemovedWorkspaces(registry.removedWorkspaces ?? []);
			if (registry.autoArchive) setPolicy(registry.autoArchive);
			setLoadError(null);
		} catch (error) {
			if (seq === loadSeq.current) setLoadError(error instanceof Error ? error.message : String(error));
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const savePolicy = useCallback(async (next: AutoArchivePolicy) => {
		setSaving(true);
		try {
			const response = await clientFetch("/api/session-archive", { ...POST, body: JSON.stringify({ action: "setAutoArchive", enabled: next.enabled, olderThanDays: next.olderThanDays }) });
			const body = await response.json();
			if (!response.ok || !body.success) throw new Error(localizeApiError(textRef.current.lang, body.errorCode, textRef.current.t.archiveSettingsFailed));
			setPolicy(body.data.autoArchive);
			// 打开开关会立刻扫一轮：把这一轮的结果告诉用户，并刷新下面的列表。
			const archivedNow = Number(body.data.archivedNow) || 0;
			const { t: text } = textRef.current;
			setNotice(next.enabled ? { text: archivedNow > 0 ? countText(archivedNow, text.archiveScanArchived, text.archiveScanArchived1) : text.archiveScanNone } : null);
			if (archivedNow > 0) await load();
		} catch (error) {
			setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
		} finally {
			setSaving(false);
		}
	}, [load]);

	const dropPaths = useCallback((paths: readonly string[]) => {
		const gone = new Set(paths);
		setSessions((previous) => previous.filter((session) => !gone.has(session.path)));
	}, []);

	/** 逐条执行、成功的行即时消失。同一时间只跑一个批次，目标集合在调用时就已经定下。 */
	const runBatch = useCallback(async (
		rows: readonly ArchiveSessionRow[],
		request: (sessionPath: string) => Promise<void>,
		summary: (ok: number) => string,
	) => {
		if (busyRef.current || rows.length === 0) return;
		busyRef.current = true;
		const { t: text } = textRef.current;
		let ok = 0;
		let failed = 0;
		try {
			for (const [index, row] of rows.entries()) {
				setProgress({ done: index, total: rows.length });
				try {
					await request(row.path);
					ok += 1;
					dropPaths([row.path]);
				} catch {
					failed += 1;
				}
			}
		} finally {
			busyRef.current = false;
			setProgress(null);
		}
		// 批次结束才通知一次，别让侧栏每处理一条就重新拉一遍列表。
		if (ok) notifySessionsChanged();
		setNotice(failed ? { error: true, text: fill(text.archiveBatchPartial, { ok, failed }) } : { text: summary(ok) });
		void load();
	}, [dropPaths, load]);

	const unarchive = useCallback(async (rows: ArchiveSessionRow[]) => {
		const { t: text, lang: language } = textRef.current;
		await runBatch(rows, async (sessionPath) => {
			const response = await clientFetch("/api/workspaces", { ...POST, body: JSON.stringify({ action: "forgetSession", path: sessionPath }) });
			const body = await response.json();
			if (!response.ok || !body.success) throw new Error(localizeApiError(language, body.errorCode, text.archiveUnarchiveFailed));
		}, (ok) => countText(ok, text.archiveUnarchivedResult, text.archiveUnarchivedResult1));
	}, [runBatch]);

	const deleteForever = useCallback(async (rows: ArchiveSessionRow[]) => {
		if (busyRef.current || rows.length === 0) return;
		const { t: text, lang: language } = textRef.current;
		// 确认框写明确切数量；确认后只处理这一批。
		const confirmed = await confirm(rows.length === 1
			? { title: text.archiveRowDelete, message: fill(text.archiveDeleteOneConfirm, { name: rows[0].title }), confirmLabel: text.archiveRowDelete }
			: { title: text.archiveRowDelete, message: fill(text.archiveDeleteManyConfirm, { count: rows.length }), confirmLabel: text.archiveRowDelete });
		if (!confirmed) return;
		await runBatch(rows, async (sessionPath) => {
			const response = await clientFetch("/api/session-archive", { ...POST, body: JSON.stringify({ action: "deleteForever", path: sessionPath }) });
			const body = await response.json();
			if (!response.ok || !body.success) throw new Error(localizeApiError(language, body.errorCode));
		}, (ok) => countText(ok, text.archiveDeletedResult, text.archiveDeletedResult1));
	}, [confirm, runBatch]);

	const allGroups = useMemo(
		() => buildArchiveGroups(sessions, { sort, aliases, removedWorkspaces }),
		[sessions, sort, aliases, removedWorkspaces],
	);
	const totalCount = useMemo(
		() => allGroups.reduce((sum, group) => sum + group.sessions.length, 0),
		[allGroups],
	);
	// 被筛选的项目已经没有已归档会话时，退回「所有项目」。
	const activeProject = project && allGroups.some((group) => group.key === project) ? project : "";
	const groups = useMemo(
		() => buildArchiveGroups(sessions, { query, sort, project: activeProject, aliases, removedWorkspaces }),
		[sessions, query, sort, activeProject, aliases, removedWorkspaces],
	);
	const filtered = query.trim() !== "" || activeProject !== "";
	const matched = groups.flatMap((group) => group.sessions);
	const groupName = (group: ArchiveGroup) => (group.key === UNGROUPED_ARCHIVE_KEY ? t.archiveUngrouped : group.name);
	const projectOptions = [
		{ value: "", label: t.archiveAllProjects },
		...allGroups.map((group) => ({ value: group.key, label: groupName(group) })),
	];
	const dayOptions = AUTO_ARCHIVE_OPTIONS_DAYS.map((days) => ({ value: String(days), label: fill(t.archiveAfterDays, { days }) }));
	if (policy && !dayOptions.some((option) => option.value === String(policy.olderThanDays))) {
		dayOptions.push({ value: String(policy.olderThanDays), label: fill(t.archiveAfterDays, { days: policy.olderThanDays }) });
	}
	const sortOptions = [{ value: "updated", label: t.archiveSortUpdated }, { value: "created", label: t.archiveSortCreated }];
	const busy = progress !== null;

	return (
		<div>
			{confirmDialog}
			<div role="group" aria-label={t.archiveAutoTitle} className={styles.card}>
				<div className={styles.cardRow}>
					<div className={styles.cardText}>
						<div className={styles.cardTitle}>{t.archiveAutoTitle}</div>
						<p className={styles.cardDesc}>{t.archiveAutoDesc}</p>
					</div>
					<button
						type="button"
						className="liq-sw flex-none"
						role="switch"
						aria-label={t.archiveAutoTitle}
						aria-checked={policy?.enabled ?? false}
						data-on={policy?.enabled ? "true" : undefined}
						disabled={!policy || saving}
						onClick={() => policy && void savePolicy({ enabled: !policy.enabled, olderThanDays: policy.olderThanDays })}
					>
						<span className="liq-thumb" />
					</button>
				</div>
				<div className={styles.cardRow}>
					<div className={styles.cardText}>
						<div className={styles.cardTitle}>{t.archiveRetention}</div>
						<p className={styles.cardDesc}>{t.archiveRetentionDesc}</p>
					</div>
					<SelectOption
						label={t.archiveRetention}
						value={String(policy?.olderThanDays ?? "")}
						options={dayOptions}
						onChange={(value) => policy && void savePolicy({ enabled: policy.enabled, olderThanDays: Number(value) })}
						width={140}
						disabled={!policy || saving}
					/>
				</div>
			</div>
			{notice && (
				<p role={notice.error ? "alert" : "status"} className={`${styles.status} ${notice.error ? styles.statusError : ""}`}>{notice.text}</p>
			)}

			<div className={styles.sectionHead}>
				<h3 className={styles.sectionTitle}>
					{t.archiveListTitle}
					<span className={styles.sectionCount}>{countText(totalCount, t.archiveSessionCount, t.archiveSessionCount1)}</span>
				</h3>
				{/* 有搜索或项目筛选时，「全部永久删除」只作用于筛出来的会话 */}
				<button
					type="button"
					className={`pw-btn-danger ${styles.deleteAll}`}
					data-filtered={filtered ? "true" : undefined}
					disabled={matched.length === 0 || busy}
					onClick={() => void deleteForever(matched)}
				>
					{filtered ? t.archiveDeleteFiltered : t.archiveDeleteAll}
				</button>
			</div>
			<div className={styles.filters}>
				<div className={`isx-search ${styles.search}`}>
					<IconSearchOutline16
						size={15}
						className="isx-search-icon pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2"
						style={{ color: "var(--dsw-label-caption)" }}
					/>
					<input
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t.archiveSearchPlaceholder}
						aria-label={t.archiveSearchPlaceholder}
						className="w-full rounded-lg outline-none"
						style={{ paddingLeft: 36, paddingRight: 12 }}
					/>
				</div>
				<span className={styles.filterLabel}>{t.archiveSortLabel}</span>
				<SelectOption label={t.archiveSortLabel} value={sort} options={sortOptions} onChange={(value) => setSort(value === "created" ? "created" : "updated")} width={112} />
				<SelectOption label={t.archiveAllProjects} value={activeProject} options={projectOptions} onChange={setProject} width={150} />
			</div>
			{loadError ? (
				<p role="alert" className={`${styles.status} ${styles.statusError}`}>
					{loadError}{" "}
					<button type="button" className="pw-chip" onClick={() => void load()}>{t.retry}</button>
				</p>
			) : groups.length === 0 ? (
				<p className={styles.empty}>{totalCount === 0 ? t.archiveEmpty : t.archiveEmptyFiltered}</p>
			) : (
				groups.map((group) => (
					<ArchiveGroupCard
						key={group.key}
						group={group}
						name={groupName(group)}
						countLabel={countText(group.sessions.length, t.archiveSessionCount, t.archiveSessionCount1)}
						sort={sort}
						locale={htmlLangOf(lang)}
						busy={busy}
						t={t}
						onOpenSession={onOpenSession}
						onUnarchive={(rows) => void unarchive(rows)}
						onDelete={(rows) => void deleteForever(rows)}
					/>
				))
			)}
			{progress && (
				<p role="status" className={styles.status}>{fill(t.archiveBusy, { done: progress.done, total: progress.total })}</p>
			)}
		</div>
	);
}
