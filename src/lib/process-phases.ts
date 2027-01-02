/**
 * 对话过程阶段模型：连续步骤收束、工具嵌套树、网络来源归集、意图摘要与真实耗时统计。
 * 纯函数实现，无 React/DOM 依赖，便于单元测试。
 */
import type { ToolCardState } from "@/hooks/usePiWeb";
import { isCancelledTool } from "@/lib/chat/cancellation";
import { MEMORY_ALL_TOOL_NAMES, MEMORY_MUTATION_TOOL_NAMES, MEMORY_TOOL_NAMES, type MemoryToolPayload } from "@/lib/contracts/memory";
import type { ViewedImagePreview } from "@/lib/chat/tool-images";
import type { CommandIntentCategory } from "@/lib/process-format";
import { basename, canonPath, describeCommandIntent, relativizePath, skillNameFromRead, toolKind } from "@/lib/process-format";
import type { WebContent } from "@/lib/types";
import { classifyWebTool, extractWebSources, mergeWebSources, type WebSource, type WebToolRole } from "@/lib/web-search";

export type ToolCallContent = Extract<WebContent, { type: "toolCall" }>;

export type ToolNode = { id: string; state: ToolCardState; children: ToolNode[] };

export type ProcessItem =
	| { kind: "think"; key: string; msgIndex: number; text: string; live: boolean; startedAt?: number; durationMs?: number }
	| { kind: "narr"; key: string; msgIndex: number; text: string; live: boolean; error: boolean }
	| { kind: "image"; key: string; msgIndex: number; data: string; mimeType: string; url?: string }
	| { kind: "viewedImages"; key: string; msgIndex: number; images: ViewedImagePreview[] }
	| { kind: "tool"; key: string; msgIndex: number; call: ToolCallContent; state?: ToolCardState; nested?: ToolNode[]; badge?: string }
	| { kind: "custom"; key: string; msgIndex: number; customType: string; text: string }
	| { kind: "error"; key: string; msgIndex: number; message: string; count: number }
	| { kind: "abort"; key: string; msgIndex: number };

/** 一轮 / 一个阶段的活动统计：查阅（读取、搜索、联网）的项数、执行的命令数、修改的文件数（按完整路径去重） */
export type ActivityCounts = { inspected: number; executed: number; modified: number };

export type ProcessRun = {
	kind: "run";
	key: string;
	items: ProcessItem[];
	/** 结构上已经闭合（后面出现了边界/后续组，或整轮已结束）；正在追加的最后一组可为 false */
	closed: boolean;
	activity: ActivityCounts;
	/** 各类首次出现顺序（每类至多一次）：命令 / 普通工具 / 成功修改 / 记忆 */
	order: Array<"cmd" | "tool" | "write" | "memory">;
	hasThink: boolean;
	thinks: number;
	cmds: number;
	/** read / search / 网络 / 插件泛型工具 / 失败工具等非命令非成功编辑调用累计（不含成功的记忆写工具） */
	tools: number;
	/** 成功的 remember 调用次数 */
	memoryRemembered: number;
	/** 成功的 update_memory 调用次数 */
	memoryUpdated: number;
	/** 成功的 forget_memory 调用次数 */
	memoryForgotten: number;
	/** read_memory / list_memories 成功调用次数 */
	memoryRead: number;
	reads: number;
	searches: number;
	writes: number;
	/** 失败调用计数（明确取消不计入） */
	failed: number;
	editedOnly: boolean;
	writeAdd: number;
	writeDel: number;
	writtenFiles: string[];
	webSearches: number;
	webFetches: number;
	webSources: WebSource[];
	intentCategories: CommandIntentCategory[];
	intentTargets: Array<{ category: CommandIntentCategory; target: string }>;
	/** 模型生成耗时（沿用 spanOf 语义，不包含工具执行等待时间） */
	durationMs?: number;
	/** 实际工具执行耗时（仅由有效且完整的工具 startedAt/endedAt 按并集计算，重叠不重复计） */
	toolDurationMs?: number;
};

export type ProcessBlock = { kind: "item"; item: ProcessItem } | ProcessRun;

export const EMPTY_WEB_SOURCES: WebSource[] = [];
const NESTED_MAX_DEPTH = 4;
const NO_NESTED: ToolNode[] = [];

const AGENT_SUBTREE_LEAF_RE =
	/^(?:(?:spawn|invoke|run|call|delegate|launch|dispatch|fork|create|start|exec|execute)_)?(?:sub_?agents?|agent)$|^(?:sub_?agent|agent)_(?:run|task|tree|call|exec|execute|spawn|dispatch|fork|delegate|worker)$/;

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function asRecord(v: unknown): Record<string, unknown> | null {
	return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function hasNonEmptyStr(rec: Record<string, unknown> | null, key: string): boolean {
	const v = rec?.[key];
	return typeof v === "string" && v.trim().length > 0;
}

function hasKeys(v: unknown): boolean {
	return Boolean(v && typeof v === "object" && !Array.isArray(v) && Object.keys(v as Record<string, unknown>).length > 0);
}

function toolNameOf(item: Extract<ProcessItem, { kind: "tool" }>): string {
	return (str(item.call?.name) ?? str(item.state?.name) ?? "").trim();
}

function toolArgsOf(item: Extract<ProcessItem, { kind: "tool" }>): unknown {
	const callArgs = item.call?.arguments;
	const stateArgs = item.state?.args;
	if (callArgs === undefined || callArgs === null) return stateArgs;
	if (!hasKeys(callArgs) && hasKeys(stateArgs)) return stateArgs;
	return callArgs;
}

/** 根据工具 ID 索引树构建最多 NESTED_MAX_DEPTH 层的嵌套调用树（带环路保护）。 */
export function nestedNodes(tools: Record<string, ToolCardState>, parentId: string, depth = 0, seen?: Set<string>): ToolNode[] {
	const ids = tools?.[parentId]?.children;
	if (!ids?.length || depth >= NESTED_MAX_DEPTH) return NO_NESTED;
	const visited = seen ?? new Set<string>([parentId]);
	const out: ToolNode[] = [];
	for (const id of ids) {
		if (!id || visited.has(id)) continue;
		const state = tools[id];
		if (!state) continue;
		visited.add(id);
		out.push({ id, state, children: nestedNodes(tools, id, depth + 1, visited) });
	}
	return out;
}

export function nestedHasWebTool(nodes: ToolNode[] | undefined): boolean {
	if (!nodes?.length) return false;
	for (const node of nodes) {
		const out = node.state.result ?? node.state.partialResult;
		if (classifyWebTool(node.state.name, node.state.args, out) !== null) return true;
		if (nestedHasWebTool(node.children)) return true;
	}
	return false;
}

export function collectToolWebData(
	name: string,
	args: unknown,
	state: ToolCardState | undefined,
	nested: ToolNode[] | undefined,
): { hasWeb: boolean; role: WebToolRole | null; sources: WebSource[] } {
	const output = state?.result ?? state?.partialResult ?? "";
	const role = classifyWebTool(name, args, output);
	const childLists: WebSource[][] = [];
	let hasWeb = role !== null;
	if (nested?.length) {
		const stack = [...nested];
		while (stack.length > 0) {
			const node = stack.shift()!;
			const sub = collectToolWebData(node.state.name, node.state.args, node.state, node.children);
			if (sub.hasWeb) hasWeb = true;
			if (sub.sources.length > 0) childLists.push(sub.sources);
		}
	}
	if (!hasWeb) return { hasWeb: false, role: null, sources: EMPTY_WEB_SOURCES };
	const ownSources = extractWebSources(args, output, role);
	const sources = childLists.length > 0 ? mergeWebSources([...childLists, ownSources]) : ownSources;
	return { hasWeb: true, role, sources };
}

export function itemWebInfo(item: ProcessItem): { hasWeb: boolean; role: WebToolRole | null; sources: WebSource[] } {
	if (!item || item.kind !== "tool") return { hasWeb: false, role: null, sources: EMPTY_WEB_SOURCES };
	return collectToolWebData(toolNameOf(item), toolArgsOf(item), item.state, item.nested);
}

/** 明确被用户或宿主取消的工具调用（不计入失败，且必须作为独立边界原位显示）。 */
function isCancelledToolItem(item: Extract<ProcessItem, { kind: "tool" }>): boolean {
	const s = item.state;
	if (!s || !s.isError) return false;
	const name = str(s.name) ?? toolNameOf(item);
	const output = s.result ?? s.partialResult ?? "";
	if (!output) return false;
	if (isCancelledTool(name, s.isError, output)) return true;
	if (toolKind(name) === "cmd" && /(?:^|\n)Command aborted\s*$/.test(output)) return true;
	return /^(?:AbortError(?::\s*)?)?operation aborted[.!]?$/i.test(output.trim());
}

/** 成功结束的工具调用；用于沿用 countActivity 老口径。 */
function isSettledTool(item: Extract<ProcessItem, { kind: "tool" }>): boolean {
	const s = item.state;
	if (!s || s.state !== "done" || s.isError || s.recordedStatus === "unfinished") return false;
	return !isCancelledToolItem(item);
}

/** 记忆工具返回体：解析 MemoryToolPayload（兼容裸 JSON、文本前缀+JSON 块，以及被 4000 字截断尾部的 JSON）。 */
function parseMemoryPayload(raw: string | undefined): MemoryToolPayload | null {
	if (!raw || !raw.trim()) return null;
	const tryParse = (text: string): MemoryToolPayload | null => {
		try {
			const parsed: unknown = JSON.parse(text);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as MemoryToolPayload;
		} catch {
			// ignore malformed JSON
		}
		return null;
	};
	const direct = tryParse(raw.trim());
	if (direct) return direct;
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start >= 0 && end > start) {
		const sliced = tryParse(raw.slice(start, end + 1));
		if (sliced) return sliced;
	}
	// 超长结果被截断尾部时，抢救关键标志字段，避免把已生效的记忆写误判成普通工具。
	const opMatch = /"op"\s*:\s*"(remember|update|forget|read|list)"/.exec(raw);
	const okMatch = /"ok"\s*:\s*(true|false)/.exec(raw);
	const rejected = /"rejected"\s*:\s*true/.test(raw) || undefined;
	const disabled = /"disabled"\s*:\s*true/.test(raw) || undefined;
	const tokens = [...raw.matchAll(/"undoToken"\s*:\s*"([^"\\]+)"/g)];
	const tokenMatch = tokens.length > 0 ? tokens[tokens.length - 1][1] : undefined;
	if (!opMatch && !okMatch && !rejected && !disabled && !tokenMatch) return null;
	return {
		ok: okMatch ? okMatch[1] === "true" : !rejected && !disabled,
		op: (opMatch?.[1] as MemoryToolPayload["op"] | undefined) ?? "read",
		...(rejected ? { rejected: true } : {}),
		...(disabled ? { disabled: true } : {}),
		...(tokenMatch ? { undoToken: tokenMatch } : {}),
	};
}

function memoryPayloadRejectedOrDisabled(item: Extract<ProcessItem, { kind: "tool" }>): boolean {
	if (!MEMORY_MUTATION_TOOL_NAMES.has(toolNameOf(item))) return false;
	const payload = parseMemoryPayload(item.state?.result ?? item.state?.partialResult);
	return Boolean(payload && (payload.rejected || payload.disabled));
}

/** 成功且未被拒绝/未禁用的记忆写工具：单独归入记忆段，不计入普通工具。 */
function memoryMutationKind(item: Extract<ProcessItem, { kind: "tool" }>): "remember" | "update" | "forget" | null {
	const name = toolNameOf(item);
	if (!MEMORY_MUTATION_TOOL_NAMES.has(name)) return null;
	const s = item.state;
	if (!s || s.isError || s.recordedStatus === "error") return null;
	const payload = parseMemoryPayload(s.result ?? s.partialResult);
	if (payload && (payload.rejected || payload.disabled || payload.ok === false)) return null;
	if (s.state !== "done" && !payload) return null;
	if (name === MEMORY_TOOL_NAMES.remember) return "remember";
	if (name === MEMORY_TOOL_NAMES.update) return "update";
	return "forget";
}

function isSuccessfulMemoryRead(item: Extract<ProcessItem, { kind: "tool" }>): boolean {
	const name = toolNameOf(item);
	if (name !== MEMORY_TOOL_NAMES.read && name !== MEMORY_TOOL_NAMES.list) return false;
	const s = item.state;
	if (!s || s.state !== "done" || s.isError || s.recordedStatus === "unfinished" || s.recordedStatus === "error") return false;
	if (isCancelledToolItem(item)) return false;
	const payload = parseMemoryPayload(s.result);
	return !(payload && (payload.ok === false || payload.rejected || payload.disabled));
}

function nestedHasVisibleImages(nodes: ToolNode[] | undefined, depth = 0): boolean {
	if (!nodes?.length || depth >= NESTED_MAX_DEPTH) return false;
	for (const node of nodes) {
		if (node.state.state === "done" && !node.state.isError && node.state.images?.length) return true;
		if (nestedHasVisibleImages(node.children, depth + 1)) return true;
	}
	return false;
}

function leafToolName(name: string): string {
	const trimmed = name.trim().toLowerCase();
	if (!trimmed) return "";
	const parts = trimmed.split(/(?:__|[/:.])+/).filter(Boolean);
	return (parts[parts.length - 1] ?? trimmed).replace(/-/g, "_");
}

function hasExplicitAgentSubtreeArgs(args: unknown): boolean {
	const rec = asRecord(args);
	if (!rec) return false;
	return (
		hasNonEmptyStr(rec, "subagent_type") ||
		hasNonEmptyStr(rec, "agent_type") ||
		hasNonEmptyStr(rec, "subagent") ||
		hasNonEmptyStr(rec, "agentName") ||
		hasNonEmptyStr(rec, "agent_name") ||
		rec.agentTree !== undefined ||
		rec.agent_tree !== undefined
	);
}

function isAgentToolSignature(name: string, args: unknown, hasNested: boolean): boolean {
	const leaf = leafToolName(name);
	if (!leaf) return false;
	if (AGENT_SUBTREE_LEAF_RE.test(leaf)) return true;
	if (hasExplicitAgentSubtreeArgs(args)) return true;
	const rec = asRecord(args);
	if (hasNested) {
		const tokens = leaf.split("_").filter(Boolean);
		if (tokens.some((tok) => tok === "agent" || tok === "agents" || tok === "subagent" || tok === "subagents")) return true;
		if (hasNonEmptyStr(rec, "agent") || hasNonEmptyStr(rec, "agentId") || hasNonEmptyStr(rec, "agent_id")) return true;
	}
	if (leaf === "task" || leaf === "delegate") {
		if (hasNested) return true;
		if (hasNonEmptyStr(rec, "agent") || hasNonEmptyStr(rec, "role") || hasNonEmptyStr(rec, "team_name")) return true;
		if (hasNonEmptyStr(rec, "prompt") && hasNonEmptyStr(rec, "description")) return true;
	}
	return false;
}

function nestedHasAgentTool(nodes: ToolNode[] | undefined, depth = 0): boolean {
	if (!nodes?.length || depth >= NESTED_MAX_DEPTH) return false;
	for (const node of nodes) {
		if (isAgentToolSignature(node.state.name, node.state.args, Boolean(node.children?.length))) return true;
		if (nestedHasAgentTool(node.children, depth + 1)) return true;
	}
	return false;
}

/** 专门带 agent 子树的工具（如 agent / subagent / spawn_agent 等）需保留原位展示，不并入普通 run。 */
function isAgentSubtreeTool(item: Extract<ProcessItem, { kind: "tool" }>): boolean {
	const name = toolNameOf(item);
	const args = toolArgsOf(item);
	if (isAgentToolSignature(name, args, Boolean(item.nested?.length))) return true;
	return nestedHasAgentTool(item.nested);
}

/** 可折进阶段摘要的步骤：已完成的思考，以及已结束的普通工具（含插件泛型工具与失败工具，排除独立边界）。 */
export function isCollapsibleProcessItem(item: ProcessItem): boolean {
	if (!item || typeof item !== "object") return false;
	if (item.kind === "think") return item.live === false;
	if (item.kind !== "tool") return false;
	const s = item.state;
	if (item.badge || !s || s.state !== "done" || s.recordedStatus === "unfinished") return false;
	if (isCancelledToolItem(item)) return false;
	if (s.images?.length || nestedHasVisibleImages(item.nested)) return false;
	const name = toolNameOf(item);
	const args = toolArgsOf(item);
	if (toolKind(name) === "read" && skillNameFromRead(name, args)) return false;
	if (isAgentSubtreeTool(item)) return false;
	return true;
}

/**
 * 一条成功结束的工具调用计入哪类活动：查阅 = 读取 / 搜索 / 联网，执行 = 命令，修改 = 编辑或写入。
 * 用户 `!` 命令、技能读取、agent 子树工具和未开始 / 失败 / 已中止的调用不计。
 */
function activityBucket(item: Extract<ProcessItem, { kind: "tool" }>): keyof ActivityCounts | null {
	if (item.badge || !isSettledTool(item) || isAgentSubtreeTool(item)) return null;
	if (itemWebInfo(item).hasWeb) return "inspected";
	const name = toolNameOf(item);
	const k = toolKind(name);
	if (k === "read" && skillNameFromRead(name, toolArgsOf(item))) return null;
	if (k === "write") return "modified";
	if (k === "cmd") return "executed";
	return k === "read" || k === "search" ? "inspected" : null;
}

function normalizeWritePathKey(rawPath: string, cwd?: string): string {
	if (!rawPath) return "";
	let p = cwd ? relativizePath(rawPath, cwd) : canonPath(rawPath);
	p = p.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
	if (/^[A-Za-z]:\//.test(p) || p.startsWith("//")) p = p.toLowerCase();
	return p;
}

/** 回合或阶段的活动统计；修改数按完整路径去重，同一路径改多次只算一个文件 */
export function countActivity(items: ProcessItem[], cwd?: string): ActivityCounts {
	const out: ActivityCounts = { inspected: 0, executed: 0, modified: 0 };
	const modified = new Set<string>();
	if (!Array.isArray(items)) return out;
	for (const item of items) {
		if (!item || item.kind !== "tool") continue;
		const bucket = activityBucket(item);
		if (bucket === "modified") {
			const rawPath = writePathOf(toolArgsOf(item));
			const dedupeKey = normalizeWritePathKey(rawPath, cwd);
			modified.add(dedupeKey || item.key);
		} else if (bucket) {
			out[bucket] += 1;
		}
	}
	out.modified = modified.size;
	return out;
}

function rawCommandOf(args: unknown): string {
	const a = asRecord(args);
	if (!a) return "";
	return str(a.command) ?? str(a.cmd) ?? str(a.script) ?? "";
}

function writePathOf(args: unknown): string {
	const a = asRecord(args);
	if (!a) return "";
	return str(a.path) ?? str(a.file_path) ?? "";
}

/**
 * 解析 unified diff（兼容 Git 多文件 patch、Pi FILE_HEADERS_ONLY patch 及裸 hunk），
 * 通过 hunk 剩余行数精确区分解码正文里的 `---` / `+++` 与外层头，忽略 `\ No newline` 与畸形行。
 */
function parseUnifiedDiffCounts(rawInput: string): { add: number; del: number } | null {
	const raw = rawInput.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	let add = 0;
	let del = 0;
	let oldLeft = 0;
	let newLeft = 0;
	let inHunk = false;
	let hasDiffLine = false;
	for (const line of raw.split("\n")) {
		const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
		if (hunk) {
			oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
			newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
			inHunk = oldLeft > 0 || newLeft > 0;
			continue;
		}
		if (!inHunk) continue;
		if (line.startsWith("\\")) continue;
		if (line.startsWith("-") && oldLeft > 0) {
			del += 1;
			oldLeft -= 1;
			hasDiffLine = true;
		} else if (line.startsWith("+") && newLeft > 0) {
			add += 1;
			newLeft -= 1;
			hasDiffLine = true;
		} else if (line.startsWith(" ") && oldLeft > 0 && newLeft > 0) {
			oldLeft -= 1;
			newLeft -= 1;
			hasDiffLine = true;
		} else {
			inHunk = false;
		}
		if (oldLeft === 0 && newLeft === 0) inHunk = false;
	}
	return hasDiffLine ? { add, del } : null;
}

function toolDiffCounts(name: string, args: unknown, state: ToolCardState | undefined): { add: number; del: number } {
	if (!state || state.state !== "done" || state.isError) return { add: 0, del: 0 };
	if (typeof state.patch === "string" && state.patch.trim()) {
		const parsed = parseUnifiedDiffCounts(state.patch);
		if (parsed) return parsed;
	}
	const output = state.result ?? state.partialResult;
	if (typeof output === "string" && output.trim()) {
		const parsed = parseUnifiedDiffCounts(output);
		if (parsed) return parsed;
	}
	if (name.toLowerCase() === "write") {
		const content = str((args as { content?: unknown } | undefined)?.content);
		if (content) return { add: content.replace(/\r/g, "").replace(/\n$/, "").split("\n").length, del: 0 };
	}
	return { add: 0, del: 0 };
}

/** 仅使用有效且完整的工具 startedAt/endedAt 计算区间并集，并发重叠时段不重复叠加。 */
function computeToolDurationMs(slice: ProcessItem[]): number | undefined {
	const intervals: Array<[number, number]> = [];
	for (const item of slice) {
		if (item.kind !== "tool") continue;
		const s = item.state;
		if (!s) continue;
		const start = s.startedAt;
		const end = s.endedAt;
		if (
			typeof start !== "number" ||
			typeof end !== "number" ||
			!Number.isFinite(start) ||
			!Number.isFinite(end) ||
			start < 0 ||
			end < start
		) {
			continue;
		}
		intervals.push([start, end]);
	}
	if (intervals.length === 0) return undefined;
	intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	let total = 0;
	let curStart = intervals[0][0];
	let curEnd = intervals[0][1];
	for (let i = 1; i < intervals.length; i += 1) {
		const [start, end] = intervals[i];
		if (start <= curEnd) {
			if (end > curEnd) curEnd = end;
		} else {
			total += curEnd - curStart;
			curStart = start;
			curEnd = end;
		}
	}
	total += curEnd - curStart;
	return total;
}

function summarizeTargetToken(category: CommandIntentCategory, rawTarget: string): string {
	const t = rawTarget.trim();
	if (!t) return "";
	if (category === "code_search") {
		const [first, second] = t.split(" · ");
		const pick = (first && !/[\\/*]/.test(first) ? first : "") || second || first || "";
		const out = pick.includes("/") ? basename(pick) : pick;
		return out === "Temp" || out === "." ? "" : out;
	}
	if (category === "dir_list" || category === "file_read") {
		const first = t.split(" · ")[0]?.trim() ?? "";
		if (!first || first === "Temp" || first === ".") return "";
		return first.includes("/") ? basename(first) : first;
	}
	return t.includes("/") ? basename(t) : t;
}

function buildRun(
	slice: ProcessItem[],
	spanOf: (a: number, b: number) => number | undefined,
	closed: boolean,
	cwd?: string,
): ProcessRun {
	let cmds = 0;
	let tools = 0;
	let reads = 0;
	let searches = 0;
	let writes = 0;
	let failed = 0;
	let memoryRemembered = 0;
	let memoryUpdated = 0;
	let memoryForgotten = 0;
	let memoryRead = 0;
	let hasCreateWrite = false;
	let writeAdd = 0;
	let writeDel = 0;
	let webSearches = 0;
	let webFetches = 0;
	let hasThink = false;
	let thinks = 0;
	const order: Array<"cmd" | "tool" | "write" | "memory"> = [];
	const pushOrder = (kind: "cmd" | "tool" | "write" | "memory") => {
		if (!order.includes(kind)) order.push(kind);
	};
	const sourceBatches: WebSource[][] = [];
	const intentSet = new Set<CommandIntentCategory>();
	const intentTargets: Array<{ category: CommandIntentCategory; target: string }> = [];
	const seenIntentTarget = new Set<string>();
	const writtenFiles: string[] = [];
	const seenWriteFile = new Set<string>();

	for (const item of slice) {
		if (item.kind === "think") {
			hasThink = true;
			thinks += 1;
			continue;
		}
		if (item.kind !== "tool") continue;
		const name = toolNameOf(item);
		const args = toolArgsOf(item);
		const isFailed = Boolean(item.state?.isError || item.state?.recordedStatus === "error" || isCancelledToolItem(item));

		if (MEMORY_ALL_TOOL_NAMES.has(name)) {
			const mut = memoryMutationKind(item);
			if (mut) {
				if (mut === "remember") memoryRemembered += 1;
				else if (mut === "update") memoryUpdated += 1;
				else memoryForgotten += 1;
				pushOrder("memory");
				continue;
			}
			if (isSuccessfulMemoryRead(item)) {
				memoryRead += 1;
				if (name === MEMORY_TOOL_NAMES.list) pushOrder("memory");
			}
		}

		if (isFailed && !memoryPayloadRejectedOrDisabled(item)) failed += 1;

		const k = toolKind(name);
		if (k === "cmd") {
			cmds += 1;
			pushOrder("cmd");
			const cmdText = rawCommandOf(args);
			const intent = cmdText ? describeCommandIntent(cmdText, cwd) : null;
			if (intent) {
				intentSet.add(intent.category);
				if (intent.target) {
					const cleanTarget = summarizeTargetToken(intent.category, intent.target);
					const dedupeKey = `${intent.category}:${cleanTarget}`;
					if (cleanTarget && !seenIntentTarget.has(dedupeKey)) {
						seenIntentTarget.add(dedupeKey);
						intentTargets.push({ category: intent.category, target: cleanTarget });
					}
				}
			}
			continue;
		}

		if (k === "write") {
			if (isFailed) {
				// 失败的编辑/写入归为普通工具并计入失败，绝不计入修改文件或变更行数
				tools += 1;
				pushOrder("tool");
				continue;
			}
			writes += 1;
			pushOrder("write");
			if (name.toLowerCase() === "write") hasCreateWrite = true;
			const rawPath = writePathOf(args);
			const dedupeKey = normalizeWritePathKey(rawPath, cwd);
			const file = rawPath ? basename(rawPath) : "";
			if (dedupeKey && file && !seenWriteFile.has(dedupeKey)) {
				seenWriteFile.add(dedupeKey);
				writtenFiles.push(file);
			}
			// 仅统计当前顶层写入/编辑调用自身的 diff，不向 item.nested 重复累计
			const counts = toolDiffCounts(name, args, item.state);
			writeAdd += counts.add;
			writeDel += counts.del;
			continue;
		}

		tools += 1;
		pushOrder("tool");
		const web = itemWebInfo(item);
		if (!isFailed && web.sources.length > 0) sourceBatches.push(web.sources);
		if (web.role === "search") {
			webSearches += 1;
		} else if (web.role === "fetch") {
			webFetches += 1;
		} else if (web.hasWeb) {
			webSearches += 1;
		} else if (k === "read") {
			reads += 1;
		} else if (k === "search") {
			searches += 1;
		}
	}

	const rawDuration = spanOf(slice[0].msgIndex, slice[slice.length - 1].msgIndex);
	const durationMs = typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : undefined;
	const toolDurationMs = computeToolDurationMs(slice);
	const webSources = sourceBatches.length > 0 ? mergeWebSources(sourceBatches) : EMPTY_WEB_SOURCES;

	return {
		kind: "run",
		key: `run-${slice[0].key}`,
		items: slice,
		closed,
		activity: countActivity(slice, cwd),
		order,
		hasThink,
		thinks,
		cmds,
		tools,
		memoryRemembered,
		memoryUpdated,
		memoryForgotten,
		memoryRead,
		reads,
		searches,
		writes,
		failed,
		editedOnly: writes > 0 && !hasCreateWrite,
		writeAdd,
		writeDel,
		writtenFiles,
		webSearches,
		webFetches,
		webSources,
		intentCategories: [...intentSet],
		intentTargets,
		durationMs,
		toolDurationMs,
	};
}

/** 运行中 / 未开始 / 实时思考等仍可能就地演变成可折叠项的尾部瞬态节点。 */
function isTransientBoundary(item: ProcessItem): boolean {
	if (!item || typeof item !== "object") return false;
	if (item.kind === "think") return item.live === true;
	if (item.kind !== "tool") return false;
	if (item.badge) return false;
	const s = item.state;
	if (s && s.state === "done") return false;
	if (s?.recordedStatus === "unfinished") return false;
	if (isCancelledToolItem(item)) return false;
	if (s?.images?.length || nestedHasVisibleImages(item.nested)) return false;
	const name = toolNameOf(item);
	const args = toolArgsOf(item);
	if (toolKind(name) === "read" && skillNameFromRead(name, args)) return false;
	if (isAgentSubtreeTool(item)) return false;
	return true;
}

function isTransientTail(items: ProcessItem[], fromIndex: number): boolean {
	for (let k = fromIndex; k < items.length; k += 1) {
		if (!isTransientBoundary(items[k])) return false;
	}
	return true;
}

/**
 * 构建过程渲染块：
 * - 连续已结束工具（含插件泛型工具与失败工具）和已完成思考在实时与历史中均直接归入一条 run（≥ 2 项即折叠）；
 * - 单条普通工具、单条思考与叙述、用户 `!`、可见图片、技能读取、运行中/未开始工具、实时思考、明确取消、
 *   abort/error、custom、专门带 agent 子树的工具保持原有时序与原位显示，不跨界归组；
 * - 流式运行中正在追加的最后一组标 `closed = false`，其余闭合组标 `closed = true`。
 */
export function buildProcessBlocks(
	items: ProcessItem[],
	spanOf: (a: number, b: number) => number | undefined,
	options: { turnLive: boolean; cwd?: string } = { turnLive: false },
): ProcessBlock[] {
	if (!Array.isArray(items) || items.length === 0) return [];
	const blocks: ProcessBlock[] = [];
	let i = 0;
	while (i < items.length) {
		const cur = items[i];
		if (!isCollapsibleProcessItem(cur)) {
			if (cur && typeof cur === "object") blocks.push({ kind: "item", item: cur });
			i += 1;
			continue;
		}
		let j = i;
		while (j < items.length && isCollapsibleProcessItem(items[j])) j += 1;
		const slice = items.slice(i, j);
		if (slice.length === 1) {
			blocks.push({ kind: "item", item: slice[0] });
		} else {
			const isTrailingOpen = Boolean(options?.turnLive) && isTransientTail(items, j);
			blocks.push(buildRun(slice, spanOf, !isTrailingOpen, options?.cwd));
		}
		i = j;
	}
	return blocks;
}
