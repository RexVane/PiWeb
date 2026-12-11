/**
 * Markdown LaTeX 预处理：
 * 1. 在代码块与行内代码之外，把常见 TeX 定界符 `\(...\)` 与 `\[...\]` 转为 remark-math 可识别的格式；
 * 2. 按 Pandoc 规则保护单 `$` 货币写法（如 `$100 and $200`），避免误判为公式。
 */

const FENCE_OPEN_RE = /^[ \t]*(?:>[ \t]?)*(`{3,}|~{3,})([^\r\n]*)$/;
const MATH_HINT_RE = /[=^_+*\\/<>|{}]|\\[a-zA-Z]+/;

function countCharRun(text: string, start: number, ch: string): number {
	let idx = start;
	while (idx < text.length && text[idx] === ch) idx++;
	return idx - start;
}

function isParagraphBreakAt(text: string, index: number): boolean {
	if (text[index] !== "\r" && text[index] !== "\n") return false;
	const slice = text.slice(index);
	return /^\r?\n[ \t]*\r?\n/.test(slice);
}

/** 从开反引号起查找同长度闭合反引号；未闭合返回 -1。 */
function findCodeSpanClose(text: string, openIdx: number, ticks: number): number {
	let j = openIdx + ticks;
	while (j < text.length) {
		if (isParagraphBreakAt(text, j)) return -1;
		if (text[j] === "`") {
			const run = countCharRun(text, j, "`");
			if (run === ticks) return j;
			j += run;
			continue;
		}
		j++;
	}
	return -1;
}

function findEscapedClose(text: string, from: number, closeChar: ")" | "]"): number {
	let j = from;
	while (j < text.length) {
		if (isParagraphBreakAt(text, j)) return -1;
		if (text[j] === "`") {
			const ticks = countCharRun(text, j, "`");
			const close = findCodeSpanClose(text, j, ticks);
			j = close !== -1 ? close + ticks : j + ticks;
			continue;
		}
		if (text[j] === "\\" && j + 1 < text.length) {
			if (text[j + 1] === closeChar) return j;
			j += 2;
			continue;
		}
		j++;
	}
	return -1;
}

function findClosingDollarRun(text: string, from: number, count: number): number {
	let j = from;
	while (j < text.length) {
		if (count === 1 && isParagraphBreakAt(text, j)) return -1;
		if (text[j] === "`") {
			const ticks = countCharRun(text, j, "`");
			const close = findCodeSpanClose(text, j, ticks);
			if (close !== -1) {
				j = close + ticks;
				continue;
			}
			j += ticks;
			continue;
		}
		if (text[j] === "\\" && j + 1 < text.length) {
			j += 2;
			continue;
		}
		if (text[j] === "$") {
			const run = countCharRun(text, j, "$");
			if (run === count) return j;
			j += run;
			continue;
		}
		j++;
	}
	return -1;
}

function isBlankOrQuoteOnly(line: string, quotePrefix: string): boolean {
	if (line.trim() === "") return true;
	if (!quotePrefix) return false;
	const marker = quotePrefix.trimEnd();
	return line.trim() === marker || line.startsWith(quotePrefix) && line.slice(quotePrefix.length).trim() === "";
}

function formatDisplayBody(rawInner: string, contPrefix: string, quotePrefix: string): string {
	const lines = rawInner.replace(/\r\n/g, "\n").split("\n");
	while (lines.length > 0 && isBlankOrQuoteOnly(lines[0]!, quotePrefix)) {
		lines.shift();
	}
	while (lines.length > 0 && isBlankOrQuoteOnly(lines[lines.length - 1]!, quotePrefix)) {
		lines.pop();
	}
	return lines
		.map((line) => {
			if (quotePrefix) {
				if (isBlankOrQuoteOnly(line, quotePrefix)) {
					return line.trim() === "" ? quotePrefix.trimEnd() : line;
				}
				return line.startsWith(quotePrefix) || /^[ \t]*(?:>[ \t]?)+/.test(line) ? line : `${contPrefix}${line}`;
			}
			if (contPrefix && line.length > 0 && !line.startsWith(contPrefix)) {
				return `${contPrefix}${line}`;
			}
			return line;
		})
		.join("\n");
}

function emitDisplayMathBlock(
	out: string,
	text: string,
	openIdx: number,
	closeEndIdx: number,
	rawInner: string,
	requireHintIfInline: boolean,
): { chunk: string; nextIndex: number } | null {
	const trimmed = rawInner.trim();
	if (!trimmed) return null;

	const lineStart = text.lastIndexOf("\n", openIdx - 1) + 1;
	const before = text.slice(lineStart, openIdx);
	const quotePrefix = /^[ \t]*(?:>[ \t]?)+/.exec(before)?.[0] ?? "";
	const nextNl = text.indexOf("\n", closeEndIdx);
	const after = nextNl === -1 ? text.slice(closeEndIdx) : text.slice(closeEndIdx, nextNl);
	const standalone = before.slice(quotePrefix.length).trim() === "" && after.trim() === "";
	const multiline = /\r?\n/.test(rawInner);

	if (!standalone && !multiline && !(requireHintIfInline && MATH_HINT_RE.test(trimmed))) {
		return null;
	}

	const contPrefix = standalone ? before.replace(/\r$/, "") : quotePrefix;
	const needLeadingNewline = out.length > 0 && !out.endsWith("\n") && !standalone;
	const body = formatDisplayBody(rawInner, contPrefix, quotePrefix);
	const needTrailingNewline = closeEndIdx < text.length && after.trim() !== "";
	let nextIndex = closeEndIdx;
	if (needTrailingNewline) {
		while (nextIndex < text.length && (text[nextIndex] === " " || text[nextIndex] === "\t")) {
			nextIndex++;
		}
	}

	const chunk = `${needLeadingNewline ? `\n${contPrefix}` : ""}$$\n${body}\n${contPrefix}$$${needTrailingNewline ? `\n${quotePrefix}` : ""}`;
	return { chunk, nextIndex };
}

function transformProseMath(text: string): string {
	let out = "";
	let i = 0;

	while (i < text.length) {
		const ch = text[i];

		// 1. 跳过行内代码跨度
		if (ch === "`") {
			const ticks = countCharRun(text, i, "`");
			const close = findCodeSpanClose(text, i, ticks);
			if (close !== -1) {
				out += text.slice(i, close + ticks);
				i = close + ticks;
			} else {
				out += "`".repeat(ticks);
				i += ticks;
			}
			continue;
		}

		// 2. 反斜杠转义：\( ... \) 与 \[ ... \]
		if (ch === "\\" && i + 1 < text.length) {
			const next = text[i + 1];

			if (next === "(") {
				const close = findEscapedClose(text, i + 2, ")");
				if (close !== -1) {
					const inner = text.slice(i + 2, close).trim();
					if (inner && !/^\$|\$$/.test(inner) && !inner.includes("$$")) {
						// 使用内联 $$...$$ 可安全承载空格与数字开头公式，避免被单 $ 规则误伤；压平换行以保证不会触发块级 mathFlow
						out += `$$${inner.replace(/\r?\n/g, " ")}$$`;
						i = close + 2;
						continue;
					}
				}
			} else if (next === "[") {
				const close = findEscapedClose(text, i + 2, "]");
				if (close !== -1) {
					const emitted = emitDisplayMathBlock(out, text, i, close + 2, text.slice(i + 2, close), true);
					if (emitted) {
						out += emitted.chunk;
						i = emitted.nextIndex;
						continue;
					}
				}
			}

			out += text.slice(i, i + 2);
			i += 2;
			continue;
		}

		// 3. `$$...$$`：未闭合转义以防吞噬全文；独立成行或多行块规范为标准围栏 `$$\n...\n$$`；同行内联原样保留
		if (ch === "$" && text[i + 1] === "$") {
			const run = countCharRun(text, i, "$");
			const close = findClosingDollarRun(text, i + run, run);
			if (close === -1) {
				out += "\\$".repeat(run);
				i += run;
				continue;
			}
			if (run === 2) {
				const emitted = emitDisplayMathBlock(out, text, i, close + run, text.slice(i + run, close), false);
				if (emitted) {
					out += emitted.chunk;
					i = emitted.nextIndex;
					continue;
				}
			}
			out += text.slice(i, close + run);
			i = close + run;
			continue;
		}

		// 4. 单 `$`：若会与同段后续 `$` 配对但符合货币/非公式特征，则转义开头的 `$`
		if (ch === "$") {
			const close = findClosingDollarRun(text, i + 1, 1);
			if (close === -1) {
				out += "$";
				i += 1;
				continue;
			}
			const inner = text.slice(i + 1, close);
			const prev = i > 0 ? text[i - 1] : "";
			const afterClose = close + 1 < text.length ? text[close + 1] : "";
			const badOpen = (prev !== "" && /[A-Za-z0-9]/.test(prev)) || inner.length === 0 || /^\s/.test(inner);
			const badClose = /\s$/.test(inner) || (afterClose !== "" && /\d/.test(afterClose));
			if (badOpen || badClose) {
				out += "\\$";
				i += 1;
				continue;
			}
			out += text.slice(i, close + 1);
			i = close + 1;
			continue;
		}

		out += ch;
		i++;
	}

	return out;
}

/** 在单行正文里追踪成对或未闭合的 `$$` 数学围栏状态，避免流式在公式内空行处切段。 */
export function advanceLineMathFence(line: string, inMath: boolean): boolean {
	if (!line.includes("$")) return inMath;
	let i = 0;
	while (i < line.length) {
		if (line[i] === "`") {
			const ticks = countCharRun(line, i, "`");
			const closed = findCodeSpanClose(line, i, ticks);
			i = closed !== -1 ? closed + ticks : i + ticks;
			continue;
		}
		if (line[i] === "\\" && i + 1 < line.length) {
			i += 2;
			continue;
		}
		if (line[i] === "$") {
			const run = countCharRun(line, i, "$");
			if (run === 2) inMath = !inMath;
			i += run;
			continue;
		}
		i++;
	}
	return inMath;
}

/** 预处理 Markdown 中的 LaTeX 数学语法，安全跳过围栏代码块与行内代码。 */
export function preprocessMarkdownMath(markdown: string): string {
	if (!markdown.includes("$") && !markdown.includes("\\(") && !markdown.includes("\\[")) {
		return markdown;
	}

	const parts = markdown.split(/(\r?\n)/);
	let result = "";
	let proseBuf = "";
	let fence: { char: "`" | "~"; len: number } | null = null;

	const flushProse = () => {
		if (proseBuf) {
			result += transformProseMath(proseBuf);
			proseBuf = "";
		}
	};

	for (let i = 0; i < parts.length; i += 2) {
		const line = parts[i] ?? "";
		const eol = parts[i + 1] ?? "";

		if (fence) {
			result += line + eol;
			const closeRe = new RegExp(`^[ \\t]*(?:>[ \\t]?)*${fence.char}{${fence.len},}[ \\t]*$`);
			if (closeRe.test(line)) fence = null;
			continue;
		}

		const open = FENCE_OPEN_RE.exec(line);
		if (open) {
			const seq = open[1]!;
			const info = open[2] ?? "";
			const char = seq[0] as "`" | "~";
			if (char !== "`" || !info.includes("`")) {
				flushProse();
				fence = { char, len: seq.length };
				result += line + eol;
				continue;
			}
		}

		proseBuf += line + eol;
	}

	flushProse();
	return result;
}
