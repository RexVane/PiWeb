import type { BoardGitSummary, BoardStatusItem } from "@/lib/contracts/kettu-refresh";
import { isStatusItemSettled, normalizeTimestamp, sortBoardStatusItems, type BoardGitInfoLike, type BoardPartitionResult } from "@/lib/kettu-board-client";

export type BoardGitPaneTab = "changes" | "history" | "pr";

/** /api/git 完整响应额外附带的元数据（commits 等可选字段安全读取）。 */
export type ExtendedGitInfo = BoardGitInfoLike & {
	commits?: unknown[];
};

const STALE_ISSUE_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const STATUS_COMPACT_LIMIT = 3;
const STATUS_STALE_ONLY_LIMIT = 2;

export function normalizeBranchShortName(branch: string | null | undefined): string {
	const raw = typeof branch === "string" ? branch.trim() : "";
	if (!raw) return "";
	return raw.startsWith("origin/") ? raw.slice("origin/".length) : raw;
}

/**
 * 推导 Git 卡片 4 个操作按钮的启用 / 禁用逻辑（只依赖真实后端数据）。
 */
export function deriveGitCardEligibility(input: {
	git: BoardGitSummary;
	gitInfo: ExtendedGitInfo | null;
	boardGithubRepo?: string | null;
}): {
	hasUpstream: boolean;
	isDefaultBranch: boolean;
	canPull: boolean;
	canPush: boolean;
	publishNeedsCommit: boolean;
	canCreatePr: boolean;
	createPrDisableReason: "detached" | "defaultBranch" | "notGithub" | null;
} {
	const { git, gitInfo, boardGithubRepo } = input;
	const branch = normalizeBranchShortName(git.branch);
	const detached = git.detached || !branch;
	const hasUpstream = Boolean(git.upstream);

	const defaultBranch = normalizeBranchShortName(gitInfo?.defaultBranch);
	const isDefaultBranch = Boolean(
		branch && (defaultBranch ? branch === defaultBranch : branch === "main" || branch === "master"),
	);

	// 只有明确返回 null（且另一路也没有返回有效 owner/repo）才判定为非 GitHub 仓库。
	const resolvedGithubRepo = boardGithubRepo !== undefined ? boardGithubRepo : gitInfo?.githubRepo;
	const notGithub = resolvedGithubRepo === null && (gitInfo?.githubRepo === undefined || gitInfo?.githubRepo === null);

	const canPull = git.isRepo && !detached && hasUpstream;

	// 无 upstream 时支持「发布分支」；仅当后端明确告知 unborn（0 commits 且 0 unpublished）时禁用。
	const hasCommitArray = Array.isArray(gitInfo?.commits);
	const explicitUnborn =
		hasCommitArray &&
		gitInfo!.commits!.length === 0 &&
		typeof gitInfo?.unpublished === "number" &&
		gitInfo.unpublished === 0;
	const canPush = git.isRepo && !detached && (hasUpstream ? git.ahead > 0 : !explicitUnborn);
	const publishNeedsCommit = !hasUpstream && explicitUnborn;

	let createPrDisableReason: "detached" | "defaultBranch" | "notGithub" | null = null;
	if (detached) createPrDisableReason = "detached";
	else if (isDefaultBranch) createPrDisableReason = "defaultBranch";
	else if (notGithub) createPrDisableReason = "notGithub";

	const canCreatePr = git.isRepo && createPrDisableReason === null;

	return {
		hasUpstream,
		isDefaultBranch,
		canPull,
		canPush,
		publishNeedsCommit,
		canCreatePr,
		createPrDisableReason,
	};
}

function isOldIssue(item: BoardStatusItem, now: number): boolean {
	if (item.kind !== "issue") return false;
	const ts = normalizeTimestamp(item.updatedAt);
	if (!ts) return false;
	return now - ts > STALE_ISSUE_AGE_MS;
}

export interface CompactStatusPartitionResult extends BoardPartitionResult<BoardStatusItem> {
	/** 仅剩久未更新的旧 issue（无活跃 PR 或近期 issue），适合默认紧凑折叠。 */
	staleOnly: boolean;
	/** 折叠抽屉中是否包含未关闭项（用于区分「其余状态」与「已归档」文案）。 */
	hasOpenFolded: boolean;
}

/**
 * 状态分区紧凑策略：
 * - 当前分支匹配的 PR 优先，其次其它 open PR，再其次近期 issue，久未更新的旧 issue 置后；
 * - 主区最多展示 3 条（若全为旧 issue 则最多 2 条且标记 staleOnly=true 默认收起）；
 * - 其余溢出项与已合并 / 已关闭项收进折叠抽屉，防止不相关旧 issue 撑满看板。
 */
export function partitionCompactStatusItems(
	items: readonly BoardStatusItem[],
	currentBranch: string | null | undefined,
	now: number,
): CompactStatusPartitionResult {
	const sorted = sortBoardStatusItems(items);
	const normalizedBranch = normalizeBranchShortName(currentBranch);
	const openItems: BoardStatusItem[] = [];
	const settledItems: BoardStatusItem[] = [];

	for (const item of sorted) {
		if (isStatusItemSettled(item)) settledItems.push(item);
		else openItems.push(item);
	}

	const rankOpen = (item: BoardStatusItem): number => {
		if (item.kind === "pull") {
			if (normalizedBranch && normalizeBranchShortName(item.head) === normalizedBranch) return 0;
			return 1;
		}
		return isOldIssue(item, now) ? 3 : 2;
	};

	const orderedOpen = [...openItems].sort((a, b) => rankOpen(a) - rankOpen(b));
	const hasPullOrRecent = orderedOpen.some((item) => item.kind === "pull" || !isOldIssue(item, now));
	const staleOnly = orderedOpen.length > 0 && !hasPullOrRecent;
	const limit = staleOnly ? STATUS_STALE_ONLY_LIMIT : STATUS_COMPACT_LIMIT;

	const active = orderedOpen.slice(0, limit);
	const overflow = orderedOpen.slice(limit);
	const folded = [...overflow, ...settledItems];

	return {
		active,
		folded,
		singleLayer: active.length === 0 && folded.length > 0,
		hasMore: active.length > 0 && folded.length > 0,
		staleOnly,
		hasOpenFolded: overflow.length > 0,
	};
}
