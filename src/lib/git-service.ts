/**
 * git-service：会话工作区的 Git 状态、差异与工作台写操作（暂存 / 按块暂存 / 提交 / 推送 / 拉取）。
 * 所有 git 命令以仓库根为 cwd 运行，因为 porcelain 输出的路径都相对仓库根。
 */
import { execFile, spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parseNumstat, resolveGitBin } from "./growth-service";
import { decodeFilePreview, type DecodedFilePreview } from "./file-preview";
import { BoundaryError, isPathInside, resolveWorkspacePath } from "./path-security";
import { gitRecords } from "./git-records";
import { gitEnv } from "./child-process-env";
import { buildSingleHunkPatch, parseRawPatchBlocks, type RawHunkAnchor } from "./git-hunk";
import { utf8Prefix } from "./text-sanitize";
import { parseGithubRemote } from "./github-identity";
import { createGithubPullRequest, isOfflineMode } from "./git-pr";

const exec = promisify(execFile);

export class GitActionError extends Error {
	status: number;
	code?: string;
	constructor(message: string, status = 400, code?: string) {
		super(message);
		this.name = "GitActionError";
		this.status = status;
		this.code = code;
	}
}

export interface GitFileEntry {
	path: string;
	/** 重命名 / 复制时的原路径 */
	from?: string;
	/** 暂存区状态字母（" " 表示无） */
	indexStatus: string;
	/** 工作区状态字母（" " 表示无） */
	workStatus: string;
	kind: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
	/** 相对 HEAD 的新增行数（numstat；未跟踪文件按限量读取估算，二进制为 0） */
	add?: number;
	/** 相对 HEAD 的删除行数（numstat；未跟踪文件为 0） */
	del?: number;
	/** 二进制文件（numstat "-" 或未跟踪文件含 NUL 字节） */
	binary?: boolean;
}

export interface GitCommit {
	hash: string;
	subject: string;
	author: string;
	/** 精确提交时间（YYYY-MM-DD HH:mm，字段名沿用 relative 兼容既有接口） */
	relative: string;
	/** 提交时间（毫秒时间戳） */
	timestamp?: number;
	/** 指向该提交的分支与标签（含 origin 远端分支，HEAD 解引用为分支名） */
	refs?: string[];
}

function formatCommitTimestamp(ms: number): string {
	const d = new Date(ms);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface GitCommitFile {
	path: string;
	from?: string;
	status: "A" | "M" | "D" | "R" | "C";
	add: number;
	del: number;
	binary: boolean;
}

export interface GitStatusCounts {
	total: number;
	conflicts: number;
	staged: number;
	unstaged: number;
	untracked: number;
}

export interface GitInfo {
	/** 机器上找不到 git 命令 */
	available: boolean;
	isRepo: boolean;
	/** 仓库根（用于把面板里的相对路径映射回文件面板） */
	root: string | null;
	branch: string | null;
	upstream: string | null;
	ahead: number;
	behind: number;
	detached: boolean;
	files: GitFileEntry[];
	counts?: GitStatusCounts;
	/** 相对 HEAD 的新增行数（staged + unstaged；untracked 不计，二进制跳过） */
	insertions?: number;
	/** 相对 HEAD 的删除行数（staged + unstaged；untracked 不计，二进制跳过） */
	deletions?: number;
	/** 状态读取失败时文件变更未知；不能把空 files 解读为工作区干净。 */
	statusError?: string;
	commits: GitCommit[];
	/** origin 远端对应的 GitHub 仓库 `owner/repo`（非 GitHub / 无 origin 为 null；仅完整查询返回） */
	githubRepo?: string | null;
	/** 默认分支（origin/HEAD，退回本地 main/master；仅完整查询返回） */
	defaultBranch?: string | null;
	/** 未推送提交总数（有 upstream 按 upstream；否则与默认远端同名分支比较；仅完整查询返回） */
	unpublished?: number;
	/** 最近未推送提交（至多 8 条；仅完整查询返回） */
	unpublishedCommits?: GitCommit[];
}

export interface GitBranchItem {
	name: string;
	kind: "local" | "remote";
	current: boolean;
	upstream?: string;
	remote?: string;
	shortName?: string;
}

export interface GitBranchesResult {
	available: boolean;
	isRepo: boolean;
	root: string | null;
	current: string | null;
	detached: boolean;
	headCommit?: string;
	local: GitBranchItem[];
	remote: GitBranchItem[];
}

const EMPTY: GitInfo = {
	available: true,
	isRepo: false,
	root: null,
	branch: null,
	upstream: null,
	ahead: 0,
	behind: 0,
	detached: false,
	files: [],
	insertions: 0,
	deletions: 0,
	commits: [],
};

/** 摘要 / 抽屉单次差异输出上限 */
const MAX_DIFF_BYTES = 400 * 1024;
/** 全文件并排查看（FileViewer）的单文件差异输出上限（与 growth-service 对齐） */
const MAX_FULL_DIFF_BYTES = 4 * 1024 * 1024;
/** 全文回退预览上限 */
const MAX_CONTENT_BYTES = 256 * 1024;

const SAFE_GIT_ARGS = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.hooksPath=", "-c", "i18n.logOutputEncoding=UTF-8", "-c", "core.pager=cat", "-c", "core.quotePath=false"];
/** 提交与远程同步允许触发用户配置 hooks（如 pre-commit / pre-push） */
const USER_HOOK_GIT_ARGS = ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "i18n.logOutputEncoding=UTF-8", "-c", "core.pager=cat", "-c", "core.quotePath=false"];

/** 进程内按仓库根串行化写操作，避免连续点击快速暂存/取消暂存撞上 .git/index.lock */
const repoLocks = new Map<string, Promise<unknown>>();

function repoLockKey(root: string): string {
	let canonical = root;
	try { canonical = realpathSync.native(root); } catch { canonical = path.resolve(root); }
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

async function withRepoLock<T>(root: string, task: () => Promise<T>): Promise<T> {
	const key = repoLockKey(root);
	const prior = repoLocks.get(key) ?? Promise.resolve();
	const next = prior.catch(() => undefined).then(task);
	repoLocks.set(key, next);
	try {
		return await next;
	} finally {
		if (repoLocks.get(key) === next) repoLocks.delete(key);
	}
}

/**
 * A6/G3：git 子进程不再整体继承 `process.env`。`gitEnv` 默认剥掉名字像凭据的变量
 * （启动令牌/provider key/代理口令）并移除继承的 GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE
 * 等会话注入变量；PATH/HOME/LC_ALL 及 git 正常联网所需变量保留，`extra` 补 git 必需值。
 */
function gitEnvironment(cwd: string, readOnly = true, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	return gitEnv({
		...(readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
		GIT_TERMINAL_PROMPT: "0",
		GIT_CEILING_DIRECTORIES: path.dirname(cwd),
		LC_ALL: "C",
		...extra,
	}) as NodeJS.ProcessEnv;
}

/** 与生长记录共用解析出的 git（macOS 从 GUI / launchd 启动时 PATH 里常常没有 Homebrew 的 git） */
async function runGit(cwd: string, args: string[], maxBuffer = 4 * 1024 * 1024, timeoutMs = 15_000): Promise<string> {
	return exec(await resolveGitBin(), [...SAFE_GIT_ARGS, ...args], { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, env: gitEnvironment(cwd, true) }).then((r) => r.stdout);
}

/** 运行写操作或联网 git 命令（可选 stdin、支持 hooks、自定义超时） */
async function runGitCommand(
	cwd: string,
	args: string[],
	opts: { input?: string | Buffer; allowHooks?: boolean; timeoutMs?: number; envExtra?: Record<string, string> } = {},
): Promise<{ stdout: string; stderr: string }> {
	const git = await resolveGitBin();
	const prefix = opts.allowHooks ? USER_HOOK_GIT_ARGS : SAFE_GIT_ARGS;
	const timeoutMs = opts.timeoutMs ?? 15_000;
	return new Promise((resolve, reject) => {
		const child = spawn(git, [...prefix, ...args], {
			cwd,
			windowsHide: true,
			env: gitEnvironment(cwd, false, opts.envExtra),
			stdio: [opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
		});
		const MAX_CMD_OUTPUT_BYTES = 2 * 1024 * 1024;
		const outChunks: Buffer[] = [];
		const errChunks: Buffer[] = [];
		let outBytes = 0;
		let errBytes = 0;
		let settled = false;
		let abortError: Error | undefined;
		let killEscalation: ReturnType<typeof setTimeout> | undefined;
		let hardSettleTimer: ReturnType<typeof setTimeout> | undefined;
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
			if (abortError || settled) return;
			abortError = new GitActionError(`git ${args[0]} 超时`, 504);
			child.kill("SIGTERM");
			killEscalation = setTimeout(() => {
				try { child.kill("SIGKILL"); } catch { /* 已退出 */ }
				child.stdin?.destroy();
				child.stdout?.destroy();
				child.stderr?.destroy();
				hardSettleTimer = setTimeout(() => finish(abortError), 500);
				hardSettleTimer.unref?.();
			}, 2_000);
			killEscalation.unref?.();
		}, timeoutMs);
		child.stdout?.on("data", (chunk: Buffer) => {
			if (outBytes >= MAX_CMD_OUTPUT_BYTES) return;
			const take = outBytes + chunk.length > MAX_CMD_OUTPUT_BYTES ? chunk.subarray(0, MAX_CMD_OUTPUT_BYTES - outBytes) : chunk;
			outChunks.push(take);
			outBytes += take.length;
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (errBytes >= MAX_CMD_OUTPUT_BYTES) return;
			const take = errBytes + chunk.length > MAX_CMD_OUTPUT_BYTES ? chunk.subarray(0, MAX_CMD_OUTPUT_BYTES - errBytes) : chunk;
			errChunks.push(take);
			errBytes += take.length;
		});
		child.on("error", (err) => finish(abortError ?? err));
		child.on("close", (code) => {
			if (abortError) finish(abortError);
			else if (code === 0) finish();
			else {
				const err = Buffer.concat(errChunks).toString("utf8").trim();
				const out = Buffer.concat(outChunks).toString("utf8").trim();
				finish(new Error(err || out || `git ${args[0]} exited with ${code}`));
			}
		});
		if (opts.input !== undefined && child.stdin) {
			child.stdin.on("error", () => undefined);
			if (Buffer.isBuffer(opts.input)) child.stdin.end(opts.input);
			else child.stdin.end(opts.input, "utf8");
		}
	});
}

/** Drain the whole command while retaining only a bounded preview. Large diffs cannot fill execFile's buffer. */
async function runGitPatch(cwd: string, args: string[], limitBytes = MAX_DIFF_BYTES): Promise<{ patch: string; truncated: boolean }> {
	const git = await resolveGitBin();
	return new Promise((resolve, reject) => {
		const child = spawn(git, [...SAFE_GIT_ARGS, ...args], { cwd, windowsHide: true, env: gitEnvironment(cwd, true), stdio: ["ignore", "pipe", "pipe"] });
		const chunks: Buffer[] = [];
		let retained = 0, total = 0, stderr = "", settled = false;
		const finish = (error?: Error) => {
			if (settled) return; settled = true; clearTimeout(timer);
			if (error) reject(error);
			else resolve({ patch: utf8Prefix(Buffer.concat(chunks, retained), limitBytes).toString("utf8"), truncated: total > limitBytes });
		};
		const timer = setTimeout(() => { child.kill(); finish(new Error("git diff timed out")); }, 15_000);
		child.stdout.on("data", (chunk: Buffer) => {
			total += chunk.length;
			if (retained < limitBytes + 4) { const part = chunk.subarray(0, limitBytes + 4 - retained); chunks.push(part); retained += part.length; }
		});
		child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-8192); });
		child.on("error", (error) => finish(error));
		child.on("close", (code) => finish(code === 0 ? undefined : new Error(stderr.trim() || "git diff exited with " + code)));
	});
}

/** 读取未截断原始字节块用于服务端切块暂存，带合理上限避免意外撑爆内存 */
async function runGitRawStdout(cwd: string, args: string[], maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
	const git = await resolveGitBin();
	return new Promise((resolve, reject) => {
		const child = spawn(git, [...SAFE_GIT_ARGS, ...args], { cwd, windowsHide: true, env: gitEnvironment(cwd, false), stdio: ["ignore", "pipe", "pipe"] });
		const chunks: Buffer[] = [];
		let total = 0, stderr = "", settled = false;
		let abortError: Error | undefined;
		let killEscalation: ReturnType<typeof setTimeout> | undefined;
		let hardSettleTimer: ReturnType<typeof setTimeout> | undefined;
		const finish = (error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(killEscalation);
			clearTimeout(hardSettleTimer);
			if (error) reject(error);
			else resolve(Buffer.concat(chunks, total));
		};
		const terminate = (err: Error) => {
			if (abortError || settled) return;
			abortError = err;
			child.kill("SIGTERM");
			killEscalation = setTimeout(() => {
				try { child.kill("SIGKILL"); } catch { /* 已退出 */ }
				child.stdout?.destroy();
				child.stderr?.destroy();
				hardSettleTimer = setTimeout(() => finish(abortError), 500);
				hardSettleTimer.unref?.();
			}, 2_000);
			killEscalation.unref?.();
		};
		const timer = setTimeout(() => terminate(new Error("git diff timed out")), 15_000);
		child.stdout.on("data", (chunk: Buffer) => {
			if (abortError) return;
			total += chunk.length;
			if (total > maxBytes) {
				terminate(new GitActionError("文件差异过大，无法按块暂存，请直接暂存整文件", 413));
				return;
			}
			chunks.push(chunk);
		});
		child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-8192); });
		child.on("error", (err) => finish(abortError ?? err));
		child.on("close", (code) => finish(abortError ?? (code === 0 ? undefined : new Error(stderr.trim() || `git exited with ${code}`))));
	});
}

function kindOf(x: string, y: string): GitFileEntry["kind"] {
	if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) return "conflict";
	const letter = x !== "." ? x : y;
	if (letter === "A") return "added";
	if (letter === "D") return "deleted";
	if (letter === "R" || letter === "C") return "renamed";
	return "modified";
}

/** 解析仓库根（GitHub 身份解析也要用，所以导出） */
export async function repoRoot(cwd: string): Promise<{ available: boolean; root: string | null }> {
	try {
		const out = (await runGit(cwd, ["rev-parse", "--show-toplevel"])).trim();
		const root = out ? path.resolve(out) : null;
		return { available: true, root: root && isPathInside(cwd, root) ? root : null };
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return { available: false, root: null };
		const stderr = String((error as { stderr?: unknown }).stderr ?? "");
		if (/not a git repository/i.test(stderr)) return { available: true, root: null };
		throw new Error(stderr.trim() || (error instanceof Error ? error.message : String(error)));
	}
}

/**
 * 相对 HEAD 的增删行统计与逐文件 numstat（看板「Git」区的 +N / -M 与文件列表的 +add / -del）。
 * 口径：`git diff --numstat -z HEAD` 同时包含 staged 与 unstaged 相对 HEAD 的变动；
 * 顶层 insertions/deletions 不计 untracked 与二进制；files[i] 的 add/del/binary 由调用方再叠加未跟踪文件。
 * 尚无 commit 的空仓库（HEAD 不存在）退回 `git diff --numstat`（工作区 vs 索引）
 * 并叠加 `--cached`（索引 vs 空树），按路径合并。
 * 并发调用按仓库根合并进行中的 Promise；不缓存已完成结果，避免暂存/提交后读到旧数字。
 */
interface FileNumstat {
	add: number;
	del: number;
	binary: boolean;
}

interface DiffStatsResult {
	insertions: number;
	deletions: number;
	byPath: Map<string, FileNumstat>;
}

function mergeNumstatOutputs(outputs: string[]): DiffStatsResult {
	const byPath = new Map<string, FileNumstat>();
	let insertions = 0;
	let deletions = 0;
	for (const raw of outputs) {
		for (const [filePath, entry] of parseNumstat(raw)) {
			insertions += entry.add;
			deletions += entry.del;
			const prior = byPath.get(filePath);
			if (prior) {
				prior.add += entry.add;
				prior.del += entry.del;
				prior.binary = prior.binary || entry.binary;
			} else {
				byPath.set(filePath, { add: entry.add, del: entry.del, binary: entry.binary });
			}
		}
	}
	return { insertions, deletions, byPath };
}

const inflightLineStats = new Map<string, Promise<DiffStatsResult>>();

function loadDiffStats(root: string): Promise<DiffStatsResult> {
	const key = repoLockKey(root);
	const existing = inflightLineStats.get(key);
	if (existing) return existing;
	let task: Promise<DiffStatsResult>;
	task = (async () => {
		try {
			const base = ["diff", "--no-ext-diff", "--no-textconv", "--numstat", "-z"];
			const maxBuffer = 2 * 1024 * 1024;
			const timeoutMs = 8_000;
			if (await hasHeadCommit(root)) {
				return mergeNumstatOutputs([await runGit(root, [...base, "HEAD"], maxBuffer, timeoutMs)]);
			}
			const [unstaged, staged] = await Promise.all([
				runGit(root, base, maxBuffer, timeoutMs),
				runGit(root, [...base, "--cached"], maxBuffer, timeoutMs),
			]);
			return mergeNumstatOutputs([unstaged, staged]);
		} catch {
			// 行数只是展示增强：任何失败（损坏索引、超时）都降级为 0，不影响状态读取
			return { insertions: 0, deletions: 0, byPath: new Map() };
		}
	})().finally(() => {
		if (inflightLineStats.get(key) === task) inflightLineStats.delete(key);
	});
	inflightLineStats.set(key, task);
	return task;
}

/** 未跟踪文件的行数估算上限：最多扫描的文件数、单文件读取字节、总读取字节 */
const UNTRACKED_STATS_MAX_FILES = 200;
const UNTRACKED_STATS_MAX_FILE_BYTES = 256 * 1024;
const UNTRACKED_STATS_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
/** 与 git 判定二进制一致：前 8000 字节里出现 NUL */
const BINARY_PROBE_BYTES = 8000;

async function readUntrackedStat(abs: string, size: number, limit: number): Promise<FileNumstat | null> {
	let handle: Awaited<ReturnType<typeof fs.open>>;
	try {
		handle = await fs.open(abs, "r");
	} catch {
		return null;
	}
	try {
		const buffer = Buffer.alloc(limit);
		let readTotal = 0;
		while (readTotal < limit) {
			const { bytesRead } = await handle.read(buffer, readTotal, limit - readTotal, readTotal);
			if (bytesRead === 0) break;
			readTotal += bytesRead;
		}
		const data = buffer.subarray(0, readTotal);
		if (data.subarray(0, Math.min(readTotal, BINARY_PROBE_BYTES)).includes(0)) {
			return { add: 0, del: 0, binary: true };
		}
		let lines = 0;
		for (let i = 0; i < readTotal; i++) if (data[i] === 0x0a) lines++;
		// 文件完整读完且末尾没有换行时，最后一行也算一行（与 git numstat 一致）
		if (readTotal >= size && readTotal > 0 && data[readTotal - 1] !== 0x0a) lines++;
		return { add: lines, del: 0, binary: false };
	} catch {
		return null;
	} finally {
		await handle.close().catch(() => undefined);
	}
}

async function attachUntrackedStats(root: string, files: GitFileEntry[]): Promise<void> {
	let scanned = 0;
	let budget = UNTRACKED_STATS_MAX_TOTAL_BYTES;
	for (const file of files) {
		if (file.kind !== "untracked") continue;
		if (scanned >= UNTRACKED_STATS_MAX_FILES || budget <= 0) break;
		scanned++;
		const abs = path.resolve(root, file.path);
		if (!isPathInside(root, abs)) continue;
		const stat = await fs.lstat(abs).catch(() => null);
		if (!stat?.isFile()) continue;
		const limit = Math.min(stat.size, UNTRACKED_STATS_MAX_FILE_BYTES, budget);
		const result = await readUntrackedStat(abs, stat.size, limit);
		if (!result) continue;
		budget -= limit;
		file.add = result.add;
		file.del = result.del;
		file.binary = result.binary;
	}
}

interface RepoStatusSnapshot {
	branch: string | null;
	upstream: string | null;
	ahead: number;
	behind: number;
	hasAb: boolean;
	detached: boolean;
	unborn: boolean;
	files: GitFileEntry[];
	counts: GitStatusCounts;
}

async function readRepoStatus(root: string): Promise<RepoStatusSnapshot> {
	let branch: string | null = null;
	let upstream: string | null = null;
	let ahead = 0;
	let behind = 0;
	let hasAb = false;
	let detached = false;
	let unborn = false;
	const files: GitFileEntry[] = [];
	const counts: GitStatusCounts = { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 };
	const add = (entry: GitFileEntry) => {
		counts.total++;
		if (entry.kind === "conflict") counts.conflicts++;
		else if (entry.kind === "untracked") counts.untracked++;
		else {
			if (entry.indexStatus !== " ") counts.staged++;
			if (entry.workStatus !== " ") counts.unstaged++;
		}
		files.push(entry);
	};

	// porcelain v2 是结构化输出，不依赖 "No branch" 这类措辞；-z 让含空格/非 ASCII 的路径也稳定
	let rename: GitFileEntry | undefined;
	const args = [...SAFE_GIT_ARGS, "status", "--porcelain=v2", "--branch", "--untracked-files=all", "-z"];
	for await (const line of gitRecords(await resolveGitBin(), args, { cwd: root, env: gitEnvironment(root), command: "status" })) {
		if (rename) {
			add({ ...rename, from: line });
			rename = undefined;
			continue;
		}
		if (!line) continue;
		if (line.startsWith("# branch.oid ")) {
			if (line.slice("# branch.oid ".length).trim() === "(initial)") unborn = true;
			continue;
		}
		if (line.startsWith("# branch.head ")) {
			const head = line.slice("# branch.head ".length);
			if (head === "(detached)") detached = true;
			else branch = head;
			continue;
		}
		if (line.startsWith("# branch.upstream ")) {
			upstream = line.slice("# branch.upstream ".length);
			continue;
		}
		if (line.startsWith("# branch.ab ")) {
			const m = line.match(/\+(\d+) -(\d+)/);
			if (m) {
				ahead = Number(m[1]);
				behind = Number(m[2]);
				hasAb = true;
			}
			continue;
		}
		if (line.startsWith("# ")) continue;
		const type = line[0];
		if (type === "?") {
			add({ path: line.slice(2), indexStatus: " ", workStatus: "?", kind: "untracked" });
			continue;
		}
		if (type === "!") continue;
		if (type === "1" || type === "2" || type === "u") {
			const parts = line.split(" ");
			const xy = parts[1] ?? "..";
			const x = xy[0] ?? ".";
			const y = xy[1] ?? ".";
			// 1: <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
			// 2: <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>  （NUL 后跟原路径，占下一条记录）
			// u: <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
			const pathIndex = type === "1" ? 8 : type === "2" ? 9 : 10;
			const filePath = parts.slice(pathIndex).join(" ");
			if (!filePath) continue;
			const entry: GitFileEntry = {
				path: filePath,
				indexStatus: x === "." ? " " : x,
				workStatus: y === "." ? " " : y,
				kind: kindOf(x, y),
			};
			if (type === "2") rename = entry;
			else add(entry);
		}
	}
	return { branch, upstream, ahead, behind, hasAb, detached, unborn, files, counts };
}

/** 提交历史统一格式：短 hash、标题、作者、提交时间戳、装饰（分支与标签） */
const COMMIT_LOG_FORMAT = "%h%x1f%s%x1f%an%x1f%ct%x1f%D";
const COMMIT_LOG_ARGS = ["--decorate=full", `--pretty=${COMMIT_LOG_FORMAT}`];

/** 把 `%D` 装饰串解析为分支与标签名：HEAD 解引用为分支名，远端分支保留 `<remote>/<branch>` */
function parseDecorationRefs(raw: string): string[] {
	const refs: string[] = [];
	const seen = new Set<string>();
	for (const piece of raw.split(", ")) {
		let name = piece.trim();
		if (!name) continue;
		const arrow = name.indexOf(" -> ");
		if (arrow !== -1) name = name.slice(arrow + 4).trim();
		if (name === "HEAD") continue;
		if (name.startsWith("tag: ")) name = name.slice(5).trim();
		if (name.startsWith("refs/heads/")) name = name.slice("refs/heads/".length);
		else if (name.startsWith("refs/tags/")) name = name.slice("refs/tags/".length);
		else if (name.startsWith("refs/remotes/")) {
			name = name.slice("refs/remotes/".length);
			if (name.endsWith("/HEAD")) continue;
		} else if (name.startsWith("refs/")) {
			// refs/stash、refs/notes 等非分支/标签引用不展示
			continue;
		}
		if (!name || name === "HEAD" || seen.has(name)) continue;
		seen.add(name);
		refs.push(name);
	}
	return refs;
}

function parseCommitLog(raw: string): GitCommit[] {
	return raw
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [hash, subject, author, epochRaw, decoration] = line.split("\x1f");
			const seconds = Number(epochRaw);
			const timestamp = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
			return {
				hash: hash ?? "",
				subject: subject ?? "",
				author: author ?? "",
				relative: timestamp !== undefined ? formatCommitTimestamp(timestamp) : "",
				...(timestamp !== undefined ? { timestamp } : {}),
				refs: parseDecorationRefs(decoration ?? ""),
			};
		});
}

async function loadCommitList(root: string): Promise<GitCommit[]> {
	try {
		const log = await runGit(root, ["log", "-10", ...COMMIT_LOG_ARGS], 2 * 1024 * 1024, 8_000);
		return parseCommitLog(log);
	} catch {
		// 空仓库没有提交
		return [];
	}
}

interface RemoteMeta {
	remotes: string[];
	originUrl: string | null;
	githubRepo: string | null;
	defaultBranch: string | null;
}

async function loadRemoteMeta(root: string): Promise<RemoteMeta> {
	const [remotesRaw, originUrlRaw, refsRaw] = await Promise.all([
		runGit(root, ["remote"], 64 * 1024, 8_000).catch(() => ""),
		// 用 config --get 读取原始配置 URL：git remote get-url 会展开 insteadOf 重写
		runGit(root, ["config", "--get", "remote.origin.url"], 64 * 1024, 8_000).catch(() => ""),
		runGit(
			root,
			["for-each-ref", "--format=%(refname)%09%(symref)", "refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"],
			64 * 1024,
			8_000,
		).catch(() => ""),
	]);
	const remotes = remotesRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const originUrl = originUrlRaw.trim() || null;
	const githubRepo = originUrl ? parseGithubRemote(originUrl)?.repo ?? null : null;
	let defaultBranch: string | null = null;
	const local: string[] = [];
	for (const line of refsRaw.split(/\r?\n/)) {
		if (!line) continue;
		const [refname = "", symref = ""] = line.split("\t");
		if (refname === "refs/remotes/origin/HEAD") {
			const prefix = "refs/remotes/origin/";
			if (symref.startsWith(prefix)) defaultBranch = symref.slice(prefix.length) || null;
		} else if (refname === "refs/heads/main") local.push("main");
		else if (refname === "refs/heads/master") local.push("master");
	}
	if (!defaultBranch) {
		if (local.includes("main")) defaultBranch = "main";
		else if (local.includes("master")) defaultBranch = "master";
	}
	return { remotes, originUrl, githubRepo, defaultBranch };
}

const UNPUBLISHED_COMMIT_LIMIT = 8;

async function runUnpublishedLog(root: string, range: string[]): Promise<GitCommit[]> {
	const raw = await runGit(root, ["log", `-${UNPUBLISHED_COMMIT_LIMIT}`, ...COMMIT_LOG_ARGS, ...range], 2 * 1024 * 1024, 8_000);
	return parseCommitLog(raw).slice(0, UNPUBLISHED_COMMIT_LIMIT);
}

async function loadUnpublishedRange(root: string, range: string[]): Promise<{ count: number; commits: GitCommit[] }> {
	const [countRaw, commits] = await Promise.all([
		runGit(root, ["rev-list", "--count", ...range], 64 * 1024, 8_000),
		runUnpublishedLog(root, range),
	]);
	const count = Number.parseInt(countRaw.trim(), 10);
	return { count: Number.isFinite(count) && count > 0 ? count : 0, commits };
}

/**
 * 未推送提交：有 upstream 时直接使用 status 的 ahead 计数与 `@{upstream}..HEAD`；
 * 没有 upstream（或 detached）时与默认远端（origin，否则唯一远端）比较，
 * 统计 HEAD 上尚未出现在该远端任何分支的提交；仓库没有任何远端时 HEAD 上的提交都算未推送。
 */
async function loadUnpublished(root: string, status: RepoStatusSnapshot, remotes: string[]): Promise<{ count: number; commits: GitCommit[] }> {
	if (status.unborn) return { count: 0, commits: [] };
	try {
		if (status.upstream && status.hasAb && status.branch) {
			try {
				return { count: status.ahead, commits: await runUnpublishedLog(root, ["@{upstream}..HEAD"]) };
			} catch {
				return { count: status.ahead, commits: [] };
			}
		}
		if (remotes.length === 0) return await loadUnpublishedRange(root, ["HEAD"]);
		const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : null;
		const range = remote ? ["HEAD", "--not", `--remotes=${remote}`] : ["HEAD", "--not", "--remotes"];
		return await loadUnpublishedRange(root, range);
	} catch {
		return { count: 0, commits: [] };
	}
}

function withEmptyExtras(info: GitInfo): GitInfo {
	return { ...info, githubRepo: null, defaultBranch: null, unpublished: 0, unpublishedCommits: [] };
}

export async function gitInfo(cwdValue: unknown, summaryOnly = false): Promise<GitInfo> {
	const cwd = await resolveWorkspacePath(cwdValue);
	const { available, root } = await repoRoot(cwd);
	if (!available) return summaryOnly ? { ...EMPTY, available: false } : withEmptyExtras({ ...EMPTY, available: false });
	if (!root) return summaryOnly ? EMPTY : withEmptyExtras(EMPTY);

	const statusTask = readRepoStatus(root).then(
		(snapshot) => ({ ok: true as const, snapshot }),
		(error: unknown) => ({ ok: false as const, error }),
	);
	const commitsTask = summaryOnly ? Promise.resolve<GitCommit[]>([]) : loadCommitList(root);
	const diffTask = loadDiffStats(root);
	// summary=1 是高频查询：不附加远端元数据、未推送提交、逐文件/未跟踪文件统计
	const metaTask = summaryOnly ? Promise.resolve<RemoteMeta | null>(null) : loadRemoteMeta(root);

	const statusResult = await statusTask;
	const status = statusResult.ok ? statusResult.snapshot : null;
	const unpublishedTask = !summaryOnly && status
		? metaTask.then((meta) => loadUnpublished(root, status, meta?.remotes ?? []))
		: Promise.resolve<{ count: number; commits: GitCommit[] } | null>(null);

	const [commits, diffStats, meta, unpublished] = await Promise.all([commitsTask, diffTask, metaTask, unpublishedTask]);

	let branch = status?.branch ?? null;
	const upstream = status?.upstream ?? null;
	const ahead = status?.ahead ?? 0;
	const behind = status?.behind ?? 0;
	const detached = status?.detached ?? false;
	let statusError: string | undefined;
	if (!statusResult.ok) {
		// 分支与提交可继续展示，但文件状态未知，绝不能回退为「工作区干净」。
		statusError = statusResult.error instanceof Error ? statusResult.error.message : String(statusResult.error);
	}

	if (branch === null && !detached) {
		try {
			branch = (await runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim() || null;
		} catch {
			/* keep null */
		}
	}

	const info: GitInfo = {
		available: true,
		isRepo: true,
		root,
		branch,
		upstream,
		ahead,
		behind,
		detached,
		files: summaryOnly ? [] : (status?.files ?? []),
		insertions: diffStats.insertions,
		deletions: diffStats.deletions,
		commits,
		...(statusError ? { statusError } : { counts: status?.counts ?? { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 } }),
	};
	if (summaryOnly) return info;

	for (const file of info.files) {
		const stat = diffStats.byPath.get(file.path);
		if (!stat) continue;
		file.add = stat.add;
		file.del = stat.del;
		file.binary = stat.binary;
	}
	await attachUntrackedStats(root, info.files);
	info.githubRepo = meta?.githubRepo ?? null;
	info.defaultBranch = meta?.defaultBranch ?? (status?.unborn ? (status.branch ?? branch) : null);
	info.unpublished = unpublished?.count ?? 0;
	info.unpublishedCommits = unpublished?.commits ?? [];
	return info;
}

export interface GitDiffResult {
	patch: string;
	truncated: boolean;
	binary: boolean;
	/** 完整 diff 的 Git numstat，独立于用于展示的 patch 截断。二进制不计行数。 */
	stats: { add: number; del: number };
}

async function fullDiffStats(root: string, args: string[], noIndex = false): Promise<{ stats: GitDiffResult["stats"]; binary: boolean }> {
	let raw: string;
	try {
		raw = await runGit(root, args);
	} catch (error) {
		// --no-index 的退出码 1 表示有差异，stdout 仍是有效的 numstat。
		const result = error as { code?: number; stdout?: string };
		if (!noIndex || result.code !== 1 || typeof result.stdout !== "string" || !result.stdout) throw error;
		raw = result.stdout;
	}
	let add = 0;
	let del = 0;
	let binary = false;
	for (const entry of parseNumstat(raw).values()) {
		add += entry.add;
		del += entry.del;
		binary ||= entry.binary;
	}
	return { stats: { add, del }, binary };
}

/** 按字节截断时退到字符边界：直接 subarray 会把多字节字符切成半个，patch 末尾多出一个 U+FFFD */
function assertRepoRelative(root: string, relPath: unknown): string {
	if (typeof relPath !== "string" || !relPath.trim()) throw new BoundaryError("missing path");
	const abs = path.resolve(root, relPath);
	if (!isPathInside(root, abs)) throw new BoundaryError("path escapes the repository");
	return abs;
}

function assertCommitHash(hash: unknown): string {
	if (typeof hash !== "string" || !/^[0-9a-f]{4,40}$/i.test(hash)) throw new BoundaryError("invalid commit hash");
	return hash;
}

async function resolveRepo(cwdValue: unknown): Promise<string> {
	const cwd = await resolveWorkspacePath(cwdValue);
	const { available, root } = await repoRoot(cwd);
	if (!available || !root) throw new BoundaryError("not a git repository");
	return root;
}

/** 单文件差异：staged（索引 vs HEAD）、worktree（工作区 vs 索引）、untracked（整文件视为新增）、commit（指定提交内该文件） */
export async function gitDiff(
	cwdValue: unknown,
	relPath: unknown,
	mode: unknown,
	opts: { fullContext?: boolean; hash?: unknown; from?: unknown } = {},
): Promise<GitDiffResult> {
	const root = await resolveRepo(cwdValue);
	const abs = assertRepoRelative(root, relPath);
	const rel = path.relative(root, abs).replace(/\\/g, "/");
	const limitBytes = opts.fullContext ? MAX_FULL_DIFF_BYTES : MAX_DIFF_BYTES;
	const contextArgs = opts.fullContext ? ["-U1000000"] : [];

	if (mode === "untracked") {
		// 未跟踪文件：合成一个全新增的 patch，让前端用同一套 diff 视图展示
		const realRoot = await fs.realpath(root);
		const realFile = await fs.realpath(abs).catch(() => { throw new BoundaryError("file not found"); });
		if (!isPathInside(realRoot, realFile)) throw new BoundaryError("path escapes the repository");
		const stat = await fs.stat(realFile).catch(() => null);
		if (!stat?.isFile()) throw new BoundaryError("file not found");
		const { stats, binary } = await fullDiffStats(root, ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--", "/dev/null", realFile], true);
		if (binary) return { patch: "", truncated: false, binary: true, stats };
		const buffer = Buffer.alloc(Math.min(stat.size, limitBytes + 1));
		const handle = await fs.open(realFile, "r");
		let bytesRead = 0;
		try {
			while (bytesRead < buffer.length) {
				const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
				if (read.bytesRead === 0) break;
				bytesRead += read.bytesRead;
			}
		} finally {
			await handle.close();
		}
		const head = buffer.subarray(0, bytesRead);
		const text = utf8Prefix(head, limitBytes).toString("utf8").replace(/\r\n/g, "\n");
		const lines = text.split("\n");
		if (lines[lines.length - 1] === "") lines.pop();
		const body = lines.map((l) => `+${l}`).join("\n");
		return {
			patch: `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`,
			truncated: stat.size > limitBytes,
			binary: false,
			stats,
		};
	}

	if (mode === "commit") {
		const hash = assertCommitHash(opts.hash);
		const paths = [rel];
		if (typeof opts.from === "string" && opts.from.trim()) {
			const fromAbs = assertRepoRelative(root, opts.from);
			paths.push(path.relative(root, fromAbs).replace(/\\/g, "/"));
		}
		const baseArgs = ["show", "--diff-merges=first-parent", "-M", "--no-ext-diff", "--no-textconv", "--format="];
		const [out, counts] = await Promise.all([
			runGitPatch(root, [...baseArgs, "--no-color", ...contextArgs, "--patch", hash, "--", ...paths], limitBytes),
			fullDiffStats(root, [...baseArgs, "--numstat", "-z", hash, "--", ...paths]),
		]);
		if (counts.binary && !out.patch.includes("@@ ")) return { patch: "", truncated: false, binary: true, stats: counts.stats };
		return { ...out, binary: false, stats: counts.stats };
	}

	const paths = [rel];
	if (mode === "staged" && typeof opts.from === "string" && opts.from.trim()) {
		const fromAbs = assertRepoRelative(root, opts.from);
		paths.push(path.relative(root, fromAbs).replace(/\\/g, "/"));
	}
	const scope = mode === "staged" ? ["--cached", "-M"] : ["--ours"];
	const [out, counts] = await Promise.all([
		runGitPatch(root, ["diff", ...scope, "--no-color", "--no-ext-diff", "--no-textconv", ...contextArgs, "--", ...paths], limitBytes),
		fullDiffStats(root, ["diff", ...scope, "--no-ext-diff", "--no-textconv", "--numstat", "-z", "--", ...paths]),
	]);
	if (counts.binary) return { patch: "", truncated: false, binary: true, stats: counts.stats };
	return { ...out, binary: false, stats: counts.stats };
}

/** 单次提交的改动文件清单（用于 Git 提交历史展开点击进 FileViewer） */
export async function gitCommitFiles(cwdValue: unknown, hashValue: unknown): Promise<{ hash: string; title: string; files: GitCommitFile[] }> {
	const root = await resolveRepo(cwdValue);
	const hash = assertCommitHash(hashValue);
	const [title, nameStatusRaw, numstatRaw] = await Promise.all([
		runGit(root, ["log", "-1", "--date=format-local:%Y-%m-%d %H:%M", "--pretty=%h %s%n%an · %cd", hash]),
		runGit(root, ["show", "--diff-merges=first-parent", "-M", "--name-status", "-z", "--format=", hash]),
		runGit(root, ["show", "--diff-merges=first-parent", "-M", "--numstat", "-z", "--format=", hash]),
	]);
	const statsMap = parseNumstat(numstatRaw);
	const files: GitCommitFile[] = [];
	const tokens = nameStatusRaw.split("\0");
	for (let i = 0; i < tokens.length; i += 1) {
		const code = tokens[i];
		if (!code) continue;
		const statusLetter = code[0];
		if (statusLetter === "R" || statusLetter === "C") {
			const from = tokens[i + 1];
			const to = tokens[i + 2];
			i += 2;
			if (!to) continue;
			const st = statsMap.get(to);
			files.push({ path: to, from, status: statusLetter, add: st?.add ?? 0, del: st?.del ?? 0, binary: st?.binary ?? false });
		} else if (statusLetter === "A" || statusLetter === "M" || statusLetter === "D") {
			const filePath = tokens[i + 1];
			i += 1;
			if (!filePath) continue;
			const st = statsMap.get(filePath);
			files.push({ path: filePath, status: statusLetter, add: st?.add ?? 0, del: st?.del ?? 0, binary: st?.binary ?? false });
		}
	}
	return { hash, title: title.trim(), files };
}

/** 读取某个 Git 对象版本中的单文件文本（用于 FileViewer 查看提交历史/已删文件正文） */
export async function gitFileContent(cwdValue: unknown, relPath: unknown, revValue: unknown): Promise<DecodedFilePreview & { truncated: boolean; size: number }> {
	const root = await resolveRepo(cwdValue);
	const abs = assertRepoRelative(root, relPath);
	const rel = path.relative(root, abs).replace(/\\/g, "/");
	const rev = typeof revValue === "string" && revValue === "INDEX"
		? ":0"
		: typeof revValue === "string" && revValue === "HEAD"
			? "HEAD"
			: assertCommitHash(revValue);
	const git = await resolveGitBin();
	const retainLimit = MAX_CONTENT_BYTES + 4;
	const { bytes, stoppedAtLimit, streamedTotal } = await new Promise<{ bytes: Buffer; stoppedAtLimit: boolean; streamedTotal: number }>((resolve, reject) => {
		const child = spawn(git, [...SAFE_GIT_ARGS, "cat-file", "-p", `${rev}:${rel}`], {
			cwd: root,
			windowsHide: true,
			env: gitEnvironment(root, true),
			stdio: ["ignore", "pipe", "pipe"],
		});
		const chunks: Buffer[] = [];
		let retained = 0;
		let total = 0;
		let stopped = false;
		let timedOut = false;
		let stderr = "";
		let settled = false;
		let killEscalation: ReturnType<typeof setTimeout> | undefined;
		let hardSettleTimer: ReturnType<typeof setTimeout> | undefined;
		const finish = (err?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			clearTimeout(killEscalation);
			clearTimeout(hardSettleTimer);
			if (err) reject(err);
			else resolve({ bytes: Buffer.concat(chunks, retained), stoppedAtLimit: stopped, streamedTotal: total });
		};
		const killCleanly = () => {
			child.kill("SIGTERM");
			killEscalation = setTimeout(() => {
				try { child.kill("SIGKILL"); } catch { /* 已退出 */ }
				child.stdout?.destroy();
				child.stderr?.destroy();
				hardSettleTimer = setTimeout(() => finish(timedOut ? new Error("git cat-file timed out") : undefined), 500);
				hardSettleTimer.unref?.();
			}, 2_000);
			killEscalation.unref?.();
		};
		const timer = setTimeout(() => {
			if (settled || stopped || timedOut) return;
			timedOut = true;
			killCleanly();
		}, 15_000);
		child.stdout.on("data", (c: Buffer) => {
			total += c.length;
			if (retained < retainLimit) {
				const slice = c.subarray(0, retainLimit - retained);
				chunks.push(slice);
				retained += slice.length;
			}
			if (!stopped && retained >= retainLimit) {
				stopped = true;
				killCleanly();
			}
		});
		child.stderr.on("data", (c: Buffer) => { stderr = (stderr + c.toString("utf8")).slice(-4096); });
		child.on("error", finish);
		child.on("close", (code) => {
			if (timedOut) finish(new Error("git cat-file timed out"));
			else if (stopped || code === 0) finish();
			else finish(new GitActionError(stderr.trim() || "该版本中不存在此文件", 404));
		});
	});
	const truncated = stoppedAtLimit || bytes.length > MAX_CONTENT_BYTES;
	let size = streamedTotal;
	if (stoppedAtLimit) {
		const rawSize = await runGit(root, ["cat-file", "-s", `${rev}:${rel}`]).then((s) => Number(s.trim()), () => NaN);
		if (Number.isFinite(rawSize) && rawSize >= size) size = rawSize;
	}
	return { ...decodeFilePreview(bytes, MAX_CONTENT_BYTES, truncated), truncated, size };
}

/** 单次提交的内容（含各文件 patch） */
export async function gitShow(cwdValue: unknown, hash: unknown): Promise<GitDiffResult & { title: string }> {
	const root = await resolveRepo(cwdValue);
	const validHash = assertCommitHash(hash);
	const title = (await runGit(root, ["log", "-1", "--date=format-local:%Y-%m-%d %H:%M", "--pretty=%h %s%n%an · %cd", validHash])).trim();
	const [out, counts] = await Promise.all([
		runGitPatch(root, ["show", "--diff-merges=first-parent", "--no-color", "--no-ext-diff", "--no-textconv", "--format=", "--patch", validHash]),
		fullDiffStats(root, ["show", "--diff-merges=first-parent", "--no-ext-diff", "--no-textconv", "--format=", "--numstat", "-z", validHash]),
	]);
	return { title, ...out, stats: counts.stats, binary: counts.binary && !out.patch.includes("@@ ") };
}

async function hasHeadCommit(root: string): Promise<boolean> {
	try {
		await runGit(root, ["rev-parse", "--verify", "-q", "HEAD"]);
		return true;
	} catch {
		return false;
	}
}

function normalizeRepoPaths(root: string, paths: unknown): string[] {
	if (!Array.isArray(paths) || paths.length === 0) throw new BoundaryError("missing paths");
	const set = new Set<string>();
	for (const p of paths) {
		const abs = assertRepoRelative(root, p);
		set.add(path.relative(root, abs).replace(/\\/g, "/"));
	}
	return [...set];
}

function mapGitWriteError(error: unknown, fallback: string): GitActionError {
	if (error instanceof GitActionError || error instanceof BoundaryError) throw error;
	const msg = error instanceof Error ? error.message : String(error);
	if (/index\.lock/i.test(msg)) return new GitActionError("Git 索引被其他进程锁定，请稍后再试", 409);
	if (/would be overwritten by (?:checkout|switch)|Please commit your changes or stash them|needs merge/i.test(msg)) {
		return new GitActionError("当前工作区有未提交的改动与目标分支冲突，请先提交或暂存后再切换", 409);
	}
	if (/already exists/i.test(msg)) return new GitActionError("分支已存在", 409);
	if (/Author identity unknown|Please tell me who you are/i.test(msg)) {
		return new GitActionError("未配置 Git 用户身份（user.name / user.email），请先执行 git config 后重试", 400);
	}
	if (/nothing to commit|no changes added/i.test(msg)) return new GitActionError("暂存区为空，请先暂存要提交的改动", 400);
	if (/conflict|unmerged/i.test(msg)) return new GitActionError(`存在未解决的冲突：${msg}`, 409);
	return new GitActionError(msg || fallback, 400);
}

/** 暂存指定文件或全部工作区改动 */
export async function gitStage(cwdValue: unknown, target: "all" | string[]): Promise<void> {
	const root = await resolveRepo(cwdValue);
	const rels = target === "all" ? null : normalizeRepoPaths(root, target);
	await withRepoLock(root, async () => {
		try {
			if (rels === null) await runGitCommand(root, ["add", "-A"]);
			else await runGitCommand(root, ["add", "-A", "--", ...rels]);
		} catch (err) {
			throw mapGitWriteError(err, "暂存失败");
		}
	});
}

/** 取消暂存指定文件或全部已暂存改动（兼容空仓库 unborn HEAD） */
export async function gitUnstage(cwdValue: unknown, target: "all" | string[]): Promise<void> {
	const root = await resolveRepo(cwdValue);
	const rels = target === "all" ? null : normalizeRepoPaths(root, target);
	await withRepoLock(root, async () => {
		try {
			const hasHead = await hasHeadCommit(root);
			if (hasHead) {
				if (rels === null) await runGitCommand(root, ["reset", "-q", "HEAD"]);
				else await runGitCommand(root, ["reset", "-q", "HEAD", "--", ...rels]);
			} else if (rels === null) {
				await runGitCommand(root, ["rm", "-r", "--cached", "--ignore-unmatch", "-q", "."]);
			} else {
				await runGitCommand(root, ["rm", "-r", "--cached", "--ignore-unmatch", "-q", "--", ...rels]);
			}
		} catch (err) {
			throw mapGitWriteError(err, "取消暂存失败");
		}
	});
}

function verifyAnchorMatches(actual: RawHunkAnchor, expected?: Partial<RawHunkAnchor>): boolean {
	if (!expected) return true;
	if (typeof expected.oldAnchor === "number" && actual.oldAnchor !== expected.oldAnchor) return false;
	if (typeof expected.newAnchor === "number" && actual.newAnchor !== expected.newAnchor) return false;
	if (typeof expected.delCount === "number" && actual.delCount !== expected.delCount) return false;
	if (typeof expected.addCount === "number" && actual.addCount !== expected.addCount) return false;
	return true;
}

/** 按块暂存 / 取消暂存单个变更块 */
export async function gitHunkAction(
	cwdValue: unknown,
	relPath: unknown,
	action: "stageHunk" | "unstageHunk",
	mode: unknown,
	blockIndex: number,
	expectedAnchor?: Partial<RawHunkAnchor>,
): Promise<void> {
	if (!Number.isInteger(blockIndex) || blockIndex < 0) throw new BoundaryError("invalid hunk index");
	const root = await resolveRepo(cwdValue);
	const abs = assertRepoRelative(root, relPath);
	const rel = path.relative(root, abs).replace(/\\/g, "/");

	await withRepoLock(root, async () => {
		try {
			if (action === "stageHunk" && mode === "untracked") {
				if (blockIndex !== 0) throw new GitActionError("该差异块不存在，请刷新后重试", 409);
				await runGitCommand(root, ["add", "--", rel]);
				return;
			}
			const scope = action === "unstageHunk" ? ["--cached", "--no-renames"] : ["--ours", "--no-renames"];
			const rawBuf = await runGitRawStdout(root, ["diff", ...scope, "--no-color", "--no-ext-diff", "--no-textconv", "-U1000000", "--", rel]);
			const rawPatch = rawBuf.toString("latin1");
			if (!rawPatch.trim()) throw new GitActionError("该差异块已不存在，请刷新后重试", 409);

			const parsed = parseRawPatchBlocks(rawPatch);
			const block = parsed.blocks[blockIndex];
			if (!block || !verifyAnchorMatches(block.anchor, expectedAnchor)) {
				throw new GitActionError("文件内容已变化，差异块定位已失效，请刷新后重试", 409);
			}

			// 整块就是新建文件的全部暂存内容且在空仓库时，直接走 git rm --cached 最稳妥
			if (action === "unstageHunk" && parsed.blocks.length === 1 && parsed.headerLines.some((l) => l.startsWith("new file mode "))) {
				const hasHead = await hasHeadCommit(root);
				if (!hasHead) {
					await runGitCommand(root, ["rm", "--cached", "-q", "--", rel]);
					return;
				}
			}

			const singlePatch = buildSingleHunkPatch(parsed, blockIndex);
			const applyArgs = action === "unstageHunk"
				? ["apply", "--cached", "--reverse", "--unidiff-zero", "-"]
				: ["apply", "--cached", "--unidiff-zero", "-"];
			await runGitCommand(root, applyArgs, { input: Buffer.from(singlePatch, "latin1") });
		} catch (err) {
			if (err instanceof GitActionError || err instanceof BoundaryError) throw err;
			const msg = err instanceof Error ? err.message : String(err);
			if (/patch does not apply|corrupt patch/i.test(msg)) {
				throw new GitActionError("按块应用失败，文件内容可能已发生变化，请刷新后重试", 409);
			}
			throw mapGitWriteError(err, action === "stageHunk" ? "按块暂存失败" : "按块取消暂存失败");
		}
	});
}

async function runPushInternal(root: string): Promise<string> {
	const infoBranch = await runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]).then((s) => s.trim(), () => "");
	if (infoBranch.startsWith("-")) throw new GitActionError("非法的远端或分支名称", 400);
	const hasUpstream = await runGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).then(
		() => true,
		() => false,
	);
	if (!hasUpstream) {
		if (!infoBranch || infoBranch === "HEAD") throw new GitActionError("当前处于分离头指针状态，无法自动推送", 400);
		const remotes = (await runGit(root, ["remote"])).split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
		if (remotes.length === 0) throw new GitActionError("当前仓库尚未配置远程仓库（remote）", 400);
		const targetRemote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : "";
		if (!targetRemote) throw new GitActionError(`当前分支无上游分支且存在多个远端（${remotes.join(", ")}），请先手动设置上游`, 400);
		if (targetRemote.startsWith("-") || infoBranch.startsWith("-")) {
			throw new GitActionError("非法的远端或分支名称", 400);
		}
		const { stdout, stderr } = await runGitCommand(root, ["push", "-u", "--", targetRemote, infoBranch], { allowHooks: true, timeoutMs: 60_000 });
		return (stdout || stderr).trim();
	}
	const { stdout, stderr } = await runGitCommand(root, ["push"], { allowHooks: true, timeoutMs: 60_000 });
	return (stdout || stderr).trim();
}

/** 提交暂存区改动；可选顺带推送 */
export async function gitCommit(
	cwdValue: unknown,
	messageValue: unknown,
	opts: { push?: boolean } = {},
): Promise<{ hash: string; summary: string; pushed?: boolean; pushOutput?: string; pushError?: string }> {
	if (typeof messageValue !== "string" || !messageValue.trim()) throw new GitActionError("请输入提交说明", 400);
	const root = await resolveRepo(cwdValue);
	return withRepoLock(root, async () => {
		try {
			const stagedNames = (await runGit(root, ["diff", "--cached", "--name-only"])).trim();
			if (!stagedNames) throw new GitActionError("暂存区为空，请先暂存要提交的改动", 400);
			await runGitCommand(root, ["commit", "-F", "-"], { input: messageValue, allowHooks: true, timeoutMs: 30_000 });
			const hash = (await runGit(root, ["rev-parse", "--short", "HEAD"])).trim();
			const summary = (await runGit(root, ["log", "-1", "--pretty=%s", "HEAD"])).trim();
			if (!opts.push) return { hash, summary };
			try {
				const pushOutput = await runPushInternal(root);
				return { hash, summary, pushed: true, ...(pushOutput ? { pushOutput } : {}) };
			} catch (pushErr) {
				const pushError = pushErr instanceof Error ? pushErr.message : String(pushErr);
				return { hash, summary, pushed: false, pushError };
			}
		} catch (err) {
			throw mapGitWriteError(err, "提交失败");
		}
	});
}

/** 推送当前分支 */
export async function gitPush(cwdValue: unknown): Promise<{ output: string }> {
	const root = await resolveRepo(cwdValue);
	return withRepoLock(root, async () => {
		try {
			return { output: await runPushInternal(root) };
		} catch (err) {
			throw mapGitWriteError(err, "推送失败");
		}
	});
}

/** 拉取当前分支 */
export async function gitPull(cwdValue: unknown): Promise<{ output: string }> {
	const root = await resolveRepo(cwdValue);
	return withRepoLock(root, async () => {
		try {
			const { stdout, stderr } = await runGitCommand(root, ["pull"], { allowHooks: true, timeoutMs: 60_000 });
			return { output: (stdout || stderr).trim() };
		} catch (err) {
			throw mapGitWriteError(err, "拉取失败");
		}
	});
}

async function validateBranchName(root: string, value: unknown): Promise<string> {
	if (typeof value !== "string") throw new GitActionError("分支名称不合法", 400);
	const name = value.trim();
	if (!name || name.length > 255 || name.startsWith("-") || /[\0\r\n]/.test(name)) {
		throw new GitActionError("分支名称不合法", 400);
	}
	try {
		await runGit(root, ["check-ref-format", "--branch", name]);
	} catch {
		throw new GitActionError("分支名称不合法", 400);
	}
	return name;
}

async function refExists(root: string, fullRef: string): Promise<boolean> {
	try {
		await runGit(root, ["show-ref", "--verify", "--quiet", fullRef]);
		return true;
	} catch {
		return false;
	}
}

/** 列出当前仓库的本地分支与远端分支（非 Git 目录返回 isRepo: false） */
export async function gitBranches(cwdValue: unknown): Promise<GitBranchesResult> {
	const cwd = await resolveWorkspacePath(cwdValue);
	const { available, root } = await repoRoot(cwd);
	if (!available) return { available: false, isRepo: false, root: null, current: null, detached: false, local: [], remote: [] };
	if (!root) return { available: true, isRepo: false, root: null, current: null, detached: false, local: [], remote: [] };

	const local: GitBranchItem[] = [];
	const remote: GitBranchItem[] = [];
	let current: string | null = null;

	const raw = await runGit(root, [
		"for-each-ref",
		"--format=%(refname)%09%(HEAD)%09%(upstream:short)%09%(symref)",
		"refs/heads",
		"refs/remotes",
	]);
	for (const line of raw.split(/\r?\n/)) {
		if (!line) continue;
		const [refname = "", head = "", upstream = "", symref = ""] = line.split("\t");
		if (symref) continue;
		if (refname.startsWith("refs/heads/")) {
			const name = refname.slice("refs/heads/".length);
			const isCurrent = head.trim() === "*";
			if (isCurrent) current = name;
			local.push({
				name,
				kind: "local",
				current: isCurrent,
				...(upstream ? { upstream } : {}),
			});
		} else if (refname.startsWith("refs/remotes/")) {
			const name = refname.slice("refs/remotes/".length);
			if (name.endsWith("/HEAD")) continue;
			const slash = name.indexOf("/");
			const remoteName = slash > 0 ? name.slice(0, slash) : undefined;
			const shortName = slash > 0 ? name.slice(slash + 1) : name;
			remote.push({
				name,
				kind: "remote",
				current: false,
				...(remoteName ? { remote: remoteName } : {}),
				shortName,
			});
		}
	}

	let detached = false;
	let headCommit: string | undefined;
	if (!current) {
		const symref = await runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]).then((s) => s.trim(), () => "");
		if (symref) {
			// 孤立分支（已有其他分支时允许切回）；零提交空仓库没有任何分支可切，保持 current = null 让按钮自动隐藏。
			if (local.length > 0 || remote.length > 0) {
				current = symref;
				local.push({ name: symref, kind: "local", current: true });
			}
		} else {
			const abbrev = await runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]).then((s) => s.trim(), () => "");
			if (abbrev === "HEAD") {
				detached = true;
				headCommit = await runGit(root, ["rev-parse", "--short", "HEAD"]).then((s) => s.trim() || undefined, () => undefined);
			}
		}
	}

	local.sort((a, b) => (a.current === b.current ? a.name.localeCompare(b.name) : a.current ? -1 : 1));
	remote.sort((a, b) => a.name.localeCompare(b.name));

	return {
		available: true,
		isRepo: true,
		root,
		current,
		detached,
		...(headCommit ? { headCommit } : {}),
		local,
		remote,
	};
}

/** 切换到已有本地分支或远端分支（远端分支自动创建跟踪本地分支） */
export async function gitSwitchBranch(
	cwdValue: unknown,
	branchValue: unknown,
	kindValue: unknown = "local",
): Promise<{ current: string }> {
	const root = await resolveRepo(cwdValue);
	const kind = kindValue === "remote" ? "remote" : "local";
	const branch = await validateBranchName(root, branchValue);

	return withRepoLock(root, async () => {
		try {
			if (kind === "remote") {
				if (!(await refExists(root, `refs/remotes/${branch}`))) {
					throw new GitActionError("远端分支不存在", 404);
				}
				const slash = branch.indexOf("/");
				const shortName = slash > 0 ? branch.slice(slash + 1) : branch;
				await validateBranchName(root, shortName);
				if (await refExists(root, `refs/heads/${shortName}`)) {
					await runGitCommand(root, ["switch", shortName], { allowHooks: true, timeoutMs: 30_000 });
				} else {
					await runGitCommand(root, ["switch", "-c", shortName, "--track", branch], { allowHooks: true, timeoutMs: 30_000 });
				}
				return { current: shortName };
			}
			if (!(await refExists(root, `refs/heads/${branch}`))) {
				throw new GitActionError("本地分支不存在", 404);
			}
			await runGitCommand(root, ["switch", branch], { allowHooks: true, timeoutMs: 30_000 });
			return { current: branch };
		} catch (err) {
			throw mapGitWriteError(err, "切换分支失败");
		}
	});
}

/* -------------------------------------------------------------------------- */
/* 提交历史分页                                                                */
/* -------------------------------------------------------------------------- */

const HISTORY_DEFAULT_LIMIT = 80;
const HISTORY_MAX_LIMIT = 200;
const HISTORY_MAX_SKIP = 1_000_000;

function parseHistoryInt(value: unknown, fallback: number, min: number, max: number, name: string): number {
	if (value === undefined || value === null || value === "") return fallback;
	let parsed: number;
	if (typeof value === "number") parsed = value;
	else if (typeof value === "string" && /^\d+$/.test(value.trim())) parsed = Number(value.trim());
	else throw new GitActionError(`${name} 参数不合法`, 400);
	if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new GitActionError(`${name} 参数不合法`, 400);
	return parsed;
}

export interface GitHistoryResult {
	commits: GitCommit[];
	hasMore: boolean;
}

/** 提交历史分页：scope=current 当前分支，scope=all 所有引用；返回的每条提交都带 refs */
export async function gitHistory(
	cwdValue: unknown,
	opts: { scope?: unknown; skip?: unknown; limit?: unknown } = {},
): Promise<GitHistoryResult> {
	const scope = opts.scope === undefined || opts.scope === null || opts.scope === "" ? "current" : opts.scope;
	if (scope !== "current" && scope !== "all") throw new GitActionError("scope 参数不合法", 400);
	const skip = parseHistoryInt(opts.skip, 0, 0, HISTORY_MAX_SKIP, "skip");
	const limit = parseHistoryInt(opts.limit, HISTORY_DEFAULT_LIMIT, 1, HISTORY_MAX_LIMIT, "limit");
	const root = await resolveRepo(cwdValue);
	const args = [
		"log",
		`--max-count=${limit + 1}`,
		`--skip=${skip}`,
		...COMMIT_LOG_ARGS,
		...(scope === "all" ? ["--all"] : ["HEAD"]),
	];
	try {
		const raw = await runGit(root, args, 4 * 1024 * 1024, 15_000);
		const commits = parseCommitLog(raw);
		const hasMore = commits.length > limit;
		return { commits: hasMore ? commits.slice(0, limit) : commits, hasMore };
	} catch (error) {
		// 空仓库（没有 HEAD）没有提交历史
		if (!(await hasHeadCommit(root))) return { commits: [], hasMore: false };
		throw new GitActionError(sanitizeGitText(error instanceof Error ? error.message : String(error)) || "读取提交历史失败", 400);
	}
}

/* -------------------------------------------------------------------------- */
/* 仅提交勾选文件（commitSelected）                                             */
/* -------------------------------------------------------------------------- */

const LITERAL_PATHSPEC_ENV = { GIT_LITERAL_PATHSPECS: "1" };
const MAX_SELECTED_PATHS = 2000;
const MAX_COMMIT_MESSAGE_CHARS = 100_000;

/** 去掉 git/gh 错误文本里的本地路径与 URL 凭据，并压成单行 */
function sanitizeGitText(message: string): string {
	const text = message
		.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1***@")
		.replace(/(^|[^A-Za-z0-9+.-])([A-Za-z]:[\\/][^\r\n"'<>]*)/g, "$1[local path]")
		.replace(/\\\\[^\r\n"'<>]*/g, "[local path]")
		.replace(/(^|[\s'"(])(\/[^\s"'<>]*)/g, "$1[local path]")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** 把推送失败原因收敛成一句简短中文（不暴露本地路径 / 远端凭据） */
function describePushFailure(error: unknown): string {
	if (error instanceof GitActionError) return sanitizeGitText(error.message) || "推送失败";
	const raw = error instanceof Error ? error.message : String(error);
	if (/index\.lock/i.test(raw)) return "Git 索引被其他进程锁定，请稍后再试";
	if (/non-fast-forward|fetch first|\[rejected\]|failed to push some refs/i.test(raw)) {
		return "推送被拒绝：远端有本地没有的新提交，请先拉取后再推送";
	}
	if (/Authentication failed|Permission denied|could not read Username|terminal prompts disabled|HTTP Basic: Access denied|403 Forbidden|401 Unauthorized/i.test(raw)) {
		return "推送失败：没有权限或未登录远端仓库";
	}
	if (/Could not resolve host|unable to access|Failed to connect|Network is unreachable|Connection refused|timed out|Connection timed out/i.test(raw)) {
		return "推送失败：网络不可用或连接超时";
	}
	if (/repository .* not found|does not appear to be a git repository|No such remote|does not have any commits yet/i.test(raw)) {
		return "推送失败：远端仓库不存在或当前分支没有提交";
	}
	if (/no upstream branch|has no upstream branch/i.test(raw)) return "当前分支没有上游分支";
	if (/Author identity unknown|Please tell me who you are/i.test(raw)) {
		return "未配置 Git 用户身份（user.name / user.email），请先执行 git config 后重试";
	}
	return sanitizeGitText(raw) || "推送失败";
}

function mapCommitSelectedError(error: unknown): GitActionError {
	if (error instanceof GitActionError) return error;
	if (error instanceof BoundaryError) return new GitActionError(error.message, 400, error.code);
	const raw = error instanceof Error ? error.message : String(error);
	if (/index\.lock/i.test(raw)) return new GitActionError("Git 索引被其他进程锁定，请稍后再试", 409);
	if (/Author identity unknown|Please tell me who you are|empty ident name|unable to auto-detect email/i.test(raw)) {
		return new GitActionError("未配置 Git 用户身份（user.name / user.email），请先执行 git config 后重试", 400);
	}
	if (/nothing to commit|no changes added to commit|nothing added to commit|no changes added/i.test(raw)) {
		return new GitActionError("选中的文件没有可提交的改动，请刷新后重试", 409);
	}
	if (/cannot do a partial commit during a merge|during a rebase|during a cherry-pick|during an am/i.test(raw)) {
		return new GitActionError("当前处于合并、变基或拣选过程中，无法仅提交选中的文件，请先完成或中止该操作", 409);
	}
	if (/did not match any file\(s\) known to git/i.test(raw)) {
		return new GitActionError("选中的文件尚未被 Git 识别，请刷新后重试", 409);
	}
	if (/unmerged|conflict/i.test(raw)) return new GitActionError("存在未解决的冲突，请先解决后再提交", 409);
	return new GitActionError(sanitizeGitText(raw) || "提交失败", 400);
}

/** 严格校验用户传入的仓库相对路径：拒绝绝对路径、目录、通配与越界，只允许字面文件路径 */
function normalizeSelectedPath(root: string, raw: unknown): string {
	if (typeof raw !== "string") throw new GitActionError("路径必须是字符串", 400);
	if (!raw || raw.length > 4096 || raw.includes("\0") || /[\r\n]/.test(raw)) throw new GitActionError("路径不合法", 400);
	if (raw.startsWith("-") || raw.startsWith(":")) throw new GitActionError("路径不合法", 400);
	if (/^[A-Za-z]:/.test(raw) || raw.startsWith("/") || raw.startsWith("\\")) {
		throw new GitActionError("路径必须是仓库内的相对路径", 400);
	}
	const normalized = process.platform === "win32" ? raw.replace(/\\/g, "/") : raw;
	if (normalized.endsWith("/")) throw new GitActionError("只能提交具体文件，不能提交目录", 400);
	const segments = normalized.split("/");
	if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) throw new GitActionError("路径不合法", 400);
	const abs = path.resolve(root, normalized);
	if (!isPathInside(root, abs)) throw new GitActionError("路径越出仓库范围", 400);
	return normalized;
}

async function rollbackIntentToAdd(root: string, paths: string[]): Promise<void> {
	for (const rel of paths) {
		try {
			await runGitCommand(root, ["reset", "-q", "--", rel], { envExtra: LITERAL_PATHSPEC_ENV, timeoutMs: 10_000 });
		} catch {
			// 单个路径回滚失败不覆盖原始错误；未选中的文件与暂存区不受影响
		}
	}
}

/**
 * 仅提交勾选路径的当前工作区内容（git commit --only + 明确路径 + 字面 pathspec）。
 * - 未勾选文件（即使已暂存）不会被提交，也不会被清理；部分暂存状态原样保留；
 * - 未跟踪文件先 intent-to-add，提交失败时回滚为未跟踪；
 * - 重命名会同时带上旧路径，保证删除与新文件一起进入提交；
 * - 提交成功后按需推送；推送失败不回滚提交，返回 pushed:false + pushError。
 */
export async function gitCommitSelected(
	cwdValue: unknown,
	pathsValue: unknown,
	messageValue: unknown,
	opts: { push?: boolean; branch?: unknown } = {},
): Promise<{ hash: string; summary: string; pushed?: boolean; pushError?: string }> {
	if (typeof messageValue !== "string" || !messageValue.trim()) throw new GitActionError("请输入提交说明", 400);
	if (messageValue.length > MAX_COMMIT_MESSAGE_CHARS || messageValue.includes("\0")) throw new GitActionError("提交说明过长或不合法", 400);
	if (!Array.isArray(pathsValue) || pathsValue.length === 0) throw new GitActionError("请选择要提交的文件", 400);
	if (pathsValue.length > MAX_SELECTED_PATHS) throw new GitActionError("一次选择的文件过多", 400);
	const root = await resolveRepo(cwdValue);

	return withRepoLock(root, async () => {
		let intentAdded: string[] = [];
		let committed = false;
		try {
			const actualBranch = (await runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim();
			if (opts.branch !== undefined && opts.branch !== null) {
				const expectedBranch = await validateBranchName(root, opts.branch);
				if (!actualBranch || actualBranch !== expectedBranch) {
					throw new GitActionError("当前分支已切换，请刷新后重试", 409);
				}
			}

			const status = await readRepoStatus(root);
			const keyOf = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
			const byPath = new Map<string, GitFileEntry>();
			const byFrom = new Map<string, GitFileEntry>();
			for (const file of status.files) {
				byPath.set(keyOf(file.path), file);
				if (file.from) byFrom.set(keyOf(file.from), file);
			}

			const selected = new Map<string, GitFileEntry>();
			const commitPaths = new Set<string>();
			for (const raw of pathsValue) {
				const rel = normalizeSelectedPath(root, raw);
				const entry = byPath.get(keyOf(rel)) ?? byFrom.get(keyOf(rel));
				if (!entry) {
					if (/[*?[\]]/.test(rel)) throw new GitActionError("不支持通配路径，请选择具体的改动文件", 400);
					const stat = await fs.lstat(path.resolve(root, rel)).catch(() => null);
					if (stat?.isDirectory()) throw new GitActionError("只能提交具体文件，不能提交目录", 400);
					throw new GitActionError("选中的文件不在当前改动列表中，请刷新后重试", 409);
				}
				if (entry.kind === "conflict") throw new GitActionError("存在未解决的冲突，请先解决后再提交", 409);
				selected.set(keyOf(entry.path), entry);
				commitPaths.add(entry.path);
				// 重命名需要同时提交旧路径的删除与新路径；复制（C）不删除旧路径
				if (entry.from && entry.indexStatus !== "C") {
					const collision = byPath.get(keyOf(entry.from));
					if (collision && collision !== entry) {
						throw new GitActionError("重命名路径与另一处改动冲突，请先处理后再提交", 409);
					}
					commitPaths.add(entry.from);
				}
			}
			if (commitPaths.size === 0) throw new GitActionError("请选择要提交的文件", 400);

			const commitList = [...commitPaths];
			const untracked = [...selected.values()].filter((entry) => entry.kind === "untracked").map((entry) => entry.path);
			if (untracked.length > 0) {
				// git commit --only 不识别未跟踪文件：先用 intent-to-add 登记，失败时在 catch 里回滚
				intentAdded = untracked;
				try {
					await runGitCommand(root, ["add", "-N", "--", ...untracked], { envExtra: LITERAL_PATHSPEC_ENV });
				} catch (err) {
					throw mapCommitSelectedError(err);
				}
			}
			try {
				await runGitCommand(root, ["commit", "--only", "-F", "-", "--", ...commitList], {
					input: messageValue,
					allowHooks: true,
					timeoutMs: 30_000,
					envExtra: LITERAL_PATHSPEC_ENV,
				});
			} catch (err) {
				throw mapCommitSelectedError(err);
			}
			committed = true;
			intentAdded = [];

			const hash = (await runGit(root, ["rev-parse", "--short", "HEAD"])).trim();
			const summary = (await runGit(root, ["log", "-1", "--pretty=%s", "HEAD"])).trim();
			if (!opts.push) return { hash, summary };
			try {
				await runPushInternal(root);
				return { hash, summary, pushed: true };
			} catch (pushErr) {
				return { hash, summary, pushed: false, pushError: describePushFailure(pushErr) };
			}
		} catch (err) {
			if (!committed && intentAdded.length > 0) await rollbackIntentToAdd(root, intentAdded);
			throw mapCommitSelectedError(err);
		}
	});
}

/* -------------------------------------------------------------------------- */
/* 推送当前分支并创建 Pull Request（createPr，仅用户明确操作时调用）               */
/* -------------------------------------------------------------------------- */

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;
const MAX_PR_TITLE_CHARS = 256;
const MAX_PR_BODY_CHARS = 65_536;

async function readRemoteInfo(root: string): Promise<{ remotes: string[]; originUrl: string | null }> {
	const [remotesRaw, originUrlRaw] = await Promise.all([
		runGit(root, ["remote"], 64 * 1024, 8_000).catch(() => ""),
		runGit(root, ["config", "--get", "remote.origin.url"], 64 * 1024, 8_000).catch(() => ""),
	]);
	return {
		remotes: remotesRaw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
		originUrl: originUrlRaw.trim() || null,
	};
}

async function configValue(root: string, key: string): Promise<string | null> {
	return (await runGit(root, ["config", "--get", key], 64 * 1024, 8_000).catch(() => "")).trim() || null;
}

/**
 * 推送当前分支到 origin 并用 gh 创建 PR（用户明确点击后才会调用）。
 * 校验：实际分支名与入参一致、基分支存在、origin 是 GitHub 仓库、已配置的上游/推送远端都指向 origin/<branch>，
 * 推送后再确认本地 HEAD 与 origin/<branch> 一致；任何一项不满足都不会调用 gh，也不会推送到不匹配的远端。
 */
export async function gitCreatePr(
	cwdValue: unknown,
	input: { branch?: unknown; base?: unknown; title?: unknown; body?: unknown; draft?: unknown } = {},
): Promise<{ url: string }> {
	if (typeof input.title !== "string" || !input.title.trim()) throw new GitActionError("请输入 Pull Request 标题", 400);
	const title = input.title.trim();
	if (title.length > MAX_PR_TITLE_CHARS || /[\0\r\n]/.test(title)) throw new GitActionError("Pull Request 标题不合法", 400);
	if (input.body !== undefined && input.body !== null && typeof input.body !== "string") throw new GitActionError("Pull Request 描述不合法", 400);
	const bodyText = typeof input.body === "string" ? input.body : "";
	if (bodyText.length > MAX_PR_BODY_CHARS || bodyText.includes("\0")) throw new GitActionError("Pull Request 描述过长或不合法", 400);
	if (input.draft !== undefined && typeof input.draft !== "boolean") throw new GitActionError("draft 参数不合法", 400);
	const draft = input.draft === true;
	if (isOfflineMode()) throw new GitActionError("离线模式，无法推送或创建 Pull Request", 400);
	const root = await resolveRepo(cwdValue);

	return withRepoLock(root, async () => {
		try {
			const branch = await validateBranchName(root, input.branch);
			const base = await validateBranchName(root, input.base);
			if (branch === base) throw new GitActionError("目标分支不能与当前分支相同", 400);

			const actualBranch = (await runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim();
			if (!actualBranch) throw new GitActionError("当前处于分离头指针状态，无法创建 Pull Request", 400);
			if (actualBranch !== branch) throw new GitActionError("当前分支已切换，请刷新后重试", 409);
			if (!(await hasHeadCommit(root))) throw new GitActionError("当前分支还没有任何提交，无法创建 Pull Request", 400);
			if (!(await refExists(root, `refs/heads/${branch}`))) throw new GitActionError("本地分支不存在", 404);

			const baseExists = (await refExists(root, `refs/heads/${base}`)) || (await refExists(root, `refs/remotes/origin/${base}`));
			if (!baseExists) throw new GitActionError("目标分支不存在", 400);

			const { remotes, originUrl } = await readRemoteInfo(root);
			if (!remotes.includes("origin") || !originUrl) throw new GitActionError("当前仓库尚未配置 origin 远端", 400);
			const githubRepo = parseGithubRemote(originUrl)?.repo ?? null;
			if (!githubRepo || !GITHUB_REPO_PATTERN.test(githubRepo)) {
				throw new GitActionError("origin 远端不是 GitHub 仓库，无法创建 Pull Request", 400);
			}

			// 校验已配置的上游与推送远端：避免 git push 把提交推到别的远端/分支后再对 origin 建 PR
			const upstreamFull = await runGit(root, ["rev-parse", "--symbolic-full-name", "@{upstream}"]).then((s) => s.trim(), () => "");
			if (upstreamFull) {
				const expectedUpstream = `refs/remotes/origin/${branch}`;
				if (upstreamFull !== expectedUpstream) {
					throw new GitActionError("当前分支的上游不是 origin 上的同名分支，已取消创建 Pull Request", 409);
				}
				const branchRemote = await configValue(root, `branch.${branch}.remote`);
				const branchMerge = await configValue(root, `branch.${branch}.merge`);
				if (branchRemote !== "origin" || branchMerge !== `refs/heads/${branch}`) {
					throw new GitActionError("当前分支的上游配置与 origin 不一致，已取消创建 Pull Request", 409);
				}
				const pushRemote = (await configValue(root, `branch.${branch}.pushRemote`)) ?? (await configValue(root, "remote.pushDefault"));
				if (pushRemote && pushRemote !== "origin") {
					throw new GitActionError("当前分支的推送远端不是 origin，已取消创建 Pull Request", 409);
				}
			}

			try {
				await runPushInternal(root);
			} catch (pushErr) {
				throw new GitActionError(describePushFailure(pushErr), 502);
			}

			// 推送后再核对一次：本地 HEAD 必须已出现在 origin/<branch>
			const [headSha, remoteSha, upstreamAfter] = await Promise.all([
				runGit(root, ["rev-parse", "HEAD"]).then((s) => s.trim()),
				runGit(root, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).then((s) => s.trim(), () => ""),
				runGit(root, ["rev-parse", "--symbolic-full-name", "@{upstream}"]).then((s) => s.trim(), () => ""),
			]);
			if (!remoteSha || remoteSha !== headSha || upstreamAfter !== `refs/remotes/origin/${branch}`) {
				throw new GitActionError("推送后 origin 远端分支与本地不一致，已取消创建 Pull Request", 409);
			}

			try {
				return await createGithubPullRequest({ root, repo: githubRepo, branch, base, title, body: bodyText, draft });
			} catch (err) {
				if (err instanceof GitActionError) throw err;
				throw new GitActionError(err instanceof Error ? err.message : "创建 Pull Request 失败", 502);
			}
		} catch (err) {
			if (err instanceof GitActionError || err instanceof BoundaryError) throw err;
			const raw = err instanceof Error ? err.message : String(err);
			throw new GitActionError(sanitizeGitText(raw) || "创建 Pull Request 失败", 400);
		}
	});
}
