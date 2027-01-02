"use client";

import { useCallback, useMemo, useState } from "react";
import { IconAlertCircle14, IconChevronRight14 } from "@/components/icons";
import { MemoryIcon } from "@/components/chat/ActivityRun";
import { useI18n, type Dict } from "@/i18n";
import type { ToolCardState } from "@/hooks/usePiWeb";
import { clientFetch } from "@/lib/client-fetch";
import {
	MEMORY_CHANGED_EVENT,
	MEMORY_TOOL_NAMES,
	type MemoryLayer,
	type MemoryToolPayload,
} from "@/lib/contracts/memory";

type MemoryOp = "remember" | "update" | "forget" | "read" | "list";

type MemorySnapshot = { title?: string; description?: string; body?: string };

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

/** 列表项（运行期 list_memories 结果额外携带 entries 数组）。 */
type MemoryListItem = { id?: string; title?: string; layer?: MemoryLayer; description?: string };

function listItemsFromPayload(payload: MemoryToolPayload | null): MemoryListItem[] {
	if (!payload) return [];
	const entries = (payload as MemoryToolPayload & { entries?: unknown }).entries;
	if (!Array.isArray(entries)) return [];
	return entries.filter((e): e is MemoryListItem => Boolean(e && typeof e === "object" && typeof (e as MemoryListItem).title === "string"));
}

/** 安全解析工具结果中的 MemoryToolPayload：兼容裸 JSON、附带说明文字的 JSON 块，以及被截断尾部的长 JSON。 */
export function parseMemoryToolPayload(raw: unknown): MemoryToolPayload | null {
	if (typeof raw !== "string" || !raw.trim()) return null;
	const tryParse = (text: string): MemoryToolPayload | null => {
		try {
			const parsed: unknown = JSON.parse(text);
			return asRecord(parsed) ? (parsed as MemoryToolPayload) : null;
		} catch {
			return null;
		}
	};
	const direct = tryParse(raw.trim());
	if (direct) return direct;
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start >= 0 && end > start) {
		const sliced = tryParse(raw.slice(start, end + 1));
		if (sliced) return sliced;
	}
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

function opOf(name: string): MemoryOp {
	switch (name) {
		case MEMORY_TOOL_NAMES.remember:
			return "remember";
		case MEMORY_TOOL_NAMES.update:
			return "update";
		case MEMORY_TOOL_NAMES.forget:
			return "forget";
		case MEMORY_TOOL_NAMES.list:
			return "list";
		default:
			return "read";
	}
}

function cleanErrorReason(raw: string | undefined): string {
	if (!raw) return "";
	const trimmed = raw.trim();
	const firstLine = trimmed.split(/\r?\n/).find((line) => line.trim())?.trim() ?? "";
	return firstLine.length > 160 ? `${firstLine.slice(0, 160)}…` : firstLine;
}

function SnapshotBlock({ label, snapshot }: { label: string; snapshot: MemorySnapshot }) {
	return (
		<div className="pw-memory-step-snapshot">
			<div className="pw-memory-step-snapshot-label">{label}</div>
			{snapshot.title && <div className="pw-memory-step-snapshot-title">{snapshot.title}</div>}
			{snapshot.description && <div className="pw-memory-step-desc">{snapshot.description}</div>}
			{snapshot.body && <pre className="pw-memory-step-body">{snapshot.body}</pre>}
		</div>
	);
}

export function MemoryToolStep({ name, args, state }: { name: string; args: unknown; state?: ToolCardState }) {
	const { t } = useI18n();
	const tt = t as Dict;
	const [open, setOpen] = useState(false);
	const [undoing, setUndoing] = useState(false);
	const [undone, setUndone] = useState(false);
	const [undoError, setUndoError] = useState("");

	const op = opOf(name);
	const argRec = asRecord(args) ?? asRecord(state?.args) ?? {};
	const running = !state || state.state === "running";
	const payload = useMemo(
		() => parseMemoryToolPayload(state?.result) ?? (running ? null : parseMemoryToolPayload(state?.partialResult)),
		[running, state?.partialResult, state?.result],
	);

	const rawResult = state?.result ?? state?.partialResult ?? "";
	const rejected = Boolean(payload?.rejected);
	const disabled = Boolean(payload?.disabled);
	const isError = Boolean(!rejected && !disabled && (state?.isError || state?.recordedStatus === "error" || (!running && payload?.ok === false)));

	const layerRaw = payload?.layer ?? (argRec.layer as MemoryLayer | undefined);
	const layer: MemoryLayer | undefined = layerRaw === "global" || layerRaw === "project" ? layerRaw : undefined;
	const title = str(payload?.title) ?? str(payload?.after?.title) ?? str(payload?.before?.title) ?? str(argRec.title) ?? "";
	const description = str(payload?.description) ?? str(payload?.after?.description) ?? str(payload?.before?.description) ?? str(argRec.description) ?? "";
	const body = str(payload?.body) ?? str(payload?.after?.body) ?? str(payload?.before?.body) ?? str(argRec.body) ?? "";
	const id = str(payload?.id) ?? str(argRec.id) ?? "";
	const before = payload?.before ?? null;
	const after = payload?.after ?? null;
	const errorReason = isError
		? (str(payload?.error) ?? cleanErrorReason(rawResult))
		: "";

	const isWrite = op === "remember" || op === "update" || op === "forget";
	const undoToken = isWrite && !running && !isError && !rejected && !disabled ? str(payload?.undoToken) : undefined;
	const showUndo = Boolean(undoToken) || undone;

	const handleUndo = useCallback(async () => {
		if (!undoToken || undoing || undone) return;
		setUndoing(true);
		setUndoError("");
		try {
			const response = await clientFetch("/api/memories", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "undo", token: undoToken }),
			});
			const text = await response.text().catch(() => "");
			let data: Record<string, unknown> | null = null;
			try {
				data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
			} catch {
				data = null;
			}
			if (!response.ok || (data && (data.ok === false || data.success === false))) {
				const serverMsg = data && typeof data.error === "string" ? data.error : "";
				throw new Error(serverMsg || tt.memoryUndoFailed);
			}
			setUndone(true);
			if (typeof window !== "undefined") {
				window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
			}
		} catch (err) {
			setUndoError(err instanceof Error && err.message ? err.message : tt.memoryUndoFailed);
		} finally {
			setUndoing(false);
		}
	}, [tt.memoryUndoFailed, undone, undoToken, undoing]);

	let label: string;
	if (running) {
		label = op === "remember"
			? tt.memoryToolRemembering
			: op === "update"
				? tt.memoryToolUpdateRunning
				: op === "forget"
					? tt.memoryToolForgetRunning
					: tt.memoryToolReadRunning;
	} else if (rejected) {
		label = tt.memoryToolRejected;
	} else if (disabled) {
		label = tt.memoryToolDisabled;
	} else if (isError) {
		label = tt.memoryToolFailed;
	} else {
		label = op === "remember"
			? tt.memoryToolRemembered
			: op === "update"
				? tt.memoryToolUpdated
				: op === "forget"
					? tt.memoryToolForgotten
					: op === "list"
						? tt.memoryToolListDone
						: tt.memoryToolReadDone;
	}

	const hasCompare = op === "update" && Boolean(before || after);
	const listItems = op === "list" ? listItemsFromPayload(payload) : [];
	const fallbackOutput = !description && !body && !hasCompare && listItems.length === 0 && rawResult && !rawResult.trim().startsWith("{")
		? rawResult.trim()
		: "";
	const canExpand = Boolean(description || body || hasCompare || listItems.length > 0 || fallbackOutput || (isError && errorReason));
	const layerLabel = layer === "global" ? tt.memoryLayerGlobal : layer === "project" ? tt.memoryLayerProject : "";
	const count = typeof payload?.count === "number" ? payload.count : undefined;

	const mainContent = (
		<>
			{running ? <span className="pw-shimmer">{label}</span> : (
				<span className="pw-verb" data-failed={isError || undefined}>{label}</span>
			)}
			{title && <span className="pw-memory-step-title" title={title}>{title}</span>}
			{layerLabel && <span className="pw-memory-step-scope">{layerLabel}</span>}
			{op === "list" && !running && count !== undefined && <span className="pw-meta">{count}</span>}
			{isError && errorReason && (
				<span className="pw-memory-step-fail-reason" title={payload?.error ?? rawResult}>{errorReason}</span>
			)}
		</>
	);

	const undoLabel = undoing ? tt.memoryUndoing : undone ? tt.memoryUndone : tt.memoryUndo;
	const tone = running ? "live" : isError ? "fail" : rejected || undone ? "warn" : "dim";

	return (
		<div
			className="pw-step pw-memory-step"
			data-kind="memory"
			data-op={op}
			data-tone={tone}
			data-live={running || undefined}
			data-expanded={canExpand ? open : undefined}
			data-undone={undone || undefined}
		>
			{canExpand && <IconChevronRight14 size={14} className="pw-disclosure" aria-hidden />}
			<span className="pw-icon pw-memory-step-icon" aria-hidden>
				{isError ? <IconAlertCircle14 size={13} /> : <MemoryIcon size={14} />}
			</span>
			<div className="pw-body">
				<div className="pw-memory-step-row">
					{canExpand ? (
						<button
							type="button"
							className="pw-line pw-memory-step-main"
							aria-expanded={open}
							title={tt.memoryExpandDetail}
							onClick={() => setOpen((value) => !value)}
						>
							{mainContent}
						</button>
					) : (
						<div className="pw-line pw-memory-step-main">{mainContent}</div>
					)}
					{showUndo && (
						<button
							type="button"
							className="pw-memory-step-undo"
							data-testid="memory-step-undo"
							disabled={undoing || undone}
							onClick={(event) => {
								event.stopPropagation();
								void handleUndo();
							}}
						>
							{undoLabel}
						</button>
					)}
				</div>
				{undoError && <div className="pw-memory-step-error" role="alert">{undoError}</div>}
				{open && canExpand && (
					<div className="pw-memory-step-detail">
						{!hasCompare && description && <div className="pw-memory-step-desc">{description}</div>}
						{hasCompare && before && <SnapshotBlock label={tt.memoryBeforeLabel} snapshot={before} />}
						{hasCompare && after && <SnapshotBlock label={tt.memoryAfterLabel} snapshot={after} />}
						{!hasCompare && body && <pre className="pw-memory-step-body">{body}</pre>}
						{!hasCompare && listItems.length > 0 && (
							<ul className="pw-memory-step-list">
								{listItems.map((entry, index) => (
									<li key={`${entry.id ?? entry.title}-${index}`} className="pw-memory-step-list-item">
										<span className="pw-memory-step-title">{entry.title}</span>
										{entry.layer && <span className="pw-memory-step-scope">{entry.layer === "global" ? tt.memoryLayerGlobal : tt.memoryLayerProject}</span>}
										{entry.description && <span className="pw-memory-step-list-desc">{entry.description}</span>}
									</li>
								))}
							</ul>
						)}
						{!hasCompare && !body && !description && listItems.length === 0 && fallbackOutput && <pre className="pw-memory-step-body">{fallbackOutput}</pre>}
						{!body && !description && !hasCompare && listItems.length === 0 && !fallbackOutput && isError && errorReason && (
							<div className="pw-memory-step-error">{errorReason}</div>
						)}
						{id && !hasCompare && <div className="pw-memory-step-id">{id}</div>}
					</div>
				)}
			</div>
		</div>
	);
}

export default MemoryToolStep;
