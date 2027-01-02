"use client";
import { clientFetch as fetch } from "@/lib/client-fetch";


/**
 * 文件查看器：点击项目树里的文件弹出，80vw × 80vh 居中，右上全屏 / 关闭。
 * 页签行照 dsh：首个页签「文件」是同一棵项目树，每个打开的文件一个页签（可关），「+」模糊打开。
 * 文件页签：面包屑 + 模式（变更 / 内容 / 渲染）+ 折叠未改动 + 上一处 / 下一处 + 引用 / 编辑器打开。
 * 「变更」= 整文件行内 diff（FullDiff）；「内容」= 所选步的全文（被删文件显示删除前）；「渲染」= Markdown。
 */
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { safeLocalStorage } from "@/lib/browser-storage";
import { MarkdownBlock } from "@/components/MarkdownBlock";
import { MarkdownActionsProvider } from "@/components/chat/markdown-actions";
import { diffStats, parseUnifiedDiff, useCodeTypography, type DiffLine } from "@/components/DiffView";
import { FullDiff, type DiffHunkAnchor, type DiffLayout, type FullDiffHandle } from "@/components/FullDiff";
import { GrowthTree } from "@/components/GrowthTree";
import { IconAtOutline16, IconChevronDown14, IconChevronUp14, IconCloseOutline14, IconFileOutline16, IconPlusOutline16, IconSearchOutline16, IconRefreshOutline14 } from "@/components/icons";
import type { GrowthApi } from "@/hooks/useGrowth";
import { useI18n } from "@/i18n";
import { fileIconSrc } from "@/lib/file-icons";
import { fmtBytes } from "@/lib/format";
import { fuzzyScore, type TreeNode } from "@/lib/growth-tree";
import type { ViewerOpenOptions, ViewerState } from "@/hooks/useFileViewer";
import { loadWorkspaceFiles, useWorkspaceFiles } from "@/hooks/useWorkspaceFiles";
import { isBareFilename, matchBareFilename } from "@/lib/workspace-index";
import { highlightCode, languageForPath } from "@/lib/highlight";
import { markdownDocumentImageUrl, resolveMarkdownDocumentPath } from "@/lib/chat/file-path";
import { PreviewImage } from "@/components/PreviewImage";
import { useDialog } from "@/hooks/useDialog";
import { copyText } from "@/lib/clipboard";
import { IconCopyOutline16, IconDownloadOutline16, IconEditOutline16 } from "@/components/icons";
import type { FilePreview } from "@/lib/files-service";
import { getUiPrefs, updateUiPref, useUiPrefs, type GitDiffLayout } from "@/lib/ui-prefs";

const toViewerDiffLayout = (value: GitDiffLayout): DiffLayout => (value === "split" ? "split" : "inline");

type Mode = "diff" | "content" | "render";
const NO_HISTORY: GrowthApi["rounds"] = [];
type SnapshotPreview = FilePreview & { contentOmitted?: boolean };
type ReadError = Error & { status?: number; code?: string };

function canTryAnotherSource(error: unknown): boolean {
	const status = (error as ReadError).status;
	return status === undefined || status === 404 || status >= 500;
}

interface CacheEntry { promise: Promise<unknown>; bytes: number; expires: number }
const fetchCache = new Map<string, CacheEntry>();
const CACHE_BYTES = 8 * 1024 * 1024;
const CACHE_ENTRIES = 32;
const CACHE_TTL_MS = 60_000;
let cachedBytes = 0;

function forgetCached(url: string): void {
	const entry = fetchCache.get(url);
	if (entry) cachedBytes -= entry.bytes;
	fetchCache.delete(url);
}
function trimCache(): void {
	for (const [url, entry] of fetchCache) if (entry.expires <= Date.now()) forgetCached(url);
	while (fetchCache.size > CACHE_ENTRIES || cachedBytes > CACHE_BYTES) {
		const oldest = fetchCache.keys().next().value;
		if (oldest === undefined) break;
		forgetCached(oldest);
	}
}
async function requestJson<T>(url: string, signal?: AbortSignal): Promise<T> {
	const r = await fetch(url, signal ? { signal } : undefined);
	const j = await r.json();
	if (!r.ok || !j.success) {
		const err = new Error(j.error || `request failed (${r.status})`) as ReadError;
		err.status = r.status;
		if (typeof j.errorCode === "string") err.code = j.errorCode;
		throw err;
	}
	return j.data as T;
}

function cachedJson<T>(url: string): Promise<T> {
	trimCache();
	const cached = fetchCache.get(url);
	if (cached) {
		fetchCache.delete(url);
		fetchCache.set(url, cached);
		return cached.promise as Promise<T>;
	}
	const entry: CacheEntry = { promise: Promise.resolve(), bytes: url.length * 2, expires: Date.now() + CACHE_TTL_MS };
	entry.promise = requestJson<T>(url).then((data) => {
		if (fetchCache.get(url) === entry) {
			// UTF-16 size conservatively bounds retained JSON strings, including ASCII.
			cachedBytes -= entry.bytes;
			entry.bytes += JSON.stringify(data).length * 2;
			cachedBytes += entry.bytes;
			trimCache();
		}
		return data;
	}, (error) => {
		if (fetchCache.get(url) === entry) forgetCached(url);
		throw error;
	});
	fetchCache.set(url, entry);
	cachedBytes += entry.bytes;
	trimCache();
	return entry.promise as Promise<T>;
}

function refreshCachedFile(cwd: string, path: string): void {
	for (const url of fetchCache.keys()) {
		const query = new URL(url, "http://piweb.local").searchParams;
		if (query.get("cwd") === cwd && query.get("path") === path) forgetCached(url);
	}
}

/** 文件夹预览：一页目录条目（分页；后端已按 .gitignore 过滤） */
interface DirEntry { name: string; kind: "dir" | "file"; size?: number }
interface DirPage { dir: string; entries: DirEntry[]; nextOffset: number | null; truncated: boolean }

interface Loaded {
	key: string;
	diff: DiffLine[] | null;
	patch: string | null;
	content: string | null;
	binary: boolean;
	truncated: boolean;
	encodingUnsupported?: boolean;
	notice: "deleted" | "historical" | "missing" | "outside" | "omitted" | "omittedDisk" | "revisionDisk" | "patchUnavailable" | "disk" | "nochange" | "metadata" | null;
	error: string | null;
	/** 裸文件名在根目录不存在时，按工作区索引命中的多个同名候选 */
	matches?: string[];
}

const VIEWER_ZOOM_STORAGE_KEY = "piweb:viewer-zoom";
const VIEWER_ZOOM_MIN = 0.5;
const VIEWER_ZOOM_MAX = 3;
const VIEWER_ZOOM_STEP = 0.1;

function clampViewerZoom(value: number): number {
	return Math.min(VIEWER_ZOOM_MAX, Math.max(VIEWER_ZOOM_MIN, Math.round(value * 10) / 10));
}

function readStoredViewerZoom(): number {
	try {
		const raw = safeLocalStorage.getItem(VIEWER_ZOOM_STORAGE_KEY);
		if (!raw) return 1;
		const parsed = Number(raw);
		return Number.isFinite(parsed) ? clampViewerZoom(parsed) : 1;
	} catch {
		return 1;
	}
}

/** 代码全文：行号栏 + 高亮正文 */
const CodeBlock = memo(function CodeBlock({ content, name, scale = 1 }: { content: string; name: string; scale?: number }) {
	const { codeSize } = useCodeTypography();
	const html = useMemo(() => highlightCode(content, languageForPath(name)), [content, name]);
	const { gutterWidth, lineNumbers } = useMemo(() => {
		const lines = content.split("\n").length;
		return {
			gutterWidth: `${String(lines).length + 1}ch`,
			lineNumbers: Array.from({ length: lines }, (_, i) => i + 1).join("\n"),
		};
	}, [content]);
	const baseLineH = codeSize === 12 ? 20 : Math.max(20, Math.round(codeSize * 1.65));
	const fontSize = Math.round(codeSize * scale * 100) / 100;
	const lineHeight = `${Math.round(baseLineH * scale)}px`;
	return (
		<div
			className="flex min-h-0 flex-1 overflow-auto"
			data-testid="viewer-code"
			style={{
				fontFamily: "var(--piweb-font-code, var(--font-mono))",
				fontSize,
				lineHeight,
				fontVariantLigatures: "var(--piweb-code-ligatures, none)",
			} as CSSProperties}
		>
			<pre aria-hidden className="flex-none select-none py-2 pl-3 pr-2 text-right" style={{ width: gutterWidth, minWidth: gutterWidth, color: "var(--dsw-label-caption)", margin: 0, position: "sticky", left: 0, background: "var(--dsw-glass-modal)", fontFamily: "inherit" }}>
				{lineNumbers}
			</pre>
			{html !== null ? (
				<pre className="hljs min-w-0 flex-1 py-2 pl-3 pr-4" style={{ margin: 0, background: "transparent", color: "var(--dsw-label-secondary)", fontFamily: "inherit" }}>
					<code style={{ fontFamily: "inherit" }} dangerouslySetInnerHTML={{ __html: html }} />
				</pre>
			) : (
				<pre className="min-w-0 flex-1 py-2 pl-3 pr-4" style={{ margin: 0, color: "var(--dsw-label-secondary)", fontFamily: "inherit" }}>{content}</pre>
			)}
		</div>
	);
});

/** 快速打开弹层：输入状态留在子组件内部，打字不触发外层代码/Diff 重渲染 */
function QuickOpenDialog({
	cwd,
	growthFilePaths,
	initialQuery = "",
	onOpen,
	onClose,
}: {
	cwd: string;
	growthFilePaths: string[];
	initialQuery?: string;
	onOpen: (path: string) => void;
	onClose: () => void;
}) {
	const { t } = useI18n();
	const [quickQuery, setQuickQuery] = useState(initialQuery);
	const [quickIndex, setQuickIndex] = useState(0);
	const workspaceFiles = useWorkspaceFiles(cwd, true);
	const quickDialogRef = useRef<HTMLDivElement>(null);
	const quickInputRef = useRef<HTMLInputElement>(null);
	const quickComposingRef = useRef(false);
	useDialog({ open: true, onClose, ref: quickDialogRef });

	useEffect(() => {
		const timer = setTimeout(() => quickInputRef.current?.focus(), 0);
		return () => clearTimeout(timer);
	}, []);

	const quickMatches = useMemo(() => {
		const q = quickQuery.trim();
		const qLower = q.toLowerCase();
		// 树只加载已展开的节点；快速打开必须同时搜索完整索引，并保留快照里的历史文件。
		const paths = new Set([...growthFilePaths, ...workspaceFiles.candidates.filter((candidate) => !candidate.dir).map((candidate) => candidate.path)]);
		const scored = [...paths]
			.map((p) => {
				const s = fuzzyScore(q, p);
				const leaf = (p.split("/").pop() ?? p).toLowerCase();
				// 精确文件名命中（如搜索 route.ts）排在模糊/子串命中之前，方便同名候选直接点选
				const exactLeaf = qLower && leaf === qLower ? 1 : 0;
				return { p, s, exactLeaf };
			})
			.filter((x) => x.s >= 0)
			.sort((a, b) => b.exactLeaf - a.exactLeaf || b.s - a.s || a.p.length - b.p.length)
			.slice(0, 50);
		return scored.map((x) => x.p);
	}, [quickQuery, growthFilePaths, workspaceFiles.candidates]);
	const selectedQuickIndex = Math.max(0, Math.min(quickIndex, quickMatches.length - 1));

	return (
		<div className="pw-quick" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
			<div ref={quickDialogRef} className="pw-quick-box popover" role="dialog" aria-modal="true" aria-label={t.viewerQuickOpen} tabIndex={-1}>
				<div className="flex items-center gap-2 px-2" style={{ height: 34 }}>
					<IconSearchOutline16 size={14} style={{ flex: "none", color: "var(--dsw-label-caption)" }} />
					<input
						ref={quickInputRef}
						value={quickQuery}
						onChange={(e) => {
							setQuickQuery(e.target.value);
							setQuickIndex(0);
						}}
						placeholder={t.viewerQuickOpen}
						className="min-w-0 flex-1 bg-transparent"
						style={{ fontSize: 13 }}
						onCompositionStart={() => { quickComposingRef.current = true; }}
						onCompositionEnd={() => { quickComposingRef.current = false; }}
						onKeyDown={(e) => {
							if (quickComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
							if (e.key === "ArrowDown") {
								e.preventDefault();
								setQuickIndex(Math.min(Math.max(0, quickMatches.length - 1), selectedQuickIndex + 1));
							} else if (e.key === "ArrowUp") {
								e.preventDefault();
								setQuickIndex(Math.max(0, selectedQuickIndex - 1));
							} else if (e.key === "Enter") {
								e.preventDefault();
								const p = quickMatches[selectedQuickIndex];
								if (p) {
									onOpen(p);
									onClose();
								}
							}
						}}
					/>
				</div>
				<div className="pw-quick-list">
					{workspaceFiles.status === "loading" || workspaceFiles.status === "idle" ? <div role="status" className="px-2.5 py-2" style={{ fontSize: 12.5 }}>{t.panelLoading}</div> : null}
					{workspaceFiles.error ? <div role="alert" className="px-2.5 py-2" style={{ fontSize: 12.5, color: "var(--dsw-danger)" }}>{workspaceFiles.error}</div> : null}
					{workspaceFiles.truncated ? <div role="status" className="px-2.5 py-2" style={{ fontSize: 12.5 }}>{t.mentionTruncated}</div> : null}
					{workspaceFiles.warning ? <div role="status" className="px-2.5 py-2" style={{ fontSize: 12.5, color: "var(--dsw-warn)" }}>{t.mentionGitFallback}</div> : null}
					{quickMatches.length === 0 && workspaceFiles.status === "ready" ? (
						<div style={{ fontSize: 12.5, color: "var(--dsw-label-caption)", padding: "8px 10px" }}>{t.viewerQuickOpenEmpty}</div>
					) : (
						quickMatches.map((p, i) => (
							<button
								key={p}
								type="button"
								className="pw-quick-item"
								data-active={i === selectedQuickIndex}
								onMouseEnter={() => setQuickIndex(i)}
								onClick={() => {
									onOpen(p);
									onClose();
								}}
							>
								<img className="pw-tree-icon" src={fileIconSrc(p.split("/").pop() ?? p)} alt="" />
								<span className="truncate">{p.split("/").pop()}</span>
								<span className="min-w-0 truncate" style={{ color: "var(--dsw-label-caption)", fontSize: 11.5 }}>{p}</span>
							</button>
						))
					)}
				</div>
			</div>
		</div>
	);
}

export function FileViewer({
	state,
	growth,
	cwd,
	gitRefreshKey = 0,
	onClose,
	onSelectTab,
	onCloseTab,
	onOpen,
	onReplaceTab,
	onOpenContent,
	onReference,
	onOpenEditor,
	onGitMutated,
	onTemplateSaved,
}: {
	state: ViewerState;
	growth: GrowthApi;
	cwd: string;
	gitRefreshKey?: number;
	onClose: () => void;
	onSelectTab: (path: string | null) => void;
	onCloseTab: (path: string) => void;
	onOpen: (path: string, opts?: ViewerOpenOptions) => void;
	onReplaceTab?: (fromPath: string, toPath: string, opts?: ViewerOpenOptions) => void;
	onOpenContent?: (path: string, content: string, sourcePath?: string, sourceCwd?: string, opts?: { editableTemplate?: boolean }) => void;
	onReference?: (path: string) => void;
	onOpenEditor?: (path: string) => void;
	onGitMutated?: () => void;
	onTemplateSaved?: () => void;
}) {
	const { t } = useI18n();
	const [refreshKey, setRefreshKey] = useState(0);
	const [fullscreen, setFullscreen] = useState(false);
	const [zoom, setZoom] = useState<number>(() => readStoredViewerZoom());
	const [modeChoice, setModeChoice] = useState<{ source: string; mode: Mode } | null>(null);
	const uiPrefs = useUiPrefs();
	const [diffLayout, setDiffLayout] = useState<DiffLayout>(() => toViewerDiffLayout(getUiPrefs().gitDiffLayout));
	useEffect(() => {
		setDiffLayout(toViewerDiffLayout(uiPrefs.gitDiffLayout));
	}, [uiPrefs.gitDiffLayout]);
	const [folded, setFolded] = useState(true);
	const [busyHunk, setBusyHunk] = useState<number | null>(null);
	const [busyFileAction, setBusyFileAction] = useState(false);
	const [templateEditing, setTemplateEditing] = useState(false);
	const [templateSource, setTemplateSource] = useState("");
	const [templateOriginal, setTemplateOriginal] = useState("");
	const [templateSaving, setTemplateSaving] = useState(false);
	const [templateError, setTemplateError] = useState<string | null>(null);
	const [quickOpen, setQuickOpen] = useState(false);
	const [quickSearch, setQuickSearch] = useState<{ query: string; key: number; replacePath?: string }>({ query: "", key: 0 });
	const openQuickSearch = useCallback((query = "", replacePath?: string) => {
		setQuickSearch((previous) => ({ query, key: previous.key + 1, replacePath }));
		setQuickOpen(true);
	}, []);
	const resolveTabTo = useCallback((fromPath: string, toPath: string) => {
		if (onReplaceTab) {
			onReplaceTab(fromPath, toPath);
		} else {
			onOpen(toPath);
			onCloseTab(fromPath);
		}
	}, [onCloseTab, onOpen, onReplaceTab]);
	/** 同名多候选已自动弹出过快速打开的裸文件名（防止用户按 Esc 关闭后因重渲染反复弹出） */
	const autoPromptedRef = useRef(new Set<string>());
	const growthFilePathsRef = useRef(growth.filePaths);
	growthFilePathsRef.current = growth.filePaths;
	const [linkError, setLinkError] = useState<string | null>(null);
	const [treeFilter, setTreeFilter] = useState("");
	const deferredTreeFilter = useDeferredValue(treeFilter);
	const [reveal, setReveal] = useState<{ path: string; key: number } | null>(null);
	const [loaded, setLoaded] = useState<Loaded | null>(null);
	const [copyStatus, setCopyStatus] = useState<{ key: string | null; ok: boolean } | null>(null);
	const [dirPage, setDirPage] = useState<(DirPage & { key: string; error?: string }) | null>(null);
	const diffRef = useRef<FullDiffHandle>(null);
	const maskRef = useRef<HTMLDivElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const wheelDeltaRef = useRef(0);
	const wheelTimerRef = useRef<number | null>(null);
	useDialog({ open: state.open, onClose, ref: rootRef });

	useEffect(() => {
		try {
			if (zoom === 1) safeLocalStorage.removeItem(VIEWER_ZOOM_STORAGE_KEY);
			else safeLocalStorage.setItem(VIEWER_ZOOM_STORAGE_KEY, String(zoom));
		} catch {
			/* ignore storage quota/access errors */
		}
	}, [zoom]);

	const zoomIn = useCallback(() => setZoom((z) => clampViewerZoom(z + VIEWER_ZOOM_STEP)), []);
	const zoomOut = useCallback(() => setZoom((z) => clampViewerZoom(z - VIEWER_ZOOM_STEP)), []);
	const zoomReset = useCallback(() => setZoom(1), []);
	const isViewerTopDialog = useCallback(() => {
		const root = rootRef.current;
		if (!root) return false;
		const currentId = Number((root.dataset.dialogRoot ?? "").replace("dialog-", "")) || 0;
		for (const el of document.querySelectorAll<HTMLElement>("[data-dialog-root]")) {
			if (el === root || root.contains(el)) continue;
			const otherId = Number((el.dataset.dialogRoot ?? "").replace("dialog-", "")) || 0;
			if (otherId > currentId) return false;
		}
		return true;
	}, []);

	const activeTab = state.tabs.find((tab) => tab.path === state.active) ?? null;
	const snapshotTab = activeTab && !activeTab.lazy && !activeTab.git && !activeTab.artifact && activeTab.kind !== "upload" ? activeTab : null;
	const change = useMemo(() => snapshotTab ? growth.changes.find((c) => c.path === snapshotTab.path) ?? null : null, [snapshotTab, growth.changes]);
	const isMarkdown = Boolean(activeTab && /\.(md|mdx|markdown)$/i.test(activeTab.path));
	const range = snapshotTab ? growth.range : null;
	const historyRounds = range ? growth.rounds : NO_HISTORY;
	const historySelection = range ? growth.selected : null;
	const diskNotice = activeTab?.lazy && growth.rounds.length > 0 ? "disk" : null;
	// Resolve the initial mode before issuing a request. Markdown rendering and source use identical bytes.
	const modeSource = JSON.stringify([cwd, state.active, activeTab?.git?.mode, activeTab?.git?.hash, activeTab?.lazy, activeTab?.kind]);
	const mode: Mode = modeChoice?.source === modeSource ? modeChoice.mode
		: activeTab?.git || change ? "diff" : isMarkdown ? "render" : "content";
	const readDiff = mode === "diff";
	const gitKeyPart = activeTab?.git ? `${activeTab.git.mode}:${activeTab.git.hash ?? ""}:${gitRefreshKey}` : "";
	const contentKey = activeTab ? `${modeSource}|${readDiff}|${gitKeyPart}|${range?.from ?? ""}|${range?.to ?? ""}|${change?.status ?? ""}|${refreshKey}` : null;

	// 切页签：模式按是否有改动自动选，用户手动切过才保留
	useEffect(() => {
		setModeChoice(null);
		setDirFallback(null);
		setLinkError(null);
		setTemplateEditing(false);
		setTemplateError(null);
	}, [modeSource]);

	/** A file link may point at a directory. List it only when the file API identifies it as one. */
	const [dirFallback, setDirFallback] = useState<string | null>(null);
	const dirPath = activeTab?.kind === "dir" ? activeTab.path : dirFallback;
	const isDir = Boolean(dirPath);
	// @src/ 这类带尾斜杠的引用：列目录时去掉
	const dirRel = dirPath ? dirPath.replace(/\/+$/, "") : null;
	const dirKey = dirRel !== null && cwd ? `dir|${cwd}|${dirRel}|${refreshKey}` : null;
	// 只认当前目录的那一页：从一个文件夹页签切到另一个时，上一个目录的条目不能在新请求回来前冒充新目录
	// （点上去会拼出不存在的路径），「加载更多」也不能接着上一个目录的偏移拉
	const page = dirPage && dirPage.key === dirKey ? dirPage : null;
	// 文件夹：列目录（分页，后端已按 .gitignore 过滤），不读文件内容
	useEffect(() => {
		if (!state.open || dirRel === null || !cwd || !dirKey) {
			setDirPage(null);
			return;
		}
		let alive = true;
		const controller = new AbortController();
		setDirPage(null);
		void (async () => {
			try {
				const data = await requestJson<DirPage>(`/api/files?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(dirRel)}&offset=0`, controller.signal);
				if (alive) setDirPage({ key: dirKey, ...data });
			} catch (error) {
				if (alive) setDirPage({ key: dirKey, dir: dirRel, entries: [], nextOffset: null, truncated: false, error: error instanceof Error ? error.message : t.viewerLoadFailed });
			}
		})();
		return () => {
			alive = false;
			controller.abort();
		};
	}, [state.open, dirRel, dirKey, cwd, refreshKey, t.viewerLoadFailed]);

	/** 目录还有下一页时接着拉（大目录：node_modules 这种已被忽略，剩下的也不会太多） */
	const loadMore = useCallback(async () => {
		if (!page?.nextOffset || dirRel === null || !cwd) return;
		const base = page;
		try {
			const data = await requestJson<DirPage>(`/api/files?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(dirRel)}&offset=${base.nextOffset}`);
			// 请求途中切走了（或别的请求先换了这一页）就丢掉结果
			setDirPage((current) => (current === base ? { ...base, ...data, key: base.key, entries: [...base.entries, ...data.entries] } : current));
		} catch {
			// 下一页失败就留在当前这页，用户可以再点
		}
	}, [page, dirRel, cwd]);

	// 取数据
	useEffect(() => {
		if (!state.open || !activeTab || activeTab.kind === "dir" || !contentKey) {
			setLoaded(null);
			return;
		}
		const tab = activeTab;
		const key = contentKey;
		setLoaded(null);
		const controller = new AbortController();
		let alive = true;
		const done = (partial: Partial<Loaded>) => {
			if (alive) setLoaded({ key, diff: null, patch: null, content: null, binary: false, truncated: false, notice: null, error: null, ...partial });
		};
		// 产物来自指定项目或指定快照。历史文件缺失时不能悄悄显示当前磁盘版本。
		if (tab.artifact) {
			const { cwd: project, path, tree } = tab.artifact;
			const query = new URLSearchParams({ cwd: project, path });
			const url = tree
				? `/api/growth?${query}&tree=${encodeURIComponent(tree)}&content=1`
				: `/api/files?${query}&read=1`;
			void requestJson<FilePreview & { contentOmitted?: boolean }>(url, controller.signal).then((data) => {
				if (data.contentOmitted) done({ notice: "omitted" });
				else done({ content: data.content, binary: data.binary, truncated: data.truncated, encodingUnsupported: data.encodingUnsupported });
			}).catch((error) => done({ error: error instanceof Error ? error.message : t.viewerLoadFailed }));
			return () => {
				alive = false;
				controller.abort();
			};
		}
		// 静态内容页签（技能文档等）：调用方已带内容，不读磁盘
		if (tab.staticContent !== undefined) {
			done({ content: tab.staticContent });
			return () => {
				alive = false;
			};
		}
		// 输入框里上传的附件不在工作区内：走只读的 uploads 预览接口
		if (tab.kind === "upload") {
			void (async () => {
				try {
					const data = await requestJson<FilePreview>(`/api/files?upload=1&path=${encodeURIComponent(tab.path)}`, controller.signal);
					done({ content: data.content, binary: data.binary, truncated: data.truncated, encodingUnsupported: data.encodingUnsupported, notice: null });
				} catch (error) {
					if (!alive) return;
					done({ error: error instanceof Error ? error.message : t.viewerLoadFailed });
				}
			})();
			return () => {
				alive = false;
				controller.abort();
			};
		}
		if (!cwd) {
			setLoaded(null);
			return;
		}
		const q = `cwd=${encodeURIComponent(cwd)}`;
		const diskContent = async (notice: Loaded["notice"], snapshotError?: unknown) => {
			try {
				const data = await requestJson<FilePreview>(`/api/files?read=1&${q}&path=${encodeURIComponent(tab.path)}`, controller.signal);
				done({ content: data.content, binary: data.binary, truncated: data.truncated, encodingUnsupported: data.encodingUnsupported, notice });
			} catch (error) {
				const failure = error as ReadError;
				const legacy = failure.status === 400 && (!failure.code || failure.code === "VALIDATION_ERROR");
				if (failure.code === "OUT_OF_WORKSPACE") {
					done({ notice: "outside" }); return;
				}
				if (failure.code === "IS_DIRECTORY") {
					if (alive) setDirFallback(tab.path);
					done({ notice: null }); return;
				}
				if (failure.code === "NOT_A_FILE" || (legacy && failure.message === "not a file")) {
					await requestJson<DirPage>(`/api/files?${q}&path=${encodeURIComponent(tab.path)}&offset=0`, controller.signal);
					if (alive) setDirFallback(tab.path);
					done({ notice: null }); return;
				}
				const missing = failure.code === "NOT_FOUND" || failure.code === "ENOENT" || failure.code === "FILE_NOT_FOUND"
					|| (legacy && failure.message === "file not found") || (failure.status === 404 && !failure.code);
				if (!missing) throw error;
				if (snapshotError) throw snapshotError;
				// 对话里常见裸文件名（如 resources.md / usePiWeb.ts）：根目录不存在时按工作区索引自动解析
				const canResolveBare = notice !== "omittedDisk"
					&& !tab.git
					&& !tab.from
					&& tab.kind !== "upload"
					&& tab.kind !== "dir"
					&& tab.sourcePath === undefined
					&& tab.staticContent === undefined
					&& isBareFilename(tab.path);
				if (canResolveBare) {
					const indexed = await loadWorkspaceFiles(cwd).then(
						(entry) => entry.candidates.filter((candidate) => !candidate.dir).map((candidate) => candidate.path),
						() => [] as string[],
					);
					if (!alive) return;
					const matches = matchBareFilename(tab.path, [...indexed, ...growthFilePathsRef.current]);
					if (matches.length === 1) {
						resolveTabTo(tab.path, matches[0]);
						return;
					}
					if (matches.length > 1) {
						done({ notice: "missing", matches });
						const promptKey = `${cwd}|${tab.path}`;
						if (!autoPromptedRef.current.has(promptKey)) {
							autoPromptedRef.current.add(promptKey);
							openQuickSearch(tab.path, tab.path);
						}
						return;
					}
				}
				done({ notice: notice === "omittedDisk" ? "omitted" : "missing" });
			}
		};
		const readSnapshot = (tree: string) => cachedJson<SnapshotPreview>(
			`/api/growth?${q}&tree=${encodeURIComponent(tree)}&path=${encodeURIComponent(tab.path)}&content=1`,
		);
		const snapshotContent = async (tree: string, notice: Loaded["notice"]) => {
			let data: SnapshotPreview;
			try {
				data = await readSnapshot(tree);
			} catch (error) {
				if (!alive) return;
				if (!canTryAnotherSource(error)) throw error;
				if ((error as ReadError).status !== 404) return diskContent("revisionDisk", error);
				// A deleted or renamed file may still have a readable version in an earlier round.
				const upto = historySelection ? historyRounds.findIndex((round) => round.commit === historySelection.commit) : historyRounds.length - 1;
				const prior = historyRounds.slice(0, upto + 1).reverse().find((round) =>
					round.changes.some((item) => item.path === tab.path || item.from === tab.path),
				);
				const priorTree = prior?.changes.some((item) => (item.status === "D" && item.path === tab.path) || (item.status === "R" && item.from === tab.path))
					? prior.parentTree : prior?.tree;
				if (!priorTree || priorTree === tree) return diskContent("disk");
				try {
					data = await readSnapshot(priorTree);
					notice = "historical";
				} catch (priorError) {
					if (!alive) return;
					if (!canTryAnotherSource(priorError)) throw priorError;
					return (priorError as ReadError).status === 404 ? diskContent("disk") : diskContent("revisionDisk", priorError);
				}
			}
			if (!alive) return;
			if (data.contentOmitted) return diskContent("omittedDisk");
			done({ content: data.content, binary: data.binary, truncated: data.truncated, encodingUnsupported: data.encodingUnsupported, notice });
		};
		const gitContent = async (notice: Loaded["notice"]) => {
			if (tab.git?.mode !== "commit" && tab.git?.mode !== "staged") return diskContent(notice);
			const rev = tab.git.mode === "commit" ? (tab.git.hash ?? "HEAD") : "INDEX";
			try {
				const data = await requestJson<FilePreview>(`/api/git?${q}&cat=${encodeURIComponent(tab.path)}&rev=${encodeURIComponent(rev)}`, controller.signal);
				done({ content: data.content, binary: data.binary, truncated: data.truncated, encodingUnsupported: data.encodingUnsupported, notice });
			} catch (error) {
				if (!alive) return;
				if (!canTryAnotherSource(error)) throw error;
				return diskContent("revisionDisk", (error as ReadError).status === 404 ? undefined : error);
			}
		};
		void (async () => {
			try {
				if (tab.sourcePath !== undefined) {
					const response = await fetch("/api/prompts", {
						method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
						body: JSON.stringify({ action: "read", cwd: tab.sourceCwd || cwd, filePath: tab.path, sourcePath: tab.sourcePath }),
					});
					const payload = await response.json();
					if (!response.ok || !payload.success) throw new Error(payload.error || t.viewerLoadFailed);
					done({ content: payload.data.content });
					return;
				}
				if (tab.git) {
					if (readDiff) {
						const gitUrl = `/api/git?${q}&diff=${encodeURIComponent(tab.path)}&mode=${encodeURIComponent(tab.git.mode)}&full=1${tab.git.hash ? `&hash=${encodeURIComponent(tab.git.hash)}` : ""}${tab.from ? `&from=${encodeURIComponent(tab.from)}` : ""}`;
						let data: { patch: string; binary: boolean; truncated: boolean };
						try {
							data = await requestJson(gitUrl, controller.signal);
						} catch (error) {
							if (!alive) return;
							if (!canTryAnotherSource(error)) throw error;
							await gitContent("patchUnavailable");
							return;
						}
						if (data.binary) {
							done({ binary: true });
							return;
						}
						const lines = parseUnifiedDiff(data.patch);
						if (!lines) {
							done({ notice: "nochange" });
							return;
						}
						done({ diff: lines, patch: data.patch, truncated: data.truncated, notice: null });
						return;
					}
					await gitContent(null);
					return;
				}
				if (tab.lazy || !range) {
					// 会话还没有任何快照时整棵树都是磁盘条目，「不在快照里」的提示会误导
					await diskContent(diskNotice);
					return;
				}
				if (readDiff) {
					if (!change) {
						await snapshotContent(range.to, "nochange");
						return;
					}
					let data: { patch: string; binary: boolean; truncated: boolean; contentOmitted?: boolean };
					try {
						data = await cachedJson(`/api/growth?${q}&from=${range.from}&to=${range.to}&path=${encodeURIComponent(tab.path)}${tab.from ?? change.from ? `&renamedFrom=${encodeURIComponent(tab.from ?? change.from ?? "")}` : ""}`);
					} catch (error) {
						if (!canTryAnotherSource(error)) throw error;
						await snapshotContent(change.status === "D" ? range.from : range.to, "patchUnavailable");
						return;
					}
					if (data.contentOmitted) {
						await snapshotContent(change.status === "D" ? range.from : range.to, "omitted");
						return;
					}
					if (data.binary) {
						done({ binary: true });
						return;
					}
					const lines = parseUnifiedDiff(data.patch);
					if (!lines) {
						await snapshotContent(change.status === "D" ? range.from : range.to, "metadata");
						return;
					}
					done({ diff: lines, patch: data.patch, truncated: data.truncated, notice: change.status === "D" ? "deleted" : null });
					return;
				}
				await snapshotContent(change?.status === "D" ? range.from : range.to, change?.status === "D" ? "historical" : null);
			} catch (error) {
				done({ error: error instanceof Error ? error.message : t.viewerLoadFailed });
			}
		})();
		return () => {
			alive = false;
			controller.abort();
		};
	}, [state.open, activeTab, contentKey, cwd, readDiff, range, change, historyRounds, historySelection, diskNotice, refreshKey, t.viewerLoadFailed, openQuickSearch, resolveTabTo]);

	// 键盘：Esc 关（先关快速打开）、Ctrl/⌘+W 关页签、Ctrl/⌘+P 快速打开、Ctrl/⌘+=/−/0 缩放、[ ] 上一处下一处
	useEffect(() => {
		if (!state.open) return;
		const h = (e: KeyboardEvent) => {
			if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
			const target = (e.target === document ? document.activeElement : e.target) as HTMLElement | null;
			const insideViewer = Boolean(target && rootRef.current?.contains(target));
			const topFallback = (!target || target === document.body || target === document.documentElement) && isViewerTopDialog();
			if (!insideViewer && !topFallback) return;
			const typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
			const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
			if (mod) {
				if (e.key === "=" || e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd") {
					e.preventDefault();
					e.stopPropagation();
					zoomIn();
					return;
				}
				if (e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract") {
					e.preventDefault();
					e.stopPropagation();
					zoomOut();
					return;
				}
				if ((!e.shiftKey && (e.key === "0" || e.code === "Digit0")) || e.code === "Numpad0") {
					e.preventDefault();
					e.stopPropagation();
					zoomReset();
					return;
				}
				if (e.key.toLowerCase() === "w") {
					e.preventDefault();
					if (state.active) onCloseTab(state.active);
					else onClose();
					return;
				}
				if (e.key.toLowerCase() === "p") {
					e.preventDefault();
					openQuickSearch();
					return;
				}
			}
			if (!typing && !mod && mode === "diff") {
				if (e.key === "]") diffRef.current?.nextChange();
				else if (e.key === "[") diffRef.current?.prevChange();
			}
		};
		document.addEventListener("keydown", h);
		return () => document.removeEventListener("keydown", h);
	}, [state.open, state.active, mode, isViewerTopDialog, onClose, onCloseTab, openQuickSearch, zoomIn, zoomOut, zoomReset]);

	// 拦截查看器内的 Ctrl/⌘+滚轮 或触控板双指捏合缩放，避免触发整个浏览器缩放
	useEffect(() => {
		const mask = maskRef.current;
		if (!state.open || !mask) return;
		const onWheel = (e: WheelEvent) => {
			if ((!e.ctrlKey && !e.metaKey) || !isViewerTopDialog()) return;
			e.preventDefault();
			e.stopPropagation();
			if (e.deltaY === 0) return;
			if ((wheelDeltaRef.current > 0 && e.deltaY < 0) || (wheelDeltaRef.current < 0 && e.deltaY > 0)) {
				wheelDeltaRef.current = 0;
			}
			wheelDeltaRef.current += e.deltaY;
			if (wheelTimerRef.current !== null) window.clearTimeout(wheelTimerRef.current);
			wheelTimerRef.current = window.setTimeout(() => {
				wheelDeltaRef.current = 0;
			}, 220);
			if (Math.abs(wheelDeltaRef.current) >= 35) {
				const dir = wheelDeltaRef.current;
				wheelDeltaRef.current = 0;
				if (dir < 0) zoomIn();
				else zoomOut();
			}
		};
		mask.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			mask.removeEventListener("wheel", onWheel);
			if (wheelTimerRef.current !== null) {
				window.clearTimeout(wheelTimerRef.current);
				wheelTimerRef.current = null;
			}
			wheelDeltaRef.current = 0;
		};
	}, [state.open, isViewerTopDialog, zoomIn, zoomOut]);

	useEffect(() => {
		if (!state.open) {
			setQuickOpen(false);
			autoPromptedRef.current.clear();
		}
	}, [state.open]);

	const linkScope = useRef(activeTab);
	useEffect(() => {
		linkScope.current = state.open ? activeTab : null;
		return () => { linkScope.current = null; };
	}, [activeTab, state.open]);

	const openDocumentLink = useCallback(async (href: string) => {
		if (!activeTab) return;
		setLinkError(null);
		try {
			// MarkdownActions already decoded the path and removed the link's query/fragment.
			const target = resolveMarkdownDocumentPath(activeTab.artifact?.path ?? activeTab.path, href.split("/").map(encodeURIComponent).join("/"));
			if (activeTab.artifact) {
				const { cwd: project, tree } = activeTab.artifact;
				onOpen(target, { artifact: { cwd: project, tree } });
				return;
			}
			if ((activeTab.staticContent === undefined && activeTab.sourcePath === undefined) || !onOpenContent) {
				onOpen(target, { lazy: true });
				return;
			}
			// 技能等工作区外文档仍走发现来源校验，不把文档路径当成任意 cwd。
			const sourcePath = activeTab.sourcePath ?? activeTab.path;
			const response = await fetch("/api/prompts", {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "read", cwd: activeTab.sourceCwd || cwd, filePath: target, sourcePath }),
			});
			const payload = await response.json();
			if (!response.ok || !payload.success) throw new Error(payload.error || t.viewerLoadFailed);
			// 请求回来时用户可能已经切到另一份文档或关闭查看器。
			if (linkScope.current === activeTab) {
				if (activeTab.sourceCwd) onOpenContent(target, payload.data.content, sourcePath, activeTab.sourceCwd);
				else onOpenContent(target, payload.data.content, sourcePath);
			}
		} catch (error) {
			if (linkScope.current === activeTab) setLinkError(error instanceof Error ? error.message : t.viewerLoadFailed);
		}
	}, [activeTab, cwd, onOpen, onOpenContent, t.viewerLoadFailed]);
	const markdownActions = useMemo(() => {
		if (!activeTab) return null;
		const source = activeTab.sourcePath ?? (activeTab.staticContent === undefined ? undefined : activeTab.path);
		return {
			workspaceCwd: source ? undefined : activeTab.artifact?.cwd ?? cwd,
			allowDocumentParents: true,
			openFile: (href: string) => { void openDocumentLink(href); },
			resolveImage: (href: string) => markdownDocumentImageUrl(activeTab.artifact?.cwd || activeTab.sourceCwd || cwd,
				activeTab.artifact?.path ?? activeTab.path, href, source, activeTab.artifact?.tree),
		};
	}, [activeTab, cwd, openDocumentLink]);
	const handleOpenTreeFile = useCallback((node: TreeNode) => {
		onOpen(node.path, { from: node.from, lazy: node.lazy, kind: node.kind });
	}, [onOpen]);
	const closeQuickOpen = useCallback(() => setQuickOpen(false), []);
	// 异步操作返回前用户可能已切走页签或关闭查看器；渲染期同步更新 ref 避免微任务抢在 useEffect 前执行
	const viewScopeRef = useRef<{ open: boolean; active: string | null }>({ open: state.open, active: state.active });
	viewScopeRef.current = { open: state.open, active: state.active };
	const isViewScopeCurrent = useCallback((path: string) => {
		const current = viewScopeRef.current;
		return current.open && current.active === path;
	}, []);
	const toggleGitHunk = useCallback(async (blockIndex: number, anchor: DiffHunkAnchor) => {
		if (!activeTab?.git || activeTab.git.mode === "commit" || busyHunk !== null || busyFileAction) return;
		const tab = activeTab;
		const git = activeTab.git;
		const gitMode = git.mode;
		const action = gitMode === "staged" ? "unstageHunk" : "stageHunk";
		setBusyHunk(blockIndex);
		setLinkError(null);
		try {
			const response = await fetch("/api/git", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action, cwd, path: tab.path, mode: gitMode, blockIndex, anchor }),
			});
			const payload = await response.json();
			if (!response.ok || !payload.success) throw new Error(payload.error || t.viewerLoadFailed);
			const nextEntry = (payload.data?.info?.files as Array<{ path: string; from?: string; kind: string }> | undefined)?.find((f) => f.path === tab.path);
			// 只有仍停留在原页签时才更新当前页签模式或写错误提示，否则只刷新数据与通知变更
			if (isViewScopeCurrent(tab.path)) {
				if (action === "unstageHunk" && nextEntry?.kind === "untracked") {
					onOpen(tab.path, {
						...(nextEntry.from ? { from: nextEntry.from } : {}),
						git: { mode: "untracked", label: t.gitUntracked },
					});
				}
			}
			setRefreshKey((k) => k + 1);
			onGitMutated?.();
		} catch (error) {
			if (isViewScopeCurrent(tab.path)) setLinkError(error instanceof Error ? error.message : t.viewerLoadFailed);
			setRefreshKey((k) => k + 1);
		} finally {
			setBusyHunk(null);
		}
	}, [activeTab, busyFileAction, busyHunk, cwd, isViewScopeCurrent, onGitMutated, onOpen, t.gitUntracked, t.viewerLoadFailed]);
	const mutateActiveGitFile = useCallback(async () => {
		if (!activeTab?.git || activeTab.git.mode === "commit" || busyFileAction || busyHunk !== null) return;
		const tab = activeTab;
		const git = activeTab.git;
		const isStaged = git.mode === "staged";
		const action = isStaged ? "unstage" : "stage";
		setBusyFileAction(true);
		setLinkError(null);
		try {
			const response = await fetch("/api/git", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action, cwd, paths: tab.from ? [tab.from, tab.path] : [tab.path] }),
			});
			const payload = await response.json();
			if (!response.ok || !payload.success) throw new Error(payload.error || t.viewerLoadFailed);
			const nextEntry = (payload.data?.info?.files as Array<{ path: string; from?: string; kind: string }> | undefined)?.find((f) => f.path === tab.path);
			if (isViewScopeCurrent(tab.path)) {
				const nextMode = isStaged ? (nextEntry?.kind === "untracked" ? "untracked" : "worktree") : "staged";
				const nextLabel = nextMode === "staged" ? t.gitStagedDiff : nextMode === "untracked" ? t.gitUntracked : t.gitWorktreeDiff;
				onOpen(tab.path, {
					...(nextEntry?.from ? { from: nextEntry.from } : {}),
					git: { mode: nextMode, label: nextLabel },
				});
			}
			setRefreshKey((k) => k + 1);
			onGitMutated?.();
		} catch (error) {
			if (isViewScopeCurrent(tab.path)) setLinkError(error instanceof Error ? error.message : t.viewerLoadFailed);
		} finally {
			setBusyFileAction(false);
		}
	}, [activeTab, busyFileAction, busyHunk, cwd, isViewScopeCurrent, onGitMutated, onOpen, t.gitStagedDiff, t.gitUntracked, t.gitWorktreeDiff, t.viewerLoadFailed]);

	const currentLoaded = loaded?.key === contentKey ? loaded : null;
	const isEditableTemplate = Boolean(activeTab?.editableTemplate && currentLoaded?.content != null && !currentLoaded?.error);

	const beginTemplateEdit = useCallback(() => {
		if (!activeTab?.editableTemplate || !currentLoaded || currentLoaded.content === null) return;
		const content = currentLoaded.content;
		setTemplateOriginal(content);
		setTemplateSource(content);
		setTemplateError(null);
		setTemplateEditing(true);
	}, [activeTab?.editableTemplate, currentLoaded]);

	const saveTemplateEdit = useCallback(async () => {
		if (!activeTab || templateSaving) return;
		if (!templateSource.trim()) {
			setTemplateError(t.promptTemplatesBodyRequired);
			return;
		}
		const tab = activeTab;
		const key = contentKey;
		const content = templateSource;
		const original = templateOriginal;
		const sourceCwd = tab.sourceCwd || cwd;
		const sourcePath = tab.sourcePath ?? tab.path;
		setTemplateSaving(true);
		setTemplateError(null);
		try {
			const response = await fetch("/api/prompt-templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "update",
					cwd: sourceCwd,
					filePath: tab.path,
					content,
					expectedOriginal: original,
				}),
			});
			const payload = await response.json();
			if (!response.ok || !payload.success) {
				if (isViewScopeCurrent(tab.path)) {
					setTemplateError(payload.errorCode === "TEMPLATE_CHANGED" ? t.promptTemplatesConflictChanged : payload.error || t.toastError);
				}
				return;
			}
			setLoaded((prev) => (prev && prev.key === key ? { ...prev, content } : prev));
			// 切走页签后只刷新数据与通知模板已保存，不抢占当前页签的展示或编辑状态
			if (isViewScopeCurrent(tab.path)) {
				if (onOpenContent) {
					onOpenContent(tab.path, content, sourcePath, tab.sourceCwd, { editableTemplate: true });
				}
				setTemplateEditing(false);
			}
			onTemplateSaved?.();
		} catch (error) {
			if (isViewScopeCurrent(tab.path)) {
				setTemplateError(error instanceof Error ? error.message : t.toastError);
			}
		} finally {
			setTemplateSaving(false);
		}
	}, [
		activeTab,
		contentKey,
		cwd,
		isViewScopeCurrent,
		onOpenContent,
		onTemplateSaved,
		t.promptTemplatesBodyRequired,
		t.promptTemplatesConflictChanged,
		t.toastError,
		templateOriginal,
		templateSaving,
		templateSource,
	]);

	if (!state.open) return null;

	const isUpload = activeTab?.kind === "upload";
	const artifact = activeTab?.artifact;
	const projectName = artifact?.cwd.split(/[\\/]/).filter(Boolean).at(-1) || artifact?.cwd;
	const previewPath = artifact?.path ?? activeTab?.path ?? "";
	const imagePreview = activeTab?.lazy && !isUpload && !activeTab.git && !activeTab.sourcePath
		&& /\.(png|jpe?g|webp|gif|avif|bmp|ico)$/i.test(previewPath)
		? "/api/files?" + new URLSearchParams({ image: "1", cwd: artifact?.cwd ?? cwd, path: previewPath,
			...(artifact?.tree ? { tree: artifact.tree } : {}) }) : null;
	const segments = activeTab
		? (isUpload ? [activeTab.path.split(/[/\\]/).pop() || activeTab.path] : previewPath.split("/"))
		: [];
	const goCrumb = (i: number) => {
		const dir = segments.slice(0, i + 1).join("/");
		growth.revealPath(dir);
		setReveal({ path: dir, key: Date.now() });
		onSelectTab(null);
	};
	const roundName = growth.selected ? (growth.selected.n ? t.growthRoundLabel.replace("{n}", String(growth.selected.n)) : t.growthKindUser) : "";
	const gitBadgeText = activeTab?.git
		? (activeTab.git.label ?? (activeTab.git.mode === "staged" ? t.gitStagedDiff : activeTab.git.mode === "untracked" ? t.gitUntracked : activeTab.git.mode === "commit" ? (activeTab.git.hash ?? t.gitCommitMode) : t.gitWorktreeDiff))
		: "";
	const gitStats = activeTab?.git && currentLoaded?.diff ? diffStats(currentLoaded.diff) : null;
	const stepBadge = activeTab?.git
		? `${gitBadgeText}${gitStats ? ` · +${gitStats.add} −${gitStats.del}` : ""}`
		: roundName
			? `${roundName}${change ? ` · +${change.add ?? 0} −${change.del ?? 0}` : ""}`
			: "";
	const isDiffMode = mode === "diff" && Boolean(currentLoaded?.diff);
	const diffPaneLabels = activeTab?.git
		? activeTab.git.mode === "staged"
			? { left: t.viewerDiffHead, right: t.viewerDiffStaged }
			: activeTab.git.mode === "untracked"
				? { left: "/dev/null", right: t.viewerDiffWorktree }
				: activeTab.git.mode === "commit"
					? { left: `${activeTab.git.hash ?? "commit"}^`, right: activeTab.git.hash ?? t.gitCommitMode }
					: { left: t.viewerDiffStaged, right: t.viewerDiffWorktree }
		: { left: t.viewerDiffBefore, right: t.viewerDiffAfter };
	const hunkAction = activeTab?.git && activeTab.git.mode !== "commit" && !activeTab.from && !currentLoaded?.truncated
		? {
			label: activeTab.git.mode === "staged" ? t.gitUnstageHunk : t.gitStageHunk,
			checked: activeTab.git.mode === "staged",
			busyBlock: busyHunk,
			disabled: busyFileAction,
			onToggle: (blockIndex: number, anchor: DiffHunkAnchor) => void toggleGitHunk(blockIndex, anchor),
		}
		: undefined;
	const copyLabel = currentLoaded?.patch ? (currentLoaded.truncated ? t.viewerCopyPatchPreview : t.viewerCopyPatch)
		: currentLoaded?.truncated ? t.viewerCopyPreview : t.viewerCopyAll;
	const copyCurrent = async () => {
		const value = currentLoaded?.patch ?? currentLoaded?.content;
		if (value === null || value === undefined) return;
		setCopyStatus({ key: contentKey, ok: await copyText(value) });
	};
	const noticeText = currentLoaded?.notice && {
		omitted: t.viewerOmitted, omittedDisk: t.viewerOmittedDisk, revisionDisk: t.viewerRevisionDisk, patchUnavailable: t.viewerPatchUnavailable,
		deleted: t.viewerDeleted, historical: t.viewerHistorical, missing: t.viewerMissing, outside: t.viewerOutside, disk: t.viewerNotInSnapshot,
		nochange: t.viewerNoChanges, metadata: t.viewerMetadataChanged,
	}[currentLoaded.notice];

	const zoomPercent = Math.round(zoom * 100);
	return (
		<div ref={maskRef} className="pw-viewer-mask modal-mask fixed inset-0 z-[105] flex items-center justify-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
			<div
				ref={rootRef}
				className="pw-viewer glass-modal flex flex-col overflow-hidden outline-none"
				data-fullscreen={fullscreen || undefined}
				role="dialog"
				aria-modal="true"
				tabIndex={-1}
				data-testid="file-viewer"
			>
				{/* 页签行 */}
				<div className="pw-viewer-tabs hairline-b" onDoubleClick={(e) => e.target === e.currentTarget && setFullscreen((f) => !f)}>
					<button type="button" className="pw-viewer-tab" data-active={state.active === null} onClick={() => onSelectTab(null)}>
						<img className="pw-tree-icon" src="/file-icons/folder-open.svg" alt="" />
						<span>{t.projectPanel}</span>
					</button>
					<div className="pw-viewer-tabstrip">
						{state.tabs.map((tab) => (
							<div
								key={tab.path}
								className="pw-viewer-tab"
								data-active={state.active === tab.path}
								onAuxClick={(e) => {
									if (e.button === 1) onCloseTab(tab.path);
								}}
							>
								<button type="button" className="pw-viewer-tab-main" title={tab.path} onClick={() => onSelectTab(tab.path)}>
									<img className="pw-tree-icon" src={fileIconSrc(tab.path.split("/").pop() ?? tab.path)} alt="" />
									<span className="truncate">{tab.path.split("/").pop()}{tab.artifact?.tree ? " · " + tab.artifact.tree.slice(0, 7) : ""}</span>
								</button>
								<button
									type="button"
									className="pw-viewer-tab-close"
									title={t.viewerCloseTab}
									aria-label={`${t.viewerCloseTab}: ${tab.path}`}
									onClick={() => onCloseTab(tab.path)}
								>
									<IconCloseOutline14 size={10} />
								</button>
							</div>
						))}
					</div>
					<button type="button" className="icon-btn" style={{ width: 26, height: 26 }} title={`${t.viewerQuickOpen} (Ctrl/⌘+P)`} onClick={() => openQuickSearch()}>
						<IconPlusOutline16 size={13} />
					</button>
					<div className="flex-1" />
					<div className="pw-viewer-zoom" role="group" aria-label={t.viewerZoomReset}>
						<button
							type="button"
							onClick={zoomOut}
							disabled={zoom <= VIEWER_ZOOM_MIN}
							aria-label={t.viewerZoomOut}
							title={`${t.viewerZoomOut} (Ctrl/⌘+-)`}
							data-testid="viewer-zoom-out"
						>
							−
						</button>
						<span className="pw-viewer-zoom-value" data-testid="viewer-zoom-value">
							{`${zoomPercent}%`}
						</span>
						<button
							type="button"
							onClick={zoomIn}
							disabled={zoom >= VIEWER_ZOOM_MAX}
							aria-label={t.viewerZoomIn}
							title={`${t.viewerZoomIn} (Ctrl/⌘+=)`}
							data-testid="viewer-zoom-in"
						>
							+
						</button>
						<span className="pw-viewer-zoom-sep" aria-hidden />
						<button
							type="button"
							className="pw-viewer-zoom-reset"
							onClick={zoomReset}
							disabled={zoom === 1}
							aria-label={t.viewerZoomReset}
							title={`${t.viewerZoomReset} (Ctrl/⌘+0)`}
							data-testid="viewer-zoom-reset"
						>
							{t.viewerZoomResetShort}
						</button>
					</div>
					<button type="button" className="icon-btn" style={{ width: 26, height: 26 }} title={fullscreen ? t.viewerExitFullscreen : t.viewerFullscreen} onClick={() => setFullscreen((f) => !f)} data-testid="viewer-fullscreen">
						<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
							{fullscreen ? (
								<path d="M6 2.5v2.25A1.25 1.25 0 0 1 4.75 6H2.5M10 2.5v2.25A1.25 1.25 0 0 0 11.25 6h2.25M6 13.5v-2.25A1.25 1.25 0 0 0 4.75 10H2.5M10 13.5v-2.25A1.25 1.25 0 0 1 11.25 10h2.25" />
							) : (
								<path d="M2.5 6V3.75A1.25 1.25 0 0 1 3.75 2.5H6M13.5 6V3.75A1.25 1.25 0 0 0 12.25 2.5H10M2.5 10v2.25a1.25 1.25 0 0 0 1.25 1.25H6M13.5 10v2.25a1.25 1.25 0 0 1-1.25 1.25H10" />
							)}
						</svg>
					</button>
					<button type="button" className="icon-btn" style={{ width: 26, height: 26 }} title={`${t.close} (Esc)`} onClick={onClose} data-testid="viewer-close">
						<IconCloseOutline14 size={13} />
					</button>
				</div>

				{activeTab ? (
					<>
						{/* 面包屑 + 工具 */}
						<div className="pw-viewer-toolbar hairline-b">
							<div className="pw-crumb min-w-0 flex-1">
								{artifact && (
									<span className="flex-none" data-testid="artifact-viewer-source" title={artifact.cwd}>
										{projectName}{artifact.tree ? " · " + artifact.tree.slice(0, 7) : ""}<span className="pw-crumb-sep">/</span>
									</span>
								)}
								{segments.map((seg, i) => (
									<span key={i} className="flex items-center">
										{i > 0 && <span className="pw-crumb-sep">/</span>}
										{i < segments.length - 1 && !artifact ? (
											<button type="button" onClick={() => goCrumb(i)}>{seg}</button>
										) : (
											<span style={{ color: "var(--dsw-label-primary)", fontWeight: 500 }}>{seg}</span>
										)}
									</span>
								))}
							</div>
							{stepBadge && !isUpload && (Boolean(activeTab.git) || !activeTab.lazy) && (
								<span className="flex-none truncate" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", maxWidth: 220 }}>
									{stepBadge}
								</span>
							)}
							{activeTab.git && activeTab.git.mode !== "commit" && !isDir && (
								<button
									type="button"
									className="pw-chip"
									disabled={busyFileAction || busyHunk !== null}
									onClick={() => void mutateActiveGitFile()}
								>
									{activeTab.git.mode === "staged" ? `− ${t.gitUnstage}` : `+ ${t.gitStage}`}
								</button>
							)}
							{(Boolean(activeTab.git) || (!activeTab.lazy && !isUpload)) && !isDir && (
								<span className="pw-seg" role="radiogroup">
									{(["diff", "content", ...(isMarkdown ? ["render" as const] : [])] as Mode[]).map((m) => (
										<button
											key={m}
											type="button"
											role="radio"
											aria-checked={mode === m}
											data-active={mode === m}
											onClick={() => setModeChoice({ source: modeSource, mode: m })}
										>
											{m === "diff" ? t.viewerModeDiff : m === "content" ? t.viewerModeContent : t.viewerModeRender}
										</button>
									))}
								</span>
							)}
							{!isDir && (activeTab.lazy || isUpload) && !activeTab.git && isMarkdown && !templateEditing && (
								<span className="pw-seg" role="radiogroup">
									{(["content", "render"] as Mode[]).map((m) => (
										<button key={m} type="button" role="radio" aria-checked={mode === m} data-active={mode === m} onClick={() => setModeChoice({ source: modeSource, mode: m })}>
											{m === "content" ? t.viewerModeContent : t.viewerModeRender}
										</button>
									))}
								</span>
							)}
							{isEditableTemplate && !templateEditing && (
								<button
									type="button"
									className="pw-chip inline-flex items-center gap-1"
									onClick={beginTemplateEdit}
								>
									<IconEditOutline16 size={12} />
									{t.promptTemplatesEdit}
								</button>
							)}
							{templateEditing && (
								<div className="flex items-center gap-1.5">
									<button
										type="button"
										disabled={templateSaving}
										onClick={() => { setTemplateEditing(false); setTemplateError(null); }}
										className="pw-chip"
									>
										{t.cancel}
									</button>
									<button
										type="button"
										disabled={templateSaving}
										onClick={() => void saveTemplateEdit()}
										className="pw-chip"
										data-active="true"
									>
										{templateSaving ? t.promptTemplatesSaving : t.promptTemplatesSave}
									</button>
								</div>
							)}
							{isDiffMode && !isDir && (
								<>
									<span className="pw-seg" role="radiogroup" aria-label="Diff layout">
										{(["inline", "split"] as DiffLayout[]).map((layoutOption) => (
											<button
												key={layoutOption}
												type="button"
												role="radio"
												aria-checked={diffLayout === layoutOption}
												data-active={diffLayout === layoutOption}
												onClick={() => {
													setDiffLayout(layoutOption);
													updateUiPref("gitDiffLayout", layoutOption === "split" ? "split" : "unified");
												}}
											>
												{layoutOption === "split" ? t.viewerDiffSplit : t.viewerDiffInline}
											</button>
										))}
									</span>
									<button type="button" className="pw-chip" data-active={folded} onClick={() => setFolded((f) => !f)}>
										{folded ? t.viewerFold : t.viewerUnfold}
									</button>
									<button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={`${t.viewerPrevChange} ([)`} onClick={() => diffRef.current?.prevChange()}>
										<IconChevronUp14 size={12} />
									</button>
									<button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={`${t.viewerNextChange} (])`} onClick={() => diffRef.current?.nextChange()}>
										<IconChevronDown14 size={12} />
									</button>
								</>
							)}
							{activeTab.staticContent === undefined && activeTab.kind !== "upload" && (
								<button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={t.panelRefresh} aria-label={t.panelRefresh} onClick={() => {
									if (!activeTab.artifact) refreshCachedFile(cwd, activeTab.path);
									setRefreshKey((key) => key + 1);
								}}>
									<IconRefreshOutline14 size={12} />
								</button>
							)}
							{!isDir && <>
								<button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={copyLabel} aria-label={copyLabel}
									disabled={!currentLoaded || currentLoaded.binary || currentLoaded.encodingUnsupported || (currentLoaded.content === null && currentLoaded.patch === null)} onClick={() => void copyCurrent()}>
									<IconCopyOutline16 size={13} />
								</button>
								{!activeTab.artifact && activeTab.staticContent === undefined && activeTab.sourcePath === undefined && activeTab.kind !== "upload" && <a className="icon-btn" style={{ width: 24, height: 24 }} download
									title={t.viewerDownloadCurrent} aria-label={t.viewerDownloadCurrent}
									href={`/api/files/download?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(activeTab.path)}`}>
									<IconDownloadOutline16 size={13} />
								</a>}
							</>}
							{onReference && !isUpload && !activeTab.artifact && (
								<button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={t.fileReference} onClick={() => onReference(activeTab.path)}>
									<IconAtOutline16 size={13} />
								</button>
							)}
							{onOpenEditor && !isUpload && !activeTab.artifact && (
								<button type="button" className="icon-btn" style={{ width: 24, height: 24 }} title={t.fileOpenEditor} onClick={() => onOpenEditor(activeTab.path)}>
									<IconFileOutline16 size={13} />
								</button>
							)}
						</div>

						{/* 正文 */}
						{copyStatus?.key === contentKey && <div role={copyStatus.ok ? "status" : "alert"} className="pw-viewer-notice">{copyStatus.ok ? t.updateCopied : t.copyFailed}</div>}
						{linkError && <div role="alert" className="px-4 py-2" style={{ color: "var(--dsw-danger)", fontSize: 12.5 }}>{linkError}</div>}
						{noticeText && (
							<div className="pw-viewer-notice" data-kind={currentLoaded?.notice}>
								{noticeText}
								{currentLoaded?.notice === "missing" && activeTab && (
									<button type="button" className="pw-chip ml-2" onClick={() => openQuickSearch(activeTab.path.split("/").at(-1), activeTab.path)}>{t.viewerFindByName}</button>
								)}
							</div>
						)}
						{currentLoaded?.truncated && <div className="pw-viewer-notice" data-kind="warn">{currentLoaded.patch ? t.viewerPatchTruncated : t.filePreviewTruncated}</div>}
						{currentLoaded?.encodingUnsupported && <div role="status" className="pw-viewer-notice" data-kind="warn">{t.viewerEncodingUnsupported}</div>}
						{isDir ? (
							<div className="min-h-0 flex-1 overflow-auto" data-testid="viewer-dir">
								<div className="px-3 py-2" style={{ fontSize: Math.round(11.5 * zoom * 100) / 100, color: page?.error ? "var(--dsw-danger)" : "var(--dsw-label-caption)" }}>
									{!page ? t.panelLoading : page.error ? page.error : t.viewerDirHint.replace("{n}", String(page.entries.length))}
								</div>
								{page?.entries.map((entry) => (
									<button
										key={entry.name}
										type="button"
										className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--dsw-hover)]"
										onClick={() => (entry.kind === "dir"
											? onOpen(`${dirPath!.replace(/\/+$/, "")}/${entry.name}`, { kind: "dir", lazy: true })
											: onOpen(`${dirPath!.replace(/\/+$/, "")}/${entry.name}`, { lazy: true }))}
									>
										<img className="pw-tree-icon" style={zoom !== 1 ? { width: Math.round(16 * zoom), height: Math.round(16 * zoom) } : undefined} src={entry.kind === "dir" ? "/file-icons/folder.svg" : fileIconSrc(entry.name)} alt="" />
										<span className="min-w-0 flex-1 truncate" style={{ fontSize: Math.round(12.5 * zoom * 100) / 100, fontFamily: entry.kind === "dir" ? "inherit" : "var(--font-mono)" }}>{entry.name}</span>
										{entry.kind === "file" && entry.size !== undefined && (
											<span style={{ fontSize: Math.round(11 * zoom * 100) / 100, color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}>{fmtBytes(entry.size)}</span>
										)}
									</button>
								))}
								{page?.nextOffset ? (
									<button type="button" className="pw-chip mx-3 my-2" onClick={() => void loadMore()}>{t.viewerDirMore}</button>
								) : null}
							</div>
						) : !currentLoaded || currentLoaded.key !== contentKey ? (
							<div className="flex min-h-0 flex-1 items-center justify-center" style={{ fontSize: 12.5, color: "var(--dsw-label-caption)" }}>{t.panelLoading}</div>
						) : currentLoaded.error ? (
							<div className="flex min-h-0 flex-1 items-center justify-center" style={{ fontSize: 12.5, color: "var(--dsw-danger)" }}>{currentLoaded.error}</div>
						) : currentLoaded.notice === "missing" && currentLoaded.matches && currentLoaded.matches.length > 0 && activeTab && !quickOpen ? (
							<div className="min-h-0 flex-1 overflow-auto p-6">
								<div className="mx-auto flex w-full max-w-xl flex-col gap-1.5" data-testid="viewer-bare-matches">
									{currentLoaded.matches.map((match) => (
										<button
											key={match}
											type="button"
											className="pw-quick-item"
											onClick={() => resolveTabTo(activeTab.path, match)}
										>
											<img className="pw-tree-icon" src={fileIconSrc(match.split("/").pop() ?? match)} alt="" />
											<span className="truncate">{match.split("/").pop()}</span>
											<span className="min-w-0 truncate" style={{ color: "var(--dsw-label-caption)", fontSize: 11.5 }}>{match}</span>
										</button>
									))}
								</div>
							</div>
						) : currentLoaded.notice === "missing" || currentLoaded.notice === "outside" ? (
							<div className="flex min-h-0 flex-1 items-center justify-center" style={{ fontSize: 12.5, color: "var(--dsw-label-caption)" }}>{noticeText}</div>
						) : imagePreview && currentLoaded.binary ? (
							<div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-5">
								<PreviewImage image={imagePreview} alt={previewPath} style={{ maxWidth: "100%", maxHeight: "65dvh", objectFit: "contain" }} />
							</div>
						) : currentLoaded.binary ? (
							<div className="flex min-h-0 flex-1 items-center justify-center" style={{ fontSize: 12.5, color: "var(--dsw-label-caption)" }}>{t.fileBinary}</div>
						) : currentLoaded.encodingUnsupported ? null : currentLoaded.diff ? (
							<FullDiff
								lines={currentLoaded.diff}
								language={languageForPath(activeTab.path)}
								folded={folded}
								layout={diffLayout}
								leftLabel={diffPaneLabels.left}
								rightLabel={diffPaneLabels.right}
								hunkAction={hunkAction}
								handle={diffRef}
								initialChange
								scale={zoom}
							/>
						) : templateEditing ? (
							<div
								className="flex min-h-0 flex-1 flex-col"
								onKeyDown={(event) => {
									if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
										event.preventDefault();
										void saveTemplateEdit();
									}
								}}
							>
								{templateError && (
									<div role="alert" className="pw-viewer-notice" style={{ color: "var(--dsw-danger)" }}>
										{templateError}
									</div>
								)}
								<textarea
									value={templateSource}
									disabled={templateSaving}
									onChange={(event) => setTemplateSource(event.target.value)}
									aria-label={t.promptTemplatesSourceLabel}
									autoFocus
									className="min-h-0 w-full flex-1 resize-none bg-transparent px-6 py-4 leading-relaxed outline-none"
									style={{ fontSize: "var(--dsh-ui-font-sm)", fontFamily: "var(--font-mono)", color: "var(--dsw-label-primary)" }}
								/>
							</div>
						) : mode === "render" && currentLoaded.content !== null && markdownActions ? (
							<div
								className="min-h-0 flex-1 overflow-auto px-6 py-4"
								data-testid="viewer-markdown"
								style={{
									"--piweb-chat-font-size": `calc(var(--dsh-content-font-size) * ${zoom})`,
									"--pw-viewer-md-code-size": `${Math.round(13 * zoom * 100) / 100}px`,
								} as CSSProperties}
							>
								<MarkdownActionsProvider value={markdownActions}>
									<MarkdownBlock text={currentLoaded.content} />
								</MarkdownActionsProvider>
							</div>
						) : currentLoaded.content !== null ? (
							<CodeBlock content={currentLoaded.content} name={activeTab.path} scale={zoom} />
						) : null}
					</>
				) : (
					<>
						<div className="pw-viewer-toolbar hairline-b">
							<div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2" style={{ background: "var(--dsw-hover)", height: 26, maxWidth: 360 }}>
								<IconSearchOutline16 size={12} style={{ flex: "none", color: "var(--dsw-label-caption)" }} />
								<input value={treeFilter} onChange={(e) => setTreeFilter(e.target.value)} placeholder={t.growthFilter} className="min-w-0 flex-1 bg-transparent" style={{ fontSize: 12 }} />
							</div>
							<span style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>
								{roundName}
							</span>
							<button type="button" className="pw-chip" onClick={growth.expandAll}>{t.growthExpandAll}</button>
							<button type="button" className="pw-chip" onClick={growth.collapseAll}>{t.growthCollapseAll}</button>
							<button type="button" className="icon-btn" title={t.panelRefresh} aria-label={t.panelRefresh} onClick={() => void growth.refresh()}>
								<IconRefreshOutline14 size={12} />
							</button>
						</div>
						<GrowthTree
							tree={growth.tree}
							expanded={growth.expanded}
							fresh={growth.fresh}
							filter={deferredTreeFilter}
							selectedPath={null}
							onToggleDir={growth.toggleDir}
							onExpandLazy={growth.expandLazy}
							onOpenFile={handleOpenTreeFile}
							onReference={onReference}
							onOpenEditor={onOpenEditor}
							revealPath={reveal?.path ?? null}
							revealKey={reveal?.key}
							emptyText={t.viewerEmpty}
							scale={zoom}
						/>
					</>
				)}

				{/* 快速打开 */}
				{quickOpen && (
					<QuickOpenDialog
						key={quickSearch.key}
						initialQuery={quickSearch.query}
						cwd={cwd}
						growthFilePaths={growth.filePaths}
						onOpen={(target) => {
							if (quickSearch.replacePath) resolveTabTo(quickSearch.replacePath, target);
							else onOpen(target);
						}}
						onClose={closeQuickOpen}
					/>
				)}
			</div>
		</div>
	);
}
