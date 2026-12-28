/**
 * 提交历史分页接口：GET /api/git?history=1&scope=current|all&skip=&limit=
 * 以及 gitHistory 服务：分页、hasMore、refs、空仓库与参数校验。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitHistory, GitActionError } from "../src/lib/git-service";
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

function historyRequest(cwd: string, query: string): Request {
	return new Request(`http://127.0.0.1:30141/api/git?cwd=${encodeURIComponent(cwd)}&history=1&${query}`);
}

describe("gitHistory pagination", () => {
	it("pages commits with refs, separates current from all scopes, and validates parameters", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-history-"));
		try {
			const git = gitIn(dir);
			git("init", "-q", "-b", "main");
			configureLocalRepo(dir);
			for (let i = 1; i <= 5; i += 1) {
				git("commit", "-q", "--allow-empty", "-m", `c${i}`);
				if (i === 1) git("tag", "v1");
			}
			// side 分支从 c1 分叉并新增一条提交
			git("switch", "-q", "-c", "side", "HEAD~4");
			git("commit", "-q", "--allow-empty", "-m", "side work");
			git("switch", "-q", "main");

			const firstPage = await gitHistory(dir);
			expect(firstPage.hasMore).toBe(false);
			expect(firstPage.commits.map((commit) => commit.subject)).toEqual(["c5", "c4", "c3", "c2", "c1"]);
			expect(firstPage.commits[0].refs).toEqual(expect.arrayContaining(["main"]));
			expect(firstPage.commits[4].refs).toEqual(expect.arrayContaining(["v1"]));
			expect(firstPage.commits[0]).toMatchObject({ author: "Test User" });
			expect(firstPage.commits[0].relative).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
			expect(typeof firstPage.commits[0].timestamp).toBe("number");

			const page1 = await gitHistory(dir, { scope: "current", skip: "0", limit: "2" });
			expect(page1.commits.map((commit) => commit.subject)).toEqual(["c5", "c4"]);
			expect(page1.hasMore).toBe(true);

			const page2 = await gitHistory(dir, { scope: "current", skip: "2", limit: "2" });
			expect(page2.commits.map((commit) => commit.subject)).toEqual(["c3", "c2"]);
			expect(page2.hasMore).toBe(true);

			const page3 = await gitHistory(dir, { scope: "current", skip: "4", limit: "2" });
			expect(page3.commits.map((commit) => commit.subject)).toEqual(["c1"]);
			expect(page3.hasMore).toBe(false);

			const beyond = await gitHistory(dir, { scope: "current", skip: "50", limit: "2" });
			expect(beyond).toEqual({ commits: [], hasMore: false });

			const allPage = await gitHistory(dir, { scope: "all", limit: "20" });
			expect(allPage.hasMore).toBe(false);
			expect(allPage.commits.map((commit) => commit.subject).sort()).toEqual(["c1", "c2", "c3", "c4", "c5", "side work"]);
			expect(allPage.commits.find((commit) => commit.subject === "side work")?.refs).toEqual(expect.arrayContaining(["side"]));
			const allFirstTwo = await gitHistory(dir, { scope: "all", limit: "2" });
			expect(allFirstTwo.commits).toHaveLength(2);
			expect(allFirstTwo.hasMore).toBe(true);
			expect(allFirstTwo.commits.map((commit) => commit.subject).every((subject) => ["c1", "c2", "c3", "c4", "c5", "side work"].includes(subject))).toBe(true);

			// 非法参数严格拒绝
			await expect(gitHistory(dir, { scope: "other" })).rejects.toMatchObject({ name: "GitActionError", status: 400 });
			await expect(gitHistory(dir, { limit: "0" })).rejects.toMatchObject({ name: "GitActionError", status: 400 });
			await expect(gitHistory(dir, { limit: "201" })).rejects.toMatchObject({ name: "GitActionError", status: 400 });
			await expect(gitHistory(dir, { skip: "-1" })).rejects.toMatchObject({ name: "GitActionError", status: 400 });
			await expect(gitHistory(dir, { skip: "abc" })).rejects.toMatchObject({ name: "GitActionError", status: 400 });
			await expect(gitHistory(dir, { limit: "1.5" })).rejects.toBeInstanceOf(GitActionError);

			// 路由：正常分页与错误响应
			const ok = await GET(historyRequest(dir, "scope=current&skip=1&limit=2"));
			expect(ok.status).toBe(200);
			expect(await ok.json()).toMatchObject({
				success: true,
				data: { hasMore: true, commits: [{ subject: "c4" }, { subject: "c3" }] },
			});

			const badScope = await GET(historyRequest(dir, "scope=bogus"));
			expect(badScope.status).toBe(400);
			const badScopeJson = await badScope.json();
			expect(badScopeJson.success).toBe(false);
			expect(typeof badScopeJson.error).toBe("string");

			const badLimit = await GET(historyRequest(dir, "limit=0"));
			expect(badLimit.status).toBe(400);
			expect((await badLimit.json()).success).toBe(false);
		} finally {
			await recycleFixture(dir);
		}
	}, 90_000);

	it("returns an empty history for an unborn repository", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-history-unborn-"));
		try {
			execFileSync("git", ["init", "-q", "-b", "main", dir], { windowsHide: true });
			configureLocalRepo(dir);
			expect(await gitHistory(dir)).toEqual({ commits: [], hasMore: false });
			expect(await gitHistory(dir, { scope: "all" })).toEqual({ commits: [], hasMore: false });
			const response = await GET(historyRequest(dir, "scope=current&skip=0&limit=80"));
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ success: true, data: { commits: [], hasMore: false } });
		} finally {
			await recycleFixture(dir);
		}
	}, 60_000);
});
