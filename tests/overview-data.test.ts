import { describe, expect, it } from "vitest";
import {
	DEFAULT_OVERVIEW_ORDER,
	deriveOverviewOutputs,
	isDefaultOverviewOrder,
	moveOverviewSection,
	resolveOverviewOrder,
	stripWorkspacePrefix,
} from "@/lib/overview-data";
import type { WebMessage } from "@/lib/types";

describe("overview-data section ordering", () => {
	it("resolves saved order, drops unknown/legacy progress sections, and restores missing ones", () => {
		expect(resolveOverviewOrder([])).toEqual(DEFAULT_OVERVIEW_ORDER);
		expect(resolveOverviewOrder(["outputs"])).toEqual(["environment", "outputs"]);
		expect(resolveOverviewOrder(["outputs", "context", "progress", "outputs", "environment"])).toEqual([
			"outputs",
			"environment",
		]);
	});

	it("checks default order equality and moves sections safely", () => {
		expect(isDefaultOverviewOrder(DEFAULT_OVERVIEW_ORDER)).toBe(true);
		expect(isDefaultOverviewOrder(["outputs", "environment"])).toBe(false);

		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "environment", "outputs", true)).toEqual([
			"outputs",
			"environment",
		]);
		expect(moveOverviewSection(["outputs", "environment"], "environment", "outputs", false)).toEqual([
			"environment",
			"outputs",
		]);
		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "outputs", "outputs", true)).toEqual(DEFAULT_OVERVIEW_ORDER);
		expect(moveOverviewSection(DEFAULT_OVERVIEW_ORDER, "outputs", "unknown" as never, true)).toEqual(DEFAULT_OVERVIEW_ORDER);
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
		expect(stripWorkspacePrefix("/src/app.ts", "/")).toBe("src/app.ts");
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
