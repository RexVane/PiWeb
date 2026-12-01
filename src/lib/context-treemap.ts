import {
	inContextMessages,
	type ContextCategoryKey,
	type ContextInspectItem,
	type ContextMessageLike,
	type EffectiveContextResponse,
} from "@/lib/effective-context";

export type TreemapGroupKey = "system" | "tools" | "files" | "toolResults" | "conversation";

export const TREEMAP_GROUP_ORDER: readonly TreemapGroupKey[] = [
	"system",
	"tools",
	"files",
	"toolResults",
	"conversation",
];

export interface TreemapRect {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface TreemapSubItemSummary {
	id: string;
	label: string;
	sublabel?: string;
	displayValue: number;
	chars: number;
}

export interface TreemapBlock {
	id: string;
	group: TreemapGroupKey;
	label: string;
	sublabel?: string;
	count: number;
	chars: number;
	displayValue: number;
	share: number;
	itemIds: string[];
	primaryCategory: ContextCategoryKey;
	isOther?: boolean;
	isEarlierTurns?: boolean;
	isGroupTile?: boolean;
	tag?: string;
	turn?: number;
	tileId?: string;
}

export interface LaidOutTreemapBlock extends TreemapBlock {
	rect: TreemapRect;
	pxRect: TreemapRect;
	subItems?: TreemapSubItemSummary[];
}

export interface TreemapGroupSummary {
	key: TreemapGroupKey;
	chars: number;
	displayValue: number;
	share: number;
	rect: TreemapRect;
	blocks: LaidOutTreemapBlock[];
}

export interface ContextCacheSummary {
	reported: boolean;
	hitPercent: number | null;
	cachedTokens: number;
	cacheWriteTokens: number;
	freshInputTokens: number;
	addedTokens: number;
	totalInputTokens: number;
}

export interface ContextSessionPoint {
	index: number;
	tokens: number;
	turn?: number;
}

export interface WaffleCell {
	index: number;
	group: TreemapGroupKey | "free";
	blockId: string | null;
}

export interface ContextTreemapModel {
	usedTokens: number | null;
	usedTokensSource: "measured" | "estimated" | "chars";
	contextWindow: number | null;
	reservedTokens: number;
	freeTokens: number | null;
	usedPercent: number | null;
	health: "healthy" | "elevated" | "critical";
	remainingRequestsEstimate: number | null;
	unit: "tokens" | "chars";
	totalChars: number;
	totalDisplayValue: number;
	cache: ContextCacheSummary;
	groups: TreemapGroupSummary[];
	blocks: LaidOutTreemapBlock[];
	allBlocks: TreemapBlock[];
	itemsById: Record<string, ContextInspectItem>;
	freeRect: TreemapRect | null;
	freePxRect: TreemapRect | null;
	viewport: { width: number; height: number };
	trend: {
		points: ContextSessionPoint[];
		turns: number;
		requests: number;
	};
}

export interface UsageLike {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export interface BuildContextTreemapInput {
	data: EffectiveContextResponse | null;
	usedTokens?: number | null;
	contextWindow?: number | null;
	reservedTokens?: number;
	messages?: ContextMessageLike[];
	lastUsage?: UsageLike | null;
	viewport?: { width: number; height: number };
}

interface InternalBlock extends TreemapBlock {
	estTokens: number;
	sourceBlocks?: InternalBlock[];
}

interface ScaledNode<T> {
	item: T;
	area: number;
}

const DEFAULT_VIEWPORT = { width: 1000, height: 340 };
const TILE_MIN = 1600;
const TILE_MAX = 10;
const TILE_FLOOR = 700;
const TILE_SIDE = 18;

function nonNeg(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function median(values: number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[sorted.length >> 1];
}

function estimateTokensOfItem(item: ContextInspectItem): number {
	const chars = Math.max(0, item.chars || item.content.length);
	if (chars === 0) return 0;
	const content = item.content;
	if (!content) return Math.max(1, Math.ceil(chars / 4));
	let ascii = 0;
	let nonAscii = 0;
	for (let i = 0; i < content.length; ) {
		const cp = content.codePointAt(i) ?? 0;
		if (cp < 128) ascii += 1;
		else nonAscii += 1;
		i += cp > 0xffff ? 2 : 1;
	}
	const sample = Math.ceil(ascii / 4) + nonAscii;
	if (item.truncated && content.length > 0 && chars > content.length) {
		return Math.max(1, Math.round(sample * (chars / content.length)));
	}
	return Math.max(1, sample);
}

function worstAspectRatio<T>(row: ScaledNode<T>[], sideLength: number): number {
	if (row.length === 0 || sideLength <= 0) return Number.POSITIVE_INFINITY;
	let sum = 0;
	let minA = Number.POSITIVE_INFINITY;
	let maxA = 0;
	for (const node of row) {
		sum += node.area;
		if (node.area < minA) minA = node.area;
		if (node.area > maxA) maxA = node.area;
	}
	if (sum <= 0 || minA <= 0) return Number.POSITIVE_INFINITY;
	const s2 = sideLength * sideLength;
	return Math.max((s2 * maxA) / (sum * sum), (sum * sum) / (s2 * minA));
}

function squarifyInRect<T extends { value: number }>(
	items: T[],
	x0: number,
	y0: number,
	width: number,
	height: number,
	preserveOrder = false,
): Array<T & TreemapRect> {
	if (width <= 0 || height <= 0) return [];
	const filtered = items.filter((item) => Number.isFinite(item.value) && item.value > 0);
	const positive = preserveOrder ? filtered : filtered.sort((a, b) => b.value - a.value);
	if (positive.length === 0) return [];

	const totalValue = positive.reduce((sum, item) => sum + item.value, 0);
	const totalArea = width * height;
	if (totalValue <= 0 || totalArea <= 0) return [];

	const scale = totalArea / totalValue;
	const remaining: ScaledNode<T>[] = positive.map((item) => ({
		item,
		area: item.value * scale,
	}));

	const output: Array<T & TreemapRect> = [];
	let rx = x0;
	let ry = y0;
	let rw = width;
	let rh = height;
	let row: ScaledNode<T>[] = [];

	const layoutRow = (currentRow: ScaledNode<T>[]) => {
		if (currentRow.length === 0) return;
		const rowArea = currentRow.reduce((sum, node) => sum + node.area, 0);
		if (rowArea <= 0 || rw <= 0 || rh <= 0) return;

		if (rw >= rh) {
			const colW = Math.min(rw, rowArea / rh);
			let cy = ry;
			for (let i = 0; i < currentRow.length; i += 1) {
				const node = currentRow[i];
				const isLast = i === currentRow.length - 1;
				const cellH = isLast
					? Math.max(0, ry + rh - cy)
					: Math.max(0, colW > 0 ? node.area / colW : 0);
				output.push({
					...node.item,
					x: rx,
					y: cy,
					w: Math.max(0, colW),
					h: cellH,
				});
				cy += cellH;
			}
			rx += colW;
			rw = Math.max(0, rw - colW);
		} else {
			const rowH = Math.min(rh, rowArea / rw);
			let cx = rx;
			for (let i = 0; i < currentRow.length; i += 1) {
				const node = currentRow[i];
				const isLast = i === currentRow.length - 1;
				const cellW = isLast
					? Math.max(0, rx + rw - cx)
					: Math.max(0, rowH > 0 ? node.area / rowH : 0);
				output.push({
					...node.item,
					x: cx,
					y: ry,
					w: cellW,
					h: Math.max(0, rowH),
				});
				cx += cellW;
			}
			ry += rowH;
			rh = Math.max(0, rh - rowH);
		}
	};

	for (const next of remaining) {
		const shortSide = Math.max(1e-6, Math.min(rw, rh));
		if (row.length === 0) {
			row.push(next);
			continue;
		}
		const currentWorst = worstAspectRatio(row, shortSide);
		const candidateWorst = worstAspectRatio([...row, next], shortSide);
		if (candidateWorst <= currentWorst) {
			row.push(next);
		} else {
			layoutRow(row);
			row = [next];
		}
	}
	layoutRow(row);
	return output;
}

/** Ordered Strip Treemap: keeps input sequence left-to-right, top-to-bottom. */
function stripLayoutInRect<T extends { value: number }>(
	items: T[],
	x0: number,
	y0: number,
	width: number,
	height: number,
): Array<T & TreemapRect> {
	if (width <= 0 || height <= 0) return [];
	const positive = items.filter((item) => Number.isFinite(item.value) && item.value > 0);
	if (positive.length === 0) return [];

	const totalValue = positive.reduce((sum, item) => sum + item.value, 0);
	const totalArea = width * height;
	if (totalValue <= 0 || totalArea <= 0) return [];

	const scale = totalArea / totalValue;
	const nodes: ScaledNode<T>[] = positive.map((item) => ({ item, area: item.value * scale }));
	const output: Array<T & TreemapRect> = [];
	let cy = y0;
	let row: ScaledNode<T>[] = [];

	const flushStrip = (currentRow: ScaledNode<T>[], isFinal: boolean) => {
		if (currentRow.length === 0 || cy >= y0 + height) return;
		const remainingH = Math.max(0, y0 + height - cy);
		const rowArea = currentRow.reduce((sum, node) => sum + node.area, 0);
		if (remainingH <= 0 || (!isFinal && rowArea <= 0)) return;
		const rowH = isFinal ? remainingH : Math.min(remainingH, width > 0 ? rowArea / width : 0);
		let cx = x0;
		for (let i = 0; i < currentRow.length; i += 1) {
			const node = currentRow[i];
			const isLast = i === currentRow.length - 1;
			const cellW = isLast ? Math.max(0, x0 + width - cx) : Math.max(0, rowH > 0 ? node.area / rowH : 0);
			output.push({
				...node.item,
				x: cx,
				y: cy,
				w: cellW,
				h: rowH,
			});
			cx += cellW;
		}
		cy += rowH;
	};

	for (const next of nodes) {
		if (row.length === 0) {
			row.push(next);
			continue;
		}
		if (worstAspectRatio([...row, next], width) <= worstAspectRatio(row, width)) {
			row.push(next);
		} else {
			flushStrip(row, false);
			row = [next];
		}
	}
	flushStrip(row, true);
	return output;
}

/**
 * Standard Squarified Treemap layout inside [0..width] × [0..height].
 * Preserves total area and returns percentage/coordinate bounds for each positive-value item.
 */
export function squarifyTreemap<T extends { value: number }>(
	items: T[],
	width = 100,
	height = 100,
): Array<T & TreemapRect> {
	return squarifyInRect(items, 0, 0, width, height);
}

function splitFilePath(rawPath: string): { label: string; sublabel?: string } {
	const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
	if (!cleaned) return { label: rawPath.trim() };
	const lastSep = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
	if (lastSep < 0) return { label: cleaned };
	const label = cleaned.slice(lastSep + 1) || cleaned;
	const dir = cleaned.slice(0, lastSep);
	return { label, ...(dir ? { sublabel: dir } : {}) };
}

function isReadFileOutput(item: ContextInspectItem): boolean {
	if (item.category !== "output") return false;
	if (item.title.trim().toLowerCase() !== "read") return false;
	return Boolean(item.subtitle && item.subtitle.trim().length > 0);
}

function makeEmptyGroupBuckets(): Record<TreemapGroupKey, InternalBlock[]> {
	return {
		system: [],
		tools: [],
		files: [],
		toolResults: [],
		conversation: [],
	};
}

function buildGroupBlocks(data: EffectiveContextResponse | null): {
	rawBuckets: Record<TreemapGroupKey, InternalBlock[]>;
	allBlocksRaw: InternalBlock[];
	itemsById: Record<string, ContextInspectItem>;
	estTokensById: Record<string, number>;
} {
	const rawBuckets = makeEmptyGroupBuckets();
	const itemsById: Record<string, ContextInspectItem> = {};
	const estTokensById: Record<string, number> = {};
	if (!data) return { rawBuckets, allBlocksRaw: [], itemsById, estTokensById };

	for (const cat of Object.keys(data.categories) as ContextCategoryKey[]) {
		for (const item of data.categories[cat] ?? []) {
			itemsById[item.id] = item;
			estTokensById[item.id] = estimateTokensOfItem(item);
		}
	}

	const estOf = (item: ContextInspectItem) => estTokensById[item.id] ?? estimateTokensOfItem(item);

	// 1. System: system + memory + skills
	for (const cat of ["system", "memory", "skills"] as const) {
		for (const item of data.categories[cat] ?? []) {
			if (item.chars <= 0) continue;
			rawBuckets.system.push({
				id: `sys:${item.id}`,
				group: "system",
				label: item.title || cat,
				sublabel: item.subtitle,
				count: 1,
				chars: item.chars,
				estTokens: estOf(item),
				displayValue: item.chars,
				share: 0,
				itemIds: [item.id],
				primaryCategory: cat,
			});
		}
	}

	// 2. Tools: aggregate builtin & custom schemas cleanly
	for (const cat of ["builtin", "custom"] as const) {
		const items = (data.categories[cat] ?? []).filter((item) => item.chars > 0);
		if (items.length === 0) continue;
		const chars = items.reduce((sum, item) => sum + item.chars, 0);
		const estTokens = items.reduce((sum, item) => sum + estOf(item), 0);
		rawBuckets.tools.push({
			id: `tools:${cat}`,
			group: "tools",
			label: cat === "builtin" ? "System Tools" : "Custom Tools",
			count: items.length,
			chars,
			estTokens,
			displayValue: chars,
			share: 0,
			itemIds: items.map((item) => item.id),
			primaryCategory: cat,
		});
	}

	// 3. Files (read outputs with path) & 4. Tool Results (remaining output + call)
	const fileMap = new Map<string, { label: string; sublabel?: string; count: number; chars: number; estTokens: number; itemIds: string[] }>();
	const toolMap = new Map<string, { label: string; count: number; chars: number; estTokens: number; itemIds: string[]; hasOutput: boolean; outputChars: number; callChars: number }>();

	for (const item of data.categories.output ?? []) {
		if (item.chars <= 0) continue;
		const est = estOf(item);
		if (isReadFileOutput(item)) {
			const filePath = item.subtitle!.trim();
			const existing = fileMap.get(filePath);
			if (existing) {
				existing.count += 1;
				existing.chars += item.chars;
				existing.estTokens += est;
				existing.itemIds.push(item.id);
			} else {
				const { label, sublabel } = splitFilePath(filePath);
				fileMap.set(filePath, { label, sublabel, count: 1, chars: item.chars, estTokens: est, itemIds: [item.id] });
			}
			continue;
		}
		const name = item.title.trim() || "tool";
		const key = name.toLowerCase();
		const existing = toolMap.get(key);
		if (existing) {
			existing.count += 1;
			existing.chars += item.chars;
			existing.estTokens += est;
			existing.outputChars += item.chars;
			existing.hasOutput = true;
			existing.itemIds.push(item.id);
		} else {
			toolMap.set(key, {
				label: name,
				count: 1,
				chars: item.chars,
				estTokens: est,
				itemIds: [item.id],
				hasOutput: true,
				outputChars: item.chars,
				callChars: 0,
			});
		}
	}

	for (const item of data.categories.call ?? []) {
		if (item.chars <= 0) continue;
		const est = estOf(item);
		const name = item.title.trim() || "tool";
		const key = name.toLowerCase();
		const existing = toolMap.get(key);
		if (existing) {
			existing.count += 1;
			existing.chars += item.chars;
			existing.estTokens += est;
			existing.callChars += item.chars;
			existing.itemIds.push(item.id);
		} else {
			toolMap.set(key, {
				label: name,
				count: 1,
				chars: item.chars,
				estTokens: est,
				itemIds: [item.id],
				hasOutput: false,
				outputChars: 0,
				callChars: item.chars,
			});
		}
	}

	rawBuckets.files = [...fileMap.entries()].map(([filePath, entry]) => ({
		id: `file:${filePath}`,
		group: "files",
		label: entry.label,
		sublabel: entry.sublabel,
		count: entry.count,
		chars: entry.chars,
		estTokens: entry.estTokens,
		displayValue: entry.chars,
		share: 0,
		itemIds: entry.itemIds,
		primaryCategory: "output",
		tag: "read",
	}));

	rawBuckets.toolResults = [...toolMap.entries()].map(([key, entry]) => ({
		id: `tool:${key}`,
		group: "toolResults",
		label: entry.label,
		count: entry.count,
		chars: entry.chars,
		estTokens: entry.estTokens,
		displayValue: entry.chars,
		share: 0,
		itemIds: entry.itemIds,
		primaryCategory: entry.outputChars >= entry.callChars && entry.hasOutput ? "output" : "call",
		tag: entry.hasOutput ? "result" : "call",
	}));

	// 5. Conversation: user + text + thinking grouped by turn, plus compacted history
	const turnMap = new Map<number, {
		chars: number;
		estTokens: number;
		count: number;
		itemIds: string[];
		catChars: Record<"user" | "text" | "thinking", number>;
	}>();
	const unnumbered: Array<{ item: ContextInspectItem; cat: "user" | "text" | "thinking"; est: number }> = [];

	for (const cat of ["user", "text", "thinking"] as const) {
		for (const item of data.categories[cat] ?? []) {
			if (item.chars <= 0) continue;
			const est = estOf(item);
			if (typeof item.turn === "number" && item.turn > 0) {
				const existing = turnMap.get(item.turn);
				if (existing) {
					existing.chars += item.chars;
					existing.estTokens += est;
					existing.count += 1;
					existing.itemIds.push(item.id);
					existing.catChars[cat] += item.chars;
				} else {
					turnMap.set(item.turn, {
						chars: item.chars,
						estTokens: est,
						count: 1,
						itemIds: [item.id],
						catChars: {
							user: cat === "user" ? item.chars : 0,
							text: cat === "text" ? item.chars : 0,
							thinking: cat === "thinking" ? item.chars : 0,
						},
					});
				}
			} else {
				unnumbered.push({ item, cat, est });
			}
		}
	}

	const turnConvBlocks: InternalBlock[] = [...turnMap.entries()]
		.sort((a, b) => a[0] - b[0])
		.map(([turn, entry]) => {
			const primaryCategory: ContextCategoryKey =
				entry.catChars.text >= entry.catChars.user && entry.catChars.text >= entry.catChars.thinking
					? "text"
					: entry.catChars.user >= entry.catChars.thinking
						? "user"
						: "thinking";
			return {
				id: `turn:${turn}`,
				group: "conversation",
				label: `Turn ${turn}`,
				turn,
				count: entry.count,
				chars: entry.chars,
				estTokens: entry.estTokens,
				displayValue: entry.chars,
				share: 0,
				itemIds: entry.itemIds,
				primaryCategory,
			};
		});

	const unnumberedConvBlocks: InternalBlock[] = unnumbered.length > 0
		? [{
			id: "conv:unnumbered",
			group: "conversation",
			label: unnumbered[0].item.title || "Messages",
			count: unnumbered.length,
			chars: unnumbered.reduce((sum, e) => sum + e.item.chars, 0),
			estTokens: unnumbered.reduce((sum, e) => sum + e.est, 0),
			displayValue: unnumbered.reduce((sum, e) => sum + e.item.chars, 0),
			share: 0,
			itemIds: unnumbered.map((e) => e.item.id),
			primaryCategory: unnumbered[0].cat,
		}]
		: [];

	const compactedConvBlocks: InternalBlock[] = [];
	for (const item of data.categories.compacted ?? []) {
		if (item.chars <= 0) continue;
		compactedConvBlocks.push({
			id: `compacted:${item.id}`,
			group: "conversation",
			label: item.title || "Compacted",
			count: 1,
			chars: item.chars,
			estTokens: estOf(item),
			displayValue: item.chars,
			share: 0,
			itemIds: [item.id],
			primaryCategory: "compacted",
			tag: "compaction",
		});
	}
	rawBuckets.conversation = [...compactedConvBlocks, ...turnConvBlocks, ...unnumberedConvBlocks];

	const allBlocksRaw = TREEMAP_GROUP_ORDER.flatMap((group) => rawBuckets[group]);
	return { rawBuckets, allBlocksRaw, itemsById, estTokensById };
}

function extractCacheAndTrend(
	data: EffectiveContextResponse | null,
	messages: ContextMessageLike[] | undefined,
	lastUsage: UsageLike | null | undefined,
	freeTokens: number | null,
): {
	cache: ContextCacheSummary;
	trend: { points: ContextSessionPoint[]; turns: number; requests: number };
	remainingRequestsEstimate: number | null;
	fallbackLastUsageInput: number;
} {
	const context = messages ? inContextMessages(messages) : { messages: [] as ContextMessageLike[], since: undefined };
	const clientPoints: ContextSessionPoint[] = [];
	let clientTurns = 0;
	let fallbackUsage: UsageLike | null = null;
	let fallbackLastUsageInput = 0;

	for (const msg of context.messages) {
		if (msg.role === "user") clientTurns += 1;
		if (
			msg.role === "assistant"
			&& msg.stopReason !== "error"
			&& msg.stopReason !== "aborted"
			&& msg.stopReason !== "pending"
			&& (context.since === undefined || (msg.timestamp ?? 0) >= context.since)
			&& msg.usage
		) {
			const input = nonNeg(msg.usage.input);
			const cacheRead = nonNeg(msg.usage.cacheRead);
			const cacheWrite = nonNeg(msg.usage.cacheWrite);
			const output = nonNeg(msg.usage.output);
			const totalInput = input + cacheRead + cacheWrite;
			if (totalInput > 0 || output > 0) {
				fallbackUsage = msg.usage;
				fallbackLastUsageInput = totalInput;
			}
			if (totalInput > 0) {
				clientPoints.push({ index: clientPoints.length + 1, tokens: totalInput, ...(clientTurns > 0 ? { turn: clientTurns } : {}) });
			}
		}
	}

	const serverPoints = data?.usage?.requestPoints ?? [];
	const points: ContextSessionPoint[] = serverPoints.length > 0
		? serverPoints.map((pt) => ({ index: pt.index, tokens: pt.tokens, ...(pt.turn !== undefined ? { turn: pt.turn } : {}) }))
		: clientPoints;
	const turns = data?.usage ? (data.usage.turns > 0 ? data.usage.turns : clientTurns) : clientTurns;

	const usage = data?.usage?.lastUsage ?? lastUsage ?? fallbackUsage;
	const freshInput = nonNeg(usage?.input);
	const cacheRead = nonNeg(usage?.cacheRead);
	const cacheWrite = nonNeg(usage?.cacheWrite);
	const totalInputTokens = freshInput + cacheRead + cacheWrite;
	const reported = cacheRead > 0 || cacheWrite > 0;
	const hitPercent = !reported || totalInputTokens <= 0
		? null
		: cacheRead >= totalInputTokens
			? 100
			: Math.min(99, Math.round((cacheRead / totalInputTokens) * 100));

	// Magpie headroom: median positive prompt delta excluding compaction resets (< 0.6x)
	let remainingRequestsEstimate: number | null = null;
	if (freeTokens !== null && freeTokens > 0 && points.length >= 2) {
		const steps: number[] = [];
		for (let i = 1; i < points.length; i += 1) {
			const delta = points[i].tokens - points[i - 1].tokens;
			if (delta > 0 && points[i].tokens >= points[i - 1].tokens * 0.6) {
				steps.push(delta);
			}
		}
		const growth = median(steps);
		if (growth > 0) {
			remainingRequestsEstimate = Math.max(1, Math.floor(freeTokens / growth));
		}
	}

	return {
		cache: {
			reported,
			hitPercent,
			cachedTokens: cacheRead,
			cacheWriteTokens: cacheWrite,
			freshInputTokens: freshInput,
			addedTokens: freshInput + cacheWrite,
			totalInputTokens,
		},
		trend: {
			points,
			turns,
			requests: points.length,
		},
		remainingRequestsEstimate,
		fallbackLastUsageInput,
	};
}

function flooredValues<T extends { value: number }>(items: T[], area: number, floorArea = TILE_FLOOR): T[] {
	const sum = items.reduce((acc, item) => acc + item.value, 0);
	if (sum <= 0 || area <= 0) return items.map((item) => ({ ...item }));
	const minVal = (sum * floorArea) / Math.max(1, area);
	return items.map((item) => ({ ...item, value: Math.max(item.value, minVal) }));
}

function toPctRect(px: TreemapRect, width: number, height: number): TreemapRect {
	return {
		x: width > 0 ? (px.x / width) * 100 : 0,
		y: height > 0 ? (px.y / height) * 100 : 0,
		w: width > 0 ? (px.w / width) * 100 : 0,
		h: height > 0 ? (px.h / height) * 100 : 0,
	};
}

function leafSourceBlocks(block: InternalBlock): InternalBlock[] {
	return block.sourceBlocks && block.sourceBlocks.length > 0 ? block.sourceBlocks : [block];
}

/**
 * Distribute `totalCells` (default 400 = 50x8 waffle grid) proportionally across
 * blocks and remaining free space using Hamilton apportionment.
 */
export function buildWaffleCells(model: ContextTreemapModel, totalCells = 400): WaffleCell[] {
	if (totalCells <= 0) return [];
	const entries: Array<{ group: TreemapGroupKey | "free"; blockId: string | null; value: number }> = [];
	for (const group of TREEMAP_GROUP_ORDER) {
		const g = model.groups.find((item) => item.key === group);
		if (!g) continue;
		for (const block of g.blocks) {
			if (block.displayValue > 0) {
				entries.push({ group: block.group, blockId: block.id, value: block.displayValue });
			}
		}
	}
	if (model.freeTokens !== null && model.freeTokens > 0 && model.unit === "tokens") {
		entries.push({ group: "free", blockId: null, value: model.freeTokens });
	}
	const totalValue = entries.reduce((sum, e) => sum + e.value, 0);
	if (totalValue <= 0) return [];

	const allocated = entries.map((e, idx) => {
		const exact = (e.value / totalValue) * totalCells;
		const floor = Math.floor(exact);
		return { idx, ...e, count: floor, rem: exact - floor };
	});
	let remainder = totalCells - allocated.reduce((sum, a) => sum + a.count, 0);
	const byRem = [...allocated].sort((a, b) => b.rem - a.rem || a.idx - b.idx);
	for (let i = 0; i < byRem.length && remainder > 0; i += 1) {
		byRem[i].count += 1;
		remainder -= 1;
	}

	const cells: WaffleCell[] = [];
	for (const item of allocated) {
		for (let c = 0; c < item.count; c += 1) {
			cells.push({ index: cells.length, group: item.group, blockId: item.blockId });
		}
	}
	return cells;
}

export function buildContextTreemapModel(input: BuildContextTreemapInput): ContextTreemapModel {
	const W = Math.max(240, Math.round(input.viewport?.width ?? DEFAULT_VIEWPORT.width));
	const H = Math.max(140, Math.round(input.viewport?.height ?? DEFAULT_VIEWPORT.height));
	const viewport = { width: W, height: H };

	const serverMeasured = typeof input.data?.usage?.measuredInputTokens === "number"
		&& Number.isFinite(input.data.usage.measuredInputTokens)
		&& input.data.usage.measuredInputTokens > 0
		? input.data.usage.measuredInputTokens
		: undefined;
	const propUsed = typeof input.usedTokens === "number"
		&& Number.isFinite(input.usedTokens)
		&& input.usedTokens >= 0
		? input.usedTokens
		: undefined;
	const usedTokens = serverMeasured !== undefined ? serverMeasured : (propUsed ?? null);

	const contextWindow = typeof input.contextWindow === "number" && Number.isFinite(input.contextWindow) && input.contextWindow > 0
		? input.contextWindow
		: null;
	const reservedTokens = typeof input.reservedTokens === "number" && Number.isFinite(input.reservedTokens) && input.reservedTokens > 0
		? input.reservedTokens
		: 0;
	const freeTokens = contextWindow !== null && usedTokens !== null
		? Math.max(0, contextWindow - usedTokens)
		: null;
	const usedPercent = contextWindow !== null && usedTokens !== null
		? Math.max(0, Math.min(100, (usedTokens / contextWindow) * 100))
		: null;
	const health: "healthy" | "elevated" | "critical" =
		usedPercent !== null && usedPercent > 85
			? "critical"
			: usedPercent !== null && usedPercent >= 65
				? "elevated"
				: "healthy";

	const { cache, trend, remainingRequestsEstimate, fallbackLastUsageInput } = extractCacheAndTrend(
		input.data,
		input.messages,
		input.lastUsage,
		freeTokens,
	);

	const clientLastInputTokens = input.lastUsage
		? nonNeg(input.lastUsage.input) + nonNeg(input.lastUsage.cacheRead) + nonNeg(input.lastUsage.cacheWrite)
		: fallbackLastUsageInput;

	const usedTokensSource: "measured" | "estimated" | "chars" =
		serverMeasured !== undefined || (usedTokens !== null && usedTokens > 0 && clientLastInputTokens > 0)
			? "measured"
			: usedTokens !== null && usedTokens > 0
				? "estimated"
				: "chars";

	const { rawBuckets, allBlocksRaw, itemsById } = buildGroupBlocks(input.data);
	const rawGroups = TREEMAP_GROUP_ORDER.map((key) => {
		const blocks = rawBuckets[key];
		const chars = blocks.reduce((sum, b) => sum + b.chars, 0);
		const estTokens = blocks.reduce((sum, b) => sum + b.estTokens, 0);
		return { key, chars, estTokens, blocks };
	}).filter((g) => g.chars > 0);

	const totalChars = rawGroups.reduce((sum, g) => sum + g.chars, 0);
	const totalEstTokens = rawGroups.reduce((sum, g) => sum + g.estTokens, 0);
	const unit: "tokens" | "chars" = usedTokens !== null && usedTokens > 0 ? "tokens" : "chars";
	const totalDisplayValue = unit === "tokens" ? (usedTokens as number) : totalChars;

	// Largest-remainder token apportionment across semantic groups so totals match usedTokens cleanly.
	const groupDisplayMap = new Map<TreemapGroupKey, number>();
	if (unit === "tokens" && totalEstTokens > 0) {
		const targetTotal = Math.round(usedTokens as number);
		const apportioned = rawGroups.map((g, idx) => {
			const exact = (g.estTokens / totalEstTokens) * targetTotal;
			const floor = Math.floor(exact);
			return { idx, key: g.key, count: floor, rem: exact - floor };
		});
		let rem = targetTotal - apportioned.reduce((sum, a) => sum + a.count, 0);
		const sortedRem = [...apportioned].sort((a, b) => b.rem - a.rem || a.idx - b.idx);
		for (let i = 0; i < sortedRem.length && rem > 0; i += 1) {
			sortedRem[i].count += 1;
			rem -= 1;
		}
		for (const item of apportioned) {
			groupDisplayMap.set(item.key, item.count);
		}
	} else {
		for (const g of rawGroups) {
			groupDisplayMap.set(g.key, g.chars);
		}
	}

	const groupEstMap = new Map<TreemapGroupKey, number>(rawGroups.map((g) => [g.key, g.estTokens]));
	const groupCharMap = new Map<TreemapGroupKey, number>(rawGroups.map((g) => [g.key, g.chars]));

	const blockDisplayValue = (block: InternalBlock): number => {
		const groupDisplay = groupDisplayMap.get(block.group) ?? 0;
		if (unit === "tokens") {
			const groupEst = groupEstMap.get(block.group) ?? 0;
			if (groupEst > 0) return (block.estTokens / groupEst) * groupDisplay;
		}
		const groupChars = groupCharMap.get(block.group) ?? 0;
		return groupChars > 0 ? (block.chars / groupChars) * groupDisplay : block.chars;
	};

	const blockShare = (block: InternalBlock): number => {
		if (unit === "tokens") {
			return totalEstTokens > 0 ? block.estTokens / totalEstTokens : 0;
		}
		return totalChars > 0 ? block.chars / totalChars : 0;
	};

	const weightOf = (block: InternalBlock): number => (unit === "tokens" ? block.estTokens : block.chars);

	// Magpie power-curve used share (share^0.35): low fill stays readable without starving Free Space.
	let freeRect: TreemapRect | null = null;
	let freePxRect: TreemapRect | null = null;
	let usedW = W;
	if (contextWindow !== null && freeTokens !== null && freeTokens > 0 && usedTokens !== null && usedTokens > 0) {
		const scale = Math.max(contextWindow, usedTokens, 1);
		usedW = Math.min(W, Math.max(W * Math.pow(usedTokens / scale, 0.35), Math.min(W, 56)));
		if (freeTokens / scale >= 0.03) {
			usedW = Math.min(usedW, W - Math.min(W * 0.14, 72));
		}
		const freeW = Math.max(0, W - usedW);
		freePxRect = { x: usedW, y: 0, w: freeW, h: H };
		freeRect = toPctRect(freePxRect, W, H);
	}

	// Layout groups in pixel space with TILE_FLOOR + iterative TILE_SIDE sliver prevention.
	const groupNodes = flooredValues(
		rawGroups.map((g) => ({
			...g,
			value: unit === "tokens" ? g.estTokens : g.chars,
		})),
		usedW * H,
		TILE_FLOOR,
	);
	let laidOutGroups = squarifyInRect(groupNodes, 0, 0, usedW, H, true);
	for (let pass = 0; pass < 8; pass += 1) {
		const thin = laidOutGroups.filter((r) => Math.min(r.w, r.h) < TILE_SIDE);
		if (thin.length === 0) break;
		for (const r of thin) {
			const target = groupNodes.find((n) => n.key === r.key);
			if (target) {
				target.value *= (TILE_SIDE / Math.max(1, Math.min(r.w, r.h))) * 1.05;
			}
		}
		laidOutGroups = squarifyInRect(groupNodes, 0, 0, usedW, H, true);
	}

	const groups: TreemapGroupSummary[] = [];
	const flatBlocks: LaidOutTreemapBlock[] = [];
	const blockTileId = new Map<string, string>();

	const makeSubItems = (items: InternalBlock[]): TreemapSubItemSummary[] => {
		const leaves = items.flatMap(leafSourceBlocks);
		const allTurns = leaves.length > 0 && leaves.every((b) => typeof b.turn === "number");
		return [...leaves]
			.sort((a, b) => (allTurns ? (a.turn ?? 0) - (b.turn ?? 0) : weightOf(b) - weightOf(a) || b.chars - a.chars))
			.map((b) => ({
				id: b.id,
				label: b.label,
				...(b.sublabel ? { sublabel: b.sublabel } : {}),
				displayValue: blockDisplayValue(b),
				chars: b.chars,
			}));
	};

	const pushGroupCollapsedTile = (
		groupKey: TreemapGroupKey,
		groupPx: TreemapRect,
		id: string,
		label: string,
		tag: string | undefined,
		extra: Partial<TreemapBlock>,
		source: InternalBlock[],
	): LaidOutTreemapBlock[] => {
		const sorted = [...source].sort((a, b) => weightOf(b) - weightOf(a) || b.chars - a.chars);
		const chars = sorted.reduce((s, b) => s + b.chars, 0);
		const estTokens = sorted.reduce((s, b) => s + b.estTokens, 0);
		const merged: InternalBlock = {
			id,
			tileId: id,
			group: groupKey,
			label,
			count: sorted.length,
			chars,
			estTokens,
			displayValue: 0,
			share: 0,
			itemIds: sorted.flatMap((b) => b.itemIds),
			primaryCategory: sorted[0]?.primaryCategory ?? "output",
			...(tag ? { tag } : {}),
			...extra,
		};
		for (const src of source) {
			for (const leaf of leafSourceBlocks(src)) {
				blockTileId.set(leaf.id, id);
			}
		}
		const tile: LaidOutTreemapBlock = {
			id: merged.id,
			tileId: id,
			group: groupKey,
			label: merged.label,
			count: merged.count,
			chars: merged.chars,
			displayValue: blockDisplayValue(merged),
			share: blockShare(merged),
			itemIds: merged.itemIds,
			primaryCategory: merged.primaryCategory,
			...(merged.isOther ? { isOther: true } : {}),
			...(merged.isEarlierTurns ? { isEarlierTurns: true } : {}),
			...(merged.isGroupTile ? { isGroupTile: true } : {}),
			...(merged.tag ? { tag: merged.tag } : {}),
			rect: toPctRect(groupPx, W, H),
			pxRect: groupPx,
			...(sorted.length > 1 || id === "toolResults:all" ? { subItems: makeSubItems(sorted) } : {}),
		};
		flatBlocks.push(tile);
		return [tile];
	};

	for (const groupNode of laidOutGroups) {
		const groupPx: TreemapRect = {
			x: groupNode.x,
			y: groupNode.y,
			w: groupNode.w,
			h: groupNode.h,
		};
		const groupPct = toPctRect(groupPx, W, H);
		const rawGroupBlocks = rawBuckets[groupNode.key];
		let laidOutChildren: LaidOutTreemapBlock[] = [];

		if (groupNode.key === "files") {
			if (rawGroupBlocks.length === 1) {
				const only = rawGroupBlocks[0];
				blockTileId.set(only.id, only.id);
				const singleTile: LaidOutTreemapBlock = {
					id: only.id,
					tileId: only.id,
					group: "files",
					label: only.label,
					...(only.sublabel ? { sublabel: only.sublabel } : {}),
					count: only.count,
					chars: only.chars,
					displayValue: blockDisplayValue(only),
					share: blockShare(only),
					itemIds: only.itemIds,
					primaryCategory: only.primaryCategory,
					...(only.tag ? { tag: only.tag } : {}),
					rect: groupPct,
					pxRect: groupPx,
				};
				flatBlocks.push(singleTile);
				laidOutChildren = [singleTile];
			} else if (rawGroupBlocks.length > 1) {
				laidOutChildren = pushGroupCollapsedTile(
					"files",
					groupPx,
					"files:all",
					"Files",
					"read",
					{},
					rawGroupBlocks,
				);
			}
		} else if (groupNode.key === "toolResults") {
			if (rawGroupBlocks.length > 0) {
				const totalToolCount = rawGroupBlocks.reduce((s, b) => s + b.count, 0);
				laidOutChildren = pushGroupCollapsedTile(
					"toolResults",
					groupPx,
					"toolResults:all",
					"Tool Results",
					undefined,
					{ isGroupTile: true, count: totalToolCount },
					rawGroupBlocks,
				);
			}
		} else {
			const area = groupPx.w * groupPx.h;
			const toLaidTile = (b: InternalBlock, pxRect: TreemapRect, rect: TreemapRect): LaidOutTreemapBlock => {
				for (const leaf of leafSourceBlocks(b)) {
					blockTileId.set(leaf.id, b.id);
				}
				const subItems = b.sourceBlocks && b.sourceBlocks.length > 1 ? makeSubItems([b]) : undefined;
				const tile: LaidOutTreemapBlock = {
					id: b.id,
					tileId: b.id,
					group: b.group,
					label: b.label,
					...(b.sublabel ? { sublabel: b.sublabel } : {}),
					count: b.count,
					chars: b.chars,
					displayValue: blockDisplayValue(b),
					share: blockShare(b),
					itemIds: b.itemIds,
					primaryCategory: b.primaryCategory,
					...(b.isOther ? { isOther: true } : {}),
					...(b.isEarlierTurns ? { isEarlierTurns: true } : {}),
					...(b.tag ? { tag: b.tag } : {}),
					...(b.turn !== undefined ? { turn: b.turn } : {}),
					rect,
					pxRect,
					...(subItems ? { subItems } : {}),
				};
				flatBlocks.push(tile);
				return tile;
			};

			if (rawGroupBlocks.length === 1) {
				laidOutChildren = [toLaidTile(rawGroupBlocks[0], groupPx, groupPct)];
			} else if (area < TILE_MIN * 2) {
				laidOutChildren = pushGroupCollapsedTile(
					groupNode.key,
					groupPx,
					`group:${groupNode.key}`,
					groupNode.key,
					undefined,
					{ isGroupTile: true },
					rawGroupBlocks,
				);
			} else if (groupNode.key === "conversation") {
				const turns = rawGroupBlocks
					.filter((b) => typeof b.turn === "number")
					.sort((a, b) => (a.turn ?? 0) - (b.turn ?? 0));
				const compactedBlocks = rawGroupBlocks.filter((b) => typeof b.turn !== "number" && b.primaryCategory === "compacted");
				const otherNonTurns = rawGroupBlocks.filter((b) => typeof b.turn !== "number" && b.primaryCategory !== "compacted");

				const buildOrderedBlocks = (directCount: number): InternalBlock[] => {
					const cut = Math.max(0, turns.length - directCount);
					const earlier = turns.slice(0, cut);
					const recent = turns.slice(cut);
					const earlierBlock: InternalBlock | null = earlier.length > 0
						? {
							id: "conv:earlier",
							group: "conversation",
							label: `${earlier.length} earlier turns`,
							count: earlier.length,
							chars: earlier.reduce((s, b) => s + b.chars, 0),
							estTokens: earlier.reduce((s, b) => s + b.estTokens, 0),
							displayValue: earlier.reduce((s, b) => s + b.chars, 0),
							share: 0,
							itemIds: earlier.flatMap((b) => b.itemIds),
							primaryCategory: earlier[0]?.primaryCategory ?? "text",
							isEarlierTurns: true,
							tag: "turns",
							sourceBlocks: earlier,
						}
						: null;
					return [...compactedBlocks, ...(earlierBlock ? [earlierBlock] : []), ...recent, ...otherNonTurns];
				};

				const maxDirect = Math.max(1, TILE_MAX - compactedBlocks.length - otherNonTurns.length);
				let directCount = Math.min(turns.length, maxDirect);
				const layoutOrdered = (count: number) => {
					const ordered = buildOrderedBlocks(count);
					const childInputs = flooredValues(
						ordered.map((b) => ({ block: b, value: weightOf(b) })),
						area,
						TILE_FLOOR,
					);
					return stripLayoutInRect(childInputs, groupPx.x, groupPx.y, groupPx.w, groupPx.h);
				};

				let laid = layoutOrdered(directCount);
				while (directCount > 1 && laid.some((q) => Math.min(q.w, q.h) < TILE_SIDE)) {
					directCount -= 1;
					laid = layoutOrdered(directCount);
				}

				if (laid.some((q) => Math.min(q.w, q.h) < TILE_SIDE)) {
					laidOutChildren = pushGroupCollapsedTile(
						"conversation",
						groupPx,
						"group:conversation",
						"conversation",
						undefined,
						{ isGroupTile: true },
						rawGroupBlocks,
					);
				} else {
					laidOutChildren = laid.map((q) => {
						const pxRect: TreemapRect = { x: q.x, y: q.y, w: q.w, h: q.h };
						return toLaidTile(q.block, pxRect, toPctRect(pxRect, W, H));
					});
				}
			} else {
				const candidates = [...rawGroupBlocks];
				const groupWeight = Math.max(1, candidates.reduce((s, c) => s + weightOf(c), 0));
				const kept: InternalBlock[] = [];
				const rest: InternalBlock[] = [];
				for (const cand of candidates) {
					if (kept.length < TILE_MAX && (weightOf(cand) / groupWeight) * area >= TILE_MIN) {
						kept.push(cand);
					} else {
						rest.push(cand);
					}
				}
				const finalBlocks: InternalBlock[] = [...kept];
				if (rest.length === 1 && kept.length === 0) {
					finalBlocks.push(rest[0]);
				} else if (rest.length > 0) {
					const restLeaves = rest.flatMap(leafSourceBlocks);
					const restChars = restLeaves.reduce((s, b) => s + b.chars, 0);
					const restEst = restLeaves.reduce((s, b) => s + b.estTokens, 0);
					finalBlocks.push({
						id: `${groupNode.key}:other`,
						group: groupNode.key,
						label: `${rest.length} other items`,
						count: rest.length,
						chars: restChars,
						estTokens: restEst,
						displayValue: restChars,
						share: 0,
						itemIds: restLeaves.flatMap((b) => b.itemIds),
						primaryCategory: restLeaves[0]?.primaryCategory ?? "output",
						isOther: true,
						sourceBlocks: restLeaves,
					});
				}

				const childInputs = flooredValues(
					finalBlocks.map((b) => ({ block: b, value: weightOf(b) })),
					area,
					TILE_FLOOR,
				);
				const laid = squarifyInRect(childInputs, groupPx.x, groupPx.y, groupPx.w, groupPx.h, true);
				if (laid.some((q) => Math.min(q.w, q.h) < TILE_SIDE)) {
					laidOutChildren = pushGroupCollapsedTile(
						groupNode.key,
						groupPx,
						`group:${groupNode.key}`,
						groupNode.key,
						undefined,
						{ isGroupTile: true },
						rawGroupBlocks,
					);
				} else {
					laidOutChildren = laid.map((q) => {
						const pxRect: TreemapRect = { x: q.x, y: q.y, w: q.w, h: q.h };
						return toLaidTile(q.block, pxRect, toPctRect(pxRect, W, H));
					});
				}
			}
		}

		groups.push({
			key: groupNode.key,
			chars: groupNode.chars,
			displayValue: groupDisplayMap.get(groupNode.key) ?? groupNode.chars,
			share: unit === "tokens"
				? (totalEstTokens > 0 ? groupNode.estTokens / totalEstTokens : 0)
				: (totalChars > 0 ? groupNode.chars / totalChars : 0),
			rect: groupPct,
			blocks: laidOutChildren,
		});
	}

	const allBlocks: TreemapBlock[] = allBlocksRaw.map((block) => ({
		id: block.id,
		tileId: blockTileId.get(block.id) ?? block.id,
		group: block.group,
		label: block.label,
		...(block.sublabel ? { sublabel: block.sublabel } : {}),
		count: block.count,
		chars: block.chars,
		displayValue: blockDisplayValue(block),
		share: blockShare(block),
		itemIds: block.itemIds,
		primaryCategory: block.primaryCategory,
		...(block.isOther ? { isOther: true } : {}),
		...(block.isEarlierTurns ? { isEarlierTurns: true } : {}),
		...(block.tag ? { tag: block.tag } : {}),
		...(block.turn !== undefined ? { turn: block.turn } : {}),
	}));

	return {
		usedTokens,
		usedTokensSource,
		contextWindow,
		reservedTokens,
		freeTokens,
		usedPercent,
		health,
		remainingRequestsEstimate,
		unit,
		totalChars,
		totalDisplayValue,
		cache,
		groups,
		blocks: flatBlocks,
		allBlocks,
		itemsById,
		freeRect,
		freePxRect,
		viewport,
		trend,
	};
}
