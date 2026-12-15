import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { TerminalInfo } from "@/lib/terminal-types";

export type SessionIslandActivityId = "attention" | "background" | "tools";

export interface SessionIslandPart {
	readonly id: SessionIslandActivityId;
	readonly title: string;
	/** 进行中的数量；为 0 时该分区在胶囊中收起为 0 宽但保留挂载，便于平滑过渡。 */
	readonly count: number;
}

export interface SessionIslandLabels {
	readonly attention: string;
	readonly background: string;
	readonly tools: string;
}

export interface RunningToolSummary {
	readonly id: string;
	readonly name: string;
	readonly detail: string;
	readonly startedAt?: number;
}

export interface DurationFormatLabels {
	readonly seconds: string;
	readonly minutes: string;
	readonly hours: string;
	readonly days: string;
}

/** 判断后台终端是否处于活跃运行/启动态。 */
export function isTerminalOngoing(term: TerminalInfo): boolean {
	return term.state === "running" || term.state === "starting";
}

/** 活跃任务优先（有前台命令的运行态 > 空闲运行态 > 已退出/失败），同优先级按启动时间倒序。 */
export function sortBackgroundTerminals(terminals: readonly TerminalInfo[]): TerminalInfo[] {
	const rank = (term: TerminalInfo): number => {
		if (term.state === "running" || term.state === "starting") {
			const hasActiveCmd = Boolean(
				term.processName && term.processName.toLowerCase() !== term.shell.name.toLowerCase(),
			);
			return hasActiveCmd ? 0 : 1;
		}
		if (term.state === "failed" || (term.state === "exited" && (term.exitCode ?? 0) !== 0)) return 2;
		return 3;
	};
	return [...terminals].sort((a, b) => {
		const diff = rank(a) - rank(b);
		if (diff !== 0) return diff;
		return (b.startedAt ?? 0) - (a.startedAt ?? 0);
	});
}

function summarizeToolArg(args: unknown): string {
	if (!args || typeof args !== "object") return "";
	const record = args as Record<string, unknown>;
	const candidate = record.command ?? record.cmd ?? record.path ?? record.file_path ?? record.file ?? record.query ?? record.url ?? record.description ?? record.prompt;
	if (typeof candidate !== "string") return "";
	const singleLine = candidate.replace(/\s+/g, " ").trim();
	return singleLine.length > 140 ? `${singleLine.slice(0, 140)}…` : singleLine;
}

/** 提取当前会话正在执行的顶层工具（不含已嵌套子调用，避免重复计数）。 */
export function extractRunningTools(tools: Record<string, OverviewToolSnapshot>): RunningToolSummary[] {
	const list: RunningToolSummary[] = [];
	for (const [id, tool] of Object.entries(tools)) {
		if (!tool || tool.state !== "running" || tool.parentId) continue;
		list.push({
			id,
			name: tool.name,
			detail: summarizeToolArg(tool.args),
			startedAt: tool.startedAt,
		});
	}
	list.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
	return list;
}

/** 构造固定顺序的会话岛分区列表（未运行项以 count=0 保留占位，确保 CSS grid 宽度过渡连续）。 */
export function buildSessionIslandParts(input: {
	attentionCount: number;
	backgroundCount: number;
	runningToolsCount: number;
	labels: SessionIslandLabels;
}): readonly SessionIslandPart[] {
	return [
		{ id: "attention", title: input.labels.attention, count: Math.max(0, input.attentionCount) },
		{ id: "background", title: input.labels.background, count: Math.max(0, input.backgroundCount) },
		{ id: "tools", title: input.labels.tools, count: Math.max(0, input.runningToolsCount) },
	];
}

/** 把毫秒耗时格式化为紧凑文本（如 `12秒`、`1分23秒`、`1小时5分`）。 */
export function formatElapsedDuration(ms: number, labels: DurationFormatLabels): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	if (totalSeconds < 60) {
		return labels.seconds.replace("{s}", String(totalSeconds));
	}
	const totalMinutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	if (totalMinutes < 60) {
		return labels.minutes.replace("{m}", String(totalMinutes)).replace("{s}", String(seconds));
	}
	const totalHours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (totalHours < 24) {
		return labels.hours.replace("{h}", String(totalHours)).replace("{m}", String(minutes));
	}
	const days = Math.floor(totalHours / 24);
	const hours = totalHours % 24;
	return labels.days.replace("{d}", String(days)).replace("{h}", String(hours));
}
