import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recycleFixture } from "./fixtures/recycle";
import { readWorkspaceImage } from "../src/lib/files-service";
import {
	changesBetween,
	commitRound,
	fileContent,
	filePatch,
	hasRecordedSnapshot,
	isAvailable,
	listTree,
	parseLsTree,
	parseNameStatus,
	parseNumstat,
	parseRoundLog,
	parseRoundMessage,
	readRounds,
	recordWorkspaceChanges,
	workspaceKey,
} from "../src/lib/growth-service";

/** 低层提交显式传入已开启的记录开关；默认开启行为在 tracker/store 层验证。 */
const RECORD = { allowRecording: true };

const git = (cwd: string, args: string[], input?: string) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, input });

describe("growth-service parsers", () => {
	it("reads persisted chat ordinals while ignoring malformed round trailers", () => {
		expect(parseRoundMessage("question\n\nPiweb-Kind: round\nPiweb-Round: 7\n").roundNumber).toBe(7);
		for (const value of ["0", "-1", "2.5", "NaN"]) expect(parseRoundMessage(`question\n\nPiweb-Round: ${value}\n`).roundNumber).toBeUndefined();
	});
	it("parses name-status with renames", () => {
		const raw = ["A", "src/new.ts", "M", "README.md", "D", "old.txt", "R087", "a.ts", "b.ts", "T", "link", ""].join("\0");
		expect(parseNameStatus(raw)).toEqual([
			{ status: "A", path: "src/new.ts" },
			{ status: "M", path: "README.md" },
			{ status: "D", path: "old.txt" },
			{ status: "R", path: "b.ts", from: "a.ts" },
			{ status: "M", path: "link" },
		]);
	});

	it("parses numstat including binary and renames", () => {
		const raw = ["3\t1\tsrc/new.ts", "-\t-\timg.png", "0\t0\t", "a.ts", "b.ts", ""].join("\0");
		const m = parseNumstat(raw);
		expect(m.get("src/new.ts")).toEqual({ add: 3, del: 1, binary: false });
		expect(m.get("img.png")).toEqual({ add: 0, del: 0, binary: true });
		expect(m.get("b.ts")).toEqual({ add: 0, del: 0, binary: false });
	});

	it("preserves tabs in file paths so distinct numstat entries cannot overwrite each other", () => {
		const stats = parseNumstat("3\t1\ta\tfirst.ts\0" + "7\t2\ta\tsecond.ts\0");
		expect(stats.size).toBe(2);
		expect([...stats.values()].reduce((sum, entry) => sum + entry.add, 0)).toBe(10);
	});

	it("parses ls-tree blobs only", () => {
		const raw = ["100644 blob 0123456789abcdef0123456789abcdef01234567      12\tsrc/a b.ts", "160000 commit 0123456789abcdef0123456789abcdef01234567       -\tsub", ""].join("\0");
		expect(parseLsTree(raw)).toEqual([{ path: "src/a b.ts", size: 12 }]);
	});

	it("workspace keys are stable and case-insensitive on windows", () => {
		const a = workspaceKey("D:/AIApp/PiWeb");
		expect(a).toMatch(/^[a-z0-9-]+-[0-9a-f]{8}$/);
		if (process.platform === "win32") expect(workspaceKey("d:\\aiapp\\piweb")).toBe(a);
	});

	it("parses one git log stream of raw + numstat records, including empty commits, renames and binaries", () => {
		const h = (c: string) => c.repeat(40);
		const header = (commit: string, tree: string, parent: string, message: string) => `\x1e${[commit, tree, parent, "1791345318", message].join("\x1f")}\x1f\0`;
		const raw =
			header(h("a"), h("1"), "", "piweb: baseline\n\nPiweb-Kind: baseline\nPiweb-Session: s1.jsonl\n") +
			header(h("b"), h("2"), h("a"), "把按钮改红\n\nPiweb-Kind: round\nPiweb-Session: s1.jsonl\nPiweb-Prompts: e1,e2\nPiweb-Status: done\n") +
			`\n:100644 100644 ${h("3")} ${h("4")} M\0a.txt\0:000000 100644 ${h("0")} ${h("5")} A\0img.bin\0` +
			`:100644 100644 ${h("6")} ${h("6")} R100\0old.txt\0new.txt\0:000000 100644 ${h("0")} ${h("7")} A\0src/sp ace.ts\0` +
			"2\t1\ta.txt\0-\t-\timg.bin\0" + "0\t0\t\0old.txt\0new.txt\0" + "1\t0\tsrc/sp ace.ts\0" +
			header(h("c"), h("2"), h("b"), "piweb: round\n\nPiweb-Kind: round\nPiweb-Session: s1.jsonl\nPiweb-Status: aborted\n");
		const commits = parseRoundLog(raw);
		expect(commits.map((c) => [c.commit, c.parent, c.tree])).toEqual([[h("a"), null, h("1")], [h("b"), h("a"), h("2")], [h("c"), h("b"), h("2")]]);
		expect(commits[0].changes).toEqual([]);
		expect(commits[1].ts).toBe(1791345318000);
		expect(commits[1].changes).toEqual([
			{ status: "M", path: "a.txt", add: 2, del: 1 },
			{ status: "A", path: "img.bin", add: 0, del: 0, binary: true },
			{ status: "R", path: "new.txt", from: "old.txt", add: 0, del: 0 },
			{ status: "A", path: "src/sp ace.ts", add: 1, del: 0 },
		]);
		expect(commits[2].changes).toEqual([]);
		expect(parseRoundMessage(commits[1].message)).toEqual({ kind: "round", title: "把按钮改红", session: "s1.jsonl", promptIds: ["e1", "e2"], status: "done" });
		// 纯图片提问的默认标题还原成空，界面用自己的文案
		expect(parseRoundMessage(commits[2].message)).toMatchObject({ title: "", status: "aborted", promptIds: [] });
		expect(parseRoundMessage(commits[0].message)).toMatchObject({ kind: "baseline", title: "" });
	});
});

describe("growth-service rounds (real git)", () => {
	let tempDir = "";
	let work = "";
	let store = "";
	// Keep removed fixture contents until their parent is recycled at the end of the test.
	const retireFixture = (target: string) => fs.rename(target, path.join(tempDir, `retired-${randomUUID()}`));
	beforeEach(async (ctx) => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-growth-"));
		work = path.join(tempDir, "work");
		const agentDir = path.join(tempDir, "agent");
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		store = path.join(agentDir, "web-growth");
		await fs.mkdir(work, { recursive: true });
		if (!(await isAvailable())) ctx.skip("Git unavailable; no workspace-history assertions executed");
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		await recycleFixture(tempDir);
	});

	it("reads the original artifact image from its recorded tree, never the current disk file", async () => {
		const first = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
		const current = Buffer.concat([first, Buffer.from([1])]);
		await fs.writeFile(path.join(work, "plot.png"), first);
		await fs.writeFile(path.join(work, "invalid.png"), "plain text");
		const round = await recordWorkspaceChanges(work, path.join(tempDir, "plot.jsonl"), RECORD);
		await fs.writeFile(path.join(work, "plot.png"), current);
		await fs.writeFile(path.join(work, "new.png"), current);
		await expect(readWorkspaceImage(work, "plot.png", null, round!.tree)).resolves.toEqual({ bytes: first, mimeType: "image/png" });
		await expect(readWorkspaceImage(work, "new.png", null, round!.tree)).rejects.toThrow("snapshot image unavailable");
		await expect(readWorkspaceImage(work, "invalid.png", null, round!.tree)).rejects.toThrow(/content does not match/);
		await expect(readWorkspaceImage(work, "plot.png", null, "")).rejects.toThrow("snapshot image unavailable");
	});

	it("decodes BOM text and rejects malformed encodings in snapshot previews", async () => {
		const text = "中文历史文件😀\n";
		const fixtures = [
			{ name: "utf16le.txt", bytes: Buffer.concat([Buffer.from([255, 254]), Buffer.from(text, "utf16le")]), encoding: "utf-16le" },
			{ name: "utf16be.txt", bytes: Buffer.concat([Buffer.from([254, 255]), Buffer.from(text, "utf16le").swap16()]), encoding: "utf-16be" },
			{ name: "utf8.txt", bytes: Buffer.from(text), encoding: "utf-8" },
			{ name: "utf8-bom.txt", bytes: Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(text)]), encoding: "utf-8" },
		];
		const malformed = [
			{ name: "invalid-utf8.txt", bytes: Buffer.from([195, 40]) },
			{ name: "invalid-utf16.txt", bytes: Buffer.from([255, 254, 65]) },
			{ name: "invalid-surrogate.txt", bytes: Buffer.from([255, 254, 0, 216]) },
			{ name: "utf32.txt", bytes: Buffer.from([255, 254, 0, 0, 65, 0, 0, 0]) },
		];
		await Promise.all([...fixtures, ...malformed, { name: "binary.bin", bytes: Buffer.from([0, 1, 2, 3]) }]
			.map(({ name, bytes }) => fs.writeFile(path.join(work, name), bytes)));
		const round = await recordWorkspaceChanges(work, path.join(tempDir, "encodings.jsonl"), RECORD);
		for (const { name, bytes, encoding } of fixtures) {
			expect(await fileContent(work, round!.tree, name)).toEqual({ content: text, encoding, binary: false, truncated: false, size: bytes.length });
		}
		for (const { name, bytes } of malformed) {
			expect(await fileContent(work, round!.tree, name)).toEqual({ content: "", binary: false, encodingUnsupported: true, truncated: false, size: bytes.length });
		}
		expect(await fileContent(work, round!.tree, "binary.bin")).toEqual({ content: "", binary: true, truncated: false, size: 4 });
	}, 20_000);

	it("keeps truncated UTF8 and UTF16 snapshot previews on character boundaries", async () => {
		const maximum = 256 * 1024;
		const utf8Prefix = "a".repeat(maximum - 1);
		const utf16Prefix = "a".repeat((maximum - 4) / 2);
		const fixtures = [
			{ name: "utf16le.txt", bytes: Buffer.concat([Buffer.from([255, 254]), Buffer.from(`${utf16Prefix}😀tail`, "utf16le")]), content: utf16Prefix, encoding: "utf-16le" },
			{ name: "utf16be.txt", bytes: Buffer.concat([Buffer.from([254, 255]), Buffer.from(`${utf16Prefix}😀tail`, "utf16le").swap16()]), content: utf16Prefix, encoding: "utf-16be" },
			{ name: "utf8.txt", bytes: Buffer.from(`${utf8Prefix}中tail`), content: utf8Prefix, encoding: "utf-8" },
		];
		await Promise.all(fixtures.map(({ name, bytes }) => fs.writeFile(path.join(work, name), bytes)));
		const round = await recordWorkspaceChanges(work, path.join(tempDir, "encoding-boundaries.jsonl"), RECORD);
		for (const { name, bytes, content, encoding } of fixtures) {
			const { content: actual, ...metadata } = await fileContent(work, round!.tree, name);
			expect(actual === content, `${name}: preview must preserve complete characters`).toBe(true);
			expect(metadata).toEqual({ encoding, binary: false, truncated: true, size: bytes.length });
		}
	}, 20_000);

	it("commits one round per call with trailers, records user edits separately and serves diffs", async () => {
		git(work, ["init", "-q"]);
		const session = path.join(tempDir, "s1.jsonl");
		await fs.writeFile(path.join(work, "README.md"), "# hi\nline2\n");
		await fs.mkdir(path.join(work, "node_modules", "x"), { recursive: true });
		await fs.writeFile(path.join(work, "node_modules", "x", "index.js"), "ignored");

		const base = await recordWorkspaceChanges(work, session, RECORD);
		expect(base).toMatchObject({ kind: "baseline", initial: true, changes: [], parent: null });
		expect((await listTree(work, base!.tree)).map((f) => f.path)).toEqual(["README.md"]);
		// 没改动：不记「你的修改」
		expect(await recordWorkspaceChanges(work, session, RECORD)).toBeNull();

		await fs.mkdir(path.join(work, "src"), { recursive: true });
		await fs.writeFile(path.join(work, "src", "app.ts"), "export const a = 1;\n");
		await fs.writeFile(path.join(work, "README.md"), "# hi\nline2 changed\nline3\n");
		const r1 = await commitRound(work, { kind: "round", session, title: "把 README\t改一下", promptIds: ["e1", "bad id!"] }, RECORD);
		expect(r1).toMatchObject({ kind: "round", title: "把 README 改一下", promptIds: ["e1"], status: "done", parent: base!.commit, parentTree: base!.tree });
		expect(r1?.changes).toEqual([
			{ status: "M", path: "README.md", add: 2, del: 1 },
			{ status: "A", path: "src/app.ts", add: 1, del: 0 },
		]);
		expect(r1?.stats).toMatchObject({ added: 1, modified: 1, deleted: 0, add: 3, del: 1 });

		// 没有改动的一轮也提交（空 commit），轮号与对话一一对应
		const r2 = await commitRound(work, { kind: "round", session, title: "只是问个问题", status: "aborted" }, RECORD);
		expect(r2).toMatchObject({ kind: "round", status: "aborted", tree: r1!.tree, parent: r1!.commit, changes: [] });

		await retireFixture(path.join(work, "README.md"));
		await fs.rename(path.join(work, "src", "app.ts"), path.join(work, "src", "main.ts"));
		const user = await recordWorkspaceChanges(work, session, RECORD);
		expect(user?.kind).toBe("user");
		expect(user?.changes).toEqual([
			{ status: "D", path: "README.md", add: 0, del: 3 },
			{ status: "R", path: "src/main.ts", from: "src/app.ts", add: 0, del: 0 },
		]);

		const rounds = await readRounds(work, session);
		expect(rounds.map((r) => r.kind)).toEqual(["baseline", "round", "round", "user"]);
		expect(rounds.map((r) => r.commit)).toEqual([base!.commit, r1!.commit, r2!.commit, user!.commit]);
		expect(await readRounds(work, path.join(tempDir, "other.jsonl"))).toEqual([]);

		// 元信息全在 git 里：终端 git log 就能看到同样的历史
		const ref = `refs/piweb/rounds/${workspaceKey(work)}`;
		expect(git(work, ["log", "--format=%s", ref]).trim().split("\n")).toEqual(["piweb: workspace changes", "只是问个问题", "把 README 改一下", "piweb: baseline"]);
		expect(git(work, ["log", "-1", "--format=%B", r1!.commit])).toContain("Piweb-Prompts: e1\n");
		expect(await fs.stat(path.join(work, ".git", "piweb", "ledger.jsonl")).catch(() => null)).toBeNull();
		await expect(fs.stat(store)).rejects.toMatchObject({ code: "ENOENT" });

		expect(await changesBetween(work, base!.tree, user!.tree)).toEqual([
			{ status: "D", path: "README.md", add: 0, del: 2 },
			{ status: "A", path: "src/main.ts", add: 1, del: 0 },
		]);
		const patch = await filePatch(work, r1!.parentTree, r1!.tree, "README.md");
		expect(patch.patch).toContain("-line2");
		expect(patch.patch).toContain("+line2 changed");
		expect((await fileContent(work, r1!.tree, "README.md")).content).toBe("# hi\nline2 changed\nline3\n");
		await expect(fileContent(work, user!.tree, "README.md")).rejects.toThrow(/not found/);
	}, 30_000);

	it("reads the same timeline in a fresh module after concurrent first records", async () => {
		const session = path.join(tempDir, "fresh.jsonl");
		await fs.writeFile(path.join(work, "a.txt"), "a\nb\n");
		await fs.writeFile(path.join(work, "old.txt"), "keep me\n");
		const baselines = await Promise.all([
			recordWorkspaceChanges(work, session, RECORD),
			recordWorkspaceChanges(work, session, RECORD),
		]);
		expect(baselines.filter(Boolean)).toHaveLength(1);
		expect(await fs.readdir(store)).toHaveLength(1);
		await fs.writeFile(path.join(work, "a.txt"), "a\nB\nc\n");
		await fs.rename(path.join(work, "old.txt"), path.join(work, "new.txt"));
		await fs.writeFile(path.join(work, "img.bin"), Buffer.from([0, 1, 2, 3]));
		await commitRound(work, { kind: "round", session, title: "第一轮", promptIds: ["p1", "p2"] }, RECORD);
		await commitRound(work, { kind: "round", session, title: "第二轮（空）" }, RECORD);
		const live = await readRounds(work, session);

		const globals = globalThis as { __piWebGrowthRounds?: unknown };
		const saved = globals.__piWebGrowthRounds;
		delete globals.__piWebGrowthRounds;
		vi.resetModules();
		try {
			const fresh = await import("../src/lib/growth-service");
			const reread = await fresh.readRounds(work, session);
			// 只有提交时间精度不同（commit 只存到秒）
			const strip = (rounds: typeof live) => rounds.map(({ ts, ...rest }) => rest);
			expect(strip(reread)).toEqual(strip(live));
			expect(reread[1].changes).toEqual([
				{ status: "M", path: "a.txt", add: 2, del: 1 },
				{ status: "A", path: "img.bin", add: 0, del: 0, binary: true },
				{ status: "R", path: "new.txt", from: "old.txt", add: 0, del: 0 },
			]);
			expect(reread[1].promptIds).toEqual(["p1", "p2"]);
			expect(reread[2]).toMatchObject({ title: "第二轮（空）", changes: [], parentTree: reread[1].tree });
		} finally {
			globals.__piWebGrowthRounds = saved;
			vi.resetModules();
		}
	}, 30_000);

	it("re-parents onto a head another process committed first", async () => {
		git(work, ["init", "-q"]);
		const session = path.join(tempDir, "race.jsonl");
		await fs.writeFile(path.join(work, "a.txt"), "a\n");
		const base = await recordWorkspaceChanges(work, session, RECORD);
		const ref = `refs/piweb/rounds/${workspaceKey(work)}`;
		// 模拟另一个 PiWeb 进程：直接在链头后面挂一个 commit
		const env = { ...process.env, GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
		const other = execFileSync("git", ["-C", work, "commit-tree", base!.tree, "-p", base!.commit, "-m", "other process"], { encoding: "utf8", windowsHide: true, env }).trim();
		git(work, ["update-ref", ref, other, base!.commit]);

		await fs.writeFile(path.join(work, "a.txt"), "a\nb\n");
		const mine = await commitRound(work, { kind: "round", session, title: "mine" }, RECORD);
		expect(mine?.parent).toBe(other);
		expect(git(work, ["rev-parse", ref]).trim()).toBe(mine!.commit);
		expect((await readRounds(work)).map((r) => r.commit)).toEqual([base!.commit, other, mine!.commit]);
	}, 20_000);

	it("never creates a repository just to read", async () => {
		await fs.writeFile(path.join(work, "a.txt"), "a\n");
		expect(await readRounds(work, path.join(tempDir, "s.jsonl"))).toEqual([]);
		expect(await hasRecordedSnapshot(work)).toBe(false);
		await expect(fileContent(work, "1".repeat(40), "a.txt")).rejects.toMatchObject({ code: "not-found" });
		await expect(fs.stat(path.join(work, ".git"))).rejects.toMatchObject({ code: "ENOENT" });
		await expect(fs.stat(store)).rejects.toMatchObject({ code: "ENOENT" });
		// 已有仓库但还没有专用引用：同样只读
		git(work, ["init", "-q"]);
		expect(await readRounds(work)).toEqual([]);
		expect(await fs.stat(path.join(work, ".git", "piweb")).catch(() => null)).toBeNull();
	}, 20_000);

	it("indexes a workspace across multiple bounded batches", async () => {
		const session = path.join(tempDir, "large.jsonl");
		const files = Array.from({ length: 300 }, (_, index) => `file-${String(index).padStart(4, "0")}.txt`);
		for (let offset = 0; offset < files.length; offset += 100) {
			await Promise.all(files.slice(offset, offset + 100).map((name) => fs.writeFile(path.join(work, name), name)));
		}
		const base = await recordWorkspaceChanges(work, session, RECORD);
		expect(base?.initial).toBe(true);
		expect(await listTree(work, base!.tree)).toHaveLength(files.length);
		await fs.writeFile(path.join(work, files[0]), "changed");
		const changed = await commitRound(work, { kind: "round", session, title: "edit" }, RECORD);
		expect(changed?.changes).toEqual([{ status: "M", path: files[0], add: 1, del: 1 }]);
	}, 20_000);

	it("keeps snapshots outside a plain workspace and continues the same history after git init", async () => {
		const session = path.join(tempDir, "init.jsonl");
		await fs.writeFile(path.join(work, "a.txt"), "a\n");
		await expect(commitRound(work, { kind: "round", session })).rejects.toMatchObject({ code: "needs-consent" });
		await expect(fs.stat(store)).rejects.toMatchObject({ code: "ENOENT" });

		const base = await recordWorkspaceChanges(work, session, RECORD);
		expect(base?.initial).toBe(true);
		expect(await fs.readdir(work)).toEqual(["a.txt"]);
		const [storageDir] = await fs.readdir(store);
		const gitDir = path.join(store, storageDir);
		expect(git(gitDir, ["rev-parse", "--is-bare-repository"]).trim()).toBe("true");
		expect(git(gitDir, ["for-each-ref", "--format=%(refname)"]).trim()).toBe(`refs/piweb/rounds/${workspaceKey(work)}`);
		expect(await hasRecordedSnapshot(work)).toBe(true);
		expect((await listTree(work, base!.tree)).map((f) => f.path)).toEqual(["a.txt"]);

		git(work, ["init", "-q"]);
		await fs.writeFile(path.join(work, "a.txt"), "b\n");
		const round = await commitRound(work, { kind: "round", session }, RECORD);
		expect(round).toMatchObject({ parent: base!.commit, changes: [{ status: "M", path: "a.txt", add: 1, del: 1 }] });
		expect(git(work, ["for-each-ref", "refs/piweb/"])).toBe("");
		expect((await readRounds(work, session)).map((r) => r.commit)).toEqual([base!.commit, round!.commit]);
		expect((await fileContent(work, base!.tree, "a.txt")).content).toBe("a\n");
	}, 20_000);

	it("records a subdirectory with its own snapshots and leaves its parent repository untouched", async () => {
		const session = path.join(tempDir, "nested.jsonl");
		const parent = path.join(tempDir, "parent-repo");
		const sub = path.join(parent, "sub");
		await fs.mkdir(sub, { recursive: true });
		execFileSync("git", ["init", "-q", parent], { windowsHide: true });
		const parentRefsBefore = git(parent, ["for-each-ref"]);
		const parentIndexBefore = await fs.readFile(path.join(parent, ".git", "index")).catch(() => null);
		await fs.writeFile(path.join(sub, "inner.txt"), "inner\n");
		await fs.writeFile(path.join(parent, "outer.txt"), "outer\n");

		const base = await recordWorkspaceChanges(sub, session, RECORD);
		expect(base?.initial).toBe(true);
		await expect(fs.stat(path.join(sub, ".git"))).rejects.toMatchObject({ code: "ENOENT" });
		// 记录范围恰好是工作区：父仓库的 outer.txt 不出现
		expect((await listTree(sub, base!.tree)).map((f) => f.path)).toEqual(["inner.txt"]);
		// 父仓库零改动（无新引用、index 原样）
		expect(git(parent, ["for-each-ref"])).toBe(parentRefsBefore);
		const parentIndexAfter = await fs.readFile(path.join(parent, ".git", "index")).catch(() => null);
		expect(parentIndexAfter === null ? parentIndexBefore === null : parentIndexBefore !== null && parentIndexAfter.equals(parentIndexBefore)).toBe(true);
	}, 20_000);

	it("continues using a linked worktree's existing Git repository", async () => {
		git(work, ["init", "-q"]);
		git(work, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "root"]);
		const linked = path.join(tempDir, "linked");
		git(work, ["worktree", "add", "--quiet", "--detach", linked, "HEAD"]);
		const gitFile = path.join(linked, ".git");
		const link = await fs.readFile(gitFile, "utf8");
		const head = git(linked, ["rev-parse", "HEAD"]);
		await fs.writeFile(path.join(linked, "a.txt"), "a\n");
		const base = (await recordWorkspaceChanges(linked, "linked.jsonl", RECORD))!;
		const ref = `refs/piweb/rounds/${workspaceKey(linked)}`;
		expect(git(work, ["rev-parse", ref]).trim()).toBe(base.commit);
		expect(git(linked, ["rev-parse", "HEAD"])).toBe(head);
		expect(await fs.readFile(gitFile, "utf8")).toBe(link);
		expect((await readRounds(linked)).map((round) => round.commit)).toEqual([base.commit]);
		await expect(fs.stat(store)).rejects.toMatchObject({ code: "ENOENT" });
	}, 20_000);

	it("excludes application data when it is configured inside the workspace", async () => {
		const agentDir = path.join(work, "agent [data]");
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		await fs.mkdir(agentDir);
		await fs.writeFile(path.join(agentDir, "auth.json"), "{}");
		await fs.writeFile(path.join(work, "a.txt"), "a\n");
		const baseline = (await recordWorkspaceChanges(work, "local-data.jsonl", RECORD))!;
		expect((await listTree(work, baseline.tree)).map((entry) => entry.path)).toEqual(["a.txt"]);
		expect(await recordWorkspaceChanges(work, "local-data.jsonl", RECORD)).toBeNull();
	}, 20_000);

	it("preserves the workspace Git index across non-empty file/directory replacements", async () => {
		const session = path.join(tempDir, "type-replacements.jsonl");
		const target = path.join(work, "p");
		await fs.writeFile(target, "original file\n");
		execFileSync("git", ["init", "-q", work], { windowsHide: true });
		execFileSync("git", ["-C", work, "-c", "core.autocrlf=false", "add", "--", "p"], { windowsHide: true });
		const gitDir = path.join(work, ".git");
		const indexBefore = await fs.readFile(path.join(gitDir, "index"));
		const headBefore = await fs.readFile(path.join(gitDir, "HEAD"));
		const configBefore = await fs.readFile(path.join(gitDir, "config"));
		const entriesBefore = (await fs.readdir(gitDir, { recursive: true })).sort();

		const base = await recordWorkspaceChanges(work, session, RECORD);
		await retireFixture(target);
		await fs.mkdir(target);
		await fs.writeFile(path.join(target, "child.txt"), "different child contents\n");
		const directory = await commitRound(work, { kind: "round", session, title: "file to directory" }, RECORD);
		expect(directory?.parentTree).toBe(base!.tree);
		expect(directory?.changes).toEqual([
			{ status: "D", path: "p", add: 0, del: 1 },
			{ status: "A", path: "p/child.txt", add: 1, del: 0 },
		]);
		expect((await listTree(work, directory!.tree)).map((file) => file.path)).toEqual(["p/child.txt"]);

		await retireFixture(target);
		await fs.writeFile(target, "replacement file\n");
		const file = await commitRound(work, { kind: "round", session, title: "directory to file" }, RECORD);
		expect(file?.parentTree).toBe(directory!.tree);
		expect(file?.changes).toEqual([
			{ status: "A", path: "p", add: 1, del: 0 },
			{ status: "D", path: "p/child.txt", add: 0, del: 1 },
		]);
		expect((await listTree(work, file!.tree)).map((entry) => entry.path)).toEqual(["p"]);
		expect((await fileContent(work, base!.tree, "p")).content).toBe("original file\n");
		expect((await changesBetween(work, base!.tree, file!.tree))).toEqual([{ status: "M", path: "p", add: 1, del: 1 }]);
		expect(await recordWorkspaceChanges(work, session, RECORD)).toBeNull();
		// 用户仓库自身的 index / HEAD / config 一个字节都不能动
		expect((await fs.readFile(path.join(gitDir, "index"))).equals(indexBefore)).toBe(true);
		expect((await fs.readFile(path.join(gitDir, "HEAD"))).equals(headBefore)).toBe(true);
		expect((await fs.readFile(path.join(gitDir, "config"))).equals(configBefore)).toBe(true);
		// 新增条目只允许是 commit 对象、专用引用和 piweb 私有目录
		const entriesAfter = (await fs.readdir(gitDir, { recursive: true })).sort();
		const fresh = entriesAfter.filter((entry) => !entriesBefore.includes(entry));
		expect(fresh.every((entry) => /^(objects([\\/]|$)|refs[\\/]piweb([\\/]|$)|piweb([\\/]|$))/.test(entry))).toBe(true);
		expect(fresh.some((entry) => entry.startsWith("piweb"))).toBe(true);
	}, 30_000);

	it("removes all type conflicts before adding paths across multiple batches", async () => {
		const session = path.join(tempDir, "type-batches.jsonl");
		const names = Array.from({ length: 300 }, (_, index) => `p-${String(index).padStart(4, "0")}`);
		for (const name of names) await fs.writeFile(path.join(work, name), `original ${name}\n`);
		const base = await recordWorkspaceChanges(work, session, RECORD);
		for (const name of names) {
			await retireFixture(path.join(work, name));
			await fs.mkdir(path.join(work, name));
			await fs.writeFile(path.join(work, name, "child.txt"), `child ${name}\n`);
		}
		const directories = await commitRound(work, { kind: "round", session, title: "replace with directories" }, RECORD);
		expect((await listTree(work, directories!.tree)).map((file) => file.path)).toEqual(names.map((name) => `${name}/child.txt`));
		for (const name of names) {
			await retireFixture(path.join(work, name));
			await fs.writeFile(path.join(work, name), `replacement ${name}\n`);
		}
		const files = await commitRound(work, { kind: "round", session, title: "replace with files" }, RECORD);
		expect((await listTree(work, files!.tree)).map((file) => file.path)).toEqual(names);
		expect((await listTree(work, base!.tree)).map((file) => file.path)).toEqual(names);
		expect((await fileContent(work, base!.tree, names[0])).content).toBe(`original ${names[0]}\n`);
	}, 90_000);

	it("force-removes tracked paths replaced by symbolic links", async (context) => {
		const session = path.join(tempDir, "symlink-replacement.jsonl");
		const outside = path.join(tempDir, "outside.txt");
		const target = path.join(work, "p.txt");
		await fs.writeFile(outside, "must not snapshot linked contents\n");
		await fs.writeFile(target, "original\n");
		const base = await recordWorkspaceChanges(work, session, RECORD);
		await retireFixture(target);
		try {
			await fs.symlink(outside, target, "file");
		} catch (error) {
			if (process.platform === "win32" && ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) {
				context.skip("Windows file symlinks require Developer Mode or symlink privileges");
				return;
			}
			throw error;
		}
		const changed = await commitRound(work, { kind: "round", session, title: "file to symlink" }, RECORD);
		expect(changed?.changes).toEqual([{ status: "D", path: "p.txt", add: 0, del: 1 }]);
		expect(await listTree(work, changed!.tree)).toEqual([]);
		expect((await fileContent(work, base!.tree, "p.txt")).content).toBe("original\n");
		expect(await recordWorkspaceChanges(work, session, RECORD)).toBeNull();
	}, 20_000);

	it("removes a file replaced by a linked directory without snapshotting its target", async () => {
		const session = path.join(tempDir, "junction-replacement.jsonl");
		const outside = path.join(tempDir, "outside");
		const target = path.join(work, "p");
		await fs.mkdir(outside);
		await fs.writeFile(path.join(outside, "secret.txt"), "outside workspace\n");
		await fs.writeFile(target, "original\n");
		const base = await recordWorkspaceChanges(work, session, RECORD);
		await retireFixture(target);
		await fs.symlink(outside, target, process.platform === "win32" ? "junction" : "dir");
		const changed = await commitRound(work, { kind: "round", session, title: "file to linked directory" }, RECORD);
		expect(changed?.changes).toEqual([{ status: "D", path: "p", add: 0, del: 1 }]);
		expect(await listTree(work, changed!.tree)).toEqual([]);
		expect((await fileContent(work, base!.tree, "p")).content).toBe("original\n");
	}, 20_000);

	it("removes tracked content when a file becomes a directory", async () => {
		const session = path.join(tempDir, "type-change.jsonl");
		const target = path.join(work, "tracked.txt");
		await fs.writeFile(target, "original\n");
		const base = await recordWorkspaceChanges(work, session, RECORD);
		expect((await listTree(work, base!.tree)).map((file) => file.path)).toEqual(["tracked.txt"]);
		await retireFixture(target);
		await fs.mkdir(target);
		const changed = await commitRound(work, { kind: "round", session, title: "replace file" }, RECORD);
		expect(changed?.changes).toEqual([{ status: "D", path: "tracked.txt", add: 0, del: 1 }]);
		expect(await listTree(work, changed!.tree)).toEqual([]);
	}, 20_000);
	it("requires consent before recording in an existing repository", async () => {
		execFileSync("git", ["init", "--quiet", work]);
		await expect(recordWorkspaceChanges(work, "consent.jsonl")).rejects.toMatchObject({ code: "needs-consent" });
		expect(execFileSync("git", ["-C", work, "for-each-ref", "refs/piweb"], { encoding: "utf8" })).toBe("");
	});

	it("continues recording beyond 2000 history entries and retains the complete prior chain", async () => {
		git(work, ["init", "-q"]);
		const session = path.join(tempDir, "unlimited.jsonl");
		await fs.writeFile(path.join(work, "history.txt"), "initial\n");
		const base = await recordWorkspaceChanges(work, session, RECORD);
		const ref = `refs/piweb/rounds/${workspaceKey(work)}`;
		const entries = Array.from({ length: 2000 }, (_, index) => {
			const message = `turn ${index + 1}\n\nPiweb-Kind: round\nPiweb-Session: unlimited.jsonl\nPiweb-Round: ${index + 1}\n`;
			return `commit ${ref}\ncommitter PiWeb <piweb@localhost> ${1794000000 + index} +0000\ndata ${Buffer.byteLength(message)}\n${message}${index === 0 ? `from ${base!.commit}\n` : ""}\n`;
		});
		git(work, ["-c", "gc.auto=0", "fast-import", "--quiet"], entries.join(""));
		const priorHead = git(work, ["rev-parse", ref]).trim();
		expect(Number(git(work, ["rev-list", "--count", ref]).trim())).toBe(2001);
		await fs.writeFile(path.join(work, "history.txt"), "still recording\n");
		const recorded = await commitRound(work, { kind: "round", session, title: "after old limit", roundNumber: 2001 }, RECORD);
		expect(recorded).toMatchObject({ parent: priorHead, roundNumber: 2001, changes: [{ status: "M", path: "history.txt", add: 1, del: 1 }] });
		expect(Number(git(work, ["rev-list", "--count", ref]).trim())).toBe(2002);
		expect(git(work, ["merge-base", "--is-ancestor", base!.commit, ref])).toBe("");
		expect((await fileContent(work, base!.tree, "history.txt")).content).toBe("initial\n");
		expect(await readRounds(work, session)).toHaveLength(2002);
		expect(git(work, ["for-each-ref", "refs/heads/"])).toBe("");
	}, 30_000);
	it("records oversized metadata and other edits, preserving historical contents across shrink and deletion", async () => {
		const target = path.join(work, "growing.txt");
		await fs.writeFile(target, "small");
		const base = await recordWorkspaceChanges(work, "large.jsonl", RECORD);
		const size = 1024 * 1024 + 1;
		await fs.writeFile(target, Buffer.alloc(size));
		await fs.writeFile(path.join(work, "other.txt"), "other");
		const next = (await commitRound(work, { kind: "round", session: "large.jsonl" }, RECORD))!;
		expect(next.changes).toMatchObject([{ path: "growing.txt", status: "M", contentOmitted: true }, { path: "other.txt", status: "A" }]);
		expect(await fileContent(work, base!.tree, "growing.txt")).toMatchObject({ content: "small" });
		expect(await fileContent(work, next.tree, "growing.txt")).toMatchObject({ contentOmitted: true, size });
		expect(await listTree(work, next.tree)).toContainEqual({ path: "growing.txt", size, contentOmitted: true });
		expect(await filePatch(work, base!.tree, next.tree, "growing.txt")).toMatchObject({ contentOmitted: true, patch: "" });
		expect(await recordWorkspaceChanges(work, "large.jsonl", RECORD)).toBeNull();
		await fs.writeFile(target, "short again");
		const shrunk = (await recordWorkspaceChanges(work, "large.jsonl", RECORD))!;
		expect(shrunk.changes).toMatchObject([{ status: "M", previousContentOmitted: true }]);
		expect(await fileContent(work, shrunk.tree, "growing.txt")).toMatchObject({ content: "short again" });
		await fs.writeFile(target, Buffer.alloc(size + 1));
		await recordWorkspaceChanges(work, "large.jsonl", RECORD);
		await retireFixture(target);
		expect((await recordWorkspaceChanges(work, "large.jsonl", RECORD))?.changes).toMatchObject([{ status: "D", previousContentOmitted: true }]);
	});

	it("recovers a failed publication and records the retried turn exactly once", async () => {
		git(work, ["init", "-q"]);
		const file = path.join(work, "code.ts");
		await fs.writeFile(file, "old\n");
		const base = (await recordWorkspaceChanges(work, "retry.jsonl", RECORD))!;
		const ref = `refs/piweb/rounds/${workspaceKey(work)}`;
		const lock = path.join(work, ".git", ref + ".lock");
		await fs.writeFile(file, "new\n");
		await fs.writeFile(lock, "fixture");
		const meta = { kind: "round" as const, session: "retry.jsonl", promptIds: ["prompt-1"] };
		await expect(commitRound(work, meta, RECORD)).rejects.toThrow(/update-ref/);
		expect(git(work, ["rev-parse", ref]).trim()).toBe(base.commit);
		expect((await fileContent(work, base.tree, "code.ts")).content).toBe("old\n");
		await retireFixture(lock);
		const next = (await commitRound(work, meta, RECORD))!;
		expect(next).toMatchObject({ parent: base.commit, changes: [{ path: "code.ts", status: "M", add: 1, del: 1 }] });
		expect(await commitRound(work, meta, RECORD)).toBeNull();
		expect(await recordWorkspaceChanges(work, "retry.jsonl", RECORD)).toBeNull();
		expect(git(work, ["rev-list", "--count", ref]).trim()).toBe("2");
	});

	it("prunes tracked paths that become excluded by .gitignore or internal excludes without deleting workspace files", async () => {
		const session = path.join(tempDir, "prune.jsonl");
		await fs.writeFile(path.join(work, "keep.txt"), "keep\n");
		await fs.mkdir(path.join(work, "generated"), { recursive: true });
		await fs.writeFile(path.join(work, "generated", "cache.bin"), "cached\n");
		const base = await recordWorkspaceChanges(work, session, RECORD);
		expect((await listTree(work, base!.tree)).map((item) => item.path)).toEqual(["generated/cache.bin", "keep.txt"]);

		await fs.writeFile(path.join(work, ".gitignore"), "generated/\n");
		await fs.writeFile(path.join(work, "keep.txt"), "keep v2\n");
		const next = await commitRound(work, { kind: "round", session, title: "ignore generated" }, RECORD);
		expect((await listTree(work, next!.tree)).map((item) => item.path).sort()).toEqual([".gitignore", "keep.txt"]);
		expect(await fs.readFile(path.join(work, "generated", "cache.bin"), "utf8")).toBe("cached\n");
	}, 20_000);
});
