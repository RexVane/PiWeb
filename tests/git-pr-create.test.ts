/**
 * git-pr.createGithubPullRequest：调用本机 gh CLI 创建 PR（不触网，mock spawn）。
 * 校验 argv（--title/--base/--head/--repo/--draft、正文走 stdin）、环境清洗与错误提示。
 */
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cp = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	return { ...actual, spawn: cp.spawn };
});

import { clearRepoReferencesCache, createGithubPullRequest, describePrCreateError } from "../src/lib/git-pr";

type SpawnCall = { file: string; args: string[]; options: { cwd?: string; env?: Record<string, string | undefined>; stdio?: unknown }; stdin: string };
type FakeResult = { stdout?: string; stderr?: string; code?: number; error?: NodeJS.ErrnoException };

function mockGh(result: FakeResult): SpawnCall[] {
	const calls: SpawnCall[] = [];
	cp.spawn.mockImplementation((file: string, args: string[], options: SpawnCall["options"]) => {
		const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; stdin: Writable; kill: () => boolean };
		const out = new EventEmitter();
		const err = new EventEmitter();
		const chunks: Buffer[] = [];
		const stdin = new Writable({
			write(chunk, _encoding, callback) {
				chunks.push(Buffer.from(chunk));
				callback();
			},
		});
		child.stdout = out;
		child.stderr = err;
		child.stdin = stdin;
		child.kill = () => true;
		const call: SpawnCall = { file, args: [...args], options, stdin: "" };
		calls.push(call);
		setImmediate(() => {
			if (result.error) {
				child.emit("error", result.error);
				return;
			}
			call.stdin = Buffer.concat(chunks).toString("utf8");
			if (result.stdout) out.emit("data", Buffer.from(result.stdout, "utf8"));
			if (result.stderr) err.emit("data", Buffer.from(result.stderr, "utf8"));
			child.emit("close", result.code ?? 0);
		});
		return child;
	});
	return calls;
}

const BASE_OPTIONS = {
	root: "/tmp/repo",
	repo: "acme/demo",
	branch: "feat/x",
	base: "main",
	title: "Add: 功能",
	body: "line1\nline2",
	draft: false,
};

beforeEach(() => {
	cp.spawn.mockReset();
	clearRepoReferencesCache();
});

afterEach(() => {
	vi.unstubAllEnvs();
	clearRepoReferencesCache();
});

describe("createGithubPullRequest", () => {
	it("runs gh pr create with argv flags and passes the body over stdin with a scrubbed env", async () => {
		vi.stubEnv("PI_OFFLINE", "0");
		vi.stubEnv("GH_TOKEN", "ghp_test_token");
		vi.stubEnv("PI_WEB_LAUNCH_TOKEN", "launch-secret");
		const calls = mockGh({ stdout: "Creating pull request for feat/x into main in acme/demo\n\nhttps://github.com/acme/demo/pull/42\n" });

		const result = await createGithubPullRequest(BASE_OPTIONS);
		expect(result).toEqual({ url: "https://github.com/acme/demo/pull/42" });
		expect(calls).toHaveLength(1);
		const call = calls[0];
		expect(call.args).toEqual([
			"pr",
			"create",
			"--repo=acme/demo",
			"--base=main",
			"--head=feat/x",
			"--title=Add: 功能",
			"--body-file=-",
		]);
		expect(call.args.join(" ")).not.toContain("line1");
		expect(call.stdin).toBe("line1\nline2");
		expect(call.options.cwd).toBe("/tmp/repo");
		expect(call.options.stdio).toEqual(["pipe", "pipe", "pipe"]);
		expect(call.options.env?.GH_TOKEN).toBe("ghp_test_token");
		expect(call.options.env?.PI_WEB_LAUNCH_TOKEN).toBeUndefined();
		expect(call.options.env?.GH_PROMPT_DISABLED).toBe("1");
		expect(call.options.env?.GH_PAGER).toBe("cat");
		expect(call.options.env?.PATH).toBeTruthy();

		// draft 追加 --draft
		const draftCalls = mockGh({ stdout: "https://github.com/acme/demo/pull/43\n" });
		expect(await createGithubPullRequest({ ...BASE_OPTIONS, draft: true, title: "-dash title" })).toEqual({
			url: "https://github.com/acme/demo/pull/43",
		});
		expect(draftCalls[0].args).toContain("--draft");
		expect(draftCalls[0].args).toContain("--title=-dash title");
	}, 15_000);

	it("refuses to run offline and maps gh failures to concise messages", async () => {
		vi.stubEnv("PI_OFFLINE", "1");
		expect(mockGh({ stdout: "https://github.com/acme/demo/pull/1" })).toHaveLength(0);
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("离线模式，无法创建 Pull Request");
		expect(cp.spawn).not.toHaveBeenCalled();

		vi.stubEnv("PI_OFFLINE", "0");
		mockGh({ error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("未找到 gh CLI，请先安装 GitHub CLI");

		mockGh({ code: 1, stderr: "To get started with GitHub CLI, please run:  gh auth login" });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("GitHub CLI 未登录或令牌无效");

		mockGh({ code: 1, stderr: "dial tcp: lookup api.github.com: no such host" });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("网络不可用");

		mockGh({ code: 1, stderr: 'a pull request for branch "feat/x" into branch "main" already exists:\nhttps://github.com/acme/demo/pull/1' });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("该分支已存在对应的 Pull Request");

		mockGh({ code: 1, stderr: "GraphQL: Base ref must be a branch (createPullRequest)" });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("目标分支在 GitHub 远端不存在");

		mockGh({ stdout: "https://github.com/other/repo/pull/9\n" });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("与目标仓库不一致");

		mockGh({ stdout: "done\n" });
		await expect(createGithubPullRequest(BASE_OPTIONS)).rejects.toThrow("未返回 Pull Request 链接");
	}, 15_000);

	it("sanitizes credentials and local paths in unknown gh errors", () => {
		const message = describePrCreateError({
			code: 1,
			stderr: "fatal: unable to read https://user:secret@github.com/acme/demo.git at C:\\Users\\me\\repo\ntrace",
		});
		expect(message).not.toContain("secret");
		expect(message).not.toContain("C:\\Users\\me\\repo");
		expect(describePrCreateError(Object.assign(new Error("timeout"), { killed: true }))).toBe("GitHub CLI 请求超时");
	});
});
