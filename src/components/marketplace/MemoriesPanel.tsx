"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	IconAlertCircle14,
	IconChevronDown14,
	IconCloseOutline14,
	IconPlusOutline16,
	IconRefreshOutline14,
	IconWarningOutline16,
} from "@/components/icons";
import { SelectOption } from "@/components/settings/SharedControls";
import { useDialog } from "@/hooks/useDialog";
import { useMarketplaceT, type MarketplaceDict } from "@/i18n-marketplace";
import { clientFetch } from "@/lib/client-fetch";
import {
	MEMORY_CHANGED_EVENT,
	MEMORY_CONFIG_DEFAULTS,
	type MemoryConfig,
	type MemoryEntry,
	type MemoryLayer,
	type MemoryListPayload,
	type MemoryProjectGroup,
} from "@/lib/contracts/memory";
import styles from "./MemoriesPanel.module.css";

export interface MemoriesPanelProps {
	cwd: string;
	workspaceOptions?: { value: string; label: string }[];
	getWorkspaceName?: (cwd: string) => string;
	query?: string;
	reloadSeq?: number;
}

type ScopeFilter = "all" | "project" | "global";

interface WorkspaceItem {
	cwd: string;
	name: string;
	entries: MemoryEntry[];
	isCurrent: boolean;
}

type EditorState =
	| { mode: "create"; layer: MemoryLayer; cwd: string }
	| { mode: "edit"; layer: MemoryLayer; cwd: string; entry: MemoryEntry };

interface ApiResult {
	success?: boolean;
	data?: unknown;
	error?: string;
	errorCode?: string;
}

async function readApiResult(response: Response): Promise<ApiResult | null> {
	return (await response.json().catch(() => null)) as ApiResult | null;
}

function mergeConfig(raw: unknown): MemoryConfig {
	const value = raw && typeof raw === "object" ? (raw as Partial<MemoryConfig>) : {};
	return {
		enabled: typeof value.enabled === "boolean" ? value.enabled : MEMORY_CONFIG_DEFAULTS.enabled,
		writeMode:
			value.writeMode === "confirm" || value.writeMode === "auto"
				? value.writeMode
				: MEMORY_CONFIG_DEFAULTS.writeMode,
		maxEntriesPerLayer:
			typeof value.maxEntriesPerLayer === "number" && Number.isFinite(value.maxEntriesPerLayer)
				? value.maxEntriesPerLayer
				: MEMORY_CONFIG_DEFAULTS.maxEntriesPerLayer,
	};
}

function normalizePayload(raw: Record<string, unknown>, fallbackCwd: string): MemoryListPayload {
	const global = Array.isArray(raw.global) ? (raw.global as MemoryEntry[]) : [];
	const projects = Array.isArray(raw.projects)
		? (raw.projects as MemoryProjectGroup[])
				.filter((group) => group && typeof group.cwd === "string" && group.cwd.length > 0)
				.map((group) => ({
					...group,
					name: typeof group.name === "string" && group.name ? group.name : group.cwd,
					workspaceKey: typeof group.workspaceKey === "string" && group.workspaceKey ? group.workspaceKey : group.cwd,
					entries: Array.isArray(group.entries) ? group.entries : [],
				}))
		: [];
	const currentCwd = typeof raw.currentCwd === "string" && raw.currentCwd ? raw.currentCwd : fallbackCwd;
	const storageRoot = typeof raw.storageRoot === "string" ? raw.storageRoot : "";
	return { config: mergeConfig(raw.config), global, projects, currentCwd, storageRoot };
}

function formatUpdatedAt(value: string, t: MarketplaceDict): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return t.mMemoryUpdatedAt.replace("{time}", value);
	try {
		const formatted = new Intl.DateTimeFormat(undefined, {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
		}).format(date);
		return t.mMemoryUpdatedAt.replace("{time}", formatted);
	} catch {
		return t.mMemoryUpdatedAt.replace("{time}", value);
	}
}

function MemoryEditorDialog({
	mode,
	layer: initialLayer,
	cwd: initialCwd,
	entry,
	workspaceItems,
	t,
	onClose,
	onSaved,
}: {
	mode: "create" | "edit";
	layer: MemoryLayer;
	cwd: string;
	entry?: MemoryEntry;
	workspaceItems: WorkspaceItem[];
	t: MarketplaceDict;
	onClose: () => void;
	onSaved: (result: { entry?: MemoryEntry; undoToken?: string; layer: MemoryLayer; title: string }) => void;
}) {
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const editing = mode === "edit";
	const [layer, setLayer] = useState<MemoryLayer>(initialLayer);
	const [targetCwd, setTargetCwd] = useState(initialCwd);
	const [title, setTitle] = useState(entry?.title ?? "");
	const [description, setDescription] = useState(entry?.description ?? "");
	const [body, setBody] = useState(entry?.body ?? "");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const busyRef = useRef(false);

	useDialog({
		open: true,
		onClose: () => {
			if (!busyRef.current) onClose();
		},
		ref: dialogRef,
	});

	const workspaceSelectOptions = useMemo(() => {
		const options = workspaceItems.map((item) => ({
			value: item.cwd,
			label: item.name,
		}));
		if (targetCwd && !options.some((option) => option.value === targetCwd)) {
			options.unshift({ value: targetCwd, label: targetCwd });
		}
		return options;
	}, [workspaceItems, targetCwd]);

	const submit = async () => {
		if (busyRef.current) return;
		setError(null);
		if (layer === "project" && !targetCwd) {
			setError(t.mMemoryWorkspaceRequired);
			return;
		}
		const trimmedTitle = title.trim();
		const trimmedDescription = description.trim();
		if (!trimmedTitle) {
			setError(t.mMemoryTitleRequired);
			return;
		}
		if (!trimmedDescription) {
			setError(t.mMemoryDescriptionRequired);
			return;
		}
		if (!body.trim()) {
			setError(t.mMemoryBodyRequired);
			return;
		}
		busyRef.current = true;
		setBusy(true);
		try {
			const requestBody = editing
				? {
						action: "update",
						layer,
						...(layer === "project" ? { cwd: targetCwd } : {}),
						id: entry?.id,
						title: trimmedTitle,
						description: trimmedDescription,
						body,
					}
				: {
						action: "remember",
						layer,
						...(layer === "project" ? { cwd: targetCwd } : {}),
						title: trimmedTitle,
						description: trimmedDescription,
						body,
					};
			const response = await clientFetch("/api/memories", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(requestBody),
			});
			const result = await readApiResult(response);
			if (!response.ok || !result?.success) {
				setError(result?.error || result?.errorCode || t.mMemorySaveFailed);
				return;
			}
			const data =
				result.data && typeof result.data === "object"
					? (result.data as { entry?: MemoryEntry; undoToken?: string })
					: {};
			onSaved({
				entry: data.entry,
				undoToken: typeof data.undoToken === "string" ? data.undoToken : undefined,
				layer,
				title: trimmedTitle,
			});
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mMemorySaveFailed);
		} finally {
			busyRef.current = false;
			setBusy(false);
		}
	};

	if (typeof document === "undefined") return null;

	return createPortal(
		<div
			className={`modal-mask fixed inset-0 z-[100] flex items-center justify-center p-4 ${styles.modalMask}`}
			data-testid="memory-editor-backdrop"
			onClick={() => {
				if (!busyRef.current) onClose();
			}}
		>
			<div
				ref={dialogRef}
				className={`glass-modal ${styles.modal}`}
				data-testid="memory-editor-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				onClick={(event) => event.stopPropagation()}
			>
				<div className={styles.modalHeader}>
					<h2 id={titleId} className={styles.modalTitle}>
						{editing ? t.mMemoryEditorEditTitle : t.mMemoryEditorCreateTitle}
					</h2>
					<button
						type="button"
						className={styles.iconBtn}
						aria-label={t.mClose}
						disabled={busy}
						onClick={onClose}
					>
						<IconCloseOutline14 size={15} />
					</button>
				</div>
				<div className={styles.modalBody}>
					{error ? (
						<div role="alert" className={styles.modalError} data-testid="memory-editor-error">
							<span className={styles.bannerIcon} aria-hidden="true">
								<IconAlertCircle14 size={14} />
							</span>
							<span className={styles.bannerText}>{error}</span>
						</div>
					) : null}
					<div className={styles.field}>
						<span className={styles.fieldLabel}>{t.mMemoryFieldScope}</span>
						<div className={styles.segmented} role="group" aria-label={t.mMemoryFieldScope}>
							<button
								type="button"
								className={styles.segBtn}
								data-active={layer === "project" ? "true" : undefined}
								aria-pressed={layer === "project"}
								disabled={editing || busy}
								onClick={() => setLayer("project")}
							>
								{t.mMemoryScopeProject}
							</button>
							<button
								type="button"
								className={styles.segBtn}
								data-active={layer === "global" ? "true" : undefined}
								aria-pressed={layer === "global"}
								disabled={editing || busy}
								onClick={() => setLayer("global")}
							>
								{t.mMemoryScopeGlobal}
							</button>
						</div>
						{editing ? <span className={styles.fieldHint}>{t.mMemoryLockedScope}</span> : null}
					</div>
					{layer === "project" ? (
						<div className={styles.field}>
							<span className={styles.fieldLabel}>{t.mMemoryFieldWorkspace}</span>
							<SelectOption
								variant="field"
								value={targetCwd}
								label={t.mMemoryFieldWorkspace}
								options={workspaceSelectOptions}
								disabled={editing || busy}
								onChange={setTargetCwd}
							/>
							<span className={styles.fieldHint}>{targetCwd}</span>
						</div>
					) : null}
					<label className={styles.field}>
						<span className={styles.fieldLabel}>{t.mMemoryFieldTitle}</span>
						<input
							className={styles.input}
							value={title}
							onChange={(event) => setTitle(event.target.value)}
							placeholder={t.mMemoryTitlePlaceholder}
							aria-label={t.mMemoryFieldTitle}
							disabled={busy}
						/>
					</label>
					<label className={styles.field}>
						<span className={styles.fieldLabel}>{t.mMemoryFieldDescription}</span>
						<input
							className={styles.input}
							value={description}
							onChange={(event) => setDescription(event.target.value)}
							placeholder={t.mMemoryDescriptionPlaceholder}
							aria-label={t.mMemoryFieldDescription}
							disabled={busy}
						/>
						<span className={styles.fieldHint}>{t.mMemoryDescriptionPlaceholder}</span>
					</label>
					<label className={styles.field}>
						<span className={styles.fieldLabel}>{t.mMemoryFieldBody}</span>
						<textarea
							className={styles.textarea}
							rows={9}
							value={body}
							onChange={(event) => setBody(event.target.value)}
							placeholder={t.mMemoryBodyPlaceholder}
							aria-label={t.mMemoryFieldBody}
							disabled={busy}
						/>
					</label>
				</div>
				<div className={styles.modalFooter}>
					<button type="button" className={styles.secondaryBtn} disabled={busy} onClick={onClose}>
						{t.mCancel}
					</button>
					<button
						type="button"
						className={styles.primaryBtn}
						disabled={busy}
						aria-busy={busy || undefined}
						data-testid="memory-editor-submit"
						onClick={() => void submit()}
					>
						{busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
						<span>{busy ? t.mMemorySaving : t.mSave}</span>
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}

export function MemoriesPanel({
	cwd,
	workspaceOptions,
	getWorkspaceName,
	query = "",
	reloadSeq = 0,
}: MemoriesPanelProps) {
	const { t } = useMarketplaceT();
	const [payload, setPayload] = useState<MemoryListPayload | null>(null);
	const [loading, setLoading] = useState(true);
	const [refreshing, setRefreshing] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
	const [workspaceFilter, setWorkspaceFilter] = useState<string>("all");
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const [busyEntryKey, setBusyEntryKey] = useState<string | null>(null);
	const [configBusy, setConfigBusy] = useState(false);
	const [undo, setUndo] = useState<{ token: string; message: string } | null>(null);
	const [undoing, setUndoing] = useState(false);
	const [editor, setEditor] = useState<EditorState | null>(null);

	const loadSeqRef = useRef(0);
	const reloadSeqRef = useRef(reloadSeq);
	const selfEventRef = useRef(false);
	const busyEntryRef = useRef(false);
	const configBusyRef = useRef(false);
	const undoingRef = useRef(false);
	const loadErrorText = t.mMemoryLoadError;

	const load = useCallback(
		async (showRefreshing: boolean) => {
			const seq = ++loadSeqRef.current;
			if (showRefreshing) {
				setRefreshing(true);
				setActionError(null);
			}
			try {
				const response = await clientFetch(`/api/memories?cwd=${encodeURIComponent(cwd)}`);
				const result = await readApiResult(response);
				if (seq !== loadSeqRef.current) return;
				if (!response.ok || !result?.success || !result.data || typeof result.data !== "object") {
					setLoadError(loadErrorText);
					return;
				}
				setPayload(normalizePayload(result.data as Record<string, unknown>, cwd));
				setLoadError(null);
			} catch {
				if (seq !== loadSeqRef.current) return;
				setLoadError(loadErrorText);
			} finally {
				if (seq === loadSeqRef.current) {
					setLoading(false);
					setRefreshing(false);
				}
			}
		},
		[cwd, loadErrorText],
	);

	useEffect(() => {
		setWorkspaceFilter("all");
		setExpanded(new Set());
		setUndo(null);
		setActionError(null);
		setLoadError(null);
		setLoading(true);
		void load(false);
		return () => {
			loadSeqRef.current += 1;
		};
	}, [cwd, load]);

	useEffect(() => {
		if (reloadSeqRef.current === reloadSeq) return;
		reloadSeqRef.current = reloadSeq;
		void load(true);
	}, [reloadSeq, load]);

	const emitChanged = useCallback(() => {
		selfEventRef.current = true;
		window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
		selfEventRef.current = false;
	}, []);

	useEffect(() => {
		const onChanged = () => {
			if (selfEventRef.current) return;
			void load(false);
		};
		window.addEventListener(MEMORY_CHANGED_EVENT, onChanged);
		return () => window.removeEventListener(MEMORY_CHANGED_EVENT, onChanged);
	}, [load]);

	const currentCwd = payload?.currentCwd || cwd;
	const globalEntries = payload?.global ?? [];
	const maxEntriesPerLayer = payload?.config.maxEntriesPerLayer ?? MEMORY_CONFIG_DEFAULTS.maxEntriesPerLayer;

	const workspaceItems = useMemo(() => {
		const map = new Map<string, WorkspaceItem>();
		const ensure = (value: string): WorkspaceItem => {
			let item = map.get(value);
			if (!item) {
				item = { cwd: value, name: "", entries: [], isCurrent: value === currentCwd };
				map.set(value, item);
			}
			return item;
		};
		for (const group of payload?.projects ?? []) {
			if (!group.cwd) continue;
			const item = ensure(group.cwd);
			if (group.name) item.name = group.name;
			if (Array.isArray(group.entries)) item.entries = group.entries;
		}
		if (currentCwd) ensure(currentCwd);
		for (const option of workspaceOptions ?? []) {
			if (!option.value) continue;
			const item = ensure(option.value);
			if (!item.name && option.label) item.name = option.label;
		}
		const items = [...map.values()];
		for (const item of items) {
			if (!item.name) {
				item.name =
					workspaceOptions?.find((option) => option.value === item.cwd)?.label ||
					getWorkspaceName?.(item.cwd) ||
					item.cwd;
			}
			item.isCurrent = item.cwd === currentCwd;
		}
		items.sort((a, b) => {
			if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
			const aHas = a.entries.length > 0 ? 1 : 0;
			const bHas = b.entries.length > 0 ? 1 : 0;
			if (aHas !== bHas) return bHas - aHas;
			return a.name.localeCompare(b.name);
		});
		return items;
	}, [payload, currentCwd, workspaceOptions, getWorkspaceName]);

	const projectEntries = useMemo(() => workspaceItems.flatMap((item) => item.entries), [workspaceItems]);
	const globalCount = globalEntries.length;
	const projectCount = projectEntries.length;
	const totalCount = globalCount + projectCount;

	const normalizedQuery = query.trim().toLowerCase();
	const matchesQuery = useCallback(
		(entry: MemoryEntry) => {
			if (!normalizedQuery) return true;
			return `${entry.title} ${entry.description} ${entry.body} ${entry.cwd ?? ""}`
				.toLowerCase()
				.includes(normalizedQuery);
		},
		[normalizedQuery],
	);

	const toggleExpanded = (key: string) => {
		setExpanded((current) => {
			const next = new Set(current);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
	};

	const openCreate = (layer: MemoryLayer, targetCwd: string) => {
		setEditor({
			mode: "create",
			layer,
			cwd: layer === "project" ? targetCwd || currentCwd || cwd : "",
		});
	};

	const openEdit = (entry: MemoryEntry, layer: MemoryLayer, entryCwd?: string) => {
		setEditor({
			mode: "edit",
			layer,
			cwd: layer === "project" ? entry.cwd || entryCwd || currentCwd || cwd : "",
			entry,
		});
	};

	const handleEnableMemory = async () => {
		if (!payload || configBusyRef.current) return;
		const previous = payload.config;
		const nextConfig = { ...previous, enabled: true };
		configBusyRef.current = true;
		setConfigBusy(true);
		setActionError(null);
		setPayload((current) => (current ? { ...current, config: nextConfig } : current));
		try {
			const response = await clientFetch("/api/memories", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "config", enabled: true }),
			});
			const result = await readApiResult(response);
			if (!response.ok || !result?.success) {
				setPayload((current) => (current ? { ...current, config: previous } : current));
				setActionError(result?.error || t.mMemoryConfigSaveFailed);
				return;
			}
			const returned =
				result.data && typeof result.data === "object"
					? (result.data as { config?: unknown }).config
					: undefined;
			const updated = returned ? mergeConfig(returned) : nextConfig;
			setPayload((current) => (current ? { ...current, config: updated } : current));
			emitChanged();
		} catch (failure) {
			setPayload((current) => (current ? { ...current, config: previous } : current));
			setActionError(failure instanceof Error ? failure.message : t.mMemoryConfigSaveFailed);
		} finally {
			configBusyRef.current = false;
			setConfigBusy(false);
		}
	};

	const handleDelete = async (entry: MemoryEntry, layer: MemoryLayer, entryCwd?: string) => {
		const key = `${layer}:${entryCwd ?? ""}:${entry.id}`;
		if (busyEntryRef.current) return;
		busyEntryRef.current = true;
		setBusyEntryKey(key);
		setActionError(null);
		try {
			const targetCwd = entry.cwd || entryCwd || currentCwd || cwd;
			const response = await clientFetch("/api/memories", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "forget",
					layer,
					...(layer === "project" ? { cwd: targetCwd } : {}),
					id: entry.id,
				}),
			});
			const result = await readApiResult(response);
			if (!response.ok || !result?.success) {
				setActionError(result?.error || t.mErrorGeneric);
				return;
			}
			const data =
				result.data && typeof result.data === "object"
					? (result.data as { undoToken?: unknown })
					: {};
			if (typeof data.undoToken === "string" && data.undoToken) {
				setUndo({ token: data.undoToken, message: t.mMemoryDeleted.replace("{title}", entry.title) });
			}
			emitChanged();
			await load(false);
		} catch (failure) {
			setActionError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			busyEntryRef.current = false;
			setBusyEntryKey(null);
		}
	};

	const handleUndo = async () => {
		if (!undo || undoingRef.current) return;
		undoingRef.current = true;
		setUndoing(true);
		setActionError(null);
		try {
			const response = await clientFetch("/api/memories", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "undo", token: undo.token }),
			});
			const result = await readApiResult(response);
			if (!response.ok || !result?.success) {
				setActionError(result?.error || t.mMemoryUndoFailed);
				return;
			}
			setUndo(null);
			emitChanged();
			await load(false);
		} catch (failure) {
			setActionError(failure instanceof Error ? failure.message : t.mMemoryUndoFailed);
		} finally {
			undoingRef.current = false;
			setUndoing(false);
		}
	};

	const handleEditorSaved = async (result: {
		entry?: MemoryEntry;
		undoToken?: string;
		layer: MemoryLayer;
		title: string;
	}) => {
		setEditor(null);
		if (result.undoToken) {
			setUndo({
				token: result.undoToken,
				message: t.mMemorySaved.replace("{title}", result.entry?.title || result.title),
			});
		}
		emitChanged();
		await load(false);
	};

	const renderEntry = (entry: MemoryEntry, layer: MemoryLayer, entryCwd?: string) => {
		const key = `${layer}:${entryCwd ?? ""}:${entry.id}`;
		const open = expanded.has(key);
		const isBusy = busyEntryKey === key;
		const isManual = entry.updatedBy === "user";
		return (
			<article
				key={key}
				className={styles.entryCard}
				data-testid={`memory-entry-${layer}-${entry.id}`}
				data-open={open ? "true" : undefined}
			>
				<div className={styles.entryHead}>
					<button
						type="button"
						className={styles.entryToggle}
						aria-expanded={open}
						data-testid={`memory-entry-toggle-${layer}-${entry.id}`}
						title={open ? t.mMemoryCollapse : t.mMemoryExpand}
						onClick={() => toggleExpanded(key)}
					>
						<span className={styles.entryToggleText}>
							<span className={styles.entryTitleLine}>
								<span className={styles.entryTitle}>{entry.title}</span>
								<span
									className={`${styles.sourceBadge} ${isManual ? styles.sourceManual : styles.sourceAi}`}
								>
									{isManual ? t.mMemorySourceManual : t.mMemorySourceAi}
								</span>
								<span className={styles.entryTime}>{formatUpdatedAt(entry.updatedAt, t)}</span>
							</span>
							<span className={styles.entryDesc}>{entry.description}</span>
						</span>
						<IconChevronDown14 size={13} className={styles.entryChevron} />
					</button>
					<div className={styles.entryActions}>
						<button
							type="button"
							className={styles.entryActionBtn}
							onClick={() => openEdit(entry, layer, entryCwd)}
						>
							{t.mMemoryEdit}
						</button>
						<button
							type="button"
							className={styles.entryActionBtn}
							disabled={isBusy}
							onClick={() => void handleDelete(entry, layer, entryCwd)}
						>
							{t.mDelete}
						</button>
					</div>
				</div>
				{open ? (
					<div
						className={styles.entryBodyWrap}
						data-testid={`memory-entry-body-${layer}-${entry.id}`}
					>
						<pre className={styles.entryBody}>{entry.body}</pre>
					</div>
				) : null}
			</article>
		);
	};

	const renderProjectGroup = (item: WorkspaceItem, entries: MemoryEntry[]) => (
		<div
			key={item.cwd}
			className={styles.group}
			data-testid={`memories-project-group-${item.cwd}`}
		>
			<div className={styles.groupHeader}>
				<div className={styles.groupTitleGroup}>
					<h3 className={styles.groupTitle}>{item.name}</h3>
					{item.isCurrent ? (
						<span className={styles.currentBadge}>{t.mMemoryWorkspaceCurrent}</span>
					) : null}
					<span className={styles.countBadge}>{entries.length}</span>
				</div>
				<span className={styles.groupPath} title={item.cwd}>
					{item.cwd}
				</span>
			</div>
			{entries.length > 0 ? (
				<div className={styles.entryList}>
					{entries.map((entry) => renderEntry(entry, "project", item.cwd))}
				</div>
			) : (
				<div className={styles.emptyHint}>{t.mMemoryWorkspaceEmpty}</div>
			)}
		</div>
	);

	const renderProjectSection = () => {
		const selected: WorkspaceItem | null =
			workspaceFilter === "all"
				? null
				: workspaceItems.find((item) => item.cwd === workspaceFilter) ?? {
						cwd: workspaceFilter,
						name: getWorkspaceName?.(workspaceFilter) || workspaceFilter,
						entries: [],
						isCurrent: workspaceFilter === currentCwd,
					};
		const currentItem = workspaceItems.find((item) => item.isCurrent) ?? null;
		const nonCurrent = workspaceItems.filter((item) => !item.isCurrent);
		const nonEmptyOthers = nonCurrent.filter((item) => item.entries.length > 0);
		const emptyOtherCount = nonCurrent.filter((item) => item.entries.length === 0).length;
		const filteredCurrent = currentItem ? currentItem.entries.filter(matchesQuery) : [];
		const matchingOthers = normalizedQuery
			? nonEmptyOthers
					.map((item) => ({ item, entries: item.entries.filter(matchesQuery) }))
					.filter((entry) => entry.entries.length > 0)
			: nonEmptyOthers.map((item) => ({ item, entries: item.entries }));

		return (
			<section className={styles.section} data-testid="memories-project-section">
				<div className={styles.workspaceBar} role="group" aria-label={t.mMemoryWorkspaceAria}>
					<button
						type="button"
						className={styles.workspacePill}
						data-active={workspaceFilter === "all" ? "true" : undefined}
						aria-pressed={workspaceFilter === "all"}
						data-testid="memories-workspace-all"
						onClick={() => setWorkspaceFilter("all")}
					>
						<span>{t.mMemoryWorkspaceAll}</span>
						<span className={styles.pillCount}>{projectCount}</span>
					</button>
					{workspaceItems.map((item) => {
						const active = workspaceFilter === item.cwd;
						return (
							<button
								key={item.cwd}
								type="button"
								className={styles.workspacePill}
								data-active={active ? "true" : undefined}
								aria-pressed={active}
								title={item.cwd}
								data-testid={`memories-workspace-${item.cwd}`}
								onClick={() => setWorkspaceFilter(item.cwd)}
							>
								<span className={styles.workspaceName}>{item.name}</span>
								{item.isCurrent ? (
									<span className={styles.currentBadge}>{t.mMemoryWorkspaceCurrent}</span>
								) : null}
								<span className={styles.pillCount}>{item.entries.length}</span>
							</button>
						);
					})}
				</div>

				{selected ? (
					<div
						className={styles.group}
						data-testid={`memories-project-group-${selected.cwd}`}
					>
						<div className={styles.groupHeader}>
							<div className={styles.groupTitleGroup}>
								<h3 className={styles.groupTitle}>{selected.name}</h3>
								{selected.isCurrent ? (
									<span className={styles.currentBadge}>{t.mMemoryWorkspaceCurrent}</span>
								) : null}
								<span className={styles.countBadge}>
									{selected.entries.filter(matchesQuery).length}
								</span>
							</div>
							<button
								type="button"
								className={styles.smallBtn}
								data-testid="memories-new-in-workspace"
								onClick={() => openCreate("project", selected.cwd)}
							>
								<IconPlusOutline16 size={12} />
								<span>{t.mMemoryNewProject}</span>
							</button>
						</div>
						<span className={styles.groupPath} title={selected.cwd}>
							{selected.cwd}
						</span>
						{selected.entries.filter(matchesQuery).length > 0 ? (
							<div className={styles.entryList}>
								{selected.entries
									.filter(matchesQuery)
									.map((entry) => renderEntry(entry, "project", selected.cwd))}
							</div>
						) : (
							<div className={styles.emptyHint}>
								{normalizedQuery ? t.mMemoryNoMatch : t.mMemoryWorkspaceEmpty}
							</div>
						)}
					</div>
				) : workspaceItems.length === 0 ? (
					<div className={styles.emptyHint}>{t.mMemoryWorkspaceEmpty}</div>
				) : normalizedQuery ? (
					filteredCurrent.length > 0 || matchingOthers.length > 0 ? (
						<div className={styles.groups}>
							{currentItem && filteredCurrent.length > 0
								? renderProjectGroup(currentItem, filteredCurrent)
								: null}
							{matchingOthers.map(({ item, entries }) => renderProjectGroup(item, entries))}
						</div>
					) : (
						<div className={styles.emptyHint}>{t.mMemoryNoMatch}</div>
					)
				) : (
					<div className={styles.groups}>
						{currentItem ? renderProjectGroup(currentItem, currentItem.entries) : null}
						{nonEmptyOthers.map((item) => renderProjectGroup(item, item.entries))}
						{emptyOtherCount > 0 ? (
							<div className={styles.collapsedHint} data-testid="memories-empty-workspaces">
								{t.mMemoryOtherEmptyWorkspaces.replace("{count}", String(emptyOtherCount))}
							</div>
						) : null}
						{!currentItem && nonEmptyOthers.length === 0 && emptyOtherCount === 0 ? (
							<div className={styles.emptyHint}>{t.mMemoryWorkspaceEmpty}</div>
						) : null}
					</div>
				)}
			</section>
		);
	};

	const renderGlobalSection = () => {
		const filteredGlobal = globalEntries.filter(matchesQuery);
		return (
			<section className={styles.section} data-testid="memories-global-section">
				<div className={styles.group} data-testid="memories-global-group">
					<div className={styles.groupHeader}>
						<div className={styles.groupTitleGroup}>
							<h3 className={styles.groupTitle}>{t.mMemoryScopeGlobal}</h3>
							<span className={styles.countBadge}>{globalEntries.length}</span>
							<span className={styles.quotaPill} data-testid="memories-global-quota">
								{t.mMemoryQuota
									.replace("{count}", String(globalEntries.length))
									.replace("{max}", String(maxEntriesPerLayer))}
							</span>
						</div>
						<div className={styles.groupHeaderRight}>
							<span className={styles.groupPath}>{t.mMemoryGlobalDesc}</span>
							<button
								type="button"
								className={styles.smallBtn}
								data-testid="memories-new-global"
								onClick={() => openCreate("global", "")}
							>
								<IconPlusOutline16 size={12} />
								<span>{t.mMemoryNewGlobal}</span>
							</button>
						</div>
					</div>
					{filteredGlobal.length > 0 ? (
						<div className={styles.entryList}>
							{filteredGlobal.map((entry) => renderEntry(entry, "global"))}
						</div>
					) : (
						<div className={styles.emptyHint}>
							{normalizedQuery ? t.mMemoryNoMatch : t.mMemoryGlobalEmpty}
						</div>
					)}
				</div>
			</section>
		);
	};

	const scopeFilters: { id: ScopeFilter; label: string; count: number }[] = [
		{ id: "all", label: t.mMemoryScopeAll, count: totalCount },
		{ id: "project", label: t.mMemoryScopeProject, count: projectCount },
		{ id: "global", label: t.mMemoryScopeGlobal, count: globalCount },
	];

	const summaryText =
		loading && !payload
			? "…"
			: t.mMemorySummary
					.replace("{total}", String(totalCount))
					.replace("{global}", String(globalCount))
					.replace("{project}", String(projectCount));

	return (
		<div className={styles.panel} data-testid="memories-panel">
			<div className={styles.header}>
				<div className={styles.headerLeft}>
					<div className={styles.titleRow}>
						<h2 className={styles.heading}>{t.mMemoryTitle}</h2>
						<span className={styles.summaryPill} data-testid="memories-summary">
							{summaryText}
						</span>
					</div>
					<p className={styles.subtitle}>{t.mMemorySubtitle}</p>
				</div>
				<div className={styles.headerActions}>
					<button
						type="button"
						className={styles.refreshBtn}
						disabled={loading || refreshing}
						aria-busy={refreshing || undefined}
						data-testid="memories-refresh"
						onClick={() => void load(true)}
					>
						<IconRefreshOutline14 size={13} className={refreshing ? styles.spinning : undefined} />
						<span>{t.mRefresh}</span>
					</button>
					<button
						type="button"
						className={styles.primaryBtn}
						data-testid="memories-new"
						onClick={() => openCreate("project", workspaceFilter !== "all" ? workspaceFilter : currentCwd)}
					>
						<IconPlusOutline16 size={14} />
						<span>{t.mMemoryNew}</span>
					</button>
				</div>
			</div>

			{payload && payload.config.enabled === false ? (
				<div className={styles.banner} role="status" data-testid="memories-disabled-banner">
					<span className={styles.bannerIcon} aria-hidden="true">
						<IconWarningOutline16 size={14} />
					</span>
					<span className={styles.bannerText}>{t.mMemoryDisabledBanner}</span>
					<button
						type="button"
						className={styles.bannerBtn}
						disabled={configBusy}
						data-testid="memories-enable-now"
						onClick={() => void handleEnableMemory()}
					>
						{configBusy ? t.mMemoryEnabling : t.mMemoryEnableNow}
					</button>
				</div>
			) : null}

			{loadError ? (
				<div
					role="alert"
					className={`${styles.banner} ${styles.bannerError}`}
					data-testid="memories-load-error"
				>
					<span className={styles.bannerIcon} aria-hidden="true">
						<IconAlertCircle14 size={14} />
					</span>
					<span className={styles.bannerText}>{loadError}</span>
					<button
						type="button"
						className={styles.bannerBtn}
						onClick={() => void load(true)}
					>
						{t.mRetry}
					</button>
				</div>
			) : null}

			{actionError ? (
				<div
					role="alert"
					className={`${styles.banner} ${styles.bannerError}`}
					data-testid="memories-action-error"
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

			<div className={styles.filterBar}>
				<div
					role="tablist"
					aria-label={t.mMemoryScopeFilterAria}
					className={styles.filterPills}
				>
					{scopeFilters.map((item) => {
						const active = scopeFilter === item.id;
						return (
							<button
								key={item.id}
								type="button"
								role="tab"
								aria-selected={active}
								data-active={active ? "true" : undefined}
								className={styles.filterPill}
								data-testid={`memories-scope-${item.id}`}
								onClick={() => setScopeFilter(item.id)}
							>
								<span>{item.label}</span>
								<span className={styles.filterCount}>{item.count}</span>
							</button>
						);
					})}
				</div>
			</div>

			{loading && !payload ? (
				<div className={styles.loadingRow} role="status" data-testid="memories-loading">
					<span className={styles.spinner} aria-hidden="true" />
					<span>{t.mLoading}</span>
				</div>
			) : (
				<div className={styles.sections}>
					{scopeFilter !== "global" ? renderProjectSection() : null}
					{scopeFilter !== "project" ? renderGlobalSection() : null}
				</div>
			)}

			{undo ? (
				<div className={styles.undoBar} role="status" data-testid="memories-undo-bar">
					<span className={styles.undoText}>{undo.message}</span>
					<button
						type="button"
						className={styles.undoBtn}
						disabled={undoing}
						data-testid="memories-undo-button"
						onClick={() => void handleUndo()}
					>
						{undoing ? t.mMemoryUndoing : t.mMemoryUndo}
					</button>
					<button
						type="button"
						className={styles.undoDismiss}
						aria-label={t.mClose}
						onClick={() => setUndo(null)}
					>
						<IconCloseOutline14 size={12} />
					</button>
				</div>
			) : null}

			{editor ? (
				<MemoryEditorDialog
					key={`${editor.mode}-${editor.layer}-${editor.cwd}-${
						editor.mode === "edit" ? editor.entry.id : "new"
					}`}
					mode={editor.mode}
					layer={editor.layer}
					cwd={editor.cwd}
					entry={editor.mode === "edit" ? editor.entry : undefined}
					workspaceItems={workspaceItems}
					t={t}
					onClose={() => setEditor(null)}
					onSaved={(result) => void handleEditorSaved(result)}
				/>
			) : null}
		</div>
	);
}

export default MemoriesPanel;
