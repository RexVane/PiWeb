"use client";

import { Fragment, useId, useState, type ReactNode } from "react";
import { ExpandableRows } from "@/components/ExpandableRows";
import { IconChevronRight14, IconFileWrite14, IconGlobeOutline14, IconTerminalOutline16, IconThinkBrain14 } from "@/components/icons";
import { useI18n, type Dict, type Lang } from "@/i18n";
import type { ProcessItem, ProcessRun } from "@/lib/process-phases";
import { WebSourcesPanel, WebSourcesTrigger } from "./web-sources";

export function ToolIcon() {
	return (
		<svg width="14" height="14" viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
			<path d="M9.6 2.1a4 4 0 0 0-3.3 5.3l-4.2 4.2a1.65 1.65 0 0 0 2.3 2.3l4.2-4.2a4 4 0 0 0 5.3-4.8l-2.7 2.7-2.8-2.8 2.7-2.7a4 4 0 0 0-1.5 0Z" />
		</svg>
	);
}

/** 14px 记忆笔记本线框图标，与 ToolIcon / IconThinkBrain14 统一线宽与视觉重量。 */
export function MemoryIcon({ size = 14 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 16 16" stroke="currentColor" fill="none" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden data-icon="memory">
			<rect x="3.25" y="2.25" width="9.5" height="11.5" rx="1.75" />
			<path d="M5.75 2.25v11.5" />
			<path d="M7.75 5.75h2.75M7.75 8h2.75M7.75 10.25h1.75" />
		</svg>
	);
}

function ActivityIcons({ run, webOnly }: { run: ProcessRun; webOnly: boolean }) {
	return (
		<span className="pw-activity-icon-cluster" data-brain={run.hasThink && run.order.length > 0 ? "" : undefined}>
			{run.hasThink && run.order.length > 0 && (
				<span className="pw-icon pw-activity-think-icon" data-kind="think" aria-hidden><IconThinkBrain14 size={14} /></span>
			)}
			<span className="pw-activity-icons" aria-hidden>
				{run.order.length ? run.order.map(kind => (
					<span className="pw-icon" data-kind={kind} key={kind}>
						{kind === "cmd" ? <IconTerminalOutline16 size={15} />
							: kind === "write" ? <IconFileWrite14 size={14} />
							: kind === "memory" ? <MemoryIcon />
							: webOnly ? <IconGlobeOutline14 size={14} />
							: <ToolIcon />}
					</span>
				)) : <span className="pw-icon"><IconThinkBrain14 size={14} /></span>}
			</span>
		</span>
	);
}

function memorySummary(run: ProcessRun, t: Dict): string {
	const parts: string[] = [];
	if (run.memoryRemembered > 0) {
		parts.push((run.memoryRemembered === 1 ? t.sumMemoryRemembered1 : t.sumMemoryRemembered).replace("{n}", String(run.memoryRemembered)));
	}
	if (run.memoryUpdated > 0) {
		parts.push((run.memoryUpdated === 1 ? t.sumMemoryUpdated1 : t.sumMemoryUpdated).replace("{n}", String(run.memoryUpdated)));
	}
	if (run.memoryForgotten > 0) {
		parts.push((run.memoryForgotten === 1 ? t.sumMemoryForgotten1 : t.sumMemoryForgotten).replace("{n}", String(run.memoryForgotten)));
	}
	if (parts.length) return parts.join(" · ");
	if (run.memoryRead > 0) return (run.memoryRead === 1 ? t.sumMemoryRead1 : t.sumMemoryRead).replace("{n}", String(run.memoryRead));
	return "";
}

function fileSummary(run: ProcessRun, t: Dict, lang: Lang) {
	const n = run.activity.modified;
	const files = run.writtenFiles;
	if (!files.length) return (n === 1 ? t.sumModified1 : t.sumModified).replace("{n}", String(n));
	const more = n > 2 || n > files.length;
	const names = more ? files[0] : files.join(lang === "zh" || lang === "zh-Hant" || lang === "ja" ? "、" : ", ");
	const [before, after] = (more ? t.sumFilesMore : t.sumFilesNamed).replace("{n}", String(n)).split("{names}");
	return <>{before}<strong title={files.join("\n")}>{names}</strong>{after}</>;
}

function durationLabel(ms: number): string {
	if (ms < 60_000) return (ms / 1000).toFixed(1) + "s";
	const seconds = Math.floor(ms / 1000);
	return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
}

/** 一段相邻操作各自折叠。来源和工具输出是两个独立入口。 */
export function ActivityRun({ run, renderItem }: {
	run: ProcessRun;
	renderItem: (item: ProcessItem) => ReactNode;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [sourcesOpen, setSourcesOpen] = useState(false);
	const { t, lang } = useI18n();
	const webOnly = run.tools > 0 && run.tools === run.webSearches + run.webFetches && run.order.length === 1;
	const memText = memorySummary(run, t);
	const segments: Record<ProcessRun["order"][number], ReactNode> = {
		cmd: (run.cmds === 1 ? t.sumExecuted1 : t.sumExecuted).replace("{n}", String(run.cmds)),
		tool: webOnly ? (run.webSearches ? t.sumWebSearched : t.sumWebFetched)
			: (run.tools === 1 ? t.sumTools1 : t.sumTools).replace("{n}", String(run.tools)),
		write: fileSummary(run, t, lang),
		memory: memText || (run.memoryRead > 0 ? (run.memoryRead === 1 ? t.sumMemoryRead1 : t.sumMemoryRead).replace("{n}", String(run.memoryRead)) : null),
	};
	const orderedSegments = run.order
		.map(kind => ({ kind, node: segments[kind] }))
		.filter((entry): entry is { kind: ProcessRun["order"][number]; node: ReactNode } => entry.node !== null && entry.node !== undefined);
	// 纯读记忆（read_memory）归在普通工具里，但摘要仍需透出「查阅了 N 条记忆」。
	if (memText && !run.order.includes("memory")) orderedSegments.push({ kind: "memory", node: memText });
	const thought = run.durationMs && run.durationMs >= 1000
		? t.sumThought.replace("{d}", durationLabel(run.durationMs))
		: t.thinkLabel;

	return (
		<div className="pw-run" data-open={open}>
			<div className="pw-summary-row">
				<button type="button" className="pw-summary" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
					<IconChevronRight14 size={14} className="pw-disclosure" aria-hidden />
					<ActivityIcons run={run} webOnly={webOnly} />
					<span className="pw-run-label">
						{orderedSegments.length ? orderedSegments.map((entry, index) => (
							<Fragment key={entry.kind}>{index > 0 && " · "}{entry.node}</Fragment>
						)) : thought}
					</span>
					{(run.writeAdd > 0 || run.writeDel > 0) && (
						<span className="pw-phase-diff">
							{run.writeAdd > 0 && <span className="pw-add">+{run.writeAdd}</span>}
							{run.writeDel > 0 && <span className="pw-del">−{run.writeDel}</span>}
						</span>
					)}
					{run.failed > 0 && (
						<span className="pw-run-failed">{" · "}{(run.failed === 1 ? t.sumFailed1 : t.sumFailed).replace("{n}", String(run.failed))}</span>
					)}
					{run.toolDurationMs !== undefined && run.toolDurationMs >= 1000 && (
						<span className="pw-meta">{" · "}{durationLabel(run.toolDurationMs)}</span>
					)}
				</button>
				{run.webSources.length > 0 && (
					<WebSourcesTrigger sources={run.webSources} expanded={sourcesOpen} onToggle={() => setSourcesOpen(value => !value)} />
				)}
			</div>
			{sourcesOpen && run.webSources.length > 0 && <WebSourcesPanel sources={run.webSources} />}
			<ExpandableRows id={id} open={open} renderContent={() => (
				<div className="pw-phase-body">{run.items.map(renderItem)}</div>
			)} />
		</div>
	);
}
