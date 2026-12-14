"use client";

import { safeLocalStorage } from "@/lib/browser-storage";

/**
 * 对话视图 —— 过程步骤。
 * 每个回合 = 用户消息 → 过程（叙述句是阶段标题，其下是带图标的步骤列表）→ 最终回答。
 * 进行中的思考 / 命令用闪光渐变的状态词；回合结束后过程折成一行活动统计
 * 「已查阅 N 项，已执行 N 命令，已修改 N 文件」（同 ZCode，零计数不显示），展开后各行保持原有时序、编辑保留 diff。
 */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import {
	IconAlertCircle14,
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronRight14,
	IconClockOutline16,
	IconCloseOutline14,
	IconCompactionOutline16,
	IconCopyOutline16,
	IconCubeOutline16,
	IconDatabaseOutline16,
	IconDataOutline16,
	IconEditOutline16,
	IconEditPencil14,
	IconFileOutline16,
	IconFileWrite14,
	IconGlobeOutline14,
	IconImageOutline16,
	IconInfoOutline16,
	IconRefreshOutline14,
	IconSearchOutline16,
	IconSkillOutline16,
	IconTerminalOutline16,
	IconThinkBrain14,
	IconWarningOutline16,
} from "@/components/icons";
import { DiffView, type DiffLine, parseUnifiedDiff } from "@/components/DiffView";
import { ErrorToast } from "@/components/ErrorToast";
import { languageForPath } from "@/lib/highlight";
import { parseExpandedSkill, promptTitleText } from "@/lib/chat/skill-expansion";
import { isCancelledTool } from "@/lib/chat/cancellation";
import { copyImage, copyText, type CopyableImage } from "@/lib/clipboard";
import { OutlineRail } from "@/components/OutlineRail";
import { PiMark } from "@/components/PiMark";
import { PreviewImage } from "@/components/PreviewImage";
import { ChatScrollContext, type ChatScroll } from "@/components/chat/chat-scroll";
import { MarkdownActionsProvider, type MarkdownActions } from "@/components/chat/markdown-actions";
import { WebSourcesPanel, WebSourcesTrigger } from "@/components/chat/web-sources";
import { ViewedImages } from "@/components/chat/viewed-images";
import { imageToolsFromMessages, toolImagePreviews } from "@/lib/chat/tool-images";
import { useChatReadingAnchor } from "@/components/chat/reading-anchor";
import { useI18n } from "@/i18n";
import { fmtDuration, fmtPercent, fmtThroughput, fmtTokens } from "@/lib/format";
import { fileIconSrc } from "@/lib/file-icons";
import type { ToolCardState } from "@/hooks/usePiWeb";
import type { ContextResource, TrajTokens, WebMessage, WebStats } from "@/lib/types";
import {
	extractWebQuery,
	formatWebUrlLabel,
	mergeWebSources,
	normalizeWebUrl,
	type WebSource,
} from "@/lib/web-search";
import {
	classifyModelError,
	cleanCommand,
	cleanErrorPreviewLines,
	compactDisplayPath,
	compactPathsInText,
	describeCommandIntent,
	displayToolName,
	firstSentence,
	langOfPath,
	previewSide,
	relativizePath,
	skillNameFromRead,
	splitLines,
	toolKind,
	trimNoiseTail,
	type ModelErrorKind,
	type ToolKind,
} from "@/lib/process-format";
import {
	buildProcessBlocks,
	collectToolWebData,
	countActivity,
	EMPTY_WEB_SOURCES,
	itemWebInfo,
	nestedNodes,
	type ActivityCounts,
	type ProcessBlock,
	type ProcessItem,
	type ProcessRun,
	type ToolNode,
} from "@/lib/process-phases";

type Dict = Record<string, string>;


/** dsh message-chrome formatRunDuration：整秒，分钟档秒数补零 */
function formatRunDuration(ms: number, t: Dict): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return minutes > 0
		? t.durationMinutes.replace("{minutes}", String(minutes)).replace("{seconds}", String(seconds).padStart(2, "0"))
		: t.durationSeconds.replace("{seconds}", String(seconds));
}

/** dsh message-chrome formatMessageClock 的月日精度版：恒显示 M月d日，跨年补年 */
function formatMessageClock(time: number, t: Dict): string {
	const d = new Date(time);
	const n = new Date();
	const clock = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	const md = d.getFullYear() === n.getFullYear()
		? t.clockMd.replace("{m}", String(d.getMonth() + 1)).replace("{d}", String(d.getDate()))
		: t.clockYmd.replace("{y}", String(d.getFullYear())).replace("{m}", String(d.getMonth() + 1)).replace("{d}", String(d.getDate()));
	return `${md} ${clock}`;
}

/**
 * Markdown 正文按需加载：react-markdown + remark-gfm + rehype-highlight（含 highlight.js
 * 常用语言集）实测占首屏 JS 的 472KB / 1272KB，而 Hero 页根本用不到。AppShell 会在空闲时
 * 预取这个分块，正常打开会话时已经就绪；万一还没加载完，这几毫秒里正文先留空，不阻塞其它内容。
 */
const Markdown = dynamic(() => import("@/components/MarkdownBlock").then((m) => m.MarkdownBlock), {
	ssr: false,
	loading: () => null,
});
const StreamingMarkdown = dynamic(() => import("@/components/MarkdownBlock").then((m) => m.StreamingMarkdownBlock), {
	ssr: false,
	loading: () => null,
});

/** dsh TurnTimePanel 的简化版：耗时胶囊常驻，点击弹层看本回合 token 用量 */
const useWindowLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type TurnUsage = TrajTokens & { cost?: { total?: number } };

function TurnMetaPill({ durationMs, usage, provider, model, t }: { durationMs?: number; usage?: TurnUsage; provider?: string; model?: string; t: Dict }) {
	const [open, setOpen] = useState(false);
	const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
	const ref = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const popRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!open) return;
		const onDown = (e: MouseEvent) => {
			const target = e.target as Node;
			if (!ref.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false);
		};
		const onKey = (e: globalThis.KeyboardEvent) => {
			if (e.key === "Escape") {
				setOpen(false);
				triggerRef.current?.focus();
			}
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	useWindowLayoutEffect(() => {
		if (!open) {
			setPos(null);
			return;
		}
		// 挂到 body 并按滚动区可见范围自动上下翻转，防止消息列表底部触发时被 .pw-chat-scroll 裁切
		const update = () => {
			const btn = triggerRef.current;
			if (!btn) return;
			const rect = btn.getBoundingClientRect();
			const scrollRect = btn.closest(".pw-chat-scroll")?.getBoundingClientRect();
			if (scrollRect && scrollRect.height > 0 && rect.height > 0 && (rect.bottom <= scrollRect.top || rect.top >= scrollRect.bottom)) {
				setOpen(false);
				return;
			}
			const popW = popRef.current?.offsetWidth || 384;
			const popH = popRef.current?.offsetHeight || 196;
			const boundTop = Math.max(8, scrollRect?.top ?? 8);
			const boundBottom = Math.min(window.innerHeight - 8, scrollRect?.bottom ?? window.innerHeight - 8);
			const spaceBelow = boundBottom - rect.bottom - 6;
			const spaceAbove = rect.top - boundTop - 6;
			const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
			const rawTop = openAbove ? rect.top - popH - 6 : rect.bottom + 6;
			const top = Math.max(8, Math.min(window.innerHeight - popH - 8, rawTop));
			const left = Math.max(8, Math.min(rect.left, window.innerWidth - popW - 8));
			setPos((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
		};
		update();
		window.addEventListener("resize", update);
		window.addEventListener("scroll", update, true);
		return () => {
			window.removeEventListener("resize", update);
			window.removeEventListener("scroll", update, true);
		};
	}, [open]);

	const uncachedInput = Math.max(0, (usage?.input ?? 0) + (usage?.cacheWrite ?? 0));
	const cacheRead = Math.max(0, usage?.cacheRead ?? 0);
	const outTokens = Math.max(0, usage?.output ?? 0);
	const billedInput = uncachedInput + cacheRead;
	const totalTokens = billedInput + outTokens;
	const hasUsage = usage != null && totalTokens > 0;
	const cacheReported = cacheRead > 0 || (usage?.cacheWrite ?? 0) > 0;
	const modelLabel = provider && model ? (model.startsWith(`${provider}/`) ? model : `${provider}/${model}`) : model || provider || "";
	const exactTokens = (n: number) => `${Math.round(n).toLocaleString("en-US")} tok`;
	if (durationMs === undefined && !hasUsage && !modelLabel) return null;
	const pillLabel = durationMs !== undefined
		? t.turnRanFor.replace("{duration}", formatRunDuration(durationMs, t))
		: hasUsage
			? exactTokens(totalTokens)
			: modelLabel;
	return (
		<div ref={ref} className="relative">
			<button
				ref={triggerRef}
				type="button"
				className="flex items-center gap-1 rounded-full px-2"
				style={{ height: 22, fontSize: "var(--piweb-chat-font-xs)", color: "var(--dsw-label-caption)", fontVariantNumeric: "tabular-nums" }}
				title={t.turnUsageTitle}
				aria-haspopup="dialog"
				aria-expanded={open}
				onClick={() => setOpen((o) => !o)}
			>
				{durationMs !== undefined ? (
					<IconClockOutline16 size={13} style={{ flex: "none" }} />
				) : (
					<IconDatabaseOutline16 size={13} style={{ flex: "none" }} />
				)}
				<span style={{ whiteSpace: "nowrap" }}>{pillLabel}</span>
			</button>
			{open && typeof document !== "undefined" && createPortal(
				<div
					ref={popRef}
					className="popover pw-turn-usage-popover fixed z-[60] w-96 max-w-[calc(100vw-24px)]"
					style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999, opacity: 0 }}
					role="dialog"
					aria-label={t.turnUsageTitle}
				>
					<div className="flex flex-col" style={{ fontSize: "var(--piweb-chat-font-s)", color: "var(--dsw-label-primary)", fontVariantNumeric: "tabular-nums" }}>
						<div className="pw-turn-usage-head flex items-center justify-between gap-4 px-4 py-3" style={{ color: "var(--dsw-label-primary)" }}>
							<span className="flex items-center gap-2 font-semibold">
								<IconDatabaseOutline16 size={15} style={{ flex: "none", color: "var(--dsw-label-tertiary)" }} />
								<span>{t.turnUsageHeading}</span>
							</span>
							{hasUsage && <span className="font-semibold whitespace-nowrap">{exactTokens(totalTokens)}</span>}
						</div>
						<div className="flex flex-col gap-2.5 px-4 py-3.5" style={{ color: "var(--dsw-label-secondary)" }}>
							{modelLabel && (
								<div className="flex items-center justify-between gap-4">
									<span className="flex-none" style={{ color: "var(--dsw-label-tertiary)" }}>{t.turnProviderModel}</span>
									<span className="min-w-0 truncate text-right" title={modelLabel}>{modelLabel}</span>
								</div>
							)}
							{hasUsage ? (
								<>
									{cacheReported && billedInput > 0 && (
										<div className="flex items-center justify-between gap-4">
											<span style={{ color: "var(--dsw-label-tertiary)" }}>{t.cacheHits}</span>
											<span className="whitespace-nowrap">{fmtPercent((cacheRead / billedInput) * 100)}</span>
										</div>
									)}
									<div className="flex items-center justify-between gap-4">
										<span style={{ color: "var(--dsw-label-tertiary)" }}>{t.turnUncachedInput}</span>
										<span className="whitespace-nowrap">{exactTokens(uncachedInput)}</span>
									</div>
									{cacheReported && (
										<div className="flex items-center justify-between gap-4">
											<span style={{ color: "var(--dsw-label-tertiary)" }}>{t.turnCacheRead}</span>
											<span className="whitespace-nowrap">{exactTokens(cacheRead)}</span>
										</div>
									)}
									<div className="flex items-center justify-between gap-4">
										<span style={{ color: "var(--dsw-label-tertiary)" }}>{t.outputTokens}</span>
										<span className="whitespace-nowrap">{exactTokens(outTokens)}</span>
									</div>
								</>
							) : durationMs !== undefined ? (
								<div className="flex items-center justify-between gap-4">
									<span style={{ color: "var(--dsw-label-tertiary)" }}>{t.duration}</span>
									<span className="whitespace-nowrap">{formatRunDuration(durationMs, t)}</span>
								</div>
							) : null}
						</div>
					</div>
				</div>,
				document.body,
			)}
		</div>
	);
}

function MessageActions({
	text,
	image,
	onFork,
	onEdit,
	durationMs,
	usage,
	provider,
	model,
	time,
	clockStart = false,
}: {
	text: string;
	/** 纯图片消息没有文字可复制时，点复制按钮改为把图片写入剪贴板 */
	image?: CopyableImage;
	onFork?: () => void | Promise<unknown>;
	/** 用户消息：原地编辑后重新发送（模型从这条消息重新回答） */
	onEdit?: () => void;
	/** 回合墙钟耗时（最终回答时间戳 − 回合首条用户消息时间戳），dsh runMs 的对应物 */
	durationMs?: number;
	usage?: TurnUsage;
	provider?: string;
	model?: string;
	/** 消息时间戳，驱动时钟；undefined 时不显示时钟 */
	time?: number;
	/** 用户消息时钟在图标左侧（dsh clock=start），助手在行尾（clock=end） */
	clockStart?: boolean;
}) {
	const [copied, setCopied] = useState(false);
	const [copyFailed, setCopyFailed] = useState(false);
	const [forking, setForking] = useState(false);
	const { t } = useI18n();
	const hasCopyText = text.trim().length > 0;
	const canCopy = hasCopyText || Boolean(image);
	const hasMeta = durationMs !== undefined || Boolean(usage) || Boolean(provider) || Boolean(model);
	const clock = time === undefined ? null : (
		<span className={`msg-clock ${clockStart ? "msg-clock-start" : ""}`} style={{ whiteSpace: "nowrap" }} suppressHydrationWarning>
			{formatMessageClock(time, t)}
		</span>
	);
	if (!canCopy && !onEdit && !onFork && !hasMeta && !clock) return null;
	return (
		<div className="msg-actions">
			{clockStart && clock}
			{canCopy && (
				<button
					className="icon-btn"
					title={copyFailed ? t.copyFailed : t.copy}
					aria-label={t.copy}
					onClick={() => {
						const action = hasCopyText ? copyText(text) : copyImage(image!);
						void action.then((ok) => {
							setCopied(ok);
							setCopyFailed(!ok);
							setTimeout(() => { setCopied(false); setCopyFailed(false); }, 1200);
						});
					}}
				>
					{copied ? <IconCheckOutline14 size={14} /> : <IconCopyOutline16 size={14} />}
				</button>
			)}
			{copyFailed && <span role="alert" style={{ fontSize: 11, color: "var(--dsw-danger)" }}>{t.copyFailed}</span>}
			{onEdit && (
				<button className="icon-btn" title={t.editMessage} aria-label={t.editMessage} onClick={onEdit}>
					<IconEditOutline16 size={14} />
				</button>
			)}
			{onFork && (
				<button
					className="icon-btn"
					title={t.forkSession}
					aria-label={t.forkSession}
					disabled={forking}
					style={{ opacity: forking ? 0.6 : undefined }}
					onClick={() => {
						if (forking) return;
						// 分支要等服务端建新会话再切换，进行中旋转反馈并防重复点击
						setForking(true);
						void Promise.resolve(onFork()).finally(() => setForking(false));
					}}
				>
					<span className={forking ? "piweb-spin" : undefined} style={{ display: "inline-flex" }}>
						<IconBranchOutline16 size={14} />
					</span>
				</button>
			)}
			{hasMeta && <TurnMetaPill durationMs={durationMs} usage={usage} provider={provider} model={model} t={t} />}
			{!clockStart && clock}
		</div>
	);
}

// ---------- 过程步骤（Pi 版）----------
// 叙述句是阶段标题（基线对齐，主色），其下是带图标的步骤列表（Grok 的图标步骤 + Codex 的一行一命令）；
// 进行中的思考 / 命令用闪光渐变的英文状态词；回合结束后每个阶段下的思考与命令折成一行
// 「思考了 1m 12s，运行了 6 条命令」（Claude Code 的折叠摘要），编辑文件保留 diff；末尾 π 记号做工作指示。没有连线。

/** 命令输出默认露出的行数 */
const PREVIEW_LINES = 3;

/** 每秒刷新一次的已用时长（仅在 active 时计时） */
function useElapsed(startedAt: number | undefined, active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [active]);
	return startedAt ? Math.max(0, now - startedAt) : 0;
}

/** 58s / 6m 8s / 2h 2m 3s */
function fmtSpan(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ${s % 60}s`;
	return `${Math.floor(m / 60)}h ${m % 60}m ${s % 60}s`;
}

type StepTone = "dim" | "live" | "fail" | "warn";
type StepBadgeTone = "think" | "inspect" | "exec" | "mutate" | "accent" | "warn" | "fail" | "work" | "neutral";
type StepKind = ToolKind | "image" | "web_search" | "web_fetch" | "think" | "summary" | "context" | "error" | "abort" | "retry" | "work" | "skill" | "custom";

function stepBadgeTone(kind: StepKind, tone: StepTone): StepBadgeTone {
	if (tone === "fail") return "fail";
	if (tone === "warn") return "warn";
	switch (kind) {
		case "think":
		case "summary":
			return "think";
		case "read":
		case "search":
		case "image":
		case "web_search":
		case "web_fetch":
		case "context":
			return "inspect";
		case "write":
			return "mutate";
		case "skill":
		case "custom":
			return "accent";
		case "cmd":
			return "exec";
		case "work":
			return "work";
		default:
			return "neutral";
	}
}

function KindIcon({ kind }: { kind: StepKind }) {
	const p = { size: 13, style: { flex: "none" as const } };
	switch (kind) {
		case "cmd":
			return <IconTerminalOutline16 {...p} />;
		case "read":
		case "search":
			return <IconSearchOutline16 {...p} />;
		case "image":
			return <IconImageOutline16 {...p} />;
		case "web_search":
		case "web_fetch":
			return <IconGlobeOutline14 {...p} />;
		case "write":
			return <IconEditPencil14 {...p} />;
		case "think":
		case "summary":
			return <IconThinkBrain14 {...p} />;
		case "context":
			return <IconFileOutline16 {...p} />;
		case "error":
			return <IconWarningOutline16 {...p} />;
		case "abort":
			return <IconCloseOutline14 {...p} />;
		case "retry":
			return <IconRefreshOutline14 {...p} />;
		case "work":
			return <span className="pw-pi" aria-hidden="true"><PiMark size={14} /></span>;
		case "skill":
			return <IconSkillOutline16 size={13} style={{ flex: "none" }} />;
		default:
			return <IconDataOutline16 {...p} />;
	}
}

function Step({ kind, tone = "dim", badgeTone, icon, live, hideIcon, className, children }: { kind: StepKind; tone?: StepTone; badgeTone?: StepBadgeTone; icon?: ReactNode; live?: boolean; hideIcon?: boolean; className?: string; children: ReactNode }) {
	const resolvedBadge = tone === "fail" ? "fail" : tone === "warn" ? "warn" : badgeTone ?? stepBadgeTone(kind, tone);
	return (
		<div className={className ? `pw-step ${className}` : "pw-step"} data-kind={kind} data-tone={tone} data-live={live || undefined}>
			{!hideIcon && (
				<span className="pw-icon" data-badge={resolvedBadge} aria-hidden>
					{tone === "fail" ? <IconAlertCircle14 size={13} style={{ flex: "none" }} /> : (icon ?? <KindIcon kind={kind} />)}
				</span>
			)}
			<div className="pw-body">{children}</div>
		</div>
	);
}

// ---------- 工具步骤 ----------

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** 工具参数摘要：命令去掉 cd 工作区前缀与分隔用的 echo、路径相对于工作区 */
function toolSummary(name: string, args: unknown, cwd?: string): { text: string; scriptLines: number } {
	const a = (args ?? {}) as Record<string, unknown>;
	const n = name.toLowerCase();
	const kind = toolKind(name);
	const rel = (v: unknown) => {
		const s = str(v);
		return s ? relativizePath(s, cwd) : "";
	};
	if (kind === "cmd") {
		const c = cleanCommand(str(a.command) ?? str(a.cmd) ?? str(a.script) ?? "", cwd);
		return { text: c.text, scriptLines: c.lines };
	}
	// pattern 与搜索范围用「 · 」分隔：SplitArgText 只按它切段，连成一片会被当成一条路径拆错
	if (n === "grep" || n === "glob" || n === "find") return { text: [str(a.pattern), rel(a.path)].filter(Boolean).join(" · "), scriptLines: 0 };
	if (kind === "read" || kind === "write" || n === "ls") return { text: rel(a.path ?? a.file_path), scriptLines: 0 };
	const first = Object.values(a).find((v) => typeof v === "string") as string | undefined;
	return { text: (first ?? "").replace(/\s+/g, " ").slice(0, 160), scriptLines: 0 };
}

type Preview = { head?: string; lines: string[]; hidden: number; side?: "head" | "tail" };

/** ⎿ 结果预览：查看类命令看开头、构建测试类看结尾，搜索给条数，读取给行数 */
function toolPreview(kind: ToolKind, state: ToolCardState, t: Dict, cwd?: string): Preview {
	const running = state.state === "running";
	const raw = (state.result ?? state.partialResult ?? "").replace(/\r/g, "");
	const exitMatch = raw.match(/Command exited with code (\d+)/);
	const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
	const body = splitLines(raw).filter((l) => !/^Command exited with code \d+/.test(l));
	const count = (k: string, v: number) => t[k].replace("{n}", String(v));
	const rel = (lines: string[]) => lines.map((l) => compactPathsInText(l, cwd));
	const tailBody = trimNoiseTail(body);
	const tail = (n: number): Preview => ({ lines: rel(tailBody.slice(-n)), hidden: Math.max(0, body.length - Math.min(n, tailBody.length)), side: "tail" });
	const head = (n: number): Preview => ({ lines: rel(body.slice(0, n)), hidden: Math.max(0, body.length - n), side: "head" });
	const none: Preview = { lines: [], hidden: 0 };
	const a = state.args as Record<string, unknown> | undefined;
	const command = kind === "cmd" ? (str(a?.command) ?? str(a?.cmd) ?? str(a?.script) ?? "") : "";
	const byCmd = (n: number) => (previewSide(cleanCommand(command, cwd).text) === "head" ? head(n) : tail(n));
	if (running) return kind === "cmd" && body.length ? tail(PREVIEW_LINES) : none;
	if (isCancelledTool(state.name, state.isError, raw)) {
		const cleaned = cleanErrorPreviewLines(kind === "cmd" ? trimNoiseTail(body) : body, cwd);
		const shown = kind === "cmd" ? cleaned.slice(-2) : cleaned.slice(0, 2);
		return { head: t.turnAborted, lines: shown, hidden: Math.max(0, cleaned.length - shown.length), side: kind === "cmd" ? "tail" : "head" };
	}
	if (state.isError) {
		const h = exitCode !== undefined && exitCode !== 0 ? `${t.toolFailed} · ${t.toolExit.replace("{code}", String(exitCode))}` : t.toolFailed;
		const cleaned = cleanErrorPreviewLines(kind === "cmd" ? trimNoiseTail(body) : body, cwd);
		const shown = kind === "cmd" ? cleaned.slice(-2) : cleaned.slice(0, 2);
		return { head: h, lines: shown, hidden: Math.max(0, cleaned.length - shown.length), side: kind === "cmd" ? "tail" : "head" };
	}
	switch (kind) {
		case "read": {
			const lang = langOfPath(str(a?.path ?? a?.file_path) ?? "");
			return { head: body.length ? `${count("resultRead", body.length)}${lang ? ` · ${lang}` : ""}` : t.toolNoOutput, lines: [], hidden: 0 };
		}
		case "search":
			return body.length ? { head: count("resultFound", body.length), ...head(PREVIEW_LINES) } : { head: t.toolNoOutput, lines: [], hidden: 0 };
		case "cmd": {
			const h = exitCode !== undefined && exitCode !== 0 ? t.toolExit.replace("{code}", String(exitCode)) : undefined;
			if (!body.length) return { head: h ?? t.toolNoOutput, lines: [], hidden: 0 };
			return { head: h, ...byCmd(PREVIEW_LINES) };
		}
		case "write":
			return none;
		default:
			return body.length ? head(2) : { head: t.toolNoOutput, lines: [], hidden: 0 };
	}
}

function stepVerb(t: Dict, kind: ToolKind, name: string): string {
	const n = name.toLowerCase();
	if (kind === "cmd") return t.stepRan;
	if (kind === "read") return t.stepRead;
	if (kind === "search") return t.stepSearched;
	if (kind === "write") return n === "write" ? t.stepWrote : t.stepEdited;
	return displayToolName(name);
}

function SplitArgText({ value, splitPath }: { value: string; splitPath?: boolean }) {
	if (value.includes(" · ")) {
		const parts = value.split(" · ");
		return (
			<>
				{parts.map((part, idx) => (
					<span key={idx}>
						{idx > 0 && <span className="pw-arg-sep"> · </span>}
						<SplitArgText value={part} splitPath={splitPath || part.includes("/")} />
					</span>
				))}
			</>
		);
	}
	if (splitPath) {
		const trimmed = value.endsWith("/") && value.length > 1 ? value.slice(0, -1) : value;
		const slash = trimmed.lastIndexOf("/");
		if (slash >= 0) {
			const dir = value.slice(0, slash + 1);
			const leaf = value.slice(slash + 1);
			if (leaf) {
				return (
					<>
						<span className="pw-arg-dir">{dir}</span>
						<span className="pw-arg-leaf">{leaf}</span>
					</>
				);
			}
		}
	}
	return <>{value}</>;
}

const ToolStep = memo(function ToolStep({
	id,
	name,
	args,
	state,
	cwd,
	nested,
	badge,
	onInspectTool,
	onOpenFile,
}: {
	id: string;
	name: string;
	args: unknown;
	state?: ToolCardState;
	cwd?: string;
	/** 这次调用自己发起的嵌套调用（见 ToolNode） */
	nested?: ToolNode[];
	/** 行内小标签：区分「用户用 ! 跑的命令」和模型的工具调用 */
	badge?: string;
	onInspectTool?: (toolCallId: string) => void;
	onOpenFile?: (path: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const [sourcesOpen, setSourcesOpen] = useState(false);
	const { t } = useI18n();
	const tt = t as unknown as Dict;
	const kind = toolKind(name);
	const running = !state || state.state === "running";
	const elapsed = useElapsed(state?.startedAt, running);
	const output = state?.result ?? state?.partialResult ?? "";
	const webInfo = useMemo(() => collectToolWebData(name, args, state, nested), [args, name, nested, state]);
	const webRole = webInfo.role;
	const readSkillName = useMemo(() => (webRole ? null : skillNameFromRead(name, args)), [args, name, webRole]);
	const stepKind: StepKind = webRole === "search" ? "web_search" : webRole === "fetch" ? "web_fetch" : readSkillName ? "skill" : kind;
	const webQuery = useMemo(() => (webRole ? extractWebQuery(name, args, webRole) : ""), [args, name, webRole]);
	const webTargetHref = useMemo(() => (webRole === "fetch" && webQuery ? normalizeWebUrl(webQuery) : null), [webQuery, webRole]);
	const webSources = webInfo.sources;
	const isWriteTool = name.toLowerCase() === "write";
	const diff = useMemo(() => {
		// 失败的编辑同样渲染 diff：出错信息单独展示，不因为失败就把红绿藏掉
		if (kind !== "write" || !state || state.state !== "done") return null;
		const parsed = parseUnifiedDiff(state.patch || output);
		if (parsed) return parsed;
		// pi 的 write 工具不带 patch：新文件按新增行展示（全绿 +），与 edit 的 diff 口径一致
		if (isWriteTool) {
			const content = str((args as { content?: unknown } | undefined)?.content);
			if (content) return content.replace(/\r/g, "").replace(/\n$/, "").split("\n").map((text, i): DiffLine => ({ kind: "add", new: i + 1, text }));
		}
		return null;
	}, [args, isWriteTool, kind, output, state]);
	const cancelled = Boolean(state && isCancelledTool(state.name, state.isError, output));
	const failed = Boolean(state?.isError) && !cancelled && !running;
	const summary = toolSummary(name, args, cwd);
	// 标题 JSON：先截断超长字符串值再序列化——write 的 content 几 MB，直接 stringify
	// 每次渲染白算一遍再扔掉 99.9%；截后仍保 2000 字符上限的展示语义不变
	const argsTitle = useMemo(() => {
		const clip = (value: unknown): unknown =>
			typeof value === "string" && value.length > 600 ? `${value.slice(0, 600)}…` : value;
		try {
			const shallow = args && typeof args === "object" && !Array.isArray(args)
				? Object.fromEntries(Object.entries(args as Record<string, unknown>).map(([k, v]) => [k, clip(v)]))
				: args;
			return JSON.stringify(shallow, null, 2).slice(0, 2000);
		} catch {
			return summary.text;
		}
	}, [args, summary.text]);
	const argPath = (() => {
		if (kind !== "read" && kind !== "write") return "";
		const a = args as { path?: unknown; file_path?: unknown } | undefined;
		return str(a?.path ?? a?.file_path) ?? "";
	})();
	const fullCommand = kind === "cmd" ? (str((args as Record<string, unknown>)?.command) ?? str((args as Record<string, unknown>)?.cmd) ?? str((args as Record<string, unknown>)?.script) ?? "") : "";
	const displayCmd = kind === "cmd" && summary.text ? compactPathsInText(summary.text, cwd) : "";
	const cmdIntent = kind === "cmd" && !running ? describeCommandIntent(fullCommand || summary.text, cwd) : null;
	const isGitCmd = cmdIntent?.category === "git_inspect" || cmdIntent?.category === "git_write";
	const toolDurationMs = !running && state?.startedAt && state?.endedAt && state.endedAt >= state.startedAt ? state.endedAt - state.startedAt : 0;
	const stepIconNode = kind === "write"
		? (isWriteTool ? <IconFileWrite14 size={13} style={{ flex: "none" }} /> : <IconEditPencil14 size={13} style={{ flex: "none" }} />)
		: isGitCmd
			? <IconBranchOutline16 size={13} style={{ flex: "none" }} />
			: undefined;
	// 标题行已经完整展示短单行命令时，展开抽屉不再重复打印一遍命令行；多行脚本、被路径压缩或可能被省略号截断的长命令保留完整 cmdline
	const showCmdlineInOutput = Boolean(
		fullCommand && (summary.scriptLines > 1 || fullCommand.trim() !== displayCmd.trim() || fullCommand.length > 64),
	);
	const formattedOutput = output
		? output.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "").replace(/\n{3,}/g, "\n\n")
		: "";
	const hasDiff = Boolean(diff && diff.length);
	const hasOutput = Boolean(output || state?.encodingLoss);
	const preview = state ? toolPreview(kind, state, tt, cwd) : { lines: [], hidden: 0 };
	const redundantSingleLineError =
		failed &&
		!fullCommand &&
		!state?.encodingLoss &&
		preview.hidden === 0 &&
		preview.lines.length > 0 &&
		splitLines(output ?? "").length <= 2;
	const canExpand = hasOutput && !hasDiff && !running && !redundantSingleLineError;
	const inlineStatusHead = failed || cancelled ? preview.head : undefined;
	// Completed tools share a neutral summary; extensions own their specialized UI.
	const showPreview = running
		? Boolean(preview.head) || preview.lines.length > 0
		: (failed || cancelled) && !open && (preview.lines.length > 0 || preview.hidden > 0);
	const lineInteractive = hasDiff || canExpand;
	// 失败且有 diff 时，出错信息要完整可见（此时 diff 占用了展开位）
	const showFullOutput = hasOutput && (open && canExpand || (failed && hasDiff));
	// 折叠时只留标题行：diff 正文整块不渲染（原来固定露出前 12 行，手机上十几次编辑
	// 会把整段对话淹没）。标题里已经有「+N −M」，点标题行展开看全文。
	const diffLines = hasDiff && diff ? (open ? diff : null) : null;
	const diffCounts = hasDiff && diff
		? isWriteTool && !state?.patch
			? { add: diff.length, del: 0 }
			: { add: diff.filter((l) => l.kind === "add").length, del: diff.filter((l) => l.kind === "del").length }
		: null;
	const diffStat = diffCounts && (diffCounts.add > 0 || diffCounts.del > 0) ? (
		<>
			{diffCounts.add > 0 && <span className="pw-add">+{diffCounts.add}</span>}
			{diffCounts.del > 0 && <span className="pw-del">−{diffCounts.del}</span>}
		</>
	) : null;
	const toggle = () => setOpen((o) => !o);
	const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			toggle();
		}
	};
	const splitInteractiveLine = webRole !== null || webSources.length > 0;
	const actionButtons = (
		<>
			{summary.scriptLines > 1 && <span className="pw-meta pw-cmd-lines">· {summary.scriptLines}L</span>}
			{running && <span className="pw-meta">{fmtSpan(elapsed)}</span>}
			{!running && toolDurationMs >= 1000 && <span className="pw-meta">{fmtSpan(toolDurationMs)}</span>}
			{onOpenFile && argPath && (
				<button
					type="button"
					className="icon-btn pw-touch-reveal opacity-0 group-hover/tool:opacity-100 focus-visible:opacity-100"
					style={{ width: 22, height: 22, flex: "none" }}
					title={t.fileOpenEditor}
					aria-label={t.fileOpenEditor}
					onClick={(e) => {
						e.stopPropagation();
						onOpenFile(argPath);
					}}
				>
					<IconFileOutline16 size={13} />
				</button>
			)}
			{onInspectTool && (
				<button
					type="button"
					className="icon-btn pw-touch-reveal opacity-0 group-hover/tool:opacity-100 focus-visible:opacity-100"
					style={{ width: 22, height: 22, flex: "none" }}
					title={t.viewInTrajectory}
					aria-label={t.viewInTrajectory}
					onClick={(e) => {
						e.stopPropagation();
						onInspectTool(id);
					}}
				>
					<IconDataOutline16 size={13} />
				</button>
			)}
		</>
	);
	const rawChevron = lineInteractive ? (
		<span
			className="pw-meta pw-touch-reveal opacity-0 group-hover/tool:opacity-100"
			aria-hidden
			style={{ display: "inline-flex", transform: open ? "rotate(90deg)" : undefined, transition: "transform var(--ds-duration-fast)", opacity: open ? 1 : undefined }}
		>
			<IconChevronRight14 size={11} />
		</span>
	) : null;
	const webVerbNode = running ? (
		<span className="pw-shimmer">{webRole === "fetch" ? t.stepWebFetching : t.stepWebSearching}</span>
	) : (
		<span className="pw-verb" data-failed={failed || undefined}>{webRole === "fetch" ? t.stepWebFetched : t.stepWebSearched}</span>
	);
	// 文件行只放文件类型图标和文件名（同 ZCode）：父目录不占行宽，完整路径放在悬停提示里
	const fileName = (kind === "read" || kind === "write") && summary.text ? ((argPath || summary.text).split(/[\\/]/).pop() ?? "") : "";
	const fileChip = fileName ? (
		<span className="pw-arg pw-arg-file" title={argPath || summary.text}>
			{/* eslint-disable-next-line @next/next/no-img-element -- 静态 SVG 文件图标，同 FileViewer */}
			<img className="pw-file-icon" src={fileIconSrc(fileName)} alt="" draggable={false} />
			<span className="pw-file-name">{fileName}</span>
		</span>
	) : null;
	const regularSummaryNode = readSkillName ? (
		<>
			{running ? <span className="pw-shimmer">{t.stepRunning}</span> : failed ? <span className="pw-verb" data-failed>{stepVerb(tt, kind, name)}</span> : null}
			{badge && <span className="pw-badge">{badge}</span>}
			<span className="pw-badge">skill</span>
			<span className="pw-skill-name" title={summary.text || argPath || argsTitle}>{readSkillName}</span>
		</>
	) : kind === "cmd" ? (
		<>
			{running ? (
				<span className="pw-shimmer">{t.stepRunning}</span>
			) : (
				<span className="pw-verb" data-tone={failed || cancelled ? undefined : "exec"} data-failed={failed || undefined}>
					{isGitCmd ? "Git" : stepVerb(tt, kind, name)}
				</span>
			)}
			{badge && <span className="pw-badge">{badge}</span>}
			{displayCmd ? (
				<span className="pw-arg pw-arg-cmd" data-failed={failed || undefined} title={summary.text || argsTitle}>
					{displayCmd}
				</span>
			) : (
				<span className="pw-arg" style={{ color: "var(--dsw-label-caption)" }}>{displayToolName(name)}</span>
			)}
		</>
	) : (
		<>
			{running ? (
				<span className="pw-shimmer">{t.stepRunning}</span>
			) : (
				<span className="pw-verb" data-tone={failed || cancelled ? undefined : stepBadgeTone(kind, "dim")} data-failed={failed || undefined}>
					{stepVerb(tt, kind, name)}
				</span>
			)}
				{badge && <span className="pw-badge">{badge}</span>}
				{fileChip ?? (summary.text ? (
					<span className={kind === "search" ? "pw-arg pw-arg-search" : "pw-arg"} title={summary.text || argsTitle}>
						{kind === "search" ? (
							<SplitArgText
								value={name.toLowerCase() === "ls" ? compactDisplayPath(argPath || summary.text, cwd) : compactPathsInText(summary.text, cwd)}
								splitPath
							/>
						) : (
							summary.text
						)}
					</span>
				) : (
					<span className="pw-arg" style={{ color: "var(--dsw-label-caption)" }}>{displayToolName(name)}</span>
				))}
			</>
		);
	const renderMainSlot = (content: ReactNode) =>
		canExpand ? (
			<button
				type="button"
				className="pw-line-main"
				aria-expanded={open}
				title={open ? t.collapseOutput : t.expandOutput}
				onClick={toggle}
			>
				{content}
			</button>
		) : (
			<span className="pw-line-main">{content}</span>
		);
	const webSearchBody = (
		<>
			{webVerbNode}
			{badge && <span className="pw-badge">{badge}</span>}
			{webQuery ? (
				<>
					<span className="pw-web-for">{t.stepWebFor}</span>
					<span className="pw-arg pw-arg-web" title={webQuery}>{`“${webQuery}”`}</span>
				</>
			) : summary.text ? (
				<span className="pw-arg pw-arg-web" title={argsTitle}>{summary.text}</span>
			) : (
				<span className="pw-arg" style={{ color: "var(--dsw-label-caption)" }}>{displayToolName(name)}</span>
			)}
		</>
	);
	const imagePreviews = toolImagePreviews(id, args, state);
	if (kind === "read" && !readSkillName && imagePreviews.length) {
		return (
			<Step kind="image">
				<ViewedImages images={imagePreviews} cwd={cwd} onOpenFile={onOpenFile} />
				{nested && nested.length > 0 && (
					<div className="pw-nested">
						{nested.map((node) => <ToolStep key={node.id} id={node.id} name={node.state.name} args={node.state.args} state={node.state} cwd={cwd} nested={node.children} onOpenFile={onOpenFile} />)}
					</div>
				)}
			</Step>
		);
	}
	return (
		<Step kind={stepKind} tone={running ? "live" : failed ? "fail" : "dim"} icon={stepIconNode} live={running} className="group/tool">
			{splitInteractiveLine ? (
				<div className={lineInteractive ? "pw-line pw-line-interactive" : "pw-line"}>
					{webRole === "search" ? (
						renderMainSlot(webSearchBody)
					) : webRole === "fetch" ? (
						<>
							{renderMainSlot(
								<>
									{webVerbNode}
									{badge && <span className="pw-badge">{badge}</span>}
								</>,
							)}
							{webTargetHref ? (
								<a
									href={webTargetHref}
									target="_blank"
									rel="noopener noreferrer"
									className="pw-arg pw-arg-web-link"
									title={webTargetHref}
								>
									{formatWebUrlLabel(webTargetHref)}
								</a>
							) : summary.text ? (
								<span className="pw-arg" title={argsTitle}>{summary.text}</span>
							) : (
								<span className="pw-arg" style={{ color: "var(--dsw-label-caption)" }}>{displayToolName(name)}</span>
							)}
						</>
					) : (
						renderMainSlot(regularSummaryNode)
					)}
					{webSources.length > 0 && (
						<WebSourcesTrigger
							sources={webSources}
							expanded={sourcesOpen}
							onToggle={() => setSourcesOpen((v) => !v)}
						/>
					)}
					{diffStat && <span className="pw-phase-diff">{diffStat}</span>}
					{inlineStatusHead && <span className="pw-meta pw-status-head" data-failed={failed || undefined}>{inlineStatusHead}</span>}
					{webSources.length === 0 && rawChevron}
					{actionButtons}
				</div>
			) : (
				<div
					className={lineInteractive ? "pw-line pw-line-interactive" : "pw-line"}
					role={lineInteractive ? "button" : undefined}
					tabIndex={lineInteractive ? 0 : undefined}
					aria-expanded={lineInteractive ? open : undefined}
					style={lineInteractive ? { cursor: "pointer" } : undefined}
					title={lineInteractive ? (open ? t.collapseOutput : hasDiff ? t.expandDiff : t.expandOutput) : undefined}
					onClick={lineInteractive ? toggle : undefined}
					onKeyDown={lineInteractive ? onKey : undefined}
				>
					{regularSummaryNode}
					{diffStat && <span className="pw-phase-diff">{diffStat}</span>}
					{inlineStatusHead && <span className="pw-meta pw-status-head" data-failed={failed || undefined}>{inlineStatusHead}</span>}
					{rawChevron}
					{actionButtons}
				</div>
			)}
			{sourcesOpen && webSources.length > 0 && (
				<WebSourcesPanel
					sources={webSources}
					rawToggle={canExpand ? { open, onToggle: toggle } : undefined}
				/>
			)}
			{showPreview && (
				<div
					className="pw-result"
					data-failed={failed || undefined}
					role={canExpand ? "button" : undefined}
					tabIndex={canExpand ? 0 : undefined}
					onClick={canExpand ? toggle : undefined}
					onKeyDown={canExpand ? onKey : undefined}
					title={canExpand ? (open ? t.collapseOutput : t.expandOutput) : undefined}
				>
					<span className="pw-lines">
						{!inlineStatusHead && preview.head && <div className="pw-head">{preview.head}</div>}
						{!open && preview.side === "tail" && preview.hidden > 0 && <div className="pw-more">… {t.moreLines.replace("{n}", String(preview.hidden))}</div>}
						{!open && preview.lines.map((l, i) => <div key={i}>{l}</div>)}
						{!open && preview.side !== "tail" && preview.hidden > 0 && <div className="pw-more">… {t.moreLines.replace("{n}", String(preview.hidden))}</div>}
						{open && canExpand && <div className="pw-more">{t.collapseOutput}</div>}
					</span>
				</div>
			)}
			{diffLines && diffLines.length > 0 && (
				<div className="pw-diff">
					<DiffView lines={diffLines} language={languageForPath(argPath)} />
					<button type="button" className="pw-more" onClick={() => setOpen(false)}>
						{t.collapseOutput}
					</button>
				</div>
			)}
			{showFullOutput && (
				<div className="pw-output">
					{showCmdlineInOutput && <div className="cmdline">{fullCommand}</div>}
					{state?.encodingLoss && <p className="mb-2 whitespace-normal" style={{ color: "var(--dsw-warn-text)" }}>{t.encodingLossWarning}</p>}
					{formattedOutput && <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: "inherit" }}>{formattedOutput}</pre>}
				</div>
			)}
			{imagePreviews.length > 0 && <ViewedImages images={imagePreviews} cwd={cwd} onOpenFile={onOpenFile} />}
			{nested && nested.length > 0 && (
				<div className="pw-nested">
					{nested.map((node) => (
						<ToolStep key={node.id} id={node.id} name={node.state.name} args={node.state.args} state={node.state} cwd={cwd} nested={node.children} onOpenFile={onOpenFile} />
					))}
				</div>
			)}
		</Step>
	);
});

// ---------- 思考步骤：进行中闪光「Thinking…」+ 流动的两行尾巴；完成后收成「思考 持续 Ns」 ----------

const ThinkStep = memo(function ThinkStep({ text, live, startedAt, durationMs }: { text: string; live?: boolean; startedAt?: number; durationMs?: number }) {
	const [open, setOpen] = useState(false);
	const { t } = useI18n();
	const elapsed = useElapsed(startedAt, Boolean(live));
	if (live) {
		const one = text.replace(/\s+/g, " ").trim();
		const tail = one.length > 220 ? `…${one.slice(-220)}` : one;
		return (
			<Step kind="think" tone="live" icon={<IconThinkBrain14 size={13} style={{ flex: "none" }} />} live>
				<button type="button" className="pw-line pw-clickable" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={t.thinkLabel}>
					<span className="pw-shimmer">{t.thinkingStepLive}…</span>
					{startedAt && elapsed >= 3000 ? <span className="pw-meta">{fmtSpan(elapsed)}</span> : null}
					{tail && <IconChevronRight14 size={11} className="pw-chev" />}
				</button>
				{open && text.trim() ? (
					<pre className="pw-output pw-think-full">{text}</pre>
				) : (
					tail && <div className="pw-tail">{tail}</div>
				)}
			</Step>
		);
	}
	// 完成后只留「思考」和持续时长（同 ZCode）；时长算不准或不足 1 秒时退回首句，正文点开或悬停再看
	const lasted = durationMs !== undefined && durationMs >= 1000 ? t.thinkLasted.replace("{d}", fmtSpan(durationMs)) : "";
	return (
		<Step kind="think" className="pw-step-think-prose" icon={<IconThinkBrain14 size={13} style={{ flex: "none" }} />}>
			<button type="button" className="pw-line pw-clickable pw-think-prose-line" onClick={() => setOpen((o) => !o)} aria-expanded={open} title={firstSentence(text, 400)}>
				<span className="pw-verb" data-tone="think">{t.thinkLabel}</span>{" "}
				{lasted ? <span className="pw-meta">{lasted}</span> : <span className="pw-gist">{firstSentence(text, 180)}</span>}
				<IconChevronRight14 size={11} className="pw-chev pw-hover-chev" />
			</button>
			{open && <pre className="pw-output pw-think-full">{text}</pre>}
		</Step>
	);
});

// ---------- 叙述：模型在工具之间说的话，作为阶段标题（基线对齐，主色） ----------

const NarrationBlock = memo(function NarrationBlock({ text, live, error }: { text: string; live?: boolean; error?: boolean }) {
	return (
		<div className="pw-narr" data-error={error || undefined}>
			{live ? <StreamingMarkdown text={text} live /> : <Markdown text={text} />}
		</div>
	);
});

// ---------- 模型错误 / 中止 / 自动重试 / 上下文注入 ----------

const ERROR_HINT_KEY: Record<ModelErrorKind, string> = {
	rateLimit: "modelErrorRateLimit",
	billing: "modelErrorBilling",
	auth: "modelErrorAuth",
	notFound: "modelErrorNotFound",
	context: "modelErrorContext",
	timeout: "modelErrorTimeout",
	server: "modelErrorServer",
	network: "modelErrorNetwork",
	moderation: "modelErrorModeration",
};

function ErrorStep({ message, count }: { message: string; count: number }) {
	const { t } = useI18n();
	const tt = t as unknown as Dict;
	const kind = classifyModelError(message);
	const hint = kind ? tt[ERROR_HINT_KEY[kind]] : "";
	return (
		<Step kind="error" tone="warn">
			<div className="pw-line">
				<span className="pw-warn-text" title={message} style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>
					{t.modelError}: {message}
					{hint ? ` · ${hint}` : ""}
				</span>
				{count > 1 && <span className="pw-meta">{t.modelErrorTimes.replace("{n}", String(count))}</span>}
			</div>
		</Step>
	);
}

function AbortStep() {
	const { t } = useI18n();
	return (
		<Step kind="abort">
			<div className="pw-line">{t.turnAborted}</div>
		</Step>
	);
}

function RetryStep({ text }: { text: string }) {
	const [open, setOpen] = useState(false);
	const oneLine = text.replace(/\s+/g, " ").trim();
	const [label, ...rest] = oneLine.split("：");
	return (
		<Step kind="retry" tone="warn" live>
			<button type="button" className="pw-line pw-clickable" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
				<span className="pw-verb" style={{ color: "var(--dsw-warn-text)" }}>{label}</span>
				{!open && rest.length > 0 && <span className="pw-gist">{rest.join("：")}</span>}
			</button>
			{open && <pre className="pw-output pw-think-full">{text}</pre>}
		</Step>
	);
}

function ContextStep({ resource, cwd }: { resource: ContextResource | string; cwd?: string }) {
	const [open, setOpen] = useState(false);
	const { t } = useI18n();
	const normalized = typeof resource === "string" ? { path: resource, content: "", source: "project" as const } : resource;
	return (
		<Step kind="context">
			<button type="button" className="pw-line pw-clickable" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
				<span className="pw-verb">{t.contextInject}</span>
				<span className="pw-arg" title={normalized.path}>{relativizePath(normalized.path, cwd)}</span>
			</button>
			{open && normalized.content && <pre className="pw-output" style={{ maxHeight: 160 }}>{normalized.content}</pre>}
		</Step>
	);
}

// ---------- 技能调用：本轮用过哪个技能（不是一条用户发言）----------
/**
 * pi 把 `/skill:name 参数` 在输入端展开成一段用户消息（SKILL.md 正文 + 参数接在 `</skill>` 后），
 * 模型必须收到它。但那不是「用户发了一条消息」：
 *   - Claude Code 里技能是模型发起的 Skill 工具调用，用户打的正文是它的 `args` 入参
 *     （tool_result 只有 "Launching skill: name"，不含 args）；
 *   - Codex 里没有技能步骤，模型直接读 SKILL.md 文件。
 * 所以这里不渲染用户气泡，而是放进本轮过程：一行「使用技能 name」，参数挂在这一行上、可展开看全文。
 */
function SkillStep({ name, args }: { name: string; args: string }) {
	const { t } = useI18n();
	const tt = t as unknown as Dict;
	const [open, setOpen] = useState(false);
	const oneLine = args.replace(/\s+/g, " ").trim();
	const line = (
		<>
			<span className="pw-verb">{tt.skillStep}</span>
			<span className="pw-skill-name">{name}</span>
			{oneLine && !open && <span className="pw-gist">{oneLine}</span>}
		</>
	);
	return (
		<Step kind="skill">
			{oneLine ? (
				<button type="button" className="pw-line pw-clickable" aria-expanded={open} onClick={() => setOpen((value) => !value)} title={args}>
					{line}
				</button>
			) : (
				<div className="pw-line" title={`${tt.skillStepTitle} · ${name}`}>{line}</div>
			)}
			{open && oneLine && <pre className="pw-output pw-think-full">{args}</pre>}
		</Step>
	);
}

/**
 * 扩展注入的消息（pi.sendMessage，display: true）：模型看得到，界面也必须看得到，
 * 否则用户看到的上下文和模型实际收到的不是一回事。它不是用户发言也不是模型回答，
 * 所以放在过程里：一行类型名 + 首行，点开看全文。
 */
function CustomStep({ customType, text }: { customType: string; text: string }) {
	const { t } = useI18n();
	const [open, setOpen] = useState(false);
	const oneLine = text.replace(/\s+/g, " ").trim();
	const label = customType || t.customMessage;
	return (
		<Step kind="custom">
			{oneLine ? (
				<button type="button" className="pw-line pw-clickable" aria-expanded={open} onClick={() => setOpen((value) => !value)} title={`${t.customMessageTitle} · ${label}`}>
					<span className="pw-verb">{label}</span>
					{!open && <span className="pw-gist">{oneLine}</span>}
					<IconChevronRight14 size={12} className="pw-chev" />
				</button>
			) : (
				<div className="pw-line" title={t.customMessageTitle}>
					<span className="pw-verb">{label}</span>
				</div>
			)}
			{open && oneLine && (
				<div className="pw-custom-body">
					<Markdown text={text} />
				</div>
			)}
		</Step>
	);
}

// ---------- 工作指示：π 记号表示会话工作中，纯展示不可展开，思考与过程在上方就位推进 ----------

function WorkingStep({ startedAt, outputTokens, workingMessage }: { startedAt: number; outputTokens?: number; workingMessage?: string | null }) {
	const elapsed = useElapsed(startedAt, true);
	const { t } = useI18n();
	// 没有具体步骤可显示时用界面语言的「工作中」，不写死英文。
	const label = workingMessage || t.workingLabel;
	return (
		<Step kind="work" tone="live" live>
			<div className="pw-line pw-work-line">
				<span className="pw-shimmer">{label}</span>
				<span className="pw-work-metrics">
					<span className="pw-meta">{fmtSpan(elapsed)}</span>
					{outputTokens ? <span className="pw-meta">↓ {fmtTokens(outputTokens)} tokens</span> : null}
				</span>
			</div>
		</Step>
	);
}

// ---------- 回合内容 → 步骤项；阶段规则见 @/lib/process-phases ----------

/** 消息里的文本块拼成一段（扩展消息 / `!` 命令的输出都用它） */
function messageText(message: WebMessage): string {
	return message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
		.map((c) => c.text)
		.join("\n\n");
}

/** 用户 `!` 命令的行内标签：与输入时的写法一致（`!!` = 结果不进模型上下文），不必翻译 */
const USER_BASH_BADGE = "!";
const USER_BASH_EXCLUDED_BADGE = "!!";

/**
 * 用户 `!` 命令 → 工具行：与模型的工具调用同一套排版（命令 + 输出 + 耗时），用行内标签区分。
 * SDK 不给这类消息发工具事件，卡片状态由消息本身给出。
 */
function bashToolItem(message: WebMessage, k: number): Extract<ProcessItem, { kind: "tool" }> | null {
	const bash = message.bash;
	if (!bash) return null;
	const running = bash.running === true;
	const cancelled = !running && bash.cancelled === true;
	const failed = !running && (bash.failed === true || (bash.exitCode !== undefined && bash.exitCode !== 0));
	// 被停止的命令：补上 SDK 给模型工具用的同一句收尾，工具行据此显示成「已中止」而不是失败或正常完成
	const output = cancelled && !isCancelledTool("bash", true, bash.output) ? [bash.output.trimEnd(), "Command aborted"].filter(Boolean).join("\n\n") : bash.output;
	return {
		kind: "tool",
		key: `${k}-bash`,
		msgIndex: k,
		call: { type: "toolCall", id: `bash-${message.streamId ?? message.id ?? k}`, name: "bash", arguments: { command: bash.command } },
		badge: bash.excludeFromContext ? USER_BASH_EXCLUDED_BADGE : USER_BASH_BADGE,
		state: {
			name: "bash",
			args: { command: bash.command },
			state: running ? "running" : "done",
			result: output || undefined,
			isError: failed || cancelled,
			startedAt: message.timestamp,
			endedAt: running ? undefined : message.timestamp,
		},
	};
}

/** 模型生成这条消息的耗时；消息上没有记录时返回 undefined */
function modelDurationOf(message: WebMessage): number | undefined {
	if (typeof message.durationMs === "number" && Number.isFinite(message.durationMs) && message.durationMs >= 0) return message.durationMs;
	if (typeof message.timestamp === "number" && typeof message.endedAt === "number" && message.endedAt >= message.timestamp) return message.endedAt - message.timestamp;
	return undefined;
}

function buildItems(messages: WebMessage[], k: number, tools: Record<string, ToolCardState>, live: boolean, omitText: boolean, errorCount: number | undefined): ProcessItem[] {
	const message = messages[k];
	const lastIndex = message.content.length - 1;
	const isError = message.stopReason === "error";
	// 思考时长：整条消息只有这一个思考块、且没有正文时，这条消息的生成耗时就是它（工具调用参数的生成时间很短，忽略）。
	// 多个思考块或带正文时拆不准，留空，行上退回显示首句。
	const thinkBlocks = message.content.filter((c) => c.type === "thinking" && c.thinking.trim()).length;
	const hasProse = message.content.some((c) => (c.type === "text" && c.text.trim()) || c.type === "image");
	const thinkDuration = thinkBlocks === 1 && !hasProse ? modelDurationOf(message) : undefined;
	const items: ProcessItem[] = [];
	if (message.role === "custom") {
		items.push({ kind: "custom", key: `${k}-custom`, msgIndex: k, customType: message.customType ?? "", text: messageText(message) });
		return items;
	}
	if (message.role === "bashExecution") {
		const bash = bashToolItem(message, k);
		if (bash) items.push(bash);
		return items;
	}
	message.content.forEach((c, i) => {
		const key = `${k}-${i}`;
		if (c.type === "thinking" && c.thinking.trim()) items.push({ kind: "think", key, msgIndex: k, text: c.thinking, live: live && i === lastIndex, startedAt: message.timestamp, durationMs: thinkDuration });
		else if (c.type === "toolCall") items.push({ kind: "tool", key: `${key}-${c.id}`, msgIndex: k, call: c, state: tools[c.id], nested: nestedNodes(tools, c.id) });
		else if (c.type === "text" && !omitText && c.text.trim()) items.push({ kind: "narr", key, msgIndex: k, text: c.text, live: live && i === lastIndex, error: isError });
		else if (c.type === "image" && !omitText) items.push({ kind: "image", key, msgIndex: k, data: c.data, mimeType: c.mimeType, url: (c as { url?: string }).url });
	});
	if (isError && (errorCount ?? 1) > 0) items.push({ kind: "error", key: `${k}-err`, msgIndex: k, message: message.errorMessage?.trim() || message.stopReason || "error", count: errorCount ?? 1 });
	if (message.stopReason === "aborted") items.push({ kind: "abort", key: `${k}-abort`, msgIndex: k });
	return items;
}

/** 连续成功的图片 read 合成一个计数行；叙述、文字读取、技能、错误或运行中调用都保留边界。 */
function groupViewedImageReads(items: ProcessItem[]): ProcessItem[] {
	const grouped: ProcessItem[] = [];
	let current: Extract<ProcessItem, { kind: "viewedImages" }> | undefined;
	for (const item of items) {
		const images = item.kind === "tool" && !item.badge && !item.nested?.length && toolKind(item.call.name) === "read" && !skillNameFromRead(item.call.name, item.call.arguments)
			? toolImagePreviews(item.call.id, item.call.arguments, item.state) : [];
		if (!images.length) {
			current = undefined;
			grouped.push(item);
			continue;
		}
		if (current) current.images.push(...images);
		else {
			current = { kind: "viewedImages", key: `viewed-${item.key}`, msgIndex: item.msgIndex, images };
			grouped.push(current);
		}
	}
	return grouped;
}

function fillBold(template: string, vars: Record<string, string>): ReactNode[] {
	return template.split(/(\{[a-z]+\})/g).map((chunk, i) => {
		const key = chunk.startsWith("{") && chunk.endsWith("}") ? chunk.slice(1, -1) : "";
		return key && key in vars ? <strong key={i}>{vars[key]}</strong> : chunk;
	});
}

/** 活动统计的三段（已查阅 / 已执行 / 已修改）；零计数不显示，未闭合的组用进行时（同 ZCode） */
function activitySegments(activity: ActivityCounts, closed: boolean, t: Dict): Array<{ template: string; n: number }> {
	const seg = (n: number, done: string, doing: string) => {
		if (!n) return null;
		return { template: t[n === 1 ? `${closed ? done : doing}1` : closed ? done : doing], n };
	};
	return [
		seg(activity.inspected, "sumInspected", "sumInspect"),
		seg(activity.executed, "sumExecuted", "sumExecute"),
		seg(activity.modified, "sumModified", "sumModify"),
	].filter((s): s is { template: string; n: number } => s !== null);
}

function activityNode(segments: Array<{ template: string; n: number }>, t: Dict): ReactNode {
	return segments.map((s, idx) => (
		<Fragment key={idx}>
			{idx > 0 && t.sumCommaJoin}
			{fillBold(s.template, { n: String(s.n) })}
		</Fragment>
	));
}

/** 统计的纯文本，给悬停提示用（行上超长会省略） */
function activityText(segments: Array<{ template: string; n: number }>, t: Dict): string {
	return segments.map((s) => s.template.replace("{n}", String(s.n))).join(t.sumCommaJoin);
}

/** 活动统计前面的图标，优先级同 ZCode：修改 > 执行 > 查阅 */
function ActivityIcon({ activity }: { activity: ActivityCounts }) {
	const p = { size: 13, style: { flex: "none" as const } };
	if (activity.modified) return <IconEditPencil14 {...p} />;
	if (activity.executed) return <IconTerminalOutline16 {...p} />;
	return <IconSearchOutline16 {...p} />;
}

function SummaryStep({ run, expanded, onToggle }: { run: ProcessRun; expanded: boolean; onToggle: () => void }) {
	const { t } = useI18n();
	const tt = t as unknown as Dict;
	const [sourcesOpen, setSourcesOpen] = useState(false);
	const isPureWeb = run.cmds === 0 && run.reads === 0 && run.searches === 0 && run.writes === 0 && (run.webSearches > 0 || run.webFetches > 0);
	if (isPureWeb) {
		const stepKind: StepKind = run.webSearches > 0 ? "web_search" : "web_fetch";
		const label = run.webSearches > 0 ? t.sumWebSearched : t.sumWebFetched;
		return (
			<Step kind={stepKind} className="pw-step-summary">
				<div className="pw-summary-row">
					<button type="button" className="pw-line pw-clickable pw-summary pw-phase-head" aria-expanded={expanded} onClick={onToggle}>
						<span className="pw-gist">{label}</span>
						<IconChevronRight14 size={12} className="pw-chev" />
					</button>
					{run.webSources.length > 0 && (
						<WebSourcesTrigger
							sources={run.webSources}
							expanded={sourcesOpen}
							onToggle={() => setSourcesOpen((v) => !v)}
						/>
					)}
				</div>
				{sourcesOpen && run.webSources.length > 0 && <WebSourcesPanel sources={run.webSources} />}
			</Step>
		);
	}
	// 组头是活动统计；纯思考的组没有可统计的工具，退回思考时长
	const segments = activitySegments(run.activity, run.closed, tt);
	const head = segments.length > 0
		? activityNode(segments, tt)
		: run.durationMs !== undefined
			? fillBold(t.sumThought, { d: fmtSpan(run.durationMs) })
			: t.thinkLabel;
	const headKind: StepKind = segments.length === 0
		? "summary"
		: run.activity.modified
			? "write"
			: run.activity.executed
				? "cmd"
				: run.webSearches > 0
					? "web_search"
					: run.webFetches > 0
						? "web_fetch"
						: run.reads > 0
							? "read"
							: "search";
	const toggleButton = (
		<button
			type="button"
			className="pw-line pw-clickable pw-summary pw-phase-head"
			aria-expanded={expanded}
			onClick={onToggle}
			title={segments.length > 0 ? activityText(segments, tt) : undefined}
		>
			<span className="pw-gist">{head}</span>
			<IconChevronRight14 size={12} className="pw-chev" />
		</button>
	);
	return (
		<Step
			kind={headKind}
			icon={segments.length > 0 ? <ActivityIcon activity={run.activity} /> : <IconThinkBrain14 size={13} style={{ flex: "none" }} />}
			className="pw-step-summary"
		>
			{run.webSources.length > 0 ? (
				<>
					<div className="pw-summary-row">
						{toggleButton}
						<WebSourcesTrigger
							sources={run.webSources}
							expanded={sourcesOpen}
							onToggle={() => setSourcesOpen((v) => !v)}
						/>
					</div>
					{sourcesOpen && <WebSourcesPanel sources={run.webSources} />}
				</>
			) : (
				toggleButton
			)}
		</Step>
	);
}

function ItemView({ item, cwd, onInspectTool, onOpenFile }: { item: ProcessItem; cwd?: string; onInspectTool?: (toolCallId: string) => void; onOpenFile?: (path: string) => void }) {
	switch (item.kind) {
		case "think":
			return <ThinkStep text={item.text} live={item.live} startedAt={item.startedAt} durationMs={item.durationMs} />;
		case "narr":
			return <NarrationBlock text={item.text} live={item.live} error={item.error} />;
		case "image":
			return (
				<div className="pw-narr">
					<PreviewImage image={{ type: "image", mimeType: item.mimeType, data: item.data, url: item.url }} className="my-1 max-h-96 max-w-full rounded-2xl object-contain" />
				</div>
			);
		case "viewedImages":
			return <Step kind="image"><ViewedImages images={item.images} cwd={cwd} onOpenFile={onOpenFile} /></Step>;
		case "tool":
			return <ToolStep id={item.call.id} name={item.call.name} args={item.call.arguments} state={item.state} cwd={cwd} nested={item.nested} badge={item.badge} onInspectTool={item.badge ? undefined : onInspectTool} onOpenFile={onOpenFile} />;
		case "custom":
			return <CustomStep customType={item.customType} text={item.text} />;
		case "error":
			return <ErrorStep message={item.message} count={item.count} />;
		case "abort":
			return <AbortStep />;
		default:
			return null;
	}
}

// ---------- 最终回答：过程之外、完整 Markdown、带操作行 ----------

function sumTurnUsage(messages: WebMessage[], assistants: number[]): TurnUsage | undefined {
	let single: TurnUsage | undefined;
	let count = 0;
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let costTotal = 0;
	let hasCost = false;
	for (const idx of assistants) {
		const u = messages[idx]?.usage;
		if (!u) continue;
		const total = (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
		if (total <= 0 && !(u.cost?.total && u.cost.total > 0)) continue;
		single = u;
		count += 1;
		input += u.input ?? 0;
		output += u.output ?? 0;
		cacheRead += u.cacheRead ?? 0;
		cacheWrite += u.cacheWrite ?? 0;
		if (u.cost?.total != null && u.cost.total > 0) {
			costTotal += u.cost.total;
			hasCost = true;
		}
	}
	if (count === 0) return undefined;
	if (count === 1) return single;
	return {
		input,
		output,
		cacheRead,
		cacheWrite,
		...(hasCost ? { cost: { total: costTotal } } : {}),
	};
}

const FinalAnswer = memo(function FinalAnswer({
	message,
	onFork,
	showActions,
	turnStartMs,
	turnDurationMs,
	turnUsage,
	turnProvider,
	turnModel,
	hasProcessAbove = false,
}: {
	message: WebMessage;
	onFork?: (entryId: string) => void;
	showActions: boolean;
	turnStartMs?: number;
	turnDurationMs?: number;
	turnUsage?: TurnUsage;
	turnProvider?: string;
	turnModel?: string;
	hasProcessAbove?: boolean;
}) {
	const textAll = message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join("");
	const trimmedText = textAll.trim();
	const images = message.content.filter((c) => c.type === "image");
	const durationMs = (message.endedAt ?? message.timestamp) != null && turnStartMs != null
		? Math.max(0, (message.endedAt ?? message.timestamp)! - turnStartMs)
		: (turnDurationMs ?? message.durationMs);
	return (
		<div className="group w-full" style={{ marginTop: hasProcessAbove ? 12 : 14 }} data-role="assistant">
			{message.content.map((c, i) => {
				if (c.type === "text" && c.text.trim()) return <Markdown key={i} text={c.text} />;
				if (c.type === "image") return <PreviewImage key={i} image={c} images={images} index={images.indexOf(c)} className="my-2 max-h-96 max-w-full rounded-2xl object-contain" />;
				return null;
			})}
			{showActions && (
				<div>
					<MessageActions
						text={trimmedText}
						image={!trimmedText ? images[0] : undefined}
						onFork={message.id && onFork ? () => onFork(message.id!) : undefined}
						durationMs={durationMs}
						usage={turnUsage ?? message.usage}
						provider={turnProvider ?? message.provider}
						model={turnModel ?? message.model}
						time={message.timestamp}
					/>
				</div>
			)}
		</div>
	);
});

/** 用户消息里的纯文本（多个 text 块拼起来）；技能识别与正常渲染都用它 */
function userTextOf(message: WebMessage): string {
	return message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text")
		.map((c) => c.text)
		.join("\n");
}

/** 用户附带的图片；正常消息与技能消息共用一套排版（靠右、圆角、细描边） */
function UserImages({ images, hasBubbleBelow = true }: { images: Array<{ type: "image"; data: string; mimeType: string; url?: string }>; hasBubbleBelow?: boolean }) {
	if (!images.length) return null;
	return (
		<div className={`${hasBubbleBelow ? "mb-2 " : ""}flex max-w-[85%] flex-wrap justify-end gap-2 self-end`}>
			{images.map((image, index) => (
				<PreviewImage
					key={index}
					image={image}
					images={images}
					index={index}
					className="max-h-72 max-w-full rounded-2xl object-contain"
					style={{ border: "0.5px solid var(--dsw-border-l2)" }}
				/>
			))}
		</div>
	);
}

/** 行级 memo：流式期间只有最后一条消息变化，历史行全部跳过重渲染 */
const UserMessage = memo(function UserMessage({
	message,
	onEditMessage,
	hideTextBubble = false,
	editInitialText,
}: {
	message: WebMessage;
	onEditMessage?: (entryId: string, text: string) => void;
	/** 技能展开消息附带图片时，正文已在过程区渲染成 SkillStep，气泡不重复展示，仅保留图片与操作栏 */
	hideTextBubble?: boolean;
	/** 点开编辑框时的初始文本（例如把展开后的 <skill> 还原回 /skill:name 参数） */
	editInitialText?: string;
}) {
	const { t } = useI18n();
	const text = userTextOf(message);
	const trimmedText = text.trim();
	const hasVisibleText = !hideTextBubble && trimmedText.length > 0;
	const images = message.content.filter((content) => content.type === "image");
	const hasImages = images.length > 0;
	const initialDraft = editInitialText ?? (hasVisibleText ? text : "");
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(initialDraft);
	const editRef = useRef<HTMLTextAreaElement>(null);
	const composingRef = useRef(false);
	const sizedFor = useRef({ value: "", width: -1 });
	useEffect(() => {
		setEditing(false);
	}, [message.id]);
	const autoSize = useCallback(() => {
		const ta = editRef.current;
		if (!ta) return;
		if (sizedFor.current.value === ta.value && sizedFor.current.width === ta.clientWidth) return;
		ta.style.height = "auto";
		ta.style.height = `${Math.min(Math.max(ta.scrollHeight, 68), 336)}px`;
		sizedFor.current = { value: ta.value, width: ta.clientWidth };
	}, []);
	useLayoutEffect(() => {
		if (!editing) {
			composingRef.current = false;
			sizedFor.current = { value: "", width: -1 };
			return;
		}
		autoSize();
	}, [editing, draft, autoSize]);
	const canEdit = Boolean(onEditMessage && message.id && (hasVisibleText || hasImages));
	if (editing) {
		return (
			<div className="group mt-7 flex w-full flex-col items-end first:mt-0" data-role="user" data-message-id={message.id}>
				{/* 编辑只改文字，图片由服务端从原消息里带进重发；照样显示，免得以为图被丢了 */}
				<UserImages images={images} hasBubbleBelow />
				<div className="msg-user-bubble w-full">
					<textarea
						ref={editRef}
						className="w-full resize-none bg-transparent outline-none"
						style={{ minHeight: 68, maxHeight: 336, font: "inherit", color: "inherit" }}
						value={draft}
						placeholder={t.inputPlaceholder}
						aria-label={t.editMessage}
						autoFocus
						onChange={(e) => {
							setDraft(e.target.value);
							autoSize();
						}}
						onCompositionStart={() => { composingRef.current = true; }}
						onCompositionEnd={() => { composingRef.current = false; }}
						onKeyDown={(e) => {
							if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
							if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
							if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); }
						}}
					/>
				</div>
				<div className="mt-1.5 flex items-center gap-2">
					<button type="button" className="btn-outline" style={{ height: 26, padding: "0 10px", fontSize: 12 }} onClick={() => setEditing(false)}>
						{t.cancel}
					</button>
					<button
						type="button"
						className="btn-primary-white"
						style={{ height: 26, padding: "0 12px", fontSize: 12 }}
						disabled={!draft.trim() && !hasImages}
						onClick={submit}
					>
						{t.sendEdit}
					</button>
				</div>
			</div>
		);
	}
	function submit() {
		const next = draft.trim();
		// 内容没改也允许重发：这个入口叫「取回编辑」，用户往往是想在同一位置重跑一遍，
		// 「内容没变」不等于「意图没变」。无图时仍拦住空内容；带图消息允许补文字、删文字或原样重发图片。
		if ((!next && !hasImages) || !onEditMessage || !message.id) return;
		setEditing(false);
		onEditMessage(message.id, next);
	}
	return (
		// 回合边界：用户消息前留 28px（比回合内 8px 大得多），长对话里一眼找到“这一轮从哪开始”
		<div className="group mt-7 flex w-full flex-col items-end first:mt-0" data-role="user" data-message-id={message.id}>
			<UserImages images={images} hasBubbleBelow={hasVisibleText} />
			{/* 用户消息也走 Markdown：贴进来的代码块/列表不再是一坨纯文本。
			    技能展开的消息不会在这里出文字气泡（在回合层被识别成技能步骤，见 TurnBlockView）。 */}
			{hasVisibleText && <div className="msg-user-bubble"><Markdown text={text} /></div>}
			{/* 用户消息：时钟 + 复制（文字或纯图）+ 原地编辑重发（编辑后模型从这条消息重新回答） */}
			{(hasVisibleText || hasImages) && (
				<MessageActions
					text={hasVisibleText ? text : ""}
					image={!hasVisibleText ? images[0] : undefined}
					clockStart={message.timestamp !== undefined}
					time={message.timestamp}
					onEdit={canEdit ? () => { setDraft(initialDraft); setEditing(true); } : undefined}
				/>
			)}
		</div>
	);
});

// ---------- 回合：用户消息 → 过程步骤 → 最终回答 ----------

/**
 * extraIndexes：不属于模型回合、但要显示在对话里的消息——扩展注入的消息（custom）和用户的 `!` 命令
 * （bashExecution）。它们按出现顺序排进所在回合的过程里。
 */
type Turn = { key: string; userIndex: number; assistantIndexes: number[]; extraIndexes: number[]; noticeIndex?: number };

function buildTurns(messages: WebMessage[]): Turn[] {
	const out: Turn[] = [];
	let cur: Turn | null = null;
	const hasFinished = (turn: Turn | null): boolean => {
		const last = turn?.assistantIndexes[turn.assistantIndexes.length - 1];
		return last !== undefined && isFinalAnswer(messages[last]);
	};
	messages.forEach((m, i) => {
		if (m.role === "user") {
			cur = { key: `u${i}`, userIndex: i, assistantIndexes: [], extraIndexes: [] };
			out.push(cur);
		} else if (m.role === "summary" || m.role === "modelChange") {
			// 时间线事件可以切在回合中间，保留它前后的消息顺序。
			out.push({ key: `notice-${m.id ?? i}`, userIndex: -1, assistantIndexes: [], extraIndexes: [], noticeIndex: i });
			cur = null;
		} else if (m.role === "custom" || m.role === "bashExecution") {
			// 当前回合已经收尾（最后一条是最终回答）就另起一段：否则回答之后才跑的 `!` 命令
			// 会被排进过程里、显示在那条回答的上方
			if (!cur || hasFinished(cur)) {
				cur = { key: `x${i}`, userIndex: -1, assistantIndexes: [], extraIndexes: [] };
				out.push(cur);
			}
			cur.extraIndexes.push(i);
		} else if (m.role === "assistant") {
			// 隐藏上下文触发（如 display: false 的自动续跑）在最终回答之后开启的新一轮
			// 同样另起回合，避免粘在上一次回答下方并吞掉其页脚/被一同折叠。
			if (!cur || hasFinished(cur)) {
				cur = { key: `a${i}`, userIndex: -1, assistantIndexes: [], extraIndexes: [] };
				out.push(cur);
			}
			cur.assistantIndexes.push(i);
		}
	});
	return out;
}

/** 回合的最终回答：有正文或图片输出、没有工具调用、且不是中途状态（toolUse / pending / error / aborted） */
function isFinalAnswer(m: WebMessage): boolean {
	const hasOutput = m.content.some((c) => (c.type === "text" && c.text.trim()) || c.type === "image");
	const hasTool = m.content.some((c) => c.type === "toolCall");
	const sr = m.stopReason ?? "stop";
	return hasOutput && !hasTool && sr !== "toolUse" && sr !== "pending" && sr !== "error" && sr !== "aborted";
}

function TurnBlockView({
	turn,
	messages,
	tools,
	cwd,
	isStreaming,
	isLast,
	lastAssistantIndex,
	contextFiles,
	retryNotice,
	streamStartedAt,
	outputTokens,
	workingMessage,
	onFork,
	onEditMessage,
	onInspectTool,
	onOpenFile,
}: {
	turn: Turn;
	messages: WebMessage[];
	tools: Record<string, ToolCardState>;
	cwd?: string;
	isStreaming: boolean;
	isLast: boolean;
	lastAssistantIndex: number;
	contextFiles?: Array<ContextResource | string>;
	retryNotice?: string | null;
	streamStartedAt: number | null;
	outputTokens?: number;
	workingMessage?: string | null;
	onFork?: (entryId: string) => void;
	/** 编辑该回合的用户消息并重新发送（模型从这条消息重新回答） */
	onEditMessage?: (entryId: string, text: string) => void;
	onInspectTool?: (toolCallId: string) => void;
	onOpenFile?: (path: string) => void;
}) {
	const { t } = useI18n();
	const tt = t as unknown as Dict;
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const [processOpen, setProcessOpen] = useState(false);
	const [turnSourcesOpen, setTurnSourcesOpen] = useState(false);
	const user = turn.userIndex >= 0 ? messages[turn.userIndex] : undefined;
	// 技能展开的用户消息不在这一层当「发言」渲染，改成本轮过程里的一个技能步骤
	const skill = useMemo(() => (user ? parseExpandedSkill(userTextOf(user)) : null), [user]);
	const assistants = turn.assistantIndexes;
	const lastIdx = assistants[assistants.length - 1];
	const turnLive = isStreaming && isLast;
	// 正在流式的那条永远先在过程里，回合结束后才作为最终回答"走出"过程
	// 正在流式的那条永远先在过程里，回合结束后才作为最终回答"走出"过程。
	// 注意这里用 turnLive 而不是 isStreaming：发送新消息时（新回合刚挂上、助手还没开始回）
	// isStreaming 已经是 true 了，但上一回合并不是正在流式的那个回合；否则它已经折叠的过程
	// 会先展开再收起，看起来就是发消息前闪一下。
	const finalIdx = lastIdx !== undefined && isFinalAnswer(messages[lastIdx]) && !(turnLive && lastIdx === lastAssistantIndex) ? lastIdx : -1;

	// 连续相同的模型错误（内容为空的错误消息）合并成一行，标连续次数
	const errorCounts = new Map<number, number>();
	{
		let runStart = -1;
		let runMsg = "";
		for (const k of assistants) {
			const m = messages[k];
			const bare = m.stopReason === "error" && !m.content.some((c) => (c.type === "text" && c.text.trim()) || c.type === "toolCall");
			if (bare && runStart >= 0 && (m.errorMessage ?? "") === runMsg) {
				errorCounts.set(k, 0);
				errorCounts.set(runStart, (errorCounts.get(runStart) ?? 1) + 1);
				continue;
			}
			if (bare) {
				runStart = k;
				runMsg = m.errorMessage ?? "";
				errorCounts.set(k, 1);
				continue;
			}
			runStart = -1;
		}
	}

	// 过程里要渲染的消息：最终回答只在有思考块时进过程（只出思考）；扩展消息 / `!` 命令按出现顺序穿插进来
	const processIdx = [
		...assistants.filter((k) => k !== finalIdx || messages[k].content.some((c) => c.type === "thinking" && c.thinking.trim())),
		...turn.extraIndexes,
	].sort((a, b) => a - b);
	const items = groupViewedImageReads(processIdx.flatMap((k) => buildItems(messages, k, tools, turnLive && k === lastAssistantIndex, k === finalIdx, errorCounts.get(k))));
	// 仅累计模型生成时间；相邻助手消息之间可能在等工具或等用户，不能算成思考。
	const spanOf = (a: number, b: number): number | undefined => {
		let duration = 0;
		for (const k of assistants.filter((index) => index >= a && index <= b)) {
			const message = messages[k];
			if (typeof message.durationMs === "number" && Number.isFinite(message.durationMs) && message.durationMs >= 0) duration += message.durationMs;
			else if (typeof message.timestamp === "number" && typeof message.endedAt === "number" && message.endedAt >= message.timestamp) duration += message.endedAt - message.timestamp;
			else return undefined;
		}
		return duration;
	};
	const lastStop = lastIdx !== undefined ? messages[lastIdx]?.stopReason : undefined;
	// Failed turns must keep their terminal error(s) visibly surfaced outside any collapsed body.
	let trailingErrorStart = items.length;
	if (!turnLive && finalIdx < 0 && lastStop === "error") {
		while (trailingErrorStart > 0 && items[trailingErrorStart - 1]?.kind === "error") trailingErrorStart -= 1;
	}
	const processItems = trailingErrorStart < items.length ? items.slice(0, trailingErrorStart) : items;
	const visibleErrors = trailingErrorStart < items.length ? items.slice(trailingErrorStart) : [];
	const canCollapseProcess = !turnLive && (finalIdx >= 0 || lastStop === "aborted" || (lastStop === "error" && processItems.length > 0));
	const blocks: ProcessBlock[] = buildProcessBlocks(processItems, spanOf, { turnLive, cwd });
	// 回合标题是整轮的活动统计（同 ZCode）。中止的回合仍写「已中止」；出错的回合保留红色状态点，
	// 否则折叠时只剩一个中性的活动图标，看不出这一轮没跑完。
	const turnActivity = countActivity(processItems);
	const activityLabel = lastStop !== "aborted" ? activitySegments(turnActivity, true, tt) : [];
	const showActivityIcon = activityLabel.length > 0 && lastStop !== "error";
	// 整轮只有一组时不再套一层相同的统计：回合标题就是组头，展开直接是各行
	const flatRun = canCollapseProcess && blocks.length === 1 && blocks[0].kind === "run" ? blocks[0] : null;
	const turnWeb = (() => {
		let hasWeb = false;
		let hasSearch = false;
		const batches: WebSource[][] = [];
		for (const it of processItems) {
			const info = itemWebInfo(it);
			if (!info.hasWeb) continue;
			hasWeb = true;
			if (info.role !== "fetch") hasSearch = true;
			if (info.sources.length > 0) batches.push(info.sources);
		}
		return {
			hasWeb,
			hasSearch,
			sources: batches.length > 0 ? mergeWebSources(batches) : EMPTY_WEB_SOURCES,
		};
	})();
	const hasCollapsibleSteps = processItems.length > 0 || Boolean(contextFiles?.length) || turnLive || Boolean(skill) || (isLast && Boolean(retryNotice));
	const showProcess = hasCollapsibleSteps || visibleErrors.length > 0;
	const processCollapsed = !processOpen && canCollapseProcess;
	const turnDurationMs = (() => {
		const endIdx = finalIdx >= 0 ? finalIdx : (lastStop === "aborted" || lastStop === "error") ? lastIdx : -1;
		if (endIdx < 0) return undefined;
		const endMsg = messages[endIdx];
		const endMs = endMsg?.endedAt ?? endMsg?.timestamp;
		const startMs = user?.timestamp ?? (assistants.length > 0 ? messages[assistants[0]]?.timestamp : undefined);
		if (typeof startMs === "number" && typeof endMs === "number" && endMs > startMs) {
			return endMs - startMs;
		}
		return assistants.length > 0 ? spanOf(assistants[0], endIdx) : undefined;
	})();

	const turnUsage = sumTurnUsage(messages, assistants);
	const lastModelMsg = [...assistants].reverse().map((k) => messages[k]).find((m) => m?.model || m?.provider);
	const userHasImages = Boolean(user?.content.some((c) => c.type === "image"));

	return (
		<>
			{user && !skill && <UserMessage message={user} onEditMessage={onEditMessage} />}
			{user && skill && userHasImages && (
				<UserMessage
					message={user}
					onEditMessage={onEditMessage}
					hideTextBubble
					editInitialText={promptTitleText(userTextOf(user))}
				/>
			)}
			{showProcess && (
				<div className="pw-turn" data-collapsed={processCollapsed || undefined}>
					{hasCollapsibleSteps && canCollapseProcess && (
						<div className="pw-turn-bar">
							<button
								type="button"
								className="pw-turn-toggle"
								aria-expanded={processOpen}
								title={activityLabel.length > 0 ? activityText(activityLabel, tt) : undefined}
								onClick={() => setProcessOpen((v) => !v)}
							>
								{showActivityIcon ? (
									<span className="pw-turn-icon" aria-hidden="true">
										<ActivityIcon activity={turnActivity} />
									</span>
								) : (
									<span
										className="pw-turn-dot"
										data-tone={lastStop === "aborted" ? "warn" : lastStop === "error" ? "fail" : "done"}
										aria-hidden="true"
									/>
								)}
								<span className="pw-turn-label">
									{lastStop === "aborted"
										? (turnDurationMs !== undefined && turnDurationMs > 0
											? `${t.turnAborted} · ${t.turnWorkedFor.replace("{duration}", fmtSpan(turnDurationMs))}`
											: t.turnAborted)
										: activityLabel.length > 0
											? activityNode(activityLabel, tt)
											: turnDurationMs !== undefined && turnDurationMs > 0
												? t.turnWorkedFor.replace("{duration}", fmtSpan(turnDurationMs))
												: lastStop === "error"
													? t.modelError
													: t.turnProcessToggle}
								</span>
								<IconChevronRight14 size={12} className="pw-turn-chev" />
							</button>
							{/* 整轮只有一组时组头的来源入口并到了这里：展开后也要留着去重后的总数 */}
							{(processCollapsed || flatRun !== null) && turnWeb.hasWeb && (
								<span className="pw-turn-web">
									<IconGlobeOutline14 size={13} aria-hidden="true" />
									{turnWeb.sources.length > 0 ? (
										<>
											<span className="pw-turn-web-label">{turnWeb.hasSearch ? t.stepWebSearched : t.stepWebFetched}</span>
											<WebSourcesTrigger
												sources={turnWeb.sources}
												expanded={turnSourcesOpen}
												onToggle={() => setTurnSourcesOpen((v) => !v)}
											/>
										</>
									) : (
										<button
											type="button"
											className="pw-turn-web-btn"
											onClick={() => setProcessOpen(true)}
										>
											{turnWeb.hasSearch ? t.stepWebSearched : t.stepWebFetched}
										</button>
									)}
								</span>
							)}
						</div>
					)}
					{hasCollapsibleSteps && (processCollapsed || flatRun !== null) && turnSourcesOpen && turnWeb.sources.length > 0 && (
						<WebSourcesPanel sources={turnWeb.sources} />
					)}
					{hasCollapsibleSteps && (
					<div className="pw-turn-body" data-collapsed={processCollapsed || undefined} inert={processCollapsed || undefined} aria-hidden={processCollapsed || undefined}>
						<div className="pw-turn-body-inner">
							{skill && <SkillStep name={skill.name} args={skill.args} />}
							{contextFiles?.map((resource, i) => (
								<ContextStep key={`ctx-${typeof resource === "string" ? resource : `${resource.source}-${resource.path}`}-${i}`} resource={resource} cwd={cwd} />
							))}
							{blocks.map((b) => {
							if (b.kind === "item") return <ItemView key={b.item.key} item={b.item} cwd={cwd} onInspectTool={onInspectTool} onOpenFile={onOpenFile} />;
							const open = b === flatRun || expanded.has(b.key);
							return (
								<div key={b.key} className="pw-run" data-open={open || undefined}>
									{/* 整轮只有一组时回合标题就是组头，这里不再重复一行统计 */}
									{b !== flatRun && (
										<SummaryStep
											run={b}
											expanded={open}
											onToggle={() => setExpanded((prev) => {
												const next = new Set(prev);
												if (next.has(b.key)) next.delete(b.key);
												else next.add(b.key);
												return next;
											})}
										/>
									)}
									{open && (
										<div className="pw-phase-body">
											{b.items.map((item) => (
												<ItemView key={item.key} item={item} cwd={cwd} onInspectTool={onInspectTool} onOpenFile={onOpenFile} />
											))}
										</div>
									)}
								</div>
							);
							})}
							{isLast && retryNotice && <RetryStep text={retryNotice} />}
							{turnLive && streamStartedAt && <WorkingStep startedAt={streamStartedAt} outputTokens={outputTokens} workingMessage={workingMessage} />}
						</div>
					</div>
					)}
					{visibleErrors.map((item) => (
						<ItemView key={item.key} item={item} cwd={cwd} onInspectTool={onInspectTool} onOpenFile={onOpenFile} />
					))}
				</div>
			)}
			{finalIdx >= 0 && (
				<FinalAnswer
					message={messages[finalIdx]}
					onFork={onFork}
					showActions={!isStreaming || !isLast}
					turnStartMs={user?.timestamp}
					turnDurationMs={turnDurationMs}
					turnUsage={turnUsage}
					turnProvider={messages[finalIdx]?.provider ?? lastModelMsg?.provider}
					turnModel={messages[finalIdx]?.model ?? lastModelMsg?.model}
					hasProcessAbove={showProcess}
				/>
			)}
		</>
	);
}

/**
 * 最终回答的占位排版：只认 ATX 标题（# ~ ####，围栏代码块里的不算），其余原样成段。
 * 标题输出成 .md 里的 h1-h4，大纲（OutlineRail）照常收得到；没升级的回合也不缺目录项。
 */
function liteAnswerBlocks(text: string): ReactNode[] {
	const out: ReactNode[] = [];
	let para: string[] = [];
	let fence: string | null = null;
	const flush = () => {
		if (para.join("").trim()) out.push(<div key={out.length}>{para.join("\n")}</div>);
		para = [];
	};
	for (const line of text.split("\n")) {
		const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (marker && (!fence || marker.startsWith(fence))) fence = fence ? null : marker.slice(0, 3);
		const heading = fence || marker ? null : /^ {0,3}(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
		if (!heading) {
			para.push(line);
			continue;
		}
		flush();
		const Tag = `h${heading[1].length}` as "h1" | "h2" | "h3" | "h4";
		out.push(<Tag key={out.length}>{heading[2]}</Tag>);
	}
	flush();
	return out;
}

/**
 * 远离视口的回合占位：纯文本近似（无 Markdown/高亮）。
 * DOM 骨架和完整渲染对齐：用户消息带 data-role="user" / data-message-id（跳转定位），
 * 只有最终回答带 data-role="assistant"（大纲只从这里取标题），过程只出一行摘要。
 */
function turnLitePropsEqual(prev: { turn: Turn; messages: WebMessage[] }, next: { turn: Turn; messages: WebMessage[] }): boolean {
	if (prev.turn.key !== next.turn.key || prev.turn.userIndex !== next.turn.userIndex) return false;
	if (prev.turn.assistantIndexes.length !== next.turn.assistantIndexes.length) return false;
	for (let i = 0; i < prev.turn.assistantIndexes.length; i += 1) {
		if (prev.turn.assistantIndexes[i] !== next.turn.assistantIndexes[i]) return false;
	}
	if (prev.turn.extraIndexes.length !== next.turn.extraIndexes.length) return false;
	for (let i = 0; i < prev.turn.extraIndexes.length; i += 1) {
		if (prev.turn.extraIndexes[i] !== next.turn.extraIndexes[i]) return false;
	}
	if (prev.turn.userIndex >= 0 && prev.messages[prev.turn.userIndex] !== next.messages[next.turn.userIndex]) return false;
	for (const k of prev.turn.assistantIndexes) {
		if (prev.messages[k] !== next.messages[k]) return false;
	}
	for (const k of prev.turn.extraIndexes) {
		if (prev.messages[k] !== next.messages[k]) return false;
	}
	return true;
}

const TurnLite = memo(function TurnLiteView({ turn, messages }: { turn: Turn; messages: WebMessage[] }) {
	const { t } = useI18n();
	const user = turn.userIndex >= 0 ? messages[turn.userIndex] : undefined;
	const lastIdx = turn.assistantIndexes[turn.assistantIndexes.length - 1];
	// 占位回合不会是正在流式的那一轮（最后一轮永远完整渲染），所以不用管 isStreaming
	const finalIdx = lastIdx !== undefined && isFinalAnswer(messages[lastIdx]) ? lastIdx : -1;
	const plain = (m: WebMessage) =>
		m.content
			.filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
			.map((c) => c.text)
			.join("\n");
	const userLiteText = user ? (promptTitleText(plain(user)).trim() || (user.content.some((c) => c.type === "image") ? t.outlineImagePrompt : "")) : "";
	return (
		<>
			{user && (
				<div className="group mt-7 flex w-full flex-col items-end first:mt-0" data-role="user" data-message-id={user.id}>
					{userLiteText && (
						<div className="msg-user-bubble pw-turn-lite">
							<div>{userLiteText}</div>
						</div>
					)}
				</div>
			)}
			{turn.assistantIndexes.map((k) => {
				const m = messages[k];
				if (!m) return null;
				const think = m.content.some((c) => c.type === "thinking");
				const tools = m.content.filter((c) => c.type === "toolCall").length;
				const text = plain(m);
				if (k === finalIdx) {
					return (
						<div key={k} className="group w-full" style={{ marginTop: 14 }} data-role="assistant">
							<div className="md pw-turn-lite">{liteAnswerBlocks(text)}</div>
						</div>
					);
				}
				return (
					<div key={k} className="group w-full" style={{ marginTop: 14 }}>
						{(think || tools > 0) && (
							<div className="pw-line" style={{ color: "var(--dsw-label-tertiary)" }}>
								{think && <span>{t.thinkLabel}</span>}
								{think && tools > 0 && <span> · </span>}
								{tools > 0 && (
									<span>
										{t.toolCalls} × {tools}
									</span>
								)}
							</div>
						)}
						{text && (
							<div className="pw-turn-lite">
								<div>{text}</div>
							</div>
						)}
						{m.stopReason === "error" && (
							<div className="pw-line pw-warn-text" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>
								{`${t.modelError}: ${m.errorMessage?.trim() || m.stopReason}`}
							</div>
						)}
					</div>
				);
			})}
			{turn.extraIndexes.map((k) => {
				const m = messages[k];
				if (!m) return null;
				// 占位只出一行：扩展消息的首行，或 `!` 命令本身
				const line = (m.role === "bashExecution" ? `! ${m.bash?.command ?? ""}` : plain(m)).replace(/\s+/g, " ").trim().slice(0, 200);
				return line ? (
					<div key={`x${k}`} className="pw-line" style={{ color: "var(--dsw-label-tertiary)" }}>
						<span className="pw-gist">{line}</span>
					</div>
				) : null;
			})}
		</>
	);
}, turnLitePropsEqual);

const CompactionRow = memo(function CompactionRow({ message }: { message?: WebMessage }) {
	const { t } = useI18n();
	return (
		<div
			className={message ? "pw-line" : "pw-line mt-2"}
			data-role={message?.role}
			data-message-id={message?.id}
			data-compaction={message ? "end" : "start"}
			role={message ? undefined : "status"}
		>
			<IconCompactionOutline16 aria-hidden="true" className="shrink-0" />
			{message ? (
				<span>{message.automaticCompaction ? t.compactedAutomatic : t.compactedTitle}</span>
			) : (
				<span className="pw-shimmer">{t.compacting}</span>
			)}
		</div>
	);
});

const ModelChangeRow = memo(function ModelChangeRow({ message }: { message: WebMessage }) {
	const { t } = useI18n();
	if (!message.modelChange) return null;
	const { from, to } = message.modelChange;
	const label = t.modelChanged.replace(/\{(from|to)\}/g, (_, key) => key === "from" ? from.name : to.name);
	const detail = `${from.provider}/${from.id} → ${to.provider}/${to.id}`;
	const rule = <span aria-hidden="true" className="min-w-1 flex-1 border-t" style={{ borderColor: "var(--dsw-border-l2)" }} />;
	return (
		<div className="pw-line" data-role="modelChange" data-message-id={message.id} style={{ gap: "clamp(4px, 1.25vw, 12px)", lineHeight: 1.5 }}>
			{rule}
			<span className="flex min-w-0 items-center gap-1.5 text-center sm:gap-2">
				<IconCubeOutline16 aria-hidden="true" className="shrink-0" />
				<span className="min-w-0 text-balance [overflow-wrap:anywhere]">{label}</span>
				<span className="flex shrink-0 items-center" title={detail} aria-label={detail} role="img">
					<IconInfoOutline16 size={13} aria-hidden="true" />
				</span>
			</span>
			{rule}
		</div>
	);
});

const BranchSummaryCard = memo(function BranchSummaryCard({ message }: { message: WebMessage }) {
	const { t } = useI18n();
	const [open, setOpen] = useState(false);
	const summary = message.summary?.trim();
	const rule = <span aria-hidden="true" style={{ flex: 1, borderTop: "1px dashed var(--dsw-border-l3)" }} />;
	return (
		<div className="w-full" data-role="summary" data-message-id={message.id} style={{ fontSize: "var(--piweb-chat-font-s)", color: "var(--dsw-label-caption)" }}>
			<div className="flex items-center gap-3">
				{rule}
				<span style={{ flex: "none", color: "var(--dsw-label-secondary)" }}>{t.branchSummaryTitle}</span>
				{rule}
			</div>
			<div className="mt-1 flex flex-wrap items-center justify-center gap-x-2 text-center">
				<span>{t.branchSummaryHint}</span>
				{summary && (
					<button type="button" className="hover:underline" aria-expanded={open} onClick={() => setOpen((value) => !value)} style={{ color: "var(--dsw-label-secondary)" }}>
						{open ? t.hideSummary : t.showSummary}
					</button>
				)}
			</div>
			{open && summary && (
				<div className="mt-2 rounded-xl px-3 py-2" style={{ background: "var(--dsw-hover)", color: "var(--dsw-label-primary)" }}>
					<Markdown text={summary} />
				</div>
			)}
		</div>
	);
});

export const SessionStatsBar = memo(function SessionStatsBar({
	stats,
}: {
	stats: WebStats | null;
}) {
	const { t } = useI18n();
	if (!stats || stats.assistantMessages === 0) return null;
	const groups: string[] = [
		t.statsCounts
			.replace("{turns}", String(stats.userMessages))
			.replace("{steps}", String(stats.assistantMessages)),
	];
	const durations: string[] = [];
	if (stats.llmMs > 0) durations.push(`LLM ${fmtDuration(stats.llmMs)}`);
	if (stats.toolMs > 0) durations.push(`${t.toolCalls} ${fmtDuration(stats.toolMs)}`);
	if (durations.length) groups.push(durations.join(" · "));
	const speeds: string[] = [];
	if (stats.ttftSteps > 0) speeds.push(`${t.ttftAverage} ${fmtDuration(stats.ttftMs / stats.ttftSteps)}`);
	if (stats.decodeMs > 0) speeds.push(`${fmtThroughput(stats.decodeTokens / (stats.decodeMs / 1000))} tok/s`);
	if (speeds.length) groups.push(speeds.join(" · "));
	// 计费输入 = 新输入 + 命中缓存 + 写缓存。上游不返回 cacheRead/cacheWrite 时（很多中转与
	// 自建网关只给 prompt_tokens / completion_tokens），缓存命中率恒为 0——那不是「没命中」而是
	// 「没这个数据」，显示 0.00% 会误导，所以整项不显示。
	const billedInput = stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite;
	const cacheReported = stats.tokens.cacheRead > 0 || stats.tokens.cacheWrite > 0;
	if (billedInput > 0 || stats.tokens.output > 0) {
		if (billedInput > 0 && cacheReported) groups.push(`${t.cacheHits} ${fmtPercent((stats.tokens.cacheRead / billedInput) * 100)}`);
		groups.push(`${t.inputTokens} ${fmtTokens(billedInput)} tok · ${t.outputTokens} ${fmtTokens(stats.tokens.output)} tok`);
	}
	const line = groups.join(" | ");
	return (
		// 悬停显示完整统计:自定义浮层固定在统计条上方(原生 title 位置不可控)。
		// 容器只有 544px(内容窄轴下限)而整行实测 959px,所以行本身保持单行 +
		// 省略号:统计条只有 20px 高,折行会把输入卡顶上去(手机上尤其明显)。
		// 想看完的方法有两条 —— 桌面悬停看浮层,手机上由「远程连接」的
		// mobile-fit.css 把这一行改成横向滑动(见 src/lib/remote/assets.json),
		// 所以 544px 里被省略号切掉的部分在手机上是滑得到的。
		<div className="group relative mx-auto mt-1 block w-full px-4 pt-1 text-center">
			<div
				className="pw-stats-line overflow-hidden text-ellipsis whitespace-nowrap"
				style={{ fontSize: "var(--dsh-content-font-size-secondary, 13px)", lineHeight: "20px", color: "var(--dsw-label-caption)" }}
			>
				{line}
			</div>
			<div
				className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 hidden w-max max-w-[90vw] -translate-x-1/2 rounded-xl px-3 py-2 text-left group-hover:block"
				style={{ background: "var(--dsw-glass-popover)", border: "0.5px solid var(--dsw-border-l2)", boxShadow: "var(--dsw-elevation-soft)", fontSize: "var(--dsh-content-font-size-secondary, 13px)", lineHeight: "20px", color: "var(--dsw-label-secondary)" }}
			>
				{line}
			</div>
		</div>
	);
});

type TurnBlockProps = Parameters<typeof TurnBlockView>[0];

/**
 * 回合级跳过：流式期间只有正在变的那条消息身份会变（foldPiWebEvent 只替换被改动的消息），
 * 历史回合用到的数据全部保持身份，于是 200 条消息的会话里历史回合可以整体跳过重渲染。
 */
function turnBlockPropsEqual(prev: TurnBlockProps, next: TurnBlockProps): boolean {
	if (
		prev.cwd !== next.cwd ||
		prev.isLast !== next.isLast ||
		prev.contextFiles !== next.contextFiles ||
		prev.onFork !== next.onFork ||
		prev.onEditMessage !== next.onEditMessage ||
		prev.onInspectTool !== next.onInspectTool ||
		prev.onOpenFile !== next.onOpenFile
	) return false;
	// 流式状态与计数仅对最后一个回合生效；历史回合（!isLast）无需随 isStreaming 切换、
	// outputTokens 增长或新助手步骤整批重绘。
	if (next.isLast && (
		prev.isStreaming !== next.isStreaming ||
		prev.lastAssistantIndex !== next.lastAssistantIndex ||
		prev.retryNotice !== next.retryNotice ||
		prev.streamStartedAt !== next.streamStartedAt ||
		prev.outputTokens !== next.outputTokens ||
		prev.workingMessage !== next.workingMessage
	)) return false;
	// buildTurns 每次重建回合对象：比较内容而不是引用
	if (prev.turn.key !== next.turn.key || prev.turn.userIndex !== next.turn.userIndex) return false;
	if (prev.turn.assistantIndexes.length !== next.turn.assistantIndexes.length) return false;
	if (!prev.turn.assistantIndexes.every((value, index) => value === next.turn.assistantIndexes[index])) return false;
	if (prev.turn.extraIndexes.length !== next.turn.extraIndexes.length) return false;
	if (!prev.turn.extraIndexes.every((value, index) => value === next.turn.extraIndexes[index])) return false;
	const indexes = [prev.turn.userIndex, ...prev.turn.assistantIndexes, ...prev.turn.extraIndexes].filter((index) => index >= 0);
	if (!indexes.every((index) => prev.messages[index] === next.messages[index])) return false;
	// 只比较本回合引用到的工具条目：tools 外层容器每次工具事件都会换身份
	const toolIds: string[] = [];
	for (const index of indexes) {
		for (const part of prev.messages[index]?.content ?? []) {
			const call = part as { type?: string; id?: string };
			if (call.type === "toolCall" && call.id) toolIds.push(call.id);
		}
	}
	// 嵌套调用不在消息里，跟着父调用的 children 走（新增一个子调用会换掉父条目的身份，这里再逐个比子条目）
	for (let i = 0; i < toolIds.length; i += 1) {
		for (const child of next.tools[toolIds[i]]?.children ?? []) if (!toolIds.includes(child)) toolIds.push(child);
	}
	return toolIds.every((id) => prev.tools[id] === next.tools[id]);
}

const TurnBlock = memo(TurnBlockView, turnBlockPropsEqual);

const CHAT_WIDTH_KEY = "piweb.chatContentWidth";
const CHAT_WIDTH_MIN = 480;
const CHAT_WIDTH_MAX = 1200;
/** 回合懒渲染：首屏完整渲染最近 N 回合；距视口 M px 内升级完整渲染 */
const TURN_TAIL_FULL = 8;
const TURN_NEAR_MARGIN = 1800;

function resolveChatWidth(width: number, viewportWidth: number): number {
	const max = Math.max(320, Math.min(CHAT_WIDTH_MAX, viewportWidth - 64));
	return Math.max(Math.min(CHAT_WIDTH_MIN, max), Math.min(width, max));
}

function setChatWidth(root: HTMLElement, width: number | null): void {
	const scope = root.closest<HTMLElement>(".pi-main");
	if (!scope) return;
	if (width === null) {
		scope.style.removeProperty("--dsh-chat-content-width");
		scope.style.removeProperty("--dsh-composer-card-max-width");
		return;
	}
	const resolved = resolveChatWidth(width, root.clientWidth);
	scope.style.setProperty("--dsh-chat-content-width", `${resolved}px`);
	scope.style.setProperty("--dsh-composer-card-max-width", `${resolved + 32}px`);
}

export function ChatWindow({
	messages,
	tools,
	contextFiles,
	cwd,
	onFork,
	onEditMessage,
	isStreaming = false,
	error,
	connected = true,
	onClearError,
	retryNotice,
	compaction,
	onClearCompaction,
	workingMessage,
	stats,
	onOpenTrajectory,
	onOpenFile,
	onOpenPath,
	hasEarlier = false,
	loadingEarlier = false,
	onLoadEarlier,
}: {
	messages: WebMessage[];
	tools: Record<string, ToolCardState>;
	contextFiles?: Array<ContextResource | string>;
	/** 工作区路径：工具行里的命令去掉 cd 前缀、文件路径显示为相对路径 */
	cwd?: string;
	onFork?: (entryId: string) => void;
	isStreaming?: boolean;
	/** 行内错误提示（显示在消息流末尾，替代右下角弹窗） */
	error?: string | null;
	connected?: boolean;
	onClearError?: () => void;
	/** 自动重试通知（轨道内一行，点击展开详情） */
	retryNotice?: string | null;
	compaction?: { phase: "start" | "end"; errorMessage?: string; ts: number } | null;
	onClearCompaction?: () => void;
	/** 扩展覆盖的工作中文案（setWorkingMessage） */
	workingMessage?: string | null;
	/** 会话统计：工作指示里显示本轮输出 token */
	stats?: WebStats | null;
	onOpenTrajectory?: (toolCallId: string) => void;
	/** 在本机编辑器打开工具行涉及的文件 */
	onEditMessage?: (entryId: string, text: string) => void;
	onOpenFile?: (path: string) => void;
	/** 正文行内代码里的路径：用页内文件查看器打开；没给就退回 onOpenFile（本机编辑器） */
	onOpenPath?: (path: string) => void;
	/** 顶部还有更早的消息可通过向上滚动加载 */
	hasEarlier?: boolean;
	/** 正在加载上一页更早的消息 */
	loadingEarlier?: boolean;
	onLoadEarlier?: () => void;
}) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const widthPreference = useRef<number | null>(null);
	const widthDrag = useRef<{ side: "left" | "right"; origin: number; width: number; pointerId: number } | null>(null);
	const stickToBottom = useRef(true);
	/** 上一次滚动事件时的 scrollTop：比它小就是在往上走（用户翻看、大纲 / 搜索跳转） */
	const lastScrollTop = useRef(0);
	// 流式正文逐帧变高时据此决定要不要跟着贴底（见 chat/chat-scroll）
	const chatScroll = useMemo<ChatScroll>(() => ({
		shouldPin: () => stickToBottom.current,
		pin: () => {
			const node = scrollRef.current;
			if (node) node.scrollTop = node.scrollHeight;
		},
	}), []);
	useChatReadingAnchor(rootRef, scrollRef, chatScroll.shouldPin);
	// 正文里可点击的文件路径（见 chat/markdown-actions）：只认当前工作区内的相对路径，
	// 点开走页内文件查看器（不离开页面，路径不存在时查看器自己会报「文件不存在」）。
	const markdownActions = useMemo<MarkdownActions>(() => ({ openFile: onOpenPath ?? onOpenFile, workspaceCwd: cwd }), [onOpenPath, onOpenFile, cwd]);
	const { t } = useI18n();
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const saved = Number(safeLocalStorage.getItem(CHAT_WIDTH_KEY));
		widthPreference.current = Number.isFinite(saved) && saved >= CHAT_WIDTH_MIN ? saved : null;
		const syncWidth = () => setChatWidth(root, window.innerWidth <= 840 ? null : widthPreference.current);
		const observer = new ResizeObserver(syncWidth);
		observer.observe(root);
		window.addEventListener("resize", syncWidth);
		syncWidth();
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", syncWidth);
			setChatWidth(root, null);
		};
	}, []);
	// 脱离底部后累计的新内容条数（回到底部按钮上的角标）
	const [unseen, setUnseen] = useState(0);
	/** 是否已离开底部（state 版：ref 变化不会触发渲染，静态会话翻页时按钮出不来） */
	const [awayFromBottom, setAwayFromBottom] = useState(false);
	const prevLenRef = useRef(messages.length);
	// 本轮开始时间：工作指示的计时基准。以本轮用户消息的时间戳为准（中途打开页面也能显示真实已用时长），没有就取现在
	const lastUserTs = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "user") return messages[i].timestamp;
		return undefined;
	}, [messages]);
	const [streamStartedAt, setStreamStartedAt] = useState<number | null>(null);
	useEffect(() => {
		setStreamStartedAt((prev) => (isStreaming ? prev ?? (lastUserTs && Date.now() - lastUserTs < 6 * 3600_000 ? lastUserTs : Date.now()) : null));
	}, [isStreaming, lastUserTs]);
	const lastAssistantIndex = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === "assistant") return i;
		return -1;
	}, [messages]);
	const turns = useMemo(() => buildTurns(messages), [messages]);
	const imageToolsCacheRef = useRef<{ messages: WebMessage[]; value: Record<string, ToolCardState>; empty: boolean } | null>(null);
	const imageTools = useMemo(() => {
		const cached = imageToolsCacheRef.current;
		if (
			cached &&
			cached.messages.length === messages.length &&
			messages.length > 0 &&
			messages[messages.length - 1].role === "assistant" &&
			cached.messages[cached.messages.length - 1]?.role === "assistant"
		) {
			let prefixUnchanged = true;
			for (let i = 0; i < messages.length - 1; i += 1) {
				if (cached.messages[i] !== messages[i]) {
					prefixUnchanged = false;
					break;
				}
			}
			if (prefixUnchanged) {
				cached.messages = messages;
				return cached.value;
			}
		}
		const computed = imageToolsFromMessages(messages);
		const empty = Object.keys(computed).length === 0;
		imageToolsCacheRef.current = { messages, value: computed, empty };
		return computed;
	}, [messages]);
	const displayTools = useMemo(
		() => (imageToolsCacheRef.current?.empty ? tools : { ...imageTools, ...tools }),
		[imageTools, tools],
	);
	const lastContentTurn = useMemo(() => turns.findLastIndex((turn) => turn.noticeIndex === undefined), [turns]);
	const compactingNow = compaction?.phase === "start";
	const firstUser = useMemo(() => messages.findIndex((m) => m.role === "user"), [messages]);
	// 向上滚动加载更早消息时的滚动位置锚点：插入后把视口留在原处，而不是跳到旧内容顶部。
	const earlierAnchor = useRef<{ height: number; top: number } | null>(null);
	const earlierLength = useRef(messages.length);
	useLayoutEffect(() => {
		const anchor = earlierAnchor.current;
		const scroller = scrollRef.current;
		if (anchor && scroller && messages.length > earlierLength.current) {
			scroller.scrollTop = anchor.top + (scroller.scrollHeight - anchor.height);
			earlierAnchor.current = null;
		}
		earlierLength.current = messages.length;
	}, [messages.length]);

	// ---------- 回合懒渲染 ----------
	// 打开长会话时快照一次性带来上百回合，每回合的 react-markdown + 代码高亮同步执行，
	// 首挂可达数秒（154 回合实测 6.5s）。远离视口的回合先渲染纯文本占位（TurnLite），
	// 滚动进入视口附近再升级完整渲染。升级判定按槽元素实measure位置计算（scroll 驱动），
	// 不用 IntersectionObserver：占位槽无 CV 时几何虽真实，但 IO 的隐式 root/rootMargin
	// 在托管 webview 等环境里行为不稳，scroll 驱动的位置判定是确定性的。
	//
	// 向前加载历史（prepend）会让所有原回合的数组下标整体右移：
	// 用单调逻辑坐标 `logicalIndex = origin + ti` 取代裸数组下标，每次前插 N 个回合就把
	// origin 左移 N，使尾部完整区起点（tailLogicalStart）与已升级集合（nearTurns）继续精准
	// 指向同一批原回合，新前插的历史回合留在占位态，直到滚近视口才按需升级。
	const [nearTurns, setNearTurns] = useState<Set<number>>(() => new Set());
	const nearTurnsRef = useRef(nearTurns);
	nearTurnsRef.current = nearTurns;
	const lazyWindowRef = useRef<{
		messages: WebMessage[] | null;
		origin: number;
		tailLogicalStart: number | null;
		firstAnchor: { msg: WebMessage; id?: string; role: WebMessage["role"]; timestamp?: number } | null;
		turnCount: number;
	}>({ messages: null, origin: 0, tailLogicalStart: null, firstAnchor: null, turnCount: 0 });
	if (lazyWindowRef.current.messages !== messages) {
		const prev = lazyWindowRef.current;
		const anchorOfTurn = (turn: Turn | undefined) => {
			if (!turn) return null;
			const idx = turn.noticeIndex ?? (turn.userIndex >= 0 ? turn.userIndex : turn.assistantIndexes[0] ?? turn.extraIndexes[0]);
			if (idx === undefined || idx < 0 || idx >= messages.length) return null;
			const msg = messages[idx];
			return { msg, id: msg.id, role: msg.role, timestamp: msg.timestamp };
		};
		const turnContainsAnchor = (turn: Turn, anchor: { msg: WebMessage; id?: string; role: WebMessage["role"]; timestamp?: number }) => {
			const matchIndex = (idx: number | undefined) => {
				if (idx === undefined || idx < 0 || idx >= messages.length) return false;
				const msg = messages[idx];
				if (msg === anchor.msg) return true;
				if (anchor.id && msg.id) return msg.id === anchor.id && msg.role === anchor.role;
				return !anchor.id && !msg.id && anchor.timestamp !== undefined && msg.timestamp === anchor.timestamp && msg.role === anchor.role;
			};
			if (matchIndex(turn.noticeIndex) || matchIndex(turn.userIndex)) return true;
			return turn.assistantIndexes.some(matchIndex) || turn.extraIndexes.some(matchIndex);
		};
		let origin = prev.origin;
		let tailLogicalStart = prev.tailLogicalStart;
		if (turns.length === 0) {
			origin = 0;
			tailLogicalStart = null;
		} else {
			let prependedTurns = 0;
			if (prev.firstAnchor && turns.length > prev.turnCount && !turnContainsAnchor(turns[0], prev.firstAnchor)) {
				const maxShift = turns.length - prev.turnCount;
				for (let k = 1; k <= maxShift; k += 1) {
					if (turnContainsAnchor(turns[k], prev.firstAnchor)) {
						prependedTurns = k;
						break;
					}
				}
			}
			if (prependedTurns > 0) origin -= prependedTurns;
			if (tailLogicalStart === null || tailLogicalStart > origin + turns.length) {
				tailLogicalStart = origin + Math.max(0, turns.length - TURN_TAIL_FULL);
			}
		}
		lazyWindowRef.current = {
			messages,
			origin,
			tailLogicalStart,
			firstAnchor: anchorOfTurn(turns[0]),
			turnCount: turns.length,
		};
	}
	const turnOrigin = lazyWindowRef.current.origin;
	const tailLogicalStart = lazyWindowRef.current.tailLogicalStart;
	const slotElsRef = useRef(new Map<number, HTMLElement>());
	const anchorRef = useRef<{ index: number; top: number } | null>(null);
	const upgradeCheckRef = useRef(0);
	const scheduleUpgradeCheck = useCallback(() => {
		if (upgradeCheckRef.current) return;
		upgradeCheckRef.current = requestAnimationFrame(() => {
			upgradeCheckRef.current = 0;
			const scroller = scrollRef.current;
			if (!scroller) return;
			const top = -TURN_NEAR_MARGIN;
			const bottom = window.innerHeight + TURN_NEAR_MARGIN;
			const viewTop = scroller.getBoundingClientRect().top;
			// 历史前插后新旧槽挂载顺序可能交错：按回合槽序号排序，保证二分查找严格单调。
			const slots = [...slotElsRef.current.entries()].sort((a, b) => a[0] - b[0]);
			let lo = 0;
			let hi = slots.length;
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (slots[mid][1].getBoundingClientRect().bottom > top) hi = mid;
				else lo = mid + 1;
			}
			const origin = lazyWindowRef.current.origin;
			const fresh: number[] = [];
			for (let i = lo; i < slots.length; i += 1) {
				const [index, el] = slots[i];
				const rect = el.getBoundingClientRect();
				if (rect.top > bottom) break;
				const logicalIndex = origin + index;
				if (nearTurnsRef.current.has(logicalIndex)) continue;
				fresh.push(logicalIndex);
			}
			if (!fresh.length) return;
			// 锚点只在非贴底、且浏览器不支持滚动锚定时才会用到，避免白测一次布局。
			// 仍按真正的视口上沿找，不看 1800px 的预升级边界：后者只是加载范围，不是阅读位置。
			let anchor: { index: number; top: number } | null = null;
			if (!stickToBottom.current && slots.length) {
				let start = lo;
				let end = slots.length;
				while (start < end) {
					const mid = (start + end) >> 1;
					if (slots[mid][1].getBoundingClientRect().bottom > viewTop) end = mid;
					else start = mid + 1;
				}
				const entry = slots[start];
				if (entry) anchor = { index: entry[0], top: entry[1].getBoundingClientRect().top };
			}
			anchorRef.current = anchor;
			setNearTurns((prev) => {
				const next = new Set(prev);
				for (const logicalIndex of fresh) next.add(logicalIndex);
				return next;
			});
		});
	}, []);
	useLayoutEffect(() => {
		// 升级提交后（绘制前）。贴底状态下直接重新贴底：升级常发生在视口下方，会把底部推远。
		// 否则视口上方的回合变高会把正在看的内容往下顶。Chrome / Edge / Firefox 的滚动锚定
		// 会自己补偿，而且不打断平滑滚动（大纲跳转、搜索定位）；这里再写 scrollTop 反而会
		// 打断它们。只有不支持锚定的浏览器（Safari）才按锚点槽的位移手动补偿。
		const anchor = anchorRef.current;
		anchorRef.current = null;
		const scroller = scrollRef.current;
		if (!scroller) return;
		if (stickToBottom.current) {
			scroller.scrollTop = scroller.scrollHeight;
			return;
		}
		if (!anchor || (typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto"))) return;
		const el = slotElsRef.current.get(anchor.index);
		const delta = el ? el.getBoundingClientRect().top - anchor.top : 0;
		if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
	}, [nearTurns]);
	// 快照到达 / 跳转（scrollIntoView、回到底部）后的初次判定；滚动中的判定挂在 onScroll 上
	useEffect(() => {
		scheduleUpgradeCheck();
	}, [scheduleUpgradeCheck, messages.length]);
	const registerSlot = useCallback((index: number, el: HTMLElement | null) => {
		if (!el) {
			slotElsRef.current.delete(index);
			return;
		}
		slotElsRef.current.set(index, el);
	}, []);
	const slotCbRef = useRef(new Map<number, (el: HTMLElement | null) => void>());
	const slotRef = useCallback((index: number) => {
		let cb = slotCbRef.current.get(index);
		if (!cb) {
			cb = (el) => registerSlot(index, el);
			slotCbRef.current.set(index, cb);
		}
		return cb;
	}, [registerSlot]);
	useEffect(() => {
		if (slotCbRef.current.size <= turns.length) return;
		for (const key of slotCbRef.current.keys()) {
			if (key >= turns.length) slotCbRef.current.delete(key);
		}
	}, [turns.length]);
	const isNear = useCallback(
		(index: number) => {
			const logicalIndex = turnOrigin + index;
			return logicalIndex >= (tailLogicalStart ?? 0) || nearTurns.has(logicalIndex);
		},
		[nearTurns, turnOrigin, tailLogicalStart],
	);

	useEffect(() => {
		const grew = messages.length > prevLenRef.current;
		prevLenRef.current = messages.length;
		if (!stickToBottom.current) {
			if (grew) setUnseen((n) => n + 1);
			return;
		}
		const frame = requestAnimationFrame(() => {
			const node = scrollRef.current;
			if (node) node.scrollTop = node.scrollHeight;
		});
		return () => cancelAnimationFrame(frame);
	}, [messages, tools, error, connected, retryNotice, compaction, isStreaming]);

	const scrollToBottom = () => {
		const node = scrollRef.current;
		if (node) node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
		stickToBottom.current = true;
		setAwayFromBottom(false);
		setUnseen(0);
	};

	return (
		<div ref={rootRef} className="relative flex h-full min-h-0 flex-col">
			{(["left", "right"] as const).map((side) => (
				<div
					key={side}
					className="piweb-conversation-width-handle"
					data-side={side}
					role="separator"
					aria-orientation="vertical"
					aria-label={t.chatWidthHandle}
					tabIndex={0}
					onPointerDown={(event) => {
						if (event.button !== 0 || !rootRef.current) return;
						event.preventDefault();
						const width = widthPreference.current ?? Math.max(580, Math.min(rootRef.current.clientWidth * 0.66, 760));
						widthDrag.current = { side, origin: event.clientX, width, pointerId: event.pointerId };
						event.currentTarget.setPointerCapture(event.pointerId);
						event.currentTarget.dataset.dragging = "true";
					}}
					onPointerMove={(event) => {
						const drag = widthDrag.current;
						if (!drag || drag.pointerId !== event.pointerId || !rootRef.current) return;
						const delta = (event.clientX - drag.origin) * (side === "right" ? 2 : -2);
						drag.width = resolveChatWidth((widthPreference.current ?? drag.width) + delta, rootRef.current.clientWidth);
						drag.origin = event.clientX;
						widthPreference.current = drag.width;
						setChatWidth(rootRef.current, drag.width);
					}}
					onPointerUp={(event) => {
						const drag = widthDrag.current;
						if (!drag || drag.pointerId !== event.pointerId) return;
						widthDrag.current = null;
						event.currentTarget.removeAttribute("data-dragging");
						if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
						if (rootRef.current) {
							const width = resolveChatWidth(drag.width, rootRef.current.clientWidth);
							widthPreference.current = width;
							safeLocalStorage.setItem(CHAT_WIDTH_KEY, String(width));
							setChatWidth(rootRef.current, width);
						}
					}}
					onPointerCancel={(event) => {
						event.currentTarget.removeAttribute("data-dragging");
						widthDrag.current = null;
						if (rootRef.current) setChatWidth(rootRef.current, widthPreference.current);
					}}
					onLostPointerCapture={(event) => {
						event.currentTarget.removeAttribute("data-dragging");
						if (widthDrag.current) {
							widthDrag.current = null;
							if (rootRef.current) setChatWidth(rootRef.current, widthPreference.current);
						}
					}}
					onWheel={(event) => scrollRef.current?.scrollBy({ top: event.deltaY })}
					onKeyDown={(event) => {
						if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && rootRef.current) {
							event.preventDefault();
							const delta = event.key === "ArrowRight" ? 24 : -24;
							const width = resolveChatWidth((widthPreference.current ?? rootRef.current.clientWidth * 0.64) + delta, rootRef.current.clientWidth);
							widthPreference.current = width;
							safeLocalStorage.setItem(CHAT_WIDTH_KEY, String(width));
							setChatWidth(rootRef.current, width);
						}
					}}
				/>
			))}
			<ChatScrollContext.Provider value={chatScroll}>
				<MarkdownActionsProvider value={markdownActions}>
				<div
					ref={scrollRef}
					className="pw-chat-scroll min-h-0 flex-1 overflow-y-auto"
					// Windows 经典滚动条出现/消失会改变正文宽度，整段重新折行；
					// 预留稳定槽位，流式内容刚超过一屏时不会横向抖一下。
					style={{ scrollbarGutter: "stable", overscrollBehavior: "contain" }}
					role="log"
					aria-live="polite"
					aria-relevant="additions"
					onScroll={(event) => {
						const node = event.currentTarget;
						const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
						const atBottom = distance < 96;
						// 往上走就立刻松开贴底，不等离底 96px：流式正文每帧都会贴一次底，
						// 大纲 / 搜索的平滑跳转刚起步、还在 96px 以内时就会被拽回去。
						// 已经在最底下（内容变短被浏览器夹回来）不算往上翻。
						const movedUp = node.scrollTop < lastScrollTop.current - 1 && distance > 2;
						lastScrollTop.current = node.scrollTop;
						if (movedUp) stickToBottom.current = false;
						else stickToBottom.current = atBottom;
						const nextAway = !atBottom;
						setAwayFromBottom((prev) => (prev === nextAway ? prev : nextAway));
						if (atBottom) setUnseen((n) => (n === 0 ? 0 : 0));
						// 滚到顶部附近时自动加载上一页更早的消息（无限滚动，不再有按钮）。
						if (node.scrollTop < 80 && hasEarlier && !loadingEarlier) {
							earlierAnchor.current = { height: node.scrollHeight, top: node.scrollTop };
							onLoadEarlier?.();
						}
						scheduleUpgradeCheck();
					}}
				>
					<div className="mx-auto flex w-full flex-col px-4 pt-6 pb-1.5" style={{ maxWidth: "var(--dsh-chat-content-width)" }}>
						{loadingEarlier && (
							<div className="mx-auto mb-2 flex items-center gap-2" role="status">
								<span
									className="piweb-spin"
									style={{ width: 14, height: 14, borderRadius: "50%", border: "2px solid var(--dsw-border-l3)", borderTopColor: "var(--dsw-accent)", display: "inline-block" }}
									aria-label="loading earlier messages"
								/>
								<span style={{ color: "var(--dsw-label-secondary)", fontSize: "var(--dsh-ui-font-sm)" }}>{t.loadingEarlierMessages}</span>
							</div>
						)}
						{turns.map((turn, ti) => {
							const notice = turn.noticeIndex === undefined ? undefined : messages[turn.noticeIndex];
							const precedingNotice = turns[ti - 1]?.noticeIndex;
							const compactSpacing = notice?.summaryKind === "compaction" ||
								(turn.userIndex < 0 && precedingNotice !== undefined && messages[precedingNotice].summaryKind === "compaction");
							return (
								<div key={turn.key} data-turn-slot={ti} ref={slotRef(ti)} className={compactSpacing ? "mt-2 first:mt-0" : "mt-7 first:mt-0"}>
									{notice?.role === "modelChange" ? (
										<ModelChangeRow message={notice} />
									) : notice?.summaryKind === "compaction" ? (
										<CompactionRow message={notice} />
									) : notice ? (
										<BranchSummaryCard message={notice} />
									) : isNear(ti) ? (
										<TurnBlock
											turn={turn}
											messages={messages}
											tools={displayTools}
											cwd={cwd}
											isStreaming={isStreaming}
											isLast={ti === lastContentTurn}
											lastAssistantIndex={lastAssistantIndex}
											contextFiles={turn.userIndex >= 0 && turn.userIndex === firstUser ? contextFiles : undefined}
											retryNotice={retryNotice}
											streamStartedAt={compactingNow ? null : streamStartedAt}
											outputTokens={stats?.tokens.output}
											workingMessage={workingMessage}
											onFork={onFork}
											onEditMessage={onEditMessage}
											onInspectTool={onOpenTrajectory}
											onOpenFile={onOpenFile}
										/>
									) : (
										<TurnLite turn={turn} messages={messages} />
									)}
								</div>
							);
						})}
						{/* 还没有任何消息就已在流式（极少见）：单独给一条工作指示 */}
						{isStreaming && !compactingNow && streamStartedAt && lastContentTurn < 0 && (
							<div className="pw-turn">
								<WorkingStep startedAt={streamStartedAt} outputTokens={stats?.tokens.output} workingMessage={workingMessage} />
							</div>
						)}
						{/* 重连提示：跟随消息流显示在最后一条输出下面 */}
						{!connected && (
							<div className="mt-3 flex justify-center">
								<div
									className="rounded-full px-3 py-1"
									style={{ fontSize: "var(--piweb-chat-font-t)", color: "var(--dsw-label-caption)", border: "0.5px dashed var(--dsw-border-l3)" }}
								>
									{t.reconnecting}
								</div>
							</div>
						)}
						{compactingNow && <CompactionRow />}
						{compaction?.phase === "end" && compaction.errorMessage && (
							<div className="mt-3 flex justify-center" role="status">
								<div className="pw-toast-card pw-toast-info flex items-center gap-2.5" style={{ fontSize: "var(--piweb-chat-font-s)" }}>
									<span className="pw-toast-icon" aria-hidden="true">i</span>
									<span className="pw-toast-body">{`${t.compactionFailed}: ${compaction.errorMessage}`}</span>
									<button type="button" onClick={onClearCompaction} aria-label={t.close} className="icon-btn pw-toast-close">×</button>
								</div>
							</div>
						)}
						{error && (
							<div className="mt-3 flex justify-center">
								<ErrorToast message={error} onDismiss={onClearError} fontSize="var(--piweb-chat-font-s)" />
							</div>
						)}
					</div>
				</div>
				</MarkdownActionsProvider>
			</ChatScrollContext.Provider>
			{/* 右侧按天时间线导航：一天一条胶囊/圆点，悬停展开该天的对话清单，点击平滑跳转 */}
			<OutlineRail
				scrollRef={scrollRef}
				revision={`${messages.length}:${nearTurns.size}:${isStreaming ? 1 : 0}`}
				messages={messages}
				turns={turns}
				hasEarlier={hasEarlier}
				loadingEarlier={loadingEarlier}
				onLoadEarlier={onLoadEarlier}
			/>
			{/* 脱离底部时的“回到底部”浮钮（Bencho Slingshot 弹性光座 + 粒子微动效）：与输入框卡片同轴，挂在右上角顶部 */}
			{(unseen > 0 || awayFromBottom) && (
				<div
					className="pointer-events-none absolute inset-x-0 bottom-2 mx-auto flex w-full justify-end"
					style={{ maxWidth: "var(--dsh-composer-card-max-width)" }}
				>
					<button
						type="button"
						className="pw-slingshot-btn pointer-events-auto relative flex h-9 w-9 items-center justify-center rounded-full"
						onClick={scrollToBottom}
						title={t.backToBottom}
					>
						<svg className="sls-svg" viewBox="-12 -12 40 40" fill="none" aria-hidden="true">
							<g className="sls-dust">
								<line x1="8" y1="-6" x2="8" y2="-10" strokeWidth="1.4" />
								<line x1="21" y1="-2" x2="24" y2="-5" strokeWidth="1.4" />
								<line x1="-5" y1="-2" x2="-8" y2="-5" strokeWidth="1.4" />
								<line x1="23" y1="8" x2="27" y2="8" strokeWidth="1.4" />
								<line x1="-7" y1="8" x2="-11" y2="8" strokeWidth="1.4" />
							</g>
						</svg>
						{/* 向下箭头 */}
						<svg className="sls-arrow" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
							<path d="M8 3.5v9M4.5 9L8 12.5 11.5 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
						</svg>
						{unseen > 0 && (
							<span
								className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1"
								style={{ fontSize: 10, fontWeight: 600, background: "var(--dsw-accent)", color: "#fff" }}
							>
								{unseen > 99 ? "99+" : unseen}
							</span>
						)}
					</button>
				</div>
			)}
		</div>
	);
}
