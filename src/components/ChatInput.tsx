"use client";
import { clientFetch as fetch } from "@/lib/client-fetch";


/**
 * 输入卡（对齐 dsh ui-conversation InputBar 结构）：
 * 22px 圆角胶囊 + elevation-soft；按钮行 = ＋命令 ｜ 模型 ｜ 圆环 ｜ 停止/发送圆钮。
 * 运行中：Enter 按设置插话 / 排队，Ctrl(⌘)+Enter 用另一种；停止按钮会把排队消息取回输入框（pi 终端同款）；
 * 排队中的消息列在输入卡上方，行内 ✓/× 确认/取消；空输入框 ↑ 编辑最后一条待发消息。Enter 发送 / Shift+Enter 换行。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import {
	IconEditOutline16,
	IconFileOutline16,
	IconFolderClose16,
	IconPlusOutline16,
	IconSendArrowUp14,
	IconSkillOutline16,
	IconStopFill16,
	IconRefreshOutline14,
	IconTerminalOutline14,
	IconTrashOutline16,
} from "@/components/icons";
import { ErrorToast } from "@/components/ErrorToast";
import { ComposerImages } from "@/components/composer/ComposerImages";
import { ComposerFiles } from "@/components/composer/ComposerFiles";
import { MirrorOverlay } from "@/components/chat-input/MirrorOverlay";
import { ComposerTray } from "@/components/chat-input/ComposerTray";
import { useGitSummary } from "@/components/chat-input/useGitSummary";
import "@/components/chat-input/composer.css";
import { ModelSelector, type ModelChoice } from "@/components/ModelSelector";
const DirectoryPicker = dynamic(() => import("@/components/DirectoryPicker").then((m) => m.DirectoryPicker), { ssr: false });
import { useComposerT } from "@/i18n-composer-kettu";
import { useI18n } from "@/i18n";
import { useWorkspaceFiles } from "@/hooks/useWorkspaceFiles";
import { fmtBytes } from "@/lib/format";
import { getUiPrefs } from "@/lib/ui-prefs";
import { otherBehavior, useEnterBehavior } from "@/lib/enter-behavior";
import { atToken, candidateText, suggestPaths, type PathCandidate } from "@/lib/workspace-index";
import { slashCommandToken } from "@/lib/slash-command-token";
import { composePrompt } from "@/lib/chat/compose-prompt";
import { prepareImageAttachment, MAX_IMAGE_BYTES, MAX_IMAGES_BASE64, MAX_MESSAGE_CHARS } from "@/lib/chat/image-attachment";
import { QueueMessageEditor } from "@/components/QueueMessageEditor";
import { copyText } from "@/lib/clipboard";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import {
	cleanPlainRanges,
	expandedTokenStarts,
	extractLinkFromClipboard,
	findComposerTokens,
	isInsideFencedCode,
	rebasePlainRanges,
	rebaseRanges,
	type ComposerToken,
	type GitHubRefToken,
	type PlainRange,
} from "@/lib/composer-chips";
import type { ImageAttachment, TrajEntry, WebQueue, QueueEditRequest, WebStats } from "@/lib/types";

export interface SlashCommand {
	name: string;
	desc: string;
	/** builtin = Web 自己处理；skill / template / extension = 原样发给 pi，由 SDK 展开或执行 */
	kind: "builtin" | "skill" | "template" | "extension";
	/** 提示模板的参数提示（frontmatter argument-hint） */
	argumentHint?: string;
}

function qualifiedCommandName(command: SlashCommand): string {
	return command.kind === "template" || command.kind === "extension" ? `${command.kind}:${command.name}` : command.name;
}

export interface ChatDraft {
	text: string;
	images: ImageAttachment[];
	uploads: Array<{ name: string; path: string; size: number }>;
	/** 从文件树/文件面板「引用到输入框」加进来的路径引用:独立于正文,输入框里渲染成 chip */
	references?: string[];
	adopted?: SlashCommand | null;
}

export type ChatDraftUpdate = ChatDraft | ((previous: ChatDraft) => ChatDraft);
export interface DraftStore {
	get: (key: string) => ChatDraft;
	subscribe: (listener: () => void) => () => void;
}
export const EMPTY_CHAT_DRAFT: ChatDraft = { text: "", images: [], uploads: [], references: [] };

export type SendResult = { success: boolean; error?: string; errorCode?: string };
const MAX_UPLOAD_FILES = 16;
const MAX_VISIBLE_REFERENCES = 4;
/** 服务端同一时刻只收一个上传（多出来的直接 503）：一次选了多个文件就排队逐个发；切会话重挂载也共用这一条队 */
let uploadQueue: Promise<void> = Promise.resolve();
/** Hero 会在服务端预渲染；useLayoutEffect 在服务端没有意义，退回 useEffect 避免警告。 */
const useComposerLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** abort / clearQueue / sendQueueNow 命令的返回：服务端清出来的排队文本，放回输入框用 */
type QueueResult = { success?: boolean; error?: string; errorCode?: string; data?: { steering?: string[]; followUp?: string[]; images?: ImageAttachment[] } };

/** 服务端常见内部英文报错 → 本地化文案（支持 errorCode 或原始英文串匹配） */
function localizeComposerError(error: string | undefined, errorCode: string | undefined, t: ReturnType<typeof useI18n>["t"]): string | undefined {
	const code = errorCode ?? "";
	const msg = (error ?? "").trim();
	const lower = msg.toLowerCase();
	if (
		code === "SESSION_NOT_STREAMING" ||
		/not accepting queued messages/i.test(msg)
	) return t.composerErrNotStreaming;
	if (
		code === "SESSION_BUSY" ||
		code === "SESSION_COMMAND_BUSY" ||
		/session is busy/i.test(msg)
	) return t.composerErrBusy;
	if (
		code === "EMPTY_PROMPT" ||
		lower === "empty prompt"
	) return t.composerErrEmpty;
	if (
		code === "PROMPT_ACCEPTANCE_PENDING" ||
		/prompt acceptance pending/i.test(msg)
	) return t.composerErrPending;
	if (
		code === "SESSION_DISPOSED" ||
		/session is disposed/i.test(msg)
	) return t.composerErrDisposed;
	if (lower === "no session" || code === "NO_SESSION") return t.cmdRequiresSession;
	return error;
}

export function ChatInput({
	disabled,
	isStreaming,
	contextPercent,
	contextTokens,
	contextWindow,
	contextSource,
	contextVisible = true,
	projectPicker,
	cwd,
	model,
	routedModel,
	thinkingLevel,
	thinkingLevels,
	models,
	providerNames,
	authByProvider,
	queue,
	commands,
	onCommand,
	onSend,
	onSteer,
	onFollowUp,
	onAbort,
	onSelectModel,
	onSelectLevel,
	onClearQueue,
	onEditQueue,
	onSendQueueNow,
	draft,
	initialDraft,
	onDraftChange,
	onUploadError,
	onClearUploadError,
	onUploadProgress,
	uploadFailure,
	pendingUploadCount = 0,
	onPreviewFile,
	onOpenWorkspaceFile,
	pendingSend = false,
	onSendPendingChange,
	topSlot,
	gitRefreshKey,
	onBranchChanged,
	stats,
	trajectory,
}: {
	disabled?: boolean;
	isStreaming: boolean;
	contextPercent: number | null;
	contextTokens: number | null;
	contextWindow: number | null;
	/** 上下文分段数据源：ContextMeter 弹窗打开时才做字符统计 */
	contextSource?: {
		/** 静态消息；流式会话用 getMessages 惰性读取，避免 source 引用每帧变化 */
		messages?: { role?: string; content: Array<{ type: string; text?: string; thinking?: string; arguments?: unknown; name?: string }>; bash?: { command: string; output: string; excludeFromContext?: boolean }; usage?: import("@/lib/types").TrajTokens; stopReason?: string }[];
		getMessages?: () => { role?: string; content: Array<{ type: string; text?: string; thinking?: string; arguments?: unknown; name?: string }>; bash?: { command: string; output: string; excludeFromContext?: boolean }; usage?: import("@/lib/types").TrajTokens; stopReason?: string }[];
		breakdown?: import("@/lib/types").ContextBreakdown;
		compacted?: boolean;
		loadFull?: () => Promise<unknown> | unknown;
		sessionId?: string | null;
	};
	/** 还没有对话时隐藏上下文计量 */
	contextVisible?: boolean;
	/** 新会话在托盘中直接切换项目，现有会话只显示所属项目。 */
	projectPicker?: ReactNode;
	/** 工作区根：@ 引用的候选清单从这里取（不传就不启用 @ 引用） */
	cwd?: string;
	model?: { provider: string; id: string; name: string };
	/** 虚拟模型实际路由到的物理模型（与选中项不同才显示） */
	routedModel?: { provider: string; id: string; thinkingLevel?: string } | null;
	thinkingLevel?: string;
	thinkingLevels: string[];
	models: ModelChoice[];
	providerNames: Record<string, string>;
	authByProvider: Record<string, boolean>;
	queue: WebQueue;
	commands?: SlashCommand[];
	onCommand?: (name: string, args: string) => void | SendResult | Promise<SendResult | void>;
	onSend: (text: string, images: ImageAttachment[]) => Promise<SendResult> | SendResult;
	onSteer: (text: string, images: ImageAttachment[]) => Promise<SendResult> | SendResult;
	onFollowUp?: (text: string, images: ImageAttachment[]) => Promise<SendResult> | SendResult;
	/** 停止：服务端先清空队列再中止，并返回被清掉的文本，这里把它们放回输入框 */
	onAbort: () => Promise<QueueResult | void> | void;
	onSelectModel: (provider: string, id: string) => void;
	onSelectLevel: (level: string) => void;
	/** 清空队列并返回被清掉的文本与图片，回填到输入框草稿避免误点丢失；编辑走单条消息的 onEditQueue。 */
	onClearQueue?: () => Promise<QueueResult | void> | QueueResult | void;
	onEditQueue?: (request: QueueEditRequest) => Promise<SendResult | void> | SendResult | void;
	/** 打断当前回复并立即发送队列里的待发消息 */
	onSendQueueNow?: () => Promise<QueueResult | void> | void;
	/** Parent-owned, session-scoped draft. Async work always updates this same target. */
	draft?: ChatDraft;
	initialDraft?: ChatDraft;
	onDraftChange?: (update: ChatDraftUpdate) => void;
	onUploadError?: (message: string) => void;
	onClearUploadError?: () => void;
	onUploadProgress?: (delta: 1 | -1) => void;
	uploadFailure?: string;
	pendingUploadCount?: number;
	/** 点上传附件卡：用页内文件查看器预览（文件可能还没发出去） */
	onPreviewFile?: (path: string) => void;
	/** 点 @ 文件 / 图片胶囊菜单「打开文件」：传工作区相对路径（由外层接工作区文件查看器，不要与上传附件预览混用） */
	onOpenWorkspaceFile?: (path: string) => void;
	pendingSend?: boolean;
	onSendPendingChange?: (pending: boolean) => void;
	/** 问题卡等直接融进输入卡顶部的组件（与 .pw-queue 共用外框、描边与圆角） */
	topSlot?: ReactNode;
	/** Git 状态刷新版本号（用于同步聊天工具或侧栏面板触发的分支变化） */
	gitRefreshKey?: number;
	/** 切换或创建分支后通知外层刷新右侧 Git 面板 */
	onBranchChanged?: () => void;
	/** 会话统计（输出速率 / 缓存命中率来源）；可选，不传时托盘不显示这两项 */
	stats?: WebStats | null;
	/** 轨迹账本条目（用于托盘速度浮窗按轮次 / 单次请求明细统计）；可选 */
	trajectory?: readonly TrajEntry[] | null;
}) {
	const [localDraft, setLocalDraft] = useState<ChatDraft>(initialDraft ?? EMPTY_CHAT_DRAFT);
	const currentDraft = draft ?? localDraft;
	const draftRef = useRef(currentDraft);
	draftRef.current = currentDraft;
	const controlledDraft = draft !== undefined;
	const changeDraft = useCallback((update: ChatDraftUpdate) => {
		const next = typeof update === "function" ? update(draftRef.current) : update;
		draftRef.current = next;
		if (!controlledDraft) setLocalDraft(next);
		onDraftChange?.(update);
	}, [controlledDraft, onDraftChange]);
	const { text, images, uploads } = currentDraft;
	const references = currentDraft.references ?? [];
	const adopted = currentDraft.adopted ?? null;
	const setText = (value: string | ((previous: string) => string)) => changeDraft((previous) => ({ ...previous, text: typeof value === "function" ? value(previous.text) : value }));
	const setAdopted = (value: SlashCommand | null) => changeDraft((previous) => ({ ...previous, adopted: value }));
	const pendingReads = useRef<Promise<void>[]>([]);
	const inFlightUploads = useRef(0);
	const mountedRef = useRef(true);
	const sendingRef = useRef(false);
	const queueSendingRef = useRef(false);
	const stoppingRef = useRef(false);
	const [stopping, setStopping] = useState(false);
	const [sending, setSending] = useState(false);
	const [queueSending, setQueueSending] = useState(false);
	const [queueEditing, setQueueEditing] = useState<(QueueEditRequest & { key: string }) | null>(null);
	const [attachmentError, setAttachmentError] = useState("");
	const [uploadCount, setUploadCount] = useState(0);
	const uploadBusy = uploadCount > 0 || pendingUploadCount > 0;
	const sendBusy = sending || pendingSend || stopping;
	const [dragActive, setDragActive] = useState(false);
	/** 引用单独折叠，图片和文件始终在同一横向滚动区域。 */
	const [refsExpanded, setRefsExpanded] = useState(false);
	const dragDepth = useRef(0);
	const [modelOpen, setModelOpen] = useState(false);
	const [plusOpen, setPlusOpen] = useState(false);
	const [branchOpen, setBranchOpen] = useState(false);
	const [folderPickerOpen, setFolderPickerOpen] = useState(false);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const plusWrapRef = useRef<HTMLDivElement>(null);
	const plusBtnRef = useRef<HTMLButtonElement>(null);
	const plusMenuRef = useRef<HTMLDivElement>(null);
	const folderPickBusyRef = useRef(false);
	const showPlusMenu = plusOpen && !disabled;
	const [cmdIdx, setCmdIdx] = useState(0);
	const [cmdDismissed, setCmdDismissed] = useState(false);
	const [commandCaret, setCommandCaret] = useState<number | null>(currentDraft.text.length);
	// @ 引用：打字触发候选，选中后落成引用 chip（发送时统一拼成 `@路径` 行）
	const [mention, setMention] = useState<{ query: string; start: number; tokenEnd: number } | null>(null);
	const [mentionIdx, setMentionIdx] = useState(0);
	/** 被 Esc 关掉的那个 token（位置 + 原文）；光标在它里面移动不再弹，改了字、或换成别的 token 重新弹 */
	const mentionDismissed = useRef<string | null>(null);
	const mentionMenuRef = useRef<HTMLDivElement>(null);
	const taRef = useRef<HTMLTextAreaElement>(null);
	const wrapRef = useRef<HTMLDivElement>(null);
	const mirrorRef = useRef<HTMLDivElement>(null);
	const chipMenuRef = useRef<HTMLDivElement>(null);
	const pasteToastRef = useRef<HTMLDivElement>(null);
	const plainPastePendingRef = useRef(false);
	const ghRepoRef = useRef<string | null | undefined>(undefined);
	/** IME 组字期间退回原生显示（隐藏镜像层、textarea 恢复文字色） */
	const [composing, setComposing] = useState(false);
	const [caret, setCaret] = useState({ start: 0, end: 0, focused: false });
	/** 被用户「转为纯文本」的区间：不再渲染为胶囊 */
	const [plainRanges, setPlainRanges] = useState<PlainRange[]>([]);
	/** 刚粘贴为链接的区间（短暂高亮 + 顶部粘贴气泡） */
	const [pastedRange, setPastedRange] = useState<PlainRange | null>(null);
	const [pastedHighlight, setPastedHighlight] = useState<{ from: number; to: number } | null>(null);
	const [chipMenu, setChipMenu] = useState<{ token: ComposerToken; x: number; y: number } | null>(null);
	const { t } = useComposerT();
	const { t: baseT } = useI18n();
	const isBlocked = !model?.id;
	const enterBehavior = useEnterBehavior();
	const handleRemoveImage = useCallback((index: number) => {
		changeDraft((previous) => ({ ...previous, images: previous.images.filter((_, at) => at !== index) }));
	}, [changeDraft]);
	const handleClearImages = useCallback(() => {
		changeDraft((previous) => ({ ...previous, images: [] }));
	}, [changeDraft]);
	const handleRemoveUpload = useCallback((index: number) => {
		changeDraft((previous) => ({ ...previous, uploads: previous.uploads.filter((_, at) => at !== index) }));
	}, [changeDraft]);
	const handleClearUploads = useCallback(() => {
		changeDraft((previous) => ({ ...previous, uploads: [] }));
	}, [changeDraft]);
	const handleBranchOpenChange = useCallback((next: boolean) => {
		setBranchOpen(next);
		if (next) {
			setPlusOpen(false);
			setMention(null);
			setCmdDismissed(true);
		}
	}, []);
	const queuedCount = queue.steering.length + queue.followUp.length;
	const queuedRows = (["steering", "followUp"] as const).flatMap((kind) => queue[kind].map((text, index) => {
		const revision = queue.editTokens?.[kind][index] ?? "";
		return { kind, index, text, revision, key: revision || `${kind}:${index}` };
	}));
	if (queueEditing && !queuedRows.some((row) => row.key === queueEditing.key)) queuedRows.push(queueEditing);
	const startQueueEdit = (row: (typeof queuedRows)[number]) => {
		if (!onEditQueue || !row.revision || queueSending || queueEditing) return;
		queueEditorTextRef.current = row.text;
		setQueueEditing(row);
	};
	const closeQueueEdit = () => { setQueueEditing(null); taRef.current?.focus(); };
	const queueEditorTextRef = useRef("");
	const saveQueueEdit = async (text: string) => {
		if (!queueEditing || !onEditQueue) return { success: false, error: t.apiErrorQueueEditUnsupported };
		const result = await onEditQueue({ kind: queueEditing.kind, index: queueEditing.index, revision: queueEditing.revision, text });
		if (result?.success !== false) closeQueueEdit();
		return result;
	};
	const [restoreTick, setRestoreTick] = useState(0);

	const clearAttachmentError = useCallback(() => {
		setAttachmentError("");
		onClearUploadError?.();
	}, [onClearUploadError]);

	useEffect(() => {
		mountedRef.current = true;
		return () => { mountedRef.current = false; };
	}, []);
	useEffect(() => {
		setAttachmentError(uploadFailure ?? "");
	}, [uploadFailure]);
	useEffect(() => {
		if (!attachmentError) return;
		const timer = setTimeout(clearAttachmentError, 6000);
		return () => clearTimeout(timer);
	}, [attachmentError, clearAttachmentError]);
	useEffect(() => {
		if (!showPlusMenu) return;
		const onMouseDown = (event: MouseEvent) => {
			if (!plusWrapRef.current?.contains(event.target as Node)) setPlusOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setPlusOpen(false);
			plusBtnRef.current?.focus();
		};
		document.addEventListener("mousedown", onMouseDown);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("mousedown", onMouseDown);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [showPlusMenu]);

	// 补全光标处的 token，而不是只看草稿的第一个字符
	const commandToken = slashCommandToken(text, commandCaret);
	const slash = commandToken?.query ?? "";
	const typedCommandMode = !adopted && !!commands?.length && !!commandToken && !cmdDismissed;
	const filteredCommands = (commands ?? []).filter((c) => c.name.toLowerCase().startsWith(slash.toLowerCase()) || qualifiedCommandName(c).toLowerCase().startsWith(slash.toLowerCase()));
	const visibleCommands = filteredCommands;
	const commandMode = typedCommandMode;

	// ---------- @ 引用：输入 @ 弹候选，选中落成引用 chip ----------
	// 候选清单一次拉全量（工作区 git 可见文件），之后每个字符都在本地匹配；规则与 pi 终端的 @ 补全一致（见 workspace-index）。
	const mentionMode = mention !== null;
	const mentionQuery = mention?.query ?? null;
	const files = useWorkspaceFiles(cwd ?? "", mentionMode);

	// ---------- 外部托盘 Git 摘要 + 伪内联胶囊解析 ----------
	const gitSummary = useGitSummary(cwd, gitRefreshKey);
	// 工作区已知路径（候选清单打开过才有）：文件为相对路径、目录带尾斜杠
	const knownPaths = useMemo(() => {
		if (files.status !== "ready" || !files.candidates.length) return undefined;
		const set = new Set<string>();
		for (const candidate of files.candidates) set.add(candidate.dir ? `${candidate.path}/` : candidate.path);
		return set;
	}, [files.candidates, files.status]);
	const commandTokenInfos = useMemo(() => (commands ?? []).map((c) => ({ name: c.name, kind: c.kind })), [commands]);
	const gitIsRepo = gitSummary?.isRepo === true;
	/** 只在正文仍与记录一致时保留纯文本区间（避免切会话/大改后错位误伤） */
	const validPlainRanges = useMemo(() => cleanPlainRanges(plainRanges, text), [plainRanges, text]);
	const tokens = useMemo(
		() => findComposerTokens(text, { knownPaths, isGitRepo: gitIsRepo, commands: commandTokenInfos, plainRanges: validPlainRanges }),
		[text, knownPaths, gitIsRepo, commandTokenInfos, validPlainRanges],
	);
	/**
	 * 光标所在逻辑行及之前的 token 按原文等宽高亮（不折叠），只有更靠后行的 token 才折叠成胶囊，
	 * 保证输入中折行与光标 x/y 始终和 textarea 对齐；未聚焦时全部折叠。
	 */
	const expandedFrom = useMemo(() => expandedTokenStarts(text, tokens, caret), [text, tokens, caret]);
	const selectionActive = caret.focused && caret.start !== caret.end;
	// IME 组字、有选区时退回原生 textarea 显示（选区/组字由浏览器原生绘制）；没有任何 token 时也无需镜像层
	const mirrorActive = !composing && !selectionActive && tokens.length > 0;
	const activePastedRange = pastedRange && text.slice(pastedRange.from, pastedRange.to) === pastedRange.text ? pastedRange : null;
	const activeHighlight = activePastedRange && pastedHighlight ? pastedHighlight : null;
	const chipMenuToken = chipMenu?.token ?? null;
	// 只在候选清单或查询变了时重算：光标移动、其它状态变化引起的重渲染不该每次扫一遍全量清单
	const suggestions = useMemo(
		() => (mentionQuery === null ? [] : suggestPaths(files.candidates, mentionQuery)),
		[files.candidates, mentionQuery],
	);
	const effectiveMentionIdx = Math.min(mentionIdx, Math.max(0, suggestions.length - 1));

	useEffect(() => {
		mentionMenuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	}, [mentionIdx, suggestions.length]);

	/**
	 * 文本 / 光标变了就重新判是否在 @ token 里（Esc 关过的同一个 token 不再弹）。
	 * 没有工作区就不弹：没有候选来源，菜单只会空转还拦着方向键和 Esc。
	 */
	const syncMention = (value: string, caret: number | null) => {
		const token = caret === null || !cwd ? null : atToken(value, caret);
		if (!token) {
			// 离开 token 就忘掉 Esc：之后在同一位置打新的 @ 照常弹
			mentionDismissed.current = null;
			setMention(null);
			return;
		}
		if (mentionDismissed.current === `${token.start}:${value.slice(token.start, token.tokenEnd)}`) {
			setMention(null);
			return;
		}
		if (!mention || mention.start !== token.start || mention.query !== token.query) setMentionIdx(0);
		if (!mention || mention.start !== token.start || mention.query !== token.query || mention.tokenEnd !== token.tokenEnd) {
			setMention({ query: token.query, start: token.start, tokenEnd: token.tokenEnd });
		}
	};

	const closeMention = (dismiss: boolean) => {
		if (dismiss && mention) mentionDismissed.current = `${mention.start}:${text.slice(mention.start, mention.tokenEnd)}`;
		setMention(null);
		setMentionIdx(0);
	};

	/** 选中候选：目录引用文件夹本身（要往下钻就继续打 `@src/lib/`），token 从正文里播掉 */
	const applyMention = (candidate: PathCandidate) => {
		if (!mention) return;
		const { start, tokenEnd } = mention;
		// 目录存成 `src/lib/`：chip 靠尾斜杠判断文件夹（去重会把尾斜杠归一化掉）
		const path = candidate.dir ? `${candidate.path}/` : candidate.path;
		changeDraft((previous) => {
			return {
				...previous,
				text: previous.text.slice(0, start) + previous.text.slice(tokenEnd),
				references: appendReference(previous.references, path),
			};
		});
		setMention(null);
		setMentionIdx(0);
		requestAnimationFrame(() => {
			autoSize();
			const ta = taRef.current;
			if (ta) {
				ta.focus();
				ta.setSelectionRange(start, start);
			}
			setCaret({ start, end: start, focused: true });
		});
	};
	// 命令菜单滚动：.popover 的 overflow:hidden 会压掉 overflow-y-auto（unlayered CSS 优先），
	// 内联 overflowY 强制可滚；键盘导航时把选中项滚进视野
	const cmdMenuRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		cmdMenuRef.current?.querySelector('button[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	}, [cmdIdx, visibleCommands.length]);
	const effectiveIdx = Math.min(cmdIdx, Math.max(0, visibleCommands.length - 1));

	const withoutCommandToken = () => commandToken ? text.slice(0, commandToken.start) + text.slice(commandToken.tokenEnd) : text;
	const adoptCommand = (entry: SlashCommand) => {
		// SDK 只展开开头的一个命令：已经采纳时不再覆盖（先 Backspace 摘掉）
		if (draftRef.current.adopted) return;
		const remaining = withoutCommandToken();
		const caret = commandToken?.start ?? remaining.length;
		setAdopted(entry);
		setText(remaining);
		setCommandCaret(caret);
		setCmdDismissed(true);
		setCmdIdx(0);
		requestAnimationFrame(() => {
			autoSize();
			taRef.current?.focus();
			taRef.current?.setSelectionRange(caret, caret);
			setCaret({ start: caret, end: caret, focused: true });
		});
	};

	// 行内扩展命令（如 /fast）自己执行：不能为了切换它把周围的草稿、图片或引用一起发出去
	const runInlineExtension = async (entry: SlashCommand) => {
		if (disabled || isBlocked || sendingRef.current || stoppingRef.current || pendingSend || uploadBusy) return;
		const original = text;
		const remaining = withoutCommandToken();
		sendingRef.current = true;
		setSending(true);
		onSendPendingChange?.(true);
		clearAttachmentError();
		setText(remaining);
		setCommandCaret(remaining.length);
		setCmdDismissed(true);
		try {
			const result = await onSend(`/${entry.name}`, []);
			if (!result?.success) throw new Error(localizeComposerError(result?.error, result?.errorCode, baseT) || "Command failed");
		} catch (error) {
			setText((previous) => previous === remaining ? original : previous);
			if (mountedRef.current) {
				setCommandCaret(commandToken?.tokenEnd ?? original.length);
				setCmdDismissed(false);
				const raw = error instanceof Error ? error.message : String(error);
				setAttachmentError(localizeComposerError(raw, undefined, baseT) || raw);
			}
		} finally {
			sendingRef.current = false;
			if (mountedRef.current) setSending(false);
			onSendPendingChange?.(false);
		}
	};

	const runBuiltinCommand = async (name: string, args: string): Promise<boolean> => {
		try {
			const res = await onCommand?.(name, args);
			if (res && res.success === false) {
				if (mountedRef.current && res.error) setAttachmentError(localizeComposerError(res.error, res.errorCode, baseT) || res.error);
				return false;
			}
			return true;
		} catch (error) {
			if (mountedRef.current) {
				const raw = error instanceof Error ? error.message : String(error);
				setAttachmentError(localizeComposerError(raw, undefined, baseT) || raw);
			}
			return false;
		} finally {
			setCmdDismissed(false);
		}
	};

	const runEntry = (entry: SlashCommand) => {
		if (draftRef.current.adopted) return;
		// 命令出现在正文中间：只替换这一段 token，前后文字原样保留
		if (commandToken && (commandToken.start > 0 || commandToken.tokenEnd < text.length)) {
			if (entry.kind === "builtin") {
				if (entry.name === "model") {
					setModelOpen(true);
					const remaining = withoutCommandToken();
					setText(remaining);
					setCommandCaret(remaining.length);
					setCmdDismissed(true);
				} else {
					onCommand?.(entry.name, "");
					const remaining = withoutCommandToken();
					setText(remaining);
					setCommandCaret(remaining.length);
					setCmdDismissed(true);
				}
			} else if (entry.kind === "extension") void runInlineExtension(entry);
			else adoptCommand(entry);
			return;
		}
		const args = commandToken ? text.slice(commandToken.tokenEnd).trim() : slash.slice(entry.name.length).trim();
		if (entry.kind === "builtin" && entry.name === "model") {
			setModelOpen(true);
			setText("");
			setCmdDismissed(false);
			return;
		}
		if (entry.kind === "builtin") {
			const snapshot = draftRef.current.text;
			void runBuiltinCommand(entry.name, args).then((ok) => {
				if (!ok || !mountedRef.current || draftRef.current.text !== snapshot) return;
				setText("");
				setCmdIdx(0);
			});
			return;
		}
		if (entry.kind === "template" && entry.argumentHint && !args) {
			// 模板要参数：把 /name 留在输入框里等用户补参数，而不是直接发空参数
			setText(`/${qualifiedCommandName(entry)} `);
			setCmdDismissed(true);
			requestAnimationFrame(() => taRef.current?.focus());
			return;
		}
		// 技能 / 模板 / 扩展命令：交给 pi 展开执行（SDK 的 prompt() 会识别 /skill:x、/template、扩展命令）
		doSend(undefined, `/${qualifiedCommandName(entry)}${args ? ` ${args}` : ""}`);
	};

	// 自动高度：上限 14 行（约 336px）；清空后恢复自然单行高度，避免被弹性容器拉伸后的 scrollHeight 自锁
	// 每次量高度都要强制浏览器重排一次。按键时 onChange 和下面的 effect 会先后各调一次，
	// 文字和宽度都没变就不必再量。
	const sizedFor = useRef({ value: "", width: -1 });
	/** 镜像层与 textarea 同步宽度（滚动条出现时 clientWidth 会变窄）与滚动位置 */
	const syncMirror = useCallback(() => {
		const ta = taRef.current;
		const mirror = mirrorRef.current;
		if (!ta || !mirror) return;
		if (ta.clientWidth > 0) mirror.style.width = `${ta.clientWidth}px`;
		// 光标行之后的折叠胶囊可能让镜像内容比 textarea 短；补底部占位，避免滚动位置被 clamp 导致错位
		mirror.style.paddingBottom = "0px";
		const shortfall = ta.scrollHeight - mirror.scrollHeight;
		mirror.style.paddingBottom = shortfall > 0 ? `${shortfall}px` : "0px";
		mirror.scrollTop = ta.scrollTop;
	}, []);
	const autoSize = useCallback((force = false) => {
		const ta = taRef.current;
		if (!ta) return;
		if (!force && sizedFor.current.value === ta.value && sizedFor.current.width === ta.clientWidth) {
			syncMirror();
			return;
		}
		if (!ta.value) {
			ta.style.height = "";
		} else {
			ta.style.height = "auto";
			ta.style.height = `${Math.min(ta.scrollHeight, 336)}px`;
		}
		sizedFor.current = { value: ta.value, width: ta.clientWidth };
		syncMirror();
	}, [syncMirror]);
	// 输入框长高必须和文本同一次绘制完成；放到 useEffect 会先画旧高度、再跳一帧。
	// 镜像层挂载/卸载时也要同步宽度与滚动位置。
	useComposerLayoutEffect(() => {
		autoSize();
	}, [text, mirrorActive, autoSize]);
	useEffect(() => {
		const resize = () => autoSize(true);
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, [autoSize]);
	useEffect(() => {
		autoSize();
	}, [adopted, text, autoSize]);

	// ---------- 伪内联胶囊：光标跟踪 / 粘贴气泡生命周期 / 菜单关闭 ----------
	useEffect(() => {
		ghRepoRef.current = undefined;
	}, [cwd]);

	useEffect(() => {
		if (!pastedRange) return;
		const toastTimer = window.setTimeout(() => setPastedRange(null), 6000);
		const highlightTimer = window.setTimeout(() => setPastedHighlight(null), 4000);
		return () => {
			window.clearTimeout(toastTimer);
			window.clearTimeout(highlightTimer);
		};
	}, [pastedRange]);

	useEffect(() => {
		if (pastedRange && text.slice(pastedRange.from, pastedRange.to) !== pastedRange.text) {
			setPastedRange(null);
			setPastedHighlight(null);
		}
	}, [text, pastedRange]);

	useEffect(() => {
		if (!activePastedRange) return;
		const onDown = (event: MouseEvent) => {
			const target = event.target as Node | null;
			if (pasteToastRef.current?.contains(target)) return;
			if (taRef.current === target) return;
			setPastedRange(null);
			setPastedHighlight(null);
		};
		document.addEventListener("mousedown", onDown);
		return () => document.removeEventListener("mousedown", onDown);
	}, [activePastedRange]);

	useEffect(() => {
		if (!chipMenu) return;
		const onDown = (event: MouseEvent) => {
			const target = event.target as Node | null;
			if (chipMenuRef.current?.contains(target)) return;
			setChipMenu(null);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.isComposing) {
				event.preventDefault();
				event.stopPropagation();
				setChipMenu(null);
				taRef.current?.focus();
			}
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey, true);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey, true);
		};
	}, [chipMenu]);

	useEffect(() => {
		if (!chipMenu) return;
		const stillThere = tokens.some((token) => token.kind === chipMenu.token.kind && token.from === chipMenu.token.from && token.to === chipMenu.token.to);
		if (!stillThere) setChipMenu(null);
	}, [tokens, chipMenu]);

	const doSend = (override?: "steer" | "followUp", forcedText?: string) => {
		if (disabled || isBlocked || sendingRef.current || stoppingRef.current || pendingSend || uploadBusy) return;
		sendingRef.current = true;
		setSending(true);
		onSendPendingChange?.(true);
		const raw = (forcedText ?? draftRef.current.text).trim();
		const refs = [...(draftRef.current.references ?? [])];
		const trimmed = adopted ? `/${qualifiedCommandName(adopted)}${raw ? ` ${raw}` : ""}` : raw;
		void (async () => {
			try {
				if (pendingReads.current.length) await Promise.allSettled(pendingReads.current);
				const submitted = draftRef.current;
				const attachments = [...submitted.images];
				const files = [...submitted.uploads];
				if (attachments.length > 20 || attachments.reduce((total, image) => total + image.data.length, 0) > MAX_IMAGES_BASE64) { setAttachmentError(t.restoredImagesTooLarge); return; }
				if (!trimmed && attachments.length === 0 && files.length === 0 && refs.length === 0) return;
				clearAttachmentError();
				if (trimmed.length > MAX_MESSAGE_CHARS) { setAttachmentError(t.messageTooLarge); return; }
				if (attachments.length && models.find((item) => item.provider === model?.provider && item.id === model?.id)?.input?.includes("image") === false) {
					setAttachmentError(t.modelNoImages); return;
				}
				const explicit = /^\/(template|extension):([^\s]+)/.exec(trimmed);
				const explicitEntry = explicit ? (commands ?? []).find((command) => command.kind === explicit[1] && command.name.toLowerCase() === explicit[2].toLowerCase()) : undefined;
				if (explicit && !explicitEntry) {
					setAttachmentError(t.commandNotAvailable); return;
				}
				if (trimmed.startsWith("/") && attachments.length === 0 && files.length === 0 && refs.length === 0) {
					const [head, ...rest] = trimmed.slice(1).split(/\s+/);
					const builtin = !explicit && (commands ?? []).find((c) => c.kind === "builtin" && c.name.toLowerCase() === head.toLowerCase());
					if (builtin) {
						if (builtin.name === "model") {
							setModelOpen(true);
							changeDraft((previous) => ({ ...previous, text: "", adopted: null }));
							setCmdDismissed(false);
							return;
						}
						const snapshot = draftRef.current.text;
						const res = await onCommand?.(builtin.name, rest.join(" "));
						if (res && res.success === false) {
							if (res.error && mountedRef.current) setAttachmentError(localizeComposerError(res.error, res.errorCode, baseT) || res.error);
							return;
						}
						changeDraft((previous) => ({ ...previous, text: previous.text === snapshot ? "" : previous.text, adopted: null }));
						setCmdDismissed(false);
						return;
					}
				}
				// 引用 chip 在发送时拼成 @路径 行(和 pi 的 @ 语法一致),显示与正文分开互不干扰
				const compose = (base: string) => {
					const parts: string[] = [];
					if (refs.length) parts.push(refs.map((path) => `@${path}`).join("\n"));
					if (files.length) parts.push(files.map((f) => t.attachmentLine.replace("{path}", f.path).replace("{size}", fmtUploadSize(f.size))).join("\n"));
					return composePrompt(base, parts);
				};
				const wireText = explicit && explicitEntry ? `/${explicitEntry.name}${trimmed.slice(explicit[0].length)}` : trimmed;
				const payload = compose(wireText);
				let result: SendResult;
				if (isStreaming) {
					const mode = override ?? (enterBehavior === "steer" ? "steer" : "followUp");
					if (mode === "followUp" && onFollowUp) result = await onFollowUp(payload, attachments);
					else result = await onSteer(payload, attachments);
					// 回答恰在毫秒内结束：插话/排队被拒时静默回退为普通发送
					if (!result?.success && (result.errorCode === "SESSION_NOT_STREAMING" || /not accepting queued messages/i.test(result.error ?? ""))) {
						result = await onSend(payload, attachments);
					}
				} else {
					result = await onSend(payload, attachments);
					// 回答恰在发送瞬间进入流式：普通发送被拒时按 enterBehavior 静默回退为插话 / 排队
					if (!result?.success && (result.errorCode === "SESSION_BUSY" || /session is busy; choose steer or followUp/i.test(result.error ?? ""))) {
						const behavior = enterBehavior as string;
						if (behavior === "queue" || behavior === "followUp") {
							result = onFollowUp ? await onFollowUp(payload, attachments) : await onSteer(payload, attachments);
						} else result = await onSteer(payload, attachments);
					}
				}
				if (!result?.success) {
					if (forcedText) setText(forcedText);
					const localized = localizeComposerError(result?.error, result?.errorCode, baseT);
					if (localized && mountedRef.current) setAttachmentError(localized);
					return;
				}
				// Acceptance, not completion of streaming, releases the composer. Only remove
				// this submitted snapshot, including after unmount/session migration.
				changeDraft((previous) => ({
					...previous,
					text: previous.text === submitted.text ? "" : previous.text,
					adopted: previous.adopted === submitted.adopted ? null : previous.adopted,
					images: previous.images.filter((image) => !attachments.includes(image)),
					uploads: previous.uploads.filter((file) => !files.some((sent) => sent.path === file.path)),
					references: (previous.references ?? []).filter((path) => !refs.includes(path)),
				}));
			} catch (error) {
				if (forcedText) setText(forcedText);
				if (mountedRef.current) {
					const raw = error instanceof Error ? error.message : String(error);
					setAttachmentError(localizeComposerError(raw, undefined, baseT) || raw);
				}
			} finally {
				sendingRef.current = false;
				onSendPendingChange?.(false);
				if (mountedRef.current) setSending(false);
			}
		})();
	};

	/** 把服务端清出来的排队文本放回输入框（接在已有草稿前面；pi 终端 Esc / Alt+Up、Claude Code ↑ 同款） */
	const restoreQueued = (r: QueueResult | void) => {
		const texts = [...(r?.data?.steering ?? []), ...(r?.data?.followUp ?? [])];
		const restoredImages = r?.data?.images ?? [];
		if (!texts.length && !restoredImages.length) return;
		changeDraft((previous) => ({ ...previous, text: [texts.join("\n\n"), previous.text].filter((s) => s.trim()).join("\n\n"), images: [...restoredImages, ...previous.images] }));
		// Keep every recovered attachment; an over-budget draft remains editable
		// and cannot be submitted until the user reduces it.
		if (mountedRef.current && (draftRef.current.images.length > 20 || draftRef.current.images.reduce((total, image) => total + image.data.length, 0) > MAX_IMAGES_BASE64)) setAttachmentError(t.restoredImagesTooLarge);
		setCmdDismissed(true);
		setRestoreTick((n) => n + 1);
	};
	useEffect(() => {
		if (!restoreTick) return;
		autoSize();
		taRef.current?.focus();
	}, [restoreTick, autoSize]);
	const stopAndRestore = async () => {
		resetEscConfirm();
		if (stoppingRef.current) return;
		stoppingRef.current = true;
		setStopping(true);
		try {
			const result = await onAbort();
			restoreQueued(result);
			if (result?.success === false && result.error) setAttachmentError(localizeComposerError(result.error, result.errorCode, baseT) || result.error);
		} catch (error) {
			if (mountedRef.current) {
				const raw = error instanceof Error ? error.message : String(error);
				setAttachmentError(localizeComposerError(raw, undefined, baseT) || raw);
			}
		}
		finally { stoppingRef.current = false; if (mountedRef.current) setStopping(false); }
	};
	const handleClearQueue = async () => {
		if (!onClearQueue || queueSendingRef.current) return;
		queueSendingRef.current = true;
		setQueueSending(true);
		try {
			const result = await onClearQueue();
			restoreQueued(result);
			if (result?.success === false && result.error && mountedRef.current) {
				setAttachmentError(localizeComposerError(result.error, result.errorCode, baseT) || result.error);
			}
		} catch (error) {
			if (mountedRef.current) {
				const raw = error instanceof Error ? error.message : String(error);
				setAttachmentError(localizeComposerError(raw, undefined, baseT) || raw);
			}
		} finally {
			queueSendingRef.current = false;
			if (mountedRef.current) setQueueSending(false);
		}
	};

	// ---------- Esc 停止二次确认（uiPrefs.escConfirmStop 开启时生效，2500ms 未再按自动解除） ----------
	const [escArmed, setEscArmed] = useState(false);
	const escTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const resetEscConfirm = () => {
		if (escTimerRef.current) {
			clearTimeout(escTimerRef.current);
			escTimerRef.current = null;
		}
		setEscArmed(false);
	};
	useEffect(() => {
		if (!isStreaming) resetEscConfirm();
	}, [isStreaming]);
	useEffect(() => () => {
		if (escTimerRef.current) clearTimeout(escTimerRef.current);
	}, []);
	const handleStreamingEscape = () => {
		if (!getUiPrefs().escConfirmStop) {
			resetEscConfirm();
			void stopAndRestore();
			return;
		}
		if (escArmed) {
			resetEscConfirm();
			void stopAndRestore();
			return;
		}
		setEscArmed(true);
		if (escTimerRef.current) clearTimeout(escTimerRef.current);
		escTimerRef.current = setTimeout(() => {
			escTimerRef.current = null;
			if (mountedRef.current) setEscArmed(false);
		}, 2500);
	};

	const queueEditStale = queueEditing ? !queue.editTokens?.[queueEditing.kind]?.includes(queueEditing.revision) : false;
	const restoreStaleQueueEdit = () => {
		if (!queueEditing) return;
		const draftText = queueEditorTextRef.current || queueEditing.text;
		setQueueEditing(null);
		if (draftText.trim()) {
			restoreQueued({ data: { steering: [draftText], followUp: [] } });
		} else {
			taRef.current?.focus();
		}
	};
	const editLatestQueued = () => { const row = queuedRows[queuedRows.length - 1]; if (row) startQueueEdit(row); };
	const sendQueueNow = async () => {
		if (!onSendQueueNow || queueSendingRef.current) return;
		queueSendingRef.current = true;
		setQueueSending(true);
		clearAttachmentError();
		try {
			const result = await onSendQueueNow();
			if (result && result.success === false) {
				restoreQueued(result);
				if (mountedRef.current && result.error) setAttachmentError(result.error);
			}
		} catch (error) {
			if (mountedRef.current) setAttachmentError(error instanceof Error ? error.message : String(error));
		} finally {
			queueSendingRef.current = false;
			if (mountedRef.current) setQueueSending(false);
		}
	};

	const pickFiles = (files: FileList | File[] | null) => {
		if (!files) return;
		if (disabled || isBlocked || sendingRef.current || pendingSend) { setAttachmentError(t.attachmentBusy); return; }
		for (const f of Array.from(files)) {
			if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(f.type)) {
				if (draftRef.current.images.length + pendingReads.current.length >= 20) { setAttachmentError(t.imageCountLimit); continue; }
				if (f.type === "image/gif" && f.size > MAX_IMAGE_BYTES) { setAttachmentError(t.imageGifTooLarge); continue; }
				if (f.size > 20 * 1024 * 1024) {
					setAttachmentError(t.imageTooLarge);
					continue;
				}
					// Reserve the count before decoding, and prepare one bitmap at a time.
					// The parent callback retains this draft's owner across workspace changes.
					const previousRead = pendingReads.current.at(-1) ?? Promise.resolve();
					const read = previousRead.then(() => prepareImageAttachment(f)).then((image) => {
						changeDraft((previous) => {
							if (previous.images.length >= 20 || previous.images.reduce((sum, item) => sum + item.data.length, image.data.length) > MAX_IMAGES_BASE64) {
								if (mountedRef.current) setAttachmentError(t.imageCountLimit); return previous;
							}
							return { ...previous, images: [...previous.images, image] };
						});
					}).catch(() => { if (mountedRef.current) setAttachmentError(t.imageReadFailed); });
					pendingReads.current.push(read);
					void read.finally(() => { pendingReads.current = pendingReads.current.filter((pending) => pending !== read); });
				} else {
					void uploadFile(f);
				}
		}
	};

	const uploadFile = async (f: File): Promise<boolean> => {
		if (f.size > 100 * 1024 * 1024) {
			setAttachmentError(t.uploadTooLarge);
			return false;
		}
		if (draftRef.current.uploads.length + Math.max(inFlightUploads.current, pendingUploadCount) >= MAX_UPLOAD_FILES) {
			setAttachmentError(t.uploadCountLimit);
			return false;
		}
		inFlightUploads.current += 1;
		onUploadProgress?.(1);
		setUploadCount((count) => count + 1);
		clearAttachmentError();
		try {
			const send = () => fetch(`/api/files/upload?name=${encodeURIComponent(f.name)}`, {
				method: "POST",
				headers: { "Content-Type": "application/octet-stream", "x-upload-size": String(f.size) },
				body: f,
			});
			const request = uploadQueue.then(send, send);
			uploadQueue = request.then(() => undefined, () => undefined);
			const r = await request;
			const j = await r.json();
			if (!r.ok || !j.success) throw new Error(j.error || "upload failed");
			if (j.data?.size !== f.size) throw new Error("upload size mismatch");
			const uploaded = { name: j.data.name, path: j.data.path, size: j.data.size };
			changeDraft((previous) => previous.uploads.some((file) => file.path === uploaded.path)
				? previous
				: { ...previous, uploads: [...previous.uploads, uploaded] });
			return true;
		} catch (e) {
			const message = `${t.uploadFailed}：${e instanceof Error ? e.message : String(e)}`;
			onUploadError?.(message);
			if (mountedRef.current) setAttachmentError(message);
			return false;
		} finally {
			inFlightUploads.current -= 1;
			onUploadProgress?.(-1);
			if (mountedRef.current) setUploadCount((count) => Math.max(0, count - 1));
		}
	};

	const addFolderReference = (rawPath: string) => {
		const normalized = normalizeFolderReference(rawPath);
		if (!normalized) return;
		changeDraft((previous) => ({
			...previous,
			references: appendReference(previous.references, normalized),
		}));
		clearAttachmentError();
		requestAnimationFrame(() => taRef.current?.focus());
	};

	const pickFolder = async () => {
		setPlusOpen(false);
		if (disabled || isBlocked || sendingRef.current || pendingSend) {
			setAttachmentError(t.attachmentBusy);
			return;
		}
		if (folderPickBusyRef.current) return;
		folderPickBusyRef.current = true;
		clearAttachmentError();
		try {
			const response = await fetch("/api/workspaces", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "pickDirectory" }),
			});
			const json = await response.json();
			if (!response.ok || !json.success) throw new Error(json.error || `request failed (${response.status})`);
			if (json.data?.remote || json.data?.browse) {
				if (mountedRef.current) setFolderPickerOpen(true);
				return;
			}
			if (typeof json.data?.path === "string" && json.data.path.trim()) {
				addFolderReference(json.data.path);
			}
		} catch (error) {
			const message = error instanceof Error && error.message ? `${t.folderPickFailed}：${error.message}` : t.folderPickFailed;
			if (mountedRef.current) setAttachmentError(message);
		} finally {
			folderPickBusyRef.current = false;
		}
	};

	const pickFilesRef = useRef(pickFiles);
	pickFilesRef.current = pickFiles;
	// 全窗口拖放（照 dsh ComposerAttachments）：拖文件悬停时整窗高亮，任意位置松开即接收
	useEffect(() => {
		const withFiles = (e: DragEvent) => e.dataTransfer !== null && e.dataTransfer.types.includes("Files");
		const reset = () => {
			dragDepth.current = 0;
			setDragActive(false);
		};
		const onDragEnter = (e: DragEvent) => {
			if (!withFiles(e)) return;
			e.preventDefault();
			dragDepth.current += 1;
			setDragActive(true);
		};
		const onDragOver = (e: DragEvent) => {
			if (!withFiles(e)) return;
			e.preventDefault();
		};
		const onDragLeave = (e: DragEvent) => {
			if (!withFiles(e)) return;
			dragDepth.current = Math.max(0, dragDepth.current - 1);
			if (dragDepth.current === 0) setDragActive(false);
		};
		const onDrop = (e: DragEvent) => {
			if (e.dataTransfer === null) return;
			e.preventDefault();
			reset();
				pickFilesRef.current(e.dataTransfer.files);
		};
		document.addEventListener("dragenter", onDragEnter);
		document.addEventListener("dragover", onDragOver);
		document.addEventListener("dragleave", onDragLeave);
		document.addEventListener("drop", onDrop);
		window.addEventListener("dragend", reset);
		return () => {
			document.removeEventListener("dragenter", onDragEnter);
			document.removeEventListener("dragover", onDragOver);
			document.removeEventListener("dragleave", onDragLeave);
			document.removeEventListener("drop", onDrop);
			window.removeEventListener("dragend", reset);
		};
	}, []);

	// ---------- 伪内联胶囊交互：原文高亮/折叠、点击菜单、粘贴链接气泡 ----------
	const updateCaret = (ta: HTMLTextAreaElement, focused?: boolean) => {
		const start = ta.selectionStart;
		const end = ta.selectionEnd;
		setCaret((prev) => {
			const nextFocused = focused ?? prev.focused;
			return prev.start === start && prev.end === end && prev.focused === nextFocused ? prev : { start, end, focused: nextFocused };
		});
	};

	/** 把某个 token 区间转为纯文本（解除胶囊态，直到内容改动破坏该区间） */
	const convertTokenToPlain = (token: ComposerToken) => {
		setPlainRanges((prev) => (prev.some((range) => range.from === token.from && range.to === token.to) ? prev : [...prev, { from: token.from, to: token.to, text: token.text }]));
		setChipMenu(null);
		setCommandCaret(token.to);
		requestAnimationFrame(() => {
			const el = taRef.current;
			if (!el) return;
			el.focus();
			el.setSelectionRange(token.to, token.to);
			setCaret({ start: token.to, end: token.to, focused: true });
		});
	};

	/** 从正文整体移除一个 token（命令胶囊 ✕ / 菜单「移除」） */
	const removeTokenFromText = (token: ComposerToken) => {
		const previous = draftRef.current.text;
		if (previous.slice(token.from, token.to) !== token.text) return;
		const next = previous.slice(0, token.from) + previous.slice(token.to);
		setPlainRanges((ranges) => rebasePlainRanges(cleanPlainRanges(ranges, previous), previous, next));
		setPastedRange(null);
		setPastedHighlight(null);
		setChipMenu(null);
		setText(next);
		setCommandCaret(token.from);
		setCaret({ start: token.from, end: token.from, focused: true });
		requestAnimationFrame(() => {
			const el = taRef.current;
			if (!el) return;
			el.focus();
			el.setSelectionRange(token.from, token.from);
			autoSize();
		});
	};

	/** 粘贴气泡「粘贴为文本」/ Ctrl+Shift+V：把刚粘贴的链接区间转为纯文本 */
	const convertPastedToPlain = () => {
		const range = activePastedRange;
		if (!range) return;
		setPlainRanges((prev) => (prev.some((r) => r.from === range.from && r.to === range.to) ? prev : [...prev, { from: range.from, to: range.to, text: range.text }]));
		setPastedRange(null);
		setPastedHighlight(null);
		requestAnimationFrame(() => taRef.current?.focus());
	};

	const openChipMenu = (token: ComposerToken, anchor: HTMLElement) => {
		const rect = typeof anchor.getBoundingClientRect === "function" ? anchor.getBoundingClientRect() : { left: 8, bottom: 8, top: 8 };
		const menuWidth = 196;
		const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1024;
		const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 768;
		const x = Math.max(8, Math.min(rect.left, Math.max(8, viewportWidth - menuWidth - 8)));
		const below = rect.bottom + 6;
		const y = below + 160 > viewportHeight && rect.top > 170 ? rect.top - 160 - 6 : below;
		setPlusOpen(false);
		setMention(null);
		setChipMenu({ token, x, y });
	};

	/** GitHub 短引用：有 repo 就直接打开 issue；拿不到当前仓库身份就退回菜单（复制 / 转纯文本） */
	const openGhRef = async (token: GitHubRefToken, anchor: HTMLElement) => {
		let repo: string | null = token.owner && token.repo ? `${token.owner}/${token.repo}` : null;
		if (!repo && cwd && !isNoWorkspaceSentinel(cwd)) {
			if (ghRepoRef.current === undefined) {
				ghRepoRef.current = null;
				try {
					const response = await fetch(`/api/github?cwd=${encodeURIComponent(cwd)}`);
					const json = (await response.json().catch(() => null)) as { data?: { identity?: { repo?: unknown } | null } | null } | null;
					const candidate = json?.data?.identity?.repo;
					ghRepoRef.current = typeof candidate === "string" && candidate ? candidate : null;
				} catch {
					ghRepoRef.current = null;
				}
			}
			repo = ghRepoRef.current ?? null;
		}
		if (repo) {
			window.open(`https://github.com/${repo}/issues/${token.number}`, "_blank", "noopener");
			setChipMenu(null);
			return;
		}
		openChipMenu(token, anchor);
	};

	const handleChipClick = (token: ComposerToken, anchor: HTMLElement) => {
		if (token.kind === "gh-ref") {
			void openGhRef(token, anchor);
			return;
		}
		openChipMenu(token, anchor);
	};

	/**
	 * 在光标/选区（或指定区间）插入纯文本并记为 plainRange：
	 * 用于 Ctrl+Shift+V 显式纯文本粘贴——即使剪贴板内容是一条 URL，也保持纯文本、不转成链接胶囊。
	 */
	const insertPlainTextAtSelection = (clip: string, at?: { start: number; end: number }) => {
		if (!clip) return;
		const ta = taRef.current;
		const current = draftRef.current.text;
		const rawStart = at ? at.start : (ta?.selectionStart ?? current.length);
		const rawEnd = at ? at.end : (ta?.selectionEnd ?? current.length);
		const from = Math.max(0, Math.min(rawStart, current.length));
		const to = Math.max(from, Math.min(rawEnd, current.length));
		const next = current.slice(0, from) + clip + current.slice(to);
		const nextCaret = from + clip.length;
		setPlainRanges((ranges) => [
			...rebasePlainRanges(cleanPlainRanges(ranges, current), current, next),
			{ from, to: nextCaret, text: clip },
		]);
		setPastedRange(null);
		setPastedHighlight(null);
		setChipMenu(null);
		setText(next);
		setMention(null);
		setCmdDismissed(true);
		setCommandCaret(nextCaret);
		setPlusOpen(false);
		setCaret({ start: nextCaret, end: nextCaret, focused: true });
		requestAnimationFrame(() => {
			const el = taRef.current;
			if (el) {
				el.focus();
				el.setSelectionRange(nextCaret, nextCaret);
			}
			autoSize();
		});
	};

	/**
	 * 粘贴：剪贴板恰好是一条 URL（或纯链接 <a href> HTML）时转为链接胶囊并弹气泡；
	 * 代码块内走原生粘贴；Ctrl+Shift+V 显式纯文本粘贴（含异步剪贴板不可用时的原生回退）一律按纯文本插入。
	 */
	const handlePasteLink = (e: React.ClipboardEvent<HTMLTextAreaElement>): boolean => {
		const clipboard = e.clipboardData;
		const read = (type: string) => (clipboard && typeof clipboard.getData === "function" ? clipboard.getData(type) ?? "" : "");
		if (plainPastePendingRef.current) {
			plainPastePendingRef.current = false;
			const plain = read("text/plain");
			if (!plain) return false;
			e.preventDefault();
			insertPlainTextAtSelection(plain);
			return true;
		}
		const url = extractLinkFromClipboard(read("text/plain"), read("text/html"));
		if (!url) return false;
		const ta = e.currentTarget;
		const value = ta.value;
		const start = ta.selectionStart ?? value.length;
		const end = ta.selectionEnd ?? value.length;
		if (isInsideFencedCode(value, start)) return false;
		e.preventDefault();
		const before = value.slice(0, start);
		const after = value.slice(end);
		const prefix = before && !/[\s\n]$/.test(before) ? " " : "";
		const suffix = after && !/^[\s\n]/.test(after) && !/^[，。！？,.!?;:)\]}]/.test(after) ? " " : "";
		const next = before + prefix + url + suffix + after;
		const urlFrom = start + prefix.length;
		const urlTo = urlFrom + url.length;
		const nextCaret = start + prefix.length + url.length + suffix.length;
		// 普通粘贴插入的是链接：旧纯文本区间若与插入点重叠直接丢弃，不能把新链接吞成纯文本
		setPlainRanges((ranges) => rebaseRanges(cleanPlainRanges(ranges, value), value, next));
		setText(next);
		setMention(null);
		setCmdDismissed(true);
		setCommandCaret(nextCaret);
		setPlusOpen(false);
		setPastedRange({ from: urlFrom, to: urlTo, text: url });
		setPastedHighlight({ from: urlFrom, to: urlTo });
		setCaret({ start: nextCaret, end: nextCaret, focused: true });
		requestAnimationFrame(() => {
			const el = taRef.current;
			if (el) {
				el.focus();
				el.setSelectionRange(nextCaret, nextCaret);
			}
			autoSize();
		});
		return true;
	};

	const editorTextStyle = {
		fontSize: "var(--piweb-chat-font-size, var(--dsh-content-font-size))",
		lineHeight: 1.55,
		padding: 0,
		border: 0,
		margin: 0,
		background: "transparent",
		letterSpacing: "normal",
		fontFamily: "var(--piweb-font-prose, var(--piweb-font-ui))",
		tabSize: 4,
	} as const;
	// 运行中（未禁用、未阻塞、未采纳参数命令）：按 Enter 行为切 placeholder
	const streamingPlaceholder = isStreaming && !disabled && !isBlocked
		? (enterBehavior === "steer" ? t.composerSendSteerNow : t.composerSendQueueNow)
		: null;
	const placeholder = adopted
		? (adopted.argumentHint ?? t.inputPlaceholder)
		: !disabled && isBlocked
			? t.blockedComposer
			: (streamingPlaceholder ?? t.inputPlaceholder);

	const hasDraft = adopted !== null || text.trim().length > 0 || images.length > 0 || uploads.length > 0 || references.length > 0;

	return (
		<div ref={wrapRef} className="relative w-full" data-testid="composer">
			{attachmentError && (
				<div className="mb-2 flex justify-center">
					<ErrorToast message={attachmentError} onDismiss={clearAttachmentError} />
				</div>
			)}
			{/* @ 引用候选（与斜杠菜单同一处锚点：输入卡上方） */}
			{mentionMode && (
				<div
					ref={mentionMenuRef}
					data-testid="mention-menu"
					className="popover absolute bottom-full left-0 right-0 z-50 mb-2 max-h-[340px] overflow-x-hidden overflow-y-auto py-1.5"
					role="listbox"
					aria-label={t.mentionFiles}
					style={{ overflowY: "auto" }}
				>
					<div className="flex items-center gap-2 px-4 pb-1 pt-1" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-label-caption)" }}>
						<span>{t.mentionFiles}</span>
						{files.truncated && <span style={{ color: "var(--dsw-warn)" }}>{t.mentionTruncated}</span>}
						{files.source === "disk" && <span title={files.warning ? t.mentionGitFallback : t.mentionDiskSourceHint}>{t.mentionDiskSource}</span>}
						<span className="flex-1" />
						<span>{t.mentionHint}</span>
					</div>
					{files.warning && <div role="status" className="px-4 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", color: "var(--dsw-warn)" }}>{t.mentionGitFallback}</div>}
					{files.status === "loading" && (
						<div className="px-4 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", color: "var(--dsw-label-caption)" }}>{t.panelLoading}</div>
					)}
					{files.status === "error" && (
						<div className="px-4 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", color: "var(--dsw-danger)" }} role="alert">{files.error}</div>
					)}
					{files.status === "ready" && suggestions.length === 0 && (
						<div className="px-4 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", color: "var(--dsw-label-caption)" }}>{t.mentionNoMatch}</div>
					)}
					{suggestions.map(({ candidate, label, description }, i) => (
						<button
							key={`${candidate.dir ? "d" : "f"}:${candidate.path}`}
							type="button"
							role="option"
							aria-selected={i === effectiveMentionIdx}
							data-active={i === effectiveMentionIdx ? "true" : undefined}
							className="isx-menu-item mx-1.5 flex w-[calc(100%-12px)] items-center gap-2 rounded-lg px-3 py-1.5 text-left"
							style={{ padding: "6px 12px" }}
							onMouseEnter={() => setMentionIdx(i)}
							onClick={() => applyMention(candidate)}
							title={candidateText(candidate)}
						>
							<span className="isx-menu-icon" style={{ display: "inline-flex", flex: "none" }}>
								{candidate.dir ? (
									<IconFolderClose16 size={13} style={{ flex: "none", color: "var(--dsw-warn)" }} />
								) : (
									<IconFileOutline16 size={13} style={{ flex: "none", color: "var(--dsw-label-caption)" }} />
								)}
							</span>
							{/* 和 pi 终端一样：名字在前，路径在后；根目录下的条目两者相同，不重复显示 */}
							<span className="isx-menu-shift flex-none truncate" style={{ maxWidth: "55%", fontSize: "var(--dsh-ui-font-125)", fontFamily: "var(--font-mono)" }}>
								{label}
							</span>
							{description.replace(/\/$/, "") !== label.replace(/\/$/, "") && (
								<span className="isx-menu-sub min-w-0 flex-1 truncate pr-2" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", fontFamily: "var(--font-mono)", color: "var(--dsw-label-caption)" }}>
									{description}
								</span>
							)}
						</button>
					))}
				</div>
			)}

			{/* 斜杠命令菜单（dsh：悬浮于输入卡上方，同宽） */}
			{commandMode && visibleCommands.length > 0 && (
				<div ref={cmdMenuRef} className="popover absolute bottom-full left-0 right-0 z-50 mb-2 max-h-[340px] overflow-x-hidden overflow-y-auto py-1.5" role="listbox" aria-label={t.slashCatalog} style={{ overflowY: "auto" }}>
					<div className="px-4 pb-1 pt-1" style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-label-caption)" }}>
						{t.slashCatalog}
					</div>
					{visibleCommands.map((c, i) => (
						<button
							key={`${c.kind}:${c.name}`}
							role="option"
							title={`/${qualifiedCommandName(c)}`}
							aria-selected={i === effectiveIdx}
							data-active={i === effectiveIdx ? "true" : undefined}
							className="isx-menu-item mx-1.5 flex w-[calc(100%-12px)] items-baseline gap-3 rounded-lg px-3 py-2 text-left"
							style={{ padding: "8px 12px" }}
							onMouseEnter={() => setCmdIdx(i)}
							onClick={() => runEntry(c)}
						>
							<span className="isx-menu-shift" style={{ fontSize: "var(--dsh-content-font-size)", fontWeight: 500, flex: "none" }}>{c.name}</span>
							{c.kind !== "builtin" && (
								<span className="isx-menu-sub rounded px-1.5 py-0.5" style={{ fontSize: "max(9px, calc(10.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-label-caption)", background: "var(--dsw-selector)", flex: "none" }}>
									{c.kind === "skill" ? t.skillType : c.kind === "template" ? t.promptType : t.extensionCmdType}
								</span>
							)}
							{c.argumentHint && (
								<span className="isx-menu-sub" style={{ fontSize: "var(--dsh-ui-font-xs)", fontFamily: "var(--font-mono)", color: "var(--dsw-label-caption)", flex: "none" }}>{c.argumentHint}</span>
							)}
							<span className="isx-menu-sub truncate pr-2" style={{ fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-tertiary)" }}>
								{c.desc}
							</span>
						</button>
					))}
				</div>
			)}

			<div className="relative w-full">
			{/* 卡片（Iconsax .isx-composer：24px 圆角 + 聚焦高对比描边 + 底部流光短横条 + 运行中环绕虹彩流光轨道）—— 拖放由 document 级监听统一接管 */}
			<div className="isx-composer relative w-full" data-streaming={isStreaming ? "true" : undefined}>
				{topSlot}
				{/* 排队 / 插话消息：贴合输入卡顶部的一体式轻量状态条，避免独立悬空盒与多层套框 */}
				{(queuedCount > 0 || queueEditing) && (
					<div className="pw-queue" role="status" aria-live={queueEditing ? "off" : "polite"} data-testid="composer-queue">
						<div className="pw-queue-list">
							{queuedRows.map((row) => (
								<div key={row.key} className="pw-queue-row" title={row.text || t.outlineImagePrompt}>
									{queueEditing?.key === row.key ? (
										<div style={{ flex: 1, minWidth: 0 }} onChangeCapture={(event) => { if (event.target instanceof HTMLTextAreaElement) queueEditorTextRef.current = event.target.value; }}>
											<QueueMessageEditor initialText={queueEditing.text}
												stale={!queue.editTokens?.[queueEditing.kind]?.includes(queueEditing.revision)} onSave={saveQueueEdit} onCancel={closeQueueEdit} />
											{queueEditStale && (
												<div className="mt-1 flex items-center justify-end gap-2">
													<button
														type="button"
														className="pw-queue-btn h-6 w-auto px-2 text-xs"
														data-testid="queue-stale-restore"
														style={{ color: "var(--dsw-accent)" }}
														title={baseT.queueStaleRestore}
														aria-label={baseT.queueStaleRestore}
														onClick={restoreStaleQueueEdit}
													>
														{baseT.queueStaleRestore}
													</button>
												</div>
											)}
										</div>
									) : <>
										<span className={`pw-queue-tag ${row.kind === "steering" ? "pw-queue-tag-steer" : "pw-queue-tag-queue"}`}><span className="pw-queue-dot" />{row.kind === "steering" ? t.modeSteer : t.modeQueue}</span>
										<span className="pw-queue-text">{row.text || t.outlineImagePrompt}</span>
										<button type="button" className="pw-queue-btn pw-queue-btn-pull" disabled={queueSending || !!queueEditing || !onEditQueue || !row.revision}
											onClick={() => startQueueEdit(row)} title={row.revision ? t.queueEdit : t.apiErrorQueueEditUnsupported} aria-label={t.queueEdit}><IconEditOutline16 size={14} aria-hidden="true" /></button>
									</>}
								</div>
							))}
						</div>
						{!queueEditing && <div className="pw-queue-foot">
							<button
								type="button"
								className="pw-queue-btn pw-queue-btn-drop"
								disabled={queueSending}
								onClick={() => void handleClearQueue()}
								title={t.queueDrop}
								aria-label={t.queueDrop}
							>
								<IconTrashOutline16 size={14} aria-hidden="true" />
							</button>
							{onSendQueueNow && (
								<button
									type="button"
									className="pw-queue-btn pw-queue-btn-send"
									disabled={sendBusy || queueSending}
									onClick={() => void sendQueueNow()}
									title={isStreaming ? t.queueSendNow : t.queueSendNowIdle}
									aria-label={isStreaming ? t.queueSendNow : t.queueSendNowIdle}
								>
									<IconSendArrowUp14 size={14} aria-hidden="true" />
								</button>
							)}
						</div>}
					</div>
				)}
				{(images.length > 0 || uploads.length > 0 || references.length > 0) && (
					<div className="pw-composer-attachments relative" data-testid="composer-attachments">
						{(images.length > 0 || uploads.length > 0) && (
							<div className="pw-attachment-rail" data-testid="composer-media">
								{images.length > 0 && (
									<ComposerImages images={images} disabled={sendBusy} onRemove={handleRemoveImage} />
								)}
								{uploads.length > 0 && (
									<ComposerFiles files={uploads} disabled={sendBusy} onRemove={handleRemoveUpload}
										onOpen={onPreviewFile ? (file) => onPreviewFile(file.path) : undefined} />
								)}
							</div>
						)}
						{/* 路径引用(项目结构图/文件面板的「引用到输入框」):独立于正文,发送时拼成 @路径 */}
						{references.length > 0 && (
							<div className="pw-attachment-references" data-testid="composer-references">
								{(refsExpanded ? references : references.slice(0, MAX_VISIBLE_REFERENCES)).map((path, i) => {
									const chip = referenceChipOf(path);
									const tooltip = referenceTitleOf(path);
									return (
										<span
											key={path}
											className="pw-ref-chip group/ref pointer-events-auto"
											title={tooltip}
											/* 引用按添加顺序依次出现。 */
											style={{ animationDelay: `${Math.min(i * 14, 140)}ms` }}
										>
											{chip.dir ? (
												<IconFolderClose16 size={12} style={{ flex: "none", color: "var(--dsw-warn)" }} />
											) : (
												<IconFileOutline16 size={12} style={{ flex: "none", color: "var(--dsw-accent)" }} />
											)}
											<span className="truncate">{chip.text}</span>
											<button
												type="button"
												className="pw-ref-close"
												disabled={sendBusy}
												onClick={() => changeDraft((previous) => ({ ...previous, references: (previous.references ?? []).filter((p) => p !== path) }))}
												aria-label={`${t.delete} ${tooltip}`}
											>
												✕
											</button>
										</span>
									);
								})}
								{references.length > MAX_VISIBLE_REFERENCES ? (
									<button type="button" className="pw-chip pointer-events-auto" data-testid="references-toggle" onClick={() => setRefsExpanded((open) => !open)}>
										{refsExpanded ? t.chipCollapse : t.chipExpandMore.replace("{n}", String(references.length - MAX_VISIBLE_REFERENCES))}
									</button>
								) : null}
							</div>
						)}
					</div>
				)}
				<div className="pw-composer-body flex flex-wrap items-start gap-x-2 gap-y-1.5">
					{adopted && (
						<button
							type="button"
							className="pw-cmd-chip"
							disabled={disabled || sendBusy}
							aria-label={`${t.delete} ${adopted.name}`}
							title={`${adopted.name} · ${t.delete}`}
							onClick={() => {
								setAdopted(null);
								requestAnimationFrame(() => taRef.current?.focus());
							}}
						>
							{adopted.kind === "skill" ? (
								<IconSkillOutline16 size={13} style={{ flex: "none", opacity: 0.9 }} aria-hidden="true" />
							) : (
								<IconTerminalOutline14 size={13} style={{ flex: "none", opacity: 0.9 }} aria-hidden="true" />
							)}
							<span className="min-w-0 truncate">{adopted.name}</span>
						</button>
					)}
					<div
						className={
							adopted && (text.includes("\n") || text.length > 36)
								? "pw-composer-editor relative min-w-0 basis-full w-full"
								: "pw-composer-editor relative min-w-[140px] flex-1"
						}
					>
						<textarea
							ref={taRef}
							value={text}
							disabled={disabled || isBlocked || sendBusy}
							rows={1}
							placeholder={placeholder}
							suppressHydrationWarning
							data-mirror={mirrorActive ? "true" : undefined}
							className="pw-composer-textarea"
							style={{ ...editorTextStyle, caretColor: "var(--dsw-label-primary)" }}
							onChange={(e) => {
								const value = e.target.value;
								const previous = draftRef.current.text;
								if (plusOpen) setPlusOpen(false);
								if (branchOpen) setBranchOpen(false);
								setPlainRanges((ranges) => rebasePlainRanges(cleanPlainRanges(ranges, previous), previous, value));
								setPastedHighlight(null);
								setText(value);
								setCommandCaret(e.target.selectionStart);
								setCmdDismissed(false);
								setCmdIdx(0);
								syncMention(value, e.target.selectionStart);
								updateCaret(e.target, true);
								autoSize();
							}}
							onSelect={(e) => {
								// 选中了一段文字时不弹：那时 Enter / Tab 应该照常工作
								const ta = e.target as HTMLTextAreaElement;
								const caretAt = ta.selectionStart === ta.selectionEnd ? ta.selectionStart : null;
								setCommandCaret(caretAt);
								if (slashCommandToken(ta.value, caretAt)?.start !== commandToken?.start) setCmdDismissed(false);
								syncMention(ta.value, caretAt);
								updateCaret(ta);
							}}
							onFocus={(e) => updateCaret(e.currentTarget, true)}
							onBlur={(e) => updateCaret(e.currentTarget, false)}
							onKeyUp={(e) => updateCaret(e.currentTarget)}
							onClick={(e) => updateCaret(e.currentTarget)}
							onScroll={(e) => {
								const mirror = mirrorRef.current;
								if (mirror) mirror.scrollTop = e.currentTarget.scrollTop;
							}}
							onCompositionStart={() => setComposing(true)}
							onCompositionEnd={(e) => {
								setComposing(false);
								updateCaret(e.currentTarget, true);
							}}
							onPaste={(e) => {
								const files = Array.from(e.clipboardData?.files ?? []);
								if (files.length) {
									plainPastePendingRef.current = false;
									e.preventDefault();
									pickFiles(e.clipboardData.files);
									return;
								}
								handlePasteLink(e);
							}}
							onKeyDown={(e) => {
								// Ctrl/⌘+Shift+V：刚粘贴的链接转纯文本；否则异步剪贴板按纯文本插入（不可用时不拦截原生行为，由 onPaste 回退为纯文本）
								if (e.shiftKey && (e.ctrlKey || e.metaKey) && (e.key === "v" || e.key === "V") && !e.nativeEvent.isComposing) {
									if (activePastedRange) {
										e.preventDefault();
										convertPastedToPlain();
										return;
									}
									const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
									if (clipboard && typeof clipboard.readText === "function") {
										e.preventDefault();
										const start = e.currentTarget.selectionStart ?? e.currentTarget.value.length;
										const end = e.currentTarget.selectionEnd ?? e.currentTarget.value.length;
										void clipboard.readText().then((clip) => {
											if (!clip || !mountedRef.current) return;
											insertPlainTextAtSelection(clip, { start, end });
										}).catch(() => {});
										return;
									}
									plainPastePendingRef.current = true;
									window.setTimeout(() => { plainPastePendingRef.current = false; }, 400);
								}
								// 粘贴气泡：继续输入非光标移动按键 / Esc 时消失
								if (activePastedRange && !e.nativeEvent.isComposing) {
									if (e.key === "Escape") {
										e.preventDefault();
										setPastedRange(null);
										setPastedHighlight(null);
										return;
									}
									const navigationKey = e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "Home" || e.key === "End" || e.key === "PageUp" || e.key === "PageDown" || e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta" || e.key === "Tab";
									const copyShortcut = (e.ctrlKey || e.metaKey) && (e.key === "c" || e.key === "C" || e.key === "a" || e.key === "A");
									if (!navigationKey && !copyShortcut) {
										setPastedRange(null);
										setPastedHighlight(null);
									}
								}
							// 退格保持浏览器原生逐字删除：光标所在行的 token 已按原文等宽渲染，不会出现“整段消失”
							if (showPlusMenu && e.key === "Escape" && !e.nativeEvent.isComposing) {
								e.preventDefault();
								setPlusOpen(false);
								return;
							}
							if (e.key !== "Escape" && escArmed) resetEscConfirm();
							// 输入法组字时的按键归输入法（Esc 取消组字、↑↓ 选字、Enter 上屏），一律不当候选操作
							if (mentionMode && !e.nativeEvent.isComposing) {
								// 候选开着时优先于发送：Esc 关掉、↑↓ 选、Enter / Tab 采纳。
								// 没有候选时不拦 Enter——`@某人` 这种不成候选的文字要能直接发出去。
								if (e.key === "Escape") {
									e.preventDefault();
									closeMention(true);
									return;
								}
								if (suggestions.length > 0) {
									if (e.key === "ArrowDown") {
										e.preventDefault();
										setMentionIdx((i) => Math.min(i + 1, suggestions.length - 1));
										return;
									}
									if (e.key === "ArrowUp") {
										e.preventDefault();
										setMentionIdx((i) => Math.max(i - 1, 0));
										return;
									}
									if (e.key === "Enter" || e.key === "Tab") {
										e.preventDefault();
										const picked = suggestions[effectiveMentionIdx];
										if (picked) applyMention(picked.candidate);
										return;
									}
								}
							}
							if (adopted && !e.nativeEvent.isComposing && (
								(e.key === "Backspace" && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) ||
								(e.key === "Escape" && text === "")
							)) {
								// 光标在开头时退格 / 空参数时 Esc：只摘掉命令标记，不碰任何正文
								e.preventDefault();
								setAdopted(null);
								return;
							}
							if (commandMode && visibleCommands.length > 0 && !e.nativeEvent.isComposing) {
								if (e.key === "ArrowDown") {
									e.preventDefault();
									setCmdIdx((i) => Math.min(i + 1, visibleCommands.length - 1));
									return;
								}
								if (e.key === "ArrowUp") {
									e.preventDefault();
									setCmdIdx((i) => Math.max(i - 1, 0));
									return;
								}
								if (e.key === "Escape") {
									e.preventDefault();
									setCmdDismissed(true);
									return;
								}
								if (e.key === "Enter") {
									e.preventDefault();
									runEntry(visibleCommands[effectiveIdx]);
									return;
								}
								if (e.key === "Tab") {
									// 采纳：把命令渲染成胶囊留在输入框，参数接着补（对齐其他 Agent 平台）
									e.preventDefault();
									const entry = visibleCommands[effectiveIdx];
									if (!entry) return;
									adoptCommand(entry);
									return;
								}
							}
							if (e.key === "ArrowUp" && text === "" && queuedCount > 0) {
								e.preventDefault();
								editLatestQueued();
								return;
							}
							if (e.key === "Escape" && isStreaming && !e.nativeEvent.isComposing) {
								e.preventDefault();
								handleStreamingEscape();
								return;
							}
							if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
								e.preventDefault();
								// Ctrl / ⌘ + Enter：用设置之外的另一种方式发（只在运行中有区别）
								const alt = e.ctrlKey || e.metaKey;
								doSend(isStreaming && alt ? (otherBehavior(enterBehavior) === "steer" ? "steer" : "followUp") : undefined);
							}
						}}
						/>
						{mirrorActive && (
							<MirrorOverlay
								text={text}
								tokens={tokens}
								expandedFrom={expandedFrom}
								highlightRange={activeHighlight}
								fontStyle={editorTextStyle}
								mirrorRef={mirrorRef}
								onChipClick={handleChipClick}
								onCommandRemove={removeTokenFromText}
							/>
						)}
					</div>
				</div>

				{/* 卡片底部工具行：左 ＋（附件 / 文件夹）；右 模型选择 + 停止 / 发送。BranchSelector 与 ContextMeter 已移到卡片下方外部托盘。 */}
				<div className="pw-composer-controls flex items-center gap-2">
					<div
						ref={plusWrapRef}
						className="relative flex items-center"
						onKeyDown={(event) => {
							if (!showPlusMenu || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
							const items = Array.from(plusMenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
							if (!items.length) return;
							event.preventDefault();
							const current = items.indexOf(document.activeElement as HTMLButtonElement);
							const step = event.key === "ArrowDown" ? 1 : -1;
							const next = current === -1 ? (step > 0 ? 0 : items.length - 1) : (current + step + items.length) % items.length;
							items[next]?.focus();
						}}
					>
						<input
							ref={fileInputRef}
							type="file"
							multiple
							className="hidden"
							onChange={(e) => {
								if (e.target.files?.length) void pickFiles(e.target.files);
								e.target.value = "";
							}}
						/>
						<button
							ref={plusBtnRef}
							type="button"
							className="pw-composer-plus-btn"
							disabled={disabled}
							data-open={showPlusMenu ? "true" : undefined}
							aria-haspopup="menu"
							aria-expanded={showPlusMenu}
							title={t.composerAddContext}
							aria-label={t.composerAddContext}
							onClick={() => {
								setPlusOpen((open) => {
									const next = !open;
									if (next) {
										setBranchOpen(false);
										setMention(null);
										setCmdDismissed(true);
									}
									return next;
								});
							}}
						>
							<IconPlusOutline16 size={16} />
						</button>
						{showPlusMenu && (
							<div
								ref={plusMenuRef}
								role="menu"
								data-testid="composer-plus-menu"
								aria-label={t.composerAddContext}
								className="popover absolute bottom-full left-0 z-50 mb-2 min-w-[168px]"
								style={{ transformOrigin: "bottom left" }}
							>
								<button
									type="button"
									role="menuitem"
									className="isx-menu-item flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left"
									style={{ fontSize: "var(--dsh-ui-font-sm)" }}
									onClick={() => {
										setPlusOpen(false);
										fileInputRef.current?.click();
									}}
								>
									<IconFileOutline16 size={15} className="isx-menu-icon flex-none" style={{ color: "var(--dsw-label-secondary)" }} aria-hidden="true" />
									<span className="isx-menu-shift truncate">{t.composerAddFiles}</span>
								</button>
								<button
									type="button"
									role="menuitem"
									className="isx-menu-item flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left"
									style={{ fontSize: "var(--dsh-ui-font-sm)" }}
									onClick={() => void pickFolder()}
								>
									<IconFolderClose16 size={15} className="isx-menu-icon flex-none" style={{ color: "var(--dsw-label-secondary)" }} aria-hidden="true" />
									<span className="isx-menu-shift truncate">{t.composerAddFolder}</span>
								</button>
								{images.length > 1 && (
									<button type="button" role="menuitem" data-testid="images-clear" disabled={sendBusy}
										className="isx-menu-item flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left"
										onClick={() => { handleClearImages(); setPlusOpen(false); }}>
										<IconTrashOutline16 size={15} />{t.imageClearAll}
									</button>
								)}
								{uploads.length > 1 && (
									<button type="button" role="menuitem" data-testid="uploads-clear" disabled={sendBusy}
										className="isx-menu-item flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left"
										onClick={() => { handleClearUploads(); setPlusOpen(false); }}>
										<IconTrashOutline16 size={15} />{t.filesClearAll}
									</button>
								)}
							</div>
						)}
					</div>
					<div className="flex-1" />

					{/* 模型芯片（右组，dsh 分组菜单；/model 命令可受控打开） */}
					<div className="min-w-0 [&>div]:min-w-0 [&_.chip]:max-w-full">
					<ModelSelector
						model={model}
						routedModel={routedModel}
						thinkingLevel={thinkingLevel}
						thinkingLevels={thinkingLevels}
						models={models}
						providerNames={providerNames}
						authByProvider={authByProvider}
						onSelectModel={onSelectModel}
						onSelectLevel={onSelectLevel}
						open={modelOpen}
						onOpenChange={setModelOpen}
					/>
					</div>

					{/* 停止 / 发送圆钮：运行中没草稿 → 停止；运行中有草稿 → 幽灵停止钮 + 发送（发送即按设置插话 / 排队） */}
					{isStreaming && !hasDraft ? (
						<button
							className="btn-primary-circle isx-btn-stop"
							data-streaming="true"
							title={stopping ? t.stopping : t.stop}
							aria-label={stopping ? t.stopping : t.stop}
							aria-busy={stopping}
							disabled={stopping}
							onClick={() => void stopAndRestore()}
						>
							{stopping ? <IconRefreshOutline14 size={16} className="piweb-spin" /> : <IconStopFill16 size={16} />}
						</button>
					) : (
						<>
							{isStreaming && (
								<button
									className="btn-ghost-circle isx-btn-stop"
									data-streaming="true"
									title={stopping ? t.stopping : t.stop}
									aria-label={stopping ? t.stopping : t.stop}
									aria-busy={stopping}
									disabled={stopping}
									onClick={() => void stopAndRestore()}
								>
									{stopping ? <IconRefreshOutline14 size={14} className="piweb-spin" /> : <IconStopFill16 size={14} />}
								</button>
							)}
							<button
								className="btn-primary-circle"
								title={isStreaming ? (enterBehavior === "steer" ? t.sendSteer : t.sendQueue) : t.send}
								disabled={!hasDraft || disabled || isBlocked || sendBusy || uploadBusy}
								onClick={() => doSend()}
							>
								<IconSendArrowUp14 size={16} />
							</button>
						</>
					)}
				</div>
			</div>
				{escArmed && isStreaming && (
					<div className="pw-esc-confirm-hint absolute bottom-full right-4 z-40 mb-2" data-testid="esc-confirm-hint" role="status" aria-live="polite">
						{baseT.escConfirmStopHint}
					</div>
				)}
				{activePastedRange && (
					<div ref={pasteToastRef} className="pw-paste-toast absolute bottom-full left-4 z-40 mb-2" data-testid="paste-link-toast" role="status">
						<span>{t.chipPastedLink}</span>
						<button type="button" className="pw-paste-toast-btn" onClick={convertPastedToPlain}>
							<span>{t.chipPasteAsText}</span>
							<span className="pw-paste-toast-kbd">Ctrl+Shift+V</span>
						</button>
					</div>
				)}
			</div>

			<ComposerTray
				projectPicker={projectPicker}
				cwd={cwd}
				disabled={disabled}
				branchOpen={branchOpen}
				onBranchOpenChange={handleBranchOpenChange}
				onBranchChanged={onBranchChanged}
				gitRefreshKey={gitRefreshKey}
				gitSummary={gitSummary}
				stats={stats}
				trajectory={trajectory}
				contextVisible={contextVisible}
				contextPercent={contextPercent}
				contextTokens={contextTokens}
				contextWindow={contextWindow}
				model={model}
				contextSource={contextSource}
			/>

			{/* 全窗口拖放遮罩（dsh：拖文件悬停时高亮，松开即添加） */}
			{dragActive && (
				<div
					className="pointer-events-none fixed inset-0 z-[95] flex items-center justify-center"
					style={{ background: "color-mix(in srgb, var(--dsw-bg-base) 65%, transparent)" }}
				>
					<div
						className="flex flex-col items-center gap-3 rounded-3xl px-12 py-10"
						style={{
							border: "2px dashed var(--dsw-accent)",
							background: "var(--dsw-glass-popover)",
							boxShadow: "var(--dsw-elevation-prominent)",
						}}
					>
						<IconFileOutline16 size={32} style={{ color: "var(--dsw-accent)" }} />
						<div style={{ fontSize: "var(--dsh-ui-font-lg)", fontWeight: 500, color: "var(--dsw-label-primary)" }}>
							{uploadBusy ? t.uploading : t.dropToAttach}
						</div>
						<div style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{t.dropToAttachHint}</div>
						<div
							className="rounded-full px-3 py-1"
							style={{ fontSize: "max(9.5px, calc(11.5px + var(--dsh-content-font-delta)))", color: "var(--dsw-label-secondary)", background: "var(--dsw-hover)", lineHeight: 1.5 }}
						>
							{t.dropLimits}
						</div>
					</div>
				</div>
			)}
			{chipMenu && chipMenuToken && typeof document !== "undefined" && createPortal(
				<div
					ref={chipMenuRef}
					className="pw-chip-menu"
					data-testid="chip-menu"
					role="menu"
					style={{ left: chipMenu.x, top: chipMenu.y }}
					onMouseDown={(e) => e.preventDefault()}
				>
					{chipMenuToken.kind === "link" && (
						<button
							type="button"
							role="menuitem"
							className="pw-chip-menu-item"
							onClick={() => {
								if (chipMenuToken.kind === "link") window.open(chipMenuToken.url, "_blank", "noopener,noreferrer");
								setChipMenu(null);
							}}
						>
							{t.chipOpenInBrowser}
						</button>
					)}
					{chipMenuToken.kind === "gh-ref" && chipMenuToken.owner && chipMenuToken.repo && (
						<button
							type="button"
							role="menuitem"
							className="pw-chip-menu-item"
							onClick={() => {
								if (chipMenuToken.kind === "gh-ref" && chipMenuToken.owner && chipMenuToken.repo) {
									window.open(`https://github.com/${chipMenuToken.owner}/${chipMenuToken.repo}/issues/${chipMenuToken.number}`, "_blank", "noopener");
								}
								setChipMenu(null);
							}}
						>
							{t.chipOpenInBrowser}
						</button>
					)}
					{chipMenuToken.kind === "mention-file" || chipMenuToken.kind === "mention-folder" || chipMenuToken.kind === "mention-image" ? (
						<>
							{(chipMenuToken.kind === "mention-file" || chipMenuToken.kind === "mention-image") && onOpenWorkspaceFile ? (
								knownPaths && !knownPaths.has(chipMenuToken.path) ? (
									<button
										type="button"
										role="menuitem"
										className="pw-chip-menu-item"
										disabled
										title={t.chipFileMissing}
									>
										{t.chipFileMissing}
									</button>
								) : (
									<button
										type="button"
										role="menuitem"
										className="pw-chip-menu-item"
										onClick={() => {
											if (chipMenuToken.kind === "mention-file" || chipMenuToken.kind === "mention-image") onOpenWorkspaceFile(chipMenuToken.path);
											setChipMenu(null);
										}}
									>
										{t.chipOpenFile}
									</button>
								)
							) : null}
							<button
								type="button"
								role="menuitem"
								className="pw-chip-menu-item"
								onClick={() => {
									if (chipMenuToken.kind === "mention-file" || chipMenuToken.kind === "mention-folder" || chipMenuToken.kind === "mention-image") void copyText(chipMenuToken.path);
									setChipMenu(null);
								}}
							>
								{t.chipCopyPath}
							</button>
						</>
					) : (
						<button
							type="button"
							role="menuitem"
							className="pw-chip-menu-item"
							onClick={() => {
								void copyText(chipMenuToken.kind === "link" ? chipMenuToken.url : chipMenuToken.text);
								setChipMenu(null);
							}}
						>
							{chipMenuToken.kind === "link" ? t.chipCopyLink : t.chipCopyText}
						</button>
					)}
					<div className="pw-chip-menu-sep" />
					<button type="button" role="menuitem" className="pw-chip-menu-item" onClick={() => convertTokenToPlain(chipMenuToken)}>
						{t.chipConvertToText}
					</button>
					<button type="button" role="menuitem" className="pw-chip-menu-item" data-danger="true" onClick={() => removeTokenFromText(chipMenuToken)}>
						{t.chipRemove}
					</button>
				</div>,
				document.body,
			)}
			{folderPickerOpen && typeof document !== "undefined" && createPortal(
				<DirectoryPicker
					open
					title={t.pickReferenceFolderTitle}
					onConfirm={(dirPath) => {
						setFolderPickerOpen(false);
						addFolderReference(dirPath);
					}}
					onCancel={() => setFolderPickerOpen(false)}
				/>,
				document.body,
			)}
		</div>
	);
}

function fmtUploadSize(bytes: number): string {
	return fmtBytes(bytes).replace(/ /g, "");
}

function sameRefPath(a: string, b: string): boolean {
	return a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "");
}

function appendReference(references: string[] | undefined, path: string): string[] {
	const list = references ?? [];
	return list.some((existing) => sameRefPath(existing, path)) ? list : [...list, path];
}

function normalizeFolderReference(rawPath: string): string {
	const trimmed = rawPath.trim().replace(/^@+/, "");
	if (!trimmed) return "";
	if (/^[\\/]+$/.test(trimmed)) return "/";
	const sep = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
	if (/^[A-Za-z]:[\\/]*$/.test(trimmed)) return `${trimmed.slice(0, 2)}${sep}`;
	return `${trimmed.replace(/[\\/]+$/, "")}${sep}`;
}

function isAbsoluteRefPath(path: string): boolean {
	return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

/**
 * 引用 chip 上显示的短标签。只取 basename 会分不清两件事：目录与同名文件
 * （`src/lib` 与 `src/lib.ts` 都显示 `lib`；`a/index.ts` 与 `b/index.ts` 都显示 `index.ts`）。
 * 规则：工作区相对目录保留两段并带尾斜杠（`src/lib/`），本机绝对路径文件夹仅显示目录名（`LInux期末大作业`），
 * 其余文件路径最多保留**尾部两段**（`src/lib/index.ts` → `…/lib/index.ts`）。完整路径仍在 title 里。
 */
function referenceChipOf(path: string): { text: string; dir: boolean } {
	const dir = /[\\/]$/.test(path);
	const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
	if (!parts.length || (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0]))) return { text: path, dir };
	if (dir && isAbsoluteRefPath(path)) return { text: parts[parts.length - 1], dir: true };
	const tail = parts.slice(-2).join("/");
	return { text: dir ? `${tail}/` : parts.length > 2 ? `…/${tail}` : tail, dir };
}

function referenceTitleOf(path: string): string {
	if (!(/[\\/]$/.test(path) && isAbsoluteRefPath(path))) return path;
	const trimmed = path.replace(/[\\/]+$/, "");
	if (!trimmed) return "/";
	if (/^[A-Za-z]:$/.test(trimmed)) return path;
	return trimmed;
}
