/**
 * createPr：推送当前分支到 origin 并用 gh 创建 PR（mock gh，不触网）。
 * 使用临时真实 git 仓库 + 本地 bare 远端，通过 url.<bare>.insteadOf 把
 * https://github.com/acme/demo.git 的推送重写到本地 bare，origin 配置仍是 GitHub 地址。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pr = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../src/lib/git-pr", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../src/lib/git-pr")>();
	return { ...actual, createGithubPullRequest: pr.create };
});

import { gitCreatePr, gitInfo } from "../src/lib/git-service";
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

function postGit(payload: Record<string, unknown>): Request {
	return new Request(`http://${HOST}/api/git`, {
		method: "POST",
		headers: { origin: `http://${HOST}`, "sec-fetch-site": "same-origin", "content-type": "application/json" },
		body: JSON.stringify(payload),
	});
}

async function setupPrRepo() {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-git-pr-")));
	const bare = path.join(root, "remote.git");
	const work = path.join(root, "work");
	execFileSync("git", ["init", "-q", "--bare", bare], { windowsHide: true });
	execFileSync("git", ["init", "-q", "-b", "main", work], { windowsHide: true });
	configureLocalRepo(work);
	const git = gitIn(work);
	git("remote", "add", "origin", "https://github.com/acme/demo.git");
	git("config", `url.${bare.replace(/\\/g, "/")}.insteadOf`, "https://github.com/acme/demo.git");
	await fs.writeFile(path.join(work, "README.md"), "readme\n");
	git("add", "README.md");
	git("commit", "-q", "-m", "base");
	git("push", "-q", "-u", "origin", "main");
	git("switch", "-q", "-c", "feat");
	await fs.writeFile(path.join(work, "feat.txt"), "f\n");
	git("add", "feat.txt");
	git("commit", "-q", "-m", "feat: work");
	return { root, bare, work, git };
}

beforeEach(() => {
	pr.create.mockReset();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("gitCreatePr", () => {
	it("pushes to origin and creates the PR via gh after validating inputs", async () => {
		vi.stubEnv("PI_OFFLINE", "0");
		pr.create.mockResolvedValue({ url: "https://github.com/acme/demo/pull/7" });
		const { root, bare, work, git } = await setupPrRepo();
		try {
			const result = await gitCreatePr(work, { branch: "feat", base: "main", title: "  Add feat  ", body: "Body text", draft: true });
			expect(result).toEqual({ url: "https://github.com/acme/demo/pull/7" });
			expect(pr.create).toHaveBeenCalledTimes(1);
			expect(pr.create).toHaveBeenCalledWith({
				root: work,
				repo: "acme/demo",
				branch: "feat",
				base: "main",
				title: "Add feat",
				body: "Body text",
				draft: true,
			});
			expect(gitIn(bare)("log", "-1", "--pretty=%s", "feat")).toBe("feat: work");
			const info = await gitInfo(work);
			expect(info).toMatchObject({ branch: "feat", upstream: "origin/feat", unpublished: 0, githubRepo: "acme/demo", defaultBranch: "main" });
			expect(info.unpublishedCommits).toEqual([]);

			// 参数校验：不推送、不调用 gh
			const invalid: Array<[Record<string, unknown>, number]> = [
				[{ branch: "feat", base: "main", title: "   ", body: "", draft: false }, 400],
				[{ branch: "feat", base: "main", title: "a\nb", body: "", draft: false }, 400],
				[{ branch: "feat", base: "main", title: "ok", body: 123, draft: false }, 400],
				[{ branch: "feat", base: "main", title: "ok", body: "", draft: "yes" }, 400],
				[{ branch: "feat", base: "feat", title: "ok", body: "", draft: false }, 400],
				[{ branch: "-bad", base: "main", title: "ok", body: "", draft: false }, 400],
				[{ branch: "main", base: "no-such-base", title: "ok", body: "", draft: false }, 409],
				[{ branch: "feat", base: "no-such-base", title: "ok", body: "", draft: false }, 400],
			];
			for (const [input, status] of invalid) {
				await expect(gitCreatePr(work, input), JSON.stringify(input)).rejects.toMatchObject({ name: "GitActionError", status });
			}
			expect(pr.create).toHaveBeenCalledTimes(1);
			expect(gitIn(bare)("rev-parse", "feat")).toBe(git("rev-parse", "HEAD"));

			// 离线模式直接拒绝
			vi.stubEnv("PI_OFFLINE", "1");
			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "offline", body: "", draft: false })).rejects.toMatchObject({
				status: 400,
				message: expect.stringContaining("离线"),
			});
			expect(pr.create).toHaveBeenCalledTimes(1);
			vi.stubEnv("PI_OFFLINE", "0");

			// 路由：成功只返回 {url}；错误返回 {success:false,error}
			const ok = await POST(postGit({ action: "createPr", cwd: work, branch: "feat", base: "main", title: "Route PR", body: "route body", draft: false }));
			expect(ok.status).toBe(200);
			expect(await ok.json()).toEqual({ success: true, data: { url: "https://github.com/acme/demo/pull/7" } });
			expect(pr.create).toHaveBeenCalledTimes(2);
			expect(pr.create).toHaveBeenLastCalledWith({
				root: work,
				repo: "acme/demo",
				branch: "feat",
				base: "main",
				title: "Route PR",
				body: "route body",
				draft: false,
			});

			const bad = await POST(postGit({ action: "createPr", cwd: work, branch: "main", base: "no-such-base", title: "bad", body: "", draft: false }));
			expect(bad.status).toBe(409);
			const badJson = await bad.json();
			expect(badJson.success).toBe(false);
			expect(typeof badJson.error).toBe("string");
			expect(pr.create).toHaveBeenCalledTimes(2);
		} finally {
			await recycleFixture(root);
		}
	}, 120_000);

	it("refuses mismatched upstreams, push remotes, non-GitHub origin and push failures without calling gh", async () => {
		vi.stubEnv("PI_OFFLINE", "0");
		pr.create.mockResolvedValue({ url: "https://github.com/acme/demo/pull/8" });
		const { root, bare, work, git } = await setupPrRepo();
		const fork = path.join(root, "fork.git");
		execFileSync("git", ["init", "-q", "--bare", fork], { windowsHide: true });
		try {
			// 1) 上游指向 origin/main 而不是 origin/feat
			git("branch", "--set-upstream-to=origin/main", "feat");
			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "t", body: "", draft: false })).rejects.toMatchObject({
				status: 409,
				message: expect.stringContaining("上游"),
			});
			expect(gitIn(bare)("branch", "--list", "feat")).toBe("");
			git("branch", "--unset-upstream", "feat");

			// 先把 feat 推到 origin，再加一个本地提交
			git("push", "-q", "-u", "origin", "feat");
			await fs.writeFile(path.join(work, "feat.txt"), "f2\n");
			git("commit", "-q", "-am", "feat: second");

			// 2) branch.<name>.pushRemote 指向 fork：不得误推
			git("remote", "add", "fork", fork);
			git("config", "branch.feat.pushRemote", "fork");
			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "t", body: "", draft: false })).rejects.toMatchObject({
				status: 409,
				message: expect.stringContaining("推送远端"),
			});
			expect(gitIn(bare)("log", "-1", "--pretty=%s", "feat")).toBe("feat: work");
			expect(gitIn(fork)("branch", "--list", "feat")).toBe("");

			// 3) remote.pushDefault 指向 fork：同样拒绝
			git("config", "--unset", "branch.feat.pushRemote");
			git("config", "remote.pushDefault", "fork");
			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "t", body: "", draft: false })).rejects.toMatchObject({ status: 409 });
			expect(gitIn(fork)("branch", "--list", "feat")).toBe("");
			git("config", "--unset", "remote.pushDefault");

			// 4) origin 不是 GitHub 仓库
			git("remote", "set-url", "origin", "https://gitlab.com/acme/demo.git");
			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "t", body: "", draft: false })).rejects.toMatchObject({
				status: 400,
				message: expect.stringContaining("GitHub"),
			});
			expect(gitIn(bare)("log", "-1", "--pretty=%s", "feat")).toBe("feat: work");
			git("remote", "set-url", "origin", "https://github.com/acme/demo.git");

			// 5) 没有 origin
			git("remote", "rename", "origin", "backup");
			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "t", body: "", draft: false })).rejects.toMatchObject({
				status: 400,
				message: expect.stringContaining("origin"),
			});
			git("remote", "rename", "backup", "origin");

			// 6) 推送被拒（远端已有分叉提交）：报错且不调用 gh
			const other = path.join(root, "other");
			execFileSync("git", ["clone", "-q", "-b", "feat", bare, other], { windowsHide: true });
			configureLocalRepo(other);
			const otherGit = gitIn(other);
			await fs.writeFile(path.join(other, "remote.txt"), "r\n");
			otherGit("add", "remote.txt");
			otherGit("commit", "-q", "-m", "remote change");
			otherGit("push", "-q", "origin", "feat");

			await expect(gitCreatePr(work, { branch: "feat", base: "main", title: "t", body: "", draft: false })).rejects.toMatchObject({
				status: 502,
				message: expect.stringContaining("推送"),
			});
			expect(pr.create).not.toHaveBeenCalled();
			expect(git("log", "-1", "--pretty=%s", "HEAD")).toBe("feat: second");
			expect(gitIn(bare)("log", "-1", "--pretty=%s", "feat")).toBe("remote change");
		} finally {
			await recycleFixture(root);
		}
	}, 150_000);
});
