import { describe, expect, it } from "vitest";
import {
	cleanPlainRanges,
	expandedTokenStarts,
	extractLinkFromClipboard,
	findComposerTokens,
	isInsideFencedCode,
	parseClipboardUrl,
	parseLinkToken,
	protectedRanges,
	rebasePlainRanges,
	rebaseRanges,
	shortenUrlPath,
	trimLink,
	type CommandToken,
	type GitHubRefToken,
	type LinkToken,
	type MentionToken,
	type SkillToken,
} from "@/lib/composer-chips";

const commands = [
	{ name: "compact", kind: "builtin" },
	{ name: "goal-list", kind: "extension" },
	{ name: "skill:probe", kind: "skill" },
	{ name: "review", kind: "template" },
];

describe("trimLink / parseLinkToken", () => {
	it("strips trailing punctuation and unmatched closing brackets only", () => {
		expect(trimLink("https://example.com/a.")).toBe("https://example.com/a");
		expect(trimLink("https://example.com/a，")).toBe("https://example.com/a");
		expect(trimLink("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
		expect(trimLink("https://example.com/a_(b)).")).toBe("https://example.com/a_(b)");
	});

	it("parses GitHub repo, PR and issue links", () => {
		const repo = parseLinkToken("https://github.com/KettuAI/Kettu", 0) as LinkToken;
		expect(repo.isGitHub).toBe(true);
		expect(repo.github).toMatchObject({ owner: "KettuAI", repo: "Kettu" });
		expect(repo.github?.number).toBeUndefined();
		expect(repo.host).toBe("github.com");

		const pull = parseLinkToken("https://github.com/KettuAI/Kettu/pull/42", 0) as LinkToken;
		expect(pull.github).toMatchObject({ owner: "KettuAI", repo: "Kettu", refType: "pull", number: 42 });

		const issue = parseLinkToken("https://github.com/KettuAI/Kettu/issues/7", 0) as LinkToken;
		expect(issue.github).toMatchObject({ refType: "issues", number: 7 });
	});

	it("normalizes bare github.com / www links and detects local dev hosts", () => {
		const bare = parseLinkToken("github.com/KettuAI/Kettu", 3) as LinkToken;
		expect(bare.bare).toBe(true);
		expect(bare.url).toBe("https://github.com/KettuAI/Kettu");
		expect(bare.from).toBe(3);
		expect(bare.text).toBe("github.com/KettuAI/Kettu");

		const local = parseLinkToken("http://localhost:3000/api?x=1", 0) as LinkToken;
		expect(local.isLocal).toBe(true);
		expect(local.host).toBe("localhost:3000");
		expect(local.path).toBe("/api?x=1");

		const loop = parseLinkToken("http://[::1]:8080/", 0) as LinkToken;
		expect(loop.isLocal).toBe(true);
	});

	it("shortens long paths to /…/tail within the budget", () => {
		expect(shortenUrlPath("/short", 20)).toBe("/short");
		const short = shortenUrlPath("/very/long/path/to/some/deep/file.html", 20);
		expect(short.startsWith("/…/")).toBe(true);
		expect(short.length).toBeLessThanOrEqual(20);
		expect(short.endsWith("file.html")).toBe(true);
	});
});

describe("findComposerTokens — links", () => {
	it("finds http, bare github and www links in order and trims punctuation", () => {
		const text = "看 https://github.com/KettuAI/Kettu，还有 github.com/a/b 和 www.example.com/x。";
		const tokens = findComposerTokens(text);
		expect(tokens.map((t) => t.kind)).toEqual(["link", "link", "link"]);
		for (const token of tokens) expect(text.slice(token.from, token.to)).toBe(token.text);
		expect((tokens[0] as LinkToken).github).toMatchObject({ owner: "KettuAI", repo: "Kettu" });
		expect((tokens[1] as LinkToken).url).toBe("https://github.com/a/b");
		expect((tokens[2] as LinkToken).url).toBe("https://www.example.com/x");
	});

	it("ignores links inside code fences, inline code and math", () => {
		const text = "`https://github.com/a/b`\n```\nhttps://example.com/in-fence\n```\n$https://example.com/math$ ok https://example.com/yes";
		const tokens = findComposerTokens(text);
		expect(tokens).toHaveLength(1);
		expect((tokens[0] as LinkToken).url).toBe("https://example.com/yes");
	});

	it("does not match a URL glued to an email local part", () => {
		expect(findComposerTokens("see:https://example.com/x")).toHaveLength(1);
		expect(findComposerTokens("ahttps://example.com/x")).toHaveLength(0);
	});
});

describe("findComposerTokens — GitHub refs", () => {
	it("recognizes bare #123 only inside a git repo and explicit owner/repo#123 outside", () => {
		const text = "修复 #123 与 KettuAI/Kettu#45";
		const inRepo = findComposerTokens(text, { isGitRepo: true });
		expect(inRepo.map((t) => t.kind)).toEqual(["gh-ref", "gh-ref"]);
		expect(inRepo[0]).toMatchObject({ text: "#123", number: 123 });
		expect(inRepo[1]).toMatchObject({ owner: "KettuAI", repo: "Kettu", number: 45 });

		const unknownRepo = findComposerTokens(text, { isGitRepo: false });
		expect(unknownRepo).toHaveLength(1);
		expect(unknownRepo[0]).toMatchObject({ text: "KettuAI/Kettu#45", owner: "KettuAI", repo: "Kettu" });
	});

	it("does not treat #123 inside a URL query/hash as a ref or 6-digit numeric color", () => {
		const tokens = findComposerTokens("https://example.com/p?x=1#123 and #123456", { isGitRepo: true });
		expect(tokens.map((t) => t.kind)).toEqual(["link"]);
	});

	it("does not match #123 glued to a word or path", () => {
		expect(findComposerTokens("a#123", { isGitRepo: true })).toHaveLength(0);
		expect(findComposerTokens("/#123", { isGitRepo: true })).toHaveLength(0);
	});
});

describe("findComposerTokens — mentions", () => {
	it("recognizes @path files, folders, images and line ranges", () => {
		const text = "看看 @src/lib/fuzzy.ts:41-44 和 @README.md! 还有 @src/lib/ 与 @shot.png";
		const tokens = findComposerTokens(text);
		expect(tokens.map((t) => t.kind)).toEqual(["mention-file", "mention-file", "mention-folder", "mention-image"]);
		const first = tokens[0] as MentionToken;
		expect(first.path).toBe("src/lib/fuzzy.ts");
		expect(first.name).toBe("fuzzy.ts");
		expect(first.lineRange).toBe("41-44");
		expect(first.text).toBe("@src/lib/fuzzy.ts:41-44");
		expect((tokens[1] as MentionToken).text).toBe("@README.md");
		expect(tokens[2]).toMatchObject({ path: "src/lib/", name: "lib", dir: true });
		expect(tokens[3]).toMatchObject({ name: "shot.png", kind: "mention-image" });
	});

	it("supports quoted paths and known workspace directories", () => {
		const quoted = findComposerTokens('打开 @"my notes/todo.md" 看看')[0] as MentionToken;
		expect(quoted.path).toBe("my notes/todo.md");
		expect(quoted.quoted).toBe(true);

		const known = findComposerTokens("看 @src/lib 目录", { knownPaths: new Set(["src/lib/", "src/index.ts"]) })[0] as MentionToken;
		expect(known.kind).toBe("mention-folder");
		expect(known.path).toBe("src/lib/");
	});

	it("never matches emails or plain @handles", () => {
		expect(findComposerTokens("发给 someone@example.com")).toHaveLength(0);
		expect(findComposerTokens("@某人 你好")).toHaveLength(0);
	});
});

describe("findComposerTokens — commands and skills", () => {
	it("chips line-start commands only and skills anywhere after whitespace", () => {
		const text = "/compact\nkeep this /compact\nuse /skill:probe please\n/template:review arg";
		const tokens = findComposerTokens(text, { commands });
		expect(tokens.map((t) => t.kind)).toEqual(["command", "skill", "command"]);
		const first = tokens[0] as CommandToken;
		expect(first).toMatchObject({ text: "/compact", name: "compact", from: 0, to: 8 });
		const skill = tokens[1] as SkillToken;
		expect(skill).toMatchObject({ text: "/skill:probe", name: "skill:probe" });
		expect(tokens[2]).toMatchObject({ text: "/template:review", name: "review" });
	});

	it("does not chip commands inside links/paths or after a word", () => {
		expect(findComposerTokens("https://example.com/compact", { commands })).toHaveLength(1);
		expect(findComposerTokens("https://example.com/compact", { commands })[0]!.kind).toBe("link");
		expect(findComposerTokens("src/compact", { commands })).toHaveLength(0);
		expect(findComposerTokens("x /compact", { commands })).toHaveLength(0);
	});
});

describe("plainRanges / protection / rebase / expand", () => {
	it("omits tokens covered by plainRanges", () => {
		const text = "看 https://github.com/a/b 吧";
		const before = findComposerTokens(text);
		expect(before).toHaveLength(1);
		const after = findComposerTokens(text, { plainRanges: [{ from: before[0]!.from, to: before[0]!.to, text: before[0]!.text }] });
		expect(after).toHaveLength(0);
	});

	it("reports protected ranges for code, math and email", () => {
		const kinds = protectedRanges("a `code` b\n```\nblock\n```\n$1+2$ and x@y.com").map((r) => r.kind);
		expect(kinds).toEqual(expect.arrayContaining(["fenced", "code", "math", "email"]));
		expect(isInsideFencedCode("a\n```\ncode\n```\nb", 6)).toBe(true);
		expect(isInsideFencedCode("plain https://x.com", 6)).toBe(false);
	});

	it("rebases ranges around edits and drops overlapping ones", () => {
		const ranges = [{ from: 4, to: 10, text: "range" }];
		// 在范围前插入：整体后移
		expect(rebaseRanges(ranges, "see [range] end", "see!! [range] end")).toEqual([{ from: 6, to: 12, text: "range" }]);
		// 改动在范围之后：不变
		expect(rebaseRanges(ranges, "see [range] end", "see [range] end!")).toEqual([{ from: 4, to: 10, text: "range" }]);
		// 与范围重叠：丢弃
		expect(rebaseRanges(ranges, "see [range] end", "see [renge] end")).toEqual([]);
	});

	it("rebasePlainRanges keeps explicit plain-text ranges when edited inside, shrinks on delete, drops when deleted empty", () => {
		const prev = "see https://a.com/x end";
		const range = [{ from: 4, to: 19, text: "https://a.com/x" }];
		// 在范围前插入：后移
		expect(rebasePlainRanges(range, prev, "!!see https://a.com/x end")).toEqual([{ from: 6, to: 21, text: "https://a.com/x" }]);
		// 在范围后追加：不变
		expect(rebasePlainRanges(range, prev, "see https://a.com/x end!")).toEqual([{ from: 4, to: 19, text: "https://a.com/x" }]);
		// 在范围末尾追加字符：保持原范围（仍覆盖原 URL，新字符不强制纯文本）
		expect(rebasePlainRanges(range, prev, "see https://a.com/x?y=1 end")).toEqual([{ from: 4, to: 19, text: "https://a.com/x" }]);
		// 在范围内部插入：扩展并刷新快照，避免编辑后重新变成链接胶囊
		const inserted = rebasePlainRanges(range, prev, "see https://a.com/yx end");
		expect(inserted).toEqual([{ from: 4, to: 20, text: "https://a.com/yx" }]);
		expect(findComposerTokens("see https://a.com/yx end", { plainRanges: inserted })).toHaveLength(0);
		// 在范围内部删除：收缩并刷新快照
		expect(rebasePlainRanges([{ from: 4, to: 20, text: "https://a.com/xx" }], "see https://a.com/xx end", "see https://a.com/x end")).toEqual([{ from: 4, to: 19, text: "https://a.com/x" }]);
		// 整段删空：丢弃
		expect(rebasePlainRanges(range, prev, "see  end")).toEqual([]);
	});

	it("cleanPlainRanges drops stale / out-of-bounds ranges after external draft replacement", () => {
		const ranges = [
			{ from: 0, to: 4, text: "see " },
			{ from: 4, to: 9, text: "wrong" },
			{ from: 8, to: 99, text: "x" },
		];
		expect(cleanPlainRanges(ranges, "see https://a.com")).toEqual([{ from: 0, to: 4, text: "see " }]);
	});

	it("expandedTokenStarts keeps tokens on/before the caret logical line as original text; later lines stay collapsible", () => {
		const text = "see https://github.com/a/b\nnext @README.md\nend @lib/x.ts";
		const tokens = findComposerTokens(text);
		expect(tokens.map((t) => t.kind)).toEqual(["link", "mention-file", "mention-file"]);
		const [link, line2, line3] = tokens;
		const starts = (selection: { start: number; end: number; focused: boolean }) =>
			[...expandedTokenStarts(text, tokens, selection)].sort((a, b) => a - b);

		// 未聚焦：全部折叠
		expect(starts({ start: 0, end: 0, focused: false })).toEqual([]);
		// 光标在第 1 行开头：第 1 行的链接按原文，后两行保持胶囊
		expect(starts({ start: 0, end: 0, focused: true })).toEqual([link!.from]);
		// 光标在第 2 行：第 1、2 行按原文，第 3 行保持胶囊
		expect(starts({ start: line2!.from, end: line2!.from, focused: true })).toEqual([link!.from, line2!.from]);
		// 光标在第 3 行末尾：全部按原文
		expect(starts({ start: text.length, end: text.length, focused: true })).toEqual([link!.from, line2!.from, line3!.from]);
		// 有选区：全部按原文（调用方会切回原生 textarea 显示选区）
		expect(starts({ start: 2, end: 8, focused: true })).toEqual([link!.from, line2!.from, line3!.from]);
		// 光标越界（草稿刚被外部替换）按末尾行处理
		expect(starts({ start: 9999, end: 9999, focused: true })).toEqual([link!.from, line2!.from, line3!.from]);
	});
});

describe("clipboard URL helpers", () => {
	it("accepts only a single exact URL as link paste", () => {
		expect(parseClipboardUrl("https://github.com/KettuAI/Kettu")).not.toBeNull();
		expect(parseClipboardUrl("github.com/KettuAI/Kettu")).not.toBeNull();
		expect(parseClipboardUrl("https://example.com/a.")).toBeNull();
		expect(parseClipboardUrl("see https://example.com")).toBeNull();
		expect(parseClipboardUrl("hello")).toBeNull();
		expect(parseClipboardUrl("javascript:alert(1)")).toBeNull();
	});

	it("extracts the href from a pure anchor HTML clipboard", () => {
		expect(extractLinkFromClipboard("", '<a href="https://github.com/KettuAI/Kettu">https://github.com/KettuAI/Kettu</a>'))
			.toBe("https://github.com/KettuAI/Kettu");
		expect(extractLinkFromClipboard("click me", '<a href="https://github.com/KettuAI/Kettu">click me</a>'))
			.toBe("https://github.com/KettuAI/Kettu");
		expect(extractLinkFromClipboard("other text", '<a href="https://github.com/KettuAI/Kettu">click me</a>')).toBeNull();
		expect(extractLinkFromClipboard("", '<a href="https://github.com/a/b">a</a><p>extra</p>')).toBeNull();
		expect(extractLinkFromClipboard("plain text", "")).toBeNull();
	});
});

describe("token ranges stay non-overlapping", () => {
	it("link wins over #ref inside GitHub issue links and over commands inside paths", () => {
		const text = "https://github.com/a/b/issues/12#issuecomment-1 和 @src/a.ts\n/compact";
		const tokens = findComposerTokens(text, { commands, isGitRepo: true });
		for (let i = 1; i < tokens.length; i += 1) expect(tokens[i]!.from).toBeGreaterThanOrEqual(tokens[i - 1]!.to);
		expect(tokens.map((t) => t.kind)).toEqual(["link", "mention-file", "command"]);
		const ref: GitHubRefToken | undefined = tokens.find((t): t is GitHubRefToken => t.kind === "gh-ref");
		expect(ref).toBeUndefined();
	});
});
