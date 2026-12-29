import { describe, expect, it } from "vitest";
import type { ToolCardState } from "@/hooks/usePiWeb";
import * as phases from "@/lib/process-phases";
import {
	buildProcessBlocks,
	collectToolWebData,
	countActivity,
	EMPTY_WEB_SOURCES,
	isCollapsibleProcessItem,
	itemWebInfo,
	nestedNodes,
	type ProcessItem,
	type ProcessRun,
} from "@/lib/process-phases";

function think(key: string, msgIndex: number, text = "Thinking...", live = false): Extract<ProcessItem, { kind: "think" }> {
	return { kind: "think", key, msgIndex, text, live };
}

function narr(key: string, msgIndex: number, text = "Next step."): Extract<ProcessItem, { kind: "narr" }> {
	return { kind: "narr", key, msgIndex, text, live: false, error: false };
}

function tool(
	key: string,
	msgIndex: number,
	name: string,
	args: unknown = {},
	state?: Partial<ToolCardState>,
	extra?: { nested?: phases.ToolNode[]; badge?: string },
): Extract<ProcessItem, { kind: "tool" }> {
	return {
		kind: "tool",
		key,
		msgIndex,
		call: { type: "toolCall", id: `call-${key}`, name, arguments: args },
		state: state === undefined ? undefined : { name, args, state: "done", ...state },
		...(extra?.nested ? { nested: extra.nested } : {}),
		...(extra?.badge ? { badge: extra.badge } : {}),
	};
}

function runsOnly(blocks: phases.ProcessBlock[]): ProcessRun[] {
	return blocks.filter((b): b is ProcessRun => b.kind === "run");
}

describe("process-phases grouping & boundaries", () => {
	it("removes legacy LIVE_FRONTIER constants and collapses >= 2 completed items directly in both live and history", () => {
		expect("LIVE_FRONTIER_MAX_ITEMS" in phases).toBe(false);
		expect("LIVE_FRONTIER_KEEP_TAIL" in phases).toBe(false);

		const items: ProcessItem[] = [
			think("t1", 1, "Inspect first", false),
			tool("b1", 1, "bash", { command: "git status" }, { result: "clean", startedAt: 100, endedAt: 400 }),
			tool("p1", 1, "mcp__linear__get_issue", { id: "ENG-1" }, { result: "ok", startedAt: 400, endedAt: 900 }),
			tool("r1", 2, "read", { path: "src/a.ts" }, { result: "code", startedAt: 1000, endedAt: 1200 }),
			tool("b2", 2, "bash", { command: "npm test" }, { isError: true, result: "Command exited with code 1", startedAt: 1200, endedAt: 2200 }),
			tool("g1", 2, "grep", { pattern: "foo", path: "src" }, { result: "src/a.ts:1", startedAt: 2200, endedAt: 2500 }),
		];

		// Live mode collapses all 6 immediately into 1 open run with no 3-item tail left uncollapsed
		const liveBlocks = buildProcessBlocks(items, (a, b) => (b - a + 1) * 500, { turnLive: true });
		expect(liveBlocks).toHaveLength(1);
		expect(liveBlocks[0]).toMatchObject({
			kind: "run",
			key: "run-t1",
			closed: false,
			thinks: 1,
			cmds: 2,
			tools: 3,
			failed: 1,
		});
		if (liveBlocks[0].kind === "run") {
			expect(liveBlocks[0].items).toHaveLength(6);
		}

		// History mode produces the same grouping with closed=true
		const doneBlocks = buildProcessBlocks(items, (a, b) => (b - a + 1) * 500, { turnLive: false });
		expect(doneBlocks).toHaveLength(1);
		expect(doneBlocks[0]).toMatchObject({ kind: "run", key: "run-t1", closed: true });
	});

	it("renders a single ordinary tool or a single completed thought in place without wrapping into a run", () => {
		const singleTool = tool("r1", 1, "read", { path: "src/a.ts" }, { result: "ok" });
		const singleThink = think("th1", 1, "Only thought", false);
		const singlePlugin = tool("pl1", 1, "ask_user_question", { question: "Pick?" }, { result: "A" });
		const singleFailed = tool("f1", 1, "bash", { command: "false" }, { isError: true, result: "exit 1" });

		for (const single of [singleTool, singleThink, singlePlugin, singleFailed]) {
			expect(buildProcessBlocks([single], () => 1000, { turnLive: false })).toEqual([{ kind: "item", item: single }]);
			expect(buildProcessBlocks([single], () => 1000, { turnLive: true })).toEqual([{ kind: "item", item: single }]);
		}
	});

	it("folds two or more consecutive completed thoughts into a run even without tools or spanOf duration", () => {
		const items: ProcessItem[] = [think("th1", 1, "First thought", false), think("th2", 2, "Second thought", false)];
		const blocks = buildProcessBlocks(items, () => undefined, { turnLive: false });
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toMatchObject({
			kind: "run",
			key: "run-th1",
			closed: true,
			hasThink: true,
			thinks: 2,
			order: [],
			cmds: 0,
			tools: 0,
			writes: 0,
			failed: 0,
			durationMs: undefined,
			toolDurationMs: undefined,
		});
	});

	it("keeps run.key stable as trailing items append and marks only the actively appending tail closed=false", () => {
		const step1 = tool("r1", 1, "read", { path: "a.ts" }, { result: "a" });
		const step2 = tool("r2", 1, "read", { path: "b.ts" }, { result: "b" });
		const step3 = tool("r3", 1, "read", { path: "c.ts" }, { result: "c" });
		const midNarr = narr("n1", 2, "Checked files.");
		const step4 = tool("b1", 3, "bash", { command: "npm test" }, { result: "ok" });
		const step5 = tool("b2", 3, "bash", { command: "npm run lint" }, { result: "ok" });
		const liveTail = tool("b3", 3, "bash", { command: "npm run build" }, { state: "running", startedAt: 5000 });

		const initial = buildProcessBlocks([step1, step2], () => 1000, { turnLive: true });
		expect(runsOnly(initial)[0]).toMatchObject({ key: "run-r1", closed: false });

		const appended = buildProcessBlocks([step1, step2, step3], () => 1000, { turnLive: true });
		expect(runsOnly(appended)[0]).toMatchObject({ key: "run-r1", closed: false });
		expect(runsOnly(appended)[0].items.map((i) => i.key)).toEqual(["r1", "r2", "r3"]);

		const withSecondPhase = buildProcessBlocks([step1, step2, step3, midNarr, step4, step5, liveTail], () => 1000, { turnLive: true });
		expect(withSecondPhase.map((b) => b.kind)).toEqual(["run", "item", "run", "item"]);
		expect(runsOnly(withSecondPhase)[0]).toMatchObject({ key: "run-r1", closed: true });
		expect(runsOnly(withSecondPhase)[1]).toMatchObject({ key: "run-b1", closed: false });
		expect(withSecondPhase[3]).toMatchObject({ kind: "item", item: { key: "b3" } });

		// When a live thinking item trails at the end of a live run, the run stays open (closed=false)
		const withLiveThink = buildProcessBlocks([step1, step2, think("th-live", 2, "Still thinking", true)], () => 1000, { turnLive: true });
		expect(withLiveThink.map((b) => b.kind)).toEqual(["run", "item"]);
		expect(runsOnly(withLiveThink)[0].closed).toBe(false);
	});

	it("preserves all independent boundaries in order without merging across them", () => {
		const agentNested: phases.ToolNode[] = [
			{ id: "sub-1", state: { name: "read", args: { path: "src/x.ts" }, state: "done", result: "ok" }, children: [] },
		];
		const items: ProcessItem[] = [
			tool("r1", 1, "read", { path: "1.ts" }, { result: "ok" }),
			narr("n1", 1, "Narration boundary"),
			tool("r2", 2, "read", { path: "2.ts" }, { result: "ok" }),
			tool("u1", 2, "bash", { command: "git status" }, { result: "ok" }, { badge: "!" }),
			tool("r3", 3, "read", { path: "3.ts" }, { result: "ok" }),
			{ kind: "image", key: "img1", msgIndex: 3, data: "abc", mimeType: "image/png" },
			tool("r4", 4, "read", { path: "4.ts" }, { result: "ok" }),
			{ kind: "viewedImages", key: "vi1", msgIndex: 4, images: [{ id: "vi/0", image: { type: "image", data: "x", mimeType: "image/png" } }] },
			tool("r5", 5, "read", { path: "5.ts" }, { result: "ok" }),
			tool("img-tool", 5, "view_image", {}, { result: "ok", images: [{ type: "image", data: "x", mimeType: "image/png" }] }),
			tool("r6", 6, "read", { path: "6.ts" }, { result: "ok" }),
			tool("sk1", 6, "read", { path: "/skills/review/SKILL.md" }, { result: "# Skill" }),
			tool("r7", 7, "read", { path: "7.ts" }, { result: "ok" }),
			tool("run1", 7, "bash", { command: "sleep 1" }, { state: "running" }),
			tool("r8", 8, "read", { path: "8.ts" }, { result: "ok" }),
			tool("unstarted1", 8, "read", { path: "pending.ts" }, undefined),
			tool("r9", 9, "read", { path: "9.ts" }, { result: "ok" }),
			think("th-live", 9, "Streaming...", true),
			tool("r10", 10, "read", { path: "10.ts" }, { result: "ok" }),
			tool("cancel1", 10, "bash", { command: "sleep 10" }, { isError: true, result: "started\n\nCommand aborted" }),
			tool("r11", 11, "read", { path: "11.ts" }, { result: "ok" }),
			{ kind: "abort", key: "ab1", msgIndex: 11 },
			tool("r12", 12, "read", { path: "12.ts" }, { result: "ok" }),
			{ kind: "error", key: "err1", msgIndex: 12, message: "429", count: 1 },
			tool("r13", 13, "read", { path: "13.ts" }, { result: "ok" }),
			{ kind: "custom", key: "cus1", msgIndex: 13, customType: "plan-mode", text: "enabled" },
			tool("r14", 14, "read", { path: "14.ts" }, { result: "ok" }),
			tool("ag1", 14, "subagent", { prompt: "audit" }, { result: "done" }, { nested: agentNested }),
			tool("r15", 15, "read", { path: "15.ts" }, { result: "ok" }),
			tool("tk1", 15, "task", { subagent_type: "research", description: "Explore", prompt: "Inspect" }, { result: "done" }),
			tool("r16", 16, "read", { path: "16.ts" }, { result: "ok" }),
		];

		const blocks = buildProcessBlocks(items, () => 1000, { turnLive: true });
		expect(blocks).toHaveLength(items.length);
		expect(blocks.every((b) => b.kind === "item")).toBe(true);
		expect(blocks.map((b) => (b.kind === "item" ? b.item.key : b.key))).toEqual(items.map((i) => i.key));
	});

	it("distinguishes dedicated agent subtree tools from plugin generic tools", () => {
		const nestedEdit: phases.ToolNode[] = [
			{ id: "c1/1", state: { name: "edit", args: { path: "src/inner.ts" }, state: "done", patch: "@@ -1 +1 @@\n-a\n+b\n" }, children: [] },
		];
		const items: ProcessItem[] = [
			tool("cm1", 1, "codemode", { script: "await tools.edit(...)" }, { result: "ok" }, { nested: nestedEdit }),
			tool("la1", 1, "mcp__kettu__list_agents", {}, { result: "[]" }),
			tool("ag1", 2, "spawn_agent", { role: "helper" }, { result: "ok" }),
			tool("ra1", 2, "research_agent", { topic: "auth" }, { result: "ok" }, { nested: nestedEdit }),
			tool("gt1", 3, "task", { id: "T-1", action: "get" }, { result: "todo" }),
			tool("mc1", 3, "mcp__board__get_card", { id: "C-1" }, { result: "card" }),
		];

		expect(isCollapsibleProcessItem(items[0])).toBe(true);
		expect(isCollapsibleProcessItem(items[1])).toBe(true);
		expect(isCollapsibleProcessItem(items[2])).toBe(false);
		expect(isCollapsibleProcessItem(items[3])).toBe(false);
		expect(isCollapsibleProcessItem(items[4])).toBe(true);
		expect(isCollapsibleProcessItem(items[5])).toBe(true);

		const blocks = buildProcessBlocks(items, () => 1000, { turnLive: false });
		expect(blocks.map((b) => b.kind)).toEqual(["run", "item", "item", "run"]);
		const [firstRun, , , secondRun] = blocks;
		if (firstRun.kind === "run" && secondRun.kind === "run") {
			expect(firstRun.tools).toBe(2);
			expect(firstRun.writes).toBe(0);
			expect(firstRun.writeAdd).toBe(0);
			expect(firstRun.writeDel).toBe(0);
			expect(secondRun.tools).toBe(2);
			expect(secondRun.order).toEqual(["tool"]);
		}
	});
});

describe("process-phases failures, cancellations, order & activity counts", () => {
	it("treats explicit cancellations as boundaries without counting failed, while timeout/errors fold and count as failed", () => {
		const cancelledPs = tool("c-ps", 1, "powershell", { command: "Start-Sleep 30" }, { isError: true, result: "Command aborted" });
		const cancelledAbort = tool("c-ab", 1, "read", { path: "big.log" }, { isError: true, result: "This operation was aborted" });
		const cancelledOp = tool("c-op", 1, "edit", { path: "x.ts" }, { isError: true, result: "Operation aborted" });
		const timeoutErr = tool("t-err", 1, "bash", { command: "curl https://slow.invalid" }, { isError: true, result: "The operation was aborted due to timeout" });
		const readWithAbortedContent = tool("r-ok", 1, "read", { path: "abort.txt" }, { isError: false, result: "Command aborted" });

		expect(isCollapsibleProcessItem(cancelledPs)).toBe(false);
		expect(isCollapsibleProcessItem(cancelledAbort)).toBe(false);
		expect(isCollapsibleProcessItem(cancelledOp)).toBe(false);
		expect(isCollapsibleProcessItem(timeoutErr)).toBe(true);
		expect(isCollapsibleProcessItem(readWithAbortedContent)).toBe(true);

		const blocks = buildProcessBlocks([cancelledPs, timeoutErr, readWithAbortedContent], () => 1000, { turnLive: false });
		expect(blocks.map((b) => b.kind)).toEqual(["item", "run"]);
		if (blocks[1].kind === "run") {
			expect(blocks[1]).toMatchObject({
				cmds: 1,
				tools: 1,
				reads: 1,
				failed: 1,
				order: ["cmd", "tool"],
				activity: { inspected: 1, executed: 0, modified: 0 },
			});
		}
	});

	it("records order by first appearance, counts failed cmds in cmds, and treats failed edits as regular tools without touching writes/diffs", () => {
		const items: ProcessItem[] = [
			tool("e-fail", 1, "edit", { path: "src/secret.ts", oldText: "a", newText: "b" }, {
				isError: true,
				result: "oldText not found",
				patch: "@@ -1 +1 @@\n-a\n+b\n",
			}),
			tool("w-fail", 1, "write", { path: "src/new.ts", content: "line1\nline2\nline3\n" }, {
				isError: true,
				result: "EACCES: permission denied",
			}),
			tool("b-fail", 1, "bash", { command: "npm test" }, {
				isError: true,
				result: "1 test failed\nCommand exited with code 1",
			}),
			tool("e-ok", 2, "edit", { path: "src/ok.ts" }, {
				patch: "--- src/ok.ts\n+++ src/ok.ts\n@@ -1,2 +1,3 @@\n keep\n-old\n+new1\n+new2\n",
			}),
			tool("b-ok", 2, "bash", { command: "npx tsc --noEmit" }, { result: "ok" }),
		];

		const [run] = runsOnly(buildProcessBlocks(items, () => 2000, { turnLive: false }));
		expect(run).toBeDefined();
		expect(run.order).toEqual(["tool", "cmd", "write"]);
		expect(run.tools).toBe(2);
		expect(run.cmds).toBe(2);
		expect(run.writes).toBe(1);
		expect(run.failed).toBe(3);
		expect(run.editedOnly).toBe(true);
		expect(run.writtenFiles).toEqual(["ok.ts"]);
		expect(run.writeAdd).toBe(2);
		expect(run.writeDel).toBe(1);
		expect(run.intentCategories).toEqual(["test_check", "type_check"]);
		expect(run.activity).toEqual({ inspected: 0, executed: 1, modified: 1 });
		expect(countActivity(items)).toEqual({ inspected: 0, executed: 1, modified: 1 });
	});

	it("preserves legacy countActivity semantics across reads, searches, web, commands, writes, skills, ! and plugins", () => {
		const items: ProcessItem[] = [
			tool("r1", 1, "read", { path: "src/a.ts" }, { result: "ok" }),
			tool("g1", 1, "grep", { pattern: "foo", path: "src" }, { result: "hit" }),
			tool("ws1", 1, "web_search", { query: "pi" }, { result: "https://example.com" }),
			tool("b1", 1, "bash", { command: "git status" }, { result: "ok" }),
			tool("b-bad", 1, "bash", { command: "false" }, { isError: true, result: "exit 1" }),
			tool("u1", 1, "bash", { command: "ls" }, { result: "ok" }, { badge: "!" }),
			tool("sk1", 1, "read", { path: "/home/u/.agents/skills/demo/SKILL.md" }, { result: "skill" }),
			tool("pl1", 1, "ask_user_question", {}, { result: "yes" }),
			tool("e1", 1, "edit", { path: "src/a.ts" }, { patch: "@@ -1 +1 @@\n-a\n+b\n" }),
			tool("e2", 1, "edit", { path: "src\\a.ts" }, { patch: "@@ -2 +2 @@\n-c\n+d\n" }),
			tool("w1", 1, "write", { path: "a/index.ts", content: "1\n" }, { result: "ok" }),
			tool("w2", 1, "write", { path: "b/index.ts", content: "2\n" }, { result: "ok" }),
		];

		expect(countActivity(items)).toEqual({ inspected: 3, executed: 1, modified: 3 });
	});
});

describe("process-phases writtenFiles deduplication & Pi patch diff counting", () => {
	it("retains same-name files in different directories while deduplicating identical full paths across slash/cwd styles", () => {
		const items: ProcessItem[] = [
			tool("e1", 1, "edit", { path: "D:\\repo\\src\\a\\index.ts" }, { patch: "@@ -1 +1 @@\n-a\n+b\n" }),
			tool("e2", 1, "edit", { path: "src/a/index.ts" }, { patch: "@@ -2 +2 @@\n-c\n+d\n" }),
			tool("e3", 1, "edit", { path: "./src/b/index.ts" }, { patch: "@@ -1,0 +1,2 @@\n+x\n+y\n" }),
		];

		const [run] = runsOnly(buildProcessBlocks(items, () => 1000, { turnLive: false, cwd: "D:/repo" }));
		expect(run.writes).toBe(3);
		expect(run.activity.modified).toBe(2);
		expect(run.writtenFiles).toEqual(["index.ts", "index.ts"]);
		expect(run.writeAdd).toBe(4);
		expect(run.writeDel).toBe(2);
	});

	it("parses Pi FILE_HEADERS_ONLY patches, multi-hunk patches, SQL comments in hunks, write overwrites vs creations, and ignores nested diffs", () => {
		const piPatch = [
			"--- src/query.sql",
			"+++ src/query.sql",
			"@@ -1,2 +1,3 @@",
			"--- old header comment",
			"+++ new header comment",
			" SELECT 1;",
			"+SELECT 2;",
			"@@ -10 +11,0 @@",
			"-DROP TABLE tmp;",
			"\\ No newline at end of file",
		].join("\n");

		const overwritePatch = [
			"--- docs/guide.md",
			"+++ docs/guide.md",
			"@@ -1,2 +1,2 @@",
			" # Guide",
			"-old line",
			"+new line",
		].join("\n");

		const nestedChild: phases.ToolNode[] = [
			{
				id: "e1/1",
				state: {
					name: "write",
					args: { path: "src/nested.ts", content: "a\nb\nc\nd\ne\n" },
					state: "done",
					patch: "@@ -1,0 +1,5 @@\n+a\n+b\n+c\n+d\n+e\n",
				},
				children: [],
			},
		];

		const items: ProcessItem[] = [
			// Edit with Pi patch + nested write child (nested child must NOT be double counted)
			tool("e1", 1, "edit", { path: "src/query.sql" }, { patch: piPatch }, { nested: nestedChild }),
			// Write overwrite with patch: uses real diff (+1/-1), NOT args.content (4 lines)
			tool("w1", 1, "write", { path: "docs/guide.md", content: "# Guide\nnew line\nextra\nignored\n" }, { patch: overwritePatch }),
			// Write new file without patch: uses args.content (3 lines, del=0)
			tool("w2", 1, "write", { path: "docs/new.md", content: "one\r\ntwo\r\nthree\r\n" }, { result: "Successfully wrote to docs/new.md" }),
			// Edit without real patch (metadata only): must NOT fabricate from oldText/newText
			tool("e2", 1, "edit", { path: "src/no-patch.ts", oldText: "1\n2\n3", newText: "4\n5\n6" }, { result: "Successfully replaced 1 block(s)" }),
			// Edit with zero-sized / malformed hunk: must NOT count stray + lines
			tool("e3", 1, "edit", { path: "src/malformed.ts" }, { patch: "@@ -0,0 +0,0 @@\n+stray\n@@ -1 +1 @@\n-old\nnot-a-hunk-line\n+after-break\n" }),
		];

		const [run] = runsOnly(buildProcessBlocks(items, () => 1500, { turnLive: false }));
		expect(run.writes).toBe(5);
		expect(run.writtenFiles).toEqual(["query.sql", "guide.md", "new.md", "no-patch.ts", "malformed.ts"]);
		// piPatch: +2/-2; overwritePatch: +1/-1; w2: +3/-0; e2: +0/-0; e3: +0/-1
		expect(run.writeAdd).toBe(6);
		expect(run.writeDel).toBe(4);
		expect(run.editedOnly).toBe(false);
	});
});

describe("process-phases durations, web/plugin tools & malformed inputs", () => {
	it("computes toolDurationMs from valid complete tool intervals without double-counting overlap while keeping durationMs for model time", () => {
		const items: ProcessItem[] = [
			think("th1", 1, "Plan", false),
			tool("t1", 1, "read", { path: "a.ts" }, { result: "ok", startedAt: 1000, endedAt: 4000 }),
			tool("t2", 1, "read", { path: "b.ts" }, { result: "ok", startedAt: 2000, endedAt: 5000 }), // overlaps [2000, 4000]
			tool("t3", 1, "grep", { pattern: "x" }, { result: "ok", startedAt: 2500, endedAt: 3500 }), // contained inside [1000, 5000]
			tool("t4", 2, "bash", { command: "echo hi" }, { result: "hi", startedAt: 7000, endedAt: 8500 }),
			tool("t-bad-ts", 2, "read", { path: "c.ts" }, { result: "ok", startedAt: 9000, endedAt: 8000 }), // inverted -> ignored
			tool("t-missing-ts", 2, "read", { path: "d.ts" }, { result: "ok" }), // missing -> ignored
		];

		const [run] = runsOnly(buildProcessBlocks(items, (a, b) => (a === 1 && b === 2 ? 6200 : undefined), { turnLive: false }));
		expect(run.durationMs).toBe(6200);
		// Union of [1000, 5000] (4000ms) + [7000, 8500] (1500ms) = 5500ms
		expect(run.toolDurationMs).toBe(5500);

		// When no valid complete intervals exist, toolDurationMs is undefined (not 0 or fabricated)
		const coldItems: ProcessItem[] = [
			tool("c1", 1, "read", { path: "a.ts" }, { result: "ok" }),
			tool("c2", 1, "read", { path: "b.ts" }, { result: "ok", startedAt: Number.NaN, endedAt: 100 }),
		];
		const [coldRun] = runsOnly(buildProcessBlocks(coldItems, () => NaN, { turnLive: false }));
		expect(coldRun.durationMs).toBeUndefined();
		expect(coldRun.toolDurationMs).toBeUndefined();
	});

	it("aggregates web tools, nested codemode web sources, and plugin tools cleanly without leaking failed web sources", () => {
		const toolsMap: Record<string, ToolCardState> = {
			cm1: { name: "codemode", args: { script: "search()" }, state: "done", result: "ok", children: ["cm1/1"] },
			"cm1/1": {
				name: "tavily_search",
				args: { query: "piweb" },
				state: "done",
				parentId: "cm1",
				result: JSON.stringify([{ title: "PiWeb", url: "https://example.com/piweb" }]),
			},
		};
		const cmNested = nestedNodes(toolsMap, "cm1");
		const items: ProcessItem[] = [
			tool("ws1", 1, "mcp__tavily__tavily_search", { query: "docs" }, {
				result: JSON.stringify([{ title: "Docs", url: "https://docs.example.com/a" }, { title: "PiWeb", url: "https://example.com/piweb" }]),
			}),
			tool("wf-fail", 1, "web_fetch", { url: "https://blocked.example.com/secret" }, {
				isError: true,
				result: "403 Forbidden https://error.example.com/help",
			}),
			tool("cm1", 1, "codemode", { script: "search()" }, { result: "ok" }, { nested: cmNested }),
		];

		const [run] = runsOnly(buildProcessBlocks(items, () => 1200, { turnLive: false }));
		expect(run.order).toEqual(["tool"]);
		expect(run.tools).toBe(3);
		expect(run.failed).toBe(1);
		expect(run.webSearches).toBe(2);
		expect(run.webFetches).toBe(1);
		expect(run.webSources.map((s) => s.url)).toEqual([
			"https://docs.example.com/a",
			"https://example.com/piweb",
		]);
	});

	it("handles invalid/missing fields and cyclic nested tool maps gracefully without fabricating data", () => {
		const cyclic: Record<string, ToolCardState> = {
			a: { name: "codemode", args: {}, state: "done", children: ["b"] },
			b: { name: "read", args: { path: "x.ts" }, state: "done", parentId: "a", children: ["a"] },
		};
		const tree = nestedNodes(cyclic, "a");
		expect(tree).toHaveLength(1);
		expect(tree[0].children).toEqual([]);

		expect(itemWebInfo(think("t1", 1) as ProcessItem)).toEqual({ hasWeb: false, role: null, sources: EMPTY_WEB_SOURCES });
		expect(collectToolWebData("", null, undefined, undefined)).toEqual({ hasWeb: false, role: null, sources: EMPTY_WEB_SOURCES });

		const malformed: ProcessItem[] = [
			tool("e-nopath", 1, "edit", null, { patch: "" }),
			tool("b-noargs", 1, "bash", "not-an-object", { result: "ok" }),
		];
		const [run] = runsOnly(buildProcessBlocks(malformed, () => -50, { turnLive: false }));
		expect(run.writes).toBe(1);
		expect(run.writtenFiles).toEqual([]);
		expect(run.cmds).toBe(1);
		expect(run.intentCategories).toEqual([]);
		expect(run.intentTargets).toEqual([]);
		expect(run.durationMs).toBeUndefined();
		expect(run.toolDurationMs).toBeUndefined();
	});
});
