/**
 * 看板（Board）纯前端派生逻辑与 API 客户端封装（零 React DOM 依赖，便于单测）。
 *
 * 包含：终端 ANSI 清理与最后非空行提取、状态条目排序与分区（活跃 / 折叠抽屉 / 单层回退）、
 * 终端与产物分区、已结束工具汇总、「+N」抽屉自动 peek 规则、看板摘要 rollup 文本拼装、
 * Git 摘要合并、看板拖拽重排、悬浮轨宽度约束，以及 /api/board、/api/git、会话只读接口的轻量封装。
 */
import { clientFetch as fetch } from "@/lib/client-fetch";
import {
	BOARD_SECTION_IDS,
	type BoardGitSummary,
	type BoardRefTone,
	type BoardSectionId,
	type BoardStatusItem,
	type BoardStatusPayload,
} from "@/lib/contracts/kettu-refresh";
import type { OverviewGitFile, OverviewOutputItem, OverviewToolSnapshot } from "@/lib/overview-data";
import { isTerminalOngoing, sortBackgroundTerminals } from "@/lib/session-island";
import type { TerminalInfo } from "@/lib/terminal-types";
import type { WebMessage } from "@/lib/types";

/** 状态分区主区默认最多展示的非结束项数量。 */
export const BOARD_STATUS_LIMIT = 5;
/** 产物分区主区默认最多展示数量。 */
export const BOARD_ARTIFACT_PREVIEW_LIMIT = 5;
/** 智能体分区折叠抽屉最多保留的已结束工具数。 */
export const BOARD_AGENT_ENDED_LIMIT = 20;
/** 条目从主区移入折叠抽屉时自动展开提示的时长（毫秒）。 */
export const AUTO_PEEK_MS = 4000;

/** 悬浮轨宽度持久化键与约束。 */
export const BOARD_RAIL_WIDTH_KEY = "piweb.boardRailWidth";
export const BOARD_RAIL_MIN_WIDTH = 272;
export const BOARD_RAIL_MAX_WIDTH = 480;
export const BOARD_RAIL_DEFAULT_WIDTH = 320;

export const EMPTY_GIT_SUMMARY: BoardGitSummary = {
	available: false,
	isRepo: false,
	root: null,
	branch: null,
	upstream: null,
	ahead: 0,
	behind: 0,
	detached: false,
	changesCount: 0,
	insertions: 0,
	deletions: 0,
};

// ---------------------------------------------------------------------------
// ANSI 清理与终端最后一行
// ---------------------------------------------------------------------------

const OSC_SEQUENCE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI_SEQUENCE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const CHARSET_SEQUENCE = /\x1b[()][0-9A-Za-z]/g;
const ESC_SINGLE_SEQUENCE = /\x1b[@-Z\\-_]/g;
// 保留 \t (0x09) 与 \n (0x0a)，其余 C0 控制字符与 DEL 一并移除。
const CONTROL_CHARS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/** 按 `\r` 语义（光标回到行首覆盖）把一行压成最终可见文本。 */
function resolveCarriageReturns(line: string): string {
	if (!line.includes("\r")) return line;
	const segments = line.split("\r");
	let result = "";
	for (const segment of segments) {
		if (!segment) {
			// 单独的 \r 只把光标移回行首，不清空已写内容。
			continue;
		}
		result = segment;
	}
	return result;
}

/** 去掉 ANSI 转义序列（CSI / OSC / 字符集 / 单字节 ESC）与不可见控制字符，并处理行内 `\r` 覆盖。 */
export function stripAnsiAndClean(input: string): string {
	if (!input) return "";
	let text = String(input);
	text = text.replace(OSC_SEQUENCE, "");
	text = text.replace(CSI_SEQUENCE, "");
	text = text.replace(CHARSET_SEQUENCE, "");
	text = text.replace(ESC_SINGLE_SEQUENCE, "");
	text = text.replace(CONTROL_CHARS, "");
	if (text.includes("\r")) {
		text = text
			.split("\n")
			.map(resolveCarriageReturns)
			.join("\n");
	}
	return text;
}

/** 截断文本到指定长度（超长时末尾加省略号，总长度不超过 maxLength）。 */
export function truncateText(text: string, maxLength: number): string {
	if (maxLength <= 0) return "";
	if (text.length <= maxLength) return text;
	return `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

/** 取终端屏幕文本里最后一条非空行（去 ANSI、压缩空白、截断到 maxLength 字符）。 */
export function lastMeaningfulLine(screen: string, maxLength = 120): string {
	const cleaned = stripAnsiAndClean(screen);
	const lines = cleaned.split("\n");
	for (let index = lines.length - 1; index >= 0; index -= 1) {
		const line = (lines[index] ?? "").replace(/\s+/g, " ").trim();
		if (!line) continue;
		return truncateText(line, maxLength);
	}
	return "";
}

// ---------------------------------------------------------------------------
// 路径与数值展示
// ---------------------------------------------------------------------------

/** 取路径最后一段作为名称（兼容 Windows 反斜杠与末尾斜杠）。 */
export function basenameOfPath(input: string): string {
	const trimmed = input.trim();
	if (!trimmed) return "";
	const normalized = trimmed.replace(/[\\/]+$/, "");
	const parts = normalized.split(/[\\/]+/).filter(Boolean);
	return parts[parts.length - 1] ?? trimmed;
}

/**
 * 项目卡片第二行的缩短路径：
 * - 家目录前缀（`C:\Users\<name>`、`/Users/<name>`、`/home/<name>`）缩成 `~`；
 * - 段数超过 4 的深层路径保留盘符/根与首段、末尾两段，中间用 `…` 折叠。
 */
export function shortenDisplayPath(input: string): string {
	const raw = input.trim();
	if (!raw) return "";
	let path = raw;
	const winHome = /^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/.exec(path);
	const unixHome = /^\/(?:Users|home)\/[^/]+(?=\/|$)/.exec(path);
	if (winHome) path = `~${path.slice(winHome[0].length)}`;
	else if (unixHome) path = `~${path.slice(unixHome[0].length)}`;
	const sep = path.includes("\\") ? "\\" : "/";
	const driveMatch = /^([A-Za-z]:)[\\/]/.exec(path);
	const drive = driveMatch ? driveMatch[1]! : "";
	const rest = drive ? path.slice(drive.length + 1) : path;
	const isAbsUnix = !drive && rest.startsWith("/");
	const parts = rest.split(/[\\/]+/).filter(Boolean);
	if (parts.length <= 4) return path;
	const head = parts[0]!;
	const tail = parts.slice(-2).join(sep);
	if (drive) return `${drive}${sep}${head}${sep}…${sep}${tail}`;
	if (isAbsUnix) return `${sep}${head}${sep}…${sep}${tail}`;
	return `${head}${sep}…${sep}${tail}`;
}

/** 把 token 数量格式化为紧凑文本（如 `16.4K`、`200K`、`1.5M`）。 */
export function formatTokenCount(tokens: number | null | undefined): string {
	if (tokens === null || tokens === undefined || !Number.isFinite(tokens)) return "—";
	const value = Math.max(0, Math.round(tokens));
	if (value >= 1_000_000) {
		const millions = value / 1_000_000;
		return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)}M`;
	}
	if (value >= 100_000) return `${Math.round(value / 1000)}K`;
	if (value >= 1000) {
		const thousands = value / 1000;
		return `${Number.isInteger(thousands) ? thousands.toFixed(0) : thousands.toFixed(1)}K`;
	}
	return String(value);
}

// ---------------------------------------------------------------------------
// 分区通用逻辑（活跃主区 + 折叠抽屉 + 单层回退）
// ---------------------------------------------------------------------------

export interface BoardPartitionResult<T> {
	/** 主区直接展示的活跃条目。 */
	active: T[];
	/** 折叠进底部抽屉（或单层回退时直接展示）的历史 / 溢出条目。 */
	folded: T[];
	/** 主区没有活跃项但折叠项非空：不使用两层，直接把折叠项作为单层列表展示。 */
	singleLayer: boolean;
	/** 主区有活跃项且折叠项非空：渲染底部「+N 更多」抽屉栏。 */
	hasMore: boolean;
}

/**
 * 把条目分成「活跃主区」与「折叠区」：
 * - `isSettled` 为真的条目（已合并 / 已关闭 / 已退出等）永远进折叠区；
 * - 非结束项按 `isPriority` 优先（稳定排序），前 `limit` 个进主区，其余溢出进折叠区；
 * - 折叠区顺序：溢出项在前，已结束项在后。
 * - 主区为空且折叠区非空时 `singleLayer = true`。
 */
export function partitionBoardItems<T>(
	items: readonly T[],
	options: {
		limit?: number;
		isSettled?: (item: T) => boolean;
		isPriority?: (item: T) => boolean;
	} = {},
): BoardPartitionResult<T> {
	const limit = options.limit ?? Number.POSITIVE_INFINITY;
	const isSettled = options.isSettled ?? (() => false);
	const isPriority = options.isPriority ?? (() => false);
	const activeCandidates: T[] = [];
	const settled: T[] = [];
	for (const item of items) {
		if (isSettled(item)) settled.push(item);
		else activeCandidates.push(item);
	}
	const ordered = [...activeCandidates.filter((item) => isPriority(item)), ...activeCandidates.filter((item) => !isPriority(item))];
	const safeLimit = Math.max(0, limit);
	const active = ordered.slice(0, safeLimit);
	const overflow = ordered.slice(safeLimit);
	const folded = [...overflow, ...settled];
	return {
		active,
		folded,
		singleLayer: active.length === 0 && folded.length > 0,
		hasMore: active.length > 0 && folded.length > 0,
	};
}

/** 合并 / 关闭类状态永远折叠到抽屉：tone 为 merged，或状态文案明确是 closed / merged。 */
export function isStatusItemSettled(item: BoardStatusItem): boolean {
	if (item.tone === "merged") return true;
	const label = item.stateLabel.trim().toLowerCase();
	return label === "merged" || label === "closed" || label === "已合并" || label === "已关闭";
}

/** 状态条目稳定排序：priority 降序，其次 updatedAt 降序。 */
export function sortBoardStatusItems(items: readonly BoardStatusItem[]): BoardStatusItem[] {
	return [...items].sort((a, b) => {
		const byPriority = (b.priority ?? 0) - (a.priority ?? 0);
		if (byPriority !== 0) return byPriority;
		return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
	});
}

/** GitHub PR / Issue 分区：已合并 / 已关闭永远折叠，其余按排序取前 limit 个进主区。 */
export function partitionStatusItems(items: readonly BoardStatusItem[], limit = BOARD_STATUS_LIMIT): BoardPartitionResult<BoardStatusItem> {
	return partitionBoardItems(sortBoardStatusItems(items), { limit, isSettled: isStatusItemSettled });
}

/** 终端是否处于有前台活跃命令的运行态。 */
export function hasActiveCommand(term: TerminalInfo): boolean {
	if (!isTerminalOngoing(term)) return false;
	return Boolean(term.processName && term.processName.toLowerCase() !== term.shell.name.toLowerCase());
}

/** 终端是否失败结束（failed 或非 0 退出码）。 */
export function isTerminalFailed(term: TerminalInfo): boolean {
	return term.state === "failed" || (term.state === "exited" && (term.exitCode ?? 0) !== 0);
}

export interface TerminalPartitionResult extends BoardPartitionResult<TerminalInfo> {
	/** 折叠区中失败结束的终端数量（用于底部抽屉红点）。 */
	failedCount: number;
}

/** 终端分区：进行中的按活跃命令优先、启动时间倒序；已结束的失败优先、启动时间倒序。 */
export function partitionTerminals(terminals: readonly TerminalInfo[]): TerminalPartitionResult {
	const sorted = sortBackgroundTerminals(terminals);
	const active = sorted.filter(isTerminalOngoing);
	const folded = sorted.filter((term) => !isTerminalOngoing(term));
	return {
		active,
		folded,
		singleLayer: active.length === 0 && folded.length > 0,
		hasMore: active.length > 0 && folded.length > 0,
		failedCount: folded.filter(isTerminalFailed).length,
	};
}

/** 产物分区：前 limit 个进主区，其余进折叠抽屉。 */
export function partitionArtifacts(
	items: readonly OverviewOutputItem[],
	limit = BOARD_ARTIFACT_PREVIEW_LIMIT,
): BoardPartitionResult<OverviewOutputItem> {
	return partitionBoardItems(items, { limit });
}

// ---------------------------------------------------------------------------
// 已结束工具汇总
// ---------------------------------------------------------------------------

export interface FinishedToolSummary {
	id: string;
	name: string;
	detail: string;
	isError: boolean;
	startedAt?: number;
	endedAt?: number;
	durationMs?: number;
}

/** 从工具参数中提取一行摘要（命令 / 路径 / 查询等）。 */
export function summarizeToolDetail(args: unknown, maxLength = 120): string {
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;
	const candidate =
		record.command ?? record.cmd ?? record.path ?? record.file_path ?? record.file ?? record.pattern ?? record.query ?? record.url ?? record.description ?? record.prompt;
	if (typeof candidate !== "string") return "";
	const singleLine = candidate.replace(/\s+/g, " ").trim();
	return truncateText(singleLine, maxLength);
}

function finishedToolTimestamp(item: Pick<FinishedToolSummary, "endedAt" | "startedAt">): number | null {
	if (typeof item.endedAt === "number" && Number.isFinite(item.endedAt)) return item.endedAt;
	if (typeof item.startedAt === "number" && Number.isFinite(item.startedAt)) return item.startedAt;
	return null;
}

/**
 * 收集已结束的顶层工具调用（最近优先，最多 limit 条）：
 * 有 endedAt / startedAt 时按时间倒序；冷会话无时间戳时按出现顺序倒序，避免退化成最早几条。
 */
export function collectFinishedTools(tools: Record<string, OverviewToolSnapshot>, limit = BOARD_AGENT_ENDED_LIMIT): FinishedToolSummary[] {
	const entries: Array<{ summary: FinishedToolSummary; order: number }> = [];
	let order = 0;
	for (const [id, tool] of Object.entries(tools)) {
		const currentOrder = order;
		order += 1;
		if (!tool || tool.state !== "done" || tool.parentId) continue;
		const hasDuration = typeof tool.startedAt === "number" && typeof tool.endedAt === "number";
		entries.push({
			order: currentOrder,
			summary: {
				id,
				name: tool.name,
				detail: summarizeToolDetail(tool.args),
				isError: Boolean(tool.isError),
				startedAt: tool.startedAt,
				endedAt: tool.endedAt,
				durationMs: hasDuration ? Math.max(0, (tool.endedAt as number) - (tool.startedAt as number)) : undefined,
			},
		});
	}
	entries.sort((a, b) => {
		const aTs = finishedToolTimestamp(a.summary);
		const bTs = finishedToolTimestamp(b.summary);
		if (aTs !== bTs) {
			if (aTs === null) return 1;
			if (bTs === null) return -1;
			return bTs - aTs;
		}
		return b.order - a.order;
	});
	return entries.slice(0, Math.max(0, limit)).map((entry) => entry.summary);
}

// ---------------------------------------------------------------------------
// 自动 peek 规则
// ---------------------------------------------------------------------------

/**
 * 某条目刚从主区移入折叠抽屉时是否自动短暂展开提示：
 * 用户没手动操作过该抽屉、抽屉当前没开、不是单层回退，且本次折叠集合里出现了
 * 「上一帧还在主区活跃、之前也不在折叠区」的新键（首次数据加载不算，避免一打开看板就弹出抽屉）。
 */
export function shouldAutoPeekDrawer(input: {
	prevActiveKeys: readonly string[] | null;
	prevFoldedKeys: readonly string[] | null;
	nextFoldedKeys: readonly string[];
	drawerOpen: boolean;
	userTouched: boolean;
	singleLayer: boolean;
}): boolean {
	if (input.drawerOpen || input.userTouched || input.singleLayer) return false;
	if (!input.prevActiveKeys || !input.prevFoldedKeys) return false;
	const prevActive = new Set(input.prevActiveKeys);
	const prevFolded = new Set(input.prevFoldedKeys);
	return input.nextFoldedKeys.some((key) => !prevFolded.has(key) && prevActive.has(key));
}

// ---------------------------------------------------------------------------
// 拖拽 / 键盘重排
// ---------------------------------------------------------------------------

/** 把分区 `id` 移动到 `target` 之前或之后，返回新的分区顺序数组。 */
export function moveBoardSectionOrder(
	order: readonly BoardSectionId[],
	id: BoardSectionId,
	target: BoardSectionId,
	after: boolean,
): BoardSectionId[] {
	if (id === target || !order.includes(id) || !order.includes(target)) return [...order];
	const rest = order.filter((item) => item !== id);
	const targetIndex = rest.indexOf(target);
	if (targetIndex < 0) return [...order];
	const index = targetIndex + (after ? 1 : 0);
	return [...rest.slice(0, index), id, ...rest.slice(index)];
}

export function isDefaultBoardOrder(order: readonly BoardSectionId[]): boolean {
	return order.length === BOARD_SECTION_IDS.length && order.every((id, index) => id === BOARD_SECTION_IDS[index]);
}

// ---------------------------------------------------------------------------
// 摘要 rollup 文本拼装
// ---------------------------------------------------------------------------

export function buildGitRollup(
	git: BoardGitSummary | null | undefined,
	hasWorkspace: boolean,
	labels: { clean: string; changes: string; noRepo: string },
): string {
	if (!hasWorkspace || !git || !git.isRepo) return labels.noRepo;
	if (git.changesCount > 0) return labels.changes.replace("{n}", String(git.changesCount));
	return labels.clean;
}

export function buildAgentsRollup(
	input: { attentionCount: number; runningCount: number; endedCount: number },
	labels: { idle: string; attention: string; running: string; ended: string },
): string {
	const parts: string[] = [];
	if (input.attentionCount > 0) parts.push(labels.attention.replace("{n}", String(input.attentionCount)));
	if (input.runningCount > 0) parts.push(labels.running.replace("{n}", String(input.runningCount)));
	if (parts.length > 0) return parts.join(" · ");
	if (input.endedCount > 0) return labels.ended.replace("{n}", String(input.endedCount));
	return labels.idle;
}

export function buildTerminalsRollup(
	input: { activeCount: number; endedCount: number },
	labels: { idle: string; running: string; ended: string },
): string {
	if (input.activeCount > 0) return labels.running.replace("{n}", String(input.activeCount));
	if (input.endedCount > 0) return labels.ended.replace("{n}", String(input.endedCount));
	return labels.idle;
}

export function buildStatusRollup(
	items: readonly BoardStatusItem[],
	labels: { none: string; open: string; settled: string },
): string {
	if (items.length === 0) return labels.none;
	let open = 0;
	let settled = 0;
	for (const item of items) {
		if (isStatusItemSettled(item)) settled += 1;
		else open += 1;
	}
	const parts: string[] = [];
	if (open > 0) parts.push(labels.open.replace("{n}", String(open)));
	if (settled > 0) parts.push(labels.settled.replace("{n}", String(settled)));
	return parts.join(" · ");
}

export function buildArtifactsRollup(input: { total: number }, labels: { none: string; count: string }): string {
	if (input.total <= 0) return labels.none;
	return labels.count.replace("{n}", String(input.total));
}

// ---------------------------------------------------------------------------
// Git 摘要与状态映射
// ---------------------------------------------------------------------------

export interface BoardGitInfoLike {
	available?: boolean;
	isRepo?: boolean;
	root?: string | null;
	branch?: string | null;
	defaultBranch?: string | null;
	githubRepo?: string | null;
	unpublished?: number;
	upstream?: string | null;
	ahead?: number;
	behind?: number;
	detached?: boolean;
	files?: OverviewGitFile[];
	counts?: { total?: number; conflicts?: number; staged?: number; unstaged?: number; untracked?: number };
	/** GET /api/git 返回的增删行统计（相对 HEAD，untracked 与二进制不计）。 */
	insertions?: number;
	deletions?: number;
	statusError?: string;
}

/**
 * 合并 `/api/board` 的 git 摘要与 `/api/git` 的本地兜底：
 * 后端看板接口可用且确认是仓库时优先用它（带 insertions / deletions / changesCount）；
 * 否则用 `/api/git` 的响应兜底：`counts.total`（缺失时退回 files.length）与
 * `insertions` / `deletions`（旧服务端缺失时记 0）。
 */
export function deriveBoardGitSummary(
	boardGit: BoardGitSummary | null | undefined,
	gitInfo: BoardGitInfoLike | null | undefined,
): BoardGitSummary {
	if (boardGit && boardGit.isRepo) return boardGit;
	if (gitInfo) {
		const files = Array.isArray(gitInfo.files) ? gitInfo.files : [];
		const changesCount = typeof gitInfo.counts?.total === "number" ? gitInfo.counts.total : files.length;
		const derived: BoardGitSummary = {
			available: gitInfo.available !== false,
			isRepo: gitInfo.isRepo === true,
			root: gitInfo.root ?? null,
			branch: gitInfo.branch ?? null,
			upstream: gitInfo.upstream ?? null,
			ahead: typeof gitInfo.ahead === "number" ? gitInfo.ahead : 0,
			behind: typeof gitInfo.behind === "number" ? gitInfo.behind : 0,
			detached: gitInfo.detached === true,
			changesCount,
			insertions: typeof gitInfo.insertions === "number" ? gitInfo.insertions : 0,
			deletions: typeof gitInfo.deletions === "number" ? gitInfo.deletions : 0,
			...(gitInfo.statusError ? { statusError: gitInfo.statusError } : {}),
		};
		if (derived.isRepo || !boardGit) return derived;
	}
	return boardGit ?? EMPTY_GIT_SUMMARY;
}

/** 与 overview-data 一致的 diff 模式推断：未跟踪 → untracked；仅暂存 → staged；其余 → worktree。 */
export function diffModeForGitFile(file: Pick<OverviewGitFile, "kind" | "indexStatus" | "workStatus">): "worktree" | "staged" | "untracked" {
	if (file.kind === "untracked") return "untracked";
	if (file.indexStatus !== " " && file.workStatus === " ") return "staged";
	return "worktree";
}

/** 产物行右侧的 Git 状态徽标字母（M/A/D/U/R/!）。 */
export function gitKindBadge(kind: OverviewOutputItem["gitKind"]): string {
	switch (kind) {
		case "modified":
			return "M";
		case "added":
			return "A";
		case "deleted":
			return "D";
		case "untracked":
			return "U";
		case "renamed":
			return "R";
		case "conflict":
			return "!";
		default:
			return "";
	}
}

/** 状态条目 tone 到图标瓷砖色调的映射。 */
export function statusItemIconTone(item: BoardStatusItem): BoardRefTone {
	if (item.tone === "merged") return "merged";
	if (item.kind === "issue") {
		if (item.tone === "neutral" || item.tone === "draft") return "neutral";
		return "success";
	}
	if (item.tone === "success" || item.tone === "danger" || item.tone === "warn" || item.tone === "reject" || item.tone === "draft" || item.tone === "neutral") {
		return item.tone;
	}
	return "info";
}

/** 状态条目 tone 到右侧标签色调的映射（info 之外保持原语义）。 */
export function statusItemLabelTone(item: BoardStatusItem): BoardRefTone {
	return item.tone;
}

// ---------------------------------------------------------------------------
// 相对时间
// ---------------------------------------------------------------------------

export interface RelativeTimeLabels {
	justNow: string;
	minutesAgo: string;
	hoursAgo: string;
	daysAgo: string;
}

/** 归一化时间戳：小于 1e12 视为秒级时间戳并转毫秒。 */
export function normalizeTimestamp(value: number | null | undefined): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
	return value < 1e12 ? value * 1000 : value;
}

/** 把更新时间格式化为相对时间（刚刚 / n分钟前 / n小时前 / n天前）。 */
export function formatRelativeAgo(updatedAt: number, now: number, labels: RelativeTimeLabels): string {
	const ts = normalizeTimestamp(updatedAt);
	if (!ts) return "";
	const diff = Math.max(0, now - ts);
	const minutes = Math.floor(diff / 60_000);
	if (minutes < 1) return labels.justNow;
	if (minutes < 60) return labels.minutesAgo.replace("{n}", String(minutes));
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return labels.hoursAgo.replace("{n}", String(hours));
	return labels.daysAgo.replace("{n}", String(Math.floor(hours / 24)));
}

// ---------------------------------------------------------------------------
// 悬浮轨宽度
// ---------------------------------------------------------------------------

export function clampRailWidth(value: number): number {
	if (!Number.isFinite(value)) return BOARD_RAIL_DEFAULT_WIDTH;
	return Math.min(BOARD_RAIL_MAX_WIDTH, Math.max(BOARD_RAIL_MIN_WIDTH, Math.round(value)));
}

export function parseRailWidth(raw: string | null | undefined): number {
	if (!raw) return BOARD_RAIL_DEFAULT_WIDTH;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) return BOARD_RAIL_DEFAULT_WIDTH;
	return clampRailWidth(parsed);
}

// ---------------------------------------------------------------------------
// API 客户端封装（失败优雅降级，绝不抛出到组件）
// ---------------------------------------------------------------------------

export interface BoardFetchResult<T> {
	ok: boolean;
	data: T | null;
	error?: string;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * GET /api/board?cwd=...[&force=1] → BoardStatusPayload（S2 后端接口）。
 * `force: true` 仅在用户手动刷新那一次请求上携带，用于跳过服务端 GitHub 引用缓存；失败返回 ok=false。
 */
export async function fetchBoardPayload(
	cwd: string,
	options: { signal?: AbortSignal; force?: boolean } = {},
): Promise<BoardFetchResult<BoardStatusPayload>> {
	if (!cwd) return { ok: false, data: null, error: "" };
	const { signal, force = false } = options;
	try {
		const url = `/api/board?cwd=${encodeURIComponent(cwd)}${force ? "&force=1" : ""}`;
		const res = await fetch(url, { signal, cache: "no-store" });
		const json = (await res.json().catch(() => null)) as { success?: boolean; data?: BoardStatusPayload; error?: string } | null;
		if (!res.ok || !json?.success || !json.data) {
			return { ok: false, data: null, error: json?.error || `HTTP ${res.status}` };
		}
		return { ok: true, data: json.data };
	} catch (error) {
		if (signal?.aborted) return { ok: false, data: null, error: "" };
		return { ok: false, data: null, error: errorMessage(error) };
	}
}

/** GET /api/git?cwd=... → 本地 Git 状态兜底（含改动文件清单）。 */
export async function fetchBoardGitInfo(cwd: string, signal?: AbortSignal): Promise<BoardFetchResult<BoardGitInfoLike>> {
	if (!cwd) return { ok: false, data: null, error: "" };
	try {
		const res = await fetch(`/api/git?cwd=${encodeURIComponent(cwd)}`, { signal, cache: "no-store" });
		const json = (await res.json().catch(() => null)) as { success?: boolean; data?: BoardGitInfoLike; error?: string } | null;
		if (!res.ok || !json?.success || !json.data) {
			return { ok: false, data: null, error: json?.error || `HTTP ${res.status}` };
		}
		return { ok: true, data: json.data };
	} catch (error) {
		if (signal?.aborted) return { ok: false, data: null, error: "" };
		return { ok: false, data: null, error: errorMessage(error) };
	}
}

/** POST /api/git { action: "pull" | "push", cwd }：只由用户主动点击触发。 */
export async function runBoardGitAction(cwd: string, action: "pull" | "push"): Promise<{ ok: boolean; error?: string }> {
	if (!cwd) return { ok: false, error: "" };
	try {
		const res = await fetch("/api/git", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ action, cwd }),
		});
		const json = (await res.json().catch(() => null)) as { success?: boolean; error?: string } | null;
		if (!res.ok || !json?.success) return { ok: false, error: json?.error || `HTTP ${res.status}` };
		return { ok: true };
	} catch (error) {
		return { ok: false, error: errorMessage(error) };
	}
}

/** 会话路径 → `/api/sessions/[id]` 使用的 base64url 编码（与 AppShell 的 b64url 一致）。 */
export function encodeSessionId(sessionPath: string): string {
	const bytes = new TextEncoder().encode(sessionPath);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 独立兜底：props 未传 messages 时，按 sessionPath 冷读会话只读消息。失败返回空数组。 */
export async function fetchBoardSessionMessages(sessionPath: string, signal?: AbortSignal): Promise<WebMessage[]> {
	if (!sessionPath) return [];
	try {
		const res = await fetch(`/api/sessions/${encodeURIComponent(encodeSessionId(sessionPath))}`, { signal, cache: "no-store" });
		const json = (await res.json().catch(() => null)) as { success?: boolean; data?: { messages?: unknown } } | null;
		if (!res.ok || !json?.success) return [];
		return Array.isArray(json.data?.messages) ? (json.data!.messages as WebMessage[]) : [];
	} catch {
		return [];
	}
}
