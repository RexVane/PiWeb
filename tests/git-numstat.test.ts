/**
 * git-service 增删行统计（insertions / deletions）：
 * - 口径为相对 HEAD 的 staged + unstaged 变动（git diff --numstat HEAD）
 * - untracked 不计行数，二进制 `-` 跳过
 * - 无 HEAD 的空仓库退回 git diff --numstat（并叠加 --cached）
 * - 非 git 仓库返回 0/0，不破坏既有字段
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitInfo } from "../src/lib/git-service";
import { recycleFixture } from "./fixtures/recycle";

function gitIn(cwd: string) {
	return (...args: string[]) =>
		execFileSync(
			"git",
			["-C", cwd, "-c", "core.autocrlf=false", "-c", "user.name=test", "-c", "user.email=test@example.test", ...args],
			{ windowsHide: true, encoding: "utf8" },
		);
}

describe("gitInfo line stats (insertions / deletions)", () => {
	it("returns 0/0 for a non-git directory without losing existing fields", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-numstat-nongit-"));
		try {
			const info = await gitInfo(dir);
			expect(info).toMatchObject({ available: true, isRepo: false, root: null, insertions: 0, deletions: 0 });
			expect(info.statusError).toBeUndefined();
		} finally {
			await recycleFixture(dir);
		}
	}, 15_000);

	it("counts staged and unstaged changes relative to HEAD, ignores untracked, and resets after commit", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-numstat-repo-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "main");
			await fs.writeFile(path.join(dir, "base.txt"), "a\nb\nc\n");
			git("add", "base.txt");
			git("commit", "-q", "-m", "base");

			// 干净工作区
			expect(await gitInfo(dir)).toMatchObject({ isRepo: true, insertions: 0, deletions: 0 });

			// 工作区改动：删 b，加 d（+1 -1）
			await fs.writeFile(path.join(dir, "base.txt"), "a\nc\nd\n");
			// 已暂存的新文件（+2）
			await fs.writeFile(path.join(dir, "staged.txt"), "s1\ns2\n");
			git("add", "staged.txt");
			// 未跟踪文件：只计入 counts.total，不计行数
			await fs.writeFile(path.join(dir, "untracked.txt"), "u1\nu2\nu3\nu4\n");

			const info = await gitInfo(dir);
			expect(info.insertions).toBe(3);
			expect(info.deletions).toBe(1);
			expect(info.counts).toMatchObject({ total: 3, staged: 1, unstaged: 1, untracked: 1 });
			expect(info.statusError).toBeUndefined();

			// summaryOnly 也返回相同的行数统计
			const summary = await gitInfo(dir, true);
			expect(summary).toMatchObject({ insertions: 3, deletions: 1 });
			expect(summary.files).toEqual([]);

			// 提交后归零
			git("add", "-A");
			git("commit", "-q", "-m", "commit all");
			expect(await gitInfo(dir)).toMatchObject({ insertions: 0, deletions: 0 });
		} finally {
			await recycleFixture(dir);
		}
	}, 30_000);

	it("skips binary files (numstat '-') while still counting text changes", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-numstat-binary-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "main");
			await fs.writeFile(path.join(dir, "text.txt"), "one\n");
			await fs.writeFile(path.join(dir, "bin.dat"), Buffer.from([0, 1, 2, 10]));
			git("add", "-A");
			git("commit", "-q", "-m", "base");

			await fs.writeFile(path.join(dir, "text.txt"), "one\ntwo\n");
			await fs.writeFile(path.join(dir, "bin.dat"), Buffer.from([0, 9, 9, 9, 10]));
			const info = await gitInfo(dir);
			expect(info.files.map((f) => f.path).sort()).toEqual(["bin.dat", "text.txt"]);
			expect(info.insertions).toBe(1);
			expect(info.deletions).toBe(0);
		} finally {
			await recycleFixture(dir);
		}
	}, 30_000);

	it("handles an unborn HEAD (no commits yet) via git diff --numstat and --cached", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-numstat-unborn-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "main");
			await fs.writeFile(path.join(dir, "new.txt"), "l1\nl2\n");
			git("add", "new.txt");
			const stagedOnly = await gitInfo(dir);
			expect(stagedOnly).toMatchObject({ isRepo: true, insertions: 2, deletions: 0 });
			expect(stagedOnly.statusError).toBeUndefined();

			// 工作区继续追加一行（unstaged）叠加在暂存内容之上
			await fs.writeFile(path.join(dir, "new.txt"), "l1\nl2\nl3\n");
			// 未跟踪文件不计
			await fs.writeFile(path.join(dir, "untracked.txt"), "x\ny\nz\n");
			const info = await gitInfo(dir);
			expect(info.insertions).toBe(3);
			expect(info.deletions).toBe(0);
			expect(info.counts).toMatchObject({ untracked: 1 });
		} finally {
			await recycleFixture(dir);
		}
	}, 30_000);
});
