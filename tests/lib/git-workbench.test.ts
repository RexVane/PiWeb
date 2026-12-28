import { describe, expect, it } from "vitest";
import {
	buildGitDiffTarget,
	buildGitTree,
	collectDirPaths,
	diffModeOf,
	isPartiallyStaged,
	mergeSelectionWithFiles,
	sameStringSet,
	splitGitPath,
	statusKindOf,
	suggestCommitMessage,
	togglePathSelection,
} from "@/components/git-workbench/changes";
import { filterHistoryCommits, findCommitByHash } from "@/components/git-workbench/history";
import { buildBaseOptions, buildPrDraft, normalizeGithubRepo, pickDefaultBase, selectLinkedPrs } from "@/components/git-workbench/pr";
import type { WorkbenchGitCommit, WorkbenchGitFile } from "@/components/git-workbench/types";
import { GIT_WORKBENCH_DICTS, translateGitWorkbench, type GitWorkbenchI18nKey, type GitWorkbenchTranslate } from "@/i18n-git-workbench";
import type { Lang } from "@/lib/lang";

function file(overrides: Partial<WorkbenchGitFile> & { path: string }): WorkbenchGitFile {
	return { indexStatus: " ", workStatus: "M", kind: "modified", ...overrides };
}

function commit(overrides: Partial<WorkbenchGitCommit> & { hash: string }): WorkbenchGitCommit {
	return { subject: "subject", author: "Author", relative: "2026-01-01 10:00", timestamp: 1_700_000_000_000, ...overrides };
}

const zhT: GitWorkbenchTranslate = (key, vars) => translateGitWorkbench("zh", key, vars);

describe("git workbench path & tree helpers", () => {
	it("splits repository paths into directory prefix and basename", () => {
		expect(splitGitPath("src/components/App.tsx")).toEqual({ dir: "src/components/", base: "App.tsx" });
		expect(splitGitPath("README.md")).toEqual({ dir: "", base: "README.md" });
		expect(splitGitPath("src\\lib\\a.ts")).toEqual({ dir: "src/lib/", base: "a.ts" });
		expect(splitGitPath("/leading/a.ts")).toEqual({ dir: "leading/", base: "a.ts" });
	});

	it("builds a sorted collapsible directory tree with nested dirs and root files", () => {
		const files = [
			file({ path: "src/components/App.tsx" }),
			file({ path: "src/lib/a.ts", kind: "untracked", workStatus: "?" }),
			file({ path: "src/index.ts" }),
			file({ path: "README.md" }),
			file({ path: "docs/guide.md" }),
		];
		const tree = buildGitTree(files);
		expect(tree.files.map((f) => f.path)).toEqual(["README.md"]);
		expect(tree.dirs.map((d) => d.name)).toEqual(["docs", "src"]);
		const src = tree.dirs.find((d) => d.path === "src")!;
		expect(src.files.map((f) => f.path)).toEqual(["src/index.ts"]);
		expect(src.dirs.map((d) => d.path)).toEqual(["src/components", "src/lib"]);
		expect(collectDirPaths(src).sort()).toEqual(["src/components/App.tsx", "src/index.ts", "src/lib/a.ts"]);
		const nested = src.dirs.find((d) => d.path === "src/components")!;
		expect(collectDirPaths(nested)).toEqual(["src/components/App.tsx"]);
		// 空输入
		expect(buildGitTree([])).toEqual({ dirs: [], files: [] });
	});

	it("detects partially staged files (both index and worktree sides changed) without flagging single-side changes", () => {
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "M", workStatus: "M", kind: "modified" }))).toBe(true);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "A", workStatus: "M", kind: "added" }))).toBe(true);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "R", workStatus: "M", kind: "renamed" }))).toBe(true);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "M", workStatus: " ", kind: "modified" }))).toBe(false);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: " ", workStatus: "M", kind: "modified" }))).toBe(false);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "A", workStatus: " ", kind: "added" }))).toBe(false);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: " ", workStatus: "?", kind: "untracked" }))).toBe(false);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "U", workStatus: "U", kind: "conflict" }))).toBe(false);
		expect(isPartiallyStaged(file({ path: "a", indexStatus: "D", workStatus: "D", kind: "conflict" }))).toBe(false);
	});

	it("classifies file status kinds by porcelain state", () => {
		expect(statusKindOf(file({ path: "a", kind: "conflict", indexStatus: "U", workStatus: "U" }))).toBe("conflict");
		expect(statusKindOf(file({ path: "a", kind: "untracked", indexStatus: " ", workStatus: "?" }))).toBe("new");
		expect(statusKindOf(file({ path: "a", kind: "added", indexStatus: "A", workStatus: " " }))).toBe("new");
		expect(statusKindOf(file({ path: "a", kind: "deleted", indexStatus: " ", workStatus: "D" }))).toBe("deleted");
		expect(statusKindOf(file({ path: "a", kind: "renamed", indexStatus: "R", workStatus: " " }))).toBe("renamed");
		expect(statusKindOf(file({ path: "a", kind: "renamed", indexStatus: "C", workStatus: " " }))).toBe("copied");
		expect(statusKindOf(file({ path: "a", kind: "modified", indexStatus: "M", workStatus: "M" }))).toBe("modified");
	});

	it("distinguishes staged / worktree / untracked diff targets and passes rename source", () => {
		expect(diffModeOf(file({ path: "u", kind: "untracked", indexStatus: " ", workStatus: "?" }))).toBe("untracked");
		expect(diffModeOf(file({ path: "s", kind: "modified", indexStatus: "M", workStatus: " " }))).toBe("staged");
		expect(diffModeOf(file({ path: "both", kind: "modified", indexStatus: "M", workStatus: "M" }))).toBe("worktree");
		expect(diffModeOf(file({ path: "w", kind: "modified", indexStatus: " ", workStatus: "M" }))).toBe("worktree");
		const labels = { staged: "暂存区差异", worktree: "工作区差异", untracked: "未跟踪" };
		expect(
			buildGitDiffTarget(file({ path: "src/new.ts", from: "src/old.ts", kind: "renamed", indexStatus: "R", workStatus: " " }), labels),
		).toEqual({ path: "src/new.ts", from: "src/old.ts", mode: "staged", label: "暂存区差异" });
		expect(buildGitDiffTarget(file({ path: "u.ts", kind: "untracked", indexStatus: " ", workStatus: "?" }), labels)).toEqual({
			path: "u.ts",
			mode: "untracked",
			label: "未跟踪",
		});
		expect(buildGitDiffTarget(file({ path: "w.ts" }), labels)).toEqual({ path: "w.ts", mode: "worktree", label: "工作区差异" });
	});

	it("toggles selection immutably and merges new file lists without implicitly selecting new files", () => {
		const a = togglePathSelection(new Set(), ["a", "b"], true);
		expect([...a].sort()).toEqual(["a", "b"]);
		const b = togglePathSelection(a, ["b"], false);
		expect([...b]).toEqual(["a"]);
		expect([...a].sort()).toEqual(["a", "b"]);
		expect(sameStringSet(new Set(["a", "b"]), new Set(["b", "a"]))).toBe(true);
		expect(sameStringSet(new Set(["a"]), new Set(["b"]))).toBe(false);

		const files = [file({ path: "a" }), file({ path: "b" })];
		// 首次 / 从干净状态出现改动：全选
		expect([...mergeSelectionWithFiles(new Set(), files, 0)].sort()).toEqual(["a", "b"]);
		// 已有勾选时刷新：保留勾选的现存文件，新文件默认不勾选
		const next = mergeSelectionWithFiles(new Set(["a"]), [...files, file({ path: "c" })], 2);
		expect([...next]).toEqual(["a"]);
		// 已消失的文件被移除
		expect([...mergeSelectionWithFiles(new Set(["a", "z"]), files, 2)]).toEqual(["a"]);
		// 全部消失：空集合
		expect(mergeSelectionWithFiles(new Set(["a"]), [], 2).size).toBe(0);
	});

	it("suggests local commit messages from selected files only", () => {
		expect(suggestCommitMessage([], zhT)).toBe("");
		expect(suggestCommitMessage([file({ path: "src/a.ts", kind: "modified" })], zhT)).toBe("更新 src/a.ts");
		expect(suggestCommitMessage([file({ path: "src/new.ts", kind: "untracked", workStatus: "?" })], zhT)).toBe("添加 src/new.ts");
		expect(suggestCommitMessage([file({ path: "old.ts", kind: "deleted", workStatus: "D" })], zhT)).toBe("删除 old.ts");
		expect(
			suggestCommitMessage([file({ path: "b.ts", from: "a.ts", kind: "renamed", indexStatus: "R", workStatus: " " })], zhT),
		).toBe("重命名 a.ts → b.ts");
		expect(
			suggestCommitMessage([file({ path: "x.ts", kind: "conflict", indexStatus: "U", workStatus: "U" })], zhT),
		).toBe("解决冲突 x.ts");
		const multi = suggestCommitMessage(
			[
				file({ path: "src/z.ts", kind: "modified" }),
				file({ path: "src/a.ts", kind: "untracked", workStatus: "?" }),
			],
			zhT,
		);
		expect(multi.split("\n")[0]).toBe("更新 2 个文件");
		expect(multi).toContain("- 添加 src/a.ts");
		expect(multi).toContain("- 更新 src/z.ts");
		// 英文词典也能本地生成
		const enT: GitWorkbenchTranslate = (key, vars) => translateGitWorkbench("en", key, vars);
		expect(suggestCommitMessage([file({ path: "README.md", kind: "added", indexStatus: "A", workStatus: " " })], enT)).toBe("Add README.md");
	});
});

describe("git workbench PR helpers", () => {
	it("drafts title and body from real unpublished commits, empty when none", () => {
		expect(buildPrDraft(undefined)).toEqual({ title: "", body: "" });
		expect(buildPrDraft([])).toEqual({ title: "", body: "" });
		expect(buildPrDraft([{ hash: "abc1234", subject: "  ", author: "A", relative: "" }])).toEqual({ title: "", body: "" });
		const draft = buildPrDraft([
			commit({ hash: "abc1234", subject: "Add git tab", author: "Alice" }),
			commit({ hash: "def5678", subject: "Fix layout", author: "Bob" }),
		]);
		expect(draft.title).toBe("Add git tab");
		expect(draft.body.split("\n")).toEqual(["- Add git tab (abc1234 · Alice)", "- Fix layout (def5678 · Bob)"]);
	});

	it("builds base branch options from real local/remote branches excluding the current branch", () => {
		const branches = {
			available: true,
			isRepo: true,
			root: "/w",
			current: "feature/x",
			detached: false,
			local: [
				{ name: "feature/x", kind: "local" as const, current: true },
				{ name: "develop", kind: "local" as const, current: false },
			],
			remote: [
				{ name: "origin/main", kind: "remote" as const, current: false, remote: "origin", shortName: "main" },
				{ name: "origin/feature/x", kind: "remote" as const, current: false, remote: "origin", shortName: "feature/x" },
				{ name: "origin/develop", kind: "remote" as const, current: false, remote: "origin", shortName: "develop" },
				{ name: "upstream/release", kind: "remote" as const, current: false, remote: "upstream", shortName: "release" },
			],
		};
		expect(buildBaseOptions(branches, "feature/x", "main")).toEqual(["develop", "main", "release"]);
		expect(buildBaseOptions(null, "feature/x", "origin/main")).toEqual(["main"]);
		expect(buildBaseOptions(branches, "main", null)).toEqual(["feature/x", "develop", "release"]);
		expect(pickDefaultBase(["develop", "main"], "main")).toBe("main");
		expect(pickDefaultBase(["develop", "main"], "origin/main")).toBe("main");
		expect(pickDefaultBase(["develop", "master"], null)).toBe("master");
		expect(pickDefaultBase(["develop", "dev"], null)).toBe("develop");
		expect(pickDefaultBase([], "main")).toBe("");
	});

	it("filters linked PRs by branch head and validates GitHub repo/url shapes", () => {
		const pulls = [
			{ number: 1, title: "one", url: "https://github.com/o/r/pull/1", head: "feature/x" },
			{ number: 2, title: "two", url: "https://github.com/o/r/pull/2", head: "other" },
			{ number: 3, title: "dup", url: "https://github.com/o/r/pull/1", head: "feature/x" },
			{ number: 4, title: "bad", url: "javascript:alert(1)", head: "feature/x" },
		];
		expect(selectLinkedPrs(pulls, "feature/x").map((p) => p.number)).toEqual([1]);
		expect(selectLinkedPrs(pulls, "main")).toEqual([]);
		expect(selectLinkedPrs(pulls, "")).toEqual([]);
		expect(normalizeGithubRepo("owner/repo")).toBe("owner/repo");
		expect(normalizeGithubRepo(" bad repo ")).toBeNull();
		expect(normalizeGithubRepo(null)).toBeNull();
		expect(normalizeGithubRepo(undefined)).toBeNull();
	});
});

describe("git workbench history helpers", () => {
	const commits = [
		commit({ hash: "abc1234", subject: "Add sidebar tabs", author: "Alice", refs: ["main", "v1.0"] }),
		commit({ hash: "def5678", subject: "Fix board layout", author: "Bob", refs: ["origin/feature"] }),
		commit({ hash: "aaa9999", subject: "Docs", author: "Carol" }),
	];

	it("filters commits locally by subject, author, hash and refs", () => {
		expect(filterHistoryCommits(commits, "").map((c) => c.hash)).toEqual(["abc1234", "def5678", "aaa9999"]);
		expect(filterHistoryCommits(commits, "  ").length).toBe(3);
		expect(filterHistoryCommits(commits, "SIDEBAR").map((c) => c.hash)).toEqual(["abc1234"]);
		expect(filterHistoryCommits(commits, "bob").map((c) => c.hash)).toEqual(["def5678"]);
		expect(filterHistoryCommits(commits, "aaa9").map((c) => c.hash)).toEqual(["aaa9999"]);
		expect(filterHistoryCommits(commits, "v1.0").map((c) => c.hash)).toEqual(["abc1234"]);
		expect(filterHistoryCommits(commits, "nothing")).toEqual([]);
	});

	it("locates commits by full hash or unique prefix", () => {
		expect(findCommitByHash(commits, "abc1234")?.hash).toBe("abc1234");
		expect(findCommitByHash(commits, "ABC")?.hash).toBe("abc1234");
		expect(findCommitByHash(commits, "def5678deadbeef")?.hash).toBe("def5678");
		expect(findCommitByHash(commits, "zzz")).toBeUndefined();
		expect(findCommitByHash(commits, "")).toBeUndefined();
	});
});

describe("git workbench i18n dictionaries", () => {
	const langs: Lang[] = ["zh", "en", "zh-Hant", "ja", "ru"];

	it("provides every key in all five languages with matching placeholder names", () => {
		const baseline = GIT_WORKBENCH_DICTS.zh;
		const keys = Object.keys(baseline) as GitWorkbenchI18nKey[];
		expect(keys.length).toBeGreaterThan(80);
		const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
		for (const lang of langs) {
			const dict = GIT_WORKBENCH_DICTS[lang];
			expect(Object.keys(dict).sort()).toEqual([...keys].sort());
			for (const key of keys) {
				expect(typeof dict[key]).toBe("string");
				expect(dict[key].trim().length).toBeGreaterThan(0);
				expect(placeholders(dict[key])).toBe(placeholders(baseline[key]));
			}
		}
	});

	it("interpolates variables and translates in each language", () => {
		expect(translateGitWorkbench("zh", "commitSucceeded", { hash: "abc123", summary: "msg" })).toBe("已提交 abc123：msg");
		expect(translateGitWorkbench("en", "commitPushPartial", { hash: "abc", error: "denied" })).toBe("Committed abc, but push failed: denied");
		expect(translateGitWorkbench("ja", "tabHistory")).toBe("履歴");
		expect(translateGitWorkbench("ru", "publishBranch")).toBe("Опубликовать ветку");
		expect(translateGitWorkbench("zh-Hant", "tabChanges")).toBe("變更");
		// 缺少变量时保留占位符而不是变成 undefined
		expect(translateGitWorkbench("en", "tabChangesAria")).toBe("Changes, {n} files");
	});
});
