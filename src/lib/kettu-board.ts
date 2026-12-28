/**
 * 看板（Kettu refresh）服务端数据聚合：本地 Git 摘要 + GitHub PR/Issue 状态。
 *
 * 本地 git 与 gh 网络查询并行发起；gh 最慢 8 秒，整体再加一层 8.5 秒超时兜底，
 * 超时部分降级为空列表 + error，本地 Git 摘要照常返回，整个接口控制在 10 秒内。
 */
import type { BoardGitSummary, BoardStatusPayload } from "@/lib/contracts/kettu-refresh";
import { listRepoReferences, type RepoReferencesResult } from "./git-pr";
import { gitInfo, repoRoot } from "./git-service";
import { resolveWorkspacePath } from "./path-security";

/** gh 单次超时 8s，这里略放宽一点作为整个状态查询的硬上限 */
const REFS_TIMEOUT_MS = 8_500;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<T>((resolve) => {
		timer = setTimeout(() => resolve(fallback()), ms);
		timer.unref?.();
	});
	return Promise.race([promise, timeout]).finally(() => {
		if (timer) clearTimeout(timer);
	});
}

/**
 * 获取看板概览。
 * 工作区路径非法 / 越界时抛 BoundaryError（由路由转成 400）；GitHub 查询失败只降级不抛错。
 */
export async function getBoardOverview(cwdInput: unknown, options: { force?: boolean } = {}): Promise<BoardStatusPayload> {
	const resolved = await resolveWorkspacePath(cwdInput);
	// 先探测仓库根（本地 git，很快），随后本地状态与 GitHub 查询并行
	const probe = await repoRoot(resolved).catch(() => ({ available: true, root: null as string | null }));
	const root = probe.root;

	const refsTask: Promise<RepoReferencesResult> = root
		? withTimeout(
			listRepoReferences(root, options.force === true ? { force: true } : {}).catch((error: unknown): RepoReferencesResult => ({
				items: [],
				githubRepo: null,
				error: error instanceof Error ? error.message : String(error),
			})),
			REFS_TIMEOUT_MS,
			() => ({ items: [], githubRepo: null, error: "GitHub 查询超时" }),
		)
		: Promise.resolve({ items: [], githubRepo: null });

	const [info, refs] = await Promise.all([gitInfo(resolved, false), refsTask]);

	const git: BoardGitSummary = {
		available: info.available,
		isRepo: info.isRepo,
		root: info.root,
		branch: info.branch,
		upstream: info.upstream,
		ahead: info.ahead,
		behind: info.behind,
		detached: info.detached,
		changesCount: info.counts?.total ?? info.files.length,
		insertions: info.insertions ?? 0,
		deletions: info.deletions ?? 0,
		...(info.statusError ? { statusError: info.statusError } : {}),
	};

	return {
		git,
		items: info.isRepo ? refs.items : [],
		githubRepo: info.isRepo ? refs.githubRepo : null,
		fetchedAt: Date.now(),
		...(info.isRepo && refs.error ? { error: refs.error } : {}),
	};
}
