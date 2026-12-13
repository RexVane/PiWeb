import type { WebMessage } from "@/lib/types";

export const OVERVIEW_SECTION_IDS = ["environment", "outputs"] as const;
export type OverviewSectionId = (typeof OVERVIEW_SECTION_IDS)[number];

/** 概述抽屉默认顺序：环境（工作区/后台任务）→ 产出（不含进度与上下文）。 */
export const DEFAULT_OVERVIEW_ORDER: readonly OverviewSectionId[] = ["environment", "outputs"];

function isOverviewSectionId(value: string): value is OverviewSectionId {
	return (OVERVIEW_SECTION_IDS as readonly string[]).includes(value);
}

/** 从持久化配置恢复区块顺序，自动过滤无效项并在默认位置补全缺失分区。 */
export function resolveOverviewOrder(saved: readonly string[]): OverviewSectionId[] {
	const known = saved.filter(isOverviewSectionId).filter((id, index, all) => all.indexOf(id) === index);
	return DEFAULT_OVERVIEW_ORDER.reduce<OverviewSectionId[]>((acc, id) => {
		if (acc.includes(id)) return acc;
		const at = DEFAULT_OVERVIEW_ORDER.indexOf(id);
		const next = DEFAULT_OVERVIEW_ORDER.slice(at + 1).find((candidate) => acc.includes(candidate));
		const pos = next ? acc.indexOf(next) : acc.length;
		return [...acc.slice(0, pos), id, ...acc.slice(pos)];
	}, known);
}

export function isDefaultOverviewOrder(order: readonly OverviewSectionId[]): boolean {
	return order.length === DEFAULT_OVERVIEW_ORDER.length && order.every((id, index) => id === DEFAULT_OVERVIEW_ORDER[index]);
}

/** 把区块 `id` 移动到 `target` 之前或之后，返回新的排序数组。 */
export function moveOverviewSection(
	order: readonly OverviewSectionId[],
	id: OverviewSectionId,
	target: OverviewSectionId,
	after: boolean,
): OverviewSectionId[] {
	if (id === target || !order.includes(id)) return [...order];
	const rest = order.filter((item) => item !== id);
	const targetIndex = rest.indexOf(target);
	if (targetIndex < 0) return [...order];
	const index = targetIndex + (after ? 1 : 0);
	return [...rest.slice(0, index), id, ...rest.slice(index)];
}

export interface OverviewToolSnapshot {
	name: string;
	args: unknown;
	state: "running" | "done";
	isError?: boolean;
	patch?: string;
	startedAt?: number;
	endedAt?: number;
	parentId?: string;
}

export interface OverviewGitFile {
	path: string;
	from?: string;
	indexStatus: string;
	workStatus: string;
	kind: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
}

export interface OverviewOutputItem {
	path: string;
	fileName: string;
	dirPath: string;
	from?: string;
	gitKind?: OverviewGitFile["kind"];
	diffMode?: "worktree" | "staged" | "untracked";
	counts?: { add: number; del: number };
	writtenInSession: boolean;
}

function normalizeSlashes(input: string): string {
	const slashed = input.replace(/\\/g, "/");
	if (/^\/\/[^/]/.test(slashed)) {
		return `//${slashed.slice(2).replace(/\/+/g, "/")}`;
	}
	return slashed.replace(/\/+/g, "/");
}

function isWindowsPath(value: string | null | undefined): boolean {
	if (!value) return false;
	const norm = normalizeSlashes(value.trim());
	return /^[A-Za-z]:\//.test(norm) || /^\/\/[^/]/.test(norm);
}

function stripLeadingDotSlash(input: string): string {
	if (input === "." || input === "./") return ".";
	const stripped = input.replace(/^(?:\.\/)+/, "");
	return stripped || ".";
}

function isAbsoluteLikePath(normPath: string): boolean {
	return normPath.startsWith("/") || /^[A-Za-z]:\//.test(normPath);
}

/** 把工作区内的绝对路径归一化为相对路径；工作区外路径保留原样。 */
export function stripWorkspacePrefix(filePath: string, cwd: string): string {
	const trimmed = filePath.trim();
	if (!trimmed) return "";
	let normPath = normalizeSlashes(trimmed);
	if (normPath.length > 1) normPath = normPath.replace(/\/+$/, "") || "/";
	if (!cwd.trim()) return stripLeadingDotSlash(normPath);
	const rawNormCwd = normalizeSlashes(cwd.trim());
	const normCwd = rawNormCwd === "/" ? "/" : rawNormCwd.replace(/\/+$/, "");
	if (!normCwd) return stripLeadingDotSlash(normPath);
	const isWindows = isWindowsPath(normCwd);
	if (isWindows) {
		normPath = normPath.replace(/^\/([A-Za-z])\//, (_, drive: string) => `${drive.toUpperCase()}:/`);
	}
	if (normPath === normCwd || (isWindows && normPath.toLowerCase() === normCwd.toLowerCase())) return ".";
	const prefix = normCwd === "/" ? "/" : `${normCwd}/`;
	if (normPath.startsWith(prefix)) return stripLeadingDotSlash(normPath.slice(prefix.length)) || ".";
	if (isWindows && normPath.toLowerCase().startsWith(prefix.toLowerCase())) {
		return stripLeadingDotSlash(normPath.slice(prefix.length)) || ".";
	}
	return stripLeadingDotSlash(normPath);
}

function relativizeToWorkspace(filePath: string, cwd: string, repoRoot?: string | null): string {
	const primary = stripWorkspacePrefix(filePath, cwd);
	if (repoRoot && repoRoot !== cwd && isAbsoluteLikePath(primary)) {
		const byRoot = stripWorkspacePrefix(filePath, repoRoot);
		if (!isAbsoluteLikePath(byRoot)) return byRoot;
	}
	return primary;
}

function countUnifiedPatchLines(patch: string): { add: number; del: number } | undefined {
	if (!patch) return undefined;
	let add = 0;
	let del = 0;
	let oldLeft = 0;
	let newLeft = 0;
	let hasHunkCounts = false;
	let inHunk = false;
	for (const line of patch.replace(/\r\n/g, "\n").split("\n")) {
		const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
		if (hunk) {
			oldLeft = hunk[2] === undefined ? 1 : Number(hunk[2]);
			newLeft = hunk[4] === undefined ? 1 : Number(hunk[4]);
			hasHunkCounts = true;
			inHunk = oldLeft > 0 || newLeft > 0;
			continue;
		}
		if (line.startsWith("@@ ")) {
			hasHunkCounts = false;
			inHunk = true;
			continue;
		}
		if (!inHunk) continue;
		if (hasHunkCounts) {
			if (line.startsWith("+") && newLeft > 0) { add++; newLeft--; }
			else if (line.startsWith("-") && oldLeft > 0) { del++; oldLeft--; }
			else if (line.startsWith(" ")) { oldLeft = Math.max(0, oldLeft - 1); newLeft = Math.max(0, newLeft - 1); }
			else if (line.startsWith("\\")) continue;
			if (oldLeft === 0 && newLeft === 0) inHunk = false;
		} else {
			if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff --git ")) {
				inHunk = false;
				continue;
			}
			if (line.startsWith("+")) add++;
			else if (line.startsWith("-")) del++;
		}
	}
	return add > 0 || del > 0 ? { add, del } : undefined;
}

function splitOutputPath(filePath: string): { fileName: string; dirPath: string } {
	const normalized = normalizeSlashes(filePath);
	const slash = normalized.lastIndexOf("/");
	if (slash < 0) return { fileName: normalized, dirPath: "" };
	if (slash === 0) return normalized.length > 1 ? { fileName: normalized.slice(1), dirPath: "/" } : { fileName: normalized, dirPath: "" };
	return { fileName: normalized.slice(slash + 1), dirPath: normalized.slice(0, slash) };
}

function diffModeForGitFile(entry: OverviewGitFile): "worktree" | "staged" | "untracked" {
	if (entry.kind === "untracked") return "untracked";
	if (entry.indexStatus !== " " && entry.workStatus === " ") return "staged";
	return "worktree";
}

function readToolPathArg(args: unknown): string | null {
	if (!args || typeof args !== "object") return null;
	const record = args as Record<string, unknown>;
	const raw = record.path ?? record.file_path ?? record.file;
	return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function normalizeLexicalRelative(rel: string): string | null {
	const parts: string[] = [];
	for (const part of normalizeSlashes(rel).split("/")) {
		if (!part || part === ".") continue;
		if (part === "..") {
			if (!parts.length) return null;
			parts.pop();
		} else {
			parts.push(part);
		}
	}
	return parts.join("/") || ".";
}

/** 合并当前 Git 工作区改动与本次会话 write/edit 工具写入的文件清单，去重后 Git 改动在前、会话产物在后。 */
export function deriveOverviewOutputs({
	gitFiles,
	messages,
	tools,
	cwd,
	repoRoot,
}: {
	gitFiles: OverviewGitFile[];
	messages: WebMessage[];
	tools: Record<string, OverviewToolSnapshot>;
	cwd: string;
	repoRoot?: string | null;
}): { items: OverviewOutputItem[]; totalAdd: number; totalDel: number } {
	const caseInsensitive = isWindowsPath(cwd) || isWindowsPath(repoRoot);
	const pathKey = (relPath: string) => (caseInsensitive ? relPath.toLowerCase() : relPath);
	const rawSubdir = cwd.trim() && repoRoot?.trim() ? stripWorkspacePrefix(cwd, repoRoot) : "";
	const cwdSubdir = rawSubdir && rawSubdir !== "." && !isAbsoluteLikePath(rawSubdir) ? rawSubdir : null;

	const resolveWrittenPaths = (rawPath: string): { gitRel: string; displayRel: string } => {
		if (!cwdSubdir) {
			const rel = relativizeToWorkspace(rawPath, cwd, repoRoot);
			return { gitRel: rel, displayRel: rel };
		}
		const byCwd = stripWorkspacePrefix(rawPath, cwd);
		if (!isAbsoluteLikePath(byCwd)) {
			const joined = byCwd === "." ? cwdSubdir : normalizeLexicalRelative(`${cwdSubdir}/${byCwd}`);
			const escapesCwd = byCwd === ".." || byCwd.startsWith("../");
			return {
				gitRel: joined ?? byCwd,
				displayRel: escapesCwd ? (joined ? normalizeSlashes(rawPath.trim()) : byCwd) : byCwd,
			};
		}
		const byRepo = stripWorkspacePrefix(rawPath, repoRoot!);
		if (!isAbsoluteLikePath(byRepo)) {
			return { gitRel: byRepo, displayRel: normalizeSlashes(rawPath.trim()) };
		}
		return { gitRel: byCwd, displayRel: byCwd };
	};

	const patchStatsByPath = new Map<string, { add: number; del: number }>();
	const writtenOrder: Array<{ gitRel: string; displayRel: string }> = [];
	const seenWritten = new Set<string>();

	const recordPatch = (relPath: string, patch?: string) => {
		const counts = patch ? countUnifiedPatchLines(patch) : undefined;
		if (!counts) return;
		const key = pathKey(relPath);
		const prev = patchStatsByPath.get(key) ?? { add: 0, del: 0 };
		patchStatsByPath.set(key, { add: prev.add + counts.add, del: prev.del + counts.del });
	};

	const resultsById = new Map<string, { patch?: string; isError?: boolean }>();
	const messageCallIds = new Set<string>();
	for (const msg of messages) {
		for (const part of msg.content ?? []) {
			if (part.type === "toolCall" && part.id) {
				messageCallIds.add(part.id);
			} else if (part.type === "toolResult" && part.toolCallId) {
				resultsById.set(part.toolCallId, { patch: part.patch, isError: part.isError });
			}
		}
	}

	for (const [id, live] of Object.entries(tools).reverse()) {
		if (messageCallIds.has(id)) continue;
		const toolName = live.name.toLowerCase();
		if (toolName !== "write" && toolName !== "edit") continue;
		const patch = live.patch ?? resultsById.get(id)?.patch;
		const isError = Boolean(live.isError || resultsById.get(id)?.isError);
		if (isError && !patch) continue;
		const rawPath = readToolPathArg(live.args);
		if (!rawPath) continue;
		const resolved = resolveWrittenPaths(rawPath);
		recordPatch(resolved.gitRel, patch);
		const key = pathKey(resolved.gitRel);
		if (!seenWritten.has(key)) {
			seenWritten.add(key);
			writtenOrder.push(resolved);
		}
	}

	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (!msg || msg.role !== "assistant") continue;
		const content = msg.content ?? [];
		for (let j = content.length - 1; j >= 0; j--) {
			const part = content[j];
			if (!part || part.type !== "toolCall") continue;
			const toolName = part.name.toLowerCase();
			if (toolName !== "write" && toolName !== "edit") continue;
			const live = tools[part.id];
			const result = resultsById.get(part.id);
			const patch = live?.patch ?? result?.patch;
			const isError = Boolean(live?.isError || result?.isError);
			if (isError && !patch) continue;
			const rawPath = readToolPathArg(live?.args) ?? readToolPathArg(part.arguments);
			if (!rawPath) continue;
			const resolved = resolveWrittenPaths(rawPath);
			recordPatch(resolved.gitRel, patch);
			const key = pathKey(resolved.gitRel);
			if (!seenWritten.has(key)) {
				seenWritten.add(key);
				writtenOrder.push(resolved);
			}
		}
	}

	const items: OverviewOutputItem[] = [];
	const includedKeys = new Set<string>();
	let totalAdd = 0;
	let totalDel = 0;

	for (const entry of gitFiles) {
		const relPath = stripLeadingDotSlash(normalizeSlashes(entry.path));
		const key = pathKey(relPath);
		if (includedKeys.has(key)) continue;
		includedKeys.add(key);
		const counts = patchStatsByPath.get(key);
		if (counts) {
			totalAdd += counts.add;
			totalDel += counts.del;
		}
		const { fileName, dirPath } = splitOutputPath(relPath);
		items.push({
			path: relPath,
			fileName,
			dirPath,
			from: entry.from,
			gitKind: entry.kind,
			diffMode: diffModeForGitFile(entry),
			counts,
			writtenInSession: seenWritten.has(key),
		});
	}

	for (const entry of writtenOrder) {
		const key = pathKey(entry.gitRel);
		if (includedKeys.has(key)) continue;
		includedKeys.add(key);
		const counts = patchStatsByPath.get(key);
		if (counts) {
			totalAdd += counts.add;
			totalDel += counts.del;
		}
		const { fileName, dirPath } = splitOutputPath(entry.displayRel);
		items.push({
			path: entry.displayRel,
			fileName,
			dirPath,
			counts,
			writtenInSession: true,
		});
	}

	return { items, totalAdd, totalDel };
}
