/**
 * 更改页的纯逻辑：目录树构建、勾选集合、状态映射、diff 目标与本地提交说明建议。
 * 不依赖 React / DOM，便于单独测试。
 */
import type { GitWorkbenchTranslate } from "@/i18n-git-workbench";
import type { GitDiffOpenTarget } from "@/lib/types";
import type { WorkbenchGitFile } from "./types";

export interface GitTreeDir {
	type: "dir";
	/** 目录名（最后一段） */
	name: string;
	/** 相对仓库根的目录路径 */
	path: string;
	dirs: GitTreeDir[];
	files: WorkbenchGitFile[];
}

export interface GitTreeRoot {
	dirs: GitTreeDir[];
	files: WorkbenchGitFile[];
}

export interface GitPathParts {
	dir: string;
	base: string;
}

/** 拆分仓库内路径：dir 带尾部 "/"（根部文件为空串）。 */
export function splitGitPath(filePath: string): GitPathParts {
	const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
	const slash = normalized.lastIndexOf("/");
	if (slash < 0) return { dir: "", base: normalized };
	return { dir: normalized.slice(0, slash + 1), base: normalized.slice(slash + 1) };
}

function compareText(a: string, b: string): number {
	return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/** 把变更文件按目录构造成可折叠树；目录与文件均按名称稳定排序。 */
export function buildGitTree(files: readonly WorkbenchGitFile[]): GitTreeRoot {
	const root: GitTreeRoot = { dirs: [], files: [] };
	const dirIndex = new Map<string, GitTreeDir>();

	const ensureDir = (dirPath: string): GitTreeDir => {
		const existing = dirIndex.get(dirPath);
		if (existing) return existing;
		const slash = dirPath.lastIndexOf("/");
		const name = slash < 0 ? dirPath : dirPath.slice(slash + 1);
		const node: GitTreeDir = { type: "dir", name, path: dirPath, dirs: [], files: [] };
		dirIndex.set(dirPath, node);
		if (slash < 0) {
			root.dirs.push(node);
		} else {
			const parent = ensureDir(dirPath.slice(0, slash));
			parent.dirs.push(node);
		}
		return node;
	};

	for (const file of files) {
		const normalized = file.path.replace(/\\/g, "/").replace(/^\/+/, "");
		if (!normalized) continue;
		const slash = normalized.lastIndexOf("/");
		if (slash < 0) {
			root.files.push(file);
		} else {
			ensureDir(normalized.slice(0, slash)).files.push(file);
		}
	}

	const sortDir = (node: GitTreeDir) => {
		node.dirs.sort((a, b) => compareText(a.name, b.name));
		node.files.sort((a, b) => compareText(a.path, b.path));
		for (const child of node.dirs) sortDir(child);
	};
	root.dirs.sort((a, b) => compareText(a.name, b.name));
	root.files.sort((a, b) => compareText(a.path, b.path));
	for (const dir of root.dirs) sortDir(dir);
	return root;
}

/** 某个目录（含所有子目录）下的全部文件路径。 */
export function collectDirPaths(dir: GitTreeDir): string[] {
	const out: string[] = dir.files.map((file) => file.path);
	for (const child of dir.dirs) out.push(...collectDirPaths(child));
	return out;
}

export type GitFileStatusKind = "new" | "modified" | "deleted" | "renamed" | "conflict" | "copied";

/**
 * 同一文件同时有已暂存与未暂存改动（porcelain XY 两侧都非空，如 MM / AM / RM）。
 * 提交按整个文件路径进行，因此勾选它会把未暂存部分也一并提交；界面需保留这条提示。
 */
export function isPartiallyStaged(file: Pick<WorkbenchGitFile, "kind" | "indexStatus" | "workStatus">): boolean {
	if (file.kind === "untracked" || file.kind === "conflict") return false;
	const hasIndex = file.indexStatus.trim().length > 0 && file.indexStatus !== "?";
	const hasWork = file.workStatus.trim().length > 0 && file.workStatus !== "?";
	return hasIndex && hasWork;
}

/** 把 porcelain 状态归纳成界面上的状态徽标种类。 */
export function statusKindOf(file: Pick<WorkbenchGitFile, "kind" | "indexStatus" | "workStatus">): GitFileStatusKind {
	if (file.kind === "conflict") return "conflict";
	if (file.kind === "untracked" || file.kind === "added") return "new";
	if (file.kind === "deleted") return "deleted";
	if (file.kind === "renamed") {
		const letter = file.indexStatus !== " " && file.indexStatus !== "." ? file.indexStatus : file.workStatus;
		return letter === "C" ? "copied" : "renamed";
	}
	return "modified";
}

/** 与 /api/git?diff= 的 mode 对应：未跟踪 → untracked；仅暂存 → staged；其余 → worktree。 */
export function diffModeOf(file: Pick<WorkbenchGitFile, "kind" | "indexStatus" | "workStatus">): GitDiffOpenTarget["mode"] {
	if (file.kind === "untracked") return "untracked";
	if (file.indexStatus !== " " && file.workStatus === " ") return "staged";
	return "worktree";
}

export interface GitDiffLabels {
	staged: string;
	worktree: string;
	untracked: string;
}

/** 构造传给 onOpenGitDiff 的目标（区分 staged / worktree / untracked 与重命名原路径）。 */
export function buildGitDiffTarget(file: WorkbenchGitFile, labels: GitDiffLabels): GitDiffOpenTarget {
	const mode = diffModeOf(file);
	return {
		path: file.path,
		mode,
		...(file.from ? { from: file.from } : {}),
		label: mode === "staged" ? labels.staged : mode === "untracked" ? labels.untracked : labels.worktree,
	};
}

/** 不可变的勾选集合操作：把 paths 按 checked 全部加入或移除。 */
export function togglePathSelection(current: ReadonlySet<string>, paths: readonly string[], checked: boolean): Set<string> {
	const next = new Set(current);
	if (checked) {
		for (const path of paths) next.add(path);
	} else {
		for (const path of paths) next.delete(path);
	}
	return next;
}

export function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	if (a.size !== b.size) return false;
	for (const item of a) if (!b.has(item)) return false;
	return true;
}

/**
 * 新文件列表到达时的勾选同步策略（安全优先）：
 * - 之前没有变更（首次加载 / 刚从干净状态出现新改动）→ 全选；
 * - 其余情况只保留仍存在且之前被勾选的文件，新出现的文件默认不勾选，避免隐式提交。
 */
export function mergeSelectionWithFiles(current: ReadonlySet<string>, files: readonly WorkbenchGitFile[], previousCount: number): Set<string> {
	const next = new Set<string>();
	if (previousCount === 0 && files.length > 0) {
		for (const file of files) next.add(file.path);
		return next;
	}
	const available = new Set(files.map((file) => file.path));
	for (const path of current) if (available.has(path)) next.add(path);
	return next;
}

function verbKeyOf(file: WorkbenchGitFile): "suggestVerbAdd" | "suggestVerbUpdate" | "suggestVerbDelete" | "suggestVerbRename" | "suggestVerbConflict" {
	const kind = statusKindOf(file);
	if (kind === "new") return "suggestVerbAdd";
	if (kind === "deleted") return "suggestVerbDelete";
	if (kind === "renamed" || kind === "copied") return "suggestVerbRename";
	if (kind === "conflict") return "suggestVerbConflict";
	return "suggestVerbUpdate";
}

/**
 * 本地（纯前端、无网络请求）根据已选文件生成提交说明：
 * - 单个文件：`<动作> <路径>`；
 * - 多个文件：标题「更新 N 个文件」+ 空行 + 每个文件一行 `- <动作> <路径>`。
 */
export function suggestCommitMessage(files: readonly WorkbenchGitFile[], t: GitWorkbenchTranslate): string {
	if (files.length === 0) return "";
	const ordered = [...files].sort((a, b) => compareText(a.path, b.path));
	if (ordered.length === 1) {
		const file = ordered[0]!;
		const target = file.from ? `${file.from} → ${file.path}` : file.path;
		return `${t(verbKeyOf(file))} ${target}`;
	}
	const subject = t("suggestMultiSubject", { n: ordered.length });
	const lines = ordered.map((file) => {
		const target = file.from ? `${file.from} → ${file.path}` : file.path;
		return `- ${t(verbKeyOf(file))} ${target}`;
	});
	return `${subject}\n\n${lines.join("\n")}`;
}
