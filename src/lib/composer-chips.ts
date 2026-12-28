/**
 * 输入框「伪内联胶囊」的纯解析逻辑（零 React 依赖，便于单测）。
 *
 * 输入正文 + 上下文（工作区已知路径、是否 Git 仓库、可用命令、被用户转为纯文本的区间），
 * 输出按 from 升序、互不重叠的 token 列表：
 * - link：https?://、裸 github.com/...、www....
 * - gh-ref：owner/repo#123（Git 仓库外也识别）与 #123（仅 Git 仓库内识别）
 * - mention-file / mention-folder / mention-image：@路径（含 :行号 后缀）
 * - skill：commands 中 kind=skill 的 /名称
 * - command：行首 /command（builtin / template / extension）
 *
 * 保护区间内一律不识别胶囊：``` 代码围栏、行内 `code`、$数学$ / $$数学$$、邮箱地址；
 * URL 内部的 #123 由「链接优先 + 不重叠」自然屏蔽。
 */

export interface TextRange {
	from: number;
	to: number;
}

export interface PlainRange extends TextRange {
	/** 原始文本快照（便于校验区间是否仍有效） */
	text?: string;
}

export type ComposerSelection = { start: number; end: number; focused: boolean };

export interface ComposerCommandInfo {
	name: string;
	kind: "builtin" | "skill" | "template" | "extension" | string;
}

export interface LinkToken {
	kind: "link";
	from: number;
	to: number;
	text: string;
	/** 规范化后的可打开地址（裸域名补 https://） */
	url: string;
	/** hostname[:port] */
	host: string;
	isGitHub: boolean;
	isLocal: boolean;
	/** pathname + search */
	path: string;
	github?: {
		owner: string;
		repo: string;
		number?: number;
		refType?: "pull" | "issues";
	};
	bare?: boolean;
}

export interface GitHubRefToken {
	kind: "gh-ref";
	from: number;
	to: number;
	text: string;
	number: number;
	owner?: string;
	repo?: string;
}

export interface MentionToken {
	kind: "mention-file" | "mention-folder" | "mention-image";
	from: number;
	to: number;
	text: string;
	/** 去掉行号后缀的路径；目录保留尾斜杠 */
	path: string;
	/** 路径最后一段（目录不带斜杠） */
	name: string;
	dir: boolean;
	/** :41 或 :41-44 中的后半段 */
	lineRange?: string;
	quoted?: boolean;
}

export interface SkillToken {
	kind: "skill";
	from: number;
	to: number;
	text: string;
	name: string;
}

export interface CommandToken {
	kind: "command";
	from: number;
	to: number;
	text: string;
	name: string;
	commandKind?: string;
}

export type ComposerToken = LinkToken | GitHubRefToken | MentionToken | SkillToken | CommandToken;

export interface ComposerTokenContext {
	/** 工作区已知路径集合：文件为相对路径，目录带尾斜杠 */
	knownPaths?: ReadonlySet<string>;
	/** 当前工作区是否 Git 仓库（true 才识别裸 #123） */
	isGitRepo?: boolean;
	commands?: readonly ComposerCommandInfo[];
	/** 被用户转为纯文本的区间，不再转胶囊 */
	plainRanges?: readonly PlainRange[];
}

export type ProtectedRangeKind = "fenced" | "code" | "math" | "email";

export interface ProtectedRange extends TextRange {
	kind: ProtectedRangeKind;
}

const FENCED_RE = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE_RE = /`[^`\n]*`/g;
const MATH_BLOCK_RE = /\$\$[\s\S]*?\$\$/g;
const MATH_INLINE_RE = /\$[^$\n]+\$/g;
/** 线性扫描邮箱区间：避免长连续字母数字文本上正则回溯退化（O(n^2)） */
function emailRanges(text: string): ProtectedRange[] {
	const out: ProtectedRange[] = [];
	const isLocal = (ch: string) => /[A-Za-z0-9._%+-]/.test(ch);
	const isDomain = (ch: string) => /[A-Za-z0-9.-]/.test(ch);
	let at = text.indexOf("@");
	while (at !== -1) {
		let start = at;
		while (start > 0 && isLocal(text[start - 1]!)) start -= 1;
		let end = at + 1;
		while (end < text.length && isDomain(text[end]!)) end += 1;
		while (end > at + 1 && text[end - 1] === ".") end -= 1;
		const local = text.slice(start, at);
		const domain = text.slice(at + 1, end);
		if (local && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(domain)) out.push({ from: start, to: end, kind: "email" });
		at = text.indexOf("@", at + 1);
	}
	return out;
}
/** 不需要识别胶囊的保护区间（markdown 行内代码 / 代码围栏 / 数学公式 / 邮箱） */
export function protectedRanges(text: string): ProtectedRange[] {
	const out: ProtectedRange[] = [];
	const seen = new Set<string>();
	const push = (from: number, to: number, kind: ProtectedRangeKind) => {
		if (to <= from) return;
		const key = `${from}:${to}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push({ from, to, kind });
	};
	for (const m of text.matchAll(FENCED_RE)) {
		const from = m.index ?? 0;
		push(from, from + m[0].length, "fenced");
	}
	for (const m of text.matchAll(INLINE_CODE_RE)) {
		const from = m.index ?? 0;
		push(from, from + m[0].length, "code");
	}
	for (const m of text.matchAll(MATH_BLOCK_RE)) {
		const from = m.index ?? 0;
		push(from, from + m[0].length, "math");
	}
	for (const m of text.matchAll(MATH_INLINE_RE)) {
		const from = m.index ?? 0;
		if (from > 0 && text[from - 1] === "\\") continue;
		if (from > 0 && text[from - 1] === "$") continue;
		push(from, from + m[0].length, "math");
	}
	for (const range of emailRanges(text)) push(range.from, range.to, "email");
	return out;
}

/** 光标是否在代码围栏内（粘贴链接时据此跳过链接胶囊转换） */
export function isInsideFencedCode(text: string, index: number): boolean {
	return protectedRanges(text).some((r) => r.kind === "fenced" && index >= r.from && index <= r.to);
}

const TRAILING_PUNCT = new Set([",", ".", ";", ":", "!", "?", "，", "。", "！", "？", "；", "：", "、", "…"]);

/** 去掉链接尾部的句读标点与未闭合括号（未闭合的右括号才剔除） */
export function trimLink(raw: string): string {
	let end = raw.length;
	while (end > 0) {
		const ch = raw[end - 1]!;
		if (TRAILING_PUNCT.has(ch) || ch === "'" || ch === '"') {
			end -= 1;
			continue;
		}
		if (ch === ")" || ch === "]" || ch === "}") {
			const open = ch === ")" ? "(" : ch === "]" ? "[" : "{";
			const body = raw.slice(0, end);
			const opens = body.split(open).length - 1;
			const closes = body.split(ch).length - 1;
			if (closes > opens) {
				end -= 1;
				continue;
			}
		}
		break;
	}
	return raw.slice(0, end);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "::1"]);

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** 解析单条链接文本（不做保护区间判断） */
export function parseLinkToken(raw: string, from: number): LinkToken | null {
	if (!raw || /\s/.test(raw)) return null;
	const bare = !/^https?:\/\//i.test(raw);
	const url = bare ? `https://${raw}` : raw;
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
	const hostname = parsed.hostname.toLowerCase();
	if (!hostname) return null;
	const host = hostname + (parsed.port ? `:${parsed.port}` : "");
	const isGitHub = hostname === "github.com" || hostname === "www.github.com";
	let github: LinkToken["github"];
	if (isGitHub) {
		const segments = parsed.pathname.split("/").filter(Boolean).map(safeDecode);
		const owner = segments[0];
		const repoRaw = segments[1];
		if (owner && repoRaw) {
			const repo = repoRaw.replace(/\.git$/i, "");
			const third = segments[2];
			let number: number | undefined;
			let refType: "pull" | "issues" | undefined;
			if ((third === "pull" || third === "issues") && segments[3] && /^\d+$/.test(segments[3])) {
				refType = third;
				number = Number(segments[3]);
			}
			github = { owner, repo, number, refType };
		}
	}
	return {
		kind: "link",
		from,
		to: from + raw.length,
		text: raw,
		url,
		host,
		isGitHub,
		isLocal: LOCAL_HOSTS.has(hostname),
		path: `${parsed.pathname}${parsed.search}`,
		github,
		bare,
	};
}

/**
 * 剪贴板文本是否「恰好是一条 URL」：是则返回解析结果，否则 null。
 * 用于粘贴时自动转链接胶囊；带空白或尾随标点的不算。
 */
export function parseClipboardUrl(value: string): LinkToken | null {
	const trimmed = value.trim();
	if (!trimmed || /\s/.test(trimmed)) return null;
	if (!/^(?:https?:\/\/|github\.com\/|www\.[A-Za-z0-9-]+\.)/i.test(trimmed)) return null;
	if (trimLink(trimmed) !== trimmed) return null;
	return parseLinkToken(trimmed, 0);
}

function decodeHtmlEntities(value: string): string {
	return value
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&#x27;/gi, "'");
}

/**
 * 从剪贴板 (plain, html) 里提取「唯一链接」：
 * - 纯文本本身是一条 URL → 原样返回；
 * - 否则若 html 只有一个 <a href> 且其文字等于纯文本（或纯文本为空）→ 返回 href。
 */
export function extractLinkFromClipboard(plain: string, html: string): string | null {
	const text = plain.trim();
	if (parseClipboardUrl(text)) return text;
	if (!html) return null;
	const match = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(html);
	if (!match) return null;
	const href = decodeHtmlEntities(match[1] ?? "").trim();
	if (!parseClipboardUrl(href)) return null;
	const outsideText = html.replace(/<a\b[\s\S]*?<\/a>/gi, "").replace(/<[^>]*>/g, "").trim();
	if (outsideText) return null;
	const anchorText = decodeHtmlEntities((match[2] ?? "").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
	if (text && text.replace(/\s+/g, " ").toLowerCase() !== anchorText.toLowerCase()) return null;
	return href;
}

/** 把过长的 URL 路径折叠成 `/…/尾段`，总长不超过 maxLength */
export function shortenUrlPath(path: string, maxLength: number): string {
	if (path.length <= maxLength) return path;
	if (maxLength <= 3) return path.slice(0, Math.max(0, maxLength));
	const segments = path.replace(/^\/+/, "").split("/").filter(Boolean);
	if (!segments.length) return path.slice(0, maxLength);
	const tail = segments[segments.length - 1]!;
	if (3 + tail.length > maxLength) return `/…${tail.slice(-Math.max(1, maxLength - 2))}`;
	const chosen: string[] = [tail];
	for (let i = segments.length - 2; i >= 0; i -= 1) {
		const next = [segments[i]!, ...chosen].join("/");
		if (3 + next.length > maxLength) break;
		chosen.unshift(segments[i]!);
	}
	return `/…/${chosen.join("/")}`;
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const IMAGE_PATH_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
/** 链接字符：除空白/引号尖括号外，遇到中文句读或汉字即止（避免把紧邻的中文正文吞进 URL） */
const LINK_CHARS = "[^\\s<>\"'`，。！？；：、（）【】《》「」“”‘’\\u3400-\\u9fff]";
const LINK_RE = new RegExp(
	`https?:\\/\\/${LINK_CHARS}+|github\\.com\\/${LINK_CHARS}+|www\\.[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+(?:\\/${LINK_CHARS}*)?`,
	"gi",
);
const MENTION_RE = /@(?:"([^"\n]+)"|([^\s@"'`]+))/g;

function qualifiedAliases(command: ComposerCommandInfo): string[] {
	if (command.kind === "template" || command.kind === "extension") return [`${command.kind}:${command.name}`, command.name];
	return [command.name];
}

/**
 * 解析正文里的全部胶囊区间。结果按 from 升序且互不重叠；链接优先于 GitHub 引用，
 * 任何 token 都不会落在保护区间或 plainRanges 内。
 */
export function findComposerTokens(text: string, context: ComposerTokenContext = {}): ComposerToken[] {
	if (!text) return [];
	const guarded = protectedRanges(text);
	const plainRanges = context.plainRanges ?? [];
	const isBlocked = (from: number, to: number) => guarded.some((r) => from < r.to && to > r.from);
	const isPlain = (from: number, to: number) => plainRanges.some((r) => from < r.to && to > r.from);
	const candidates: Array<{ priority: number; token: ComposerToken }> = [];
	const add = (priority: number, token: ComposerToken) => {
		if (token.to <= token.from) return;
		if (isBlocked(token.from, token.to) || isPlain(token.from, token.to)) return;
		candidates.push({ priority, token });
	};

	// 1. 链接
	for (const match of text.matchAll(LINK_RE)) {
		const start = match.index ?? 0;
		if (start > 0 && /[A-Za-z0-9@/._-]/.test(text[start - 1]!)) continue;
		const trimmed = trimLink(match[0]);
		if (trimmed.length < 4) continue;
		const token = parseLinkToken(trimmed, start);
		if (token) add(0, token);
	}

	// 2. GitHub 短引用：围绕每个 '#' 线性扫描（owner/repo#123 语法明确，任何状态都识别；裸 #123 只在 Git 仓库内识别）
	for (let hash = text.indexOf("#"); hash !== -1; hash = text.indexOf("#", hash + 1)) {
		let digitEnd = hash + 1;
		while (digitEnd < text.length && text[digitEnd]! >= "0" && text[digitEnd]! <= "9") digitEnd += 1;
		if (digitEnd === hash + 1) continue;
		const nextChar = text[digitEnd];
		if (nextChar !== undefined && /[A-Za-z0-9_-]/.test(nextChar)) continue;
		const numberText = text.slice(hash + 1, digitEnd);
		// owner/repo#N
		let explicit: ComposerToken | null = null;
		if (hash >= 3) {
			let repoStart = hash;
			while (repoStart > 0 && /[A-Za-z0-9_.-]/.test(text[repoStart - 1]!)) repoStart -= 1;
			const repo = text.slice(repoStart, hash);
			if (repo && repoStart >= 2 && text[repoStart - 1] === "/") {
				const slash = repoStart - 1;
				let ownerStart = slash;
				while (ownerStart > 0 && /[A-Za-z0-9_.-]/.test(text[ownerStart - 1]!)) ownerStart -= 1;
				const owner = text.slice(ownerStart, slash);
				const beforeOwner = ownerStart > 0 ? text[ownerStart - 1]! : "";
				if (owner && /^[A-Za-z0-9]/.test(owner) && !(beforeOwner && /[A-Za-z0-9_./\\-]/.test(beforeOwner))) {
					const body = text.slice(ownerStart, digitEnd);
					explicit = { kind: "gh-ref", from: ownerStart, to: digitEnd, text: body, owner, repo, number: Number(numberText) };
				}
			}
		}
		if (explicit) {
			add(1, explicit);
			continue;
		}
		if (context.isGitRepo !== true) continue;
		const body = text.slice(hash, digitEnd);
		// 纯 6 位数字色值（#123456）不当引用
		if (body.length === 7 && numberText.length === 6) continue;
		const prevChar = hash > 0 ? text[hash - 1]! : "";
		if (prevChar && /[A-Za-z0-9/`#&]/.test(prevChar)) continue;
		add(1, { kind: "gh-ref", from: hash, to: digitEnd, text: body, number: Number(numberText) });
	}

	// 3. @文件 / @文件夹（也支持 @"含空格 路径" 与 :41-44 行号后缀）
	for (const match of text.matchAll(MENTION_RE)) {
		const start = match.index ?? 0;
		if (start > 0 && /[A-Za-z0-9._%+-]/.test(text[start - 1]!)) continue;
		const quoted = match[1] !== undefined;
		let end = start + match[0].length;
		let spanEnd = end;
		let lineRange: string | undefined;
		if (quoted) {
			// 路径 = 引号内原样
		} else {
			let changed = true;
			while (changed && end > start + 1) {
				changed = false;
				const ch = text[end - 1]!;
				if (ch === ")" || ch === "]" || ch === "}") {
					const open = ch === ")" ? "(" : ch === "]" ? "[" : "{";
					const body = text.slice(start + 1, end);
					if (body.split(open).length > body.split(ch).length) break;
					end -= 1;
					changed = true;
				} else if (/[，。！？、；;,.:!?]/.test(ch)) {
					end -= 1;
					changed = true;
				}
			}
			spanEnd = end;
			const body = text.slice(start + 1, end);
			const lineMatch = /^(.*\S):(\d+(?:-\d+)?)$/.exec(body);
			if (lineMatch) {
				lineRange = lineMatch[2]!;
				end = start + 1 + lineMatch[1]!.length;
			}
		}
		const pathStart = start + (quoted ? 2 : 1);
		const pathEnd = quoted ? end - 1 : end;
		const path = text.slice(pathStart, pathEnd);
		if (!path) continue;
		const normalizedPath = path.replace(/\\/g, "/");
		const dirSyntax = normalizedPath.endsWith("/");
		const dirKey = normalizedPath.replace(/\/+$/, "");
		if (!dirKey) continue;
		const known = context.knownPaths;
		let isFolder = dirSyntax;
		let exists = false;
		if (known) {
			if (known.has(normalizedPath)) exists = true;
			if (known.has(`${dirKey}/`)) {
				exists = true;
				isFolder = true;
			}
		}
		const looksLikePath = /[\\/]/.test(normalizedPath) || /\.[A-Za-z0-9]{1,10}$/.test(normalizedPath);
		if (!exists && !looksLikePath) continue;
		const segments = dirKey.split("/").filter(Boolean);
		const name = segments[segments.length - 1] ?? dirKey;
		const kind: MentionToken["kind"] = isFolder ? "mention-folder" : IMAGE_PATH_RE.test(normalizedPath) ? "mention-image" : "mention-file";
		add(2, {
			kind,
			from: start,
			to: spanEnd,
			text: text.slice(start, spanEnd),
			path: isFolder ? `${dirKey}/` : normalizedPath,
			name,
			dir: isFolder,
			...(lineRange ? { lineRange } : {}),
			...(quoted ? { quoted: true } : {}),
		});
	}

	// 4. 命令与技能（行首命令 / 任意位置技能）
	const commands = context.commands ?? [];
	if (commands.length) {
		const byAlias = new Map<string, { name: string; skill: boolean; commandKind: string }>();
		for (const command of commands) {
			for (const alias of qualifiedAliases(command)) {
				const key = alias.toLowerCase();
				if (!key || byAlias.has(key)) continue;
				byAlias.set(key, { name: command.name, skill: command.kind === "skill", commandKind: command.kind });
			}
		}
		const aliases = [...byAlias.keys()].sort((a, b) => b.length - a.length);
		if (aliases.length) {
			const cmdRe = new RegExp(`\\/(${aliases.map(escapeRegex).join("|")})(?![A-Za-z0-9_:-])`, "gi");
			for (const match of text.matchAll(cmdRe)) {
				const from = match.index ?? 0;
				const info = byAlias.get((match[1] ?? "").toLowerCase());
				if (!info) continue;
				const to = from + match[0].length;
				if (from > 0) {
					const prev = text[from - 1]!;
					if (prev === "/") continue;
					if (info.skill) {
						if (!/\s/.test(prev)) continue;
					} else {
						// 行首（或换行后、可选行首空白）
						let p = from - 1;
						while (p >= 0 && (text[p] === " " || text[p] === "\t")) p -= 1;
						if (p >= 0 && text[p] !== "\n") continue;
					}
				}
				const body = text.slice(from, to);
				if (info.skill) add(3, { kind: "skill", from, to, text: body, name: info.name });
				else add(3, { kind: "command", from, to, text: body, name: info.name, commandKind: info.commandKind });
			}
		}
	}

	candidates.sort((a, b) => a.priority - b.priority || a.token.from - b.token.from || (b.token.to - b.token.from) - (a.token.to - a.token.from));
	const accepted: ComposerToken[] = [];
	for (const { token } of candidates) {
		if (accepted.some((t) => token.from < t.to && token.to > t.from)) continue;
		accepted.push(token);
	}
	return accepted.sort((a, b) => a.from - b.from);
}

/**
 * 编辑态下需要「按原文等宽渲染」（不折叠为胶囊）的 token.from 集合。
 *
 * 折叠胶囊的宽度与原文不同：只要光标所在行或它之前的行有胶囊被折叠，textarea 内部
 * 的光标 / 选区坐标就会和镜像层视觉错位。规则：
 * - 未聚焦：没有光标，全部折叠成胶囊；
 * - 有选区（start !== end）：全部按原文渲染（由调用方切回原生 textarea 显示选区）；
 * - 光标折叠：光标所在逻辑行（到下一个换行符为止）及之前的所有 token 都按原文渲染，
 *   保证从首行到光标行的折行、光标 x/y 与 textarea 完全一致；只有更靠后逻辑行的 token 才折叠。
 */
export function expandedTokenStarts(
	text: string,
	tokens: readonly TextRange[],
	selection: ComposerSelection,
): Set<number> {
	const expanded = new Set<number>();
	if (!selection.focused) return expanded;
	if (selection.start !== selection.end) {
		for (const token of tokens) expanded.add(token.from);
		return expanded;
	}
	const caret = Math.max(0, Math.min(selection.start, text.length));
	const newline = text.indexOf("\n", caret);
	const lineEnd = newline === -1 ? text.length : newline;
	for (const token of tokens) {
		if (token.from <= lineEnd) expanded.add(token.from);
	}
	return expanded;
}

/** 只保留与当前正文完全对得上的 plainRanges（切会话 / 外部替换草稿后自动丢弃过期区间） */
export function cleanPlainRanges(ranges: readonly PlainRange[], text: string): PlainRange[] {
	return ranges.filter(
		(range) => range.from >= 0 && range.to <= text.length && range.from < range.to && text.slice(range.from, range.to) === range.text,
	);
}

interface TextDiff {
	prefix: number;
	oldEditEnd: number;
	delta: number;
}

function diffText(prevText: string, nextText: string): TextDiff {
	let prefix = 0;
	const minLength = Math.min(prevText.length, nextText.length);
	while (prefix < minLength && prevText[prefix] === nextText[prefix]) prefix += 1;
	let suffix = 0;
	const maxSuffix = Math.min(prevText.length - prefix, nextText.length - prefix);
	while (suffix < maxSuffix && prevText[prevText.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]) suffix += 1;
	return { prefix, oldEditEnd: prevText.length - suffix, delta: nextText.length - prevText.length };
}

/**
 * 文本编辑后平移普通区间：改动区之前的不变、之后（或纯插入点之后）的按位移移动，
 * 与改动区重叠（真正改了区间本身）的丢弃。
 */
export function rebaseRanges<T extends TextRange>(ranges: readonly T[], prevText: string, nextText: string): T[] {
	if (prevText === nextText) return ranges.map((range) => ({ ...range }));
	const { prefix, oldEditEnd, delta } = diffText(prevText, nextText);
	const out: T[] = [];
	for (const range of ranges) {
		if (range.to <= prefix) out.push({ ...range });
		else if (range.from >= oldEditEnd) out.push({ ...range, from: range.from + delta, to: range.to + delta });
	}
	return out;
}

/**
 * 文本编辑后平移 plainRanges（用户明确要求「按纯文本」的区间）：
 * 与 rebaseRanges 不同，改动发生在区间内部时保留并扩展区间（删除则收缩，删空才丢弃），
 * 避免用户编辑已粘贴为纯文本的 URL 后它又变回链接胶囊。
 */
export function rebasePlainRanges(ranges: readonly PlainRange[], prevText: string, nextText: string): PlainRange[] {
	if (prevText === nextText) return ranges.map((range) => ({ ...range }));
	const { prefix, oldEditEnd, delta } = diffText(prevText, nextText);
	const out: PlainRange[] = [];
	for (const range of ranges) {
		if (range.to <= prefix) {
			out.push({ ...range });
		} else if (range.from >= oldEditEnd) {
			out.push({ ...range, from: range.from + delta, to: range.to + delta });
		} else {
			const from = Math.min(range.from, prefix);
			const to = Math.max(from, range.to + delta);
			if (to > from) out.push({ ...range, from, to, text: nextText.slice(from, to) });
		}
	}
	return out;
}
