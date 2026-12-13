import { describe, expect, it } from "vitest";
import {
	DEFAULT_OVERVIEW_ORDER,
	deriveOverviewOutputs,
	deriveOverviewProgress,
	isDefaultOverviewOrder,
	moveOverviewSection,
	resolveOverviewOrder,
	stripWorkspacePrefix,
} from "@/lib/overview-data";
import type { TrajEntry, WebMessage } from "@/lib/types";

describe("overview-data section ordering", () => {
	it("resolves saved order, drops unknown/duplicate sections, and restores missing ones", () => {
		expect(resolveOverviewOrder([])).toEqual(DEFAULT_OVERVIEW_ORDER);
		expect(resolveOverviewOrder(["outputs"])).toEqual(["environment", "progress", "outputs"]);
		expect(resolveOverviewOrder(["outputs", "context", "outputs", "environment"])).toEqual([
			"progress",
			"outputs",
			"environment",
		]);
		expect(resolveOverviewOrder(["outputs", "progress", "environment"])).toEqual([
			"outputs",
			"progress",
			"environment",
		]);
	});

	it("checks default order equality and moves sections safely", () => {
		expect(isDefaultOverviewOrder(DEFAULT_OVERVIEW_ORDER)).toBe(true);
		expect(isDefaultOverviewOrder(["progress", "environment", "outputs"])).toBe(false);

		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "environment", "outputs", true)).toEqual([
			"progress",
			"outputs",
			"environment",
		]);
		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "outputs", "environment", false)).toEqual([
			"outputs",
			"environment",
			"progress",
		]);
		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "progress", "progress", true)).toEqual(DEFAULT_OVERVIEW_ORDER);
		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "progress", "unknown" as never, true)).toEqual(DEFAULT_OVERVIEW_ORDER);
	});
});

describe("stripWorkspacePrefix", () => {
	it("strips POSIX and Windows workspace prefixes and leading dot-slash", () => {
		expect(stripWorkspacePrefix("/repo/app/src/a.ts", "/repo/app")).toBe("src/a.ts");
		expect(stripWorkspacePrefix("/repo/app/", "/repo/app")).toBe(".");
		expect(stripWorkspacePrefix("./src/a.ts", "/repo/app")).toBe("src/a.ts");
		expect(stripWorkspacePrefix("/other/place/file.ts", "/repo/app")).toBe("/other/place/file.ts");
		expect(stripWorkspacePrefix("D:\\Projects\\Demo\\src\\main.ts", "d:/projects/demo/")).toBe("src/main.ts");
		expect(stripWorkspacePrefix("/d/Projects/Demo/src/main.ts", "D:\\Projects\\Demo")).toBe("src/main.ts");
		expect(stripWorkspacePrefix("\\\\SERVER\\Share\\Repo\\src\\main.ts", "\\\\server\\share\\repo")).toBe("src/main.ts");
	});
});

describe("deriveOverviewProgress", () => {
	it("derives latest turn steps, statuses, workingMessage, and extension statuses", () => {
		const messages = [
			{
				role: "user",
				id: "u1",
				content: [{ type: "text", text: "turn 1" }],
			},
			{
				role: "assistant",
				id: "a1",
				content: [{ type: "toolCall", id: "old-tool", name: "read", arguments: { path: "old.ts" } }],
			},
			{
				role: "user",
				id: "u2",
				content: [{ type: "text", text: "turn 2" }],
			},
			{
				role: "assistant",
				id: "a2",
				content: [
					{ type: "toolCall", id: "t-done", name: "read", arguments: { path: "src/index.ts" } },
					{ type: "toolCall", id: "t-err", name: "bash", arguments: { command: "npm test" } },
					{ type: "toolCall", id: "t-run", name: "edit", arguments: { path: "src/app.ts" } },
				],
			},
			{
				role: "toolResult",
				id: "r1",
				content: [
					{ type: "toolResult", toolCallId: "t-done", text: "ok", isError: false },
					{ type: "toolResult", toolCallId: "t-err", text: "failed", isError: true },
				],
			},
		] as unknown as WebMessage[];

		const trajectory = [
			{ seq: 1, kind: "tool", ts: 100, toolCallId: "t-done", argSummary: "src/index.ts", timing: { durationMs: 45 } },
		] as unknown as TrajEntry[];

		const progress = deriveOverviewProgress({
			messages,
			tools: {
				"old-tool": { name: "read", args: { path: "old.ts" }, state: "done" },
				"t-run": { name: "edit", args: { path: "src/app.ts" }, state: "running", startedAt: 1000 },
				"t-live-only": { name: "grep", args: { pattern: "TODO" }, state: "running", startedAt: 1100 },
			},
			trajectory,
			isStreaming: true,
			workingMessage: "  正在重构概述面板  ",
			extensionStatuses: { mcp: "2 connected", blank: "   " },
		});

		expect(progress.isRunning).toBe(true);
		expect(progress.statusText).toBe("正在重构概述面板");
		expect(progress.extensions).toEqual([{ key: "mcp", text: "2 connected" }]);
		expect(progress.totalCount).toBe(4);
		expect(progress.doneCount).toBe(1);
		expect(progress.errorCount).toBe(1);
		expect(progress.runningCount).toBe(2);
		expect(progress.steps.map((s) => ({ id: s.id, status: s.status, hasTrajectory: s.hasTrajectory }))).toEqual([
			{ id: "t-done", status: "done", hasTrajectory: true },
			{ id: "t-err", status: "error", hasTrajectory: false },
			{ id: "t-run", status: "running", hasTrajectory: false },
			{ id: "t-live-only", status: "running", hasTrajectory: false },
		]);
		expect(progress.steps[0]?.durationMs).toBe(45);
	});

	it("never leaks prior turn done tools into a newly started streaming turn", () => {
		const messages = [
			{ role: "user", id: "u1", content: [{ type: "text", text: "first" }] },
			{ role: "assistant", id: "a1", content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } }] },
			{ role: "user", id: "u2", content: [{ type: "text", text: "second" }] },
		] as unknown as WebMessage[];

		const progress = deriveOverviewProgress({
			messages,
			tools: { t1: { name: "read", args: { path: "a.ts" }, state: "done" } },
			trajectory: [],
			isStreaming: true,
		});

		expect(progress.isRunning).toBe(true);
		expect(progress.steps).toEqual([]);
		expect(progress.totalCount).toBe(0);
	});

	it("leaves summary empty on missing args and relativizes step paths with cwd and symlink repoRoot", () => {
		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "t-noargs", name: "bash" },
					{ type: "toolCall", id: "t-cwd", name: "read", arguments: { path: "/tmp/repo/src/app.ts" } },
					{ type: "toolCall", id: "t-symlink", name: "edit", arguments: { file_path: "/private/tmp/repo/src/util.ts" } },
				],
			},
			{
				role: "toolResult",
				id: "tr1",
				content: [
					{ type: "toolResult", toolCallId: "t-noargs", text: "ok" },
					{ type: "toolResult", toolCallId: "t-cwd", text: "ok" },
					{ type: "toolResult", toolCallId: "t-symlink", text: "ok" },
				],
			},
		] as unknown as WebMessage[];

		const progress = deriveOverviewProgress({
			messages,
			tools: {},
			trajectory: [],
			isStreaming: false,
			cwd: "/tmp/repo",
			repoRoot: "/private/tmp/repo",
		});

		expect(progress.steps.map((s) => ({ id: s.id, summary: s.summary }))).toEqual([
			{ id: "t-noargs", summary: "" },
			{ id: "t-cwd", summary: "src/app.ts" },
			{ id: "t-symlink", summary: "src/util.ts" },
		]);
	});

	it("relativizes traj.argSummary against cwd and repoRoot while preserving URLs and shell commands", () => {
		const longRoot = "/Users/alice/workspaces/very-long-project-directory-name-exceeding-limit";
		const longFullPath = `${longRoot}/src/components/OverviewPanel.tsx`;
		const truncatedArgSummary = longFullPath.slice(0, 80);

		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "t-abs", name: "read", arguments: {} },
					{ type: "toolCall", id: "t-symlink", name: "edit", arguments: {} },
					{ type: "toolCall", id: "t-dot", name: "write", arguments: {} },
					{ type: "toolCall", id: "t-outside", name: "read", arguments: {} },
					{ type: "toolCall", id: "t-url", name: "web_fetch", arguments: {} },
					{ type: "toolCall", id: "t-shell", name: "bash", arguments: { command: "./build.sh --watch" } },
					{ type: "toolCall", id: "t-shell-root", name: "bash", arguments: { command: "/bin/ls /" } },
					{ type: "toolCall", id: "t-long", name: "read", arguments: { path: longFullPath } },
				],
			},
		] as unknown as WebMessage[];

		const trajectory = [
			{ seq: 1, kind: "tool", ts: 1, toolName: "read", toolCallId: "t-abs", argSummary: `${longRoot}/src/app.ts` },
			{ seq: 2, kind: "tool", ts: 2, toolName: "edit", toolCallId: "t-symlink", argSummary: "/private/tmp/repo/src/util.ts" },
			{ seq: 3, kind: "tool", ts: 3, toolName: "write", toolCallId: "t-dot", argSummary: "./src/new.ts" },
			{ seq: 4, kind: "tool", ts: 4, toolName: "read", toolCallId: "t-outside", argSummary: "/other/place/readme.md" },
			{ seq: 5, kind: "tool", ts: 5, toolName: "web_fetch", toolCallId: "t-url", argSummary: "https://github.com/Mouseww/Bambao" },
			{ seq: 6, kind: "tool", ts: 6, toolName: "bash", toolCallId: "t-shell", argSummary: "./build.sh --watch" },
			{ seq: 7, kind: "tool", ts: 7, toolName: "bash", toolCallId: "t-shell-root", argSummary: "/bin/ls /" },
			{ seq: 8, kind: "tool", ts: 8, toolName: "read", toolCallId: "t-long", argSummary: truncatedArgSummary },
		] as unknown as TrajEntry[];

		const progress = deriveOverviewProgress({
			messages,
			tools: {},
			trajectory,
			isStreaming: false,
			cwd: longRoot,
			repoRoot: "/private/tmp/repo",
		});

		expect(progress.steps.map((s) => ({ id: s.id, summary: s.summary }))).toEqual([
			{ id: "t-abs", summary: "src/app.ts" },
			{ id: "t-symlink", summary: "src/util.ts" },
			{ id: "t-dot", summary: "src/new.ts" },
			{ id: "t-outside", summary: "/other/place/readme.md" },
			{ id: "t-url", summary: "https://github.com/Mouseww/Bambao" },
			{ id: "t-shell", summary: "./build.sh --watch" },
			{ id: "t-shell-root", summary: "/bin/ls /" },
			{ id: "t-long", summary: "src/components/OverviewPanel.tsx" },
		]);
	});

	it("marks aborted/errored turns cleanly instead of leaving steps running after stream stops", () => {
		const abortedMessages = [
			{
				role: "assistant",
				id: "a1",
				stopReason: "aborted",
				content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "sleep 10" } }],
			},
		] as unknown as WebMessage[];

		const aborted = deriveOverviewProgress({
			messages: abortedMessages,
			tools: { t1: { name: "bash", args: { command: "sleep 10" }, state: "running" } },
			trajectory: [],
			isStreaming: false,
		});

		expect(aborted.isRunning).toBe(false);
		expect(aborted.turnOutcome).toBe("aborted");
		expect(aborted.steps).toEqual([
			expect.objectContaining({ id: "t1", status: "error" }),
		]);

		const erroredMessages = [
			{
				role: "assistant",
				id: "a2",
				stopReason: "error",
				content: [{ type: "toolCall", id: "t2", name: "read", arguments: { path: "missing.ts" } }],
			},
		] as unknown as WebMessage[];

		const errored = deriveOverviewProgress({
			messages: erroredMessages,
			tools: {},
			trajectory: [],
			isStreaming: false,
		});

		expect(errored.isRunning).toBe(false);
		expect(errored.turnOutcome).toBe("error");
		expect(errored.steps).toEqual([
			expect.objectContaining({ id: "t2", status: "error" }),
		]);
	});

	it("skips nested child calls during streaming and orphaned live tools when idle", () => {
		const messages = [
			{ role: "user", id: "u1", content: [{ type: "text", text: "go" }] },
			{
				role: "assistant",
				id: "a1",
				content: [{ type: "toolCall", id: "t-parent", name: "subagent", arguments: { task: "inspect" } }],
			},
		] as unknown as WebMessage[];

		const streaming = deriveOverviewProgress({
			messages,
			tools: {
				"t-parent": { name: "subagent", args: { task: "inspect" }, state: "running" },
				"t-child-prop": { name: "read", args: { path: "a.ts" }, state: "running", parentId: "t-parent" },
				"t-parent/nested": { name: "grep", args: { pattern: "x" }, state: "done" },
			},
			trajectory: [],
			isStreaming: true,
		});

		expect(streaming.steps.map((s) => s.id)).toEqual(["t-parent"]);
		expect(stripWorkspacePrefix("/src/app.ts", "/")).toBe("src/app.ts");

		const idle = deriveOverviewProgress({
			messages: [{ role: "user", id: "u2", content: [{ type: "text", text: "idle" }] }] as unknown as WebMessage[],
			tools: {
				"t-orphan": { name: "bash", args: { command: "ls" }, state: "running" },
			},
			trajectory: [],
			isStreaming: false,
		});

		expect(idle.isRunning).toBe(false);
		expect(idle.steps).toEqual([]);
	});

	it("falls back to message arguments when live tool args are empty and normalizes backslash paths only for path tools", () => {
		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "t-empty-live", name: "edit", arguments: { path: "/repo/src/app.ts" } },
					{ type: "toolCall", id: "t-win-rel", name: "read", arguments: {} },
					{ type: "toolCall", id: "t-grep-regex", name: "grep", arguments: { pattern: "\\bfoo\\b" } },
				],
			},
		] as unknown as WebMessage[];

		const trajectory = [
			{ seq: 1, kind: "tool", ts: 1, toolName: "read", toolCallId: "t-win-rel", argSummary: "src\\components\\AppShell.tsx" },
			{ seq: 2, kind: "tool", ts: 2, toolName: "grep", toolCallId: "t-grep-regex", argSummary: "\\bfoo\\b" },
		] as unknown as TrajEntry[];

		const progress = deriveOverviewProgress({
			messages,
			tools: {
				"t-empty-live": { name: "edit", args: {}, state: "done" },
			},
			trajectory,
			isStreaming: false,
			cwd: "/repo",
		});

		expect(progress.steps.map((s) => ({ id: s.id, summary: s.summary }))).toEqual([
			{ id: "t-empty-live", summary: "src/app.ts" },
			{ id: "t-win-rel", summary: "src/components/AppShell.tsx" },
			{ id: "t-grep-regex", summary: "\\bfoo\\b" },
		]);
	});

	it("tracks running and completed ! bashExecution commands in current turn progress", () => {
		const messages = [
			{ role: "user", id: "u1", content: [{ type: "text", text: "run dev" }], timestamp: 1 },
			{ role: "bashExecution", id: "b1", bash: { command: "npm run dev", output: "", running: true }, timestamp: 2 },
			{ role: "bashExecution", id: "b2", bash: { command: "npm run lint", output: "err", exitCode: 1 }, timestamp: 3 },
		] as unknown as WebMessage[];

		const progress = deriveOverviewProgress({
			messages,
			tools: {},
			trajectory: [],
			isStreaming: false,
		});

		expect(progress.isRunning).toBe(true);
		expect(progress.steps.map((s) => ({ id: s.id, name: s.name, summary: s.summary, status: s.status }))).toEqual([
			{ id: "b1", name: "bash", summary: "npm run dev", status: "running" },
			{ id: "b2", name: "bash", summary: "npm run lint", status: "error" },
		]);
	});
});

describe("deriveOverviewOutputs", () => {
	it("merges git files and session write/edit files, deduplicates paths, and counts patch lines", () => {
		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "w1", name: "write", arguments: { path: "/repo/src/created.ts" } },
					{ type: "toolCall", id: "e1", name: "edit", arguments: { path: "./src/changed.ts" } },
					{ type: "toolCall", id: "e-fail", name: "edit", arguments: { path: "/repo/src/failed.ts" } },
					{ type: "toolCall", id: "r1", name: "read", arguments: { path: "/repo/README.md" } },
				],
			},
			{
				role: "toolResult",
				id: "tr1",
				content: [
					{ type: "toolResult", toolCallId: "e1", text: "ok", patch: "@@ -1,2 +1,3 @@\n-old\n+new1\n+new2" },
					{ type: "toolResult", toolCallId: "e-fail", text: "not found", isError: true },
				],
			},
		] as unknown as WebMessage[];

		const result = deriveOverviewOutputs({
			cwd: "/repo",
			gitFiles: [
				{ path: "src/changed.ts", indexStatus: " ", workStatus: "M", kind: "modified" },
				{ path: "notes/todo.md", indexStatus: "A", workStatus: " ", kind: "added" },
				{ path: "draft.txt", indexStatus: " ", workStatus: "?", kind: "untracked" },
			],
			messages,
			tools: {
				w1: { name: "write", args: { path: "/repo/src/created.ts" }, state: "done", patch: "@@ -0,0 +1,2 @@\n+line1\n+line2" },
				"live-w": { name: "write", args: { path: "/repo/src/live.ts" }, state: "running" },
			},
		});

		expect(result.items).toEqual([
			{
				path: "src/changed.ts",
				fileName: "changed.ts",
				dirPath: "src",
				from: undefined,
				gitKind: "modified",
				diffMode: "worktree",
				counts: { add: 2, del: 1 },
				writtenInSession: true,
			},
			{
				path: "notes/todo.md",
				fileName: "todo.md",
				dirPath: "notes",
				from: undefined,
				gitKind: "added",
				diffMode: "staged",
				counts: undefined,
				writtenInSession: false,
			},
			{
				path: "draft.txt",
				fileName: "draft.txt",
				dirPath: "",
				from: undefined,
				gitKind: "untracked",
				diffMode: "untracked",
				counts: undefined,
				writtenInSession: false,
			},
			{
				path: "src/live.ts",
				fileName: "live.ts",
				dirPath: "src",
				counts: undefined,
				writtenInSession: true,
			},
			{
				path: "src/created.ts",
				fileName: "created.ts",
				dirPath: "src",
				counts: { add: 2, del: 0 },
				writtenInSession: true,
			},
		]);
		expect(result.totalAdd).toBe(4);
		expect(result.totalDel).toBe(1);
	});

	it("preserves case-distinct POSIX paths, normalizes ././ and symlink repoRoot, and counts +++/--- hunk lines accurately", () => {
		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "w1", name: "write", arguments: { path: "src/Button.tsx" } },
					{ type: "toolCall", id: "w2", name: "write", arguments: { path: "src/button.tsx" } },
					{ type: "toolCall", id: "e1", name: "edit", arguments: { path: "././src/app.ts" } },
					{ type: "toolCall", id: "e2", name: "edit", arguments: { path: "/private/tmp/repo/src/app.ts" } },
				],
			},
			{
				role: "toolResult",
				id: "tr1",
				content: [
					{
						type: "toolResult",
						toolCallId: "e1",
						text: "ok",
						patch: [
							"--- a/src/app.ts",
							"+++ b/src/app.ts",
							"@@ -1,3 +1,3 @@",
							"---old line",
							"+++new line",
							" unchanged",
							"@@ -10,1 +10,0 @@",
							"-removed tail",
						].join("\n"),
					},
				],
			},
		] as unknown as WebMessage[];

		const posix = deriveOverviewOutputs({
			cwd: "/tmp/repo",
			repoRoot: "/private/tmp/repo",
			gitFiles: [],
			messages,
			tools: {},
		});

		expect(posix.items).toHaveLength(3);
		expect([...posix.items.map((i) => i.path)].sort()).toEqual(["src/Button.tsx", "src/app.ts", "src/button.tsx"]);
		expect(posix.items.find((i) => i.path === "src/app.ts")?.counts).toEqual({ add: 1, del: 2 });

		const win = deriveOverviewOutputs({
			cwd: "C:\\repo",
			gitFiles: [{ path: "SRC/Button.tsx", indexStatus: " ", workStatus: "M", kind: "modified" }],
			messages: [
				{
					role: "assistant",
					id: "wa",
					content: [{ type: "toolCall", id: "we", name: "edit", arguments: { path: "C:\\repo\\src\\button.tsx" } }],
				},
			] as unknown as WebMessage[],
			tools: {},
		});

		expect(win.items).toHaveLength(1);
		expect(win.items[0]?.writtenInSession).toBe(true);
	});

	it("deduplicates monorepo subdirectory writes against repoRoot-relative gitFiles without masking outside files", () => {
		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "e1", name: "edit", arguments: { path: "/monorepo/apps/web/src/app.ts" } },
					{ type: "toolCall", id: "e2", name: "edit", arguments: { path: "src/local-only.ts" } },
					{ type: "toolCall", id: "e3", name: "write", arguments: { path: "/monorepo/packages/shared/util.ts" } },
					{ type: "toolCall", id: "e4", name: "write", arguments: { path: "/monorepo/packages/other/untracked-outside.ts" } },
				],
			},
			{
				role: "toolResult",
				id: "tr1",
				content: [
					{ type: "toolResult", toolCallId: "e1", text: "ok", patch: "@@ -1,1 +1,2 @@\n line1\n+line2" },
					{ type: "toolResult", toolCallId: "e3", text: "ok", patch: "@@ -1,1 +1,1 @@\n-old\n+new" },
				],
			},
		] as unknown as WebMessage[];

		const result = deriveOverviewOutputs({
			cwd: "/monorepo/apps/web",
			repoRoot: "/monorepo",
			gitFiles: [
				{ path: "apps/web/src/app.ts", indexStatus: " ", workStatus: "M", kind: "modified" },
				{ path: "packages/shared/util.ts", indexStatus: " ", workStatus: "M", kind: "modified" },
			],
			messages,
			tools: {
				e1: { name: "edit", args: {}, state: "done" },
			},
		});

		expect(result.items).toEqual([
			expect.objectContaining({ path: "apps/web/src/app.ts", writtenInSession: true, counts: { add: 1, del: 0 } }),
			expect.objectContaining({ path: "packages/shared/util.ts", writtenInSession: true, counts: { add: 1, del: 1 } }),
			expect.objectContaining({ path: "/monorepo/packages/other/untracked-outside.ts", writtenInSession: true }),
			expect.objectContaining({ path: "src/local-only.ts", writtenInSession: true }),
		]);
		expect(result.totalAdd).toBe(2);
		expect(result.totalDel).toBe(1);
	});
});
