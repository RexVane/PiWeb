/**
 * Git 工作台的前端类型：在真实后端类型（git-service）之上交叉扩展 S6 新增字段，
 * 后端尚未合并时也能独立通过 tsc（全部为 import type，不把服务端模块带进客户端包）。
 */
import type { GitBranchesResult, GitCommit, GitCommitFile, GitFileEntry, GitInfo } from "@/lib/git-service";

/** Git 面板内的三个子页。 */
export type GitWorkbenchTab = "changes" | "history" | "pr";

/** 外部（AppShell 监听的 piweb:open-drawer-section）传入的定位/切页指令；id 递增保证同页重按也会重新执行。 */
export interface GitWorkbenchCommand {
	id: number;
	tab?: GitWorkbenchTab;
	focusCommit?: boolean;
	hash?: string;
}

export interface WorkbenchGitFile extends GitFileEntry {
	/** 相对 HEAD 的新增行数（二进制 / 未跟踪可能缺省） */
	add?: number;
	del?: number;
	binary?: boolean;
}

export interface WorkbenchGitCommit extends GitCommit {
	/** 指向该提交的分支与标签 */
	refs?: string[];
}

export interface WorkbenchGitInfo extends Omit<GitInfo, "files" | "commits"> {
	files: WorkbenchGitFile[];
	commits: WorkbenchGitCommit[];
	githubRepo?: string | null;
	defaultBranch?: string | null;
	/** 未推送提交总数（即使未设 upstream 也与默认远端比较） */
	unpublished?: number;
	/** 最近未推送提交（至多 8 条，不足 8 条全列） */
	unpublishedCommits?: WorkbenchGitCommit[];
}

export type WorkbenchCommitFile = GitCommitFile;
export type WorkbenchBranches = GitBranchesResult;
export type WorkbenchBranchItem = GitBranchesResult["local"][number];

export interface GitHistoryPayload {
	commits: WorkbenchGitCommit[];
	hasMore: boolean;
}

export interface GitCommitFilesPayload {
	hash: string;
	title: string;
	files: WorkbenchCommitFile[];
}

export interface CommitSelectedResult {
	hash: string;
	summary: string;
	pushed?: boolean;
	pushError?: string;
	info: WorkbenchGitInfo;
}

export interface CreatePrResult {
	url: string;
}

export interface GitActionWithInfo {
	info: WorkbenchGitInfo;
	output?: string;
}

export interface SwitchBranchResult {
	current?: string;
	branches?: WorkbenchBranches;
	info?: WorkbenchGitInfo;
}

/** /api/board 返回的 PR 条目（仅取 PR 列表需要的字段）。 */
export interface LinkedPr {
	number: number;
	title: string;
	url: string;
	head?: string;
	stateLabel?: string;
	tone?: string;
}

export interface GitActionResult<T> {
	ok: boolean;
	data: T | null;
	error?: string;
	aborted?: boolean;
}

export type GitHistoryScope = "current" | "all";

/** 面板内一次动作的忙状态（任一时刻只允许一个写操作）。 */
export type GitBusyAction = "push" | "pull" | "commit" | "commitPush" | "createPr" | "switchBranch" | null;
