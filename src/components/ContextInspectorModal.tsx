"use client";
import { clientFetch as fetch } from "@/lib/client-fetch";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCheckOutline14, IconChevronDown14, IconChevronRight14, IconCloseOutline14, IconCopyOutline16, IconRefreshOutline14 } from "@/components/icons";
import { WindowEditor } from "@/components/ContextMeter";
import { useDialog } from "@/hooks/useDialog";
import { useI18n } from "@/i18n";
import { safeLocalStorage } from "@/lib/browser-storage";
import { copyText } from "@/lib/clipboard";
import {
	buildContextTreemapModel,
	buildWaffleCells,
	TREEMAP_GROUP_ORDER,
	type LaidOutTreemapBlock,
	type TreemapBlock,
	type TreemapGroupKey,
	type UsageLike,
} from "@/lib/context-treemap";
import {
	extractClientEffectiveContext,
	type ContextCategoryKey,
	type ContextInspectItem,
	type ContextMessageLike,
	type EffectiveContextResponse,
} from "@/lib/effective-context";
import { fmtPercent, fmtTokens } from "@/lib/format";
import { formatCapacity } from "@/lib/model-draft";

export interface ContextCategoryMeta {
	key: ContextCategoryKey;
	label: string;
	color: string;
	chars: number;
}

type VizLook = "map" | "grid";
type ContentsFilter = "all" | TreemapGroupKey;
type HoverFocus =
	| { kind: "tile"; tileId: string; block: TreemapBlock | LaidOutTreemapBlock }
	| { kind: "group"; group: TreemapGroupKey }
	| { kind: "free" }
	| null;

interface TooltipState {
	left: number;
	top: number;
	placement: "above" | "below";
	anchor: {
		left: number;
		top: number;
		bottom: number;
		width: number;
		height: number;
	};
	focus: NonNullable<HoverFocus>;
}

const LOOK_STORAGE_KEY = "piweb.ctxLook";
const DEFAULT_VISIBLE_ROWS = 8;
const DETAIL_PAGE_STEP = 50;
const DETAIL_TEXT_STEP = 20000;
const LIVE_REFRESH_THROTTLE_MS = 700;
const TEMPORAL_CATEGORIES = new Set<ContextCategoryKey>(["user", "text", "thinking", "call", "output", "compacted"]);

interface DetailSelection {
	blockId: string;
	group: TreemapGroupKey;
	title: string;
	tag?: string;
	sublabel?: string;
	itemIds: string[];
}

function splitSubtitlePath(rawPath: string): { name: string; dir?: string } {
	const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
	const lastSep = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
	if (lastSep < 0) return { name: cleaned };
	return {
		name: cleaned.slice(lastSep + 1) || cleaned,
		dir: cleaned.slice(0, lastSep + 1),
	};
}

function sortContextItemsByTimeDesc(items: ContextInspectItem[]): ContextInspectItem[] {
	const indexed = items.map((item, index) => ({ item, index }));
	indexed.sort((a, b) => {
		const ta = typeof a.item.timestamp === "number" && Number.isFinite(a.item.timestamp) ? a.item.timestamp : null;
		const tb = typeof b.item.timestamp === "number" && Number.isFinite(b.item.timestamp) ? b.item.timestamp : null;
		if (ta !== null && tb !== null && ta !== tb) return tb - ta;
		if (ta !== null && tb === null) return -1;
		if (ta === null && tb !== null) return 1;
		const turnA = typeof a.item.turn === "number" ? a.item.turn : null;
		const turnB = typeof b.item.turn === "number" ? b.item.turn : null;
		if (turnA !== null && turnB !== null && turnA !== turnB) return turnB - turnA;
		if (turnA !== null && turnB === null) return -1;
		if (turnA === null && turnB !== null) return 1;
		const aTemporal = TEMPORAL_CATEGORIES.has(a.item.category);
		const bTemporal = TEMPORAL_CATEGORIES.has(b.item.category);
		if (aTemporal && bTemporal) return b.index - a.index;
		return a.index - b.index;
	});
	return indexed.map((entry) => entry.item);
}

interface InnerProps {
	initialCategory: ContextCategoryKey | "all";
	categoryMeta?: ContextCategoryMeta[];
	messages: ContextMessageLike[];
	model?: { provider: string; id: string } | null;
	sessionId?: string | null;
	refreshKey?: unknown;
	cold?: boolean;
	isPostCompaction?: boolean;
	usedTokens?: number | null;
	contextWindow?: number | null;
	reservedTokens?: number;
	lastUsage?: UsageLike | null;
	onContextWindowSaved?: (value: number) => void;
	onLoadFull?: () => Promise<unknown> | unknown;
	onClose: () => void;
}

function initialGroupForCategory(cat: ContextCategoryKey | "all"): ContentsFilter {
	switch (cat) {
		case "all":
			return "all";
		case "system":
		case "memory":
		case "skills":
			return "system";
		case "builtin":
		case "custom":
			return "tools";
		case "call":
		case "output":
			return "all";
		case "user":
		case "text":
		case "thinking":
		case "compacted":
			return "conversation";
	}
}

function ContextInspectorModalInner({
	initialCategory,
	messages,
	model,
	sessionId,
	refreshKey,
	cold = false,
	isPostCompaction = false,
	usedTokens = null,
	contextWindow = null,
	reservedTokens = 0,
	lastUsage = null,
	onContextWindowSaved,
	onLoadFull,
	onClose,
}: InnerProps) {
	const { t } = useI18n();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const mapRef = useRef<HTMLDivElement>(null);
	const tipRef = useRef<HTMLDivElement>(null);
	const reqSeq = useRef(0);
	const prevCold = useRef(cold);

	const [mapSize, setMapSize] = useState({ width: 1000, height: 340 });
	const [vizLook, setVizLook] = useState<VizLook>(() => {
		const saved = safeLocalStorage.getItem(LOOK_STORAGE_KEY);
		return saved === "grid" ? "grid" : "map";
	});
	const [contentsFilter, setContentsFilter] = useState<ContentsFilter>(() => initialGroupForCategory(initialCategory));
	const [showAllRows, setShowAllRows] = useState(false);
	const [hoverFocus, setHoverFocus] = useState<HoverFocus>(null);
	const [tooltip, setTooltip] = useState<TooltipState | null>(null);
	const [detailSelection, setDetailSelection] = useState<DetailSelection | null>(null);
	const [expandedItemIds, setExpandedItemIds] = useState<Set<string>>(() => new Set());
	const [visibleDetailCount, setVisibleDetailCount] = useState(DETAIL_PAGE_STEP);
	const [expandedCharLimits, setExpandedCharLimits] = useState<Record<string, number>>({});
	const [serverData, setServerData] = useState<EffectiveContextResponse | null>(null);
	const [loading, setLoading] = useState(Boolean(sessionId));
	const [error, setError] = useState<string | null>(null);
	const [copiedId, setCopiedId] = useState<string | null>(null);
	const [starting, setStarting] = useState(false);
	const [windowEditing, setWindowEditing] = useState(false);

	const handleDialogClose = useCallback(() => {
		if (windowEditing) return;
		if (detailSelection) {
			setDetailSelection(null);
			return;
		}
		onClose();
	}, [windowEditing, detailSelection, onClose]);

	useDialog({ open: true, onClose: handleDialogClose, ref: dialogRef });

	const loadFromServer = useCallback(async (silent = false) => {
		if (!sessionId) return;
		const seq = ++reqSeq.current;
		if (!silent) setLoading(true);
		setError(null);
		try {
			const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/context`);
			const body = (await response.json().catch(() => null)) as { success?: boolean; data?: EffectiveContextResponse; error?: string } | null;
			if (seq !== reqSeq.current) return;
			if (!response.ok || !body?.success || !body.data?.categories) {
				throw new Error(body?.error || `request failed (${response.status})`);
			}
			setServerData(body.data);
		} catch (err) {
			if (seq === reqSeq.current) setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (seq === reqSeq.current && !silent) setLoading(false);
		}
	}, [sessionId]);

	useEffect(() => {
		if (sessionId) {
			void loadFromServer(false);
		} else {
			setServerData(null);
			setLoading(false);
			setError(null);
		}
	}, [sessionId, loadFromServer, refreshKey]);

	useEffect(() => {
		if (prevCold.current && !cold && sessionId) {
			setStarting(false);
			void loadFromServer(false);
		}
		prevCold.current = cold;
	}, [cold, sessionId, loadFromServer]);

	// 静默节流刷新有效上下文，保证图块大小与比例随对话进行实时更新
	const lastMessage = messages.length > 0 ? messages[messages.length - 1] : undefined;
	const messagesSignal = `${messages.length}:${lastMessage?.id ?? ""}:${lastMessage?.timestamp ?? ""}:${lastMessage?.usage?.input ?? 0}:${lastMessage?.usage?.cacheRead ?? 0}`;
	const prevMessagesSignalRef = useRef(messagesSignal);
	useEffect(() => {
		if (prevMessagesSignalRef.current === messagesSignal) return;
		prevMessagesSignalRef.current = messagesSignal;
		if (!sessionId) return;
		const timer = window.setTimeout(() => {
			void loadFromServer(true);
		}, LIVE_REFRESH_THROTTLE_MS);
		return () => window.clearTimeout(timer);
	}, [messagesSignal, sessionId, loadFromServer]);

	const clientFallback = useMemo(
		() => (sessionId && (serverData || loading || messages.length === 0) ? null : extractClientEffectiveContext(messages, model)),
		[sessionId, serverData, loading, messages, model],
	);
	const effectiveData = serverData ?? clientFallback;
	const effectiveCold = sessionId ? (serverData?.cold ?? cold) : cold;
	useEffect(() => {
		if (!effectiveCold) setStarting(false);
	}, [effectiveCold]);

	const treemapModel = useMemo(
		() => buildContextTreemapModel({
			data: effectiveData,
			usedTokens,
			contextWindow,
			reservedTokens,
			messages,
			lastUsage,
			viewport: mapSize,
		}),
		[effectiveData, usedTokens, contextWindow, reservedTokens, messages, lastUsage, mapSize],
	);

	useEffect(() => {
		if (vizLook !== "map" || detailSelection) return;
		const el = mapRef.current;
		if (!el) return;
		const measure = () => {
			const w = el.clientWidth;
			const h = el.clientHeight;
			if (w > 0 && h > 0) {
				setMapSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
			}
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [vizLook, detailSelection, treemapModel.blocks.length]);

	const waffleCells = useMemo(
		() => (vizLook === "grid" ? buildWaffleCells(treemapModel, 400) : []),
		[vizLook, treemapModel],
	);

	const groupLabel = useCallback((key: TreemapGroupKey): string => {
		switch (key) {
			case "system": return t.contextGroupSystem;
			case "tools": return t.contextGroupTools;
			case "files": return t.contextGroupFiles;
			case "toolResults": return t.contextGroupToolResults;
			case "conversation": return t.contextGroupConversation;
		}
	}, [t]);

	const blockLabel = useCallback((block: Pick<TreemapBlock, "id" | "group" | "label" | "count" | "isOther" | "isEarlierTurns" | "isGroupTile" | "turn">): string => {
		if (block.id === "files:all") return t.contextGroupFiles;
		if (block.id === "toolResults:all") return t.contextGroupToolResults;
		if (block.isGroupTile) return groupLabel(block.group);
		if (block.isEarlierTurns) return t.contextEarlierTurns.replace("{n}", String(block.count));
		if (block.isOther) return t.contextOtherItems.replace("{n}", String(block.count));
		if (block.turn) return t.contextInspectorTurn.replace("{n}", String(block.turn));
		if (block.id === "tools:builtin") return t.contextSystemTools;
		if (block.id === "tools:custom") return t.contextCustomTools;
		if (block.id === "sys:system:main") return t.contextSystemPrompt;
		if (block.id === "sys:memory:injected") return t.contextInspectorInjectedMemory;
		if (block.id === "sys:skills:injected") return t.contextInspectorInjectedSkills;
		return block.label;
	}, [t, groupLabel]);

	const subItemLabel = useCallback((sub: { id: string; label: string }): string => {
		if (sub.id.startsWith("turn:")) {
			const n = Number(sub.id.slice(5));
			if (Number.isFinite(n) && n > 0) return t.contextInspectorTurn.replace("{n}", String(n));
		}
		if (sub.id === "tools:builtin") return t.contextSystemTools;
		if (sub.id === "tools:custom") return t.contextCustomTools;
		if (sub.id === "sys:system:main") return t.contextSystemPrompt;
		if (sub.id === "sys:memory:injected") return t.contextInspectorInjectedMemory;
		if (sub.id === "sys:skills:injected") return t.contextInspectorInjectedSkills;
		return sub.label;
	}, [t]);

	const displayItemTitle = useCallback((item: ContextInspectItem): string => {
		if (item.id === "memory:injected") return t.contextInspectorInjectedMemory;
		if (item.id === "skills:injected") return t.contextInspectorInjectedSkills;
		if (item.id === "system:main") return t.contextSystemPrompt;
		if (item.category === "compacted" && item.tag === "compaction") return t.promptCompactedKey;
		if (!item.title && item.turn) return t.contextInspectorTurn.replace("{n}", String(item.turn));
		return item.title || item.category;
	}, [t]);

	const switchLook = (next: VizLook) => {
		setVizLook(next);
		setHoverFocus(null);
		setTooltip(null);
		safeLocalStorage.setItem(LOOK_STORAGE_KEY, next);
	};

	const showTooltipForTarget = (target: HTMLElement, focus: NonNullable<HoverFocus>) => {
		setHoverFocus(focus);
		const card = dialogRef.current;
		if (!card) return;
		const cr = card.getBoundingClientRect();
		const br = target.getBoundingClientRect();
		const anchor = {
			left: br.left - cr.left,
			top: br.top - cr.top,
			bottom: br.bottom - cr.top,
			width: br.width,
			height: br.height,
		};
		const left = Math.max(10, Math.min(Math.max(10, cr.width - 230), anchor.left + anchor.width / 2 - 110));
		setTooltip({ left, top: anchor.top - 8, placement: "above", anchor, focus });
	};

	const clearHover = () => {
		setHoverFocus(null);
		setTooltip(null);
	};

	useLayoutEffect(() => {
		if (!tooltip || detailSelection || !tipRef.current || !dialogRef.current) return;
		const cr = dialogRef.current.getBoundingClientRect();
		const mr = mapRef.current?.getBoundingClientRect();
		const mapTop = mr && mr.height > 0 ? mr.top - cr.top : null;
		const mapBottom = mr && mr.height > 0 ? mr.bottom - cr.top : null;
		const mapOverlap = (y1: number, y2: number) => (
			mapTop !== null && mapBottom !== null ? Math.max(0, Math.min(y2, mapBottom) - Math.max(y1, mapTop)) : 0
		);
		const tipWidth = tipRef.current.offsetWidth || 210;
		const tipHeight = tipRef.current.offsetHeight || 68;
		const { anchor } = tooltip;
		const nextLeft = Math.max(10, Math.min(Math.max(10, cr.width - tipWidth - 10), anchor.left + anchor.width / 2 - tipWidth / 2));
		const fitsAbove = anchor.top - 8 - tipHeight >= 8;
		const fitsBelow = anchor.bottom + 8 + tipHeight <= cr.height - 8;
		let nextPlacement: "above" | "below" = "above";
		let nextTop = anchor.top - 8;
		if (fitsAbove && fitsBelow) {
			const aboveOverlap = mapOverlap(anchor.top - 8 - tipHeight, anchor.top - 8);
			const belowOverlap = mapOverlap(anchor.bottom + 8, anchor.bottom + 8 + tipHeight);
			if (belowOverlap < aboveOverlap) {
				nextPlacement = "below";
				nextTop = anchor.bottom + 8;
			}
		} else if (fitsBelow) {
			nextPlacement = "below";
			nextTop = anchor.bottom + 8;
		} else if (!fitsAbove && cr.height - anchor.bottom > anchor.top) {
			nextPlacement = "below";
			nextTop = Math.min(Math.max(8, cr.height - tipHeight - 8), anchor.bottom + 8);
		} else if (!fitsAbove) {
			nextPlacement = "above";
			nextTop = Math.max(tipHeight + 8, anchor.top - 8);
		}
		if (
			Math.abs(nextLeft - tooltip.left) > 0.5
			|| Math.abs(nextTop - tooltip.top) > 0.5
			|| nextPlacement !== tooltip.placement
		) {
			setTooltip((prev) => (prev ? { ...prev, left: nextLeft, top: nextTop, placement: nextPlacement } : prev));
		}
	}, [tooltip, detailSelection]);

	const filteredRows = useMemo(() => {
		if (contentsFilter === "all") return treemapModel.allBlocks;
		return treemapModel.allBlocks.filter((b) => b.group === contentsFilter);
	}, [treemapModel.allBlocks, contentsFilter]);

	const visibleRows = showAllRows ? filteredRows : filteredRows.slice(0, DEFAULT_VISIBLE_ROWS);
	const maxRowDisplay = useMemo(
		() => Math.max(1, ...filteredRows.map((b) => b.displayValue)),
		[filteredRows],
	);

	const detailBlock = useMemo<TreemapBlock | null>(() => {
		if (!detailSelection) return null;
		const matched = treemapModel.blocks.find((b) => b.id === detailSelection.blockId)
			?? treemapModel.allBlocks.find((b) => b.id === detailSelection.blockId);
		if (matched) return matched;
		if (detailSelection.blockId === "files:all" || detailSelection.blockId === "toolResults:all" || detailSelection.blockId.startsWith("group:")) {
			const groupBlocks = treemapModel.allBlocks.filter((b) => b.group === detailSelection.group);
			if (groupBlocks.length > 0) {
				const chars = groupBlocks.reduce((s, b) => s + b.chars, 0);
				const displayValue = groupBlocks.reduce((s, b) => s + b.displayValue, 0);
				const share = groupBlocks.reduce((s, b) => s + b.share, 0);
				return {
					id: detailSelection.blockId,
					group: detailSelection.group,
					label: detailSelection.title,
					count: groupBlocks.length,
					chars,
					displayValue,
					share,
					itemIds: groupBlocks.flatMap((b) => b.itemIds),
					primaryCategory: groupBlocks[0].primaryCategory,
					...(detailSelection.tag ? { tag: detailSelection.tag } : {}),
					...(detailSelection.blockId.startsWith("group:") ? { isGroupTile: true } : {}),
				};
			}
		}
		return {
			id: detailSelection.blockId,
			group: detailSelection.group,
			label: detailSelection.title,
			...(detailSelection.sublabel ? { sublabel: detailSelection.sublabel } : {}),
			count: detailSelection.itemIds.length,
			chars: 0,
			displayValue: 0,
			share: 0,
			itemIds: detailSelection.itemIds,
			primaryCategory: "output",
			...(detailSelection.tag ? { tag: detailSelection.tag } : {}),
		};
	}, [detailSelection, treemapModel]);

	const detailItems = useMemo(() => {
		if (!detailBlock) return [];
		const items = detailBlock.itemIds
			.map((id) => treemapModel.itemsById[id])
			.filter((item): item is ContextInspectItem => Boolean(item));
		return sortContextItemsByTimeDesc(items);
	}, [detailBlock, treemapModel.itemsById]);

	const visibleDetailItems = useMemo(
		() => detailItems.slice(0, visibleDetailCount),
		[detailItems, visibleDetailCount],
	);

	const allDetailExpanded = detailItems.length > 0 && visibleDetailItems.every((item) => expandedItemIds.has(item.id));

	const openDetail = (block: TreemapBlock) => {
		setHoverFocus(null);
		setTooltip(null);
		setExpandedItemIds(new Set());
		setVisibleDetailCount(DETAIL_PAGE_STEP);
		setExpandedCharLimits({});
		setDetailSelection({
			blockId: block.id,
			group: block.group,
			title: blockLabel(block),
			tag: block.tag,
			sublabel: block.sublabel,
			itemIds: block.itemIds,
		});
	};

	const toggleDetailItem = (id: string) => {
		setExpandedItemIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const toggleAllDetailItems = () => {
		if (allDetailExpanded) {
			setExpandedItemIds(new Set());
		} else {
			setExpandedItemIds(new Set(detailItems.map((item) => item.id)));
		}
	};

	const handleCopy = async (item: ContextInspectItem) => {
		await copyText(item.content);
		setCopiedId(item.id);
		window.setTimeout(() => {
			setCopiedId((current) => (current === item.id ? null : current));
		}, 1800);
	};

	const healthLabel = treemapModel.health === "critical"
		? t.contextHealthHigh
		: treemapModel.health === "elevated"
			? t.contextHealthWarn
			: t.contextHealthGood;

	const sparkline = useMemo(() => {
		const pts = treemapModel.trend.points;
		if (pts.length < 2) return null;
		const values = pts.map((p) => p.tokens);
		const minVal = Math.min(...values) * 0.85;
		const maxVal = Math.max(...values);
		const span = Math.max(1, maxVal - minVal);
		const coords = pts.map((pt, idx) => {
			const x = (idx / (pts.length - 1)) * 100;
			const y = 24 - ((pt.tokens - minVal) / span) * 20;
			return { x, y };
		});
		const linePoints = coords.map((c) => `${c.x.toFixed(2)},${c.y.toFixed(2)}`).join(" ");
		const areaPoints = `0,28 ${linePoints} 100,28`;
		const last = coords[coords.length - 1];
		return { linePoints, areaPoints, last };
	}, [treemapModel.trend.points]);

	const focusAttr = hoverFocus
		? hoverFocus.kind === "tile"
			? "tile"
			: hoverFocus.kind === "free"
				? "free"
				: hoverFocus.group
		: undefined;

	const showColdStartPrompt = effectiveCold && !loading && treemapModel.blocks.length === 0;
	const unitLabel = treemapModel.unit === "tokens" ? "token" : t.contextChars;

	if (typeof document === "undefined") return null;

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[9990] flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150"
			onClick={onClose}
		>
			<div
				ref={dialogRef}
				className="glass-modal pw-ctx-card relative flex max-h-[90vh] w-full max-w-[1080px] flex-col overflow-hidden"
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(e) => e.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				data-testid="context-inspector-modal"
			>
				{detailBlock ? (
					/* Magpie 详情浮层（点击色块 / 华夫格 / 内容行进入，条目默认折叠） */
					<>
						<div className="hairline-b flex flex-none items-center gap-2.5 px-4 py-3 sm:px-5">
							<i className={`pw-ctx-dot k-${detailBlock.group}`} aria-hidden />
							<h2 id={titleId} className="min-w-0 truncate font-semibold" style={{ fontSize: "calc(14.5px + var(--dsh-content-font-delta))" }}>
								{groupLabel(detailBlock.group)} · {blockLabel(detailBlock)}
							</h2>
							{detailBlock.count > 1 && (
								<span className="font-mono text-xs" style={{ color: "var(--dsw-label-tertiary)" }}>
									×{detailBlock.count}
								</span>
							)}
							{detailBlock.tag && (
								<span className="pw-ctx-tag">{detailBlock.tag}</span>
							)}
							{detailItems.length > 1 && (
								<button
									type="button"
									className="btn-outline ml-2 flex-none"
									style={{ height: 24, padding: "0 9px", fontSize: 11.5 }}
									onClick={toggleAllDetailItems}
								>
									{allDetailExpanded ? t.contextCollapseAll : t.contextExpandAll}
								</button>
							)}
							<span className="ml-auto flex-none font-mono text-xs" style={{ color: "var(--dsw-label-tertiary)", fontVariantNumeric: "tabular-nums" }}>
								{fmtTokens(Math.round(detailBlock.displayValue))} {unitLabel}
							</span>
						</div>

						<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5 sm:px-5">
							<div className="flex flex-col gap-2">
								{visibleDetailItems.map((item) => {
									const isExpanded = expandedItemIds.has(item.id);
									const isCopied = copiedId === item.id;
									const isReadFile = item.category === "output" && item.title.trim().toLowerCase() === "read" && Boolean(item.subtitle);
									const fileParts = isReadFile && item.subtitle ? splitSubtitlePath(item.subtitle) : null;
									const primaryText = fileParts ? fileParts.name : displayItemTitle(item);
									const secondaryText = fileParts
										? fileParts.dir
										: item.subtitle && item.subtitle !== primaryText
											? item.subtitle
											: undefined;
									const itemKindBadge = item.tagText
										?? item.tag
										?? (item.category === "call"
											? "call"
											: item.category === "output"
												? (isReadFile ? "read" : "result")
												: item.category === "thinking"
													? "thinking"
													: undefined);
									const charLimit = expandedCharLimits[item.id] ?? DETAIL_TEXT_STEP;
									const previewContent = item.content.length > charLimit
										? item.content.slice(0, charLimit)
										: item.content;
									return (
										<div key={item.id} className="pw-ctx-detail-box">
											<div className="pw-ctx-detail-box-head">
												<button
													type="button"
													className="pw-ctx-detail-toggle"
													aria-expanded={isExpanded}
													onClick={() => toggleDetailItem(item.id)}
												>
													<span className="flex-none" style={{ color: "var(--dsw-label-tertiary)" }}>
														{isExpanded ? <IconChevronDown14 size={13} /> : <IconChevronRight14 size={13} />}
													</span>
													<span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
														<b className="truncate font-medium" style={{ color: "var(--dsw-label-primary)" }}>
															{primaryText}
														</b>
														{secondaryText && (
															<small className="truncate font-mono text-[11px]" style={{ color: "var(--dsw-label-caption)" }}>
																{secondaryText}
															</small>
														)}
													</span>
													{itemKindBadge && <span className="pw-ctx-tag">{itemKindBadge}</span>}
													<span className="flex-none font-mono text-[11.5px]" style={{ color: "var(--dsw-label-secondary)", fontVariantNumeric: "tabular-nums" }}>
														{fmtTokens(item.chars)}
													</span>
												</button>
												<button
													type="button"
													className="icon-btn flex-none"
													style={{ width: 26, height: 26 }}
													title={isCopied ? t.contextInspectorCopied : t.copy}
													aria-label={isCopied ? t.contextInspectorCopied : t.copy}
													onClick={() => void handleCopy(item)}
												>
													{isCopied ? <IconCheckOutline14 size={13} /> : <IconCopyOutline16 size={13} />}
												</button>
											</div>
											{isExpanded && (
												<div className="pw-ctx-inspector-item-body">
													<pre className="pw-ctx-inspector-pre">{previewContent}</pre>
													{item.content.length > charLimit && (
														<button
															type="button"
															className="pw-ctx-more mt-2"
															onClick={() => setExpandedCharLimits((prev) => ({
																...prev,
																[item.id]: charLimit + DETAIL_TEXT_STEP,
															}))}
														>
															{t.contextShowMoreChars.replace("{n}", String(item.content.length - charLimit))}
														</button>
													)}
												</div>
											)}
										</div>
									);
								})}
								{detailItems.length > visibleDetailCount && (
									<button
										type="button"
										className="pw-ctx-more"
										onClick={() => setVisibleDetailCount((n) => n + DETAIL_PAGE_STEP)}
									>
										{t.contextMoreItems.replace("{n}", String(detailItems.length - visibleDetailCount))}
									</button>
								)}
							</div>
						</div>

						<div className="hairline-t flex flex-none items-center justify-between gap-3 px-4 py-3 sm:px-5">
							<span className="text-xs" style={{ color: "var(--dsw-label-tertiary)" }}>
								{groupLabel(detailBlock.group)} · {t.contextInspectorItemsCount.replace("{count}", String(detailItems.length))}
							</span>
							<button
								type="button"
								className="btn-primary"
								style={{ height: 30, padding: "0 14px", fontSize: 12.5 }}
								onClick={() => setDetailSelection(null)}
							>
								{t.close}
							</button>
						</div>
					</>
				) : (
					/* Magpie 主视图：概览 + Treemap/Waffle + 图例 + 内容列表 + 会话趋势 */
					<>
						{/* Header */}
						<div className="hairline-b flex flex-none flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-3 sm:px-5">
							<h2 id={titleId} className="min-w-0 truncate font-semibold" style={{ fontSize: "calc(14.5px + var(--dsh-content-font-delta))" }}>
								{t.contextWindowLabel}
							</h2>
							{model && onContextWindowSaved ? (
								<WindowEditor
									key={`${model.provider}/${model.id}`}
									layout="header"
									model={model}
									value={contextWindow && contextWindow > 0 ? contextWindow : null}
									onSaved={onContextWindowSaved}
									onEditingChange={setWindowEditing}
								/>
							) : (contextWindow && contextWindow > 0 ? (() => {
								const compact = formatCapacity(contextWindow);
								const exact = contextWindow.toLocaleString("en-US");
								return (
									<span
										title={exact}
										style={{ color: "var(--dsw-label-secondary)", fontFamily: "var(--font-mono)", fontSize: "var(--dsh-content-font-size-secondary)" }}
									>
										{/[KM]$/.test(compact) ? compact : exact}
									</span>
								);
							})() : null)}
							{model?.id && (
								<span className="ml-auto hidden truncate font-mono text-[11.5px] sm:inline" style={{ color: "var(--dsw-label-tertiary)" }}>
									{model.provider}/{model.id}
								</span>
							)}
							<div className={`${model?.id ? "" : "ml-auto"} flex flex-none items-center gap-1`}>
								{sessionId && (
									<button
										type="button"
										className="icon-btn flex-none"
										style={{ width: 28, height: 28 }}
										title={t.promptRefresh}
										aria-label={t.promptRefresh}
										disabled={loading}
										onClick={() => void loadFromServer(false)}
									>
										<span className={loading ? "piweb-spin" : undefined} style={{ display: "inline-flex" }}>
											<IconRefreshOutline14 size={14} />
										</span>
									</button>
								)}
								<button
									type="button"
									className="icon-btn flex-none"
									style={{ width: 28, height: 28 }}
									title={t.close}
									aria-label={t.close}
									onClick={onClose}
								>
									<IconCloseOutline14 size={15} />
								</button>
							</div>
						</div>

						{/* Body */}
						<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5 sm:px-5" onScroll={() => { if (tooltip) clearHover(); }}>
							{error && (
								<div className="mb-3 rounded-lg px-3 py-2" role="alert" style={{ background: "var(--dsw-hover)", color: "var(--dsw-danger)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
									{error}
								</div>
							)}

							{loading && !effectiveData ? (
								<div className="py-10 text-center" style={{ color: "var(--dsw-label-tertiary)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
									{t.contextInspectorLoading}
								</div>
							) : showColdStartPrompt ? (
								<div className="flex flex-col items-center gap-3 rounded-xl px-4 py-7 text-center" style={{ background: "var(--dsw-hover)", color: "var(--dsw-label-secondary)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
									<p>{t.contextInspectorColdEmpty}</p>
									{onLoadFull && (
										<button
											type="button"
											className="btn-outline"
											disabled={starting}
											onClick={() => {
												setStarting(true);
												void Promise.resolve(onLoadFull()).then((result) => {
													if ((result as { success?: boolean } | undefined)?.success === false) setStarting(false);
												}, () => setStarting(false));
											}}
										>
											{starting ? t.contextCounting : t.contextCountNow}
										</button>
									)}
								</div>
							) : treemapModel.blocks.length === 0 ? (
								<div className="py-10 text-center" style={{ color: "var(--dsw-label-tertiary)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
									{t.contextInspectorEmpty}
								</div>
							) : (
								<div className="flex flex-col gap-3.5">
									{effectiveCold && onLoadFull && (
										<div className="flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5" style={{ background: "var(--dsw-hover)", color: "var(--dsw-label-secondary)", fontSize: "var(--dsh-content-font-size-secondary)" }}>
											<span className="min-w-0">{t.contextColdHint}</span>
											<button
												type="button"
												className="btn-outline flex-none"
												style={{ height: 26, padding: "0 10px", fontSize: 12 }}
												disabled={starting}
												onClick={() => {
													setStarting(true);
													void Promise.resolve(onLoadFull()).then((result) => {
														if ((result as { success?: boolean } | undefined)?.success === false) setStarting(false);
													}, () => setStarting(false));
												}}
											>
												{starting ? t.contextCounting : t.contextCountNow}
											</button>
										</div>
									)}
									{/* Top 2-Column Summary */}
									<div className="pw-ctx-top">
										<div className="pw-ctx-stat">
											<div className="pw-ctx-k">
												<span>{t.contextUsedTitle}</span>
												<span className="pw-ctx-health" data-level={treemapModel.health}>
													{healthLabel}
												</span>
											</div>
											<div className="pw-ctx-big">
												<b>
													{treemapModel.unit === "tokens" && treemapModel.usedTokens !== null
														? fmtTokens(treemapModel.usedTokens)
														: fmtTokens(treemapModel.totalChars)}
												</b>
												<span>
													{treemapModel.unit === "tokens" && treemapModel.usedTokens !== null
														? (treemapModel.contextWindow !== null
															? `/ ${fmtTokens(treemapModel.contextWindow)} token`
															: "token")
														: t.contextChars}
												</span>
											</div>
											<div className="pw-ctx-sub">
												{treemapModel.usedPercent !== null
													? `${t.contextUsedPercent.replace("{pct}", fmtPercent(treemapModel.usedPercent))}${treemapModel.usedTokensSource === "estimated" ? ` (${t.contextUsedEstimated})` : ""}`
													: `${fmtTokens(treemapModel.totalChars)} ${t.contextChars}`}
												{reservedTokens > 0 && (
													<> · {t.contextAutoCompactBuffer} {fmtTokens(reservedTokens)}</>
												)}
												{treemapModel.remainingRequestsEstimate !== null && (
													<> · {t.contextRemainingReqEst.replace("{n}", String(treemapModel.remainingRequestsEstimate))}</>
												)}
											</div>
											{isPostCompaction && treemapModel.usedTokensSource !== "measured" && (
												<div className="text-[11px]" style={{ color: "var(--dsw-label-caption)" }}>
													{t.contextPostCompactionHint}
												</div>
											)}
										</div>

										<div className={`pw-ctx-stat${!treemapModel.cache.reported ? " pw-ctx-cache-none" : ""}`}>
											<div className="pw-ctx-k">
												<span>{t.contextPromptCache}</span>
											</div>
											<div
												className="pw-ctx-big"
												title={treemapModel.cache.reported
													? `cacheRead: ${treemapModel.cache.cachedTokens} · cacheWrite: ${treemapModel.cache.cacheWriteTokens} · input: ${treemapModel.cache.freshInputTokens}`
													: undefined}
											>
												<b>{treemapModel.cache.reported && treemapModel.cache.hitPercent !== null ? `${treemapModel.cache.hitPercent}%` : "—"}</b>
												{treemapModel.cache.reported && treemapModel.cache.hitPercent !== null && <span>{t.contextCacheHit}</span>}
											</div>
											<div className="pw-ctx-cache-bar" aria-hidden>
												<span style={{ width: `${treemapModel.cache.reported && treemapModel.cache.hitPercent !== null ? treemapModel.cache.hitPercent : 0}%` }} />
											</div>
											<div className="pw-ctx-sub">
												{treemapModel.cache.reported
													? `${t.contextCacheFromCache.replace("{n}", fmtTokens(treemapModel.cache.cachedTokens))} · ${t.contextCacheAdded.replace("{n}", fmtTokens(treemapModel.cache.addedTokens))}`
													: treemapModel.cache.totalInputTokens > 0
														? t.contextCacheUnreported
														: t.contextCacheNone}
											</div>
										</div>
									</div>

									{/* Visualization Canvas (Treemap / Waffle) */}
									<div className="pw-ctx-viz" data-look={vizLook}>
										{vizLook === "map" ? (
											<div
												ref={mapRef}
												className="pw-ctx-map"
												data-testid="context-treemap"
												data-f={focusAttr}
												onMouseLeave={clearHover}
											>
												{treemapModel.blocks.map((block) => {
													const titleText = blockLabel(block);
													const countSuffix = block.count > 1 && !block.isOther && !block.isEarlierTurns && (block.group === "toolResults" || block.id === "files:all" || block.isGroupTile)
														? ` ×${block.count}`
														: "";
													const sizeText = fmtTokens(Math.round(block.displayValue));
													const groupText = groupLabel(block.group);
													const pxW = block.pxRect.w - 3;
													const pxH = block.pxRect.h - 3;
													const tierClass = pxW < 24 || pxH < 14
														? " bare"
														: pxW < 42 || pxH < 22
															? " micro"
															: pxW < 76 || pxH < 42
																? " low"
																: "";
													const isFocused = hoverFocus?.kind === "tile" && hoverFocus.tileId === block.id;
													return (
														<button
															key={block.id}
															type="button"
															className={`pw-ctx-tile k-${block.group}${tierClass}${isFocused ? " on" : ""}`}
															onMouseEnter={(e) => showTooltipForTarget(e.currentTarget, { kind: "tile", tileId: block.id, block })}
															onClick={() => openDetail(block)}
															style={{
																left: `calc(${block.rect.x.toFixed(3)}% + 1.5px)`,
																top: `calc(${block.rect.y.toFixed(3)}% + 1.5px)`,
																width: `max(0px, calc(${block.rect.w.toFixed(3)}% - 3px))`,
																height: `max(0px, calc(${block.rect.h.toFixed(3)}% - 3px))`,
															}}
														>
															<b className="n">{titleText}{countSuffix}</b>
															<span className="v">
																{titleText === groupText
																	? `${sizeText} · ${Math.max(1, Math.round(block.share * 100))}%`
																	: `${sizeText} · ${groupText}`}
															</span>
														</button>
													);
												})}
												{treemapModel.freeRect && treemapModel.freePxRect && treemapModel.freePxRect.w >= 14 && treemapModel.freeTokens !== null && (() => {
													const freePxW = treemapModel.freePxRect.w - 3;
													const freePxH = treemapModel.freePxRect.h - 3;
													const freeTierClass = freePxW < 24 || freePxH < 14
														? " bare"
														: freePxW < 42 || freePxH < 22
															? " micro"
															: freePxW < 76 || freePxH < 42
																? " low"
																: "";
													return (
														<div
															className={`pw-ctx-tile free${freeTierClass}${hoverFocus?.kind === "free" ? " on" : ""}`}
															onMouseEnter={(e) => showTooltipForTarget(e.currentTarget, { kind: "free" })}
															style={{
																left: `calc(${treemapModel.freeRect.x.toFixed(3)}% + 1.5px)`,
																top: `calc(${treemapModel.freeRect.y.toFixed(3)}% + 1.5px)`,
																width: `max(0px, calc(${treemapModel.freeRect.w.toFixed(3)}% - 3px))`,
																height: `max(0px, calc(${treemapModel.freeRect.h.toFixed(3)}% - 3px))`,
															}}
														>
															<b className="n">{t.contextRemainingSpace}</b>
															<span className="v">
																{fmtTokens(treemapModel.freeTokens)}
																{treemapModel.usedPercent !== null ? ` · ${Math.max(0, Math.round(100 - treemapModel.usedPercent))}%` : ""}
															</span>
														</div>
													);
												})()}
											</div>
										) : (
											<div
												className="pw-ctx-waffle"
												data-testid="context-waffle"
												data-f={focusAttr === "tile" ? "item" : focusAttr}
												onMouseLeave={clearHover}
											>
												{waffleCells.map((cell) => {
													const isFocused = hoverFocus?.kind === "tile" && cell.blockId !== null && hoverFocus.tileId === cell.blockId;
													const block = cell.blockId ? treemapModel.blocks.find((b) => b.id === cell.blockId) ?? null : null;
													return (
														<i
															key={cell.index}
															className={`${cell.group === "free" ? "free" : `k-${cell.group}`}${isFocused ? " on" : ""}`}
															style={{ ["--d" as string]: `${Math.min(cell.index, 400) * 0.8}ms` }}
															onMouseEnter={(e) => {
																if (cell.group === "free") {
																	showTooltipForTarget(e.currentTarget, { kind: "free" });
																} else if (block) {
																	showTooltipForTarget(e.currentTarget, { kind: "tile", tileId: block.id, block });
																}
															}}
															onClick={() => {
																if (block) openDetail(block);
															}}
														/>
													);
												})}
											</div>
										)}
									</div>

									{/* Legend + Map/Waffle 2-Icon Toggle */}
									<div className="pw-ctx-legend-bar" onMouseLeave={clearHover}>
										<div className="pw-ctx-legend">
											{TREEMAP_GROUP_ORDER.map((key) => {
												const group = treemapModel.groups.find((g) => g.key === key);
												if (!group) return null;
												return (
													<span
														key={key}
														className="pw-ctx-leg"
														onMouseEnter={() => setHoverFocus({ kind: "group", group: key })}
													>
														<i className={`pw-ctx-dot k-${key}`} aria-hidden />
														<span className="n">{groupLabel(key)}</span>
														<span className="v">{fmtTokens(Math.round(group.displayValue))}</span>
													</span>
												);
											})}
											{treemapModel.freeTokens !== null && treemapModel.freeTokens > 0 && (
												<span
													className="pw-ctx-leg"
													onMouseEnter={() => setHoverFocus({ kind: "free" })}
												>
													<i className="pw-ctx-dot free" aria-hidden />
													<span className="n">{t.contextRemainingSpace}</span>
													<span className="v">{fmtTokens(treemapModel.freeTokens)}</span>
												</span>
											)}
										</div>

										<div className="pw-ctx-look" role="group" aria-label={t.contextViewMap}>
											<button
												type="button"
												className={`pw-ctx-look-b${vizLook === "map" ? " on" : ""}`}
												aria-label={t.contextViewMap}
												aria-pressed={vizLook === "map"}
												title={t.contextViewMap}
												onClick={() => switchLook("map")}
											>
												<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
													<rect x="1.5" y="2" width="5" height="10" rx="1.2" />
													<rect x="7.5" y="2" width="5" height="4.5" rx="1.2" />
													<rect x="7.5" y="7.5" width="5" height="4.5" rx="1.2" />
												</svg>
											</button>
											<button
												type="button"
												className={`pw-ctx-look-b${vizLook === "grid" ? " on" : ""}`}
												aria-label={t.contextViewList}
												aria-pressed={vizLook === "grid"}
												title={t.contextViewList}
												onClick={() => switchLook("grid")}
											>
												<svg width="13" height="13" viewBox="0 0 14 14" aria-hidden>
													<rect x="2" y="2" width="2.8" height="2.8" rx="0.7" />
													<rect x="5.6" y="2" width="2.8" height="2.8" rx="0.7" />
													<rect x="9.2" y="2" width="2.8" height="2.8" rx="0.7" />
													<rect x="2" y="5.6" width="2.8" height="2.8" rx="0.7" />
													<rect x="5.6" y="5.6" width="2.8" height="2.8" rx="0.7" />
													<rect x="9.2" y="5.6" width="2.8" height="2.8" rx="0.7" />
													<rect x="2" y="9.2" width="2.8" height="2.8" rx="0.7" />
													<rect x="5.6" y="9.2" width="2.8" height="2.8" rx="0.7" />
													<rect x="9.2" y="9.2" width="2.8" height="2.8" rx="0.7" />
												</svg>
											</button>
										</div>
									</div>

									{/* Contents List */}
									<div className="pw-ctx-contents">
										<div className="pw-ctx-contents-head">
											{hoverFocus?.kind === "tile" ? (
												<span className="pw-ctx-hover-pill">{blockLabel(hoverFocus.block)}</span>
											) : (
												<span className="pw-ctx-k">{t.contextContentTitle}</span>
											)}
											<div className="pw-ctx-segs ml-auto" role="tablist" aria-label={t.contextContentTitle}>
												<button
													type="button"
													role="tab"
													aria-selected={contentsFilter === "all"}
													className={`pw-ctx-seg${contentsFilter === "all" ? " on" : ""}`}
													onClick={() => { setContentsFilter("all"); setShowAllRows(false); }}
												>
													{t.contextGroupAll}
												</button>
												{TREEMAP_GROUP_ORDER.map((key) => (
													<button
														key={key}
														type="button"
														role="tab"
														aria-selected={contentsFilter === key}
														className={`pw-ctx-seg${contentsFilter === key ? " on" : ""}`}
														onClick={() => { setContentsFilter(key); setShowAllRows(false); }}
													>
														{groupLabel(key)}
													</button>
												))}
											</div>
										</div>

										<div className="pw-ctx-rows" onMouseLeave={clearHover}>
											{visibleRows.length === 0 ? (
												<div className="py-3 text-xs" style={{ color: "var(--dsw-label-tertiary)" }}>
													{t.contextInspectorEmpty}
												</div>
											) : (
												visibleRows.map((block) => {
													const titleText = blockLabel(block);
													const rowActive = hoverFocus?.kind === "tile" && (
														hoverFocus.block.id === block.id || hoverFocus.tileId === (block.tileId ?? block.id)
													);
													const barPct = Math.max(3, Math.min(100, (block.displayValue / maxRowDisplay) * 100));
													return (
														<button
															key={block.id}
															type="button"
															className="pw-ctx-row"
															data-active={rowActive || undefined}
															onMouseEnter={() => setHoverFocus({ kind: "tile", tileId: block.tileId ?? block.id, block })}
															onClick={() => openDetail(block)}
														>
															<i className={`pw-ctx-dot k-${block.group}`} aria-hidden />
															<span className="pw-ctx-name">
																<b>{titleText}</b>
																{block.sublabel && <small>{block.sublabel}</small>}
															</span>
															{block.count > 1 && !block.isOther && block.group === "toolResults" && (
																<span className="pw-ctx-x">×{block.count}</span>
															)}
															{block.tag && <span className="pw-ctx-tag">{block.tag}</span>}
															<span className="pw-ctx-mini hidden sm:inline-block" aria-hidden>
																<i className={`k-${block.group}`} style={{ width: `${barPct}%` }} />
															</span>
															<span className="pw-ctx-v">{fmtTokens(Math.round(block.displayValue))}</span>
														</button>
													);
												})
											)}
										</div>

										{!showAllRows && filteredRows.length > DEFAULT_VISIBLE_ROWS && (
											<button
												type="button"
												className="pw-ctx-more"
												onClick={() => setShowAllRows(true)}
											>
												{t.contextInspectorShowMore.replace("{count}", String(filteredRows.length - DEFAULT_VISIBLE_ROWS))}
											</button>
										)}
									</div>

									{/* Session Trend Sparkline */}
									{sparkline && (
										<div className="pw-ctx-sparkline">
											<span className="flex-none text-[11px]" style={{ color: "var(--dsw-label-tertiary)" }}>
												{t.contextSessionTrend}
											</span>
											<svg viewBox="0 0 100 28" preserveAspectRatio="none" className="h-7 min-w-0 flex-1 overflow-visible" aria-hidden>
												<polygon points={sparkline.areaPoints} fill="color-mix(in srgb, var(--pw-k-chat) 14%, transparent)" />
												<polyline
													points={sparkline.linePoints}
													fill="none"
													stroke="var(--pw-k-chat)"
													strokeWidth="1.5"
													strokeLinejoin="round"
													vectorEffect="non-scaling-stroke"
												/>
												<circle cx={sparkline.last.x} cy={sparkline.last.y} r="2.2" fill="var(--dsw-bg-base)" stroke="var(--pw-k-chat)" strokeWidth="1.5" />
											</svg>
											<span className="flex-none font-mono text-[11px]" style={{ color: "var(--dsw-label-tertiary)" }}>
												{t.contextSessionTurns.replace("{n}", String(treemapModel.trend.turns))} · {t.contextSessionRequests.replace("{n}", String(treemapModel.trend.requests))}
											</span>
										</div>
									)}
								</div>
							)}
						</div>
					</>
				)}

				{/* Magpie Dark Floating Tooltip */}
				{tooltip && !detailBlock && (
					<div
						ref={tipRef}
						className="pw-ctx-tip"
						style={{
							left: tooltip.left,
							top: tooltip.top,
							transform: tooltip.placement === "above" ? "translateY(-100%)" : undefined,
						}}
					>
						{tooltip.focus.kind === "free" ? (
							<div className="pw-ctx-tip-head">
								<i className="pw-ctx-dot free" aria-hidden />
								<b>{t.contextRemainingSpace}</b>
								<span className="grow" />
								<span>{treemapModel.freeTokens !== null ? fmtTokens(treemapModel.freeTokens) : "—"}</span>
							</div>
						) : tooltip.focus.kind === "tile" ? (() => {
							const b = tooltip.focus.block;
							const subs = "subItems" in b && Array.isArray(b.subItems) && (b.subItems.length > 1 || (b.id === "toolResults:all" && b.subItems.length >= 1)) ? b.subItems : null;
							if (subs) {
								const shown = subs.slice(0, 5);
								return (
									<>
										<div className="pw-ctx-tip-head">
											<i className={`pw-ctx-dot k-${b.group}`} aria-hidden />
											<b>{blockLabel(b)}</b>
											<span className="grow" />
											<span>{fmtTokens(Math.round(b.displayValue))} · {Math.max(1, Math.round(b.share * 100))}%</span>
										</div>
										{shown.map((sub) => (
											<div key={sub.id} className="pw-ctx-tip-row">
												<span className="n">{subItemLabel(sub)}</span>
												<span className="v">{fmtTokens(Math.round(sub.displayValue))}</span>
											</div>
										))}
										{subs.length > shown.length && (
											<div className="pw-ctx-tip-more">{t.contextMoreItems.replace("{n}", String(subs.length - shown.length))}</div>
										)}
									</>
								);
							}
							return (
								<>
									<div className="pw-ctx-tip-head">
										<i className={`pw-ctx-dot k-${b.group}`} aria-hidden />
										<b>{blockLabel(b)}</b>
									</div>
									<div className="pw-ctx-tip-sub">
										{groupLabel(b.group)} · {fmtTokens(Math.round(b.displayValue))} {unitLabel} · {Math.max(1, Math.round(b.share * 100))}%
									</div>
								</>
							);
						})() : null}
					</div>
				)}
			</div>
		</div>,
		document.body,
	);
}

export function ContextInspectorModal({
	open,
	initialCategory = "all",
	categoryMeta,
	messages,
	model,
	sessionId,
	refreshKey,
	cold,
	isPostCompaction,
	usedTokens,
	contextWindow,
	reservedTokens,
	lastUsage,
	onContextWindowSaved,
	onLoadFull,
	onClose,
}: {
	open: boolean;
	initialCategory?: ContextCategoryKey | "all";
	categoryMeta?: ContextCategoryMeta[];
	messages: ContextMessageLike[];
	model?: { provider: string; id: string } | null;
	sessionId?: string | null;
	refreshKey?: unknown;
	cold?: boolean;
	isPostCompaction?: boolean;
	usedTokens?: number | null;
	contextWindow?: number | null;
	reservedTokens?: number;
	lastUsage?: UsageLike | null;
	onContextWindowSaved?: (value: number) => void;
	onLoadFull?: () => Promise<unknown> | unknown;
	onClose: () => void;
}) {
	if (!open) return null;
	return (
		<ContextInspectorModalInner
			key={initialCategory}
			initialCategory={initialCategory}
			categoryMeta={categoryMeta}
			messages={messages}
			model={model}
			sessionId={sessionId}
			refreshKey={refreshKey}
			cold={cold}
			isPostCompaction={isPostCompaction}
			usedTokens={usedTokens}
			contextWindow={contextWindow}
			reservedTokens={reservedTokens}
			lastUsage={lastUsage}
			onContextWindowSaved={onContextWindowSaved}
			onLoadFull={onLoadFull}
			onClose={onClose}
		/>
	);
}
