/**
 * 完整 GET /api/git 的附加信息：
 * - files[i].add / del / binary（numstat、重命名、二进制、无 HEAD、未跟踪文件限量行数）
 * - commits[i].refs（分支与标签）
 * - githubRepo / defaultBranch / unpublished / unpublishedCommits
 * - summary=1 不附加这些重任务
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitInfo, type GitInfo } from "../src/lib/git-service";
import { GET } from "../src/app/api/git/route";
import { recycleFixture } from "./fixtures/recycle";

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

function fileByPath(info: GitInfo, filePath: string) {
	return info.files.find((file) => file.path === filePath);
}

describe("gitInfo full extras", () => {
	it("adds per-file numstat, commit refs, github meta and unpublished commits without changing summary", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-extras-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "main");
			configureLocalRepo(dir);
			await fs.writeFile(path.join(dir, "base.txt"), "a\nb\nc\n");
			await fs.writeFile(path.join(dir, "bin.dat"), Buffer.from([0, 1, 2, 10]));
			await fs.writeFile(path.join(dir, "old.txt"), "1\n2\n3\n4\n");
			git("add", "-A");
			git("commit", "-q", "-m", "base");
			git("tag", "v1");
			git("branch", "feat/x");
			git("remote", "add", "origin", "https://github.com/acme/demo.git");
			git("update-ref", "refs/remotes/origin/main", "HEAD");
			git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");

			await fs.writeFile(path.join(dir, "history.txt"), "h1\n");
			git("add", "history.txt");
			git("commit", "-q", "-m", "second");
			await fs.writeFile(path.join(dir, "history.txt"), "h1\nh2\n");
			git("commit", "-q", "-am", "third");
			git("tag", "v2");

			// 工作区改动：文本修改、二进制修改、已暂存重命名、未跟踪文本/空文件/二进制
			await fs.writeFile(path.join(dir, "base.txt"), "a\nc\nd\ne\n");
			await fs.writeFile(path.join(dir, "bin.dat"), Buffer.from([0, 9, 9, 9, 10]));
			git("mv", "old.txt", "renamed.txt");
			await fs.writeFile(path.join(dir, "renamed.txt"), "1\n2\n3\n4\n5\n");
			git("add", "renamed.txt");
			await fs.writeFile(path.join(dir, "new.txt"), "n1\nn2\nn3");
			await fs.writeFile(path.join(dir, "empty.txt"), "");
			await fs.writeFile(path.join(dir, "raw.bin"), Buffer.from([0, 1, 2]));

			const info = await gitInfo(dir);
			expect(info).toMatchObject({
				available: true,
				isRepo: true,
				branch: "main",
				upstream: null,
				githubRepo: "acme/demo",
				defaultBranch: "main",
				unpublished: 2,
				insertions: 3,
				deletions: 1,
			});
			expect(info.statusError).toBeUndefined();

			expect(fileByPath(info, "base.txt")).toMatchObject({ kind: "modified", add: 2, del: 1, binary: false });
			expect(fileByPath(info, "bin.dat")).toMatchObject({ add: 0, del: 0, binary: true });
			expect(fileByPath(info, "renamed.txt")).toMatchObject({ from: "old.txt", add: 1, del: 0, binary: false });
			expect(fileByPath(info, "new.txt")).toMatchObject({ kind: "untracked", add: 3, del: 0, binary: false });
			expect(fileByPath(info, "empty.txt")).toMatchObject({ kind: "untracked", add: 0, del: 0, binary: false });
			expect(fileByPath(info, "raw.bin")).toMatchObject({ kind: "untracked", add: 0, del: 0, binary: true });
			expect(fileByPath(info, "old.txt")).toBeUndefined();

			expect(info.unpublishedCommits?.map((commit) => commit.subject)).toEqual(["third", "second"]);
			expect(info.commits[0]).toMatchObject({ subject: "third" });
			expect(info.commits[0].refs).toEqual(expect.arrayContaining(["main", "v2"]));
			expect(info.commits[0].refs).not.toEqual(expect.arrayContaining(["HEAD"]));
			expect(info.commits[2].refs).toEqual(expect.arrayContaining(["v1", "feat/x", "origin/main"]));
			expect(info.commits[2].refs?.some((ref) => ref.includes("HEAD"))).toBe(false);

			// summary=1 不附加远端元数据、逐文件统计与未推送提交
			const summary = await gitInfo(dir, true);
			expect(summary).toMatchObject({ isRepo: true, insertions: 3, deletions: 1, files: [], commits: [] });
			expect(summary.githubRepo).toBeUndefined();
			expect(summary.defaultBranch).toBeUndefined();
			expect(summary.unpublished).toBeUndefined();
			expect(summary.unpublishedCommits).toBeUndefined();

			// 默认完整 GET 返回同样的附加字段
			const response = await GET(new Request(`http://127.0.0.1:30141/api/git?cwd=${encodeURIComponent(dir)}`));
			expect(response.status).toBe(200);
			const payload = await response.json();
			expect(payload.success).toBe(true);
			expect(payload.data).toMatchObject({ githubRepo: "acme/demo", defaultBranch: "main", unpublished: 2 });
			expect(payload.data.files.find((file: { path: string }) => file.path === "new.txt")).toMatchObject({ add: 3, del: 0, binary: false });
			expect(payload.data.commits[0].refs).toEqual(expect.arrayContaining(["main", "v2"]));
		} finally {
			await recycleFixture(dir);
		}
	}, 60_000);

	it("handles an unborn HEAD without commits", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-extras-unborn-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "main");
			configureLocalRepo(dir);
			await fs.writeFile(path.join(dir, "u.txt"), "1\n2\n");
			await fs.writeFile(path.join(dir, "s.txt"), "s1\ns2\ns3\n");
			git("add", "s.txt");

			const info = await gitInfo(dir);
			expect(info).toMatchObject({
				isRepo: true,
				branch: "main",
				commits: [],
				githubRepo: null,
				defaultBranch: "main",
				unpublished: 0,
				unpublishedCommits: [],
				insertions: 3,
				deletions: 0,
			});
			expect(info.statusError).toBeUndefined();
			expect(fileByPath(info, "s.txt")).toMatchObject({ kind: "added", add: 3, del: 0, binary: false });
			expect(fileByPath(info, "u.txt")).toMatchObject({ kind: "untracked", add: 2, del: 0, binary: false });
		} finally {
			await recycleFixture(dir);
		}
	}, 60_000);

	it("returns null githubRepo for non-GitHub remotes and falls back to a local master default branch", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-extras-meta-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "master");
			configureLocalRepo(dir);
			await fs.writeFile(path.join(dir, "a.txt"), "1\n");
			git("add", "a.txt");
			git("commit", "-q", "-m", "one");
			git("remote", "add", "origin", "https://gitlab.com/acme/demo.git");

			const info = await gitInfo(dir);
			expect(info).toMatchObject({
				branch: "master",
				githubRepo: null,
				defaultBranch: "master",
				unpublished: 1,
			});
			expect(info.unpublishedCommits?.map((commit) => commit.subject)).toEqual(["one"]);
			expect(info.commits[0].refs).toEqual(expect.arrayContaining(["master"]));
		} finally {
			await recycleFixture(dir);
		}
	}, 60_000);

	it("counts unpublished commits against upstream when present and against the default remote otherwise", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-extras-unpub-"));
		const bare = path.join(root, "remote.git");
		const work = path.join(root, "work");
		try {
			execFileSync("git", ["init", "-q", "--bare", bare], { windowsHide: true });
			execFileSync("git", ["init", "-q", "-b", "main", work], { windowsHide: true });
			configureLocalRepo(work);
			const git = gitIn(work);
			git("remote", "add", "origin", bare);
			await fs.writeFile(path.join(work, "a.txt"), "a\n");
			git("add", "a.txt");
			git("commit", "-q", "-m", "base");
			git("push", "-q", "-u", "origin", "main");

			const clean = await gitInfo(work);
			expect(clean).toMatchObject({ upstream: "origin/main", ahead: 0, unpublished: 0 });
			expect(clean.unpublishedCommits).toEqual([]);

			await fs.writeFile(path.join(work, "b.txt"), "b\n");
			git("add", "b.txt");
			git("commit", "-q", "-m", "second");
			await fs.writeFile(path.join(work, "c.txt"), "c\n");
			git("add", "c.txt");
			git("commit", "-q", "-m", "third");

			const ahead = await gitInfo(work);
			expect(ahead).toMatchObject({ ahead: 2, unpublished: 2 });
			expect(ahead.unpublishedCommits?.map((commit) => commit.subject)).toEqual(["third", "second"]);
			expect(ahead.commits[0].refs).toEqual(expect.arrayContaining(["main"]));

			git("push", "-q");
			const pushed = await gitInfo(work);
			expect(pushed).toMatchObject({ ahead: 0, unpublished: 0 });
			expect(pushed.unpublishedCommits).toEqual([]);

			// 没有 upstream 的新分支：只统计默认远端（origin）还没有的提交
			git("switch", "-q", "-c", "feat");
			await fs.writeFile(path.join(work, "d.txt"), "d\n");
			git("add", "d.txt");
			git("commit", "-q", "-m", "feat work");
			const branch = await gitInfo(work);
			expect(branch).toMatchObject({ branch: "feat", upstream: null, ahead: 0, unpublished: 1 });
			expect(branch.unpublishedCommits?.map((commit) => commit.subject)).toEqual(["feat work"]);

			// 超过 8 条未推送提交：计数完整，列表最多 8 条且按新到旧
			for (let i = 1; i <= 9; i += 1) git("commit", "-q", "--allow-empty", "-m", `extra ${i}`);
			const many = await gitInfo(work);
			expect(many.unpublished).toBe(10);
			expect(many.unpublishedCommits).toHaveLength(8);
			expect(many.unpublishedCommits?.[0].subject).toBe("extra 9");
			expect(many.unpublishedCommits?.[7].subject).toBe("extra 2");

			// 分离头指针：同样与默认远端比较
			git("checkout", "-q", "--detach", "HEAD");
			const detached = await gitInfo(work);
			expect(detached).toMatchObject({ detached: true, unpublished: 10 });
			expect(detached.unpublishedCommits).toHaveLength(8);
			expect(detached.unpublishedCommits?.[0].subject).toBe("extra 9");
		} finally {
			await recycleFixture(root);
		}
	}, 90_000);
});
