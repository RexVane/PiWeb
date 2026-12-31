import { createConnection } from "node:net";
import { stripVTControlCharacters } from "node:util";
import type { TerminalDetectedUrl } from "./terminal-types";

export function stripAnsi(text: string): string {
	// Node's VT stripper can stop early inside an OSC title containing spaces.
	const visible = text.replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x9c|\x1b\\)/g, "");
	return stripVTControlCharacters(visible).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
}

/** A PTY frame can end inside a CSI color code or an OSC title/hyperlink. */
export function decodeTerminalChunk(data: string): { plain: string; carry: string } {
	const pending = /(?:(?:\x1b\[|\x9b)[0-?]*[ -/]*|(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*\x1b?|\x1b[ -/]*)$/.exec(data);
	if (!pending) return { plain: stripAnsi(data), carry: "" };
	// Only the escape prefix matters when the payload itself is very long.
	return { plain: stripAnsi(data.slice(0, pending.index)), carry: pending[0].slice(0, 256) };
}

// Check the original authority too. URL accepts userinfo, shortened IPv4 and
// alternate spellings of numeric hosts that a terminal link should never use.
function localUrl(value: string): URL | undefined {
	if (value.length > 2048 || !/^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i.test(value)) return;
	try {
		const url = new URL(value);
		if (url.port === "0") return;
		if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
		return url;
	} catch {
		return;
	}
}

function countChar(text: string, ch: string): number {
	let n = 0;
	for (let i = 0; i < text.length; i += 1) {
		if (text[i] === ch) n += 1;
	}
	return n;
}

function trimTrailingPunctuation(raw: string): string {
	let clean = raw;
	while (clean.length > 0) {
		const last = clean[clean.length - 1];
		if (last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
			clean = clean.slice(0, -1);
			continue;
		}
		if (last === ")" && countChar(clean, ")") > countChar(clean, "(")) {
			clean = clean.slice(0, -1);
			continue;
		}
		if (last === "]" && countChar(clean, "]") > countChar(clean, "[")) {
			clean = clean.slice(0, -1);
			continue;
		}
		if (last === "}" && countChar(clean, "}") > countChar(clean, "{")) {
			clean = clean.slice(0, -1);
			continue;
		}
		break;
	}
	return clean;
}

function linkOf(value: string): string | undefined {
	return localUrl(trimTrailingPunctuation(value))?.href;
}

/** Newest first. Only rescan a previous frame's text when a token crosses the boundary. */
export function detectLocalUrls(
	text: string,
	detectedAt: number,
	previous: readonly TerminalDetectedUrl[] = [],
	boundary = 0,
): TerminalDetectedUrl[] {
	const urls = [...previous];
	for (const match of stripAnsi(text).matchAll(/\bhttps?:\/\/[^\s<>"'\x60\\\u3000-\u303F\uFF00-\uFF60\uFFE0-\uFFEE\u2018-\u201F\u2026]+/gi)) {
		const end = match.index + match[0].length;
		if (end <= boundary) continue;
		const url = linkOf(match[0]);
		if (match.index < boundary) {
			// A split port or path supersedes the shorter link seen in the last frame.
			const partial = linkOf(match[0].slice(0, boundary - match.index));
			if (partial && urls[0]?.url === partial) {
				if (url === partial) continue;
				urls.shift();
			}
		}
		if (!url) continue;
		const index = urls.findIndex((item) => item.url === url);
		if (index >= 0) urls.splice(index, 1);
		urls.unshift({ url, display: url.replace(/^https?:\/\//, "").replace(/\/$/, ""), detectedAt });
		if (urls.length > 3) urls.pop();
	}
	return urls;
}

function lastLine(text: string): string {
	const tail = stripAnsi(text).trimEnd();
	return tail.slice(Math.max(tail.lastIndexOf("\n") + 1, tail.lastIndexOf("\r") + 1, tail.length - 512));
}

const PASSWORD_PROMPT = /(?:\b(?:password|passwd|passphrase|pin|verification code|one[- ]time (?:code|password)|otp)(?: for .+)?|(?:请输入)?(?:密码|口令|验证码))\s*[:：?]?\s*$/i;
const INPUT_PROMPT = /(?:\b(?:username|login|enter [\w -]+)\s*[:：]|\bpress (?:any key|enter|return)(?: to continue)?[. …]*|[\[(](?:y\/n|yes\/no|n\/y)[\])]|\b(?:continue|proceed)\?)\s*[:?]?\s*$/i;

export function isPasswordPrompt(text: string): boolean {
	return PASSWORD_PROMPT.test(lastLine(text));
}

export function detectWaitingForInput(text: string): boolean {
	const line = lastLine(text);
	return PASSWORD_PROMPT.test(line) || INPUT_PROMPT.test(line);
}

function canConnect(host: string, port: number, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection({ host, port });
		const finish = (ok: boolean) => {
			socket.destroy();
			resolve(ok);
		};
		socket.setTimeout(timeoutMs, () => finish(false));
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
	});
}

/** TCP only. Never follow redirects or resolve a hostname supplied by PTY output. */
export async function checkLocalUrlReachable(value: string, timeoutMs = 350): Promise<boolean> {
	const url = localUrl(value);
	if (!url) return false;
	const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
	const hosts = url.hostname === "localhost" ? ["127.0.0.1", "::1"] : [url.hostname === "[::1]" ? "::1" : "127.0.0.1"];
	return (await Promise.all(hosts.map((host) => canConnect(host, port, timeoutMs)))).some(Boolean);
}
