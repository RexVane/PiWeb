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
import { ContextMeter } from "@/components/ContextMeter";
import { ErrorToast } from "@/components/ErrorToast";
import { COLLAPSE_AT, ComposerImages } from "@/components/composer/ComposerImages";
import { ComposerFiles } from "@/components/composer/ComposerFiles";
import { BranchSelector } from "@/components/composer/BranchSelector";
import { ModelSelector, type ModelChoice } from "@/components/ModelSelector";
const DirectoryPicker = dynamic(() => import("@/components/DirectoryPicker").then((m) => m.DirectoryPicker), { ssr: false });
import { useI18n } from "@/i18n";
import { useWorkspaceFiles } from "@/hooks/useWorkspaceFiles";
import { fmtBytes } from "@/lib/format";
import { otherBehavior, useEnterBehavior } from "@/lib/enter-behavior";
import { atToken, candidateText, suggestPaths, type PathCandidate } from "@/lib/workspace-index";
import { slashCommandToken } from "@/lib/slash-command-token";
import { composePrompt } from "@/lib/chat/compose-prompt";
import { prepareImageAttachment, MAX_IMAGE_BYTES, MAX_IMAGES_BASE64, MAX_MESSAGE_CHARS } from "@/lib/chat/image-attachment";
import { QueueMessageEditor } from "@/components/QueueMessageEditor";
import type { ImageAttachment, WebQueue, QueueEditRequest } from "@/lib/types";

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

export type SendResult = { success: boolean; error?: string };
const MAX_UPLOAD_FILES = 16;
/** 服务端同一时刻只收一个上传（多出来的直接 503）：一次选了多个文件就排队逐个发；切会话重挂载也共用这一条队 */
let uploadQueue: Promise<void> = Promise.resolve();
/** Hero 会在服务端预渲染；useLayoutEffect 在服务端没有意义，退回 useEffect 避免警告。 */
const useComposerLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** abort / clearQueue / sendQueueNow 命令的返回：服务端清出来的排队文本，放回输入框用 */
type QueueResult = { success?: boolean; error?: string; data?: { steering?: string[]; followUp?: string[]; images?: ImageAttachment[] } };

export function ChatInput({
	disabled,
	isStreaming,
	contextPercent,
	contextTokens,
	contextWindow,
	contextSource,
	contextVisible = true,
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
	pendingSend = false,
	onSendPendingChange,
	attachmentLayout = "overlay",
	topSlot,
	gitRefreshKey,
	onBranchChanged,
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
	onCommand?: (name: string, args: string) => void;
	onSend: (text: string, images: ImageAttachment[]) => Promise<SendResult> | SendResult;
	onSteer: (text: string, images: ImageAttachment[]) => Promise<SendResult> | SendResult;
	onFollowUp?: (text: string, images: ImageAttachment[]) => Promise<SendResult> | SendResult;
	/** 停止：服务端先清空队列再中止，并返回被清掉的文本，这里把它们放回输入框 */
	onAbort: () => Promise<QueueResult | void> | void;
	onSelectModel: (provider: string, id: string) => void;
	onSelectLevel: (level: string) => void;
	/** 清空队列并返回被丢弃的文本；编辑走单条消息的 onEditQueue，不清空队列。 */
	onClearQueue?: () => Promise<QueueResult | void> | void;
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
	pendingSend?: boolean;
	onSendPendingChange?: (pending: boolean) => void;
	/** Hero 在输入卡上方预留空间；聊天中仍让附件悬浮、不占布局高度 */
	attachmentLayout?: "overlay" | "flow";
	/** 问题卡等直接融进输入卡顶部的组件（与 .pw-queue 共用外框、描边与圆角） */
	topSlot?: ReactNode;
	/** Git 状态刷新版本号（用于同步聊天工具或侧栏面板触发的分支变化） */
	gitRefreshKey?: number;
	/** 切换或创建分支后通知外层刷新右侧 Git 面板 */
	onBranchChanged?: () => void;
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
	/** 引用 chip 超过 COLLAPSE_AT 就先折叠：手机上折行会把输入框顶掉（图片的折叠在 ComposerImages 里） */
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
	const { t } = useI18n();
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
		setQueueEditing(row);
	};
	const closeQueueEdit = () => { setQueueEditing(null); taRef.current?.focus(); };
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
	// 输入框长高必须和文本同一次绘制完成；放到 useEffect 会先画旧高度、再跳一帧。
	useComposerLayoutEffect(() => {
		autoSize();
	}, [text]);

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
			if (!result?.success) throw new Error(result?.error || "Command failed");
		} catch (error) {
			setText((previous) => previous === remaining ? original : previous);
			if (mountedRef.current) {
				setCommandCaret(commandToken?.tokenEnd ?? original.length);
				setCmdDismissed(false);
				setAttachmentError(error instanceof Error ? error.message : String(error));
			}
		} finally {
			sendingRef.current = false;
			if (mountedRef.current) setSending(false);
			onSendPendingChange?.(false);
		}
	};

	const runEntry = (entry: SlashCommand) => {
		if (draftRef.current.adopted) return;
		// 命令出现在正文中间：只替换这一段 token，前后文字原样保留
		if (commandToken && (commandToken.start > 0 || commandToken.tokenEnd < text.length)) {
			if (entry.kind === "builtin") {
				if (entry.name === "model") setModelOpen(true);
				else onCommand?.(entry.name, "");
				const remaining = withoutCommandToken();
				setText(remaining);
				setCommandCaret(remaining.length);
				setCmdDismissed(true);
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
			onCommand?.(entry.name, args);
		} else if (entry.kind === "template" && entry.argumentHint && !args) {
			// 模板要参数：把 /name 留在输入框里等用户补参数，而不是直接发空参数
			setText(`/${qualifiedCommandName(entry)} `);
			setCmdDismissed(true);
			requestAnimationFrame(() => taRef.current?.focus());
			return;
		} else {
			// 技能 / 模板 / 扩展命令：交给 pi 展开执行（SDK 的 prompt() 会识别 /skill:x、/template、扩展命令）
			doSend(undefined, `/${qualifiedCommandName(entry)}${args ? ` ${args}` : ""}`);
			return;
		}
		setText("");
		setCmdIdx(0);
		setCmdDismissed(false);
	};

	// 自动高度：上限 14 行（约 336px）；清空后恢复自然单行高度，避免被弹性容器拉伸后的 scrollHeight 自锁
	// 每次量高度都要强制浏览器重排一次。按键时 onChange 和下面的 effect 会先后各调一次，
	// 文字和宽度都没变就不必再量。
	const sizedFor = useRef({ value: "", width: -1 });
	const autoSize = (force = false) => {
		const ta = taRef.current;
		if (!ta) return;
		if (!force && sizedFor.current.value === ta.value && sizedFor.current.width === ta.clientWidth) return;
		if (!ta.value) {
			ta.style.height = "";
		} else {
			ta.style.height = "auto";
			ta.style.height = `${Math.min(ta.scrollHeight, 336)}px`;
		}
		sizedFor.current = { value: ta.value, width: ta.clientWidth };
	};
	useEffect(() => {
		const resize = () => autoSize(true);
		window.addEventListener("resize", resize);
		return () => window.removeEventListener("resize", resize);
	}, []);
	useEffect(() => {
		autoSize();
	}, [adopted, text]);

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
						if (builtin.name === "model") setModelOpen(true);
						else onCommand?.(builtin.name, rest.join(" "));
						changeDraft((previous) => ({ ...previous, text: "", adopted: null }));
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
				let result: SendResult;
				if (isStreaming) {
					const mode = override ?? (enterBehavior === "steer" ? "steer" : "followUp");
					if (mode === "followUp" && onFollowUp) result = await onFollowUp(compose(wireText), attachments);
					else result = await onSteer(compose(wireText), attachments);
				} else result = await onSend(compose(wireText), attachments);
				if (!result?.success) {
					if (forcedText) setText(forcedText);
					if (result?.error && mountedRef.current) setAttachmentError(result.error);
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
				if (mountedRef.current) setAttachmentError(error instanceof Error ? error.message : String(error));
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
	}, [restoreTick]);
	const stopAndRestore = async () => {
		if (stoppingRef.current) return;
		stoppingRef.current = true;
		setStopping(true);
		try {
			const result = await onAbort();
			restoreQueued(result);
			if (result?.success === false && result.error) setAttachmentError(result.error);
		} catch (error) { setAttachmentError(error instanceof Error ? error.message : String(error)); }
		finally { stoppingRef.current = false; if (mountedRef.current) setStopping(false); }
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

			{/*
			 * 附件轨（图片 / 引用 / 上传文件）：聊天中悬浮于输入卡上方，不占布局高度 ——
			 * 输入框位置不动，多出来的附件直接盖住后面的聊天记录（用户要的就是这个）。
			 * 新对话页用 flow 占位，避免 @ 引用和图片盖住上方的工作区选择器。
			 * 外层 pointer-events-none，只有附件本身接收点击，免得挡住聊天区的交互。
			 */}
			{(images.length > 0 || references.length > 0 || uploads.length > 0) && <div className={`pointer-events-none z-20 flex flex-col gap-1.5 pb-2 ${attachmentLayout === "flow" ? "relative" : "absolute inset-x-0 bottom-full"}`} data-testid="composer-attachments">
			{/* 附件轨：图片（超过 4 张折叠成牌堆，展开沿弧线扇开；点开可放大、切换、删除） */}
			{images.length > 0 && (
				<ComposerImages
					images={images}
					disabled={sendBusy}
					onRemove={handleRemoveImage}
					onClear={handleClearImages}
				/>
			)}

			{/* 路径引用(项目结构图/文件面板的「引用到输入框」):独立于正文,发送时拼成 @路径 */}
			{references.length > 0 && (
				<div className="pointer-events-none flex flex-wrap gap-1 px-1" data-testid="composer-references">
					{(refsExpanded ? references : references.slice(0, COLLAPSE_AT)).map((path, i) => {
						const chip = referenceChipOf(path);
						const tooltip = referenceTitleOf(path);
						return (
							<span
								key={path}
								className="pw-ref-chip group/ref pointer-events-auto"
								title={tooltip}
								/* 与图片卡组同一套时序：从左往右错开浮上来，收起反向；不旋转（带文字转着读着累） */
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
					{references.length > COLLAPSE_AT ? (
						<button type="button" className="pw-chip pointer-events-auto" data-testid="references-toggle" onClick={() => setRefsExpanded((open) => !open)}>
							{refsExpanded ? t.chipCollapse : t.chipExpandMore.replace("{n}", String(references.length - COLLAPSE_AT))}
						</button>
					) : null}
				</div>
			)}

			{/* 附件轨：上传的普通文件（超过 4 个折叠成牌堆，展开沿竖直向上弧度展开） */}
			{uploads.length > 0 && (
				<ComposerFiles
					files={uploads}
					disabled={sendBusy}
					onRemove={handleRemoveUpload}
					onClear={handleClearUploads}
					onOpen={onPreviewFile ? (file) => onPreviewFile(file.path) : undefined}
				/>
			)}

			</div>}

			{/* 卡片（Iconsax .isx-composer：24px 圆角 + 聚焦高对比描边 + 底部流光短横条 + 运行中环绕虹彩流光轨道）—— 拖放由 document 级监听统一接管 */}
			<div className="isx-composer relative w-full" data-streaming={isStreaming ? "true" : undefined}>
				{topSlot}
				{/* 排队 / 插话消息：贴合输入卡顶部的一体式轻量状态条，避免独立悬空盒与多层套框 */}
				{(queuedCount > 0 || queueEditing) && (
					<div className="pw-queue" role="status" aria-live={queueEditing ? "off" : "polite"} data-testid="composer-queue">
						<div className="pw-queue-list">
							{queuedRows.map((row) => (
								<div key={row.key} className="pw-queue-row" title={row.text || t.outlineImagePrompt}>
									{queueEditing?.key === row.key ? <QueueMessageEditor initialText={queueEditing.text}
										stale={!queue.editTokens?.[queueEditing.kind].includes(queueEditing.revision)} onSave={saveQueueEdit} onCancel={closeQueueEdit} /> : <>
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
								onClick={() => void onClearQueue?.()}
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
				<div className="px-4 pt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5">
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
					<textarea
						ref={taRef}
						value={text}
						disabled={disabled || isBlocked || sendBusy}
						rows={1}
						placeholder={adopted ? (adopted.argumentHint ?? t.inputPlaceholder) : !disabled && isBlocked ? t.blockedComposer : t.inputPlaceholder}
						suppressHydrationWarning
						className={adopted && (text.includes("\n") || text.length > 36) ? "min-w-0 basis-full w-full resize-none" : "min-w-[140px] flex-1 resize-none"}
						style={{ fontSize: "var(--piweb-chat-font-size, var(--dsh-content-font-size))", lineHeight: 1.55 }}
						onChange={(e) => {
							const value = e.target.value;
							if (plusOpen) setPlusOpen(false);
							if (branchOpen) setBranchOpen(false);
							setText(value);
							setCommandCaret(e.target.selectionStart);
							setCmdDismissed(false);
							setCmdIdx(0);
							syncMention(value, e.target.selectionStart);
							autoSize();
						}}
						onSelect={(e) => {
							// 选中了一段文字时不弹：那时 Enter / Tab 应该照常工作
							const ta = e.target as HTMLTextAreaElement;
							const caret = ta.selectionStart === ta.selectionEnd ? ta.selectionStart : null;
							setCommandCaret(caret);
							if (slashCommandToken(ta.value, caret)?.start !== commandToken?.start) setCmdDismissed(false);
							syncMention(ta.value, caret);
						}}
						onPaste={(e) => {
							const files = Array.from(e.clipboardData.files);
							if (files.length) {
								e.preventDefault();
								pickFiles(e.clipboardData.files);
							}
						}}
						onKeyDown={(e) => {
							if (showPlusMenu && e.key === "Escape" && !e.nativeEvent.isComposing) {
								e.preventDefault();
								setPlusOpen(false);
								return;
							}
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
								e.preventDefault(); void stopAndRestore(); return;
							}
							if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
								e.preventDefault();
								// Ctrl / ⌘ + Enter：用设置之外的另一种方式发（只在运行中有区别）
								const alt = e.ctrlKey || e.metaKey;
								doSend(isStreaming && alt ? (otherBehavior(enterBehavior) === "steer" ? "steer" : "followUp") : undefined);
							}
						}}
					/>
				</div>

				{/* 模型控制条常驻输入框；左侧 ＋ 提供附件上传与快捷触发。 */}
				<div
					className="flex items-center gap-2"
					style={{
						paddingLeft: 8,
						paddingRight: 12,
						paddingBottom: 8,
						paddingTop: 4,
						height: 40,
						containerType: "inline-size",
					}}
				>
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
							</div>
						)}
					</div>
					<BranchSelector
						cwd={cwd}
						disabled={disabled}
						refreshKey={gitRefreshKey}
						open={branchOpen}
						onOpenChange={handleBranchOpenChange}
						onBranchChanged={onBranchChanged}
					/>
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

					{/* 上下文圆环 */}
					{contextVisible && (
						<ContextMeter
							percent={contextPercent}
							tokens={contextTokens}
							contextWindow={contextWindow}
							model={model}
							source={contextSource}
						/>
					)}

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
