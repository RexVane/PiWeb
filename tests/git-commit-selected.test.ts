/**
 * 仅提交勾选文件（commitSelected）：
 * - git commit --only + 字面 pathspec，只提交勾选路径，不污染未勾选/已暂存/部分暂存内容
 * - 未跟踪文件、重命名、首次提交（无 HEAD）与失败回滚
 * - 拒绝目录、通配、越界、分支不匹配等输入
 * - 提交后可选推送及部分失败
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitCommitSelected, gitInfo, GitActionError } from "../src/lib/git-service";
import { POST } from "../src/app/api/git/route";
import { recycleFixture } from "./fixtures/recycle";

const HOST = "127.0.0.1:30141";
const TEST_NAME = "Test User";
const TEST_EMAIL = "test@example.com";

function gitIn(cwd: string) {
	return (...args: string[]) =>
		execFileSync(
			"git",
			["-C", cwd, "-c", "core.autocrlf=false", "-c", `user.name=${TEST_NAME}`, "-c", `user.email=${TEST_EMAIL}`, ...args],
			{ windowsHide: true, encoding: "utf8" },
		).trim();
}

/** 临时仓库本地身份/签名/换行配置：生产函数执行 git 时不带 -c，也不应依赖全局或系统配置 */
function configureLocalRepo(cwd: string): void {
	const git = gitIn(cwd);
	git("config", "user.name", TEST_NAME);
	git("config", "user.email", TEST_EMAIL);
	git("config", "core.autocrlf", "false");
	git("config", "commit.gpgsign", "false");
}

async function initRepo(prefix: string, branch = "main"): Promise<{ dir: string; git: (...args: string[]) => string }> {
	const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
	const git = gitIn(dir);
	git("init", "-q", "-b", branch);
	configureLocalRepo(dir);
	return { dir, git };
}

function postGit(payload: Record<string, unknown>): Request {
	return new Request(`http://${HOST}/api/git`, {
		method: "POST",
		headers: { origin: `http://${HOST}`, "sec-fetch-site": "same-origin", "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
}

function statusOf(git: (...args: string[]) => string): string[] {
	const raw = git("status", "--porcelain=v2");
	return raw ? raw.split(/\r?\n/).sort() : [];
}

describe("gitCommitSelected", () => {
	it("commits only the selected files and preserves unselected staged, partial-staged and untracked changes", async () => {
		const { dir, git } = await initRepo("piweb-git-sel-basic-");
		try {
			await fs.writeFile(path.join(dir, "a.txt"), "l1\nl2\nl3\nl4\nl5\n");
			await fs.writeFile(path.join(dir, "b.txt"), "b1\nb2\nb3\n");
			await fs.writeFile(path.join(dir, "c.txt"), "c1\n");
			git("add", "-A");
			git("commit", "-q", "-m", "base");

			// b.txt：部分暂存（B1 已暂存，B3 仅在工作区），且未勾选
			await fs.writeFile(path.join(dir, "b.txt"), "B1\nb2\nb3\n");
			git("add", "b.txt");
			await fs.writeFile(path.join(dir, "b.txt"), "B1\nb2\nB3\n");
			// a.txt：勾选，仅工作区修改；new.txt：勾选的新文件；keep.txt：未勾选的新文件
			await fs.writeFile(path.join(dir, "a.txt"), "A1\nl2\nl3\nl4\nl5\n");
			await fs.writeFile(path.join(dir, "new.txt"), "n1\nn2\n");
			await fs.writeFile(path.join(dir, "keep.txt"), "k\n");

			const result = await gitCommitSelected(dir, ["a.txt", "new.txt"], "feat: selected", { branch: "main" });
			expect(result.hash).toMatch(/^[0-9a-f]{7,}$/);
			expect(result.summary).toBe("feat: selected");
			expect(result.pushed).toBeUndefined();
			expect(result.pushError).toBeUndefined();

			const committedFiles = git("show", "--name-only", "--format=", "HEAD").split(/\r?\n/).filter(Boolean).sort();
			expect(committedFiles).toEqual(["a.txt", "new.txt"]);
			expect(git("show", "HEAD:new.txt")).toBe("n1\nn2");

			// 未勾选的 b.txt 保持部分暂存：索引里只有 B1，工作区还有 B3
			expect(git("diff", "--cached", "--", "b.txt")).toContain("+B1");
			expect(git("diff", "--cached", "--", "b.txt")).not.toContain("+B3");
			expect(git("diff", "--", "b.txt")).toContain("+B3");
			const status = statusOf(git);
			expect(status).toHaveLength(2);
			expect(status[0]).toMatch(/^1 MM .* b\.txt$/);
			expect(status[1]).toBe("? keep.txt");
			expect(git("show", "HEAD:b.txt")).toBe("b1\nb2\nb3");

			const info = await gitInfo(dir);
			expect(info.files.map((file) => file.path).sort()).toEqual(["b.txt", "keep.txt"]);
			// 仓库没有远端：base + 本次提交都算未推送
			expect(info.unpublished).toBe(2);

			// 路由：commitSelected 返回 hash/summary/info，且不再包含 c.txt
			await fs.writeFile(path.join(dir, "c.txt"), "c2\n");
			const response = await POST(postGit({ action: "commitSelected", cwd: dir, paths: ["c.txt"], message: "route commit", push: false, branch: "main" }));
			expect(response.status).toBe(200);
			const payload = await response.json();
			expect(payload.success).toBe(true);
			expect(payload.data).toMatchObject({ summary: "route commit", info: { isRepo: true } });
			expect(payload.data.hash).toMatch(/^[0-9a-f]{7,}$/);
			expect(payload.data.pushed).toBeUndefined();
			expect(payload.data.info.files.map((file: { path: string }) => file.path).sort()).toEqual(["b.txt", "keep.txt"]);
			expect(payload.data.info.commits[0].subject).toBe("route commit");
			expect(git("show", "--name-only", "--format=", "HEAD")).toBe("c.txt");

			// 路由错误：通配路径被拒绝且不产生提交
			const headBefore = git("rev-parse", "HEAD");
			const bad = await POST(postGit({ action: "commitSelected", cwd: dir, paths: ["*"], message: "wildcard", push: false, branch: "main" }));
			expect(bad.status).toBe(400);
			const badJson = await bad.json();
			expect(badJson.success).toBe(false);
			expect(typeof badJson.error).toBe("string");
			expect(git("rev-parse", "HEAD")).toBe(headBefore);
		} finally {
			await recycleFixture(dir);
		}
	}, 90_000);

	it("commits staged renames with their old path and treats bracket filenames literally", async () => {
		const { dir, git } = await initRepo("piweb-git-sel-rename-");
		try {
			await fs.writeFile(path.join(dir, "old.txt"), "1\n2\n3\n4\n");
			await fs.writeFile(path.join(dir, "a1.txt"), "one\n");
			git("add", "-A");
			git("commit", "-q", "-m", "base");

			git("mv", "old.txt", "new.txt");
			await fs.writeFile(path.join(dir, "new.txt"), "1\n2\n3\n4\n5\n");
			// 未勾选改动 + 名称含方括号的新文件
			await fs.writeFile(path.join(dir, "a1.txt"), "one changed\n");
			await fs.writeFile(path.join(dir, "a[1].txt"), "bracket\n");

			// 只传新路径，服务端自动补上旧路径完成重命名；a[1].txt 按字面提交，不会展开去匹配 a1.txt
			const result = await gitCommitSelected(dir, ["new.txt", "a[1].txt"], "rename and literal");
			expect(result.summary).toBe("rename and literal");
			expect(git("show", "HEAD:new.txt")).toBe("1\n2\n3\n4\n5");
			expect(git("show", "HEAD:a[1].txt")).toBe("bracket");
			expect(git("show", "HEAD:a1.txt")).toBe("one");
			await expect(fs.access(path.join(dir, "old.txt"))).rejects.toThrow();
			expect(git("ls-tree", "--name-only", "HEAD").split(/\r?\n/).sort()).toEqual(["a1.txt", "a[1].txt", "new.txt"]);
			const status = statusOf(git);
			expect(status).toHaveLength(1);
			expect(status[0]).toMatch(/^1 \.M .* a1\.txt$/);
		} finally {
			await recycleFixture(dir);
		}
	}, 90_000);

	it("creates the first commit on an unborn branch and commits already-staged new files without touching others", async () => {
		const { dir, git } = await initRepo("piweb-git-sel-unborn-");
		try {
			await fs.writeFile(path.join(dir, "selected.txt"), "sel1\nsel2\n");
			await fs.writeFile(path.join(dir, "staged-other.txt"), "other\n");
			git("add", "staged-other.txt");
			await fs.writeFile(path.join(dir, "untracked-other.txt"), "u\n");

			const first = await gitCommitSelected(dir, ["selected.txt"], "first commit", { branch: "main" });
			expect(first.summary).toBe("first commit");
			expect(git("show", "--name-only", "--format=", "HEAD")).toBe("selected.txt");
			expect(git("show", "HEAD:selected.txt")).toBe("sel1\nsel2");
			let status = statusOf(git);
			expect(status).toHaveLength(2);
			expect(status[0]).toMatch(/^1 A\. .* staged-other\.txt$/);
			expect(status[1]).toBe("? untracked-other.txt");

			// 已暂存的新文件（A 状态）也能单独提交，其余未跟踪文件保持原样
			const second = await gitCommitSelected(dir, ["staged-other.txt"], "second commit");
			expect(second.summary).toBe("second commit");
			expect(git("show", "--name-only", "--format=", "HEAD")).toBe("staged-other.txt");
			status = statusOf(git);
			expect(status).toEqual(["? untracked-other.txt"]);
		} finally {
			await recycleFixture(dir);
		}
	}, 90_000);

	it("rejects invalid paths, globs, directories, traversal and branch mismatches without changing the repo", async () => {
		const { dir, git } = await initRepo("piweb-git-sel-reject-");
		try {
			await fs.mkdir(path.join(dir, "sub"));
			await fs.writeFile(path.join(dir, "a.txt"), "a\n");
			await fs.writeFile(path.join(dir, "sub", "tracked.txt"), "t\n");
			git("add", "-A");
			git("commit", "-q", "-m", "base");
			await fs.writeFile(path.join(dir, "a.txt"), "a2\n");
			await fs.writeFile(path.join(dir, "sub", "tracked.txt"), "t2\n");
			await fs.writeFile(path.join(dir, "b.txt"), "b\n");
			await fs.writeFile(path.join(dir, "sub", "untracked.txt"), "u\n");
			git("add", "b.txt");

			const headBefore = git("rev-parse", "HEAD");
			const statusBefore = statusOf(git);
			const absolute = path.join(dir, "a.txt");
			const cases: Array<{ paths: unknown; message?: unknown; branch?: unknown; status: number }> = [
				{ paths: [], status: 400 },
				{ paths: "a.txt", status: 400 },
				{ paths: [123], status: 400 },
				{ paths: ["*"], status: 400 },
				{ paths: ["*.txt"], status: 400 },
				{ paths: ["sub"], status: 400 },
				{ paths: ["sub/"], status: 400 },
				{ paths: ["../outside.txt"], status: 400 },
				{ paths: [absolute], status: 400 },
				{ paths: ["C:\\Windows\\win.ini"], status: 400 },
				{ paths: ["-a"], status: 400 },
				{ paths: ["./a.txt"], status: 400 },
				{ paths: ["a.txt/"], status: 400 },
				{ paths: ["a.txt", "missing.txt"], status: 409 },
				{ paths: ["a.txt"], branch: "other-branch", status: 409 },
				{ paths: ["a.txt"], message: "   ", status: 400 },
			];
			for (const item of cases) {
				await expect(
					gitCommitSelected(dir, item.paths, item.message ?? "should fail", { branch: item.branch }),
					JSON.stringify(item),
				).rejects.toMatchObject({ name: "GitActionError", status: item.status });
				expect(git("rev-parse", "HEAD"), JSON.stringify(item)).toBe(headBefore);
				expect(statusOf(git), JSON.stringify(item)).toEqual(statusBefore);
			}

			// 目录与通配不会隐式提交其它文件；正确分支与具体文件才成功
			const ok = await gitCommitSelected(dir, ["a.txt"], "only a", { branch: "main" });
			expect(ok.summary).toBe("only a");
			expect(git("show", "--name-only", "--format=", "HEAD")).toBe("a.txt");
			expect(git("show", "HEAD:sub/tracked.txt")).toBe("t");
			await expect(fs.access(path.join(dir, "b.txt"))).resolves.toBeUndefined();
			const statusAfter = statusOf(git);
			expect(statusAfter.some((line) => line.endsWith(" b.txt") && line.includes("A."))).toBe(true);
			expect(statusAfter.some((line) => line.includes("sub/tracked.txt") && line.includes(".M"))).toBe(true);
			expect(statusAfter).toContain("? sub/untracked.txt");
		} finally {
			await recycleFixture(dir);
		}
	}, 120_000);

	it("rolls back intent-to-add entries when the commit hook fails and keeps staged changes intact", async () => {
		const { dir, git } = await initRepo("piweb-git-sel-hook-");
		try {
			await fs.writeFile(path.join(dir, "tracked.txt"), "t1\n");
			await fs.writeFile(path.join(dir, "staged.txt"), "s1\n");
			git("add", "-A");
			git("commit", "-q", "-m", "base");

			await fs.writeFile(path.join(dir, "tracked.txt"), "t2\n");
			await fs.writeFile(path.join(dir, "staged.txt"), "s2\n");
			git("add", "staged.txt");
			await fs.writeFile(path.join(dir, "new.txt"), "n\n");

			// 显式指定本测试仓库的 hooks 目录，避免被用户级 core.hooksPath 覆盖
			const hooksDir = path.join(dir, ".git", "hooks");
			git("config", "core.hooksPath", hooksDir.replace(/\\/g, "/"));
			const hook = path.join(hooksDir, "pre-commit");
			await fs.mkdir(hooksDir, { recursive: true });
			await fs.writeFile(hook, "#!/bin/sh\nexit 1\n");
			// POSIX 上 Git 只执行带可执行位的钩子；Windows 由 Git for Windows 通过 sh 运行
			if (process.platform !== "win32") await fs.chmod(hook, 0o755);

			const headBefore = git("rev-parse", "HEAD");
			const statusBefore = statusOf(git);
			await expect(gitCommitSelected(dir, ["tracked.txt", "new.txt"], "hook rejects")).rejects.toBeInstanceOf(GitActionError);
			expect(git("rev-parse", "HEAD")).toBe(headBefore);
			// new.txt 的 intent-to-add 已回滚为未跟踪，staged.txt 仍保持暂存
			expect(statusOf(git)).toEqual(statusBefore);
			expect(statusBefore.some((line) => line === "? new.txt")).toBe(true);
			expect(statusBefore.some((line) => line.startsWith("1 M. ") && line.endsWith(" staged.txt"))).toBe(true);

			// 禁用测试钩子：在夹具内重命名，最终随临时仓库一起回收
			await fs.rename(hook, `${hook}.disabled`);
			const ok = await gitCommitSelected(dir, ["tracked.txt", "new.txt"], "after hook removed");
			expect(ok.summary).toBe("after hook removed");
			expect(git("show", "--name-only", "--format=", "HEAD").split(/\r?\n/).sort()).toEqual(["new.txt", "tracked.txt"]);
			const statusAfter = statusOf(git);
			expect(statusAfter).toHaveLength(1);
			expect(statusAfter[0]).toMatch(/^1 M\. .* staged\.txt$/);
			expect(git("diff", "--cached", "--", "staged.txt")).toContain("+s2");
		} finally {
			await recycleFixture(dir);
		}
	}, 90_000);

	it("pushes after committing when requested and reports partial push failures without losing the commit", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-sel-push-"));
		const bare = path.join(root, "remote.git");
		const dir = path.join(root, "work");
		try {
			execFileSync("git", ["init", "-q", "--bare", bare], { windowsHide: true });
			execFileSync("git", ["init", "-q", "-b", "main", dir], { windowsHide: true });
			configureLocalRepo(dir);
			const git = gitIn(dir);
			git("remote", "add", "origin", bare);
			await fs.writeFile(path.join(dir, "a.txt"), "a\n");
			git("add", "a.txt");
			git("commit", "-q", "-m", "base");
			git("push", "-q", "-u", "origin", "main");

			await fs.writeFile(path.join(dir, "a.txt"), "a2\n");
			const pushed = await gitCommitSelected(dir, ["a.txt"], "push ok", { push: true });
			expect(pushed).toMatchObject({ summary: "push ok", pushed: true });
			expect(pushed.pushError).toBeUndefined();
			expect(gitIn(bare)("log", "-1", "--pretty=%s", "main")).toBe("push ok");
			expect((await gitInfo(dir)).unpublished).toBe(0);

			// 远端推送地址失效：提交成功但推送失败，错误脱敏且不丢失提交
			const missing = path.join(root, "missing-remote.git");
			git("remote", "set-url", "--push", "origin", missing);
			await fs.writeFile(path.join(dir, "a.txt"), "a3\n");
			const partial = await gitCommitSelected(dir, ["a.txt"], "push fails", { push: true });
			expect(partial).toMatchObject({ summary: "push fails", pushed: false });
			expect(typeof partial.pushError).toBe("string");
			expect(partial.pushError).not.toContain(root);
			expect(partial.pushError).not.toContain(missing);
			expect(git("log", "-1", "--pretty=%s", "HEAD")).toBe("push fails");
			expect(git("show", "HEAD:a.txt")).toBe("a3");
			expect(git("status", "--porcelain=v2")).toBe("");
			expect((await gitInfo(dir)).unpublished).toBe(1);
		} finally {
			await recycleFixture(root);
		}
	}, 90_000);
});
