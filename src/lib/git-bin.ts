/**
 * 独立的 Git 可执行文件解析与 numstat 解析工具：
 * 供 Git 工作台、PR 查询、GitHub 身份、文件索引与项目历史共用，避免强耦合 growth-service。
 */
import { spawn } from "node:child_process";
import { gitEnv } from "./child-process-env";

type Env = Record<string, string | undefined>;

const globalForGitBin = globalThis as typeof globalThis & { __piWebGitBin?: string };

/** 只读 Git 子进程安全参数：屏蔽仓库本地 fsmonitor / hooks / external diff / ext 协议，防止打开不可信仓库触发外部命令执行。 */
export const READONLY_GIT_ARGS = [
	"-c", "core.fsmonitor=false",
	"-c", "core.untrackedCache=false",
	"-c", "core.hooksPath=",
	"-c", "diff.external=",
	"-c", "protocol.ext.allow=never",
] as const;

/**
 * git 子进程环境（A6/G3）：`gitEnv` 返回纯 string 映射，spawn 的类型要求 NodeJS.ProcessEnv
 * （Next 把 NODE_ENV 声明成必填）。清洗规则见 child-process-env.ts。
 */
export function gitChildEnv(extra: Env = {}): NodeJS.ProcessEnv {
	return gitEnv({ GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...extra }) as NodeJS.ProcessEnv;
}

/**
 * 解析 git 可执行文件：macOS GUI/launchd 启动的进程 PATH 常不含 Homebrew，
 * spawn("git") 会 ENOENT。PATH 找不到时退回常见安装位置。
 * 只在非 Windows 生效；结果缓存到 globalThis（成功后不再变）。
 */
export async function resolveGitBin(): Promise<string> {
	if (globalForGitBin.__piWebGitBin) return globalForGitBin.__piWebGitBin;
	let bin = "git";
	if (process.platform !== "win32") {
		const candidates = ["/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git", "/usr/local/git/bin/git"];
		// A6/G3：探测进程也不继承凭据类变量；PATH 保留，找不到 git 时仍能按 PATH 判定。
		const probeEnv = gitChildEnv();
		const inPath = await new Promise<boolean>((resolve) => {
			const child = spawn("git", ["--version"], { stdio: "ignore", env: probeEnv });
			child.on("error", () => resolve(false));
			child.on("close", (code) => resolve(code === 0));
		});
		if (!inPath) {
			for (const candidate of candidates) {
				const ok = await new Promise<boolean>((resolve) => {
					const child = spawn(candidate, ["--version"], { stdio: "ignore", env: probeEnv });
					child.on("error", () => resolve(false));
					child.on("close", (code) => resolve(code === 0));
				});
				if (ok) {
					bin = candidate;
					break;
				}
			}
		}
	}
	globalForGitBin.__piWebGitBin = bin;
	return bin;
}

/** `diff-tree -r -M --numstat -z` 输出 → path → {add, del, binary}（重命名按新路径记） */
export function parseNumstat(raw: string): Map<string, { add: number; del: number; binary: boolean }> {
	const tokens = raw.split("\0");
	const out = new Map<string, { add: number; del: number; binary: boolean }>();
	for (let i = 0; i < tokens.length; i += 1) {
		const t = tokens[i];
		if (!t) continue;
		const first = t.indexOf("\t");
		const second = t.indexOf("\t", first + 1);
		if (first < 0 || second < 0) continue;
		const a = t.slice(0, first);
		const d = t.slice(first + 1, second);
		const rest = t.slice(second + 1);
		const binary = a === "-" || d === "-";
		const entry = { add: binary ? 0 : Number(a) || 0, del: binary ? 0 : Number(d) || 0, binary };
		if (rest === undefined || rest === "") {
			// 重命名：路径在后两个 token（old, new）
			const to = tokens[i + 2];
			i += 2;
			if (to !== undefined) out.set(to, entry);
			continue;
		}
		out.set(rest, entry);
	}
	return out;
}
