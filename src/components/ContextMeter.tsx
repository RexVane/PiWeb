"use client";
import { clientFetch as fetch } from "@/lib/client-fetch";


/** 上下文用量圆环：点击直接打开 Magpie 风格上下文分布与检查器；模型窗口编辑内嵌于弹窗头部。 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useI18n } from "@/i18n";

const loadContextInspectorModal = () => import("@/components/ContextInspectorModal").then((mod) => mod.ContextInspectorModal);
const ContextInspectorModal = dynamic(loadContextInspectorModal, { ssr: false });
import { inContextMessages, type ContextMessageLike } from "@/lib/effective-context";
import { fmtPercent } from "@/lib/format";
import { formatCapacity, parseCapacity } from "@/lib/model-draft";
import { classifyMessageChars } from "@/lib/process-format";
import type { ContextBreakdown, TrajTokens } from "@/lib/types";

type ContextMessage = ContextMessageLike & {
	usage?: TrajTokens;
};

type ContextSource = {
	/** 直接传入消息（测试 / 静态场景） */
	messages?: ContextMessage[];
	/** 惰性取最新消息：打开弹窗时才读，父组件流式更新不需要换 source 引用 */
	getMessages?: () => ContextMessage[];
	breakdown?: ContextBreakdown;
	compacted?: boolean;
	loadFull?: () => Promise<unknown> | unknown;
	/** 会话 ID：点击颜色条或分类行时从服务端读取真正的有效上下文投影 */
	sessionId?: string | null;
};

const EMPTY_MESSAGES: ContextMessage[] = [];

export const ContextMeter = memo(function ContextMeter({ percent, tokens, contextWindow, model, source, label, showPercent = false }: {
	percent: number | null;
	tokens: number | null;
	contextWindow: number | null;
	/** 当前会话的模型：有它才能在弹窗里改上下文窗口 */
	model?: { provider: string; id: string } | null;
	/** 覆盖「上下文估算」这个措辞：拿到真实用量时不该叫估算 */
	label?: string;
	source?: ContextSource;
	/** 在圆环旁显示紧凑占用百分比（外部托盘传 true；默认关闭，避免看板等位置重复百分比） */
	showPercent?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const { t } = useI18n();
	const cold = Boolean(source?.breakdown?.cold);

	// 刚改过窗口：服务端已落盘，但页面上的 contextWindow 还是改之前的值（冷会话要等下一次快照）。
	// 在它变之前先显示刚保存的值；contextWindow 一变（快照 / 用量追上来，或别处改了）就以 props 为准。
	const modelKey = model ? `${model.provider}/${model.id}` : "";
	const propWindow = contextWindow ?? 0;
	const [applied, setApplied] = useState<{ key: string; from: number; value: number } | null>(null);
	useEffect(() => {
		if (applied && (applied.key !== modelKey || propWindow !== applied.from)) setApplied(null);
	}, [applied, modelKey, propWindow]);
	const override = applied && applied.key === modelKey && propWindow === applied.from ? applied.value : null;

	const known = tokens !== null && Number.isFinite(tokens) && tokens >= 0;
	const used = known ? tokens : 0;
	const window_ = override ?? propWindow;
	const recomputed = override !== null && known;
	const p = recomputed ? used / override * 100 : percent ?? 0;

	const hasCompactedBreakdown = Boolean(source?.compacted || (source?.breakdown?.characters?.compacted ?? 0) > 0 || (source?.breakdown?.compacted ?? 0) > 0);
	// 打开详情前不读取消息；仅在刚压缩且尚无新回合 API 用量时读取最新上下文消息以算圆环估算值。
	const shouldReadClosed = window_ > 0 && tokens === null && percent === null && hasCompactedBreakdown;
	const messages = (open || shouldReadClosed)
		? source?.getMessages?.() ?? source?.messages ?? EMPTY_MESSAGES
		: EMPTY_MESSAGES;
	const context = useMemo(() => inContextMessages(messages), [messages]);
	const chars = useMemo(() => classifyMessageChars(context.messages), [context]);
	const lastUsage = useMemo(() => context.messages.findLast((m) => m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted" && m.stopReason !== "pending" &&
		(context.since === undefined || (m.timestamp ?? 0) >= context.since) &&
		(m.usage?.input ?? 0) + (m.usage?.cacheRead ?? 0) + (m.usage?.cacheWrite ?? 0) + (m.usage?.output ?? 0) > 0)?.usage, [context]);
	const measuredInput = lastUsage ? (lastUsage.input ?? 0) + (lastUsage.cacheRead ?? 0) + (lastUsage.cacheWrite ?? 0) : null;

	const r = 5.5;
	const circumference = 2 * Math.PI * r;
	const reserved = Math.max(0, source?.breakdown?.autoCompactBuffer ?? 0);
	const rawUsed = measuredInput !== null ? measuredInput : known ? used : null;
	const anchor = rawUsed !== null ? (window_ > 0 ? Math.min(rawUsed, window_) : rawUsed) : null;
	const serverMsgChars = source?.breakdown?.messageCharacters;
	const effectiveChars = serverMsgChars ?? chars;
	const b = source?.breakdown?.characters;
	const charTotal =
		(b?.systemPrompt ?? 0)
		+ (b?.systemTools ?? 0)
		+ (b?.customTools ?? 0)
		+ (b?.memory ?? 0)
		+ (b?.skills ?? 0)
		+ (b?.compacted ?? 0)
		+ effectiveChars.user
		+ effectiveChars.agentText
		+ effectiveChars.agentThinking
		+ effectiveChars.agentToolCall
		+ effectiveChars.toolOutput;
	const isPostCompaction = hasCompactedBreakdown || context.since !== undefined;
	/**
	 * 压缩后、下一次模型响应返回真实 API usage 之前：真实 token 与 SDK 估算均为 null，
	 * 按当前保留内容与摘要总字符 / 4 近似估算。
	 */
	const estimatedFromChars = anchor === null && window_ > 0 && isPostCompaction && charTotal > 0 ? Math.min(window_, Math.ceil(charTotal / 4)) : null;
	const postCompactionPercent = estimatedFromChars !== null && window_ > 0 ? Math.max(0, Math.min(100, estimatedFromChars / window_ * 100)) : null;
	const ringPercent = postCompactionPercent ?? p;
	const usageLabel = postCompactionPercent !== null
		? `${fmtPercent(postCompactionPercent)} ${t.contextCompactedEstimated}`
		: percent === null && !recomputed
			? t.contextUnknown
			: `${fmtPercent(p)} ${label ?? t.contextEstimated}`;
	const displayPercent = postCompactionPercent !== null
		? postCompactionPercent
		: percent === null && !recomputed
			? null
			: p;
	const percentText = displayPercent === null ? "—" : `${Math.round(Math.max(0, Math.min(100, displayPercent)))}%`;
	const barAnchor = anchor ?? estimatedFromChars;

	return (
		<div className="relative">
			<button
				className={`icon-btn isx-ring-btn${showPercent ? " isx-ring-btn-percent" : ""}`}
				style={showPercent ? { width: "auto", height: 24, minWidth: 24, padding: "0 5px 0 3px", gap: 4 } : { width: 28, height: 28 }}
				title={usageLabel}
				aria-label={usageLabel}
				onMouseEnter={() => void loadContextInspectorModal()}
				onFocus={() => void loadContextInspectorModal()}
				onClick={() => setOpen((o) => !o)}
			>
				<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
					<circle cx="7" cy="7" r={r} fill="none" stroke="var(--dsw-border-l3)" strokeWidth="2" />
					<circle cx="7" cy="7" r={r} fill="none" stroke={ringPercent > 85 ? "var(--dsw-warn)" : "var(--dsw-label-primary)"} strokeWidth="2"
						strokeDasharray={`${circumference * Math.max(0, Math.min(100, ringPercent)) / 100} ${circumference}`} transform="rotate(-90 7 7)" strokeLinecap="round" />
				</svg>
				{showPercent && (
					<span
						className="isx-ring-percent"
						data-testid="context-meter-percent"
						aria-hidden="true"
						style={{ fontSize: 12, fontWeight: 500, lineHeight: 1, color: "var(--dsw-label-secondary)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
					>
						{percentText}
					</span>
				)}
			</button>
			{open && (
				<ContextInspectorModal
					open={open}
					initialCategory="all"
					messages={messages}
					model={model}
					sessionId={source?.sessionId}
					refreshKey={source?.breakdown}
					cold={cold}
					isPostCompaction={estimatedFromChars !== null}
					usedTokens={barAnchor}
					contextWindow={window_ > 0 ? window_ : null}
					reservedTokens={reserved}
					lastUsage={lastUsage}
					onContextWindowSaved={(value) => setApplied({ key: modelKey, from: propWindow, value })}
					onLoadFull={source?.loadFull}
					onClose={() => setOpen(false)}
				/>
			)}
		</div>
	);
});

async function postModels<T>(body: Record<string, unknown>): Promise<T> {
	const response = await fetch("/api/models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
	const payload = (await response.json().catch(() => null)) as { success?: boolean; data?: T; error?: string } | null;
	if (!response.ok || !payload?.success) throw new Error(payload?.error || `request failed (${response.status})`);
	return payload.data as T;
}

/**
 * 弹窗底部的上下文窗口：平时显示精确值，「修改」后填数字保存。
 * 不用滑块：模型的真实上限是 128000、200000 这类精确值，拖出来的近似值多一点上游就 400。
 * 内置目录有原值就并排给出、填大了提醒；改的是该模型的全局配置，这一点写在输入框下面。
 */
export function WindowEditor({
	model,
	value,
	onSaved,
	onEditingChange,
	className,
	layout = "block",
}: {
	model: { provider: string; id: string };
	value: number | null;
	onSaved: (value: number) => void;
	onEditingChange?: (editing: boolean) => void;
	className?: string;
	layout?: "block" | "header";
}) {
	const { t } = useI18n();
	const [editing, setEditing] = useState(false);
	const [text, setText] = useState("");
	/** undefined = 还在查（不显示上限提示，免得先闪一句「没有内置值」） */
	const [builtin, setBuiltin] = useState<number | null | undefined>(undefined);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const infoSeq = useRef(0);
	const parsed = parseCapacity(text);
	const target = parsed !== undefined && !Number.isNaN(parsed) ? parsed : null;
	const valid = target !== null;
	const over = target !== null && typeof builtin === "number" && target > builtin;
	const exact = (n: number) => n.toLocaleString("en-US");
	const formattedValue = typeof value === "number" && value > 0 ? exact(value) : "—";
	const compact = typeof value === "number" && value > 0 ? formatCapacity(value) : "";
	const headerValue = typeof value === "number" && value > 0
		? (/[KM]$/.test(compact) ? compact : exact(value))
		: "—";

	useEffect(() => {
		onEditingChange?.(editing);
	}, [editing, onEditingChange]);

	useEffect(() => () => {
		onEditingChange?.(false);
	}, [onEditingChange]);

	const begin = () => {
		const hasInitial = typeof value === "number" && value > 0;
		setEditing(true);
		setText(hasInitial ? formatCapacity(value) : "");
		setError(null);
		setBuiltin(undefined);
		const seq = ++infoSeq.current;
		void postModels<{ contextWindow?: number; builtin: number | null }>({ action: "contextWindowInfo", providerId: model.provider, modelId: model.id }).then(
			(info) => {
				if (seq !== infoSeq.current) return;
				setBuiltin(info.builtin);
				if (!hasInitial && typeof info.contextWindow === "number" && info.contextWindow > 0) {
					setText((prev) => (prev ? prev : formatCapacity(info.contextWindow!)));
				}
			},
			() => { if (seq === infoSeq.current) setBuiltin(null); },
		);
	};
	const cancel = () => {
		infoSeq.current += 1;
		setEditing(false);
	};
	const save = async () => {
		if (target === null || saving) return;
		setSaving(true);
		setError(null);
		try {
			const info = await postModels<{ contextWindow: number }>({ action: "setContextWindow", providerId: model.provider, modelId: model.id, contextWindow: target });
			onSaved(info.contextWindow);
			setEditing(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};

	if (!editing) {
		if (layout === "header") {
			const hasValue = typeof value === "number" && value > 0;
			return (
				<span className={`inline-flex flex-none items-center gap-2${className ? ` ${className}` : ""}`} style={{ fontSize: "var(--dsh-content-font-size-secondary)", color: "var(--dsw-label-tertiary)" }}>
					<span
						title={hasValue ? exact(value) : undefined}
						style={{ color: hasValue ? "var(--dsw-label-secondary)" : "var(--dsw-label-tertiary)", fontFamily: "var(--font-mono)" }}
					>
						{headerValue}
					</span>
					<button
						type="button"
						className="btn-outline"
						style={{ height: "max(22px, calc(22px + var(--dsh-content-font-delta)))", padding: "0 8px", fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))" }}
						onClick={begin}
					>
						{t.contextWindowEdit}
					</button>
				</span>
			);
		}
		return (
			<div className={`hairline-t mt-3 flex items-center justify-between gap-2 pt-3${className ? ` ${className}` : ""}`} style={{ color: "var(--dsw-label-tertiary)" }}>
				<span>{t.contextWindowLabel}</span>
				<span className="flex items-center gap-2">
					<span style={{ color: "var(--dsw-label-secondary)", fontFamily: "var(--font-mono)" }}>{formattedValue}</span>
					<button type="button" className="btn-outline" style={{ height: "max(22px, calc(22px + var(--dsh-content-font-delta)))", padding: "0 8px", fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))" }} onClick={begin}>{t.contextWindowEdit}</button>
				</span>
			</div>
		);
	}
	const editingClass = layout === "header"
		? `hairline-t order-last mt-2.5 basis-full pt-2.5${className ? ` ${className}` : ""}`
		: `hairline-t mt-3 pt-3${className ? ` ${className}` : ""}`;
	return (
		<div className={editingClass} style={{ color: "var(--dsw-label-tertiary)", ...(layout === "header" ? { fontSize: "var(--dsh-content-font-size-secondary)" } : {}) }}>
			{layout !== "header" && <div>{t.contextWindowLabel}</div>}
			<div className={layout === "header" ? "flex items-center gap-1.5" : "mt-1.5 flex items-center gap-1.5"}>
				<input
					autoFocus
					placeholder="200K / 1M"
					value={text}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing || e.keyCode === 229) return;
						if (e.key === "Enter") {
							e.preventDefault();
							void save();
						} else if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							e.nativeEvent.stopImmediatePropagation?.();
							cancel();
						}
					}}
					aria-label={t.contextWindowLabel}
					aria-invalid={!valid}
					spellCheck={false}
					className="min-w-0 flex-1 rounded-md px-2"
					style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", fontSize: "var(--dsh-ui-font-125)", fontFamily: "var(--font-mono)", color: "var(--dsw-label-primary)", background: "var(--dsw-hover)", border: `0.5px solid ${valid ? "var(--dsw-border-l2)" : "var(--dsw-danger)"}` }}
				/>
				<button type="button" className="btn-primary-white flex-none" style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)" }} disabled={!valid || saving} onClick={() => void save()}>
					{saving ? t.saving : t.save}
				</button>
				<button type="button" className="btn-outline flex-none" style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)" }} disabled={saving} onClick={cancel}>{t.cancel}</button>
			</div>
			{typeof builtin === "number" && (
				<div className="mt-1.5 flex items-center gap-1.5" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))" }}>
					<span>{t.contextWindowBuiltin.replace("{value}", exact(builtin))}</span>
					{target !== builtin && (
						<button type="button" className="underline" style={{ color: "var(--dsw-label-secondary)" }} onClick={() => setText(formatCapacity(builtin))}>{t.contextWindowUseBuiltin}</button>
					)}
				</div>
			)}
			{!valid ? (
				<div className="mt-1" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-danger)" }}>{t.contextWindowInvalid}</div>
			) : over ? (
				<div className="mt-1" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-warn)" }}>{t.contextWindowOverBuiltin}</div>
			) : null}
			{error && <div className="mt-1" role="alert" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-danger)" }}>{error}</div>}
		</div>
	);
}
