/**
 * 历史页的纯逻辑：本地搜索过滤与哈希定位。
 */
import type { WorkbenchGitCommit } from "./types";

/** 本地搜索已加载提交（消息 / 作者 / 哈希 / 分支与标签）。返回过滤后的新数组。 */
export function filterHistoryCommits(commits: readonly WorkbenchGitCommit[], query: string): WorkbenchGitCommit[] {
	const needle = query.trim().toLowerCase();
	if (!needle) return [...commits];
	return commits.filter((commit) => {
		if (commit.subject.toLowerCase().includes(needle)) return true;
		if (commit.author.toLowerCase().includes(needle)) return true;
		if (commit.hash.toLowerCase().includes(needle)) return true;
		return (commit.refs ?? []).some((ref) => ref.toLowerCase().includes(needle));
	});
}

/** 按完整或前缀哈希查找提交（大小写不敏感）。 */
export function findCommitByHash(commits: readonly WorkbenchGitCommit[], hash: string): WorkbenchGitCommit | undefined {
	const needle = hash.trim().toLowerCase();
	if (!needle) return undefined;
	return commits.find((commit) => {
		const candidate = commit.hash.toLowerCase();
		return candidate === needle || candidate.startsWith(needle) || (candidate.length > 0 && needle.startsWith(candidate));
	});
}
