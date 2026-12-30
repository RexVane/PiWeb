"use client";

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { GrowthTree } from "@/components/GrowthTree";
import { IconClockOutline16, IconCloseOutline14, IconRefreshOutline14, IconSearchOutline16 } from "@/components/icons";
import { listDiskNodes } from "@/hooks/useGrowth";
import { invalidateWorkspaceFiles, useWorkspaceFiles } from "@/hooks/useWorkspaceFiles";
import { useI18n } from "@/i18n";
import { ancestorsOf, buildTree, graftLazy, parentOf, type TreeNode } from "@/lib/growth-tree";

interface Props {
	cwd: string;
	workspaceName: string;
	active: boolean;
	refreshKey?: number | string;
	onOpenFile: (node: TreeNode) => void;
	onReference?: (path: string) => void;
	onOpenEditor?: (path: string) => void;
	onHistory?: () => void;
	onClose: () => void;
}

/** This panel is keyed by workspace. Never use a recorded tree to answer a live file request. */
export const WorkspaceFilesPanel = memo(function WorkspaceFilesPanel({
	cwd, workspaceName, active, refreshKey, onOpenFile, onReference, onOpenEditor, onHistory, onClose,
}: Props) {
	const { t } = useI18n();
	const [filter, setFilter] = useState("");
	const query = useDeferredValue(filter.trim().replaceAll("\\", "/"));
	const [expanded, setExpanded] = useState(() => new Set<string>());
	const [listing, setListing] = useState(() => new Map<string, TreeNode[]>());
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [revision, setRevision] = useState(0);
	const reload = useCallback(() => {
		invalidateWorkspaceFiles(cwd);
		setRevision((value) => value + 1);
	}, [cwd]);
	const lastRefresh = useRef(refreshKey);
	useEffect(() => {
		if (lastRefresh.current === refreshKey) return;
		// A burst of tool writes only needs one refresh.
		const timer = setTimeout(() => { lastRefresh.current = refreshKey; reload(); }, 200);
		return () => clearTimeout(timer);
	}, [refreshKey, reload]);

	// Keep the scroll position and rendered rows while hidden. On re-entry, only
	// re-read the root and visible expanded directories. Late reads cannot replace a newer listing.
	const reads = useRef(new Map<string, AbortController>());
	useEffect(() => {
		const pending = reads.current;
		setError(null);
		return () => {
			for (const controller of pending.values()) controller.abort();
			pending.clear();
		};
	}, [active, cwd, revision]);
	useEffect(() => {
		if (!active || !cwd) return;
		const pending = reads.current;
		const load = async (dir: string) => {
			if (pending.has(dir)) return;
			const controller = new AbortController();
			pending.set(dir, controller);
			if (!dir) setLoading(true);
			try {
				const entries = await listDiskNodes(cwd, dir, controller.signal, true);
				if (!controller.signal.aborted) setListing((previous) => new Map(previous).set(dir, entries));
			} catch (err) {
				if (controller.signal.aborted) return;
				pending.delete(dir);
				setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (!dir && !controller.signal.aborted) setLoading(false);
			}
		};
		void load("");
		for (const dir of expanded) {
			if (ancestorsOf(dir).every((ancestor) => expanded.has(ancestor))) void load(dir);
		}
	}, [active, cwd, revision, expanded]);
	const toggleDir = useCallback((path: string) => {
		setExpanded((previous) => {
			const next = new Set(previous);
			if (next.has(path)) next.delete(path);
			else next.add(path);
			return next;
		});
	}, []);

	const searching = Boolean(query);
	const index = useWorkspaceFiles(cwd, active && searching, revision);
	const tree = useMemo(() => {
		// Build at most once per index, not once per character. The directory listing
		// is authoritative for loaded folders, including files just removed on disk.
		if (!searching || !index.candidates.length) return graftLazy(buildTree([], []), listing);
		const live = new Set<string>();
		for (const entries of listing.values()) for (const node of entries) live.add(node.path);
		const files = index.candidates.filter((item) => {
			if (item.dir) return false;
			for (let path = item.path; path; path = parentOf(path)) {
				if (listing.has(parentOf(path)) && !live.has(path)) return false;
			}
			return true;
		});
		return graftLazy(buildTree(files, []), listing);
	}, [searching, index.candidates, listing]);
	const openCurrent = useCallback((node: TreeNode) => onOpenFile({ ...node, lazy: true }), [onOpenFile]);
	const busy = loading || (searching && index.status === "loading");
	const warning = error || (searching && (index.error || (index.warning ? t.mentionGitFallback : index.truncated ? t.mentionTruncated : null)));
	return (
		<div className="pw-project flex h-full min-h-0 flex-1 flex-col" style={{ borderRight: "none" }} data-testid="project-panel">
			<div className="flex items-center gap-1 px-3 pt-2 pb-1.5">
				<span className="min-w-0 flex-1 truncate" style={{ fontSize: "var(--dsh-ui-font-135)", fontWeight: 600 }} title={cwd}>
					{workspaceName || t.projectPanel}
				</span>
				{onHistory && <button type="button" className="icon-btn" title={t.workspaceFileHistory} aria-label={t.workspaceFileHistory} onClick={onHistory}>
					<IconClockOutline16 size={15} />
				</button>}
				<button type="button" className="icon-btn" title={t.panelRefresh} aria-label={t.panelRefresh} disabled={!cwd || busy} onClick={reload}>
					<IconRefreshOutline14 size={16} className={busy ? "piweb-spin" : undefined} />
				</button>
				<button type="button" className="icon-btn" title={t.close} aria-label={t.close} onClick={onClose}>
					<IconCloseOutline14 size={16} />
				</button>
			</div>
			<div className="mx-3 mb-1.5 flex items-center gap-1.5 rounded-lg px-2" style={{ background: "var(--dsw-hover)", height: 32 }}>
				<IconSearchOutline16 size={15} style={{ flex: "none", color: "var(--dsw-label-caption)" }} />
				<input value={filter} onChange={(event) => setFilter(event.target.value)} aria-label={t.workspaceFileSearch}
					placeholder={t.workspaceFileSearch} className="min-w-0 flex-1 bg-transparent" style={{ fontSize: "var(--dsh-ui-font-sm)" }}
					onKeyDown={(event) => {
						if (event.key === "Escape" && filter && !event.nativeEvent.isComposing) {
							event.stopPropagation();
							setFilter("");
						}
					}} />
				{filter && <button type="button" className="icon-btn" aria-label={t.close} onClick={() => setFilter("")}>
					<IconCloseOutline14 size={11} />
				</button>}
			</div>
			{warning && <div role="status" className="mx-3 mb-1 break-words" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-warn-text)" }}>{warning}</div>}
			<GrowthTree workspaceFiles tree={tree} expanded={expanded} filter={query} onToggleDir={toggleDir}
				onOpenFile={openCurrent} onReference={onReference} onOpenEditor={onOpenEditor}
				emptyText={!cwd ? t.chooseProject : busy ? t.panelLoading : searching ? t.viewerQuickOpenEmpty : t.filesEmpty} />
		</div>
	);
});
