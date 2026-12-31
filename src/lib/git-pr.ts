/**
 * GitHub PR / Issue 状态查询（看板「状态」区）。
 *
 * 只读：解析仓库 origin remote 得到 owner/repo，再调用本机 `gh` CLI 拉取 open 的 PR 与 Issue，
 * 映射为 Kettu board.json 语义的 BoardStatusItem（stateLabel / tone / priority）。
 *
 * 降级原则：gh 未安装、未登录、非 GitHub 仓库、网络失败或超时都安静返回空列表 + 简短 error，
 * 绝不抛异常导致看板接口 500。结果按 owner/repo 内存缓存 45 秒，并发请求合并同一个 Promise。
 */
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import type { BoardRefTone, BoardStatusItem } from "@/lib/contracts/kettu-refresh";
import { gitEnv, scrubbedEnv } from "./child-process-env";
import { parseGithubRemote } from "./github-identity";
import { READONLY_GIT_ARGS, resolveGitBin } from "./git-bin";

const CACHE_TTL_MS = 45_000;
const GH_TIMEOUT_MS = 8_000;
const GH_MAX_BUFFER = 4 * 1024 * 1024;
const GIT_TIMEOUT_MS = 5_000;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_CACHE_ENTRIES = 64;

export interface RepoReferencesResult {
	items: BoardStatusItem[];
	githubRepo: string | null;
	error?: string;
}

export interface ListRepoReferencesOptions {
	/** 跳过 45 秒内存缓存强制重取（进行中的请求仍会合并） */
	force?: boolean;
	/** 每类最多拉取条数（默认 20，上限 100） */
	limit?: number;
}

interface GhLabel {
	name?: unknown;
}

interface GhCheckItem {
	__typename?: unknown;
	conclusion?: unknown;
	status?: unknown;
	state?: unknown;
}

export interface GhPull {
	number?: unknown;
	title?: unknown;
	url?: unknown;
	headRefName?: unknown;
	baseRefName?: unknown;
	isDraft?: unknown;
	reviewDecision?: unknown;
	mergeable?: unknown;
	statusCheckRollup?: unknown;
	updatedAt?: unknown;
	labels?: unknown;
}

export interface GhIssue {
	number?: unknown;
	title?: unknown;
	url?: unknown;
	labels?: unknown;
	comments?: unknown;
	updatedAt?: unknown;
}

interface ExecResult {
	stdout: string;
	stderr: string;
}

interface ExecOptions {
	cwd?: string;
	timeout?: number;
	maxBuffer?: number;
	windowsHide?: boolean;
	env?: NodeJS.ProcessEnv;
}

/** 回调式 execFile 包成 Promise：成功返回 { stdout, stderr }，失败把 stdout/stderr 留在 error 上 */
function runExec(file: string, args: string[], options: ExecOptions): Promise<ExecResult> {
	return new Promise((resolve, reject) => {
		execFile(file, args, options, (error, stdout, stderr) => {
			if (error) {
				const enriched = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
				if (typeof stdout === "string") enriched.stdout = stdout;
				if (typeof stderr === "string") enriched.stderr = stderr;
				reject(enriched);
				return;
			}
			resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
		});
	});
}

/** 离线模式（SDK 也认这个变量）：不发任何网络请求，直接降级 */
export function isOfflineMode(): boolean {
	const value = process.env.PI_OFFLINE;
	if (!value || value === "0") return false;
	return value.toLowerCase() !== "false";
}

/** gh 子进程环境：剥掉凭据类注入变量，但保留 PATH/HOME 与显式配置的 GH_TOKEN / GITHUB_TOKEN */
function ghEnvironment(): NodeJS.ProcessEnv {
	return scrubbedEnv(process.env, {
		allowlist: ["GH_TOKEN", "GITHUB_TOKEN"],
		extra: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "cat" },
	});
}

let resolvedGhBin: string | undefined;

function ghCandidates(): string[] {
	if (resolvedGhBin) return [resolvedGhBin];
	const list = process.platform === "win32"
		? [
			"gh",
			path.join(process.env.ProgramFiles ?? "C:\\Program Files", "GitHub CLI", "gh.exe"),
			path.join(process.env.LOCALAPPDATA ?? "", "Programs", "GitHub CLI", "gh.exe"),
		]
		: ["gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
	return list.filter((candidate, index) => candidate && list.indexOf(candidate) === index);
}

/** 运行 gh：PATH 里的 `gh` 找不到（ENOENT）时退回常见安装位置；其它错误直接抛出交给调用方降级 */
async function runGh(root: string, args: string[]): Promise<string> {
	let lastError: unknown;
	for (const bin of ghCandidates()) {
		try {
			const { stdout } = await runExec(bin, args, {
				cwd: root,
				timeout: GH_TIMEOUT_MS,
				maxBuffer: GH_MAX_BUFFER,
				windowsHide: true,
				env: ghEnvironment(),
			});
			resolvedGhBin = bin;
			return stdout;
		} catch (error) {
			lastError = error;
			if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") throw error;
		}
	}
	throw lastError ?? Object.assign(new Error("gh not found"), { code: "ENOENT" });
}

/** 解析 origin remote 的 `owner/repo`；不是 GitHub 仓库 / 没有 origin 返回 null */
async function resolveGithubRepo(root: string): Promise<string | null> {
	try {
		const git = await resolveGitBin();
		const { stdout } = await runExec(git, [...READONLY_GIT_ARGS, "remote", "get-url", "origin"], {
			cwd: root,
			timeout: GIT_TIMEOUT_MS,
			maxBuffer: 256 * 1024,
			windowsHide: true,
			env: gitEnv({ GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" }),
		});
		return parseGithubRemote(stdout)?.repo ?? null;
	} catch {
		return null;
	}
}

type ChecksState = "none" | "passing" | "pending" | "failing";

const FAILED_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const PASSED_CONCLUSIONS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);

function upper(value: unknown): string {
	return typeof value === "string" ? value.toUpperCase() : "";
}

/** 汇总 statusCheckRollup（CheckRun 用 status/conclusion，旧式 StatusContext 用 state） */
export function summarizeChecks(rollup: unknown): ChecksState {
	if (!Array.isArray(rollup) || rollup.length === 0) return "none";
	let pending = false;
	let failed = false;
	let seen = 0;
	for (const raw of rollup) {
		if (!raw || typeof raw !== "object") continue;
		const check = raw as GhCheckItem;
		const conclusion = upper(check.conclusion);
		const state = upper(check.state);
		const status = upper(check.status);
		if (!conclusion && !state && !status) continue;
		seen += 1;
		if (state) {
			// StatusContext：SUCCESS / FAILURE / ERROR / PENDING / EXPECTED
			if (state === "FAILURE" || state === "ERROR") failed = true;
			else if (state !== "SUCCESS") pending = true;
			continue;
		}
		// CheckRun：status 为 COMPLETED 时看 conclusion
		if (conclusion && FAILED_CONCLUSIONS.has(conclusion)) {
			failed = true;
			continue;
		}
		if (status && status !== "COMPLETED") {
			pending = true;
			continue;
		}
		if (conclusion && PASSED_CONCLUSIONS.has(conclusion)) continue;
		if (!conclusion) {
			pending = true;
			continue;
		}
		// 未知的 conclusion 视为未通过，避免误报「就绪」
		failed = true;
	}
	if (seen === 0) return "none";
	if (failed) return "failing";
	if (pending) return "pending";
	return "passing";
}

function labelNames(labels: unknown): string[] {
	if (!Array.isArray(labels)) return [];
	const out: string[] = [];
	for (const label of labels) {
		const name = (label as GhLabel | null | undefined)?.name;
		if (typeof name === "string" && name) out.push(name);
	}
	return out;
}

function parseTimestamp(value: unknown): number {
	if (typeof value !== "string" || !value) return 0;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

/** 把 `gh pr list --json` 的一条 PR 映射为 BoardStatusItem（字段不完整时返回 null） */
export function mapPullRequest(pr: GhPull): BoardStatusItem | null {
	const number = typeof pr.number === "number" ? pr.number : Number(pr.number);
	const url = typeof pr.url === "string" ? pr.url : "";
	if (!Number.isFinite(number) || !url) return null;
	const title = typeof pr.title === "string" ? pr.title : "";
	const checks = summarizeChecks(pr.statusCheckRollup);
	const review = upper(pr.reviewDecision);
	const mergeable = upper(pr.mergeable);

	let stateLabel: string;
	let tone: BoardRefTone;
	let priority: number;
	if (pr.isDraft === true) {
		stateLabel = "草稿";
		tone = "draft";
		priority = 20;
	} else if (checks === "failing") {
		stateLabel = "失败";
		tone = "danger";
		priority = 30;
	} else if (review === "CHANGES_REQUESTED") {
		stateLabel = "需修改";
		tone = "warn";
		priority = 30;
	} else if (mergeable === "CONFLICTING") {
		stateLabel = "冲突";
		tone = "danger";
		priority = 30;
	} else if (review === "APPROVED" || checks === "passing") {
		stateLabel = "就绪";
		tone = "success";
		priority = 25;
	} else {
		stateLabel = "进行中";
		tone = "info";
		priority = 22;
	}

	const labels = labelNames(pr.labels);
	return {
		key: `pr:${url}`,
		kind: "pull",
		number,
		title,
		url,
		stateLabel,
		tone,
		...(typeof pr.headRefName === "string" && pr.headRefName ? { head: pr.headRefName } : {}),
		...(typeof pr.baseRefName === "string" && pr.baseRefName ? { base: pr.baseRefName } : {}),
		...(labels.length > 0 ? { labels } : {}),
		updatedAt: parseTimestamp(pr.updatedAt),
		priority,
	};
}

/** 把 `gh issue list --json` 的一条 Issue 映射为 BoardStatusItem（字段不完整时返回 null） */
export function mapIssue(issue: GhIssue): BoardStatusItem | null {
	const number = typeof issue.number === "number" ? issue.number : Number(issue.number);
	const url = typeof issue.url === "string" ? issue.url : "";
	if (!Number.isFinite(number) || !url) return null;
	const title = typeof issue.title === "string" ? issue.title : "";
	const labels = labelNames(issue.labels);
	const comments = Array.isArray(issue.comments)
		? issue.comments.length
		: typeof issue.comments === "number" && Number.isFinite(issue.comments)
			? issue.comments
			: undefined;
	return {
		key: `issue:${url}`,
		kind: "issue",
		number,
		title,
		url,
		stateLabel: "打开",
		tone: "success",
		...(labels.length > 0 ? { labels } : {}),
		...(comments !== undefined ? { comments } : {}),
		updatedAt: parseTimestamp(issue.updatedAt),
		priority: 15,
	};
}

/** 把 gh 失败原因收敛成一句简短中文，避免把整段 stderr / 命令路径抛给前端 */
export function describeGhError(error: unknown): string {
	if (!error) return "GitHub 查询失败";
	const err = error as { code?: unknown; stderr?: unknown; message?: unknown; killed?: unknown; signal?: unknown };
	const code = typeof err.code === "string" ? err.code : "";
	const stderr = typeof err.stderr === "string" ? err.stderr : "";
	const message = typeof err.message === "string" ? err.message : String(error);
	const text = (stderr || message).trim();
	if (code === "ENOENT") return "未找到 gh CLI";
	if (err.killed === true || code === "ETIMEDOUT" || /timed?\s*out|ETIMEDOUT/i.test(text)) return "GitHub 查询超时";
	if (/not logged in|auth login|no oauth token|bad credentials|requires authentication|HTTP 401|HTTP 403|GH_TOKEN/i.test(text)) {
		return "GitHub CLI 未登录或令牌无效";
	}
	if (/could not resolve host|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|dial tcp|proxyconnect|TLS handshake|network is unreachable/i.test(text)) {
		return "网络不可用";
	}
	if (/not a git repository|no git remotes|none of the git remotes/i.test(text)) return "非 GitHub 仓库";
	const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
	return firstLine ? firstLine.slice(0, 120) : "GitHub 查询失败";
}

function clampLimit(limit: unknown): number {
	if (typeof limit !== "number" || !Number.isFinite(limit)) return DEFAULT_LIMIT;
	return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
}

function compareItems(a: BoardStatusItem, b: BoardStatusItem): number {
	return b.priority - a.priority || b.updatedAt - a.updatedAt || b.number - a.number;
}

function parseList<T>(raw: string): T[] {
	const parsed = JSON.parse(raw) as unknown;
	if (!Array.isArray(parsed)) throw new Error("unexpected gh output");
	return parsed as T[];
}

async function fetchRepoReferences(root: string, githubRepo: string, limit: number): Promise<RepoReferencesResult> {
	const prFields = "number,title,url,headRefName,baseRefName,isDraft,reviewDecision,mergeable,statusCheckRollup,updatedAt,labels";
	const issueFields = "number,title,url,labels,comments,updatedAt";
	const [pullsRes, issuesRes] = await Promise.allSettled([
		runGh(root, ["pr", "list", "--repo", githubRepo, "--state", "open", "--limit", String(limit), "--json", prFields]),
		runGh(root, ["issue", "list", "--repo", githubRepo, "--state", "open", "--limit", String(limit), "--json", issueFields]),
	]);

	const byKey = new Map<string, BoardStatusItem>();
	const errors: string[] = [];
	const add = (item: BoardStatusItem | null) => {
		if (item && !byKey.has(item.key)) byKey.set(item.key, item);
	};

	if (pullsRes.status === "fulfilled") {
		try {
			for (const pr of parseList<GhPull>(pullsRes.value)) add(mapPullRequest(pr));
		} catch (error) {
			errors.push(describeGhError(error));
		}
	} else {
		errors.push(describeGhError(pullsRes.reason));
	}
	if (issuesRes.status === "fulfilled") {
		try {
			for (const issue of parseList<GhIssue>(issuesRes.value)) add(mapIssue(issue));
		} catch (error) {
			errors.push(describeGhError(error));
		}
	} else {
		errors.push(describeGhError(issuesRes.reason));
	}

	const items = [...byKey.values()].sort(compareItems);
	// 只有一边失败时仍返回另一边能拿到的条目，同时带上简短原因提示
	return {
		items,
		githubRepo,
		...(errors.length > 0 ? { error: errors[0] } : {}),
	};
}

const cache = new Map<string, { at: number; value: RepoReferencesResult }>();
const inflight = new Map<string, Promise<RepoReferencesResult>>();

/** 测试用：清空 PR/Issue 缓存与解析出的 gh 路径 */
export function clearRepoReferencesCache(): void {
	cache.clear();
	inflight.clear();
	resolvedGhBin = undefined;
}

/**
 * 查询仓库的 open PR 与 Issue（按 priority 降序、updatedAt 降序）。
 * 任何失败都返回 `{ items: [], githubRepo, error }`，不抛异常。
 */
export async function listRepoReferences(root: string, options: ListRepoReferencesOptions = {}): Promise<RepoReferencesResult> {
	if (typeof root !== "string" || !root.trim()) return { items: [], githubRepo: null };
	const githubRepo = await resolveGithubRepo(root);
	if (!githubRepo) return { items: [], githubRepo: null };
	if (isOfflineMode()) return { items: [], githubRepo, error: "离线模式，已跳过 GitHub 状态查询" };

	const key = githubRepo.toLowerCase();
	const now = Date.now();
	if (options.force !== true) {
		const hit = cache.get(key);
		if (hit && now - hit.at < CACHE_TTL_MS) return hit.value;
		if (hit) cache.delete(key);
	}

	const pending = inflight.get(key);
	if (pending) return pending;

	const limit = clampLimit(options.limit);
	let task: Promise<RepoReferencesResult>;
	task = fetchRepoReferences(root, githubRepo, limit)
		.then((value) => {
			cache.delete(key);
			cache.set(key, { at: Date.now(), value });
			while (cache.size > MAX_CACHE_ENTRIES) {
				const oldest = cache.keys().next().value;
				if (oldest === undefined) break;
				cache.delete(oldest);
			}
			return value;
		})
		.catch((error: unknown): RepoReferencesResult => ({
			items: [],
			githubRepo,
			error: describeGhError(error),
		}))
		.finally(() => {
			if (inflight.get(key) === task) inflight.delete(key);
		});
	inflight.set(key, task);
	return task;
}

/* -------------------------------------------------------------------------- */
/* 创建 Pull Request（仅在用户明确点击「推送并创建 PR」时调用，绝不自动触发）      */
/* -------------------------------------------------------------------------- */

const PR_CREATE_TIMEOUT_MS = 60_000;
const GH_INPUT_MAX_BUFFER = 1024 * 1024;

export interface CreatePullRequestOptions {
	root: string;
	/** origin 对应的 `owner/repo` */
	repo: string;
	branch: string;
	base: string;
	title: string;
	body: string;
	draft: boolean;
}

/** 去掉可能出现在 gh/git 错误里的本地路径与 URL 凭据，只保留一句可读提示 */
export function sanitizeGhText(message: string): string {
	const text = message
		.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
		.replace(/(^|[^A-Za-z0-9+.-])([A-Za-z]:[\\/][^\r\n"'<>]*)/g, "$1[local path]")
		.replace(/\\\\[^\r\n"'<>]*/g, "[local path]")
		.replace(/(^|[\s'"(])(\/[^\s"'<>]*)/g, "$1[local path]")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

/** 把 `gh pr create` 的失败原因收敛成一句简短中文 */
export function describePrCreateError(error: unknown): string {
	const err = error as { code?: unknown; stderr?: unknown; message?: unknown; killed?: unknown } | undefined;
	const code = typeof err?.code === "string" ? err.code : "";
	const stderr = typeof err?.stderr === "string" ? err.stderr : "";
	const message = typeof err?.message === "string" ? err.message : error ? String(error) : "";
	const text = `${stderr}\n${message}`.trim();
	if (code === "ENOENT") return "未找到 gh CLI，请先安装 GitHub CLI";
	if (err?.killed === true || code === "ETIMEDOUT" || /timed?\s*out|ETIMEDOUT/i.test(text)) return "GitHub CLI 请求超时";
	if (/not logged in|auth login|no oauth token|bad credentials|requires authentication|HTTP 401|HTTP 403|GH_TOKEN/i.test(text)) {
		return "GitHub CLI 未登录或令牌无效";
	}
	if (/could not resolve host|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|dial tcp|proxyconnect|TLS handshake|network is unreachable/i.test(text)) {
		return "网络不可用";
	}
	if (/pull request .*already exists|already exists.*pull request/i.test(text)) {
		return "该分支已存在对应的 Pull Request";
	}
	if (/No commits between/i.test(text)) return "目标分支与当前分支之间没有新提交，无法创建 Pull Request";
	if (/(base branch|Base ref)/i.test(text) && /(not found|does not exist|invalid|must be a branch)/i.test(text)) {
		return "目标分支在 GitHub 远端不存在";
	}
	const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
	return firstLine ? sanitizeGhText(firstLine) : "创建 Pull Request 失败";
}

/** 运行 gh 并把 input 通过 stdin 交给它（PR 正文走 stdin，避免命令行长度与转义问题） */
function spawnGhWithInput(bin: string, cwd: string, args: string[], input: string, timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, {
			cwd,
			windowsHide: true,
			env: ghEnvironment(),
			stdio: ["pipe", "pipe", "pipe"],
		});
		const outChunks: Buffer[] = [];
		const errChunks: Buffer[] = [];
		let outBytes = 0;
		let errBytes = 0;
		let settled = false;
		let timedOut = false;
		let killEscalation: ReturnType<typeof setTimeout> | undefined;
		let hardSettleTimer: ReturnType<typeof setTimeout> | undefined;
		const timeoutError = () => Object.assign(new Error(`gh ${args[0] ?? "command"} timed out`), { killed: true, code: "ETIMEDOUT" });
		const finish = (error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(killEscalation);
			clearTimeout(hardSettleTimer);
			if (error) reject(error);
			else resolve({ stdout: Buffer.concat(outChunks).toString("utf8"), stderr: Buffer.concat(errChunks).toString("utf8") });
		};
		const timer = setTimeout(() => {
			if (settled || timedOut) return;
			timedOut = true;
			child.kill("SIGTERM");
			killEscalation = setTimeout(() => {
				try { child.kill("SIGKILL"); } catch { /* 已退出 */ }
				child.stdin?.destroy();
				child.stdout?.destroy();
				child.stderr?.destroy();
				hardSettleTimer = setTimeout(() => finish(timeoutError()), 500);
				hardSettleTimer.unref?.();
			}, 2_000);
			killEscalation.unref?.();
		}, timeoutMs);
		child.stdout?.on("data", (chunk: Buffer) => {
			if (outBytes >= GH_INPUT_MAX_BUFFER) return;
			const take = outBytes + chunk.length > GH_INPUT_MAX_BUFFER ? chunk.subarray(0, GH_INPUT_MAX_BUFFER - outBytes) : chunk;
			outChunks.push(take);
			outBytes += take.length;
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (errBytes >= GH_INPUT_MAX_BUFFER) return;
			const take = errBytes + chunk.length > GH_INPUT_MAX_BUFFER ? chunk.subarray(0, GH_INPUT_MAX_BUFFER - errBytes) : chunk;
			errChunks.push(take);
			errBytes += take.length;
		});
		child.on("error", (error) => finish(timedOut ? timeoutError() : error));
		child.on("close", (code) => {
			if (timedOut) {
				finish(timeoutError());
				return;
			}
			if (code === 0) {
				finish();
				return;
			}
			const stderr = Buffer.concat(errChunks).toString("utf8").trim();
			const stdout = Buffer.concat(outChunks).toString("utf8").trim();
			finish(Object.assign(new Error(stderr || stdout || `gh exited with ${code}`), { code, stderr, stdout }));
		});
		if (child.stdin) {
			child.stdin.on("error", () => undefined);
			child.stdin.end(input, "utf8");
		}
	});
}

async function runGhWithInput(root: string, args: string[], input: string, timeoutMs = PR_CREATE_TIMEOUT_MS): Promise<string> {
	let lastError: unknown;
	for (const bin of ghCandidates()) {
		try {
			const { stdout } = await spawnGhWithInput(bin, root, args, input, timeoutMs);
			resolvedGhBin = bin;
			return stdout;
		} catch (error) {
			lastError = error;
			if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") throw error;
		}
	}
	throw lastError ?? Object.assign(new Error("gh not found"), { code: "ENOENT" });
}

/**
 * 用本机 gh CLI 在 origin 对应的 GitHub 仓库上创建 PR。
 * 调用方（git-service.gitCreatePr）已经校验分支、基分支与推送目标；这里只负责调用 gh 并解析 PR 链接。
 */
export async function createGithubPullRequest(options: CreatePullRequestOptions): Promise<{ url: string }> {
	if (isOfflineMode()) throw new Error("离线模式，无法创建 Pull Request");
	const args = [
		"pr",
		"create",
		`--repo=${options.repo}`,
		`--base=${options.base}`,
		`--head=${options.branch}`,
		`--title=${options.title}`,
		"--body-file=-",
		...(options.draft ? ["--draft"] : []),
	];
	let stdout: string;
	try {
		stdout = await runGhWithInput(options.root, args, options.body);
	} catch (error) {
		throw new Error(describePrCreateError(error));
	}
	const match = stdout.match(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+/);
	if (!match) throw new Error("GitHub CLI 未返回 Pull Request 链接");
	const url = match[0];
	const expectedPrefix = `https://github.com/${options.repo}/pull/`;
	if (!url.toLowerCase().startsWith(expectedPrefix.toLowerCase())) {
		throw new Error("GitHub CLI 返回的 Pull Request 链接与目标仓库不一致");
	}
	return { url };
}
