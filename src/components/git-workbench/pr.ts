/**
 * PR 页的纯逻辑：用真实未推送提交草拟标题/正文、基分支候选与默认值、关联 PR 过滤。
 */
import type { LinkedPr, WorkbenchBranches, WorkbenchGitCommit } from "./types";

export interface PrDraft {
	title: string;
	body: string;
}

/**
 * 用真实未推送提交（unpublishedCommits）草拟 PR：
 * - 标题取最新一条提交的 subject；
 * - 正文列出全部已提供的未推送提交（最多 8 条，来自后端），带短哈希。
 * 没有提交时不编造内容，返回空草稿交由用户填写。
 */
export function buildPrDraft(commits: readonly WorkbenchGitCommit[] | undefined | null): PrDraft {
	const list = (commits ?? []).filter((commit) => typeof commit.subject === "string" && commit.subject.trim().length > 0);
	if (list.length === 0) return { title: "", body: "" };
	const title = list[0]!.subject.trim();
	const body = list
		.map((commit) => {
			const hash = typeof commit.hash === "string" ? commit.hash.trim() : "";
			const author = typeof commit.author === "string" ? commit.author.trim() : "";
			const suffix = [hash, author].filter(Boolean).join(" · ");
			return `- ${commit.subject.trim()}${suffix ? ` (${suffix})` : ""}`;
		})
		.join("\n");
	return { title, body };
}

function normalizeBranchName(value: string | null | undefined): string {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) return "";
	if (trimmed.startsWith("origin/")) return trimmed.slice("origin/".length);
	return trimmed;
}

/**
 * 构建基分支候选（只含真实分支）：
 * 本地分支优先，其次 origin 远端分支的短名，再补其它远端；排除当前分支；确保 defaultBranch 在列。
 */
export function buildBaseOptions(
	branches: WorkbenchBranches | null | undefined,
	currentBranch: string | null | undefined,
	defaultBranch?: string | null,
): string[] {
	const out: string[] = [];
	const current = normalizeBranchName(currentBranch);
	const add = (name: string | null | undefined) => {
		const value = normalizeBranchName(name);
		if (!value || value === "HEAD" || value === current || out.includes(value)) return;
		out.push(value);
	};
	for (const item of branches?.local ?? []) add(item.name);
	for (const item of branches?.remote ?? []) {
		if (item.remote === "origin" || item.name.startsWith("origin/")) add(item.shortName ?? item.name);
	}
	for (const item of branches?.remote ?? []) add(item.shortName ?? item.name);
	add(defaultBranch);
	return out;
}

/** 选出默认基分支：defaultBranch → main → master → 第一个真实分支；没有则为空串。 */
export function pickDefaultBase(options: readonly string[], defaultBranch?: string | null): string {
	const preferred = normalizeBranchName(defaultBranch);
	if (preferred && options.includes(preferred)) return preferred;
	if (options.includes("main")) return "main";
	if (options.includes("master")) return "master";
	return options[0] ?? "";
}

/** 当前分支关联的 PR（head 与分支名一致的 PR 条目）。 */
export function selectLinkedPrs(pulls: readonly LinkedPr[], branch: string | null | undefined): LinkedPr[] {
	const current = normalizeBranchName(branch);
	if (!current) return [];
	const seen = new Set<string>();
	const out: LinkedPr[] = [];
	for (const pr of pulls) {
		if (!pr.url || !pr.url.startsWith("https://")) continue;
		const head = normalizeBranchName(pr.head);
		if (head !== current) continue;
		if (seen.has(pr.url)) continue;
		seen.add(pr.url);
		out.push(pr);
	}
	return out;
}

/** 校验后端返回的 githubRepo 形状，避免拼出无效链接。 */
export function normalizeGithubRepo(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed) ? trimmed : null;
}
