/**
 * 分支摘要浮窗的纯数据模型与派生逻辑（零 DOM 依赖，便于单测）。
 * 基于现有 git-service 的 GitInfo / GitFileEntry / GitCommit 类型，只追加 S6 约定的扩展字段。
 */
import type { GitCommit, GitFileEntry, GitInfo, GitStatusCounts } from "@/lib/git-service";
import type { GitDiffOpenTarget } from "@/lib/types";

/** GET /api/git 默认完整响应里每个文件的扩展字段（增删行统计，二进制标记）。 */
export interface BranchSummaryFile extends GitFileEntry {
	add?: number;
	del?: number;
	binary?: boolean;
}

/** 提交条目扩展字段：分支与标签引用。 */
export interface BranchSummaryCommit extends GitCommit {
	refs?: string[];
}

/** GET /api/git 默认完整响应（GitInfo + S6 扩展字段）。 */
export interface BranchSummaryInfo extends Omit<GitInfo, "files" | "commits"> {
	files: BranchSummaryFile[];
	commits: BranchSummaryCommit[];
	/** origin 对应的 GitHub 仓库（owner/repo），非 GitHub / 无 origin 为 null */
	githubRepo?: string | null;
	/** 默认分支（用于 PR 目标分支） */
	defaultBranch?: string | null;
	/** 未推送提交总数（未设 upstream 时也相对默认远端比较） */
	unpublished?: number;
	/** 最近至多 8 条未推送提交 */
	unpublishedCommits?: BranchSummaryCommit[];
}

export type BranchSummaryDiffMode = "worktree" | "staged" | "untracked";

export type BranchSummaryFileStatusKey =
	| "bsFileAdded"
	| "bsFileModified"
	| "bsFileDeleted"
	| "bsFileRenamed"
	| "bsFileConflict";

const FILE_KINDS = new Set<GitFileEntry["kind"]>(["modified", "added", "deleted", "renamed", "untracked", "conflict"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeFile(raw: unknown): BranchSummaryFile | null {
	if (!isRecord(raw) || typeof raw.path !== "string" || !raw.path) return null;
	const kind = typeof raw.kind === "string" && FILE_KINDS.has(raw.kind as GitFileEntry["kind"])
		? (raw.kind as GitFileEntry["kind"])
		: "modified";
	const file: BranchSummaryFile = {
		path: raw.path,
		indexStatus: typeof raw.indexStatus === "string" ? raw.indexStatus : " ",
		workStatus: typeof raw.workStatus === "string" ? raw.workStatus : " ",
		kind,
	};
	if (typeof raw.from === "string" && raw.from) file.from = raw.from;
	if (typeof raw.add === "number" && Number.isFinite(raw.add)) file.add = Math.max(0, Math.round(raw.add));
	if (typeof raw.del === "number" && Number.isFinite(raw.del)) file.del = Math.max(0, Math.round(raw.del));
	if (raw.binary === true) file.binary = true;
	return file;
}

function normalizeCommit(raw: unknown): BranchSummaryCommit | null {
	if (!isRecord(raw) || typeof raw.hash !== "string" || !raw.hash) return null;
	const commit: BranchSummaryCommit = {
		hash: raw.hash,
		subject: typeof raw.subject === "string" ? raw.subject : "",
		author: typeof raw.author === "string" ? raw.author : "",
		relative: typeof raw.relative === "string" ? raw.relative : "",
	};
	if (typeof raw.timestamp === "number" && Number.isFinite(raw.timestamp)) commit.timestamp = raw.timestamp;
	if (Array.isArray(raw.refs)) {
		const refs = raw.refs.filter((ref): ref is string => typeof ref === "string" && ref.length > 0);
		if (refs.length > 0) commit.refs = refs;
	}
	return commit;
}

/**
 * 把 /api/git 返回的 data 规范化为 BranchSummaryInfo。
 * 非仓库 / 不可用 / 结构不合法时返回 null，绝不把空 files 误当成“干净工作区”。
 */
export function normalizeSummaryInfo(raw: unknown): BranchSummaryInfo | null {
	if (!isRecord(raw)) return null;
	if (raw.isRepo !== true) return null;
	if (raw.available === false) return null;
	const files = Array.isArray(raw.files)
		? raw.files.map(normalizeFile).filter((file): file is BranchSummaryFile => file !== null)
		: [];
	const commits = Array.isArray(raw.commits)
		? raw.commits.map(normalizeCommit).filter((commit): commit is BranchSummaryCommit => commit !== null)
		: [];
	let unpublishedCommits: BranchSummaryCommit[] | undefined;
	if (Array.isArray(raw.unpublishedCommits)) {
		unpublishedCommits = raw.unpublishedCommits
			.map(normalizeCommit)
			.filter((commit): commit is BranchSummaryCommit => commit !== null)
			.slice(0, 8);
	}
	const info: BranchSummaryInfo = {
		available: true,
		isRepo: true,
		root: typeof raw.root === "string" ? raw.root : null,
		branch: typeof raw.branch === "string" && raw.branch.trim() ? raw.branch.trim() : null,
		upstream: typeof raw.upstream === "string" && raw.upstream.trim() ? raw.upstream.trim() : null,
		ahead: typeof raw.ahead === "number" && Number.isFinite(raw.ahead) ? Math.max(0, Math.round(raw.ahead)) : 0,
		behind: typeof raw.behind === "number" && Number.isFinite(raw.behind) ? Math.max(0, Math.round(raw.behind)) : 0,
		detached: raw.detached === true,
		files,
		commits,
	};
	if (typeof raw.insertions === "number" && Number.isFinite(raw.insertions)) info.insertions = Math.max(0, Math.round(raw.insertions));
	if (typeof raw.deletions === "number" && Number.isFinite(raw.deletions)) info.deletions = Math.max(0, Math.round(raw.deletions));
	if (typeof raw.statusError === "string" && raw.statusError) info.statusError = raw.statusError;
	if (isRecord(raw.counts)) {
		const c = raw.counts;
		const counts: GitStatusCounts = {
			total: typeof c.total === "number" ? Math.max(0, Math.round(c.total)) : files.length,
			conflicts: typeof c.conflicts === "number" ? Math.max(0, Math.round(c.conflicts)) : 0,
			staged: typeof c.staged === "number" ? Math.max(0, Math.round(c.staged)) : 0,
			unstaged: typeof c.unstaged === "number" ? Math.max(0, Math.round(c.unstaged)) : 0,
			untracked: typeof c.untracked === "number" ? Math.max(0, Math.round(c.untracked)) : 0,
		};
		info.counts = counts;
	}
	if (typeof raw.githubRepo === "string" && raw.githubRepo.trim()) info.githubRepo = raw.githubRepo.trim();
	else if (raw.githubRepo === null) info.githubRepo = null;
	if (typeof raw.defaultBranch === "string" && raw.defaultBranch.trim()) info.defaultBranch = raw.defaultBranch.trim();
	else if (raw.defaultBranch === null) info.defaultBranch = null;
	if (typeof raw.unpublished === "number" && Number.isFinite(raw.unpublished)) info.unpublished = Math.max(0, Math.floor(raw.unpublished));
	if (unpublishedCommits) info.unpublishedCommits = unpublishedCommits;
	return info;
}

/** 更改总数：优先 counts.total，缺失时退回 files.length。 */
export function totalChanges(info: BranchSummaryInfo | null): number {
	if (!info) return 0;
	if (typeof info.counts?.total === "number" && Number.isFinite(info.counts.total)) return Math.max(0, Math.floor(info.counts.total));
	return Array.isArray(info.files) ? info.files.length : 0;
}

/** 未推送提交总数：优先 unpublished，缺失时退回 unpublishedCommits.length。 */
export function unpublishedCount(info: BranchSummaryInfo | null): number {
	if (!info) return 0;
	if (typeof info.unpublished === "number" && Number.isFinite(info.unpublished)) return Math.max(0, Math.floor(info.unpublished));
	return Array.isArray(info.unpublishedCommits) ? info.unpublishedCommits.length : 0;
}

/** 未推送提交列表：至多 8 条。 */
export function unpublishedCommitsOf(info: BranchSummaryInfo | null): BranchSummaryCommit[] {
	if (!info || !Array.isArray(info.unpublishedCommits)) return [];
	return info.unpublishedCommits.slice(0, 8);
}

/** 文件状态短标签对应的词典键。 */
export function fileStatusLabelKey(kind: GitFileEntry["kind"]): BranchSummaryFileStatusKey {
	switch (kind) {
		case "added":
		case "untracked":
			return "bsFileAdded";
		case "deleted":
			return "bsFileDeleted";
		case "renamed":
			return "bsFileRenamed";
		case "conflict":
			return "bsFileConflict";
		default:
			return "bsFileModified";
	}
}

/** 拆分相对路径为「文件名 + 低对比目录」；兼容 Windows 反斜杠。 */
export function splitDisplayPath(path: string): { name: string; dir: string } {
	const normalized = path.replace(/\\/g, "/");
	const index = normalized.lastIndexOf("/");
	if (index < 0) return { name: normalized, dir: "" };
	return { name: normalized.slice(index + 1), dir: normalized.slice(0, index) };
}

/** 与看板/概览一致的 diff 模式推断：未跟踪 → untracked；仅暂存 → staged；其余 → worktree。 */
export function diffModeForSummaryFile(
	file: Pick<BranchSummaryFile, "kind" | "indexStatus" | "workStatus">,
): BranchSummaryDiffMode {
	if (file.kind === "untracked") return "untracked";
	if (file.indexStatus && file.indexStatus !== " " && file.indexStatus !== "?" && file.workStatus === " ") return "staged";
	return "worktree";
}

/** 构造 piweb:open-git-diff 的 GitDiffOpenTarget。 */
export function diffTargetForFile(
	file: BranchSummaryFile,
	labels: { staged: string; untracked: string; worktree: string },
): GitDiffOpenTarget {
	const mode = diffModeForSummaryFile(file);
	const label = mode === "staged" ? labels.staged : mode === "untracked" ? labels.untracked : labels.worktree;
	return {
		path: file.path,
		...(file.from ? { from: file.from } : {}),
		mode,
		label,
	};
}

/** 是否可以向 GitHub 创建 PR：需要 GitHub 仓库、非 detached、当前分支与默认分支不同。 */
export function canCreatePr(info: BranchSummaryInfo | null, branchName: string, detached: boolean): boolean {
	if (!info || detached || !branchName) return false;
	if (!info.githubRepo) return false;
	const base = info.defaultBranch?.trim() ?? "";
	if (base && base === branchName) return false;
	return true;
}

/** 从任意 JSON 响应里提取错误文案（兼容 {success:false,error} 与普通对象）。 */
export function apiErrorText(json: unknown, fallback: string): string {
	if (isRecord(json) && typeof json.error === "string" && json.error.trim()) return json.error.trim();
	return fallback;
}
