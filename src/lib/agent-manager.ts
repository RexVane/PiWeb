/**
 * agent-manager：AgentSession 池 + pi 事件 → Web 事件翻译 + SSE 订阅管理。
 * 打开会话即惰性冷启动（createAgentSession），空闲回收，事件先快照后增量。
 */
import { imageFileName } from "./chat/image-attachment";
import { closeSync, existsSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AgentSession, AgentSessionEvent, ExtensionCommandContextActions, SessionEntry, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import {
ExtensionRunner,
ModelRegistry,
SettingsManager,
createBashToolDefinition,
createEditToolDefinition,
createFindToolDefinition,
createGrepToolDefinition,
createLsToolDefinition,
createPowerShellToolDefinition,
createReadToolDefinition,
createWriteToolDefinition,
formatSkillsForPrompt,
generateUnifiedPatch,
} from "@earendil-works/pi-coding-agent";
import {
	getResourceLoader,
	createSessionResourceLoader,
	resourceLoaderVersion,
	resourceLoaderIsStale,
	getSettingsManager,
	getAgentDir,
	invalidateResourceFingerprintCache,
	peekResourceLoader,
	refreshModelRuntimeIfFilesChanged,
	refreshResourceLoaderIfStale,
	refreshSettingsManagerIfStale,
	resolveProjectTrust,
	resourceLoaderReady,
	withResourceLock,
	SessionManager,
	createAgentSession,
	getModelRuntime,
	refreshModelRuntime,
	openSessionManager,
	encodeSessionId,
} from "./pi";
import { watchWorkspaceResources } from "./resource-fingerprint";
import { createExtensionUiBridge, type ExtensionUiBridge } from "./extension-ui";
import { createPiTerminalExtension, PI_TERMINAL_TOOLS } from "./pi-terminal-extension";
import { createPiMemoryExtension, PI_MEMORY_TOOLS } from "./pi-memory-extension";
import { normalizeTerminalScopeKey } from "./terminal-types";
import { createSessionModelRuntime, clearSessionModelProviders, releaseSessionModelRuntime } from "./session-model-runtime";
import type { GrowthTracker } from "./growth-tracker";
import { userTurnsFromEntries } from "./growth-turns";
import { historyPage, previewMessage, recentTrajectory, MAX_VISIBLE_MESSAGES, type HistoryPage } from "./chat/web-history";
import { recycleTemporaryDirectory } from "./recycle-temporary";
import { projectedContextUsage } from "./session/metrics";
import { TrajLedger, buildTrajectoryFromEntries, toolStepPreview, toTrajTokens } from "./trajectory";
import { sanitizeToolOutput } from "./text-sanitize";
import { redactJsonl, redactSecrets } from "./secret-redaction";
import { isAbortMessage, isCancellationError } from "./chat/cancellation";
import { isClaudeTaskNotification } from "./chat/task-notification";
import { SessionDiskTracker } from "./session-disk-sync";
import { BoundaryError, resolveModelPath, resolveSessionPath } from "./path-security";
import { clampThinkingLevelTo, newSessionThinkingLevel } from "./thinking-level";
import { canonicalWorkspacePath, setGrowthInitConsent } from "./workspace-store";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { onThinkingCapabilitiesChanged } from "./automatic-thinking";
import { editSessionQueue, sessionQueueState, QueueEditError } from "./session-queue";
import { JsoncSettingsStorage } from "./jsonc-settings-storage";
import { buildEffectiveContext, type BuildEffectiveContextInput, type EffectiveContextResponse, type EffectiveModelRef } from "./effective-context";
import { registerActiveSessionRuntime } from "./active-session-registry";
import type {
	AgentCommand,
	ContextBreakdown,
	ContextResource,
	GrowthRound,
	TrajEntry,
	WebEvent,
	WebMessage,
	WebModelReference,
	WebNestedCall,
	WebRoutedModel,
	WebSnapshot,
	WebStats,
} from "./types";

const IDLE_MS = 10 * 60 * 1000;
const MAX_ACTIVE = 6;
const MAX_COLD_SESSIONS = 64;
const MAX_HOT_SESSIONS = 24;
const BUFFER_CAP = 400;
const SHUTDOWN_TIMEOUT_MS = 5_000;
/** 外来写入重载后，这么久之内连上的快照都带着提示 */
const EXTERNAL_RELOAD_NOTICE_MS = 60_000;
/** 工具调用参数流出期间，同一个调用最多这么久推一次进度（参数可能是整份文件，逐 token 推没有意义） */
const TOOLCALL_PROGRESS_MIN_INTERVAL_MS = 120;
/** 参数进度里每个字符串值最多带这么多字符：工具行只用得上路径 / 命令开头，完整参数随后到达 */
const TOOLCALL_ARG_PREVIEW_CHARS = 2_000;
/** `!` 命令的输出增量：攒到这么久再推一次，避免刷屏的命令每行一帧 */
const BASH_OUTPUT_FLUSH_MS = 80;

export interface Managed {
	viewerAvailable?: () => boolean;
	headless?: boolean;
	sessionPath: string;
	cwd: string;
	sm: SessionManager;
	session: AgentSession | null;
	creating: Promise<AgentSession> | null;
	subscribers: Set<(seq: number, json: string) => void>;
	/** 长轮询的浏览器在两次请求之间没有订阅，到这个时间点之前仍算有人在看（见 holdViewer） */
	viewerGraceUntil?: number;
	/** 本轮已排队推送上下文分项（publishContextBreakdown 合并同一轮的多次触发） */
	breakdownQueued?: boolean;
	buffer: { seq: number; json: string }[];
	seq: number;
	/**
	 * 这一份 Managed 的身份，拼进 SSE 事件 id（`<epoch>.<seq>`）。
	 * seq 每次重新注册（服务重启、空闲回收后再打开）都从 0 数起，光凭 seq 续传
	 * 会把旧连接的 Last-Event-ID 对到新一轮的事件上。
	 */
	epoch: string;
	ledger: TrajLedger;
	lastActive: number;
	stopping?: Promise<boolean>;
	stopFailed?: boolean;
	/** 会话还在冷启动时用户就点了停止：这次提交在交给 SDK 之前放弃 */
	submissionCancelled?: boolean;
	commandRunning?: boolean;
	/** 后台异步拍生长基线：不在发消息前阻塞，只在改动类工具真正执行前短暂等它收尾。 */
	growthPrepare?: Promise<void>;
	/**
	 * SDK / 扩展要求打开的工具（defaultTools 里的 +codemode、MCP 打开的 codemode、tool_search 载入的工具…）。
	 * reload 重建会话时保留用户或扩展已激活的 opt-in 工具。
	 */
	requestedTools: Set<string>;
	deactivatedTools?: Set<string>;
	resourceVersion: number;
	resourceReloadPending: boolean;
	resourceReloading: boolean;
	promptSubmitting: boolean;
	runActive: boolean;
	disposed: boolean;
	inflightId?: string;
	inflightIndex?: number;
	messageIds: WeakMap<object, string>;
	/** 用户在本会话里最后一次显式选择的思考级别；切模型后按新模型就近钳制重新应用，不让选择被 SDK 带丢 */
	desiredThinkingLevel?: string;
	/** 会话打开时磁盘上已记录过 thinking_level_change（不随设置默认值变更覆盖） */
	hasPersistedThinking?: boolean;
	/** Ref-counted resource/settings watcher handle while SSE subscribers are attached */
	resourceWatchUnsub?: () => void;
	/** Suppress transient SDK thinking_level_changed broadcasts while applying an atomic model/thinking update. */
	suppressThinkingPublish?: boolean;
	modelSelection?: Promise<CommandResult>;
	/** 仅在下一条用户消息被受理时，把连续切换合并成一条时间线记录。 */
	pendingModelChange?: { from: WebModelReference; to: WebModelReference };
	compactionStartedAt?: number;
	/** 正在流式生成、尚未进入 session.messages 的助手消息（SDK 的共享 partial 对象）；中途订阅的快照要带上它 */
	inflight: unknown | null;
	/** 扩展界面请求桥（select/confirm/input/notify → 浏览器） */
	ui: ExtensionUiBridge | null;
	/** 项目生长：影子仓库快照的触发器（首个会话事件时创建，dispose 时释放） */
	growth: GrowthTracker | null;
	/** JSONL 已核对到的字节位置（总在整行末尾）；之后多出来的行要看是不是别的进程写的（见 externalEntryCount） */
	diskSize: number;
	diskTracker?: SessionDiskTracker;
	/** 已发现、还没重载进来的外来条目数（终端 pi 同时在写这个会话） */
	externalEntries: number;
	/** 这一份是因外来写入从磁盘重载出来的：快照带上，前端提示一次 */
	externalReload?: { entries: number; at: number };
	/**
	 * 这份会话是扩展命令换出来的（ctx.newSession / fork / switchSession）：首次启动时
	 * session_start 带上来由和上一个会话，扩展据此区分「新开」与「普通启动」。用一次就清。
	 */
	sessionStart?: Pick<SessionStartEvent, "reason" | "previousSessionFile">;
	/** 正在流出参数的工具调用上次推进度的时间（contentIndex → ms），每条助手消息开始时清空 */
	toolCallProgressAt?: Map<number, number>;
	/** 上次推给前端的路由模型（provider/id/档位拼的键）：没变就不重复推 */
	routedModelKey?: string;
	/** 扩展调了 ctx.shutdown()：等本轮收尾后回收这份热会话 */
	shutdownRequested?: boolean;
	/** 用户的 `!` 命令正在跑：算忙（不回收、不重载），停止按钮能中断它 */
	bashActive?: boolean;
	/** A user shell command is saved by the SDK only after exit. Keep its live message for reconnects. */
	runningBash?: WebMessage;
	/** 可选单回合预算（env 显式开启时才有）：步数 / 时长 / token 上限 */
	budget?: AgentBudgetState;
}

const globalForAgentManager = globalThis as typeof globalThis & {
	__piWebSessions?: Map<string, Managed>;
	__piWebSessionHooks?: ReturnType<typeof createSessionHookState>;
};
const sessions = globalForAgentManager.__piWebSessions ??= new Map<string, Managed>();

// ---------- 消息投影 ----------

function textOf(content: any): string {
	if (content == null) return "";
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map(textOf).join("");
	if (typeof content === "object") {
		if (typeof content.text === "string") return content.text;
		if (typeof content.thinking === "string") return content.thinking;
	}
	return "";
}

/** 工具结果里模型看不到、但界面要显示的部分：这次调用自己发起的嵌套调用记录（codemode 脚本等） */
function nestedCallsOf(details: unknown): WebNestedCall[] | undefined {
	const calls = (details as { calls?: unknown } | undefined)?.calls;
	if (!Array.isArray(calls) || calls.length === 0) return undefined;
	const out: WebNestedCall[] = [];
	for (const call of calls) {
		if (!call || typeof call !== "object") continue;
		const record = call as Record<string, unknown>;
		if (typeof record.id !== "string" || typeof record.name !== "string") continue;
		out.push({
			id: record.id,
			name: record.name,
			args: record.arguments,
			status: record.status === "ok" || record.status === "error" ? record.status : "unfinished",
			error: typeof record.error === "string" ? record.error : undefined,
			durationMs: typeof record.durationMs === "number" && Number.isFinite(record.durationMs) ? record.durationMs : undefined,
		});
	}
	return out.length ? out : undefined;
}

export function toWebMessage(m: any, entryId?: string): WebMessage {
	if (!m || typeof m !== "object") return { role: "other", content: [] };
	const out: WebMessage = { role: "other", content: [] };
	if (entryId) out.id = entryId;
	else if (typeof m.id === "string") out.id = m.id;
	if (typeof m.timestamp === "number") out.timestamp = m.timestamp;
	// 助手消息完成时刻：实时事件由 message_end 打点，持久消息随投影保留，刷新后耗时不再退化
	if (typeof m.endedAt === "number" && Number.isFinite(m.endedAt)) out.endedAt = m.endedAt;
	const items: WebMessage["content"] = [];
	const content = Array.isArray(m.content) ? m.content : typeof m.content === "string" ? [{ type: "text", text: m.content }] : [];
	for (const c of content) {
		if (!c || typeof c !== "object") continue;
		if (c.type === "text" && typeof c.text === "string") items.push({ type: "text", text: c.text });
		else if (c.type === "thinking" && typeof c.thinking === "string")
			items.push({ type: "thinking", thinking: c.thinking });
		else if (c.type === "toolCall")
			items.push({ type: "toolCall", id: String(c.id ?? ""), name: String(c.name ?? ""), arguments: c.arguments });
		else if (c.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string") {
			const name = imageFileName(c.name);
			items.push({ type: "image", data: c.data, mimeType: c.mimeType, ...(name ? { name } : {}) });
		}
	}
	out.content = items;
	if (m.role === "user") out.role = "user";
	else if (m.role === "assistant") {
		out.role = "assistant";
		out.stopReason = m.stopReason === "error" && isAbortMessage(m.errorMessage) ? "aborted" : m.stopReason;
		out.errorMessage = m.errorMessage ?? undefined;
		if (typeof m.durationMs === "number" && Number.isFinite(m.durationMs) && m.durationMs >= 0) out.durationMs = m.durationMs;
		out.usage = toTrajTokens(m.usage);
		if (m.usage?.cost?.total != null) out.usage = { ...out.usage, cost: { total: m.usage.cost.total } };
		out.model = typeof m.model === "string" ? m.model : undefined;
		out.provider = typeof m.provider === "string" ? m.provider : undefined;
	} else if (m.role === "toolResult") {
		out.role = "toolResult";
		const result = sanitizeToolOutput(textOf(m.content));
		out.content = [{
			type: "toolResult",
			toolCallId: m.toolCallId,
			text: result.text,
			isError: m.isError === true,
			encodingLoss: result.encodingLoss || undefined,
			patch: patchOf(m.details),
			nestedCalls: nestedCallsOf(m.nestedCalls),
		}, ...items.filter((part) => part.type === "image")];
	} else if (m.role === "custom") {
		// 扩展注入的消息（pi.sendMessage）：display: false 的只给模型看，pi 终端也不显示
		if (m.display !== true) return out;
		out.role = "custom";
		out.customType = typeof m.customType === "string" ? m.customType : "";
	} else if (m.role === "bashExecution") {
		out.role = "bashExecution";
		const result = sanitizeToolOutput(typeof m.output === "string" ? m.output : "");
		out.content = [];
		out.bash = {
			command: typeof m.command === "string" ? m.command : "",
			output: result.text,
			exitCode: typeof m.exitCode === "number" ? m.exitCode : undefined,
			cancelled: m.cancelled === true || undefined,
			truncated: m.truncated === true || undefined,
			excludeFromContext: m.excludeFromContext === true || undefined,
		};
	} else if (m.role === "compactionSummary" || m.role === "branchSummary") {
		out.role = "summary";
		out.summaryKind = m.role === "branchSummary" ? "branch" : "compaction";
		out.summary = typeof m.summary === "string" ? m.summary : "";
		if (typeof m.tokensBefore === "number" && Number.isFinite(m.tokensBefore)) out.tokensBefore = m.tokensBefore;
	}
	return out;
}

const AUTO_COMPACTION_ENTRY = "piweb-auto-compaction";
const MODEL_CHANGE_ENTRY = "piweb-model-change";

function automaticCompactionIds(branch: SessionEntry[]): Set<string> {
	const ids = new Set<string>();
	for (const entry of branch) {
		if (entry.type === "custom" && entry.customType === AUTO_COMPACTION_ENTRY && typeof entry.data === "string") ids.add(entry.data);
	}
	return ids;
}

function modelReference(value: unknown): WebModelReference | undefined {
	if (!value || typeof value !== "object") return undefined;
	const { provider, id, name } = value as Partial<WebModelReference>;
	if (typeof provider !== "string" || !provider || typeof id !== "string" || !id) return undefined;
	return { provider, id, name: typeof name === "string" && name.trim() ? name : id };
}

function modelChangeMessage(entry: SessionEntry | undefined): WebMessage | null {
	if (entry?.type !== "custom" || entry.customType !== MODEL_CHANGE_ENTRY) return null;
	const data = entry.data as { from?: unknown; to?: unknown } | undefined;
	const from = modelReference(data?.from);
	const to = modelReference(data?.to);
	if (!from || !to || (from.provider === to.provider && from.id === to.id)) return null;
	return { id: entry.id, role: "modelChange", content: [], timestamp: Date.parse(entry.timestamp), modelChange: { from, to } };
}

/** 落盘条目的 ISO 时间戳就是助手消息完成的真实时刻；仅在消息本身没带 endedAt 且时间合法时回填。 */
function endedAtFromEntry(entry: SessionEntry | undefined, message: WebMessage): number | undefined {
	if (message.role !== "assistant" || message.endedAt !== undefined) return undefined;
	if (entry?.type !== "message" || typeof entry.timestamp !== "string") return undefined;
	const entryEndMs = Date.parse(entry.timestamp);
	if (!Number.isFinite(entryEndMs) || typeof message.timestamp !== "number" || entryEndMs < message.timestamp) return undefined;
	return entryEndMs;
}

/** 会话条目 → 显示消息，包括摘要、可见的扩展消息和 PiWeb 的模型切换记录。 */
function entryToWebMessage(entry: SessionEntry | undefined, automatic?: Set<string>): WebMessage | null {
	if (entry?.type === "message") {
		const message = toWebMessage(entry.message, entry.id);
		const endedAt = endedAtFromEntry(entry, message);
		if (endedAt !== undefined) message.endedAt = endedAt;
		return message;
	}
	if (entry?.type === "custom") return modelChangeMessage(entry);
	if (entry?.type === "custom_message") {
		// display: false 的注入只进模型上下文，pi 终端同样不渲染
		if (entry.display !== true) return null;
		const timestamp = Date.parse(entry.timestamp);
		return toWebMessage({
			role: "custom",
			customType: entry.customType,
			content: entry.content,
			display: true,
			timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
		}, entry.id);
	}
	if (entry?.type !== "compaction" && !(entry?.type === "branch_summary" && entry.summary)) return null;
	const timestamp = Date.parse(entry.timestamp);
	const message = toWebMessage({
		role: entry.type === "compaction" ? "compactionSummary" : "branchSummary",
		summary: entry.summary,
		tokensBefore: entry.type === "compaction" ? entry.tokensBefore : undefined,
		timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
	}, entry.id);
	if (entry.type === "compaction") {
		message.firstKeptEntryId = entry.firstKeptEntryId;
		if (automatic?.has(entry.id)) message.automaticCompaction = true;
	}
	return message;
}

/** 冷会话和只读接口按分支上的记录顺序显示完整聊天历史。 */
export function sessionDisplayMessages(sm: Pick<SessionManager, "getBranch">): WebMessage[] {
	const branch = sm.getBranch();
	const automatic = automaticCompactionIds(branch);
	const messages = branch.flatMap((entry) => {
		const message = entryToWebMessage(entry, automatic);
		return message ? [message] : [];
	});
	return hideImportedTaskNotifications(branch, messages);
}

function isTimelineNotice(entry: SessionEntry): boolean {
	return entry.type === "compaction" || (entry.type === "custom" && entry.customType === MODEL_CHANGE_ENTRY);
}

/** SDK 的热会话消息只包含模型上下文。按持久记录的位置补上聊天里的状态行。 */
function insertTimelineNotices(branch: SessionEntry[], messages: WebMessage[]): WebMessage[] {
	if (!branch.some(isTimelineNotice)) return messages;
	const automatic = automaticCompactionIds(branch);
	const visible = new Set(messages.map((message) => message.id));
	const before = new Map<string, WebMessage[]>();
	let pending: WebMessage[] = [];
	for (const entry of branch) {
		if (isTimelineNotice(entry)) {
			const notice = entryToWebMessage(entry, automatic);
			if (notice) pending.push(notice);
		} else if (pending.length && visible.has(entry.id)) {
			before.set(entry.id, pending);
			pending = [];
		}
	}
	const result: WebMessage[] = [];
	for (const message of messages) {
		if (message.id) result.push(...(before.get(message.id) ?? []));
		result.push(message);
	}
	const persistedEnd = result.findLastIndex((message) => !!message.id) + 1;
	result.splice(persistedEnd, 0, ...pending);
	return result;
}

function imagePreviewUrl(m: Managed, message: WebMessage): ((part: number) => string) | undefined {
	if (!message.id) return undefined;
	const base = `/api/sessions/${encodeURIComponent(Buffer.from(m.sessionPath).toString("base64url"))}/images?entry=${encodeURIComponent(message.id)}`;
	return (part) => `${base}&part=${part}`;
}

export function getSessionHistory(m: Managed, options: { before?: number; after?: number; limit?: number } = {}): HistoryPage {
	return historyPage(sessionDisplayMessages(m.sm), options, (message) => previewMessage(message, imagePreviewUrl(m, message)));
}

export function readSessionImage(m: Managed, entryId: string, part: number): { data: Buffer; mimeType: string } {
	const entry = m.sm.getEntries().find((item) => item.id === entryId);
	const message = entryToWebMessage(entry);
	const image = message?.content[part];
	if (image?.type !== "image" || !/^image\/(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(image.mimeType)) throw new Error("Image not found");
	if (image.data.length > 28_000_000 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(image.data)) throw new Error("Image exceeds the preview limit");
	return { data: Buffer.from(image.data, "base64"), mimeType: image.mimeType };
}

function hideImportedTaskNotifications(branch: SessionEntry[], messages: WebMessage[]): WebMessage[] {
	// 兼容早期导入：只隐藏 Claude 来源中被误记成用户发言的任务通知，不改会话文件与模型上下文。
	const importedFromClaude = branch.some((entry) => entry.type === "custom" && entry.customType === "piweb-import" && (entry.data as { source?: string } | undefined)?.source === "claude");
	return importedFromClaude ? messages.filter((message) => message.role !== "user" || !isClaudeTaskNotification(message.content)) : messages;
}

/** SDK 先写压缩条目，再发完成事件。聊天按完成时的位置显示。 */
function compactionMarker(m: Managed, automatic: boolean): WebMessage | undefined {
	try {
		const entry = m.sm.getBranch().findLast((item) => item.type === "compaction");
		if (!entry) return undefined;
		const marker = entryToWebMessage(entry)!;
		if (automatic) {
			marker.automaticCompaction = true;
			try { m.sm.appendCustomEntry(AUTO_COMPACTION_ENTRY, entry.id); }
			catch (error) { console.warn("[piweb] Could not record the compaction reason", error); }
		}
		return marker;
	} catch {
		return undefined;
	}
}

/** 消息对象 → 持久化条目 ID 的索引；条目数一变就重建（会话只追加，改写分支时条目数也会变） */
const entryIdIndexes = new WeakMap<SessionManager, { count: number; ids: WeakMap<object, string> }>();

function entryIdForMessage(sm: SessionManager, message: any): string | undefined {
	// SDK 持久化保存同一对象引用。role+timestamp 并不唯一（同毫秒的 queued user/assistant）。
	// 不能每条消息都扫一遍：getEntries() 本身就复制整个会话，快照逐条投影时会退化成 O(n²)。
	if (!message || typeof message !== "object") return undefined;
	const counter = (sm as unknown as { getEntryCount?: () => number }).getEntryCount;
	const entries = counter ? null : (sm.getEntries() as any[]);
	const count = counter ? counter.call(sm) : entries!.length;
	let index = entryIdIndexes.get(sm);
	if (!index || index.count !== count) {
		index = { count, ids: new WeakMap() };
		for (const entry of entries ?? (sm.getEntries() as any[])) {
			if (entry?.type === "message" && entry.message && typeof entry.message === "object") index.ids.set(entry.message, entry.id);
		}
		entryIdIndexes.set(sm, index);
	}
	return index.ids.get(message);
}

function messageStreamId(m: Managed, message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	m.messageIds ??= new WeakMap();
	let id = m.messageIds.get(message);
	if (!id) {
		id = randomUUID();
		m.messageIds.set(message, id);
	}
	return id;
}

function projectMessage(m: Managed, message: unknown): WebMessage {
	const entryId = entryIdForMessage(m.sm, message);
	const out = toWebMessage(message, entryId);
	if (entryId) {
		// 热会话快照里的消息对象本身不带 endedAt；按落盘条目的时间戳补齐，刷新后与实时耗时一致
		const endedAt = endedAtFromEntry(m.sm.getEntry?.(entryId), out);
		if (endedAt !== undefined) out.endedAt = endedAt;
	}
	return { ...out, streamId: messageStreamId(m, message) };
}

/** SDK 在 await 扩展 message_end 前先把 final 放入 messages；按 start 时的位置关联而非时间戳。 */
function linkInflightFinal(m: Managed, session: AgentSession): boolean {
	if (!m.inflightId || m.inflightIndex === undefined) return false;
	const final = session.messages[m.inflightIndex];
	if (!final || final.role !== "assistant") return false;
	m.messageIds.set(final, m.inflightId);
	return true;
}

/** edit/write 工具在 details.patch 里带 unified patch；限长避免撑爆 SSE 帧 */
function patchOf(details: unknown): string | undefined {
	const patch = (details as { patch?: unknown } | undefined)?.patch;
	return typeof patch === "string" && patch.trim() ? patch.slice(0, 60_000) : undefined;
}

/**
 * write 工具不产 patch（SDK 的 write.js 里没有 patch 字段），覆盖已有文件时前端只能把
 * 全部内容当新增行——删掉的行永远不会标红。这里在工具开始执行（文件还没被写）时读一份
 * 旧内容，结束时用 SDK 的 generateUnifiedPatch 生成和 edit 同格式的 patch，
 * 于是「新增绿 / 删除红」在两条写入路径上一致。新文件没有旧内容，仍按新增行展示。
 */
const WRITE_BASE_MAX_BYTES = 512 * 1024;
/** 工具开始时留下的旧内容，连同这次要写的路径与内容：tool_execution_end 事件不带 args，结束时只能从这里取 */
const writeBases = new Map<string, { previous: string; target: string; content: string | undefined }>();

function writeArgsOf(args: unknown): { target: string; content: string | undefined } {
	const a = args as { path?: unknown; file_path?: unknown; content?: unknown } | undefined;
	const target = typeof a?.path === "string" ? a.path : typeof a?.file_path === "string" ? a.file_path : "";
	return { target, content: typeof a?.content === "string" ? a.content : undefined };
}

export function captureWriteBase(cwd: string, sessionPath: string, toolCallId: string, args: unknown): void {
	const { target, content } = writeArgsOf(args);
	if (!target) return;
	try {
		const abs = resolveModelPath(target, cwd);
		const fd = openSync(abs, "r");
		let previous: string;
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.size > WRITE_BASE_MAX_BYTES) return;
			const buffer = Buffer.alloc(WRITE_BASE_MAX_BYTES + 1);
			let total = 0;
			while (total < buffer.length) {
				const bytesRead = readSync(fd, buffer, total, Math.min(64 * 1024, buffer.length - total), total);
				if (!bytesRead) break;
				total += bytesRead;
			}
			if (total > WRITE_BASE_MAX_BYTES) return;
			previous = buffer.subarray(0, total).toString("utf8");
		} finally { closeSync(fd); }
		if (previous.includes("\u0000")) return; // 二进制不做行级 diff
		// 只淘汰最早的一条：整表清空会把其它会话里正在执行的 write 的旧内容一起丢掉
		const sessionKeys = [...writeBases.keys()].filter((key) => key.startsWith(`${sessionPath}\u0000`));
		if (sessionKeys.length >= 256) writeBases.delete(sessionKeys[0]);
		writeBases.set(`${sessionPath}\u0000${toolCallId}`, { previous, target, content });
	} catch {
		/* 新文件或读不到：没有旧内容，走全绿兜底 */
	}
}

/** args 省略时用开始时存下的那份（结束事件里没有 args）；显式传入的优先 */
export function takeWritePatch(_cwd: string, sessionPath: string, toolCallId: string, args?: unknown): string | undefined {
	const key = `${sessionPath}\u0000${toolCallId}`;
	const base = writeBases.get(key);
	writeBases.delete(key);
	if (base === undefined) return undefined;
	const { target, content } = args === undefined ? base : writeArgsOf(args);
	if (content === undefined || content === base.previous) return undefined;
	try {
		return generateUnifiedPatch(target, base.previous, content).slice(0, 60_000);
	} catch {
		return undefined;
	}
}

function coercePartial(p: unknown): string | undefined {
	if (p == null) return undefined;
	if (typeof p === "string") return p.slice(-4000);
	if (Array.isArray(p)) return p.map(textOf).join("").slice(-4000) || undefined;
	if (typeof p === "object") {
		const obj = p as any;
		const t = textOf(obj.content);
		if (t) return t.slice(-4000);
		// 图片单独走预览，不能把纯图片结果的 base64 当成文字输出。
		if (Array.isArray(obj.content) && obj.content.some((part: any) => part?.type === "image")) return undefined;
		try {
			return JSON.stringify(p).slice(-4000);
		} catch {
			return undefined;
		}
	}
	return undefined;
}

// ---------- 事件翻译与广播 ----------

interface QueuedPublish {
	events: WebEvent[] | null;
}

const publishQueues = new WeakMap<Managed, QueuedPublish[]>();
const internalListeners = new WeakMap<Managed, Set<(evt: WebEvent) => void>>();

/**
 * Subscribe to translated WebEvents without counting as a UI viewer (`hasViewers`).
 * Resource session runners use this to observe unattended sessions.
 */
export function observeManagedEvents(m: Managed, listener: (evt: WebEvent) => void): () => void {
	let listeners = internalListeners.get(m);
	if (!listeners) {
		listeners = new Set();
		internalListeners.set(m, listeners);
	}
	listeners.add(listener);
	return () => {
		listeners?.delete(listener);
	};
}

function flushPublishes(m: Managed): void {
	const queue = publishQueues.get(m);
	if (!queue) return;
	while (queue.length > 0 && queue[0].events !== null) {
		for (const evt of queue.shift()!.events!) publishImmediate(m, evt);
	}
	if (queue.length === 0) publishQueues.delete(m);
}

function publishImmediate(m: Managed, evt: WebEvent): void {
	if (m.disposed) return;
	if (evt.type === "message") evt = { ...evt, message: previewMessage(evt.message, imagePreviewUrl(m, evt.message)) };
	let json: string;
	try { json = JSON.stringify(evt); }
	catch (error) {
		console.warn("[piweb] Event serialization failed", error);
		evt = { type: "error", message: "An event could not be displayed; reconnect to refresh the session.", ts: Date.now() };
		json = JSON.stringify(evt);
	}
	m.seq += 1;
	m.buffer.push({ seq: m.seq, json });
	if (m.buffer.length > BUFFER_CAP) m.buffer.shift();
	for (const send of m.subscribers) {
		try {
			send(m.seq, json);
		} catch {
			m.subscribers.delete(send);
		}
	}
	const internal = internalListeners.get(m);
	if (internal) {
		for (const listener of [...internal]) {
			try {
				listener(evt);
			} catch {
				/* background observers must never break main event streaming */
			}
		}
	}
}

function publish(m: Managed, evt: WebEvent): void {
	const queue = publishQueues.get(m);
	if (!queue) return publishImmediate(m, evt);
	queue.push({ events: [evt] });
	flushPublishes(m);
}

function deferPublish(m: Managed, events: () => WebEvent[]): void {
	const queue = publishQueues.get(m) ?? [];
	const entry: QueuedPublish = { events: null };
	queue.push(entry);
	publishQueues.set(m, queue);
	queueMicrotask(() => {
		try { entry.events = events(); }
		catch (error) {
			console.warn("[piweb] Deferred event failed", error);
			entry.events = [{ type: "error", message: "An event could not be displayed; subsequent events will continue.", ts: Date.now() }];
		} finally { flushPublishes(m); }
	});
}

function safeThinkingLevels(session: AgentSession): string[] {
	try { return session.getAvailableThinkingLevels() as unknown as string[]; }
	catch { return []; }
}

/** 模型显示名：只传非空 name，前端芯片据此显示，避免退化成裸 model id */
function modelDisplayName(model: { name?: unknown } | null | undefined): string | undefined {
	const name = typeof model?.name === "string" ? model.name.trim() : "";
	return name || undefined;
}

/** 模型/档位变化统一广播：同时带上新模型支持的档位，前端菜单据此刷新 */
function publishModelState(m: Managed, session: AgentSession): void {
	const model: any = session.model;
	m.routedModelKey = routedModelKey(routedModelOf(session));
	const name = modelDisplayName(model);
	publish(m, {
		type: "model",
		provider: model ? String(model.provider ?? "") : undefined,
		model: model ? String(model.id ?? "") : undefined,
		...(name ? { name } : {}),
		thinkingLevel: String(session.thinkingLevel ?? ""),
		thinkingLevels: safeThinkingLevels(session),
		routedModel: routedModelOf(session),
		ts: Date.now(),
	});
}

function deferModelChange(m: Managed, previous: WebModelReference | undefined, to: WebModelReference | undefined, fresh?: boolean): void {
	const from = m.pendingModelChange?.from ?? previous;
	m.pendingModelChange = !fresh && from && to && (from.provider !== to.provider || from.id !== to.id)
		? { from, to }
		: undefined;
}

function recordModelChange(m: Managed, from: WebModelReference, to: WebModelReference): void {
	const id = m.sm.appendCustomEntry(MODEL_CHANGE_ENTRY, { from, to });
	const message = modelChangeMessage(m.sm.getEntry(id));
	if (message) publish(m, { type: "message", phase: "end", message, ts: message.timestamp ?? Date.now() });
}

/** 虚拟模型的 API 标记（pi 的 VIRTUAL_MODEL_API）：请求会先路由到物理模型，回复里记的是物理模型。 */
const VIRTUAL_MODEL_API = "pi-virtual";

function sameModelReference(left: WebModelReference, right: WebModelReference): boolean {
	return left.provider === right.provider && left.id === right.id;
}

function resolveModelReference(m: Managed, provider: string, id: string, branch?: SessionEntry[]): WebModelReference {
	const name = m.session?.modelRuntime.getModel(provider, id)?.name?.trim();
	if (name) return { provider, id, name };
	// 已从目录移除的模型，沿用历史切换记录里的显示名。
	const entries = branch ?? m.sm.getBranch();
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		if (entry.type !== "custom" || entry.customType !== MODEL_CHANGE_ENTRY) continue;
		const data = entry.data as Partial<NonNullable<WebMessage["modelChange"]>> | undefined;
		for (const ref of [data?.to, data?.from]) {
			if (ref?.provider === provider && ref.id === id && typeof ref.name === "string" && ref.name.trim()) {
				return { provider, id, name: ref.name.trim() };
			}
		}
	}
	return { provider, id, name: id };
}

/** 忽略最后一次对话之后的空闲选择，冷重载也从实际回复还原起点。 */
function lastConversationModel(m: Managed, branch = m.sm.getBranch()): WebModelReference | undefined {
	let unanswered = false;
	let response: { provider: string; id: string } | undefined;
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (entry.type === "message" && !response) {
			const message = entry.message;
			if (message?.role === "user") unanswered = true;
			if (message?.role === "assistant" && typeof message.provider === "string" && message.provider.trim()
				&& typeof message.model === "string" && message.model.trim()) {
				response = { provider: message.provider, id: message.model };
			}
		}
		if (entry.type !== "model_change" || (!response && !unanswered)) continue;
		const { provider, modelId } = entry;
		if (typeof provider !== "string" || !provider.trim() || typeof modelId !== "string" || !modelId.trim()) continue;
		// 用户消息后若中断，取该消息之前最近的选择；虚拟模型则保留路由前的选择。
		if (!response || m.session?.modelRuntime.getModel(provider, modelId)?.api === VIRTUAL_MODEL_API) {
			return resolveModelReference(m, provider, modelId, branch);
		}
		const selected = m.session?.model;
		if (selected?.provider === provider && selected.id === modelId && m.session) {
			const routed = routedModelOf(m.session);
			if (routed?.provider === response.provider && routed.id === response.id) {
				return resolveModelReference(m, provider, modelId, branch);
			}
		}
		break;
	}
	return response && resolveModelReference(m, response.provider, response.id, branch);
}

function trailingModelChangeTarget(m: Managed, branch = m.sm.getBranch()): WebModelReference | undefined {
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (entry.type === "message" || entry.type === "custom_message" || entry.type === "compaction" || entry.type === "branch_summary") break;
		if (entry.type === "custom" && entry.customType === MODEL_CHANGE_ENTRY) {
			return modelReference((entry.data as { to?: unknown } | undefined)?.to);
		}
	}
	return undefined;
}

function flushPendingModelChange(m: Managed): void {
	const change = m.pendingModelChange;
	m.pendingModelChange = undefined;
	const to = modelReference(m.session?.model) ?? change?.to;
	if (!to) return;
	const branch = m.sm.getBranch();
	const lastModel = lastConversationModel(m, branch);
	if (!lastModel) {
		if (change && !sameModelReference(change.from, change.to)) recordModelChange(m, change.from, change.to);
		return;
	}
	const tailTo = trailingModelChangeTarget(m, branch);
	if (tailTo && sameModelReference(tailTo, to)) return;
	if (!sameModelReference(lastModel, to)) recordModelChange(m, lastModel, to);
	// 切回原模型时只闭合旧版留下的悬空记录，让前端合并隐藏整个往返。
	else if (tailTo) recordModelChange(m, tailTo, to);
}

/** 虚拟模型实际路由到的物理模型；不是虚拟模型 / 还没回过话时是 undefined */
function routedModelOf(session: AgentSession): WebRoutedModel | null {
	let routed: AgentSession["routedModel"];
	try {
		routed = session.routedModel;
	} catch {
		return null;
	}
	if (!routed?.model) return null;
	return {
		provider: String(routed.model.provider ?? ""),
		id: String(routed.model.id ?? ""),
		thinkingLevel: routed.thinkingLevel ? String(routed.thinkingLevel) : undefined,
	};
}

const routedModelKey = (routed: WebRoutedModel | null): string => (routed ? `${routed.provider}/${routed.id}/${routed.thinkingLevel ?? ""}` : "");

/** 路由结果变了才返回事件（虚拟模型换后端时菜单要跟着变，没变就不推） */
function routedModelEvent(m: Managed, session: AgentSession): WebEvent | null {
	const routed = routedModelOf(session);
	const key = routedModelKey(routed);
	if (key === (m.routedModelKey ?? "")) return null;
	m.routedModelKey = key;
	const name = modelDisplayName(session.model);
	return {
		type: "model",
		provider: session.model ? String(session.model.provider ?? "") : undefined,
		model: session.model ? String(session.model.id ?? "") : undefined,
		...(name ? { name } : {}),
		thinkingLevel: String(session.thinkingLevel ?? ""),
		thinkingLevels: safeThinkingLevels(session),
		routedModel: routed,
		ts: Date.now(),
	};
}

/**
 * 切模型后恢复用户显式选过的级别（按新模型钳制）。
 * 只记进本会话（SDK 会写 thinking_level_change 条目），不写全局默认：
 * ~/.pi/agent/settings.json 与终端 pi 共用，在 PiWeb 里切一下档位不该改掉终端 pi 的默认值。
 */
function reapplyDesiredLevel(m: Managed, session: AgentSession): void {
	if (!m.desiredThinkingLevel) return;
	const target = clampThinkingLevel(session.model as any, m.desiredThinkingLevel as any);
	if (target !== session.thinkingLevel) session.setThinkingLevel(target as never);
}

function hasExplicitSessionThinking(m: Pick<Managed, "desiredThinkingLevel" | "hasPersistedThinking">): boolean {
	return Boolean(m.desiredThinkingLevel || m.hasPersistedThinking);
}

async function syncSessionSettingsDefaults(m: Managed, options: { publishIfCold?: boolean } = {}): Promise<boolean> {
	if (m.disposed) return false;
	const settings = getSettingsManager(m.cwd);
	if (m.session) {
		const session = m.session;
		// Reconcile cache warmer in-memory without writing default values back to settings.json on disk.
		(session as unknown as { _cacheWarmer?: { onModeChanged?: () => void } })._cacheWarmer?.onModeChanged?.();
		if (session.agent?.state !== undefined && typeof settings.getSteeringMode === "function" && typeof settings.getFollowUpMode === "function") {
			session.agent.steeringMode = settings.getSteeringMode();
			session.agent.followUpMode = settings.getFollowUpMode();
		}
		if (hasExplicitSessionThinking(m) || !session.model) return false;
		const next = newSessionThinkingLevel({
			supported: safeThinkingLevels(session),
			modelOverride: settings.getModelThinkingLevel(session.model.provider, session.model.id),
			defaultLevel: settings.getDefaultThinkingLevel(),
		});
		if (next && next !== session.thinkingLevel) {
			session.setThinkingLevel(next as never);
			return true;
		}
		return false;
	}
	if (hasExplicitSessionThinking(m)) return false;
	const context = m.sm.buildSessionContext();
	if (!context.model) return false;
	let supported: string[] = [];
	try {
		const runtime = await getModelRuntime();
		const model = runtime.getModel(context.model.provider, context.model.modelId);
		if (model) supported = getSupportedThinkingLevels(model as never);
	} catch {
		/* ignore */
	}
	if (!supported.length) {
		try {
			const { listWorkspaceModelsForPiWeb } = await import("./models-service");
			const model = (await listWorkspaceModelsForPiWeb(m.cwd)).models.find(
				(item) => item.provider === context.model!.provider && item.id === context.model!.modelId,
			);
			if (model) supported = model.thinkingLevels;
		} catch {
			/* ignore */
		}
	}
	if (!supported.length) return false;
	const next = newSessionThinkingLevel({
		supported,
		modelOverride: settings.getModelThinkingLevel(context.model.provider, context.model.modelId),
		defaultLevel: settings.getDefaultThinkingLevel(),
	});
	if (!next || next === context.thinkingLevel) return false;
	m.sm.appendThinkingLevelChange(next);
	if (options.publishIfCold && hasViewers(m)) {
		publish(m, {
			type: "model",
			provider: context.model.provider,
			model: context.model.modelId,
			thinkingLevel: next,
			thinkingLevels: supported,
			ts: Date.now(),
		});
	}
	return true;
}

/**
 * 新会话页选定模型后的思考档位：与界面显示的生效值同一规则（每模型覆盖 → 设置默认 → medium，再按模型能力钳制）。
 * SDK 切换模型时会沿用会话原来的档位，新会话不能沿用：那个档位是 SDK 按它自己的初始模型定的。
 */
function applyNewSessionThinking(m: Managed, session: AgentSession): void {
	const model = session.model;
	if (!model) return;
	const settings = getSettingsManager(m.cwd);
	const level = newSessionThinkingLevel({
		supported: safeThinkingLevels(session),
		modelOverride: settings.getModelThinkingLevel(model.provider, model.id),
		defaultLevel: settings.getDefaultThinkingLevel(),
	});
	if (level !== session.thinkingLevel) session.setThinkingLevel(level as never);
}

function publishTraj(m: Managed): void {
	for (const entry of m.ledger.drainDirty()) {
		publish(m, { type: "traj", entry, ts: Date.now() });
	}
}

function timingStats(m: Managed): Pick<WebStats, "llmMs" | "toolMs" | "ttftMs" | "ttftSteps" | "decodeMs" | "decodeTokens" | "llmTimedSteps" | "toolTimedCalls" | "decodeSteps"> {
	let llmMs = 0;
	let toolMs = 0;
	let ttftMs = 0;
	let ttftSteps = 0;
	let decodeMs = 0;
	let decodeTokens = 0;
	let llmTimedSteps = 0;
	let toolTimedCalls = 0;
	let decodeSteps = 0;
	for (const entry of m.ledger.entries) {
		if (entry.kind === "tool") {
			if (entry.timing?.durationMs !== undefined) toolTimedCalls++;
			toolMs += Math.max(0, entry.timing?.durationMs ?? 0);
			continue;
		}
		if (entry.kind !== "message") continue;
		if (entry.timing?.durationMs !== undefined) llmTimedSteps++;
		llmMs += Math.max(0, entry.timing?.durationMs ?? 0);
		if (entry.timing?.ttftMs !== undefined) {
			ttftMs += Math.max(0, entry.timing.ttftMs);
			ttftSteps += 1;
		}
		if ((entry.timing?.decodeMs ?? 0) > 0 && entry.tokens?.output !== undefined) {
			decodeSteps++;
			decodeMs += Math.max(0, entry.timing?.decodeMs ?? 0);
			decodeTokens += Math.max(0, entry.tokens.output);
		}
	}
	return { llmMs, toolMs, ttftMs, ttftSteps, decodeMs, decodeTokens, llmTimedSteps, toolTimedCalls, decodeSteps };
}

/**
 * 会话级用量缓存。SDK 的 getSessionStats() 每次都全表遍历 getEntries()（浅拷贝整个会话）、
 * getContextUsage() 再 buildSessionProjection()（又一次全表拷贝 + 逐消息估算 token）——
 * 一轮 agent 里 publishUsage 会在每个工具结束/每条消息结束各触发一次，长会话下这是
 * 服务端最大的重复开销。条目数与 leaf 指针没变时结果必然相同，直接复用。
 */
const usageCache = new WeakMap<Managed, { entryCount: number; leafId: string | null; evt: Extract<WebEvent, { type: "usage" }> }>();

function sessionStats(m: Managed): WebStats | null {
	if (!m.session) return null;
	try {
		const stats = m.session.getSessionStats();
		return {
			userMessages: stats.userMessages,
			assistantMessages: stats.assistantMessages,
			toolCalls: stats.toolCalls,
			totalMessages: stats.totalMessages,
			tokens: stats.tokens,
			cost: stats.cost,
			...timingStats(m),
		};
	} catch {
		return null;
	}
}

function coldSessionStats(m: Managed): WebStats {
	let userMessages = 0;
	let assistantMessages = 0;
	let toolCalls = 0;
	let totalMessages = 0;
	const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	let cost = 0;
	const addUsage = (usage: any) => {
		if (!usage || typeof usage !== "object") return;
		tokens.input += Number(usage.input ?? 0);
		tokens.output += Number(usage.output ?? 0);
		tokens.cacheRead += Number(usage.cacheRead ?? 0);
		tokens.cacheWrite += Number(usage.cacheWrite ?? 0);
		cost += Number(usage.cost?.total ?? 0);
	};
	for (const entry of m.sm.getEntries() as any[]) {
		if ((entry.type === "usage" || entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) addUsage(entry.usage);
		if (entry.type !== "message" || !entry.message) continue;
		totalMessages += 1;
		const message = entry.message;
		if (message.role === "user") userMessages += 1;
		else if (message.role === "assistant") {
			assistantMessages += 1;
			toolCalls += Array.isArray(message.content)
				? message.content.filter((content: any) => content?.type === "toolCall").length
				: 0;
			addUsage(message.usage);
		} else if (message.role === "toolResult") addUsage(message.usage);
	}
	tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
	return { userMessages, assistantMessages, toolCalls, totalMessages, tokens, cost, ...timingStats(m) };
}

function usageEvent(m: Managed): WebEvent | null {
	if (!m.session) return null;
	// 条目数与 leaf 没变（还停在同一轮事件循环的同一状态）→ 复用上次的完整 usage 事件
	try {
		const entryCount = (m.sm as unknown as { getEntryCount?: () => number }).getEntryCount?.() ?? m.sm.getEntries().length;
		const leafId = m.sm.getLeafId();
		const cached = usageCache.get(m);
		if (cached && cached.entryCount === entryCount && cached.leafId === leafId) return { ...cached.evt, ts: Date.now() };
	} catch {
		/* 缓存键拿不到就走原路径 */
	}
	const stats = sessionStats(m);
	// 用量统计是旁路信息：SDK 偶发取不到时不能让调用方失败，
	// 否则一次统计异常就会把「切模型 / 刷新目录」这类命令打回 ok:false。
	let usage: ReturnType<AgentSession["getContextUsage"]> | null = null;
	try {
		usage = m.session.getContextUsage() ?? null;
	} catch {
		usage = null;
	}
	const evt = {
		type: "usage" as const,
		stats,
		contextUsage: usage ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent } : null,
		ts: Date.now(),
	};
	try {
		const entryCount = (m.sm as unknown as { getEntryCount?: () => number }).getEntryCount?.() ?? m.sm.getEntries().length;
		usageCache.set(m, { entryCount, leafId: m.sm.getLeafId(), evt });
	} catch {
		/* ignore */
	}
	return evt;
}

/**
 * 忙时节流：一轮 agent 期间 publishUsage 的调用点密（每个工具结束 + 每条消息结束），
 * 而 usage 在条目数没变时本来就不会动。500ms 内的重复请求直接跳过；
 * settle/compaction 等关键节点用 flush 参数强制发一次，收尾数字不缺席。
 */
const USAGE_MIN_INTERVAL_MS = 500;
const usageThrottle = new WeakMap<Managed, number>();

function publishUsage(m: Managed, flush = false): void {
	const now = Date.now();
	if (!flush) {
		const last = usageThrottle.get(m) ?? 0;
		if (now - last < USAGE_MIN_INTERVAL_MS) return;
	}
	usageThrottle.set(m, now);
	const evt = usageEvent(m);
	if (evt) publish(m, evt);
}

/**
 * 模型正在生成的工具调用：把参数流出期间的进度推给前端，工具行不必等整段参数生成完才出现。
 * 同一个调用最多每 TOOLCALL_PROGRESS_MIN_INTERVAL_MS 推一次（write 的 content 可以有整份文件那么大），
 * 起止两次一定推。字符串参数截短：工具行只需要路径 / 命令开头。
 */
function clipToolCallArgs(args: unknown): unknown {
	if (!args || typeof args !== "object" || Array.isArray(args)) return args;
	return Object.fromEntries(Object.entries(args as Record<string, unknown>).map(([key, value]) => [
		key,
		typeof value === "string" && value.length > TOOLCALL_ARG_PREVIEW_CHARS ? `${value.slice(0, TOOLCALL_ARG_PREVIEW_CHARS)}…` : value,
	]));
}

function publishToolCallProgress(m: Managed, e: { type: "toolcall_start" | "toolcall_delta" | "toolcall_end"; contentIndex: number; partial: unknown; toolCall?: unknown }, now: number): void {
	const block = (e.type === "toolcall_end" ? e.toolCall : (e.partial as { content?: unknown[] } | undefined)?.content?.[e.contentIndex]) as
		| { type?: string; id?: unknown; name?: unknown; arguments?: unknown }
		| undefined;
	if (!block || block.type !== "toolCall" || typeof block.id !== "string" || typeof block.name !== "string") return;
	const started = e.type === "toolcall_start";
	if (!started && e.type === "toolcall_delta") {
		const progress = (m.toolCallProgressAt ??= new Map());
		if (now - (progress.get(e.contentIndex) ?? 0) < TOOLCALL_PROGRESS_MIN_INTERVAL_MS) return;
		progress.set(e.contentIndex, now);
	}
	publish(m, {
		type: "toolcall",
		messageId: m.inflightId,
		contentIndex: e.contentIndex,
		id: block.id,
		name: block.name,
		args: clipToolCallArgs(block.arguments),
		ts: now,
	});
}

// ---------- 可选单回合预算（默认关闭） ----------

/**
 * 单回合预算。三项都通过 env 显式开启，未设置 = 原行为（不限制）：
 *   PIWEB_AGENT_MAX_STEPS        一回合最多多少个模型步（turn）
 *   PIWEB_AGENT_MAX_DURATION_MS  一回合最长运行时间（毫秒）
 *   PIWEB_AGENT_TOKEN_BUDGET     一回合累计 token 上限（input+output+cache）
 * 超限时中止本回合并推一条明确的 error 事件，不发没有任何解释的“停止”。
 */
export interface AgentBudget {
	maxSteps?: number;
	maxDurationMs?: number;
	tokenBudget?: number;
}

interface AgentBudgetState {
	startedAt: number;
	turns: number;
	tokens: number;
	exceeded?: string;
	timer?: ReturnType<typeof setTimeout>;
}

const BUDGET_ENV = {
	maxSteps: "PIWEB_AGENT_MAX_STEPS",
	maxDurationMs: "PIWEB_AGENT_MAX_DURATION_MS",
	tokenBudget: "PIWEB_AGENT_TOKEN_BUDGET",
} as const;

/** 解析预算 env；未设置/非法/非正整数一律视为不限制（保持默认行为）。 */
export function parseAgentBudget(env: Record<string, string | undefined> = process.env): AgentBudget | null {
	const read = (name: string): number | undefined => {
		const raw = env[name];
		if (raw === undefined || raw.trim() === "") return undefined;
		const value = Number(raw.trim());
		return Number.isSafeInteger(value) && value > 0 ? value : undefined;
	};
	const budget: AgentBudget = {
		maxSteps: read(BUDGET_ENV.maxSteps),
		maxDurationMs: read(BUDGET_ENV.maxDurationMs),
		tokenBudget: read(BUDGET_ENV.tokenBudget),
	};
	return budget.maxSteps === undefined && budget.maxDurationMs === undefined && budget.tokenBudget === undefined ? null : budget;
}

function messageTokens(message: unknown): number {
	const usage = (message as { usage?: Record<string, unknown> } | undefined)?.usage;
	if (!usage || typeof usage !== "object") return 0;
	let total = 0;
	for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
		const value = Number(usage[key]);
		if (Number.isFinite(value) && value > 0) total += value;
	}
	return total;
}

function formatBudgetLimit(ms: number): string {
	return ms >= 1000 ? `${Math.round(ms / 100) / 10} 秒` : `${ms} 毫秒`;
}

function clearAgentBudget(m: Managed): void {
	const state = m.budget;
	if (state?.timer) clearTimeout(state.timer);
	m.budget = undefined;
}

function abortForBudget(m: Managed, message: string): void {
	const state = m.budget;
	if (!state || state.exceeded) return;
	state.exceeded = message;
	if (state.timer) clearTimeout(state.timer);
	publish(m, { type: "error", message, ts: Date.now() });
	const session = m.session;
	if (session) void session.abort().catch(() => undefined);
}

function startAgentBudget(m: Managed, now: number): void {
	clearAgentBudget(m);
	const budget = parseAgentBudget();
	if (!budget) return;
	const state: AgentBudgetState = { startedAt: now, turns: 0, tokens: 0 };
	m.budget = state;
	if (budget.maxDurationMs !== undefined) {
		state.timer = setTimeout(() => {
			if (m.budget !== state || state.exceeded) return;
			abortForBudget(m, `本回合运行超过 ${formatBudgetLimit(budget.maxDurationMs!)}（PIWEB_AGENT_MAX_DURATION_MS=${budget.maxDurationMs}），已中止本回合。`);
		}, budget.maxDurationMs);
		state.timer.unref?.();
	}
}

/**
 * 预算钩子：translate 收到 SDK 事件时调用（导出仅为单测可覆盖）。
 * - agent_start：本回合开始计数并装时长定时器；
 * - turn_start：步数 +1，超过步数上限立即中止（不等这一步跑完）；
 * - turn_end：累计 token 并检查 token 上限；
 * - agent_settled：清掉计数与定时器。
 */
export function trackAgentBudget(m: Managed, event: { type: string; message?: unknown }, now = Date.now()): void {
	if (event.type === "agent_start") { startAgentBudget(m, now); return; }
	if (event.type === "agent_settled") { clearAgentBudget(m); return; }
	const state = m.budget;
	if (!state || state.exceeded) return;
	const budget = parseAgentBudget();
	if (!budget) return;
	if (event.type === "turn_start") {
		state.turns += 1;
		if (budget.maxSteps !== undefined && state.turns > budget.maxSteps) {
			abortForBudget(m, `本回合已到 ${state.turns} 步，超过步数上限（PIWEB_AGENT_MAX_STEPS=${budget.maxSteps}），已中止本回合。`);
		}
		return;
	}
	if (event.type === "turn_end") {
		state.tokens += messageTokens(event.message);
		if (budget.tokenBudget !== undefined && state.tokens > budget.tokenBudget) {
			abortForBudget(m, `本回合已用 ${state.tokens} tokens，超过用量上限（PIWEB_AGENT_TOKEN_BUDGET=${budget.tokenBudget}），已中止本回合。`);
			return;
		}
	}
	if (budget.maxDurationMs !== undefined && now - state.startedAt > budget.maxDurationMs) {
		abortForBudget(m, `本回合运行超过 ${formatBudgetLimit(budget.maxDurationMs)}（PIWEB_AGENT_MAX_DURATION_MS=${budget.maxDurationMs}），已中止本回合。`);
	}
}

function translate(m: Managed, evt: AgentSessionEvent): void {
	m.ledger.onEvent(evt);
	const now = Date.now();
	trackAgentBudget(m, evt as { type: string; message?: unknown }, now);
	switch (evt.type) {
		case "message_start": {
			const raw = evt.message;
			const msg = projectMessage(m, raw);
			if (msg.role === "assistant") {
				// 工具间隙切换后，等新请求真正开始再广播；旧请求迟到的首帧不消耗待切换记录。
				const target = m.pendingModelChange?.to;
				if (target && raw.role === "assistant" && ((raw.provider === target.provider && raw.model === target.id)
					|| m.session?.model?.api === VIRTUAL_MODEL_API)) {
					flushPendingModelChange(m);
				}
				m.inflight = raw;
				m.inflightId = msg.streamId;
				m.inflightIndex = m.session?.messages.length;
				m.toolCallProgressAt = undefined;
				msg.stopReason = "pending";
				// SDK 的 partial 是被就地追加的共享对象，发到这里时首个增量往往已经写进去了；
				// 正文一律由后续 delta 事件补齐，这里清空文本，否则浏览器会把首段拼两遍（"TheThe user…"）
				msg.content = msg.content.map((c) => (c.type === "text" ? { ...c, text: "" } : c.type === "thinking" ? { ...c, thinking: "" } : c));
			}
			// custom：扩展注入的消息（display: true），与用户 / 助手消息一样走 start→end 两帧
			if (msg.role === "user" || msg.role === "assistant" || msg.role === "custom") {
				publish(m, { type: "message", message: msg, phase: "start", ts: now });
			}
			break;
		}
		case "message_update": {
			const e = evt.assistantMessageEvent;
			if (evt.message) {
				m.inflight = evt.message;
				if (m.inflightId) m.messageIds.set(evt.message, m.inflightId);
			}
			if (!e) break;
			if (e.type === "text_delta" && typeof e.delta === "string") {
				publish(m, { type: "delta", kind: "text", contentIndex: e.contentIndex, delta: e.delta, messageId: m.inflightId, ts: now });
			} else if (e.type === "thinking_delta" && typeof e.delta === "string") {
				publish(m, { type: "delta", kind: "thinking", contentIndex: e.contentIndex, delta: e.delta, messageId: m.inflightId, ts: now });
			} else if (e.type === "toolcall_start" || e.type === "toolcall_delta" || e.type === "toolcall_end") {
				publishToolCallProgress(m, e, now);
			}
			break;
		}
		case "message_end": {
			const raw = evt.message;
			if (raw?.role === "assistant") {
				if (m.inflightId) m.messageIds.set(raw, m.inflightId);
				m.inflight = null;
				m.inflightId = undefined;
				m.inflightIndex = undefined;
				m.toolCallProgressAt = undefined;
			}
			// Pi persists message_end after notifying listeners; wait one microtask so
			// the browser receives the durable entry ID without reordering later tool events.
			deferPublish(m, () => {
				const msg = projectMessage(m, raw);
				const events: WebEvent[] = [];
				if (msg.role === "assistant") {
					msg.endedAt = now;
				}
				// 每条消息落盘后实时刷新有效上下文分项（含用户/助手/思考/调用/输出与首次系统投影）
				publishContextBreakdown(m);
				events.push({ type: "message", message: msg, phase: "end", ts: now });
				const usage = usageEvent(m);
				if (usage) events.push(usage);
				// 虚拟模型：这一轮实际路由到哪个模型（变了才推）
				if (msg.role === "assistant" && m.session) {
					const routed = routedModelEvent(m, m.session);
					if (routed) events.push(routed);
				}
				return events;
			});
			break;
		}
		case "tool_execution_start":
			// write 覆盖前先留一份旧内容，结束时才能给出真实的新增/删除 diff
			if (evt.toolName?.toLowerCase() === "write") captureWriteBase(m.cwd, m.sessionPath, evt.toolCallId, evt.args);
			publish(m, {
				type: "tool",
				id: evt.toolCallId,
				name: evt.toolName,
				parentId: evt.parentToolCallId,
				args: evt.args,
				state: "running",
				ts: now,
			});
			break;
		case "tool_execution_update": {
			const partial = sanitizeToolOutput(coercePartial(evt.partialResult) ?? "");
			// 不带 args：start 已经发过，前端沿用上一次的值；write 的 args 含整份文件内容，每次进度都重发很浪费
			publish(m, {
				type: "tool",
				id: evt.toolCallId,
				name: evt.toolName,
				parentId: evt.parentToolCallId,
				state: "running",
				partialResult: partial.text || undefined,
				encodingLoss: partial.encodingLoss || undefined,
				ts: now,
			});
			break;
		}
		case "tool_execution_end": {
			const result = sanitizeToolOutput(coercePartial(evt.result) ?? "");
			// 结束事件不带 args：前端沿用 start 时收到的参数，write 的 patch 用开始时存下的内容算
			publish(m, {
				type: "tool",
				id: evt.toolCallId,
				name: evt.toolName,
				parentId: evt.parentToolCallId,
				state: "done",
				result: result.text || undefined,
				isError: evt.isError,
				encodingLoss: result.encodingLoss || undefined,
				patch: patchOf(evt.result?.details) ?? (evt.toolName?.toLowerCase() === "write" ? takeWritePatch(m.cwd, m.sessionPath, evt.toolCallId) : undefined),
				// 顶层结果随持久化 message_end 发送懒加载 URL；嵌套调用没有独立消息，保留受预算限制的图片预览。
				images: evt.parentToolCallId ? previewMessage(toWebMessage({ role: "assistant", content: evt.result?.content })).content.filter((part) => part.type === "image") : undefined,
				ts: now,
			});
			publishUsage(m);
			break;
		}
		case "agent_start":
			m.runActive = true;
			publish(m, { type: "status", isStreaming: true, state: "running", ts: now });
			break;
		case "agent_end":
			// SDK 的 post-run retry/compaction/queued continuation 尚未结束。
			publishUsage(m);
			publishContextBreakdown(m);
			break;
		case "agent_settled":
			m.runActive = false;
			if (!m.commandRunning && !m.bashActive && m.session?.isIdle) m.stopFailed = false;
			// SDK 1.3 的显示队列按非空文字匹配消费记录，纯图片消息会残留 ""。
			// 只在实际发送队列已空时清理；中断后仍待发送的消息必须保留供用户取回。
			if (m.session && !m.session.agent.hasQueuedMessages() && m.session.pendingMessageCount > 0) m.session.clearQueue();
			// 用户的 ! 命令可能比模型回合跑得久；回合结束不能把仍在执行的命令报成空闲。
			publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: now });
			publishUsage(m, true);
			schedulePendingResourceReload(m);
			// 扩展命令调了 ctx.shutdown()：本轮收尾后才回收，回收中途不能掐掉正在写的东西
			if (m.shutdownRequested) queueMicrotask(() => requestExtensionShutdown(m));
			break;
		case "queue_update":
			deferPublish(m, () => [{ type: "queue", ...(m.session ? sessionQueueState(m.session) : { steering: [...evt.steering], followUp: [...evt.followUp] }), ts: now }]);
			break;
		case "compaction_start":
			m.compactionStartedAt = now;
			publish(m, { type: "status", isStreaming: true, state: "compacting", ts: now });
			publish(m, { type: "compaction", phase: "start", reason: evt.reason, ts: now });
			break;
		case "compaction_end":
			m.compactionStartedAt = undefined;
			publish(m, {
				type: "compaction",
				phase: "end",
				reason: evt.reason,
				errorMessage: evt.errorMessage,
				marker: evt.result && !evt.aborted && !evt.errorMessage ? compactionMarker(m, evt.reason !== "manual") : undefined,
				ts: now,
			});
			publishUsage(m, true);
			publishContextBreakdown(m);
			if (evt.reason === "manual") {
				publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: now });
				schedulePendingResourceReload(m);
			}
			break;
		case "session_info_changed":
			publish(m, { type: "name", name: evt.name ?? "", ts: now });
			break;
		case "thinking_level_changed":
			if (m.suppressThinkingPublish) break;
			if (m.session) publishModelState(m, m.session);
			else publish(m, { type: "model", thinkingLevel: evt.level, ts: now });
			break;
		case "auto_retry_start":
			// 重试是流程内通知:发一条结构化 retry 事件(界面聚合成「重试 n/max」一行),
			// 不再走 error 通道,免得每次尝试都多出一条报错。
			publish(m, {
				type: "retry",
				attempt: evt.attempt,
				maxAttempts: evt.maxAttempts,
				message: evt.errorMessage,
				ts: now,
			});
			break;
		case "auto_retry_end":
			// 重试收尾:SDK 成功/最终失败/被中止都会发这条,而重试成功后的这轮对话
			// agent_settled 之前界面上还留着「重试 1/5 terminated」那一行(用户看到的
			// 就是「已经恢复了还显示错误」)。这里显式发一条清除事件,重试区间一结束
			// 就收掉这行;真失败时紧随其后的 assistant error 消息会照常出错误块。
			publish(m, { type: "retry_end", attempt: evt.attempt, ts: now });
			break;
		case "summarization_retry_scheduled":
			// 压缩 / 分支摘要的模型调用也在自动重试：同样聚合成「重试 n/max」一行
			publish(m, { type: "retry", attempt: evt.attempt, maxAttempts: evt.maxAttempts, message: evt.errorMessage, ts: now });
			break;
		case "summarization_retry_finished":
			publish(m, { type: "retry_end", attempt: 0, ts: now });
			break;
		default:
			// 其余事件（turn_start / turn_end / entry_appended / bash_execution_update…）由轨迹账本消费
			break;
	}
	publishTraj(m);
}

// ---------- 项目生长（已停用每轮后台自动快照） ----------

/** 自动影子快照已停用，保留接口兼容既有路由。 */
export async function growthRecord(m: Managed): Promise<GrowthRound | null> {
	touch(m);
	return null;
}

/** 自动影子快照已停用，保留接口兼容既有路由并仅持久化偏好。 */
export async function growthConsent(m: Managed, allow: boolean): Promise<GrowthRound | null> {
	touch(m);
	await setGrowthInitConsent(m.cwd, allow);
	return null;
}

/** 自动影子快照已停用，保留空实现兼容既有调用方。 */
export async function updateRecordingForWorkspace(_cwd: string, _allow: boolean): Promise<void> {
	// No-op: automatic background growth snapshots are disabled.
}

// ---------- 会话生命周期 ----------

function touch(m: Managed): void {
	m.lastActive = Date.now();
}

const warmedResourceCwds = new Set<string>();

/**
 * 打开会话的首个快照要等资源发现（扩展 / 技能 / AGENTS.md / prompt 模板）跑完，本机实测约
 * 140ms；侧栏一拿到会话列表就把最可能被点开的那个工作区先发现掉，用户点开时直接命中缓存。
 * 每个 cwd 只做一次，最多两个（别把一堆工作区的扩展全加载起来），失败静默。
 */
export async function warmSessionResources(cwds: string[]): Promise<void> {
	const pending: Promise<void>[] = [];
	for (const cwd of cwds) {
		if (!cwd || warmedResourceCwds.size >= 2) break;
		const key = process.platform === "win32" ? cwd.toLowerCase() : cwd;
		if (warmedResourceCwds.has(key)) continue;
		warmedResourceCwds.add(key);
		if (peekResourceLoader(cwd)) continue;
		pending.push(resourceLoaderReady(cwd).catch(() => undefined));
	}
	await Promise.all(pending);
}

export function getManaged(sessionPath: string): Managed {
	let m = sessions.get(sessionPath);
	if (m) m = syncWithDisk(m);
	else {
		if (!existsSync(sessionPath)) throw new BoundaryError("session not found");
		const sm = openSessionManager(sessionPath);
		m = registerManaged(sessionPath, sm.getCwd() || process.cwd(), sm);
	}
	touch(m);
	return m;
}

/** Model discovery must not start a cold session or run project extensions. */
export function peekSessionModelRuntime(sessionPath: string): AgentSession["modelRuntime"] | undefined {
	return sessions.get(sessionPath)?.session?.modelRuntime;
}

/**
 * 核对 JSONL 的追加与重写；同 ID / 同尺寸改写也需要刷新。
 * 未改变时只 stat，追加按有界块增量扫描；半行与超预算行留到下一次。
 */
function externalEntryCount(m: Managed): number {
	// 已有进程的开发热更新状态可能尚无 tracker；从头作一次有界核对。
	m.diskTracker ??= new SessionDiskTracker(m.sessionPath, 0);
	const count = m.diskTracker.check((id) => m.sm.getEntry(id));
	m.diskSize = m.diskTracker.checkedThrough;
	return count;
}

/**
 * pi 终端和 PiWeb 共用同一份 JSONL，但各自在内存里记着会话树：一边写了，另一边不知道，
 * 接着写就从自己的旧叶子分叉。打开会话、发消息都经过 getManaged，这里先核对磁盘：
 * 有外来条目且本会话空闲，就丢掉内存里的旧副本从磁盘重开；正在跑就只提醒，空闲后的下一次核对再重载。
 */
function syncWithDisk(m: Managed): Managed {
	const found = externalEntryCount(m);
	if (!found && !m.externalEntries) return m;
	m.externalEntries += found;
	if (m.creating || isManagedBusy(m)) {
		if (found) publish(m, { type: "external_write", entries: m.externalEntries, ts: Date.now() });
		return m;
	}
	return reopenManaged(m);
}

/** 等同空闲回收后再打开：会话级的选择（工具档位、思考级别）带过去，正在看的浏览器立刻重连拿新快照 */
function reopenManaged(m: Managed): Managed {
	let sm: SessionManager;
	try {
		sm = openSessionManager(m.sessionPath);
	} catch {
		return m; // 读不出来（正被写坏？）就先沿用旧副本，下次再试
	}
	const at = Date.now();
	const reload = { entries: m.externalEntries, at };
	// 直接写给订阅者：publish 可能排在队列里，晚于 dispose 就送不到了
	const frame = JSON.stringify({ type: "external_reload", ...reload, ts: at });
	for (const send of m.subscribers) {
		try {
			send(m.seq, frame);
		} catch {
			/* ignore */
		}
	}
	disposeSession(m);
	const fresh = registerManaged(m.sessionPath, sm.getCwd() || m.cwd, sm);
	// 核对位置沿用旧的（整行末尾）：打开时恰好没写完的那行，写完后还会被认作外来的
	fresh.diskSize = m.diskSize;
	fresh.diskTracker = m.diskTracker;
	fresh.diskTracker?.adopt(sm.getEntries().map((entry) => entry.id));
	fresh.desiredThinkingLevel = m.desiredThinkingLevel;
	fresh.hasPersistedThinking = m.hasPersistedThinking;
	fresh.viewerGraceUntil = m.viewerGraceUntil;
	fresh.externalReload = reload;
	return fresh;
}

/**
 * 侧栏每 3 秒拉一次会话列表，顺带核对所有开着的会话：终端写入几秒内就能提示 / 重载，
 * 回合中途发现的外来写入也在回合结束后的下一次拉取时重载（不在 agent_settled 里做：
 * SDK 收尾时还可能有延后的提问要开跑，那一刻回收会把它丢掉）。每个会话一次 stat，没变就不读文件。
 */
export function syncSessionsFromDisk(): void {
	const watchedCwds = new Set<string>();
	for (const m of [...sessions.values()]) {
		try {
			const current = syncWithDisk(m);
			if (!current.disposed && hasViewers(current) && current.cwd) watchedCwds.add(current.cwd);
		} catch {
			/* 核对失败只是晚一点发现，打开 / 发送时还会再查 */
		}
	}
	for (const cwd of watchedCwds) {
		void syncWorkspaceForExternalChange(cwd, { fresh: false }).catch(() => undefined);
	}
}

function fileSize(file: string): number {
	try {
		return statSync(file).size;
	} catch {
		return 0;
	}
}

function registerManaged(sessionPath: string, cwd: string, sm: SessionManager): Managed {
	let initialTrajectory: TrajEntry[] = [];
	try {
		initialTrajectory = buildTrajectoryFromEntries(sm.getEntries() as unknown as any[]);
	} catch {
		/* A damaged history can still be opened; live events start a fresh ledger. */
	}
	const hasPersistedThinking = sm.getBranch().some((entry) => entry.type === "thinking_level_change");
	const m: Managed = {
		sessionPath,
		cwd,
		sm,
		session: null,
		creating: null,
		subscribers: new Set(),
		buffer: [],
		seq: 0,
		epoch: randomUUID().replace(/-/g, "").slice(0, 12),
		inflight: null,
		ui: null,
		growth: null,
		ledger: new TrajLedger(initialTrajectory),
		lastActive: Date.now(),
		requestedTools: new Set(),
		resourceVersion: 0,
		resourceReloadPending: false,
		resourceReloading: false,
		promptSubmitting: false,
		runActive: false,
		disposed: false,
		messageIds: new WeakMap(),
		diskSize: fileSize(sessionPath),
		diskTracker: new SessionDiskTracker(sessionPath, undefined, sm.getEntries().map((entry) => entry.id)),
		externalEntries: 0,
		hasPersistedThinking,
	};
	sessions.set(sessionPath, m);
	trimColdSessions(m);
	return m;
}

/** SDK 内置工具定义：直接构造，不启动 agent，也不连接 MCP。 */
const BUILTIN_TOOL_DEFINITIONS = [
	createReadToolDefinition,
	createBashToolDefinition,
	createEditToolDefinition,
	createWriteToolDefinition,
	createGrepToolDefinition,
	createFindToolDefinition,
	createLsToolDefinition,
	createPowerShellToolDefinition,
];

interface CatalogTool {
	name: string;
	description?: string;
	exposure?: string;
	defaultActive?: boolean;
	readOnly?: boolean;
}

const coldToolCatalogCache = new WeakMap<Managed, { version: number; settings: string; catalog: CatalogTool[] }>();

/**
 * 冷会话的工具全集：SDK 内置定义直接构造；扩展工具取加载器已注册的 definition
 * （资源发现本来就已加载，不会触发 session_start）。同名扩展工具覆盖内置定义，与 SDK 顺序一致。
 */
function toolCatalog(m: Managed): CatalogTool[] {
	const version = resourceLoaderVersion(m.cwd);
	const settingsManager = getSettingsManager(m.cwd);
	const settings = `${settingsManager.getShellPath() ?? ""}\n${settingsManager.getShellCommandPrefix() ?? ""}`;
	const cached = coldToolCatalogCache.get(m);
	if (cached?.version === version && cached.settings === settings) return cached.catalog;
	const catalog = new Map<string, CatalogTool>();
	for (const create of BUILTIN_TOOL_DEFINITIONS) {
		try {
			const definition = create(m.cwd);
			catalog.set(definition.name, {
				name: definition.name,
				description: definition.description,
				exposure: definition.exposure,
				defaultActive: definition.defaultActive,
			});
		} catch {
			/* 单个内置定义构造失败（例如平台不支持 powershell）就跳过 */
		}
	}
	for (const definition of [...Object.values(PI_TERMINAL_TOOLS), ...Object.values(PI_MEMORY_TOOLS)]) {
		catalog.set(definition.name, {
			name: definition.name,
			description: definition.description,
			readOnly: "annotations" in definition && definition.annotations.readOnlyHint,
		});
	}
	let loader: AgentSession["resourceLoader"] | undefined;
	try {
		loader = m.session?.resourceLoader ?? peekResourceLoader(m.cwd) ?? getResourceLoader(m.cwd);
	} catch {
		loader = undefined;
	}
	try {
		for (const extension of loader?.getExtensions().extensions ?? []) {
			for (const { definition } of extension.tools.values()) {
				catalog.set(definition.name, {
					name: definition.name,
					description: definition.description,
					exposure: definition.exposure,
					defaultActive: definition.defaultActive,
					readOnly: definition.annotations?.readOnlyHint === true,
				});
			}
		}
	} catch {
		/* 扩展发现失败：至少保留内置工具，工具页不会整块空白 */
	}
	const result = [...catalog.values()];
	coldToolCatalogCache.set(m, { version, settings, catalog: result });
	return result;
}

/** 冷会话按与热会话相同的 SDK defaultTools / exposure 规则算出激活集。 */
function coldActiveToolNames(m: Managed, catalog: CatalogTool[]): string[] {
	// 热启动把 SDK 初始激活集记入 requestedTools；冷路径直接读取同一份已合并的设置。
	// 显式点名的 defaultActive:false 工具也要展示为启用。
	const requested = new Set(getSettingsManager(m.cwd).getDefaultTools() ?? []);
	return catalog
		.filter((tool) => tool.exposure !== "hidden" && (requested.has(tool.name)
			|| ((tool.exposure === undefined || tool.exposure === "direct" || tool.exposure === "model-only") && tool.defaultActive !== false)))
		.map((tool) => tool.name);
}

function snapshotTools(m: Managed, session: AgentSession | null): WebSnapshot["tools"] {
	if (session) {
		return { active: listActiveTools(session), all: listAllToolNames(session).map((name) => ({ name })) };
	}
	const catalog = toolCatalog(m);
	return {
		active: coldActiveToolNames(m, catalog),
		all: catalog.map((tool) => ({ name: tool.name, ...(tool.description ? { description: tool.description } : {}) })),
	};
}

function loadContextResources(cwd: string, loader: AgentSession["resourceLoader"] = getResourceLoader(cwd)): ContextResource[] {
	const files = loader.getAgentsFiles().agentsFiles.map((file) => ({
		path: file.path,
		content: file.content,
		source: "project" as const,
	}));
	const append = loader.getAppendSystemPrompt();
	const sources = loader.getAppendSystemPromptSources();
	return [
		...files,
		...append.map((content, index) => ({
			path: sources[index]?.path ?? `Appended system prompt ${index + 1}`,
			content,
			source: "extension" as const,
		})),
	];
}

function effectiveModelOf(m: Managed, projectionModel?: { provider: string; modelId: string } | null): EffectiveModelRef | null {
	const model = m.session?.model as { provider?: string; api?: string; id?: string } | undefined;
	if (model?.id) {
		return { provider: model.provider, api: model.api, id: model.id };
	}
	if (projectionModel?.modelId) {
		return { provider: projectionModel.provider, id: projectionModel.modelId };
	}
	return null;
}

function effectiveContextFromProjection(
	m: Managed,
	projectedMessages: Array<Record<string, unknown>>,
	projectionModel?: { provider: string; modelId: string } | null,
	resources?: ContextResource[],
): EffectiveContextResponse {
	const hasPersistedSystem = projectedMessages.some((msg) => msg?.role === "system");
	let projectMemoryResources: Array<{ path: string; content: string }> = [];
	let coldSkillsText: string | undefined;
	if (!hasPersistedSystem) {
		if (resources) {
			projectMemoryResources = resources.filter((r) => r.source === "project").map((r) => ({ path: r.path, content: r.content }));
		} else {
			try {
				const loader = m.session?.resourceLoader ?? peekResourceLoader(m.cwd) ?? getResourceLoader(m.cwd);
				projectMemoryResources = loader.getAgentsFiles().agentsFiles.map((file) => ({ path: file.path, content: file.content }));
			} catch {
				/* 资源尚未就绪时保持为空 */
			}
		}
		if (!m.session) {
			try {
				const loader = peekResourceLoader(m.cwd) ?? getResourceLoader(m.cwd);
				const skills = formatSkillsForPrompt(loader.getSkills().skills).trim();
				if (skills) coldSkillsText = skills;
			} catch {
				/* 技能尚未就绪时保持为空 */
			}
		}
	}
	return buildEffectiveContext({
		projectedMessages,
		session: m.session as BuildEffectiveContextInput["session"],
		currentModel: effectiveModelOf(m, projectionModel),
		projectMemoryResources,
		coldSkillsText,
	});
}

/**
 * 当前上下文的字符分类，与 getEffectiveContext 共用同一份 SDK 投影口径。
 * 没有持久化系统消息且尚未启动的会话，资源来自发现缓存并标记 cold。
 */
async function buildContextBreakdown(m: Managed, resources: ContextResource[]): Promise<ContextBreakdown> {
	const session = m.session;
	const breakdown: ContextBreakdown = {
		systemPrompt: 0, systemTools: 0, customTools: 0, memory: 0, skills: 0, compacted: 0, autoCompactBuffer: 0,
		...(session ? {} : { cold: true }),
	};
	try {
		const projection = m.sm.buildSessionProjection();
		const eff = effectiveContextFromProjection(m, projection.messages as Array<Record<string, unknown>>, projection.model, resources);
		const characters = {
			systemPrompt: eff.totals.system,
			systemTools: eff.totals.builtin,
			customTools: eff.totals.custom,
			memory: eff.totals.memory,
			skills: eff.totals.skills,
			compacted: eff.totals.compacted,
		};
		breakdown.characters = characters;
		breakdown.messageCharacters = {
			user: eff.totals.user,
			agentText: eff.totals.text,
			agentThinking: eff.totals.thinking,
			agentToolCall: eff.totals.call,
			toolOutput: eff.totals.output,
		};
		if (!eff.cold) delete breakdown.cold;
		// 保留旧客户端的估算字段，当前客户端直接展示实际字符数。
		for (const key of Object.keys(characters) as Array<keyof typeof characters>) breakdown[key] = Math.ceil(characters[key] / 4);
	} catch {
		/* 投影不可用时不给字符分项，不能从旧 token 估算反推字符数。 */
	}
	// auto-compact 预留读本工作区、当前模型实际使用的设置。
	try {
		const compaction = getSettingsManager(m.cwd).getCompactionSettings(session?.model);
		if (compaction.enabled) breakdown.autoCompactBuffer = compaction.reserveTokens;
	} catch {
		/* 设置读取失败则保持 0 */
	}
	return breakdown;
}

/**
 * 读取当前会话真正进入模型窗口的有效上下文明细（基于 SDK 投影与会话注入状态）。
 * 只读，不触发启动也不修改会话。
 */
export async function getEffectiveContext(m: Managed): Promise<EffectiveContextResponse> {
	let projectedMessages: Array<Record<string, unknown>> = [];
	let projectionModel: { provider: string; modelId: string } | null | undefined;
	try {
		const projection = m.sm.buildSessionProjection();
		projectedMessages = projection.messages as Array<Record<string, unknown>>;
		projectionModel = projection.model;
	} catch {
		projectedMessages = [];
	}
	return effectiveContextFromProjection(m, projectedMessages, projectionModel);
}

/**
 * 分项变了就推一次（会话启动、工具 / 资源重载、压缩之后）。分项以前只随快照下发：
 * 打开冷会话时是 0，之后会话启动了弹窗也一直停在那份 0 上，直到刷新页面。
 * 同一轮里多次触发（启动时 publishTools + publishResources）合并成一次。
 */
function publishContextBreakdown(m: Managed): void {
	if (m.breakdownQueued || m.disposed) return;
	m.breakdownQueued = true;
	queueMicrotask(() => {
		m.breakdownQueued = false;
		if (m.disposed) return;
		let resources: ContextResource[] = [];
		try {
			resources = loadContextResources(m.cwd, m.session?.resourceLoader);
		} catch {
			/* 读不到注入文件就按空算 Memory */
		}
		void buildContextBreakdown(m, resources).then((breakdown) => {
			if (!m.disposed) publish(m, { type: "context_breakdown", breakdown, ts: Date.now() });
		}, () => undefined);
	});
}

/** 资源加载器注入文件的展示上限：同一份全文已经随快照的 contextResources 下发过一次，
 *  轨迹条目的 detail 只留头部供列表预览与搜索——两处不再各带一份全文 */
const TRAJ_CONTEXT_DETAIL_MAX_CHARS = 4_000;

/** resources 已经算过（快照）就传进来，免得资源发现结果再读一遍 */
function environmentTrajectory(m: Managed, session: AgentSession | null, known?: ContextResource[]): TrajEntry[] {
	const ts = m.ledger.entries[0]?.ts ?? Date.now();
	const entries: TrajEntry[] = [];
	if (session?.systemPrompt) {
		entries.push({
			seq: -1,
			kind: "system",
			ts,
			title: "Initial System Prompt",
			detail: session.systemPrompt,
		});
	}

	try {
		const resources = known ?? loadContextResources(m.cwd, m.session?.resourceLoader);
		resources.forEach((resource, index) => entries.push({
			seq: -2 - index,
			kind: "context",
			ts,
			title: resource.path,
			// 全文在快照 contextResources 里；这里只留头部，快照不再双份序列化
			detail: resource.content.length > TRAJ_CONTEXT_DETAIL_MAX_CHARS
				? `${resource.content.slice(0, TRAJ_CONTEXT_DETAIL_MAX_CHARS)}…`
				: resource.content,
		}));
	} catch {
		/* Resource discovery diagnostics are already surfaced by Pi. */
	}
	return entries;
}

function publishEnvironmentTrajectory(m: Managed, session: AgentSession): void {
	for (const entry of environmentTrajectory(m, session)) {
		publish(m, { type: "traj", entry, ts: Date.now() });
	}
}

export async function ensureSession(m: Managed): Promise<AgentSession> {
	if (m.disposed) throw new Error("session is disposed");
	if (m.creating) return m.creating;
	if (m.session) return m.session;
	m.creating = (async () => {
		const previousDisposal = pathDisposals.get(m.sessionPath);
		if (previousDisposal) {
			await previousDisposal;
			if (m.disposed) throw new Error("session is disposed");
			// Shutdown hooks may append to the file. Reopen only after they finish.
			m.sm = openSessionManager(m.sessionPath);
			m.diskTracker = new SessionDiskTracker(m.sessionPath, 0);
		}
		const occupied = [...sessions.values()].filter((item) => item !== m && !item.disposed && (item.session || item.creating));
		if (occupied.length >= MAX_HOT_SESSIONS) {
			const candidate = occupied.filter((item) => item.session && !item.creating && !isManagedBusy(item) && !hasViewers(item)).sort((a, b) => a.lastActive - b.lastActive)[0];
			if (candidate) {
				await disposeSessionPath(candidate.sessionPath);
				if ([...sessions.values()].filter((item) => item !== m && !item.disposed && (item.session || item.creating)).length >= MAX_HOT_SESSIONS) throw new Error("运行中的会话过多，请稍后重试。");
			}
			else throw new Error("运行中的会话过多，请关闭一个空闲会话后重试。");
		}
		const hadLoader = Boolean(peekResourceLoader(m.cwd));
		await resourceLoaderReady(m.cwd);
		await refreshSettingsManagerIfStale(m.cwd);
		if (hadLoader) await refreshResourceLoaderIfStale(m.cwd, { fresh: true });
		const settingsManager = getSettingsManager(m.cwd);
		const piTerminalExt = createPiTerminalExtension({
			scopeKey: normalizeTerminalScopeKey(m.sessionPath, m.cwd),
			cwd: m.cwd,
			onActivity: (activity) => publish(m, { type: "terminal_activity", ...activity, ts: Date.now() }),
		});
		const loader = await createSessionResourceLoader(m.cwd, undefined, [piTerminalExt, createPiMemoryExtension({ cwd: m.cwd })]);
		let created: AgentSession | undefined;
		let modelRuntime: AgentSession["modelRuntime"] | undefined;
		try {
			if (m.disposed) throw new Error("session is disposed");
			modelRuntime = await createSessionModelRuntime(await getModelRuntime());
			const ownedRuntime = modelRuntime;
			const reloadResources = loader.reload.bind(loader);
			loader.reload = async (options) => {
				await reloadResources(options);
				await clearSessionModelProviders(ownedRuntime);
			};
			// SDK createAgentSession 仅在 messages.length > 0 时恢复分支记录的 model_change / thinking_level_change；
			// 新会话首轮冷启动前（messages 为空）必须显式透传，否则会被 settings.json 默认模型覆盖。
			const branch = m.sm.getBranch();
			const hasMessages = branch.some((entry) => entry.type === "message");
			const hasModelEntry = branch.some((entry) => entry.type === "model_change");
			const hasThinkingEntry = branch.some((entry) => entry.type === "thinking_level_change");
			const recordedContext = !hasMessages && (hasModelEntry || hasThinkingEntry) ? m.sm.buildSessionContext() : undefined;
			const recordedModelRef = hasModelEntry ? recordedContext?.model ?? undefined : undefined;
			const preselectedModel = recordedModelRef ? modelRuntime.getModel(recordedModelRef.provider, recordedModelRef.modelId) : undefined;
			const initialModel = preselectedModel && modelRuntime.hasConfiguredAuth(preselectedModel.provider) ? preselectedModel : undefined;
			const initialThinkingLevel = m.desiredThinkingLevel ?? (!hasMessages && hasThinkingEntry ? recordedContext?.thinkingLevel : undefined);
			const { session } = await createAgentSession({
				cwd: m.cwd,
				agentDir: getAgentDir(),
				sessionManager: m.sm,
				modelRuntime,
				...(initialModel ? { model: initialModel as never } : {}),
				...(initialThinkingLevel ? { thinkingLevel: initialThinkingLevel as never } : {}),
				resourceLoader: loader,
				settingsManager,
				// 扩展命令换出来的会话：session_start 要带上来由和上一个会话（否则扩展只能看到 "startup"）
				...(m.sessionStart ? { sessionStartEvent: { type: "session_start" as const, ...m.sessionStart } } : {}),
			});
			m.sessionStart = undefined;
			created = session;
			if (m.disposed) throw new Error("session is disposed");
			m.session = session;
			// SDK 按 defaultTools 设置算出的初始激活集（含 "+codemode" 这类显式开启）
			m.requestedTools = new Set(session.getActiveToolNames());
			installSessionHooks(m, session);
			applySessionTools(m, session);
			session.subscribe((evt) => {
				if (m.disposed) return;
				try { translate(m, evt); }
				catch (error) { console.warn("[piweb] Session event failed", error); publish(m, { type: "error", message: "An event could not be displayed; reconnect to refresh the session.", ts: Date.now() }); }
			});
			const ui = createExtensionUiBridge({ publish: (evt) => publish(m, evt), hasViewers: () => !m.disposed && hasViewers(m), isHeadless: () => m.headless === true });
			m.ui = ui;
			await session.bindExtensions({
				mode: "rpc",
				uiContext: ui.uiContext as never,
				// 扩展命令里的 ctx.newSession / ctx.fork / ctx.navigateTree / ctx.switchSession / ctx.reload /
				// ctx.waitForIdle：不传的话 SDK 的默认实现是静默 no-op 并回「没取消」，扩展以为成功其实什么都没发生
				commandContextActions: extensionCommandActions(m, session),
				shutdownHandler: () => {
					// ctx.shutdown()：pi 终端是退出进程；Web 里进程还要服务别的会话，等价动作是让这份会话收工
					m.shutdownRequested = true;
					setImmediate(() => requestExtensionShutdown(m));
				},
				onError: (error) => {
					publish(m, { type: "error", message: `扩展 ${error.extensionPath.split(/[\\/]/).pop()} 在 ${error.event} 出错：${error.error}`, ts: Date.now() });
				},
				abortHandler: () => void session.abort().catch(() => undefined),
			});
			if (m.disposed) throw new Error("session is disposed");
			if (!hasMessages && recordedModelRef && !initialModel) {
				const extensionModel = modelRuntime.getModel(recordedModelRef.provider, recordedModelRef.modelId);
				if (extensionModel && modelRuntime.hasConfiguredAuth(extensionModel.provider)
					&& (session.model?.provider !== extensionModel.provider || session.model?.id !== extensionModel.id)) {
					await session.setModel(extensionModel as never, { persist: false });
					if (initialThinkingLevel) {
						session.setThinkingLevel(clampThinkingLevel(extensionModel as any, initialThinkingLevel as any) as never);
					}
				}
			}
			m.suppressThinkingPublish = true;
			try {
				reapplyDesiredLevel(m, session);
			} finally {
				m.suppressThinkingPublish = false;
			}
			applySessionTools(m, session);
			m.resourceVersion = resourceLoaderVersion(m.cwd);
			publishModelState(m, session);
			publishEnvironmentTrajectory(m, session);
			publishTools(m, session);
			publishResources(m);
			publishUsage(m);
			return session;
		} catch (error) {
			m.ui?.dispose();
			m.ui = null;
			// session_start 可能已经跑过（MCP 在连服务器）：先发 session_shutdown 收尾，再废掉扩展 runtime
			const runtime = loader.getExtensions().runtime;
			if (created) await shutdownSession(created).finally(() => runtime.invalidate());
			else {
				runtime.invalidate();
				if (modelRuntime) await releaseSessionModelRuntime(modelRuntime).catch((cleanupError) => console.warn("[piweb] Model cleanup failed", cleanupError));
			}
			m.session = null;
			throw error;
		}
	})().catch((err) => {
		if (!m.disposed) publish(m, { type: "error", message: String(err?.message ?? err), ts: Date.now() });
		throw err;
	}).finally(() => { m.creating = null; });
	return m.creating;
}

function isManagedBusy(m: Managed, ownSubmission = false): boolean {
	recoverSettledStop(m);
	return (!ownSubmission && m.promptSubmitting) || m.resourceReloading || m.runActive || m.commandRunning === true || !!m.stopping || m.stopFailed === true || m.bashActive === true || !!(m.session && !m.session.isIdle);
}

function recoverSettledStop(m: Managed): void {
	if (m.stopFailed && !m.stopping && !m.commandRunning && !m.bashActive && m.session?.isIdle) {
		m.stopFailed = false;
		m.runActive = false;
	}
}

/** SDK 注册即激活的规则：direct / model-only 曝光、且没有写 defaultActive: false */
function activatedOnRegistration(session: AgentSession): Set<string> {
	return new Set(session.getAllTools()
		.filter((tool) => (tool.exposure === "direct" || tool.exposure === "model-only") && session.getToolDefinition(tool.name)?.defaultActive !== false)
		.map((tool) => tool.name));
}

/**
 * 开哪些工具按 SDK 的规则：注册即激活的，加上 SDK / 扩展明确要求打开的（requestedTools）。
 * codemode、tool_search 是 defaultActive: false，延迟加载的 MCP 工具不直接声明。
 */
function activeToolNamesForSession(m: Managed, session: AgentSession): string[] {
	const auto = activatedOnRegistration(session);
	return listAllToolNames(session).filter((name) => auto.has(name) || m.requestedTools.has(name));
}

/** installSessionHooks 包装前的原始 setActiveToolsByName：PiWeb 自己落工具集时不能被记成"扩展要求" */
function createSessionHookState() {
	return {
		rawSetActiveTools: new WeakMap<AgentSession, (names: string[]) => void>(),
		rawReloads: new WeakMap<AgentSession, AgentSession["reload"]>(),
		commandReloads: new WeakMap<AgentSession, () => Promise<void>>(),
		reloadTasks: new WeakMap<Managed, Promise<void>>(),
		failedResourceReloadVersions: new WeakMap<Managed, number>(),
		scheduledResourceReloads: new WeakSet<Managed>(),
	};
}
const { rawSetActiveTools, rawReloads, commandReloads, reloadTasks, failedResourceReloadVersions, scheduledResourceReloads } =
	globalForAgentManager.__piWebSessionHooks ??= createSessionHookState();
const guardedTools = new WeakSet<object>();

function guardGrowthTools(m: Managed, session: AgentSession): void {
	const tools = session.agent?.state?.tools;
	if (!Array.isArray(tools)) return;
	for (const tool of tools) {
		if (guardedTools.has(tool)) continue;
		const execute = tool.execute;
		tool.execute = async (...args) => {
			if (m.disposed) throw new Error("Session is disposed");
			return execute.call(tool, ...args);
		};
		guardedTools.add(tool);
	}
}

function applySessionTools(m: Managed, session: AgentSession): void {
	const names = activeToolNamesForSession(m, session);
	(rawSetActiveTools.get(session) ?? session.setActiveToolsByName.bind(session))(names);
	guardGrowthTools(m, session);
}

function restoreRegisteredPackageTools(m: Managed, session: AgentSession): boolean {
	const active = new Set(listActiveTools(session));
	const missing = session.getAllTools().filter((tool) => tool.sourceInfo?.origin === "package"
		&& (tool.exposure === "direct" || tool.exposure === "model-only")
		&& !active.has(tool.name) && !m.deactivatedTools?.has(tool.name)
		&& session.getToolDefinition(tool.name)?.defaultActive !== false);
	if (!missing.length) return false;
	(rawSetActiveTools.get(session) ?? session.setActiveToolsByName.bind(session))([...active, ...missing.map((tool) => tool.name)]);
	guardGrowthTools(m, session);
	return true;
}

/**
 * SDK 的 session.dispose() 不发 session_shutdown（只有 AgentSessionRuntime 发）：不补发，扩展收不到收尾信号，
 * 内置 MCP 拉起的 stdio 服务器进程会一直挂着。先同步停掉 agent，收尾最多等 5 秒，再 dispose。
 */
const shuttingDown = new WeakMap<AgentSession, Promise<void>>();

function shutdownSession(session: AgentSession): Promise<void> {
	// 创建中途被回收时，disposeSession 与 ensureSession 的 catch 会各收尾一次
	const existing = shuttingDown.get(session);
	if (existing) return existing;
	try {
		session.agent.abort();
	} catch {
		/* ignore */
	}
	let shutdown: Promise<unknown> = Promise.resolve();
	try {
		const runner = session.extensionRunner;
		if (runner.hasHandlers("session_shutdown")) shutdown = runner.emit({ type: "session_shutdown", reason: "quit" });
	} catch {
		/* 扩展 runtime 已失效：没有可收尾的了 */
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS);
		timer.unref?.();
	});
	const done = Promise.race([shutdown.then(() => undefined, (error) => console.warn("[piweb] Extension shutdown failed", error)), timeout]).finally(async () => {
		clearTimeout(timer);
		try {
			session.dispose();
		} catch (error) {
			console.warn("[piweb] Session disposal failed", error instanceof Error ? error.name : "UnknownError");
		}
		try {
			await releaseSessionModelRuntime(session.modelRuntime);
		} catch (error) {
			console.warn("[piweb] Model runtime cleanup failed", error);
		}
	});
	shuttingDown.set(session, done);
	return done;
}

function publishTools(m: Managed, session: AgentSession | null): void {
	const tools = snapshotTools(m, session);
	publish(m, {
		type: "tools",
		active: tools.active,
		all: tools.all.map((tool) => tool.name),
		ts: Date.now(),
	});
	publishContextBreakdown(m);
}

function schedulePendingResourceReload(m: Managed): void {
	if (m.disposed || !m.resourceReloadPending || scheduledResourceReloads.has(m)
		|| failedResourceReloadVersions.get(m) === resourceLoaderVersion(m.cwd)) return;
	scheduledResourceReloads.add(m);
	queueMicrotask(() => {
		scheduledResourceReloads.delete(m);
		if (m.disposed || !m.resourceReloadPending
			|| failedResourceReloadVersions.get(m) === resourceLoaderVersion(m.cwd)) return;
		// reloadManagedResources publishes the failure; background callers must also consume its rejection.
		void reloadManagedResources(m).catch(() => undefined);
	});
}

/** Wait briefly if an active performReload task is finishing before accepting user input. */
async function waitWhileReloading(m: Managed, ownSubmission = false): Promise<string | null> {
	const task = reloadTasks.get(m);
	if (task) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			task.catch(() => undefined),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, 3000);
				timer.unref?.();
			}),
		]);
		clearTimeout(timer);
	}
	return (!ownSubmission && m.promptSubmitting) || m.resourceReloading ? "session is busy accepting another command" : null;
}

/** Reserve before waiting on any reload or session creation. */
async function claimSubmission(m: Managed): Promise<string | null> {
	recoverSettledStop(m);
	if (m.promptSubmitting || m.commandRunning || m.bashActive || m.stopping || m.stopFailed || (m.resourceReloading && !reloadTasks.has(m))) return "session is busy accepting another command";
	m.promptSubmitting = true;
	m.submissionCancelled = false;
	const busy = m.resourceReloading ? await waitWhileReloading(m, true) : null;
	if (busy || m.disposed) {
		m.promptSubmitting = false;
		return busy ?? "session is disposed";
	}
	return null;
}

/**
 * session.reload 的统一实现。提交前的资源检查和扩展命令处理器都持有 prompt 提交占位，不算「忙」，
 * 其余忙态（正在跑、正在压缩、正在重载）照常挡住；正常路径仍按 isManagedBusy 判。
 */
async function performReload(
	m: Managed,
	session: AgentSession,
	options: { beforeSessionStart?: () => void | Promise<void> } | undefined,
	fromCommand: boolean,
): Promise<void> {
	const rawReload = rawReloads.get(session);
	if (!rawReload) throw new Error("session is not ready");
	if (fromCommand ? m.resourceReloading || m.runActive || !session.isIdle : isManagedBusy(m)) throw new Error("session is busy");
	let attemptedVersion = resourceLoaderVersion(m.cwd);
	m.resourceReloadPending = false;
	m.resourceReloading = true;
	let task!: Promise<void>;
	task = (async () => {
		let reloadFailed = false;
		let hasPublishError = false;
		let publishError: unknown;
		try {
			await withResourceLock(async () => {
				if (m.disposed || m.runActive || !session.isIdle) throw new Error("session is busy");
				attemptedVersion = resourceLoaderVersion(m.cwd);
				m.ui?.cancelPending();
				m.ui?.resetDecorations();
				await rawReload({ beforeSessionStart: async () => {
					// reload 绕过包装直接按 defaultTools 重算了激活集（新加进 defaultTools 的工具会被打开）
					for (const name of listActiveTools(session)) m.requestedTools.add(name);
					applySessionTools(m, session);
					await options?.beforeSessionStart?.();
					applySessionTools(m, session);
				} });
				// session_start may register or activate tools, so the final tool set is part of reload success.
				applySessionTools(m, session);
				swapCurrentModelObject(session);
				reapplyDesiredLevel(m, session);
				await syncSessionSettingsDefaults(m);
			});
			m.resourceVersion = attemptedVersion;
			m.resourceReloadPending ||= attemptedVersion !== resourceLoaderVersion(m.cwd);
			failedResourceReloadVersions.delete(m);
		} catch (error) {
			reloadFailed = true;
			m.resourceReloadPending = true;
			failedResourceReloadVersions.set(m, attemptedVersion);
			throw error;
		} finally {
			m.resourceReloading = false;
			if (reloadTasks.get(m) === task) reloadTasks.delete(m);
			if (!m.disposed) {
				try {
					publishTools(m, session);
					publishEnvironmentTrajectory(m, session);
					publishResources(m);
				} catch (error) {
					if (reloadFailed) console.warn("[piweb] Failed to publish resource refresh state", error);
					else {
						m.resourceReloadPending = true;
						failedResourceReloadVersions.set(m, attemptedVersion);
						publishError = error;
						hasPublishError = true;
					}
				}
			}
		}
		if (hasPublishError) throw publishError;
	})();
	reloadTasks.set(m, task);
	await task;
	schedulePendingResourceReload(m);
}

/** SDK reload 自动启用扩展工具，注册新工具也会刷新全集；统一在激活边界跟踪 requestedTools 并挂上生长等待钩子。 */
function installSessionHooks(m: Managed, session: AgentSession): void {
	const setActive = session.setActiveToolsByName.bind(session);
	rawSetActiveTools.set(session, setActive);
	session.setActiveToolsByName = (names) => {
		const wanted = [...new Set(names)];
		// 扩展传的是完整列表（多半是 getActiveTools() 加减几项）：原本激活、这次没列的算关掉，其余都算要求打开
		const deactivated = m.deactivatedTools ??= new Set<string>();
		for (const name of listActiveTools(session)) {
			if (wanted.includes(name)) continue;
			m.requestedTools.delete(name);
			deactivated.add(name);
		}
		for (const name of wanted) {
			m.requestedTools.add(name);
			deactivated.delete(name);
		}
		const available = new Set(listAllToolNames(session));
		setActive(wanted.filter((name) => available.has(name)));
		guardGrowthTools(m, session);
	};
	const navigate = session.navigateTree.bind(session);
	session.navigateTree = async (...args) => {
		const result = await navigate(...args);
		if (!result.cancelled && !m.disposed && !isManagedBusy(m, true) && restoreRegisteredPackageTools(m, session)) publishTools(m, session);
		return result;
	};
	rawReloads.set(session, session.reload.bind(session));
	commandReloads.set(session, () => performReload(m, session, undefined, true));
	session.reload = (options) => performReload(m, session, options, false);
}

function listAllToolNames(session: AgentSession): string[] {
	const all = (session as unknown as { getAllTools?: () => Array<{ name: string }> }).getAllTools?.();
	return all ? all.map((t) => t.name) : [];
}

function listActiveTools(session: AgentSession): string[] {
	// SDK 的真名是 getActiveToolNames（getActiveTools 不存在）
	const active = (session as unknown as { getActiveToolNames?: () => string[] }).getActiveToolNames?.();
	return active ?? [];
}

// ---------- 扩展命令的会话操作（对应 SDK 的 AgentSessionRuntime） ----------

/**
 * PiWeb 一个会话一份 JSONL，一个进程里可以同时开好几个，所以「换会话」不是替换运行时，
 * 而是把目标会话热启动、把浏览器领过去（session_navigate）。语义与 pi 的 ctx.newSession /
 * ctx.fork / ctx.switchSession 对齐：session_before_* 事件照发（扩展可取消），session_start
 * 带上 reason 与上一个会话，命令上下文回调（withSession）拿到新会话的上下文。
 */
async function emitBeforeSwitch(session: AgentSession, reason: "new" | "resume", targetSessionFile?: string): Promise<boolean> {
	try {
		const runner = session.extensionRunner;
		if (!runner?.hasHandlers("session_before_switch")) return false;
		const result = await runner.emit({ type: "session_before_switch", reason, targetSessionFile });
		return result?.cancel === true;
	} catch {
		return false;
	}
}

async function emitBeforeFork(session: AgentSession, entryId: string, position: "before" | "at"): Promise<boolean> {
	try {
		const runner = session.extensionRunner;
		if (!runner?.hasHandlers("session_before_fork")) return false;
		const result = await runner.emit({ type: "session_before_fork", entryId, position });
		return result?.cancel === true;
	} catch {
		return false;
	}
}

/** 建分支出来的会话文件（不热启动）：有 entryId 就从该条目切，否则整份克隆 */
function forkTarget(m: Managed, entryId: string, position: "before" | "at"): Managed {
	const entry = m.sm.getEntry(entryId) as { id?: string; parentId?: string | null; type?: string; message?: { role?: string } } | null;
	if (!entry?.id) throw new Error("Invalid entry ID for forking");
	const leafId = position === "at" ? entry.id : entry.parentId ?? null;
	if (position === "before" && (entry.type !== "message" || entry.message?.role !== "user")) throw new Error("Invalid entry ID for forking");
	if (!leafId) {
		const sm = SessionManager.create(m.cwd, m.sm.getSessionDir());
		sm.newSession({ parentSession: m.sessionPath });
		const created = sm.getSessionFile();
		if (!created) throw new Error("failed to create forked session");
		return registerManaged(created, m.cwd, sm);
	}
	if (!existsSync(m.sessionPath)) throw new Error("This session has not been saved yet. Send a message before forking it.");
	const sm = openSessionManager(m.sessionPath, m.sm.getSessionDir());
	const forked = sm.createBranchedSession(leafId);
	if (!forked) throw new Error("failed to create forked session");
	return registerManaged(forked, sm.getCwd() || m.cwd, sm);
}

/** 目标会话就位：热启动（带 session_start 来由）、跑扩展的回调，最后让浏览器打开它 */
async function adoptReplacement(
	m: Managed,
	target: Managed,
	reason: "new" | "resume" | "fork",
	hooks: { setup?: (sm: SessionManager) => unknown; withSession?: (ctx: ReturnType<AgentSession["createReplacedSessionContext"]>) => unknown },
): Promise<void> {
	target.sessionStart = { reason, previousSessionFile: m.sessionPath };
	// 新建 / 分叉出来的会话：思考档位跟着来源会话走，不必让用户再选一次。
	// 切到已有会话（resume）不动它：那份会话有自己保存过的选择。
	if (reason !== "resume") {
		target.desiredThinkingLevel = m.desiredThinkingLevel;
	}
	const next = await ensureSession(target);
	if (hooks.setup) {
		await hooks.setup(next.sessionManager);
		next.refreshContext();
	}
	await hooks.withSession?.(next.createReplacedSessionContext());
	publish(m, { type: "session_navigate", sessionPath: target.sessionPath, reason, ts: Date.now() });
}

function extensionCommandActions(m: Managed, session: AgentSession): ExtensionCommandContextActions {
	return {
		waitForIdle: () => session.waitForIdle(),
		newSession: async (options) => {
			if (await emitBeforeSwitch(session, "new")) return { cancelled: true };
			const sm = SessionManager.create(m.cwd, m.sm.getSessionDir());
			if (options?.parentSession) sm.newSession({ parentSession: options.parentSession });
			const created = sm.getSessionFile();
			if (!created) throw new Error("failed to create session file");
			await adoptReplacement(m, registerManaged(created, m.cwd, sm), "new", { setup: options?.setup, withSession: options?.withSession });
			return { cancelled: false };
		},
		fork: async (entryId, options) => {
			const position = options?.position === "at" ? "at" : "before";
			if (await emitBeforeFork(session, entryId, position)) return { cancelled: true };
			await adoptReplacement(m, forkTarget(m, entryId, position), "fork", { withSession: options?.withSession });
			return { cancelled: false };
		},
		navigateTree: async (targetId, options) => {
			const result = await session.navigateTree(targetId, {
				summarize: options?.summarize,
				customInstructions: options?.customInstructions,
				replaceInstructions: options?.replaceInstructions,
				label: options?.label,
			});
			// 分支换了：浏览器手里的消息列表已经过时，让它重连拿新快照
			if (!result.cancelled) publish(m, { type: "resync", ts: Date.now() });
			return { cancelled: result.cancelled };
		},
		switchSession: async (sessionPath, options) => {
			const target = getManaged(await resolveSessionPath(encodeSessionId(path.resolve(sessionPath))));
			if (await emitBeforeSwitch(session, "resume", target.sessionPath)) return { cancelled: true };
			if (target === m) await options?.withSession?.(session.createReplacedSessionContext());
			else await adoptReplacement(m, target, "resume", { withSession: options?.withSession });
			return { cancelled: false };
		},
		reload: () => commandReloads.get(session)?.() ?? Promise.resolve(),
	};
}

/**
 * ctx.shutdown()：pi 终端是退出进程，Web 里进程还要服务别的会话，等价动作是让这份会话收工
 * （释放 MCP 之类的扩展资源，会话文件留着，页面重连后照常冷读）。
 * 只等真正的忙态，不等发起这次命令的那次提交（否则永远等不到）。
 */
async function shutdownFromExtensionCommand(m: Managed, attempt = 0): Promise<void> {
	if (!m.shutdownRequested || m.disposed) return;
	if (m.creating || m.resourceReloading || m.runActive || m.commandRunning || m.bashActive || (m.session && !m.session.isIdle)) {
		// 没有下一轮 agent_settled 可以依赖时自己重试；最多等约 10 秒，之后放弃（下次命令/回收还会收）
		if (attempt < 40) setTimeout(() => requestExtensionShutdown(m, attempt + 1), 250).unref?.();
		return;
	}
	m.shutdownRequested = false;
	await disposeSessionPath(m.sessionPath);
}

function requestExtensionShutdown(m: Managed, attempt = 0): void {
	void shutdownFromExtensionCommand(m, attempt).catch((error) => {
		console.warn("[piweb] Extension shutdown failed", error);
		if (!m.disposed) publish(m, { type: "error", message: "会话未能完成关闭，请稍后重试。", ts: Date.now() });
	});
}

const disposalTasks = new WeakMap<Managed, Promise<void>>();
const pathDisposals = new Map<string, Promise<void>>();

export function disposeSession(m: Managed): Promise<void> {
	const existing = disposalTasks.get(m);
	if (existing) return existing;
	if (m.disposed) return Promise.resolve();
	m.disposed = true;
	m.resourceWatchUnsub?.();
	m.resourceWatchUnsub = undefined;
	for (const key of writeBases.keys()) {
		if (key.startsWith(`${m.sessionPath}\u0000`)) writeBases.delete(key);
	}
	m.ui?.dispose();
	m.ui = null;
	m.growth?.dispose();
	m.growth = null;
	clearAgentBudget(m);
	for (const send of m.subscribers) {
		try {
			send(m.seq, JSON.stringify({ type: "status", isStreaming: false, state: "disposed", ts: Date.now() }));
		} catch {
			/* ignore */
		}
	}
	m.subscribers.clear();
	if (sessions.get(m.sessionPath) === m) sessions.delete(m.sessionPath);
	const predecessor = pathDisposals.get(m.sessionPath);
	const creating = m.creating;
	const session = m.session;
	const task = (async () => {
		await predecessor;
		const created = creating ? await creating.catch(() => null) : null;
		if (session) await shutdownSession(session);
		if (created && created !== session) await shutdownSession(created);
	})();
	disposalTasks.set(m, task);
	pathDisposals.set(m.sessionPath, task);
	void task
		.catch((error) => console.warn("[piweb] Session cleanup failed", error))
		.finally(() => {
			if (pathDisposals.get(m.sessionPath) === task) pathDisposals.delete(m.sessionPath);
		});
	return task;
}

/**
 * 让某个会话立刻收工：中断正在跑的回合并回收 agent。
 * 归档用它——归档后会话从工作区消失，若它的回合还在后台跑，用户看不见却仍在消耗 token。
 * 只影响这一个会话，其它会话的运行不受影响（LRU/空闲回收同样跳过 busy 的会话）。
 */
export async function disposeSessionPath(sessionPath: string): Promise<void> {
	const m = sessions.get(sessionPath);
	if (!m) { await pathDisposals.get(sessionPath); return; }
	const session = m.session ?? (m.creating ? await m.creating.catch(() => null) : null);
	if (session && (session.isStreaming || m.runActive || m.commandRunning || m.bashActive)) {
		// 停不下来（工具不响应中止）也照常回收：删除 / 归档是这种会话唯一的出口，
		// 不回收的话 stopFailed 会一直挡住提交和空闲回收，只能重启服务。shutdownSession 自带收尾上限。
		if (!(await stopManagedRun(m, session))) console.warn("[piweb] Stop did not finish; disposing the session anyway");
	}
	await disposeSession(m);
}

function trimColdSessions(keep?: Managed): void {
	const cold = [...sessions.values()].filter((m) => !m.session && !m.creating && !m.disposed);
	const evictable = cold.filter((m) => m !== keep && !isManagedBusy(m) && !hasViewers(m)).sort((a, b) => a.lastActive - b.lastActive);
	for (const m of evictable.slice(0, Math.max(0, cold.length - MAX_COLD_SESSIONS))) void disposeSession(m);
}

/** 空闲回收 + 活跃数上限（LRU） */
export function reap(): void {
	const now = Date.now();
	for (const m of [...sessions.values()]) {
		if (hasViewers(m) || now - m.lastActive <= IDLE_MS) continue;
		if (!m.creating && !isManagedBusy(m)) disposeSession(m);
	}
	const active = [...sessions.values()].filter((m) => m.session);
	if (active.length > MAX_ACTIVE) {
		const evictable = active
			.filter((m) => !m.creating && !isManagedBusy(m) && !hasViewers(m))
			.sort((a, b) => a.lastActive - b.lastActive);
		for (const m of evictable.slice(0, active.length - MAX_ACTIVE)) disposeSession(m);
	}
	trimColdSessions();
}

// 定时器挂 globalThis：开发热重载会重新求值本模块，不清掉旧的就会一份份叠加
{
	const store = globalThis as typeof globalThis & { __piWebReaper?: ReturnType<typeof setInterval> };
	if (store.__piWebReaper) clearInterval(store.__piWebReaper);
	store.__piWebReaper = setInterval(reap, 60_000);
	store.__piWebReaper.unref?.();
}

// ---------- 资源清单（技能 / 提示模板 / 扩展命令 / 信任 / 诊断） ----------

type ResourceBundle = Pick<WebSnapshot, "skills" | "promptTemplates" | "extensionCommands" | "projectTrust" | "resourceDiagnostics">;

/**
 * 会话还不存在时也能发现命令：不绑定运行时、不发 session_start、不启动 MCP。
 * 新会话页和冷会话的斜杠补全都靠它，等第一次提问才建会话。
 */
export async function loadWorkspaceResources(cwd: string): Promise<ResourceBundle> {
	await refreshSettingsManagerIfStale(cwd);
	await refreshResourceLoaderIfStale(cwd, { fresh: true });
	const modelRegistry = new ModelRegistry(await getModelRuntime());
	return withResourceLock(async () => {
		const loader = getResourceLoader(cwd);
		const { extensions, runtime } = loader.getExtensions();
		const runner = new ExtensionRunner(extensions, runtime, cwd, SessionManager.inMemory(cwd), modelRegistry);
		return collectResources({ cwd, session: null }, runner);
	});
}

interface WorkspaceChangeSubscription {
	version: number;
	listeners: Set<(version: number) => void>;
	unsub?: () => void;
}

const workspaceSubscriptions = new Map<string, WorkspaceChangeSubscription>();
const workspaceSyncJobs = new Map<string, { promise: Promise<boolean>; rerunFresh: boolean }>();

function workspaceKey(cwd: string): string {
	const resolved = path.resolve(cwd);
	return process.platform === "win32" ? resolved.replace(/\\/g, "/").toLowerCase() : resolved.replace(/\\/g, "/");
}

function notifyWorkspaceListeners(cwd: string): void {
	const entry = workspaceSubscriptions.get(workspaceKey(cwd));
	if (!entry) return;
	entry.version += 1;
	for (const listener of [...entry.listeners]) {
		try { listener(entry.version); } catch { /* listener failure must not break other streams */ }
	}
}

export function workspaceChangeVersion(cwd: string): number {
	return workspaceSubscriptions.get(workspaceKey(cwd))?.version ?? 0;
}

export async function primeWorkspaceWatch(cwd: string): Promise<void> {
	const resolved = path.resolve(cwd);
	getSettingsManager(resolved);
	await resourceLoaderReady(resolved);
	await refreshSettingsManagerIfStale(resolved);
	await refreshResourceLoaderIfStale(resolved);
}

/**
 * Subscribe to real-time settings/resource changes for a workspace (used by Hero/draft SSE).
 * Ref-counts the underlying fs.watch handles and closes them immediately on last unsubscribe.
 */
export function subscribeWorkspaceChanges(cwd: string, listener: (version: number) => void): () => void {
	const resolved = path.resolve(cwd);
	getSettingsManager(resolved);
	void resourceLoaderReady(resolved).catch(() => undefined);
	const key = workspaceKey(resolved);
	let entry = workspaceSubscriptions.get(key);
	if (!entry) {
		entry = { version: 0, listeners: new Set() };
		workspaceSubscriptions.set(key, entry);
	}
	entry.listeners.add(listener);
	if (!entry.unsub) {
		entry.unsub = watchWorkspaceResources(resolved, getAgentDir(), () => {
			void syncWorkspaceForExternalChange(resolved).catch(() => undefined);
		});
	}
	let active = true;
	return () => {
		if (!active) return;
		active = false;
		const current = workspaceSubscriptions.get(key);
		if (!current || current !== entry) return;
		current.listeners.delete(listener);
		if (current.listeners.size === 0) {
			current.unsub?.();
			current.unsub = undefined;
			workspaceSubscriptions.delete(key);
		}
	};
}

/**
 * Detect external settings/resource/model file changes for `cwd`, reload in-memory managers/loaders,
 * push SSE updates to connected sessions (preserving explicit per-session thinking levels),
 * and notify workspace subscribers.
 */
export async function syncWorkspaceForExternalChange(cwd: string, options: { fresh?: boolean } = {}): Promise<boolean> {
	const resolved = path.resolve(cwd);
	const key = workspaceKey(resolved);
	const existing = workspaceSyncJobs.get(key);
	if (existing) {
		if (options.fresh !== false) existing.rerunFresh = true;
		return existing.promise;
	}
	const state = { promise: null as unknown as Promise<boolean>, rerunFresh: false };
	const runOnce = async (fresh: boolean): Promise<boolean> => {
		if (fresh) invalidateResourceFingerprintCache(resolved);
		const modelChanged = await refreshModelRuntimeIfFilesChanged();
		const settingsChanged = await refreshSettingsManagerIfStale(resolved);
		const resourcesChanged = await refreshResourceLoaderIfStale(resolved, { fresh });
		if (!modelChanged && !settingsChanged && !resourcesChanged) return false;
		for (const m of [...sessions.values()]) {
			if (m.disposed || workspaceKey(m.cwd) !== key) continue;
			try {
				if (!m.session) {
					if (!m.creating) await syncSessionSettingsDefaults(m, { publishIfCold: true });
					if (hasViewers(m)) {
						publishResources(m);
						publishTools(m, null);
						if (modelChanged) publishUsage(m, true);
					}
					continue;
				}
				if (m.creating || isManagedBusy(m)) {
					m.resourceReloadPending = true;
					failedResourceReloadVersions.delete(m);
					continue;
				}
				if (resourcesChanged || settingsChanged) {
					m.resourceReloadPending = true;
					await reloadManagedResources(m);
				}
				if (modelChanged) {
					swapCurrentModelObject(m.session);
					usageCache.delete(m);
					publishUsage(m, true);
				}
				await syncSessionSettingsDefaults(m);
			} catch {
				/* a single session reload error must not block other sessions or workspace notifications */
			}
		}
		notifyWorkspaceListeners(resolved);
		return true;
	};
	state.promise = (async () => {
		let changed = await runOnce(options.fresh !== false);
		while (state.rerunFresh) {
			state.rerunFresh = false;
			if (await runOnce(true)) changed = true;
		}
		return changed;
	})();
	workspaceSyncJobs.set(key, state);
	try { return await state.promise; }
	finally { if (workspaceSyncJobs.get(key) === state) workspaceSyncJobs.delete(key); }
}

function collectResources(m: Pick<Managed, "cwd" | "session">, commandRunner?: ExtensionRunner): ResourceBundle {
	const loader = m.session?.resourceLoader ?? peekResourceLoader(m.cwd) ?? getResourceLoader(m.cwd);
	const diagnostics: WebSnapshot["resourceDiagnostics"] = [];
	let skills: WebSnapshot["skills"] = [];
	try {
		const r = loader.getSkills();
		skills = r.skills.map((sk) => ({ name: String(sk.name ?? ""), description: String(sk.description ?? "") }));
		for (const d of r.diagnostics ?? []) diagnostics.push({ kind: "skill", path: d.path, message: d.message });
	} catch {
		skills = [];
	}
	let promptTemplates: WebSnapshot["promptTemplates"] = [];
	try {
		const r = loader.getPrompts();
		promptTemplates = r.prompts.map((p) => ({ name: String(p.name ?? ""), description: String(p.description ?? ""), argumentHint: p.argumentHint }));
		for (const d of r.diagnostics ?? []) diagnostics.push({ kind: "prompt", path: d.path, message: d.message });
	} catch {
		promptTemplates = [];
	}
	try {
		for (const e of loader.getExtensions().errors ?? []) diagnostics.push({ kind: "extension", path: e.path, message: e.error });
	} catch {
		/* ignore */
	}
	let extensionCommands: WebSnapshot["extensionCommands"] = [];
	if (m.session || commandRunner) {
		try {
			const runner = commandRunner ?? m.session?.extensionRunner;
			if (runner) {
				extensionCommands = runner.getRegisteredCommands().map((c) => ({
					name: c.invocationName,
					description: String(c.description ?? ""),
					source: String(c.sourceInfo?.path ?? "").split(/[\\/]/).pop() ?? "",
				}));
				for (const d of runner.getCommandDiagnostics() ?? []) diagnostics.push({ kind: "command", path: d.path, message: d.message });
			}
		} catch {
			extensionCommands = [];
		}
	}
	return { skills, promptTemplates, extensionCommands, projectTrust: resolveProjectTrust(m.cwd), resourceDiagnostics: diagnostics };
}

export function publishResources(m: Managed): void {
	publish(m, { type: "resources", ...collectResources(m), ts: Date.now() });
	publishContextBreakdown(m);
}

/**
 * 资源变更后（安装插件 / 新建模板 / 切换信任）：让持有该 cwd 的活跃会话重建扩展运行时
 * （SDK 的 session.reload() = pi 的 /reload），再广播新清单。正在流式的会话跳过，等它空闲。
 */
async function reloadManagedResources(m: Managed, ownSubmission = false): Promise<boolean> {
	if (m.disposed || !m.session || m.creating || isManagedBusy(m, ownSubmission)) return false;
	const attemptedVersion = resourceLoaderVersion(m.cwd);
	m.resourceReloadPending = false;
	try {
		if (ownSubmission) await performReload(m, m.session, undefined, true);
		else {
			await m.session.reload();
			swapCurrentModelObject(m.session);
		}
		return true;
	} catch (err) {
		m.resourceReloadPending = true;
		if (!failedResourceReloadVersions.has(m)) failedResourceReloadVersions.set(m, attemptedVersion);
		publish(m, { type: "error", message: `重载扩展失败：${String((err as Error)?.message ?? err)}`, ts: Date.now() });
		throw err;
	}
}

/**
 * SDK 的 reload 不会换当前模型对象：models.json 改了 baseUrl / contextWindow 后，会话手里还是旧对象。
 * 按 provider/id 从（已就地刷新的）共享 runtime 取一次新的。
 */
function swapCurrentModelObject(session: AgentSession): void {
	const current = session.model;
	const fresh = current && session.modelRuntime.getModel(current.provider, current.id);
	if (fresh && fresh !== current) session.agent.state.model = fresh;
}

/**
 * 共享目录刷新后，给正在用这个模型的会话换上新模型对象（上下文窗口等字段跟着变），再推一次用量让圆环当场更新。
 * 运行中的会话也换：SDK 在扩展注册 provider 时同样会中途替换 agent.state.model，已发出的请求不受影响。
 */
export function refreshSessionModels(provider: string, id: string): number {
	let n = 0;
	for (const m of sessions.values()) {
		const current = m.session?.model;
		if (!m.session || current?.provider !== provider || current.id !== id) continue;
		swapCurrentModelObject(m.session);
		// 换了模型对象（contextWindow 可能变了）：条目数没变也会命中旧缓存，先失效再发
		usageCache.delete(m);
		publishUsage(m, true);
		n += 1;
	}
	return n;
}

onThinkingCapabilitiesChanged((provider, id) => {
	for (const managed of sessions.values()) {
		const session = managed.session;
		if (!session || session.model?.provider !== provider || session.model.id !== id) continue;
		swapCurrentModelObject(session);
		const level = clampThinkingLevel(session.model as never, (managed.desiredThinkingLevel ?? session.thinkingLevel) as never);
		if (level !== session.thinkingLevel) session.setThinkingLevel(level);
		publishModelState(managed, session);
	}
});

/**
 * 按工作区同步最新磁盘设置：SettingsManager.reload() 是异步的，
 * 这里同步构造一份最新快照读取生效值，并触发缓存实例后台刷新（失败时退回缓存实例）。
 * 这样改全局 settings.json 时，带项目级 .pi/settings.json 覆盖的会话仍按项目生效值应用，不会被全局值误覆盖。
 */
function latestSettingsForCwd(cwd: string, cached: SettingsManager): SettingsManager {
	// 测试里的替身只实现 getSteeringMode 等 getter：没有真实 reload/快照能力时直接用替身
	if (typeof cached?.reload !== "function" || typeof cached.getSettings !== "function") return cached;
	try {
		const reloaded = cached.reload();
		if (reloaded && typeof reloaded.catch === "function") reloaded.catch(() => undefined);
	} catch {
		/* 缓存实例刷新失败不影响下面按磁盘快照读取 */
	}
	try {
		return SettingsManager.fromStorage(new JsoncSettingsStorage(path.resolve(cwd), getAgentDir()), {
			projectTrusted: resolveProjectTrust(cwd).trusted,
		});
	} catch {
		return cached;
	}
}

/**
 * 设置面板改了排队投递方式 / 缓存预热：SDK 只在创建会话时把它们读进 agent，
 * settings.json 重新读盘不会改到已经开着的会话，这里当场给它们换上。
 */
export function applySettingsToSessions(patch: { steeringMode?: "all" | "one-at-a-time"; followUpMode?: "all" | "one-at-a-time"; cacheWarming?: "off" | "streaming" | "idle" }, cwd?: string): number {
	if (!patch.steeringMode && !patch.followUpMode && !patch.cacheWarming) return 0;
	let n = 0;
	const failures: unknown[] = [];
	for (const m of sessions.values()) {
		const key = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
		if (cwd && key(m.cwd) !== key(cwd)) continue;
		const session = m.session;
		if (!session) continue;
		try {
			const settings = latestSettingsForCwd(m.cwd, getSettingsManager(m.cwd));
			if (patch.steeringMode) session.agent.steeringMode = settings.getSteeringMode();
			if (patch.followUpMode) session.agent.followUpMode = settings.getFollowUpMode();
			// 预热器要被通知一声才会按新模式重排定时器（顺带把同一个值再写一次，无害）
			if (patch.cacheWarming) session.setCacheWarmingMode(settings.getCacheWarmingMode());
			n += 1;
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length) throw new AggregateError(failures, `${failures.length} session(s) could not apply the saved settings; reopen those chats to retry.`);
	return n;
}

export async function reloadSessionsForCwd(cwd?: string): Promise<number> {
	const key = (p: string) => (process.platform === "win32" ? p.replace(/\\/g, "/").toLowerCase() : p.replace(/\\/g, "/"));
	let n = 0;
	const failures: unknown[] = [];
	for (const m of sessions.values()) {
		if (cwd && key(m.cwd) !== key(cwd)) continue;
		m.resourceReloadPending = Boolean(m.session || m.creating);
		failedResourceReloadVersions.delete(m);
		try {
			if (!m.session) {
				// 冷会话没有扩展运行时可重建，但页面可能开着：把新清单（模板 / 技能 / 信任）推过去
				if (hasViewers(m)) publishResources(m);
				continue;
			}
			if (m.creating || isManagedBusy(m)) {
				m.resourceReloadPending = true;
				publish(m, { type: "error", message: "资源已更新，将在本轮结束后生效", ts: Date.now() });
				publishResources(m);
				continue;
			}
			if (await reloadManagedResources(m)) n += 1;
		} catch (error) {
			if (m.session || m.creating) {
				m.resourceReloadPending = true;
				if (!failedResourceReloadVersions.has(m)) failedResourceReloadVersions.set(m, resourceLoaderVersion(m.cwd));
			}
			failures.push(error);
		}
	}
	if (failures.length) throw new AggregateError(failures, `${failures.length} session(s) could not refresh resources; saved changes remain applied.`);
	return n;
}

// ---------- 快照 ----------

export async function buildSnapshot(m: Managed): Promise<WebSnapshot> {
	touch(m);
	// 冷路径的 prompt/技能/上下文资源都来自加载器，先等发现完成；
	// 用户刚在 prompts/skills/extensions 目录新建了文件的话顺手重载一次（只 stat 几个目录）
	await resourceLoaderReady(m.cwd);
	try {
		// 创建还未完成时，资源版本尚未落定；快照不能把它误标成需要再次 session_start。
		if (m.creating) {
			// 当前创建流程会发布最终资源状态。
		} else if (m.session && isManagedBusy(m)) {
			if (resourceLoaderIsStale(m.cwd) || m.resourceVersion !== resourceLoaderVersion(m.cwd)) m.resourceReloadPending = true;
		} else {
			await refreshSettingsManagerIfStale(m.cwd);
			await refreshResourceLoaderIfStale(m.cwd, { fresh: true });
			if (!m.session) {
				await syncSessionSettingsDefaults(m, { publishIfCold: false });
			} else if (m.resourceReloadPending || m.resourceVersion !== resourceLoaderVersion(m.cwd)) {
				m.resourceReloadPending = true;
				await reloadManagedResources(m);
			} else {
				await syncSessionSettingsDefaults(m);
			}
		}
	} catch {
		/* 重载失败不影响快照 */
	}
	const session = m.session;
	const compactionStartedAt = session ? m.compactionStartedAt : undefined;
	let messages: WebMessage[] = [];
	let snapSeq: number | undefined;
	let model: WebSnapshot["model"];
	let thinkingLevel: string | undefined;
	let isStreaming = false;
	let thinkingLevels: string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

	if (session) {
		const hasInflightFinal = linkInflightFinal(m, session);
		// session.messages 只有当前模型上下文。补回此前的聊天记录，并投影界面状态行。
		let branch: SessionEntry[] = [];
		let history: WebMessage[] = [];
		try {
			branch = m.sm.getBranch();
			const context = m.sm.buildContextEntries();
			if (context[0]?.type === "compaction") {
				const inContext = new Set(context.map((entry) => entry.id));
				history = branch.flatMap((entry) => {
					if (inContext.has(entry.id) || isTimelineNotice(entry)) return [];
					const message = entryToWebMessage(entry);
					return message ? [message] : [];
				});
			}
		} catch {
			/* 条目读不到时只显示上下文 */
		}
		const current = session.messages.flatMap((message) => {
			if (message.role === "compactionSummary") return [];
			if (message.role !== "branchSummary") return [projectMessage(m, message)];
			const entry = branch.find((entry) => entry.type === "branch_summary" && entry.fromId === message.fromId && Date.parse(entry.timestamp) === message.timestamp);
			return [toWebMessage(message, entry?.id)];
		});
		messages = insertTimelineNotices(branch, [...history, ...current]);
		// final 已被 SDK push 时只投影一次；延后的 end 使用相同 streamId 继续更新权威内容。
		if (!hasInflightFinal && m.inflight) {
			const partial = projectMessage(m, m.inflight);
			if (partial.role === "assistant") messages.push({ ...partial, stopReason: "pending" });
		}
		messages = hideImportedTaskNotifications(branch, messages);
		if (m.runningBash) messages.push(m.runningBash);
		snapSeq = m.seq;
		const modelObj: any = session.model;
		if (modelObj) model = { provider: String(modelObj.provider ?? ""), id: String(modelObj.id ?? ""), name: String(modelObj.name ?? modelObj.id ?? "") };
		thinkingLevel = String(session.thinkingLevel ?? "");
		try {
			thinkingLevels = session.getAvailableThinkingLevels() as unknown as string[];
		} catch {
			/* 回退到完整七档 */
		}
		isStreaming = isManagedBusy(m);
	} else {
		snapSeq = m.seq;
		// 冷渲染：从 JSONL 还原消息（不启动 agent），压缩掉的历史也照常显示
		try {
			messages = sessionDisplayMessages(m.sm);
		} catch {
			messages = [];
		}
		try {
			const anySm = m.sm as unknown as { buildSessionContext?: () => { model?: { provider: string; modelId: string } | null; thinkingLevel?: string } };
			const ctx = anySm.buildSessionContext?.();
			if (ctx?.model) model = { provider: ctx.model.provider, id: ctx.model.modelId, name: ctx.model.modelId };
			thinkingLevel = m.desiredThinkingLevel ?? ctx?.thinkingLevel;
			// 冷会话也按真实模型给档位，而不是固定七档
			if (ctx?.model) {
				const rt = await getModelRuntime();
				const mm = rt.getModel(ctx.model.provider, ctx.model.modelId);
				if (mm) {
					thinkingLevels = getSupportedThinkingLevels(mm as any);
					if (thinkingLevel) thinkingLevel = clampThinkingLevel(mm as any, thinkingLevel as any);
				}
			}
		} catch {
			/* ignore */
		}
	}

	const stats: WebStats | null = session ? sessionStats(m) : coldSessionStats(m);
	let contextUsage: WebSnapshot["contextUsage"] = null;
	if (session) {
		const usage = session.getContextUsage() ?? null;
		contextUsage = usage ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent } : null;
	} else if (model) {
		// 冷会话也使用当前分支投影，包含最后一次 API 用量之后的用户消息和工具输出。
		try {
			const rt = await getModelRuntime();
			const modelMeta = (rt.getModels(model.provider) as any[]).find((x) => String(x.id) === model.id);
			contextUsage = projectedContextUsage(m.sm.buildSessionProjection(), m.sm.getBranch(), Number(modelMeta?.contextWindow ?? 0));
		} catch {
			/* 模型或投影不可用时用量未知。 */
		}
	}

	const tools = snapshotTools(m, session);
	const queue = session ? sessionQueueState(session) : { steering: [], followUp: [] };

	let name = "";
	try {
		name = (m.sm as unknown as { getSessionName?: () => string }).getSessionName?.() ?? "";
	} catch {
		name = "";
	}

	// 上下文注入资源（AGENTS.md 与扩展附加 prompt）；读失败时轨迹那边仍按原样自己再试一次
	let contextResources: ContextResource[] = [];
	let contextResourcesLoaded = false;
	try {
		contextResources = loadContextResources(m.cwd, m.session?.resourceLoader);
		contextResourcesLoaded = true;
	} catch {
		contextResources = [];
	}
	// 服务端可得的上下文分项（估算；失败不影响快照）
	let contextBreakdown: ContextBreakdown | undefined;
	try {
		contextBreakdown = await buildContextBreakdown(m, contextResources);
	} catch {
		contextBreakdown = undefined;
	}

	// 斜杠命令数据源：技能 / 提示模板 / 扩展命令，加上项目信任与资源诊断
	// 冷会话还没有 extensionRunner，但命令目录已经能发现；不要在第一次提问前推空列表。
	const resources = session && !m.creating ? collectResources(m) : await loadWorkspaceResources(m.cwd);

	const baseTrajectory = m.ledger.entries.length ? m.ledger.entries : coldTrajectory(m);
	const trajectory = recentTrajectory([...environmentTrajectory(m, session, contextResourcesLoaded ? contextResources : undefined), ...baseTrajectory]);
	const history = historyPage(messages, { limit: MAX_VISIBLE_MESSAGES }, (message) => previewMessage(message, imagePreviewUrl(m, message)));

	return {
		seq: snapSeq ?? m.seq,
		sessionPath: m.sessionPath,
		// 只投影界面工作区身份；SDK 仍使用历史会话保存的 cwd。
		cwd: await canonicalWorkspacePath(m.cwd),
		name,
		contextFiles: contextResources.map((resource) => resource.path),
		contextResources,
		contextBreakdown,
		...resources,
		messages: history.messages,
		history: { total: history.total, omitted: history.pageStart },
		userTurns: userTurnsFromEntries(m.sm.getEntries() as any[]).slice(-MAX_VISIBLE_MESSAGES),
		growthError: m.growth?.getError?.() ?? null,
		model,
		routedModel: session ? routedModelOf(session) : null,
		thinkingLevel,
		thinkingLevels,
		extensionUiRequests: m.ui?.getPendingRequests() ?? [],
		// 扩展 setStatus / setWidget / setTitle 的当前值：重连拿快照时不能丢
		extensionStatuses: Object.fromEntries(m.ui?.statuses ?? []),
		extensionWidgets: Object.fromEntries(m.ui?.widgets ?? []),
		extensionTitle: m.ui?.getTitle(),
		tools,
		stats,
		contextUsage,
		queue,
		trajectory,
		isStreaming,
		compactionStartedAt,
		// 重载时没人在看（打开会话那一刻才发现）：靠快照把提示带给随后连上的浏览器，前端按 at 去重
		...(m.externalReload && Date.now() - m.externalReload.at < EXTERNAL_RELOAD_NOTICE_MS ? { externalReload: m.externalReload } : {}),
	};
}

function coldTrajectory(m: Managed): TrajEntry[] {
	try {
		return buildTrajectoryFromEntries(m.sm.getEntries() as unknown as any[]);
	} catch {
		return [];
	}
}

// ---------- SSE 订阅 ----------

/** SSE 事件 id：`<epoch>.<seq>` */
export function sseEventId(m: Managed, seq: number): string {
	return `${m.epoch}.${seq}`;
}

/** 解析浏览器带回的 Last-Event-ID；不是这一份 Managed 发的（epoch 对不上）一律当没有，走快照 */
export function parseLastEventId(m: Managed, raw: string | null): number | undefined {
	const match = /^([A-Za-z0-9]+)\.(\d+)$/.exec(raw?.trim() ?? "");
	if (!match || match[1] !== m.epoch) return undefined;
	const seq = Number(match[2]);
	return Number.isSafeInteger(seq) ? seq : undefined;
}

/** 解析会话订阅者上限（默认关闭）：未设置/非法 = 不限制，保持原行为。 */
export function maxSessionSubscribers(env: Record<string, string | undefined> = process.env): number | null {
	const raw = env.PIWEB_MAX_SESSION_SUBSCRIBERS;
	if (raw === undefined) return null;
	const value = Number(raw.trim());
	return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function subscribe(
	m: Managed,
	send: (seq: number, json: string) => void,
	lastEventId: number,
): boolean {
	touch(m);
	if (lastEventId < 0 || lastEventId > m.seq) return false;
	// 可选订阅者上限（默认关闭）：拒绝新增订阅，路由会退回快照模式，订阅集合不会无限增长。
	const limit = maxSessionSubscribers();
	if (limit !== null && !m.subscribers.has(send) && m.subscribers.size >= limit) return false;
	const replay = m.buffer.filter((b) => b.seq > lastEventId);
	if (replay.length !== m.seq - lastEventId) return false;
	const pending = new Set(m.ui?.getPendingRequests().map((request) => request.id));
	if (replay.some((frame) => {
		const event = JSON.parse(frame.json) as WebEvent;
		return event.type === "extension_ui" && ["select", "confirm", "input", "editor", "web", "resource"].includes(event.method) && !pending.has(event.id);
	})) return false;
	m.subscribers.add(send);
	if (m.cwd && !m.disposed && !m.resourceWatchUnsub) {
		m.resourceWatchUnsub = watchWorkspaceResources(m.cwd, getAgentDir(), () => {
			void syncWorkspaceForExternalChange(m.cwd).catch(() => undefined);
		});
	}
	for (const b of replay) send(b.seq, b.json);
	return true;
}

export function unsubscribe(m: Managed, send: (seq: number, json: string) => void): void {
	m.subscribers.delete(send);
	if (m.subscribers.size === 0 && m.resourceWatchUnsub) {
		m.resourceWatchUnsub();
		m.resourceWatchUnsub = undefined;
	}
}

/**
 * 长轮询（快速隧道）的一次请求结束时调用：下一次请求到来前的这段空档仍算有人在看，
 * 否则扩展弹窗会被当成无人值守直接取默认值，会话也可能被当成没人开着回收掉。
 */
export function holdViewer(m: Managed, ms: number): void {
	m.viewerGraceUntil = Math.max(m.viewerGraceUntil ?? 0, Date.now() + ms);
}

function hasViewers(m: Managed): boolean {
	if (m.viewerAvailable) return m.viewerAvailable();
	return m.subscribers.size > 0 || (m.viewerGraceUntil ?? 0) > Date.now();
}

// ---------- 命令执行 ----------

export interface CommandResult {
	ok: boolean;
	error?: string;
	errorCode?: string;
	data?: Record<string, unknown>;
}

/** 高频拒绝路径的英文错误文本 → 稳定错误码；原 error 文本保持不变以兼容既有调用方与断言。 */
const COMMAND_ERROR_CODES: Readonly<Record<string, string>> = {
	"empty prompt": "EMPTY_PROMPT",
	"session is busy": "SESSION_BUSY",
	"session is busy; choose steer or followUp": "SESSION_BUSY",
	"session is not accepting queued messages": "SESSION_NOT_STREAMING",
	"session is busy accepting another command": "SESSION_COMMAND_BUSY",
	"session is disposed": "SESSION_DISPOSED",
	"Session is disposed": "SESSION_DISPOSED",
};

function commandErrorCode(message: string | undefined): string | undefined {
	return message ? COMMAND_ERROR_CODES[message] : undefined;
}

/**
 * 构造失败结果并附带 errorCode。hidden 用于仍有严格 `{ ok, error }` 断言的历史路径（navigate）：
 * 错误码挂成不可枚举属性，读取与 toMatchObject 照常可用，严格相等比较不被破坏。
 */
function commandFailure(error: string, hidden = false): CommandResult {
	const errorCode = commandErrorCode(error);
	const result: CommandResult = { ok: false, error };
	if (!errorCode) return result;
	if (hidden) Object.defineProperty(result, "errorCode", { value: errorCode, enumerable: false, configurable: true, writable: true });
	else result.errorCode = errorCode;
	return result;
}

type PromptImages = NonNullable<NonNullable<Parameters<AgentSession["prompt"]>[1]>["images"]>;

/** 被编辑的那条用户消息里的图片：编辑只改文字，图片原样带进重发（编辑框里也照样显示它们） */
function userMessageImages(
	session: Pick<AgentSession, "sessionManager"> | null | undefined,
	entryId: string,
	fallbackSm?: Pick<SessionManager, "getEntry"> | null,
): PromptImages {
	const sm = session?.sessionManager ?? fallbackSm;
	const entry = sm?.getEntry?.(entryId) as { type?: string; message?: { role?: string; content?: unknown } } | undefined;
	if (entry?.type !== "message" || entry.message?.role !== "user" || !Array.isArray(entry.message.content)) return [];
	return entry.message.content.filter(
		(c): c is PromptImages[number] => c?.type === "image" && typeof c.data === "string" && typeof c.mimeType === "string",
	);
}

/** 排队消息里附带的图片：立即发送时连图一起重投，不悄悄丢图 */
function queuedMessageImages(session: AgentSession): PromptImages {
	const agent = session.agent as unknown as {
		steeringQueue?: { messages?: Array<{ content?: unknown }> };
		followUpQueue?: { messages?: Array<{ content?: unknown }> };
	} | undefined;
	const queued = [...(agent?.steeringQueue?.messages ?? []), ...(agent?.followUpQueue?.messages ?? [])];
	const images: PromptImages = [];
	for (const msg of queued) {
		if (!Array.isArray(msg?.content)) continue;
		for (const block of msg.content) {
			if (block && typeof block === "object" && "type" in block && block.type === "image") {
				const img = block as { data?: unknown; mimeType?: unknown; name?: unknown };
				if (typeof img.data === "string" && typeof img.mimeType === "string") {
					const name = imageFileName(img.name);
					images.push({ type: "image", data: img.data, mimeType: img.mimeType, ...(name ? { name } : {}) });
				}
			}
		}
	}
	return images;
}

/** 中止正在跑的回合并等待 SDK 回到空闲（最多等 5 秒），避免紧接着 prompt 被判成忙或误入排队 */
async function abortRunAndWaitIdle(m: Managed, session: AgentSession): Promise<void> {
	if (!session.isStreaming && !m.runActive && !m.commandRunning && !m.bashActive && session.isIdle !== false) return;
	if (!(await stopManagedRun(m, session))) throw new Error("停止尚未完成，未启动新的提问。请等待当前操作结束。");
}

function stopManagedRun(m: Managed, session: AgentSession): Promise<boolean> {
	if (m.stopping) return m.stopping;
	m.stopFailed = false;
	m.ui?.cancelPending?.();
	session.abortBash?.();
	publish(m, { type: "status", isStreaming: true, state: "stopping", ts: Date.now() });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const stopped = Promise.resolve().then(() => session.abort()).then(async () => {
		for (let i = 0; i < 50 && (!session.isIdle || m.commandRunning || m.bashActive); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
		if (!session.isIdle || m.commandRunning || m.bashActive) return false;
		m.runActive = false;
		return true;
	}, (error) => { console.warn("[piweb] Stop failed", error); return false; });
	const done = Promise.race([stopped, new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), SHUTDOWN_TIMEOUT_MS); timer.unref?.(); })]).then((ok) => {
		m.stopFailed = !ok;
		if (!ok) publish(m, { type: "error", message: "停止尚未完成。本会话暂时禁止继续执行，当前操作结束后会自动恢复。", ts: Date.now() });
		return ok;
	}).finally(() => {
		clearTimeout(timer);
		m.stopping = undefined;
		publish(m, { type: "status", isStreaming: m.stopFailed === true || isManagedBusy(m), state: m.stopFailed ? "stop_failed" : "aborted", ts: Date.now() });
	});
	m.stopping = done;
	void stopped.then((ok) => {
		if (!ok || m.disposed) return;
		m.stopFailed = false;
		if (!m.stopping) publish(m, { type: "status", isStreaming: isManagedBusy(m), state: "aborted", ts: Date.now() });
	});
	return done;
}

const abortRequests = new WeakMap<Managed, Promise<CommandResult>>();

/** 交给 SDK，并在「受理」那一刻返回，而不是等整轮跑完；受理之后的错误经 SSE 可见 */
async function submitPrompt(
	m: Managed,
	session: AgentSession,
	text: string,
	options: Pick<NonNullable<Parameters<AgentSession["prompt"]>[1]>, "images" | "streamingBehavior"> = {},
): Promise<CommandResult> {
	// A queued steer/followUp belongs to the current run. An idle submission must refresh before SDK preflight.
	if (!m.runActive && session.isIdle && (m.resourceReloadPending
		|| (peekResourceLoader(m.cwd) && (resourceLoaderIsStale(m.cwd) || m.resourceVersion !== resourceLoaderVersion(m.cwd))))) {
		m.resourceReloadPending = true;
		try {
			await refreshResourceLoaderIfStale(m.cwd);
		} catch (error) {
			failedResourceReloadVersions.set(m, resourceLoaderVersion(m.cwd));
			throw error;
		}
		if (!await reloadManagedResources(m, true) || m.resourceReloadPending
			|| m.resourceVersion !== resourceLoaderVersion(m.cwd)) {
			throw new Error("资源刷新尚未完成，请在会话空闲后重试。");
		}
	}
	if (m.disposed) throw new Error("session is disposed");
	if (m.submissionCancelled) return { ok: false, error: "已停止，消息未发送。" };
	if (!m.runActive && session.isIdle && restoreRegisteredPackageTools(m, session)) publishTools(m, session);
	return new Promise<CommandResult>((resolve) => {
		let accepted = false;
		const commandName = text.startsWith("/") ? text.slice(1).split(/\s/, 1)[0] : "";
		const extensionCommand = !!commandName && !!session.extensionRunner.getCommand?.(commandName);
		if (extensionCommand) {
			m.commandRunning = true;
			publish(m, { type: "status", isStreaming: true, state: "running", ts: Date.now() });
		}
		const run = session.prompt(text, {
			...options,
			source: "rpc",
			preflightResult: (disposition) => {
				if (disposition) {
					// Pi reports "started" before writing the user message, or "queued"
					// after enqueueing it. An extension may consume an input as "handled".
					if (!extensionCommand && disposition !== "handled") flushPendingModelChange(m);
					accepted = true;
					resolve({ ok: true, data: { accepted: true } });
				}
			},
		});
		if (extensionCommand) {
			accepted = true;
			resolve({ ok: true, data: { accepted: true, command: true } });
			void run.finally(() => {
				m.commandRunning = false;
				if (session.isIdle && !m.bashActive) m.stopFailed = false;
				publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: Date.now() });
				schedulePendingResourceReload(m);
			}).catch(() => undefined);
		}
		// 同步挂好 rejection handler；接受后的错误仍经 SSE 可见，不能成为未处理拒绝。
		void run.then(() => {
			// 上一轮的 agent_settled 还没发完时，SDK 不拒绝提问，而是把它挂进 deferredSettledActions，
			// 立即返回并在稍后用同一份 options 重发；这条路径不会调用 preflightResult。
			// 消息确实会发出去，不能报「未受理」——否则界面报错，消息随后照样出现。真正的拒绝只会是 rejection。
			if (!accepted) resolve({ ok: true, data: { accepted: true } });
		}, (error) => {
			const message = redactSecrets(String(error?.message ?? error));
			if (accepted && isCancellationError(error)) return;
			if (accepted) publish(m, { type: "error", message, ts: Date.now() });
			else resolve({ ok: false, error: message });
		});
	});
}

/**
 * 用户用 `!` 直接跑的命令（pi 终端的 bash 模式、RPC 的 bash 命令）。不是模型的工具调用：
 * 结果记成一条 bashExecution 消息，除非 `!!`（excludeFromContext）否则下一次请求会带给模型。
 * SDK 记这条消息时不发事件，所以消息帧和输出增量由这里自己推；请求在受理时就返回，不等命令跑完。
 */
async function runUserBash(m: Managed, session: AgentSession, command: string, excludeFromContext: boolean): Promise<void> {
	const streamId = randomUUID();
	const startedAt = Date.now();
	m.runningBash = { role: "bashExecution", streamId, content: [], timestamp: startedAt, bash: { command, output: "", running: true, excludeFromContext: excludeFromContext || undefined } };
	publish(m, { type: "message", phase: "start", message: m.runningBash, ts: startedAt });
	let pending = "";
	let timer: ReturnType<typeof setTimeout> | null = null;
	const flush = () => {
		if (timer) clearTimeout(timer);
		timer = null;
		if (!pending) return;
		const delta = sanitizeToolOutput(pending).text;
		pending = "";
		if (!delta) return;
		const current = m.runningBash;
		if (current?.bash) {
			const output = current.bash.output + delta;
			m.runningBash = { ...current, bash: { ...current.bash, output: output.slice(-8000), truncated: current.bash.truncated || output.length > 8000 } };
		}
		publish(m, { type: "bash_output", messageId: streamId, delta, ts: Date.now() });
	};
	/** 收尾帧：沿用开始帧的流 ID；entryId 是会话里那条消息的条目 ID（重连后的快照不会多出一条） */
	const finish = (message: Record<string, unknown>, extra: { entryId?: string; failed?: boolean } = {}) => {
		flush();
		m.runningBash = undefined;
		const frame = toWebMessage({ role: "bashExecution", command, excludeFromContext, timestamp: startedAt, ...message }, extra.entryId);
		publish(m, { type: "message", phase: "end", message: { ...frame, streamId, bash: frame.bash && extra.failed ? { ...frame.bash, failed: true } : frame.bash }, ts: Date.now() });
	};
	try {
		// 与 RPC 模式同一套：先问扩展的 user_bash 钩子（可以换执行后端，或直接给出结果），没接管才本地执行
		const hooked = await session.extensionRunner.emitUserBash({ type: "user_bash", command, excludeFromContext, cwd: session.sessionManager.getCwd() });
		let result: { output: string; exitCode: number | undefined; cancelled: boolean; truncated: boolean };
		if (hooked?.result) {
			session.recordBashResult(command, hooked.result, { excludeFromContext });
			result = hooked.result;
		} else {
			result = await session.executeBash(command, (chunk) => {
				pending += chunk;
				timer ??= setTimeout(flush, BASH_OUTPUT_FLUSH_MS);
			}, { excludeFromContext, operations: hooked?.operations });
		}
		// 空闲时 SDK 已把消息落进会话（最后一条就是它）；正在跑回合时它被延后到本轮结束，暂时没有条目 ID
		const leaf = m.sm.getLeafEntry() as { id?: string; type?: string; message?: { role?: string; command?: string } } | undefined;
		const entryId = leaf?.type === "message" && leaf.message?.role === "bashExecution" && leaf.message.command === command ? leaf.id : undefined;
		finish({ output: result.output, exitCode: result.exitCode, cancelled: result.cancelled, truncated: result.truncated }, { entryId });
		// 轨迹账本：SDK 不为这条消息发事件，这里报上去（冷会话重建时从会话文件里读得到同一条）
		m.ledger.recordBash({ command, excludeFromContext, ...result }, startedAt);
		publishTraj(m);
		publishUsage(m, true);
		if (!excludeFromContext) publishContextBreakdown(m);
	} catch (error) {
		// 没能跑起来（找不到 shell 等）：也要收尾，不留一个永远在跑的卡片
		finish({ output: String((error as Error)?.message ?? error) }, { failed: true });
	}
}

async function selectModel(m: Managed, cmd: AgentCommand): Promise<CommandResult> {
	if (cmd.cmd === "setModel" && !m.session && !m.creating) {
		const { listWorkspaceModelsForPiWeb } = await import("./models-service");
		const { models } = await listWorkspaceModelsForPiWeb(m.cwd);
		const model = models.find((item) => item.provider === cmd.provider && item.id === cmd.modelId);
		if (!model) return { ok: false, error: `unknown model ${cmd.provider}/${cmd.modelId}` };
		if (!m.session && !m.creating) {
			const context = m.sm.buildSessionContext();
			const previous = context.model;
			const settings = getSettingsManager(m.cwd);
			const requested = m.desiredThinkingLevel ?? (cmd.fresh
				? newSessionThinkingLevel({ supported: model.thinkingLevels, modelOverride: settings.getModelThinkingLevel(model.provider, model.id), defaultLevel: settings.getDefaultThinkingLevel() })
				: context.thinkingLevel);
			const effective = clampThinkingLevelTo(model.thinkingLevels, requested ?? "off");
			m.sm.appendModelChange(model.provider, model.id);
			m.sm.appendThinkingLevelChange(effective);
			const displayName = modelDisplayName(model);
			publish(m, { type: "model", provider: model.provider, model: model.id, ...(displayName ? { name: displayName } : {}), thinkingLevel: effective, thinkingLevels: model.thinkingLevels, ts: Date.now() });
			publishContextBreakdown(m);
			const from = previous && (models.find((item) => item.provider === previous.provider && item.id === previous.modelId)
				?? { provider: previous.provider, id: previous.modelId });
			deferModelChange(m, modelReference(from), modelReference(model), cmd.fresh);
			return { ok: true, data: { thinkingLevel: effective, thinkingLevels: model.thinkingLevels } };
		}
	}
	const session = await ensureSession(m);
	const from = modelReference(session.model);
	if (cmd.cmd === "cycleModel") {
		m.suppressThinkingPublish = true;
		let result: Awaited<ReturnType<AgentSession["cycleModel"]>>;
		try {
			result = await session.cycleModel(cmd.direction ?? "forward");
			if (!result?.model) return { ok: false, error: "no scoped models to cycle" };
			reapplyDesiredLevel(m, session);
		} finally {
			m.suppressThinkingPublish = false;
		}
		publishModelState(m, session);
		publishContextBreakdown(m);
		deferModelChange(m, from, modelReference(session.model), cmd.fresh);
		return { ok: true, data: { model: String(result.model.id ?? ""), thinkingLevel: session.thinkingLevel } };
	}
	const model = session.modelRuntime.getModels(cmd.provider).find((item) => item.id === cmd.modelId);
	if (!model) return { ok: false, error: `unknown model ${cmd.provider}/${cmd.modelId}` };
	m.suppressThinkingPublish = true;
	try {
		await session.setModel(model, { persist: false });
		reapplyDesiredLevel(m, session);
		// 新会话页先选的模型按新会话规则设档位；它不构成聊天中的一次切换。
		if (cmd.fresh === true && !m.desiredThinkingLevel) applyNewSessionThinking(m, session);
	} finally {
		m.suppressThinkingPublish = false;
	}
	usageCache.delete(m);
	publishModelState(m, session);
	deferModelChange(m, from, modelReference(session.model), cmd.fresh);
	publishUsage(m, true);
	publishContextBreakdown(m);
	return { ok: true, data: { thinkingLevel: session.thinkingLevel, thinkingLevels: safeThinkingLevels(session) } };
}

async function selectThinkingLevel(m: Managed, requested: string): Promise<CommandResult> {
	m.desiredThinkingLevel = requested;
	if (!m.session && !m.creating) {
		const context = m.sm.buildSessionContext();
		const { listWorkspaceModelsForPiWeb } = await import("./models-service");
		const model = context.model ? (await listWorkspaceModelsForPiWeb(m.cwd)).models.find((item) => item.provider === context.model!.provider && item.id === context.model!.modelId) : undefined;
		if (!m.session && !m.creating) {
			const effective = model ? clampThinkingLevelTo(model.thinkingLevels, requested) : "off";
			m.sm.appendThinkingLevelChange(effective);
			const displayName = modelDisplayName(model);
			publish(m, { type: "model", provider: context.model?.provider, model: context.model?.modelId, ...(displayName ? { name: displayName } : {}), thinkingLevel: effective, thinkingLevels: model?.thinkingLevels ?? ["off"], ts: Date.now() });
			return { ok: true, data: { requested, thinkingLevel: effective, clamped: requested !== effective } };
		}
	}
	const session = await ensureSession(m);
	// 与 pi 终端一致：不支持的档位就近钳制而不是拒绝（非推理模型 → off），并把实际生效值回传
	const effective = clampThinkingLevel(session.model as any, requested as any);
	m.desiredThinkingLevel = requested;
	// 不传 persist：与终端 pi 一样，聊天里切档位只影响本会话；全局默认仍以 settings.json 为准（见 reapplyDesiredLevel）
	m.suppressThinkingPublish = true;
	try {
		session.setThinkingLevel(effective as never);
	} finally {
		m.suppressThinkingPublish = false;
	}
	publishModelState(m, session);
	return { ok: true, data: { requested, thinkingLevel: session.thinkingLevel, clamped: session.thinkingLevel !== requested } };
}

export async function execute(m: Managed, cmd: AgentCommand): Promise<CommandResult> {
	touch(m);
	try {
		switch (cmd.cmd) {
			case "prepare": {
				const session = await ensureSession(m);
				if (!isManagedBusy(m)) restoreRegisteredPackageTools(m, session);
				// 已热启动的会话也重新推送，覆盖浏览器先收到冷快照或丢失工具增量的情况。
				publishTools(m, session);
				return { ok: true };
			}
			case "prompt": {
				const text = (cmd.text ?? "").trim();
				if (!text && !cmd.images?.length) return commandFailure("empty prompt");
				// 在第一个 await 前占位，两个并发请求不能都看见 idle 后启动/误排队。
				const busy = await claimSubmission(m);
				if (busy) return commandFailure(busy);
				try {
					await m.modelSelection?.catch(() => undefined);
					const session = await ensureSession(m);
					if (m.disposed) throw new Error("session is disposed");
					// 只有用户显式选择 steer/followUp 才排队；旧的普通提交不能悄悄成为 steering。
					if ((session.isStreaming || m.runActive) && !cmd.behavior) return commandFailure("session is busy; choose steer or followUp");
					if (m.disposed) throw new Error("session is disposed");
					if (m.submissionCancelled) return { ok: false, error: "已停止，消息未发送。" };
					return await submitPrompt(m, session, text, { images: cmd.images, streamingBehavior: cmd.behavior });
				} finally {
					m.promptSubmitting = false;
					m.submissionCancelled = false;
					if (!m.disposed) publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: Date.now() });
					schedulePendingResourceReload(m);
				}
			}
			case "steer":
			case "followUp": {
				if (!cmd.text?.trim() && !cmd.images?.length) return commandFailure("empty prompt");
				const busy = await claimSubmission(m);
				if (busy) return commandFailure(busy);
				try {
					await m.modelSelection?.catch(() => undefined);
					const session = await ensureSession(m);
					if (m.disposed) throw new Error("session is disposed");
					if (m.submissionCancelled) return { ok: false, error: "已停止，消息未发送。" };
					if (m.resourceReloading || !session.isStreaming) return commandFailure("session is not accepting queued messages");
					const disposition = await session[cmd.cmd](cmd.text ?? "", cmd.images);
					if (disposition === "queued") flushPendingModelChange(m);
					return { ok: true };
				} finally { m.promptSubmitting = false; }
			}
			case "editQueue": {
				if (m.disposed || !m.session) return { ok: false, errorCode: "QUEUE_CHANGED", error: "待发消息已被处理或队列已改变，请重新编辑。" };
				const queue = editSessionQueue(m.session, cmd.queueKind!, cmd.queueIndex!, cmd.queueRevision!, cmd.text ?? "");
				publish(m, { type: "queue", ...queue, ts: Date.now() });
				return { ok: true, data: { queue } };
			}
			case "clearQueue": {
				if (!m.session) return { ok: true, data: { steering: [], followUp: [] } };
				const images = queuedMessageImages(m.session);
				const cleared = { ...m.session.clearQueue(), ...(images.length ? { images } : {}) };
				publish(m, { type: "queue", steering: [], followUp: [], ts: Date.now() });
				return { ok: true, data: cleared };
			}
			case "sendQueueNow": {
				// 立即发送排队消息：先从队列取出内容与图片并通知前端收起队列条，再中止当前回合并等回到空闲后立刻发送。
				const busy = await claimSubmission(m);
				if (busy) return commandFailure(busy);
				let cleared: { steering: string[]; followUp: string[]; images?: PromptImages } | undefined;
				try {
					await m.modelSelection?.catch(() => undefined);
					const session = await ensureSession(m);
					if (m.disposed) throw new Error("session is disposed");
					if (m.submissionCancelled) return { ok: false, error: "已停止，消息未发送。" };
					const images = queuedMessageImages(session);
					cleared = { ...session.clearQueue(), ...(images.length ? { images } : {}) };
					publish(m, { type: "queue", steering: [], followUp: [], ts: Date.now() });
					const text = [...cleared.steering, ...cleared.followUp].map((s) => s.trim()).filter(Boolean).join("\n\n");
					if (!text && images.length === 0) return { ok: true, data: { skipped: true } };
					await abortRunAndWaitIdle(m, session);
					if (m.disposed) throw new Error("session is disposed");
					// submitPrompt flushes the pending model change only if Pi accepts this queue.
					const result = await submitPrompt(m, session, text, images.length ? { images } : {});
					return result.ok ? result : { ...result, data: cleared };
				} catch (error) {
					if (cleared) return { ok: false, error: String((error as Error)?.message ?? error), data: cleared };
					throw error;
				} finally {
					m.promptSubmitting = false;
					if (!m.disposed) publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: Date.now() });
					schedulePendingResourceReload(m);
				}
			}
			case "abort": {
				// 冷启动还没完成就点了停止：先记下来让等在后面的提交放弃，等会话建好再按正常路径停
				if (!m.session && m.creating && m.promptSubmitting) m.submissionCancelled = true;
				if (!m.session && m.creating) await m.creating.catch(() => null);
				if (!m.session || m.disposed) return { ok: true, data: { steering: [], followUp: [] } };
				// 先清队列再中止（pi 终端 Esc 同款）：Agent.abort() 不清队列，而 agent 循环每次开跑都先取走 steering 队列，
				// 不清的话「已取消」的排队消息会在下一次提问时冒出来。清出来的文本交给前端放回输入框
				const pending = abortRequests.get(m);
				if (pending) return pending;
				const images = queuedMessageImages(m.session);
				const cleared = { ...m.session.clearQueue(), ...(images.length ? { images } : {}) };
				publish(m, { type: "queue", steering: [], followUp: [], ts: Date.now() });
				const request = stopManagedRun(m, m.session).then((ok) => ({ ok, ...(ok ? {} : { error: "停止尚未完成，已保留执行保护。" }), data: cleared })).finally(() => abortRequests.delete(m));
				abortRequests.set(m, request);
				return request;
			}
			case "bash": {
				const command = (cmd.command ?? "").trim();
				if (!command) return { ok: false, error: "empty command" };
				if (m.bashActive) return { ok: false, error: "a shell command is already running" };
				// 在第一个 await 前占位：两个并发请求不能都通过上面的检查
				m.bashActive = true;
				let session: AgentSession;
				try {
					session = await ensureSession(m);
					if (m.disposed) throw new Error("session is disposed");
				} catch (error) {
					m.bashActive = false;
					throw error;
				}
				publish(m, { type: "status", isStreaming: true, state: "running", ts: Date.now() });
				// 受理即返回：命令可能跑几分钟，输出和结果走事件流
				void runUserBash(m, session, command, cmd.excludeFromContext === true).finally(() => {
					m.bashActive = false;
					if (!m.disposed) publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: Date.now() });
					schedulePendingResourceReload(m);
				});
				return { ok: true, data: { accepted: true } };
			}
			case "abortBash": {
				m.session?.abortBash();
				return { ok: true };
			}
			case "compact": {
				const session = await ensureSession(m);
				await session.compact(cmd.instructions || undefined);
				return { ok: true };
			}
			case "setModel":
			case "cycleModel": {
				// 等上一次切换生效后再取旧模型，连续点击时也能按顺序显示。
				const prior = m.modelSelection?.catch(() => undefined);
				const selection = Promise.resolve(prior).then(() => selectModel(m, cmd));
				m.modelSelection = selection;
				try { return await selection; }
				finally { if (m.modelSelection === selection) m.modelSelection = undefined; }
			}
			case "setThinkingLevel": {
				const requested = String(cmd.level ?? "medium");
				m.desiredThinkingLevel = requested;
				const prior = m.modelSelection?.catch(() => undefined);
				const selection = Promise.resolve(prior).then(() => selectThinkingLevel(m, requested));
				m.modelSelection = selection;
				try { return await selection; }
				finally { if (m.modelSelection === selection) m.modelSelection = undefined; }
			}
			case "navigate": {
				const entryId = cmd.entryId ?? "";
				if (!entryId) return { ok: false, error: "missing entryId" };
				// 换分支要等这一轮跑完：SDK 在运行中会直接拒绝，这里先给一句看得懂的话
				if (isManagedBusy(m)) return commandFailure("session is busy", true);
				const session = await ensureSession(m);
				const r = await session.navigateTree(entryId);
				// 分支换了：所有开着这份会话的页面手里的消息列表都过时了，让它们重连拿新快照
				if (!r?.cancelled) publish(m, { type: "resync", ts: Date.now() });
				return { ok: !r?.cancelled, data: { cancelled: r?.cancelled === true, editorText: r?.editorText } };
			}
			case "setLabel": {
				const entryId = cmd.entryId ?? "";
				if (!entryId || !m.sm.getEntry(entryId)) return { ok: false, error: "entry not found" };
				// 标签是会话文件里的一条记录，pi 终端的 /tree 读的也是它；空 = 清掉。冷会话也能打，不必为此启动 agent
				const label = (cmd.text ?? "").trim();
				m.sm.appendLabelChange(entryId, label || undefined);
				return { ok: true, data: { label: label || null } };
			}
			case "editAndResend": {
				// 编辑用户消息并重发：先停在跑的回合（用户改口即表示不要这一轮的输出），
				// 再回到该消息之前用新文本重新提问。放在服务端串行做，避免客户端"先 abort 再发"的竞态。
				const entryId = cmd.entryId ?? "";
				const text = (cmd.text ?? "").trim();
				if (!entryId) return { ok: false, error: "missing entryId" };
				if (!text && userMessageImages(m.session, entryId, m.sm).length === 0) return commandFailure("empty prompt");
				const busy = await claimSubmission(m);
				if (busy) return commandFailure(busy);
				// navigateTree 成功后磁盘树已截断：后续 submitPrompt 失败/抛错必须发 resync，
				// 否则前端还显示旧分支，与磁盘上的会话不一致。
				let treeNavigated = false;
				const publishResync = () => {
					if (treeNavigated && !m.disposed) publish(m, { type: "resync", ts: Date.now() });
				};
				try {
					await m.modelSelection?.catch(() => undefined);
					const session = await ensureSession(m);
					if (m.disposed) throw new Error("session is disposed");
					if (m.submissionCancelled) return { ok: false, error: "已停止，消息未发送。" };
					// 回到消息之前先取它带的图片：客户端只发改过的文字，不取的话重发出去图就没了；
					// 原消息自带图片时也允许空文本重发（单独发图的原地重跑，或删掉附言只留图）。
					const images = userMessageImages(session, entryId, m.sm);
					if (!text && images.length === 0) return commandFailure("empty prompt");
					await abortRunAndWaitIdle(m, session);
					if (m.disposed) throw new Error("session is disposed");
					const moved = await session.navigateTree(entryId);
					if (moved?.cancelled) return { ok: false, error: "edit cancelled" };
					treeNavigated = true;
					// 与普通 prompt 一样在受理时就返回：等整轮跑完的话，这期间 promptSubmitting 一直为真，
					// 插话 / 排队 / 新消息全被拒，HTTP 请求也一直挂着
					const result = await submitPrompt(m, session, text, images.length ? { images } : {});
					if (!result.ok) publishResync();
					treeNavigated = false;
					return result;
				} catch (error) {
					publishResync();
					throw error;
				} finally {
					m.promptSubmitting = false;
					if (!m.disposed) publish(m, { type: "status", isStreaming: isManagedBusy(m), state: isManagedBusy(m) ? "running" : "idle", ts: Date.now() });
					schedulePendingResourceReload(m);
				}
			}
			case "rename": {
				const name = (cmd.text ?? "").trim();
				if (m.session) m.session.setSessionName(name);
				else (m.sm as unknown as { appendSessionInfo: (n: string) => string }).appendSessionInfo(name);
				publish(m, { type: "name", name, ts: Date.now() });
				return { ok: true };
			}
			case "extensionUiResponse": {
				const ok = m.ui?.respond(String(cmd.requestId), { value: cmd.value, confirmed: cmd.confirmed, cancelled: cmd.cancelled }) ?? false;
				return ok ? { ok: true } : { ok: false, error: "no pending extension request" };
			}
			case "reload": {
				if (isManagedBusy(m)) return commandFailure("session is busy");
				m.resourceReloadPending = true;
				// /reload：先就地刷新共享的模型目录（models.json / auth.json 可能是手改的）；其它会话手里的
				// 模型对象跟着换新，忙着的等本轮结束再换；本会话重载资源后再换一次
				await refreshModelRuntime();
				for (const other of sessions.values()) {
					if (other === m || !other.session) continue;
					if (isManagedBusy(other)) {
						other.resourceReloadPending = true;
						failedResourceReloadVersions.delete(other);
					}
					else swapCurrentModelObject(other.session);
				}
				await ensureSession(m);
				if (!await reloadManagedResources(m)) return commandFailure("session is busy");
				return { ok: true };
			}
			case "fork": {
				// 热会话走 pi 的 session_before_fork：扩展可以拦下这次分叉（冷会话没有加载扩展，无人可问）
				if (cmd.entryId && m.session && (await emitBeforeFork(m.session, cmd.entryId, "at"))) {
					return { ok: false, error: "fork cancelled by an extension" };
				}
				const forked = cmd.entryId
					? openSessionManager(m.sessionPath).createBranchedSession(cmd.entryId)
					: SessionManager.forkFrom(m.sessionPath, m.cwd).getSessionFile();
				const newPath = forked ?? "";
				if (!newPath) return { ok: false, error: "failed to create forked session" };
				return { ok: true, data: { sessionPath: newPath } };
			}
			default:
				return { ok: false, error: `unknown cmd` };
		}
	} catch (err: any) {
		const message = String(err?.message ?? err);
		const errorCode = err instanceof QueueEditError ? err.code : commandErrorCode(message);
		return { ok: false, error: message, ...(errorCode ? { errorCode } : {}) };
	}
}

export interface CreateSessionOptions {
	provider?: string;
	modelId?: string;
	thinking?: string;
}

/** 新建会话（不启动 agent；发第一条消息时才冷启动） */
export async function createNewSession(
	cwd: string,
	options?: CreateSessionOptions,
): Promise<{ sessionPath: string; setupApplied?: boolean }> {
	const hasProvider = options?.provider !== undefined;
	const hasModelId = options?.modelId !== undefined;
	if (hasProvider !== hasModelId) {
		throw new BoundaryError("provider and modelId must both be provided");
	}
	const provider = options?.provider?.trim();
	const modelId = options?.modelId?.trim();
	await refreshSettingsManagerIfStale(cwd);
	let selectedModel: Awaited<ReturnType<typeof import("./models-service")["listWorkspaceModelsForPiWeb"]>>["models"][number] | undefined;
	if (hasProvider && hasModelId) {
		if (!provider || !modelId) throw new BoundaryError("provider and modelId must both be provided");
		await refreshModelRuntimeIfFilesChanged();
		const { listWorkspaceModelsForPiWeb } = await import("./models-service");
		selectedModel = (await listWorkspaceModelsForPiWeb(cwd)).models.find(
			(item) => item.provider === provider && item.id === modelId,
		);
		if (!selectedModel) throw new BoundaryError(`unknown model ${provider}/${modelId}`);
	}

	const requestedThinking = options?.thinking?.trim();
	const sm = SessionManager.create(cwd);
	const p = sm.getSessionFile() ?? "";
	if (!p) throw new Error("failed to create session file");
	// 必须直接注册 create 得到的实例：JSONL 落盘前 SessionManager.open(p) 找不到
	// 文件会走新建分支，cwd 回退 process.cwd()，把会话偷换到服务器进程目录。
	const m = registerManaged(p, cwd, sm);
	try {
		if (selectedModel) {
			m.sm.appendModelChange(selectedModel.provider, selectedModel.id);
			const settings = getSettingsManager(m.cwd);
			const baseThinking = requestedThinking
				? requestedThinking
				: newSessionThinkingLevel({
					supported: selectedModel.thinkingLevels,
					modelOverride: settings.getModelThinkingLevel(selectedModel.provider, selectedModel.id),
					defaultLevel: settings.getDefaultThinkingLevel(),
				});
			const effectiveThinking = clampThinkingLevelTo(selectedModel.thinkingLevels, baseThinking);
			if (requestedThinking) m.desiredThinkingLevel = requestedThinking;
			m.sm.appendThinkingLevelChange(effectiveThinking);
		} else if (requestedThinking) {
			m.desiredThinkingLevel = requestedThinking;
			m.sm.appendThinkingLevelChange("off");
		}
		const setupApplied = Boolean(selectedModel || requestedThinking);
		return { sessionPath: p, ...(setupApplied ? { setupApplied: true } : {}) };
	} catch (error) {
		await disposeSession(m).catch(() => undefined);
		throw error;
	}
}

/** 活跃会话状态（给侧栏状态点用） */
export function activeStatus(): Record<string, { streaming: boolean; lastStep?: string }> {
	const out: Record<string, { streaming: boolean; lastStep?: string }> = {};
	for (const [p, m] of sessions) {
		if (!m.session) continue;
		// 侧栏显示“最后一步”：正在跑的会话让用户一眼知道它在干什么
		let lastStep: string | undefined;
		for (let i = m.ledger.entries.length - 1; i >= 0; i -= 1) {
			const e = m.ledger.entries[i];
			if (e.kind === "tool") {
				lastStep = [e.toolName, toolStepPreview(e)].filter(Boolean).join(" · ");
				break;
			}
		}
		out[p] = { streaming: isManagedBusy(m), lastStep };
	}
	return out;
}

/** 导出（html 需要真实 AgentSession，冷会话会静默冷启动） */
export async function exportSession(
	m: Managed,
	format: "jsonl" | "html",
	options: { raw?: boolean } = {},
): Promise<{ filename: string; content: string; contentType: string }> {
	const base = m.sessionPath.replace(/\\/g, "/").split("/").pop() ?? "session";
	if (format === "jsonl") {
		const { readFile } = await import("node:fs/promises");
		const content = await readFile(m.sessionPath, "utf8");
		// 默认脱敏导出：会话里可能留着用户贴过的 key/token/代理口令；raw=1 才给原文。
		return { filename: base, content: options.raw ? content : redactJsonl(content), contentType: "application/jsonl" };
	}
	const session = await ensureSession(m);
	// exportToHtml 返回的是写入磁盘的路径，不是内容；读回后删掉临时副本
	const { readFile, mkdtemp } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const temporary = await mkdtemp(path.join(tmpdir(), "piweb-export-"));
	try {
		const outPath = await session.exportToHtml(path.join(temporary, "session.html"));
		const content = await readFile(outPath, "utf8");
		const html = options.raw ? content : (await import("./secret-redaction")).redactExportedHtml(content);
		return { filename: base.replace(/\.jsonl$/, ".html"), content: html, contentType: "text/html" };
	} finally {
		await recycleTemporaryDirectory(temporary).catch((error) => console.warn("[piweb] Temporary export was retained because recycling failed", error));
	}
}

registerActiveSessionRuntime({
	activeStatus,
	syncSessionsFromDisk,
	// 自动归档用：有人开着就不归档（返回 false），否则让它收工并回收。
	releaseForArchive: async (sessionPath) => {
		const managed = sessions.get(sessionPath);
		if (!managed) return true;
		if (hasViewers(managed)) return false;
		await disposeSessionPath(sessionPath);
		return true;
	},
});

const AGENT_SHUTDOWN_KEY = Symbol.for("piweb.agentShutdownRegistered");
if (!(globalThis as Record<PropertyKey, unknown>)[AGENT_SHUTDOWN_KEY]) {
	(globalThis as Record<PropertyKey, unknown>)[AGENT_SHUTDOWN_KEY] = true;
	void import("./graceful-shutdown")
		.then(({ registerShutdownHook }) => {
			registerShutdownHook(
				async () => {
					await Promise.allSettled([...sessions.values()].map((managed) => disposeSession(managed)));
				},
				{ name: "agent-sessions" },
			);
		})
		.catch(() => undefined);
}
