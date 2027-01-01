/**
 * 客户端 / 服务端共享类型：Web 事件协议、轨迹账本、会话视图模型。
 * 服务端把 pi 的 AgentSessionEvent 翻译成这里的渲染级事件，浏览器只消费这些。
 */

// ---------- 会话元信息 ----------

export interface SessionSummary {
	/** 会话 JSONL 文件的绝对路径（Base64url 编码后作为 URL id） */
	path: string;
	name?: string;
	cwd: string;
	created: string;
	modified: string;
	messageCount: number;
	firstMessage: string;
}

// ---------- 轨迹账本 ----------

/**
 * custom：扩展注入的消息（pi 转成用户内容发给模型）；bash：用户用 `!` 跑的命令。
 * 两者都不是用户发言，不开新的一轮。
 */
export type TrajKind = "system" | "context" | "user" | "custom" | "bash" | "message" | "tool" | "compacted";

export interface TrajTokens {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

export interface TrajEntry {
	seq: number;
	kind: TrajKind;
	ts: number;
	/** 标题行（工具名 / 摘要等） */
	title?: string;
	/** 预览文本（markdown） */
	preview?: string;
	/** 完整内容（记录 inspector 展开） */
	detail?: string;
	thinking?: string;
	tokens?: TrajTokens;
	isError?: boolean;
	/** Historical shell output contained irreversible Unicode replacement characters. */
	encodingLoss?: boolean;
	toolName?: string;
	toolCallId?: string;
	/** 侧栏「最后一步」用的参数摘要：事件到达时从参数对象直接预计算，
	 * 避免轮询路径（activeStatus 每 3 秒）反复 JSON.parse 可能很大的 detail */
	argSummary?: string;
	timing?: { ttftMs?: number; decodeMs?: number; durationMs?: number };
	/** UI-derived turn number; omitted in the persisted event ledger. */
	turn?: number;
}

// ---------- 服务器 → 浏览器 事件 ----------

export interface WebModelReference {
	provider: string;
	id: string;
	name: string;
}

/** 消息在客户端渲染时的统一形状（pi AgentMessage 的投影） */
export interface WebMessage {
	/** Preview was shortened; full content is available in the session export. */
	truncated?: boolean;
	id?: string;
	/** 热会话流的稳定身份；持久 entry id 尚未生成时也可关联 start/delta/end 与快照。 */
	streamId?: string;
	/**
	 * summary：压缩状态行 / 分支摘要卡（pi 的 compactionSummary / branchSummary）。
	 * modelChange：模型切换成功后写入的时间线记录。
	 * custom：扩展注入、要求显示的消息（pi 的 CustomMessage，display: true）——模型看得到，界面也必须看得到。
	 * bashExecution：用户用 `!` 直接跑的命令（不是模型的工具调用）。
	 */
	role: "user" | "assistant" | "toolResult" | "custom" | "bashExecution" | "summary" | "modelChange" | "other";
	content: WebContent[];
	/** custom：扩展给这类消息起的类型名（pi 的 customType） */
	customType?: string;
	/** bashExecution：命令与输出；running = 还在跑（输出由 bash_output 增量补齐） */
	bash?: WebBashExecution;
	summaryKind?: "compaction" | "branch";
	summary?: string;
	automaticCompaction?: boolean;
	/** 压缩后模型仍能看到的第一条记录，用于计算上下文用量。 */
	firstKeptEntryId?: string;
	modelChange?: { from: WebModelReference; to: WebModelReference };
	/** summary(compaction)：压缩前的上下文估算 */
	tokensBefore?: number;
	timestamp?: number;
	/** assistant：生成结束的时刻（热会话由 message_end 打点；冷会话没有，回落到 timestamp） */
	endedAt?: number;
	/** SDK-recorded model generation time; excludes tool execution and time waiting for the user. */
	durationMs?: number;
	stopReason?: string;
	errorMessage?: string;
	/** assistant：模型/用量/思考级别等元信息 */
	usage?: TrajTokens & { cost?: { total?: number } };
	model?: string;
	provider?: string;
	thinkingLevel?: string;
}

export interface WebBashExecution {
	command: string;
	output: string;
	exitCode?: number;
	cancelled?: boolean;
	truncated?: boolean;
	/** `!!`：结果不进模型上下文 */
	excludeFromContext?: boolean;
	running?: boolean;
	/** 命令没能跑起来（找不到 shell 等）：output 里是错误信息，没有退出码 */
	failed?: boolean;
}

/**
 * 工具在执行中自己发起的调用（codemode 脚本、扩展的 ctx.executeTool）。模型没有为它们发 toolCall，
 * SDK 把记录挂在父调用的工具结果上（nestedCalls）；这里只留渲染要用的字段，不含输出。
 */
export interface WebNestedCall {
	id: string;
	name: string;
	/** 参数过大时 SDK 不记录，只有 argumentsBytes */
	args?: unknown;
	status: "ok" | "error" | "unfinished";
	error?: string;
	durationMs?: number;
}

export type WebContent =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string; url?: string; name?: string }
	| { type: "thinking"; thinking: string }
	| { type: "toolCall"; id: string; name: string; arguments: unknown }
	| { type: "toolResult"; toolCallId?: string; text: string; isError?: boolean; title?: string; encodingLoss?: boolean; patch?: string; nestedCalls?: WebNestedCall[] };

/** 扩展 setWidget 设的文字块：显示在输入框上方或下方 */
export interface WebExtensionWidget {
	lines: string[];
	placement: "aboveEditor" | "belowEditor";
}

export type WebEvent =
	| { type: "delta"; kind: "text" | "thinking"; contentIndex: number; delta: string; messageId?: string; ts: number }
	| { type: "message"; message: WebMessage; phase: "start" | "end"; ts: number }
	/**
	 * 模型正在生成的工具调用（参数还没出完）：让工具行在参数流出时就出现，而不是等整段参数生成完。
	 * args 是当前已解析出的部分参数，长字符串已截短；完整参数随 message end / tool 事件到达。
	 */
	| { type: "toolcall"; messageId?: string; contentIndex: number; id: string; name: string; args: unknown; ts: number }
	/** `!` 命令的输出增量，接在 messageId 对应的 bashExecution 消息后面 */
	| { type: "bash_output"; messageId: string; delta: string; ts: number }
	| {
			type: "tool";
			id: string;
			name: string;
			/** 嵌套调用：发起它的那次工具调用（见 WebNestedCall） */
			parentId?: string;
			/** 进度更新（running 且带 partialResult）不重发 args，接收方沿用 start 时的值 */
			args?: unknown;
			state: "running" | "done";
			partialResult?: string;
			result?: string;
			/** 嵌套调用的图片预览；顶层调用的图片走持久化消息与懒加载 URL。 */
			images?: Array<Extract<WebContent, { type: "image" }>>;
			isError?: boolean;
			encodingLoss?: boolean;
			/** edit/write 工具附带的 unified patch（pi 的 details.patch），前端渲染红绿 diff */
			patch?: string;
			ts: number;
	  }
	| { type: "status"; isStreaming: boolean; state: string; ts: number }
	| { type: "queue"; steering: string[]; followUp: string[]; revision?: string; editTokens?: WebQueue["editTokens"]; ts: number }
	| {
			type: "model";
			provider?: string;
			model?: string;
			/** 模型显示名；前端模型芯片优先用它，缺省时沿用同模型旧名或退回裸 id */
			name?: string;
			thinkingLevel?: string;
			/** 当前模型支持的档位；切模型后随之更新，否则前端菜单停留在旧模型的档位 */
			thinkingLevels?: string[];
			/** 虚拟模型实际路由到的物理模型；null = 没有（不是虚拟模型或还没回过话），省略 = 不变 */
			routedModel?: WebRoutedModel | null;
			ts: number;
	  }
	| {
			type: "usage";
			stats: WebStats | null;
			contextUsage: { tokens: number | null; contextWindow: number; percent: number | null } | null;
			ts: number;
	  }
	| {
			type: "compaction";
			phase: "start" | "end";
			reason?: string;
			errorMessage?: string;
			/** end 成功时带分隔卡；插到保留下来的第一条消息（beforeId / beforeStreamId）前，找不到就追加 */
			marker?: WebMessage;
			beforeId?: string;
			beforeStreamId?: string;
			ts: number;
	  }
	| { type: "traj"; entry: TrajEntry; ts: number }
	/** 终端 pi 在本会话正在跑时也写了它（entries 为累计条数）：只提醒，空闲后自动重载 */
	| { type: "external_write"; entries: number; ts: number }
	/** 发现终端写入后从磁盘重载：这条之后流会关闭，前端立刻重连拿新快照 */
	| { type: "external_reload"; entries: number; at: number; ts: number }
	| { type: "name"; name: string; ts: number }
	/** Visible PTY terminal activity triggered by Pi agent tools so the UI can surface/retain the terminal stream even when the drawer is closed. */
	| {
			type: "terminal_activity";
			terminalId: string;
			scopeKey: string;
			action: "opened" | "url_detected" | "waiting_input" | "exited";
			url?: string;
			ts: number;
	  }
	| { type: "tools"; active: string[]; all: string[]; ts: number }
	/** 上下文分项变了（会话启动、工具 / 资源重载、压缩之后）：替换快照里的 contextBreakdown */
	| { type: "context_breakdown"; breakdown: ContextBreakdown; ts: number }
	| {
			/** 资源（扩展/技能/模板/命令）重载后的新清单；前端据此刷新 / 菜单与设置面板 */
			type: "resources";
			skills: WebSnapshot["skills"];
			promptTemplates: WebSnapshot["promptTemplates"];
			extensionCommands: WebSnapshot["extensionCommands"];
			projectTrust: WebSnapshot["projectTrust"];
			resourceDiagnostics: WebSnapshot["resourceDiagnostics"];
			ts: number;
	  }
	| {
			/**
			 * 扩展请求界面交互（对应 pi RPC 模式的 extension_ui_request）：select/confirm/input/editor 需要浏览器应答。
			 * web 是 PiWeb 专有的 JSON UI：扩展送一棵树过来，浏览器用它自己的组件渲染（见 WebUiNode）。
			 * 其余（notify / setStatus / setWidget / setTitle / setEditorText / setWorkingMessage）只通知、不等应答。
			 */
			type: "extension_ui";
			id: string;
			method: "select" | "confirm" | "input" | "editor" | "web" | "notify" | "setStatus" | "setWidget" | "setTitle" | "setEditorText" | "setWorkingMessage";
			title?: string;
			message?: string;
			options?: string[];
			placeholder?: string;
			/** editor：编辑框的初始内容 */
			prefill?: string;
			/** web：要渲染的界面树；webText 是没适配扩展的纯文本兜底 */
			tree?: WebUiNode;
			webText?: string;
			notifyType?: "info" | "warning" | "error";
			statusKey?: string;
			statusText?: string;
			/** setWidget：widgetLines 省略 = 清除这个 key */
			widgetKey?: string;
			widgetLines?: string[];
			widgetPlacement?: "aboveEditor" | "belowEditor";
			/** setEditorText：要放进输入框的文字 */
			text?: string;
			timeout?: number;
			ts: number;
	  }
	| { type: "extension_ui_resolved"; id: string; ts: number }
	| { type: "interaction_unavailable"; method: string; reason: "headless"; ts: number }
	/**
	 * 扩展命令换了会话（ctx.newSession / ctx.fork / ctx.switchSession）：PiWeb 一个会话一份文件，
	 * 「换会话」就是让浏览器打开目标会话。
	 */
	| { type: "session_navigate"; sessionPath: string; reason: "new" | "resume" | "fork"; ts: number }
	/** 会话分支被换了（扩展调 ctx.navigateTree）：眼前的消息列表已过时，重连拿新快照 */
	| { type: "resync"; ts: number }
	| { type: "error"; message: string; ts: number }
	/** 自动重试:流程内通知,界面聚合成一条「重试 n/max」,不作为错误条目累积 */
	| { type: "retry"; attempt: number; maxAttempts: number; message: string; ts: number }
	/** 重试区间结束(SDK auto_retry_end):收掉「重试 n/max」那一行;真失败由后续 error 消息表达 */
	| { type: "retry_end"; attempt: number; ts: number }
	/** 项目生长：提交了一个 commit（pi 的一轮 / 用户两轮之间的修改 / 工作区基线） */
	| { type: "growth"; round: GrowthRound; ts: number }
	| { type: "growth_error"; message: string | null; ts: number };

/** 虚拟模型选择下，最近一次成功回复实际用的物理模型 */
export interface WebRoutedModel {
	provider: string;
	id: string;
	/** 实际生效的思考档位（路由可能按模型钳制） */
	thinkingLevel?: string;
}

export interface WebStats {
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	totalMessages: number;
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
	cost: number;
	llmMs: number;
	toolMs: number;
	ttftMs: number;
	ttftSteps: number;
	decodeMs: number;
	decodeTokens: number;
	/** 有持久化耗时的消息 / 工具数量；旧历史缺数据时显示覆盖范围。 */
	llmTimedSteps?: number;
	toolTimedCalls?: number;
	/** 生成速度实际测到的回复数，不代表整个历史。 */
	decodeSteps?: number;
}

// ---------- 项目生长（每轮一个 git commit） ----------

/** round = pi 的一轮；user = 用户在两轮之间自己的修改；baseline = 工作区第一个 commit（起点，不算一轮） */
export type GrowthRoundKind = "round" | "user" | "baseline";
export type GrowthRoundStatus = "done" | "aborted" | "error";

export interface GrowthChange {
	contentOmitted?: boolean;
	previousContentOmitted?: boolean;
	status: "A" | "M" | "D" | "R";
	/** 相对工作区的路径（"/" 分隔） */
	path: string;
	/** 重命名前的路径 */
	from?: string;
	add?: number;
	del?: number;
	binary?: boolean;
}

/**
 * refs/piweb/rounds/<key> 链上的一个 commit。元信息全部来自 commit 本身（标题 + Piweb-* trailers），
 * 变更清单与行数来自 git log --raw --numstat（相对上一个 commit）。
 */
export interface GrowthRound {
	roundNumber?: number;
	attribution?: "shared";
	concurrentSessions?: string[];
	commit: string;
	/** 上一个 commit；链上第一个 commit 为 null */
	parent: string | null;
	tree: string;
	/** 上一个 commit 的 tree（链上第一个 commit 为空树）：本轮改动 = git diff parentTree tree */
	parentTree: string;
	/** 提交时间（毫秒） */
	ts: number;
	kind: GrowthRoundKind;
	/** round：本轮提问首行；其余类型为空 */
	title: string;
	/** 所属会话的 JSONL 文件名（不含目录） */
	session: string;
	/** 本轮的用户消息 entryId（对话里的提问与这一轮互相跳转用） */
	promptIds: string[];
	status: GrowthRoundStatus;
	/** 相对上一个 commit 的变更（超过上限时截断，truncated=true） */
	changes: GrowthChange[];
	truncated?: boolean;
	/** 链上第一个 commit：没有上一版可比，不列变更 */
	initial?: boolean;
	stats: { added: number; modified: number; deleted: number; renamed: number; add: number; del: number };
}

export interface ContextResource {
	/** Human-readable producer path reported by Pi's resource loader. */
	path: string;
	/** Exact text appended to the model context. */
	content: string;
	/** Whether Pi discovered the file directly or an extension appended it. */
	source: "project" | "extension";
}

/**
 * 上下文占用的服务端估算分项（全部为字符/4 启发式，与 SDK estimateTokens 口径一致）。
 * 消息类分项（User/Agent Text/Thinking/Tool Call/Tool Output）由前端按消息统计，
 * 这里只放服务端才能拿到的部分。
 */
export interface ContextBreakdown {
	/** 当前投影中实际文本的字符数；不将估算 token 按比例分摊。 */
	characters?: { systemPrompt: number; systemTools: number; customTools: number; memory: number; skills: number; compacted: number };
	/** 当前有效上下文投影中 5 类消息的实时字符数（剔除错误/中止回复、跨模型思考、!! 命令与已删/已压缩消息） */
	messageCharacters?: { user: number; agentText: number; agentThinking: number; agentToolCall: number; toolOutput: number };
	/** SDK 内建 system prompt 正文（不含 memory/skills/tools 段）的估算 token */
	systemPrompt: number;
	/** 内建工具（SDK 自带 bash/read/edit 等）定义的估算 token */
	systemTools: number;
	/** 扩展注册的 custom 工具定义的估算 token */
	customTools: number;
	/** AGENTS.md 等注入文件（contextResources 的 project 部分） */
	memory: number;
	/** 系统提示里的 skills 段 */
	skills: number;
	/** 最新一次压缩的摘要正文 */
	compacted: number;
	/** auto-compact 预留（compaction.reserveTokens 设置值；未启用为 0） */
	autoCompactBuffer: number;
	/**
	 * 会话还没启动（只浏览历史不冷启动 agent）：systemPrompt / systemTools / customTools 拿不到、为 0，
	 * 其余几项照常统计。前端据此提示并提供「现在统计」（prepare 启动会话）。
	 */
	cold?: boolean;
}

/** SSE 连接建立时先发的完整快照 */
export interface WebSnapshot {
	history?: { total: number; omitted: number };
	seq: number;
	sessionPath: string;
	cwd: string;
	name: string;
	/** 兼容旧版 Web 客户端的上下文路径列表。 */
	contextFiles: string[];
	/** 注入的上下文资源（AGENTS.md 与扩展附加 prompt，来自 Pi 资源加载器）。 */
	contextResources: ContextResource[];
	/** 上下文占用的服务端估算分项（13 类分段里的非消息部分） */
	contextBreakdown?: ContextBreakdown;
	/** 斜杠命令数据源：技能 */
	skills: { name: string; description: string }[];
	/** 斜杠命令数据源：提示模板（~/.pi/agent/prompts、<cwd>/.pi/prompts 里的 .md） */
	promptTemplates: { name: string; description: string; argumentHint?: string }[];
	/** 斜杠命令数据源：扩展注册的命令（只有热会话才有） */
	extensionCommands: { name: string; description: string; source: string }[];
	/** 项目信任：目录含 .pi/extensions 等需要信任的资源时，pi 只在受信任时才加载它们 */
	projectTrust: { required: boolean; trusted: boolean; source: string };
	/** 资源诊断：扩展加载失败、技能/模板解析警告（来自 pi 资源加载器） */
	resourceDiagnostics: { kind: "extension" | "skill" | "prompt" | "command"; path?: string; message: string }[];
	messages: WebMessage[];
	/** 最近持久用户消息的索引；完整轮次保留在会话与 growth roundNumber 中。 */
	userTurns: { id: string; ts: number }[];
	growthError: string | null;
	model?: WebModelReference;
	/** 虚拟模型实际路由到的物理模型；缺省 = 不是虚拟模型 */
	routedModel?: WebRoutedModel | null;
	thinkingLevel?: string;
	thinkingLevels: string[];
	/** 当前待应答的扩展请求；快照是权威集合，不重放已答请求。 */
	extensionUiRequests?: Extract<WebEvent, { type: "extension_ui" }>[];
	/** 扩展通过 setStatus 设的页脚状态（key → 文本）；缺省按空处理（兼容旧服务端） */
	extensionStatuses?: Record<string, string>;
	/** 扩展通过 setWidget 设的文字块（key → 内容）；缺省按空处理（兼容旧服务端） */
	extensionWidgets?: Record<string, WebExtensionWidget>;
	/** 扩展通过 setTitle 设的窗口标题；缺省 = 用会话名（兼容旧服务端） */
	extensionTitle?: string;
	tools: { active: string[]; all: { name: string; description?: string }[] };
	stats: WebStats | null;
	contextUsage: { tokens: number | null; contextWindow: number; percent: number | null } | null;
	queue: WebQueue;
	trajectory: TrajEntry[];
	isStreaming: boolean;
	compactionStartedAt?: number;
	/** 这份会话刚因终端写入从磁盘重载过（at 为重载时间，前端据此只提示一次） */
	externalReload?: { entries: number; at: number };
}

// ---------- 技能（/api/skills） ----------

/**
 * pi 的作用域（SDK `SourceInfo.scope`）。user = 个人目录下、所有工作区都能用；project = 工作区自己的。
 * temporary 只有命令行 `-e` 才会产生，PiWeb 不走那条路 —— 保留是为了照抄 pi 的模型，界面上按需出现。
 */
export type SkillScope = "user" | "project" | "temporary";

/** pi 的来源（SDK `SourceInfo.origin`）。top-level = 目录发现或 settings 声明；package = 由 pi 包带入 */
export type SkillOrigin = "top-level" | "package";

/**
 * 技能的完整身份。作用域和来源是**两条正交的轴**：包里的技能既可能是个人级也可能是项目级，
 * 所以不能压成一个"全局 / 项目 / 扩展包"的三选一。
 */
export interface SkillView {
	name: string;
	description: string;
	filePath: string;
	disabled: boolean;
	scope: SkillScope;
	origin: SkillOrigin;
	/** 来源目录的可读形式：`.pi/skills`、`~/.agents/skills`，包则为包名 */
	sourceLabel: string;
	baseDir: string;
}

// ---------- 扩展网页 UI（JSON UI 桥） ----------

/**
 * 扩展"要画什么"的声明式描述。
 *
 * 扩展跑在服务端进程里，只能通过 SSE 送数据过来，所以不能直接给 HTML/React：
 * 它给的是一棵**白名单节点**的树，PiWeb 用自己的网页组件渲染。好处是三件事：
 *   1. 样式跟随网页主题（不是把终端画面贴进网页）；
 *   2. 扩展不需要打包前端、不依赖 React 版本；
 *   3. 服务端可以校验（节点类型、深度、长度），扩展拿不到任意 DOM 能力。
 */
export type WebUiTone = "default" | "muted" | "accent" | "success" | "warning" | "danger";

export interface WebUiListItem {
	label: string;
	description?: string;
	/** 点中后回传给扩展的标识（扩展在 custom() 的返回值里读它） */
	action?: string;
	disabled?: boolean;
}

export interface WebUiFormChoice {
	value: string;
	label: string;
	description?: string;
	recommended?: boolean;
}

export interface WebUiFormField {
	kind: "input" | "textarea" | "select" | "radio" | "multiselect" | "confirm";
	name: string;
	label: string;
	placeholder?: string;
	value?: string | string[];
	options?: string[];
	choices?: WebUiFormChoice[];
	allowOther?: boolean;
}

export type WebUiNode =
	| { type: "box"; direction?: "row" | "column"; gap?: number; children: WebUiNode[] }
	| { type: "text"; text: string; tone?: WebUiTone; mono?: boolean }
	| { type: "list"; items: WebUiListItem[]; selected?: number }
	| { type: "table"; columns: string[]; rows: string[][] }
	| { type: "progress"; value: number; label?: string }
	| { type: "code"; text: string; language?: string }
	| { type: "form"; fields: WebUiFormField[]; submitLabel?: string };

/** 扩展在网页 UI 上收到的交互结果 */
export interface WebUiResult {
	/** list 点中的项 */
	action?: string;
	/** form 提交 */
	name?: string;
	values?: Record<string, string | boolean | string[]>;
}

// ---------- 浏览器 → 服务器 命令 ----------

export interface WebQueue {
	steering: string[];
	followUp: string[];
	/** Optimistic edit token for the current SDK queue, not a message/body copy. */
	revision?: string;
	/** Per-message edit tokens stay valid when unrelated pending messages enter/leave the queue. */
	editTokens?: { steering: string[]; followUp: string[] };
}
export interface QueueEditRequest {
	kind: "steering" | "followUp";
	index: number;
	revision: string;
	text: string;
}

export interface ImageAttachment {
	type: "image";
	name?: string;
	data: string;
	mimeType: string;
}

export interface AgentCommand {
	cmd:
		| "prepare"
		| "prompt"
		| "steer"
		| "followUp"
		| "abort"
		| "bash"
		| "abortBash"
		| "compact"
		| "setModel"
		| "setThinkingLevel"
		| "rename"
		| "fork"
		| "cycleModel"
		| "navigate"
		| "setLabel"
		| "editAndResend"
		| "clearQueue"
		| "editQueue"
		| "sendQueueNow"
		| "extensionUiResponse"
		| "reload";
	text?: string;
	queueKind?: QueueEditRequest["kind"];
	queueIndex?: number;
	queueRevision?: string;
	images?: ImageAttachment[];
	/** bash：要执行的命令（`!!` 前缀由前端去掉并置 excludeFromContext） */
	command?: string;
	excludeFromContext?: boolean;
	instructions?: string;
	provider?: string;
	modelId?: string;
	/** setModel：新会话页选的模型，思考档位按新会话的规则定（不沿用会话原来的档位） */
	fresh?: boolean;
	level?: string;
	entryId?: string;
	behavior?: "steer" | "followUp";
	direction?: "forward" | "backward";
	/** extensionUiResponse：对应 extension_ui 事件的 id 与应答 */
	requestId?: string;
	value?: string;
	confirmed?: boolean;
	cancelled?: boolean;
}

export interface GitDiffOpenTarget {
	path: string;
	from?: string;
	mode: "worktree" | "staged" | "untracked" | "commit";
	hash?: string;
	label?: string;
}
