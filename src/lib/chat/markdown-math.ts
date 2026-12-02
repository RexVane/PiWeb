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
		if (count === 1 && text[j] === "\\" && j + 1 < text.length) {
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
					if (inner && !/\$$/.test(inner)) {
						// 使用内联 $$...$$ 可安全承载空格与数字开头公式，避免被单 $ 规则误伤；压平换行以保证不会触发块级 mathFlow
						out += `$$${inner.replace(/\r?\n/g, " ")}$$`;
						i = close + 2;
						continue;
					}
				}
			} else if (next === "[") {
				const close = findEscapedClose(text, i + 2, "]");
				if (close !== -1) {
					const rawInner = text.slice(i + 2, close);
					const trimmed = rawInner.trim();
					const lineStart = text.lastIndexOf("\n", i - 1) + 1;
					const before = text.slice(lineStart, i);
					const quotePrefix = /^[ \t]*(?:>[ \t]?)+/.exec(before)?.[0] ?? "";
					const nextNl = text.indexOf("\n", close + 2);
					const after = nextNl === -1 ? text.slice(close + 2) : text.slice(close + 2, nextNl);
					const standalone = before.slice(quotePrefix.length).trim() === "" && after.trim() === "";
					const multiline = /\r?\n/.test(trimmed);
					if (trimmed && (standalone || multiline || MATH_HINT_RE.test(trimmed))) {
						const needLeadingNewline = out.length > 0 && !out.endsWith("\n") && !standalone;
						const body = quotePrefix ? trimmed.replace(/\r?\n/g, `\n${quotePrefix}`) : trimmed;
						const needTrailingNewline = close + 2 < text.length && after.trim() !== "";
						out += `${needLeadingNewline ? `\n${quotePrefix}` : ""}$$\n${quotePrefix}${body}\n${quotePrefix}$$${needTrailingNewline ? `\n${quotePrefix}` : ""}`;
						i = close + 2;
						continue;
					}
				}
			}

			out += text.slice(i, i + 2);
			i += 2;
			continue;
		}

		// 3. `$$...$$` 原样跳过
		if (ch === "$" && text[i + 1] === "$") {
			const run = countCharRun(text, i, "$");
			const close = findClosingDollarRun(text, i + run, run);
			if (close !== -1) {
				out += text.slice(i, close + run);
				i = close + run;
			} else {
				out += text.slice(i, i + run);
				i += run;
			}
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
