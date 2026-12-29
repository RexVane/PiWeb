"use client";

import { memo, useState } from "react";
import { IconCloseOutline14 } from "@/components/icons";
import { useI18n } from "@/i18n";
import { fmtTokens } from "@/lib/format";
import type { TrajEntry } from "@/lib/types";
import styles from "./TrajectoryAnalyzer.module.css";

type DetailTab = "summary" | "preview" | "raw" | "source";

const KIND_NAME: Record<TrajEntry["kind"], string> = {
	system: "SYSTEM",
	context: "CONTEXT",
	user: "USER",
	custom: "EXTENSION",
	bash: "SHELL",
	message: "ASSISTANT",
	tool: "TOOL",
	compacted: "COMPACT",
};

function fmtTok(value?: number): string {
	return value == null ? "—" : fmtTokens(value);
}

function fmtTime(ts: number): string {
	return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

function durationOf(entry: TrajEntry): number | undefined {
	if (entry.timing?.durationMs != null) return entry.timing.durationMs;
	const { ttftMs, decodeMs } = entry.timing ?? {};
	if (ttftMs == null && decodeMs == null) return undefined;
	return (ttftMs ?? 0) + (decodeMs ?? 0);
}

function fmtDur(ms?: number): string {
	if (ms == null) return "—";
	if (ms >= 60_000) return `${(ms / 60_000).toFixed(2)}m`;
	if (ms >= 1_000) return `${(ms / 1_000).toFixed(2)}s`;
	return `${Math.round(ms)}ms`;
}

function sourceOf(entry: TrajEntry): string {
	switch (entry.kind) {
		case "system": return "Pi SDK · AgentSession.systemPrompt";
		case "context": return `Pi ResourceLoader · ${entry.title || "context"}`;
		case "user": return "Pi SessionManager · user message";
		case "custom": return `Pi extension · sendMessage${entry.title ? ` · ${entry.title}` : ""}`;
		case "bash": return "Pi AgentSession · user shell command";
		case "message": return "Pi AgentSession · model response";
		case "tool": return `Pi AgentSession · tool execution${entry.toolName ? ` · ${entry.toolName}` : ""}`;
		case "compacted": return "Pi SessionManager · compaction";
	}
}

/**
 * context 条目的全文回退：轨迹里的 detail 只有头部（快照不再与 contextResources 双份带全文），
 * inspector 展开时按路径回快照资源表里取。
 */
type ContextLookup = (path: string) => string | undefined;

export const TrajInspector = memo(function TrajInspector({ entry, onClose, contextLookup }: { entry: TrajEntry; onClose: () => void; contextLookup?: ContextLookup }) {
	const { t } = useI18n();
	const [tab, setTab] = useState<DetailTab>("summary");
	const kind = entry.toolName || KIND_NAME[entry.kind];
	const position = entry.kind === "system" ? t.trajSystem : entry.turn ? `${t.trajTurn} ${entry.turn}` : t.trajSession;
	const fullText = entry.kind === "context" && entry.title ? contextLookup?.(entry.title) : undefined;
	const body = fullText ?? entry.detail;
	const preview = body || entry.preview || entry.thinking || "";
	const tabs: Array<{ id: DetailTab; label: string }> = [
		{ id: "summary", label: t.trajSummary },
		{ id: "preview", label: t.trajPreview },
		{ id: "raw", label: t.trajRaw },
		{ id: "source", label: t.trajSource },
	];

	return (
		<div className={styles.inspector}>
			<div className={styles.inspectorHeader}>
				<span className={styles.inspectorTag} data-kind={entry.kind}>{kind}</span>
				<span className={styles.inspectorTitle}>{position} · {entry.kind === "message" ? t.trajModel : kind}</span>
				<button type="button" className={styles.closeButton} onClick={onClose} aria-label={t.close}><IconCloseOutline14 size={15} /></button>
			</div>
			<div className={styles.inspectorTabs} role="tablist">
				{tabs.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>)}
			</div>
			<div className={styles.inspectorBody}>
				{entry.encodingLoss && <p role="status" style={{ margin: "0 0 14px", color: "var(--dsw-warn)", fontSize: 13, lineHeight: 1.55 }}>{t.encodingLossWarning}</p>}
				{tab === "summary" && <>
					<dl className={styles.summaryList}>
						<div><dt>{t.trajSource}</dt><dd>{sourceOf(entry)}</dd></div>
						<div><dt>{t.trajStatus}</dt><dd data-error={entry.isError || undefined}>{entry.isError ? t.trajFailed : t.trajCompleted}</dd></div>
						<div><dt>{t.duration}</dt><dd>{fmtDur(durationOf(entry))}</dd></div>
						<div><dt>{t.trajStarted}</dt><dd>{fmtTime(entry.ts)}</dd></div>
						{entry.tokens && <div><dt>{t.trajTokens}</dt><dd>↑ {fmtTok(entry.tokens.input)} · ↓ {fmtTok(entry.tokens.output)} · cache {fmtTok(entry.tokens.cacheRead)}</dd></div>}
						{entry.toolCallId && <div><dt>Call ID</dt><dd className={styles.monoValue}>{entry.toolCallId}</dd></div>}
						{entry.timing?.ttftMs != null && <div><dt>{t.ttft}</dt><dd>{fmtDur(entry.timing.ttftMs)}</dd></div>}
						{entry.timing?.decodeMs != null && <div><dt>{t.decode}</dt><dd>{fmtDur(entry.timing.decodeMs)}</dd></div>}
					</dl>
					{preview && <InspectorPayload title={t.trajPreview} value={preview} />}
				</>}
				{tab === "preview" && <InspectorPayload title={entry.thinking ? t.trajThink : t.trajPreview} value={[entry.thinking, body || entry.preview].filter(Boolean).join("\n\n")} empty={t.trajNoContent} />}
				{tab === "raw" && <InspectorPayload title="JSON" value={JSON.stringify(entry, null, 2)} mono />}
				{tab === "source" && <InspectorPayload title={t.trajSource} value={`${sourceOf(entry)}\n\nseq: ${entry.seq}\ntimestamp: ${new Date(entry.ts).toISOString()}`} mono />}
			</div>
		</div>
	);
});

function InspectorPayload({ title, value, empty, mono = false }: { title: string; value: string; empty?: string; mono?: boolean }) {
	return <section className={styles.payloadSection}><h3>{title}</h3><pre data-mono={mono || undefined}>{value || empty || "—"}</pre></section>;
}
