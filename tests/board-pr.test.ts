/**
 * 看板状态区：GitHub PR / Issue 查询（src/lib/git-pr.ts）。
 * 通过 mock node:child_process 的 execFile 模拟 git remote 与 gh CLI，不触网。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cp = vi.hoisted(() => ({ execFile: vi.fn() }));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const { basename } = await import("node:path");
	// 只有 git remote 与 gh 查询走假实现；回收站（powershell.exe / osascript）等其它子进程走真实实现，
	// 否则 recycleFixture 无法把临时夹具移入系统回收站。
	const isGitOrGh = (file: string) => /^(?:git|gh)(?:\.exe)?$/i.test(basename(file));
	const fake = ((
		file: string,
		args: readonly string[],
		options: unknown,
		callback?: (error: Error | null, stdout?: string, stderr?: string) => void,
	) => {
		if (!isGitOrGh(file)) {
			return (actual.execFile as (...values: unknown[]) => unknown)(file, args, options, callback);
		}
		const promise = cp.execFile(file, args, options) as Promise<{ stdout?: string; stderr?: string }>;
		if (typeof callback === "function") {
			promise.then(
				(result) => callback(null, result?.stdout ?? "", result?.stderr ?? ""),
				(error: Error) => callback(error),
			);
			return undefined;
		}
		return promise;
	}) as unknown as typeof actual.execFile;
	return { ...actual, execFile: fake };
});

import {
	clearRepoReferencesCache,
	describeGhError,
	listRepoReferences,
	mapIssue,
	mapPullRequest,
	summarizeChecks,
} from "../src/lib/git-pr";
import { recycleFixture } from "./fixtures/recycle";

const REMOTE = "https://github.com/acme/web.git";

type ExecCall = { file: string; args: string[]; options: { cwd?: string; env?: Record<string, string | undefined>; timeout?: number } };

function calls(): ExecCall[] {
	return cp.execFile.mock.calls.map(([file, args, options]) => ({ file, args: [...(args as string[])], options: options as ExecCall["options"] }));
}

function ghCalls(kind: "pr" | "issue"): ExecCall[] {
	return calls().filter((call) => call.args[0] === kind && call.args[1] === "list");
}

type Handler = {
	remote?: string | Error;
	pulls?: unknown[] | Error;
	issues?: unknown[] | Error;
};

function gitSubcommand(args: readonly string[]): readonly string[] {
	let i = 0;
	while (i + 1 < args.length && args[i] === "-c") i += 2;
	return args.slice(i);
}

/** 默认 mock：git remote 返回 REMOTE，gh pr/issue 返回给定数据或抛出给定错误 */
function mockBackend(handler: Handler): void {
	cp.execFile.mockImplementation(async (_file: string, args: string[]) => {
		const sub = gitSubcommand(args);
		if (sub[0] === "remote" && sub[1] === "get-url") {
			if (handler.remote instanceof Error) throw handler.remote;
			return { stdout: `${handler.remote ?? REMOTE}\n`, stderr: "" };
		}
		if (args[0] === "pr" && args[1] === "list") {
			if (handler.pulls instanceof Error) throw handler.pulls;
			return { stdout: JSON.stringify(handler.pulls ?? []), stderr: "" };
		}
		if (args[0] === "issue" && args[1] === "list") {
			if (handler.issues instanceof Error) throw handler.issues;
			return { stdout: JSON.stringify(handler.issues ?? []), stderr: "" };
		}
		throw Object.assign(new Error(`unexpected command: ${args.join(" ")}`), { code: "ENOENT" });
	});
}

function ghError(message: string, extra: Record<string, unknown> = {}): Error {
	return Object.assign(new Error(message), extra);
}

const PULLS = [
	{
		number: 1,
		title: "草稿改动",
		url: "https://github.com/acme/web/pull/1",
		headRefName: "feat/draft",
		baseRefName: "main",
		isDraft: true,
		reviewDecision: "",
		mergeable: "MERGEABLE",
		statusCheckRollup: [],
		updatedAt: "2026-12-29T01:00:00Z",
		labels: [{ name: "ui" }],
	},
	{
		number: 2,
		title: "检查失败",
		url: "https://github.com/acme/web/pull/2",
		headRefName: "feat/fail",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "APPROVED",
		mergeable: "MERGEABLE",
		statusCheckRollup: [
			{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" },
			{ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" },
		],
		updatedAt: "2026-12-27T10:00:00Z",
		labels: [],
	},
	{
		number: 3,
		title: "需要修改",
		url: "https://github.com/acme/web/pull/3",
		headRefName: "feat/changes",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "CHANGES_REQUESTED",
		mergeable: "MERGEABLE",
		statusCheckRollup: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }],
		updatedAt: "2026-12-28T10:00:00Z",
		labels: [],
	},
	{
		number: 4,
		title: "存在冲突",
		url: "https://github.com/acme/web/pull/4",
		headRefName: "feat/conflict",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "APPROVED",
		mergeable: "CONFLICTING",
		statusCheckRollup: [],
		updatedAt: "2026-12-26T10:00:00Z",
		labels: [],
	},
	{
		number: 5,
		title: "已批准",
		url: "https://github.com/acme/web/pull/5",
		headRefName: "feat/approved",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "APPROVED",
		mergeable: "MERGEABLE",
		statusCheckRollup: [],
		updatedAt: "2026-12-25T10:00:00Z",
		labels: [],
	},
	{
		number: 6,
		title: "检查通过",
		url: "https://github.com/acme/web/pull/6",
		headRefName: "feat/green",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "REVIEW_REQUIRED",
		mergeable: "MERGEABLE",
		statusCheckRollup: [
			{ __typename: "StatusContext", state: "SUCCESS" },
			{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" },
		],
		updatedAt: "2026-12-24T10:00:00Z",
		labels: [],
	},
	{
		number: 7,
		title: "检查进行中",
		url: "https://github.com/acme/web/pull/7",
		headRefName: "feat/running",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "REVIEW_REQUIRED",
		mergeable: "UNKNOWN",
		statusCheckRollup: [{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "" }],
		updatedAt: "2026-12-23T10:00:00Z",
		labels: [],
	},
	{
		number: 8,
		title: "等待状态检查",
		url: "https://github.com/acme/web/pull/8",
		headRefName: "feat/pending",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "",
		mergeable: "MERGEABLE",
		statusCheckRollup: [{ __typename: "StatusContext", state: "PENDING" }],
		updatedAt: "2026-12-22T10:00:00Z",
		labels: [],
	},
	{
		number: 9,
		title: "普通进行中",
		url: "https://github.com/acme/web/pull/9",
		headRefName: "feat/wip",
		baseRefName: "main",
		isDraft: false,
		reviewDecision: "",
		mergeable: "MERGEABLE",
		statusCheckRollup: [],
		updatedAt: "2026-12-21T10:00:00Z",
		labels: [],
	},
	// 重复 url：按 key 去重
	{
		number: 9,
		title: "重复条目",
		url: "https://github.com/acme/web/pull/9",
		headRefName: "feat/wip",
		baseRefName: "main",
		isDraft: true,
		updatedAt: "2026-12-21T10:00:00Z",
		labels: [],
	},
];

const ISSUES = [
	{
		number: 10,
		title: "修复登录",
		url: "https://github.com/acme/web/issues/10",
		labels: [{ name: "bug" }, { name: "p1" }],
		comments: [{}, {}, {}],
		updatedAt: "2026-12-20T10:00:00Z",
	},
	{
		number: 11,
		title: "文档更新",
		url: "https://github.com/acme/web/issues/11",
		labels: [],
		comments: 5,
		updatedAt: "2026-12-19T10:00:00Z",
	},
	{
		number: 12,
		title: "无评论",
		url: "https://github.com/acme/web/issues/12",
		labels: [],
		comments: null,
		updatedAt: "2026-12-18T10:00:00Z",
	},
];

let root: string;

beforeEach(async () => {
	cp.execFile.mockReset();
	clearRepoReferencesCache();
	vi.stubEnv("PI_OFFLINE", "");
	root = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-board-pr-"));
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	clearRepoReferencesCache();
	await recycleFixture(root);
});

describe("listRepoReferences mapping", () => {
	it("maps draft / failing / changes-requested / conflicting / ready / in-progress PRs and issues", async () => {
		mockBackend({ pulls: PULLS, issues: ISSUES });
		const result = await listRepoReferences(root);

		expect(result.githubRepo).toBe("acme/web");
		expect(result.error).toBeUndefined();
		// 9 条 PR（重复 #9 去重）+ 3 条 Issue
		expect(result.items).toHaveLength(12);
		const byNumber = new Map(result.items.map((item) => [`${item.kind}:${item.number}`, item]));

		expect(byNumber.get("pull:1")).toMatchObject({
			key: "pr:https://github.com/acme/web/pull/1",
			kind: "pull",
			title: "草稿改动",
			stateLabel: "草稿",
			tone: "draft",
			priority: 20,
			head: "feat/draft",
			base: "main",
			labels: ["ui"],
			updatedAt: Date.parse("2026-12-29T01:00:00Z"),
		});
		expect(byNumber.get("pull:2")).toMatchObject({ stateLabel: "失败", tone: "danger", priority: 30 });
		expect(byNumber.get("pull:3")).toMatchObject({ stateLabel: "需修改", tone: "warn", priority: 30 });
		expect(byNumber.get("pull:4")).toMatchObject({ stateLabel: "冲突", tone: "danger", priority: 30 });
		expect(byNumber.get("pull:5")).toMatchObject({ stateLabel: "就绪", tone: "success", priority: 25 });
		expect(byNumber.get("pull:6")).toMatchObject({ stateLabel: "就绪", tone: "success", priority: 25 });
		expect(byNumber.get("pull:7")).toMatchObject({ stateLabel: "进行中", tone: "info", priority: 22 });
		expect(byNumber.get("pull:8")).toMatchObject({ stateLabel: "进行中", tone: "info", priority: 22 });
		expect(byNumber.get("pull:9")).toMatchObject({ title: "普通进行中", stateLabel: "进行中", tone: "info", priority: 22 });

		expect(byNumber.get("issue:10")).toMatchObject({
			key: "issue:https://github.com/acme/web/issues/10",
			kind: "issue",
			stateLabel: "打开",
			tone: "success",
			priority: 15,
			labels: ["bug", "p1"],
			comments: 3,
			updatedAt: Date.parse("2026-12-20T10:00:00Z"),
		});
		expect(byNumber.get("issue:11")).toMatchObject({ comments: 5 });
		expect(byNumber.get("issue:12")).toMatchObject({});
		expect(byNumber.get("issue:12")?.comments).toBeUndefined();

		// 排序：priority 降序，再 updatedAt 降序
		expect(result.items.map((item) => `${item.kind}:${item.number}`)).toEqual([
			"pull:3", "pull:2", "pull:4", // 30
			"pull:5", "pull:6", // 25
			"pull:7", "pull:8", "pull:9", // 22
			"pull:1", // 20
			"issue:10", "issue:11", "issue:12", // 15
		]);
	});

	it("invokes gh with the expected repo/state/limit/json arguments and scrubbed env", async () => {
		vi.stubEnv("GH_TOKEN", "ghp_test_token");
		vi.stubEnv("PI_WEB_LAUNCH_TOKEN", "launch-secret");
		mockBackend({ pulls: [], issues: [] });
		await listRepoReferences(root, { limit: 7 });

		const prCall = ghCalls("pr")[0];
		const issueCall = ghCalls("issue")[0];
		expect(prCall.args).toEqual([
			"pr", "list", "--repo", "acme/web", "--state", "open", "--limit", "7", "--json",
			"number,title,url,headRefName,baseRefName,isDraft,reviewDecision,mergeable,statusCheckRollup,updatedAt,labels",
		]);
		expect(issueCall.args).toEqual([
			"issue", "list", "--repo", "acme/web", "--state", "open", "--limit", "7", "--json",
			"number,title,url,labels,comments,updatedAt",
		]);
		const remoteCall = calls().find((call) => gitSubcommand(call.args)[0] === "remote");
		expect(remoteCall).toBeTruthy();
		for (const flag of ["core.fsmonitor=false", "core.hooksPath=", "diff.external=", "protocol.ext.allow=never"]) {
			const idx = remoteCall!.args.indexOf(flag);
			expect(idx, flag).toBeGreaterThan(0);
			expect(remoteCall!.args[idx - 1], flag).toBe("-c");
		}
		expect(prCall.options.cwd).toBe(root);
		expect(prCall.options.timeout).toBe(8_000);
		expect(prCall.options.env?.GH_TOKEN).toBe("ghp_test_token");
		expect(prCall.options.env?.PI_WEB_LAUNCH_TOKEN).toBeUndefined();
		expect(prCall.options.env?.PATH).toBeTruthy();
	});
});

describe("listRepoReferences graceful degradation", () => {
	it("returns an empty list with a short error when gh is not logged in (never throws)", async () => {
		const notLoggedIn = ghError("Command failed: gh pr list", { stderr: "To get started with GitHub CLI, please run:  gh auth login" });
		mockBackend({ pulls: notLoggedIn, issues: notLoggedIn });
		const result = await listRepoReferences(root);
		expect(result).toEqual({ items: [], githubRepo: "acme/web", error: "GitHub CLI 未登录或令牌无效" });
	});

	it("reports a missing gh CLI when every candidate fails with ENOENT", async () => {
		const missing = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
		mockBackend({ pulls: missing, issues: missing });
		const result = await listRepoReferences(root);
		expect(result.items).toEqual([]);
		expect(result.githubRepo).toBe("acme/web");
		expect(result.error).toBe("未找到 gh CLI");
	});

	it("keeps issue results when the PR query fails, with an error hint", async () => {
		mockBackend({ pulls: ghError("dial tcp: lookup api.github.com: no such host"), issues: ISSUES });
		const result = await listRepoReferences(root);
		expect(result.items.map((item) => item.kind)).toEqual(["issue", "issue", "issue"]);
		expect(result.githubRepo).toBe("acme/web");
		expect(result.error).toBe("网络不可用");
	});

	it("degrades on malformed gh JSON output without throwing", async () => {
		cp.execFile.mockImplementation(async (_file: string, args: string[]) => {
			if (gitSubcommand(args)[0] === "remote") return { stdout: REMOTE, stderr: "" };
			return { stdout: "not json", stderr: "" };
		});
		const result = await listRepoReferences(root);
		expect(result.items).toEqual([]);
		expect(result.githubRepo).toBe("acme/web");
		expect(result.error).toBeTruthy();
	});

	it("returns githubRepo: null and skips gh for non-GitHub remotes or missing origin", async () => {
		mockBackend({ remote: "https://gitlab.com/acme/web.git" });
		expect(await listRepoReferences(root)).toEqual({ items: [], githubRepo: null });
		expect(ghCalls("pr")).toHaveLength(0);

		clearRepoReferencesCache();
		mockBackend({ remote: ghError("fatal: No such remote 'origin'", { stderr: "error: No such remote 'origin'" }) });
		expect(await listRepoReferences(root)).toEqual({ items: [], githubRepo: null });
		expect(ghCalls("pr")).toHaveLength(0);
	});

	it("skips gh entirely in offline mode", async () => {
		vi.stubEnv("PI_OFFLINE", "1");
		mockBackend({ pulls: PULLS, issues: ISSUES });
		const result = await listRepoReferences(root);
		expect(result.items).toEqual([]);
		expect(result.githubRepo).toBe("acme/web");
		expect(result.error).toContain("离线");
		expect(ghCalls("pr")).toHaveLength(0);
		expect(ghCalls("issue")).toHaveLength(0);
	});
});

describe("listRepoReferences cache and in-flight dedupe", () => {
	it("caches per owner/repo for 45 seconds, honours force, and expires afterwards", async () => {
		let now = 1_000_000_000;
		vi.spyOn(Date, "now").mockImplementation(() => now);
		mockBackend({ pulls: PULLS, issues: ISSUES });

		const first = await listRepoReferences(root);
		expect(ghCalls("pr")).toHaveLength(1);
		expect(ghCalls("issue")).toHaveLength(1);

		// 44.9 秒内命中缓存
		now += 44_900;
		const cached = await listRepoReferences(root);
		expect(cached).toEqual(first);
		expect(ghCalls("pr")).toHaveLength(1);

		// 不同目录但同一 owner/repo 共享缓存
		const other = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-board-pr-other-"));
		try {
			await listRepoReferences(other);
			expect(ghCalls("pr")).toHaveLength(1);
		} finally {
			await recycleFixture(other);
		}

		// force 跳过缓存
		await listRepoReferences(root, { force: true });
		expect(ghCalls("pr")).toHaveLength(2);

		// 过期满 45 秒后自动重取
		now += 45_001;
		await listRepoReferences(root);
		expect(ghCalls("pr")).toHaveLength(3);
	});

	it("merges concurrent requests for the same repo into a single gh invocation", async () => {
		let releasePr!: () => void;
		const prGate = new Promise<void>((resolve) => { releasePr = resolve; });
		let prStarted!: () => void;
		const prStartedPromise = new Promise<void>((resolve) => { prStarted = resolve; });

		cp.execFile.mockImplementation(async (_file: string, args: string[]) => {
			if (gitSubcommand(args)[0] === "remote") return { stdout: REMOTE, stderr: "" };
			if (args[0] === "pr" && args[1] === "list") {
				prStarted();
				await prGate;
				return { stdout: JSON.stringify(PULLS.slice(0, 1)), stderr: "" };
			}
			if (args[0] === "issue" && args[1] === "list") return { stdout: "[]", stderr: "" };
			throw Object.assign(new Error("unexpected"), { code: "ENOENT" });
		});

		const p1 = listRepoReferences(root);
		await prStartedPromise;
		const p2 = listRepoReferences(root);
		releasePr();
		const [r1, r2] = await Promise.all([p1, p2]);
		expect(r1).toEqual(r2);
		expect(r1.items).toHaveLength(1);
		expect(ghCalls("pr")).toHaveLength(1);
		expect(ghCalls("issue")).toHaveLength(1);
	});
});

describe("git-pr pure mappers", () => {
	it("summarizes check rollups across CheckRun and StatusContext entries", () => {
		expect(summarizeChecks([])).toBe("none");
		expect(summarizeChecks(undefined)).toBe("none");
		expect(summarizeChecks([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion: "NEUTRAL" }])).toBe("passing");
		expect(summarizeChecks([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "IN_PROGRESS", conclusion: "" }])).toBe("pending");
		expect(summarizeChecks([{ state: "PENDING" }])).toBe("pending");
		expect(summarizeChecks([{ status: "COMPLETED", conclusion: "TIMED_OUT" }])).toBe("failing");
		expect(summarizeChecks([{ state: "ERROR" }])).toBe("failing");
		expect(summarizeChecks([{ status: "COMPLETED", conclusion: "SOME_NEW_STATE" }])).toBe("failing");
	});

	it("returns null for malformed PR / Issue records", () => {
		expect(mapPullRequest({ number: 1, title: "no url" })).toBeNull();
		expect(mapIssue({ number: 2, title: "no url" })).toBeNull();
		expect(mapPullRequest({ url: "https://example.test/pull/1" })).toBeNull();
	});

	it("describes gh errors concisely", () => {
		expect(describeGhError(Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }))).toBe("未找到 gh CLI");
		expect(describeGhError(Object.assign(new Error("Command failed"), { killed: true }))).toBe("GitHub 查询超时");
		expect(describeGhError(Object.assign(new Error("bad"), { code: "ETIMEDOUT" }))).toBe("GitHub 查询超时");
		expect(describeGhError(new Error("Could not resolve host: api.github.com"))).toBe("网络不可用");
		expect(describeGhError(new Error("first line\nsecond line"))).toBe("first line");
		expect(describeGhError(undefined)).toBe("GitHub 查询失败");
	});
});
