/**
 * 更换项目文件夹 / 归档项目 —— 纯后端逻辑（可单测）。
 *
 * 更换文件夹的原则（对齐 Kettu folder-change）：
 * - 磁盘上的项目文件夹不移动、不删除；
 * - 消息和提示词正文里写到的旧路径不改；
 * - 只原地改写每个归属会话 JSONL 首行 header 的 cwd 字段（以及工作区注册表里的路径与别名）；
 * - 只改首行：用临时文件写入新首行 + 原文件剩余字节原样追加，再原子替换；
 *   会话文件路径不变，所以 archivedSessions / pinnedSessions 按路径索引的列表完全不用改；
 * - 改写前把原文件备份到 ~/.pi/agent/backups/folder-change/<时间戳>/，任何文件改写失败立即回滚；
 * - 改写前释放内存里已加载的旧会话 runtime（非 streaming），下次打开自动用新的 header.cwd。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getAgentDir } from "./agent-paths";
import { resolveWorkspacePath } from "./path-security";
import { samePath } from "./path-boundary";
import { isNoWorkspaceDir } from "./no-workspace-server";
import { invalidateSessionListCache, listSessions } from "./session-reader";
import { getLoadedActiveStatus } from "./active-session-registry";
import { addWorkspace, archiveSession, getWorkspaceRegistry, hideWorkspaceForArchive, replaceWorkspacePath } from "./workspace-store";
import type {
	WorkspaceFolderChangeCheck,
	WorkspaceFolderChangeCounts,
	WorkspaceFolderChangeResult,
} from "./contracts/kettu-refresh";
import type { SessionSummary } from "./types";

export type FolderChangeRefusal = NonNullable<WorkspaceFolderChangeCheck["refusal"]>;

/** 检查不通过时抛出，携带拒绝原因（route 层转成 400 FOLDER_CHANGE_REFUSED） */
export class FolderChangeRefusedError extends Error {
	refusal: FolderChangeRefusal;
	constructor(refusal: FolderChangeRefusal) {
		super(describeFolderChangeRefusal(refusal));
		this.name = "FolderChangeRefusedError";
		this.refusal = refusal;
	}
}

/** 串行化更换文件夹 / 归档项目：检查、备份、改写与注册表迁移作为一个整体执行，避免并发交叉。 */
let folderTaskQueue: Promise<void> = Promise.resolve();
function serializeFolderTask<T>(task: () => Promise<T>): Promise<T> {
	const run = folderTaskQueue.then(task, task);
	folderTaskQueue = run.then(() => undefined, () => undefined);
	return run;
}

function normKey(value: string): string {
	const resolved = path.resolve(value);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 规范化比较键，去掉末尾分隔符（根目录除外） */
function trimmedKey(value: string): string {
	let key = normKey(value);
	while (key.length > 1 && (key.endsWith(path.sep) || key.endsWith("/"))) key = key.slice(0, -1);
	return key;
}

function aliasFor(aliases: Record<string, string>, dir: string): string {
	const target = normKey(dir);
	for (const [key, value] of Object.entries(aliases)) {
		if (normKey(key) === target && typeof value === "string" && value.trim()) return value.trim();
	}
	return "";
}

function displayNameOf(aliases: Record<string, string>, dir: string): string {
	return aliasFor(aliases, dir) || path.basename(path.resolve(dir)) || path.resolve(dir);
}

function emptyCounts(): WorkspaceFolderChangeCounts {
	return { sessions: 0, archivedSessions: 0, runningSessions: 0 };
}

/** 只属于该路径的会话（按 cwd 比较，容忍盘符大小写 / 分隔符差异） */
function sessionsBelongingTo(cwd: string, candidates: readonly (string | undefined)[]): boolean {
	return candidates.some((candidate) => Boolean(candidate) && samePath(cwd, candidate!));
}

function isRunningStatus(status: { streaming?: boolean } | undefined): boolean {
	return status?.streaming === true;
}

/** 给路由层 / 前端回退用的中文拒绝原因文案 */
export function describeFolderChangeRefusal(refusal: FolderChangeRefusal): string {
	switch (refusal.reason) {
		case "missing":
			return "这个文件夹不存在，或者不是文件夹。";
		case "same":
			return "这就是项目当前的文件夹。";
		case "inside":
			return "不能把项目换到它自己的子文件夹里。";
		case "contains":
			return "不能换成包含当前文件夹的上层文件夹。";
		case "project":
			return `这个文件夹已经是另一个项目「${refusal.conflictName || ""}」。`;
		case "not_project":
			return "这个文件夹不是已添加的项目。";
		case "session_running":
			return "还有会话正在运行，请先停止它们再更换文件夹。";
		default:
			return "不能换成这个文件夹。";
	}
}

/**
 * 检查能否把已注册工作区 from 更换到文件夹 to。
 * 不修改任何文件。
 */
export async function checkWorkspaceFolderChange(from: string, to: string): Promise<WorkspaceFolderChangeCheck> {
	const registry = await getWorkspaceRegistry();
	const fromRaw = typeof from === "string" ? from.trim() : "";
	const toRaw = typeof to === "string" ? to.trim() : "";
	const attemptedTo = toRaw ? path.resolve(toRaw) : "";
	const attemptedFrom = fromRaw ? path.resolve(fromRaw) : "";

	let fromResolved = "";
	if (fromRaw) {
		try {
			fromResolved = await resolveWorkspacePath(fromRaw);
		} catch {
			fromResolved = "";
		}
	}

	// 1. from 必须是已注册工作区
	const fromEntry = registry.workspaces.find((workspace) => (
		(fromResolved && samePath(workspace, fromResolved))
		|| (fromRaw && samePath(workspace, fromRaw))
	));
	if (!fromEntry) {
		return {
			from: fromResolved || attemptedFrom,
			to: attemptedTo,
			name: fromRaw ? displayNameOf(registry.aliases, fromResolved || fromRaw) : "",
			refusal: { reason: "not_project" },
			counts: emptyCounts(),
		};
	}
	const sourceDir = fromResolved || fromEntry;
	const name = displayNameOf(registry.aliases, fromEntry);

	// 先统计归属该项目的会话 / 归档 / 运行中数量
	const ownedSessions: SessionSummary[] = [];
	for (const session of await listSessions()) {
		if (session.cwd && sessionsBelongingTo(session.cwd, [fromEntry, sourceDir, fromRaw])) ownedSessions.push(session);
	}
	const archivedKeys = new Set(registry.archivedSessions.map(normKey));
	const active = getLoadedActiveStatus();
	const counts: WorkspaceFolderChangeCounts = {
		sessions: ownedSessions.length,
		archivedSessions: ownedSessions.filter((session) => archivedKeys.has(normKey(session.path))).length,
		runningSessions: ownedSessions.filter((session) => isRunningStatus(active[session.path]) || isRunningStatus(active[path.resolve(session.path)])).length,
	};
	const base = { from: sourceDir, to: attemptedTo, name, counts };

	// 2. to 必须是磁盘上真实存在的目录，且不是无项目 scratch 目录
	if (!toRaw) return { ...base, refusal: { reason: "missing" } };
	let toResolved = "";
	try {
		const resolved = await resolveWorkspacePath(toRaw);
		if (await isNoWorkspaceDir(resolved)) throw new Error("scratch dir");
		const real = await fs.realpath(resolved);
		const stat = await fs.stat(real);
		if (!stat.isDirectory()) throw new Error("not a directory");
		toResolved = real;
	} catch {
		return { ...base, refusal: { reason: "missing" } };
	}
	const check = { ...base, to: toResolved };

	// 3. 同路径 / 子目录 / 父目录
	const fromKey = trimmedKey(sourceDir);
	const toKey = trimmedKey(toResolved);
	if (fromKey === toKey) return { ...check, refusal: { reason: "same" } };
	if (toKey.startsWith(fromKey + path.sep)) return { ...check, refusal: { reason: "inside" } };
	if (fromKey.startsWith(toKey + path.sep)) return { ...check, refusal: { reason: "contains" } };

	// 4. to 已属于另一个已添加工作区
	const conflict = registry.workspaces.find((workspace) => !samePath(workspace, fromEntry) && !samePath(workspace, sourceDir) && samePath(workspace, toResolved));
	if (conflict) {
		return { ...check, refusal: { reason: "project", conflictName: displayNameOf(registry.aliases, conflict) } };
	}

	// 5. 运行中的会话不自动强杀
	if (counts.runningSessions > 0) {
		return { ...check, refusal: { reason: "session_running" } };
	}

	return { ...check, refusal: null };
}

const HEADER_MAX_BYTES = 1024 * 1024;

/** 只改写 JSONL 首行 header 的 cwd：按字节偏移切分，后续所有行字节保持不变。 */
export async function rewriteSessionHeaderCwd(filePath: string, newCwd: string): Promise<void> {
	const src = await fs.open(filePath, "r");
	let sourceSize = 0;
	let headerBytes = Buffer.alloc(0);
	let headerEnd = 0;
	let lineEnding = "\n";
	let hadNewline = false;
	try {
		sourceSize = (await src.stat()).size;
		const chunks: Buffer[] = [];
		let total = 0;
		let found = false;
		const chunk = Buffer.alloc(64 * 1024);
		while (!found) {
			const { bytesRead } = await src.read(chunk, 0, chunk.length, total);
			if (bytesRead <= 0) break;
			const slice = chunk.subarray(0, bytesRead);
			const nl = slice.indexOf(0x0a);
			if (nl >= 0) {
				chunks.push(Buffer.from(slice.subarray(0, nl)));
				total += nl;
				headerEnd = total + 1;
				hadNewline = true;
				found = true;
				break;
			}
			chunks.push(Buffer.from(slice));
			total += bytesRead;
			if (total > HEADER_MAX_BYTES) throw new Error("session header is too large");
		}
		if (!found) {
			headerEnd = total;
			if (total > HEADER_MAX_BYTES) throw new Error("session header is too large");
		}
		headerBytes = Buffer.concat(chunks, total);
	} finally {
		await src.close();
	}
	let headerText = headerBytes.toString("utf8");
	if (headerText.endsWith("\r")) {
		lineEnding = "\r\n";
		headerText = headerText.slice(0, -1);
	}
	if (!headerText.trim()) throw new Error("session header is empty");
	let header: Record<string, unknown>;
	try {
		header = JSON.parse(headerText) as Record<string, unknown>;
	} catch {
		throw new Error("invalid session header JSON");
	}
	if (!header || typeof header !== "object" || Array.isArray(header) || header.type !== "session") {
		throw new Error("not a session header");
	}
	const nextHeader = { ...header, cwd: newCwd };
	const nextHeaderBytes = Buffer.from(JSON.stringify(nextHeader) + lineEnding, "utf8");
	if (!hadNewline && headerBytes.toString("utf8") === JSON.stringify(nextHeader)) return;

	const tmpPath = `${filePath}.cwd-${randomUUID()}.tmp`;
	const srcRead = await fs.open(filePath, "r");
	const dst = await fs.open(tmpPath, "w");
	try {
		await dst.write(nextHeaderBytes, 0, nextHeaderBytes.length);
		let position = headerEnd;
		const buffer = Buffer.alloc(1024 * 1024);
		while (position < sourceSize) {
			const { bytesRead } = await srcRead.read(buffer, 0, Math.min(buffer.length, sourceSize - position), position);
			if (bytesRead <= 0) break;
			await dst.write(buffer, 0, bytesRead);
			position += bytesRead;
		}
		await dst.sync();
	} catch (error) {
		await srcRead.close().catch(() => undefined);
		await dst.close().catch(() => undefined);
		await fs.unlink(tmpPath).catch(() => undefined);
		throw error;
	}
	await srcRead.close().catch(() => undefined);
	await dst.close().catch(() => undefined);

	try {
		// rename 原子替换；Windows 上目标被短暂占用（EPERM/EACCES）时退回原样复制（备份已存在，可回滚）。
		try {
			await fs.rename(tmpPath, filePath);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (code === "EPERM" || code === "EACCES" || code === "EBUSY" || code === "EEXIST") {
				await fs.copyFile(tmpPath, filePath);
				await fs.unlink(tmpPath).catch(() => undefined);
			} else {
				throw error;
			}
		}
	} catch (error) {
		await fs.unlink(tmpPath).catch(() => undefined);
		throw error;
	}
}

const HIDDEN_ARCHIVED_PROJECTS_FILE = "piweb-archived-projects.json";

async function readHiddenProjects(): Promise<string[]> {
	try {
		const raw = JSON.parse(await fs.readFile(path.join(getAgentDir(), HIDDEN_ARCHIVED_PROJECTS_FILE), "utf8")) as unknown;
		return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
	} catch {
		return [];
	}
}

async function writeHiddenProjects(list: string[]): Promise<void> {
	const target = path.join(getAgentDir(), HIDDEN_ARCHIVED_PROJECTS_FILE);
	await fs.mkdir(path.dirname(target), { recursive: true });
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, JSON.stringify(list, null, 2), "utf8");
		await fs.rename(temporary, target);
	} finally {
		await fs.unlink(temporary).catch(() => undefined);
	}
}

async function rememberHiddenProject(dir: string): Promise<void> {
	const list = await readHiddenProjects();
	if (list.some((entry) => samePath(entry, dir))) return;
	await writeHiddenProjects([...list, dir]);
}

/** 读取会话 JSONL 首行 header 的 cwd（不做完整扫描） */
async function readHeaderCwd(filePath: string): Promise<string> {
	const handle = await fs.open(filePath, "r");
	try {
		const buffer = Buffer.alloc(64 * 1024);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
		if (bytesRead <= 0) return "";
		const slice = buffer.subarray(0, bytesRead);
		const newline = slice.indexOf(0x0a);
		const line = (newline >= 0 ? slice.subarray(0, newline) : slice).toString("utf8").replace(/\r$/, "");
		const parsed = JSON.parse(line) as { type?: unknown; cwd?: unknown };
		return parsed?.type === "session" && typeof parsed.cwd === "string" ? parsed.cwd : "";
	} catch {
		return "";
	} finally {
		await handle.close().catch(() => undefined);
	}
}

/**
 * 取消归档某个会话后调用：若其所属项目曾因「归档项目」被隐藏，则把项目重新加回侧栏。
 * 返回被恢复的项目路径；没有可恢复项目时返回 null。
 */
export async function restoreArchivedProjectForSession(sessionPath: string): Promise<string | null> {
	const hidden = await readHiddenProjects();
	if (hidden.length === 0) return null;
	const cwd = await readHeaderCwd(sessionPath);
	if (!cwd) return null;
	const match = hidden.find((entry) => samePath(entry, cwd));
	if (!match) return null;
	await writeHiddenProjects(hidden.filter((entry) => !samePath(entry, match)));
	// addWorkspace 会把路径从 removedWorkspaces 移除并重新加入 workspaces
	await addWorkspace(match);
	return match;
}

function timestampStamp(): string {
	return new Date().toISOString().replace(/[:.]/g, "-");
}

function uniqueBackupPath(dir: string, sessionPath: string, index: number): string {
	const base = path.basename(sessionPath) || "session.jsonl";
	return path.join(dir, `${String(index).padStart(4, "0")}-${base}`);
}

/**
 * 更换项目文件夹：备份并原地改写归属会话的 header.cwd，再迁移工作区注册表路径和别名。
 * 主线程里运行中会话已被 check 拦住；进入这里后再检查一次（防检查之后状态变化）。
 */
export function changeWorkspaceFolder(from: string, to: string): Promise<WorkspaceFolderChangeResult> {
	return serializeFolderTask(() => changeWorkspaceFolderUnlocked(from, to));
}

async function changeWorkspaceFolderUnlocked(from: string, to: string): Promise<WorkspaceFolderChangeResult> {
	const check = await checkWorkspaceFolderChange(from, to);
	if (check.refusal) throw new FolderChangeRefusedError(check.refusal);
	const fromResolved = check.from;
	const toResolved = check.to;

	const owned = (await listSessions()).filter((session) => (
		Boolean(session.cwd) && sessionsBelongingTo(session.cwd, [fromResolved, from])
	));
	// 检查之后、落盘之前再确认一次没有会话开始运行
	const liveStatus = getLoadedActiveStatus();
	if (owned.some((session) => isRunningStatus(liveStatus[session.path] ?? liveStatus[path.resolve(session.path)]))) {
		throw new FolderChangeRefusedError({ reason: "session_running" });
	}

	const backupDir = path.join(getAgentDir(), "backups", "folder-change", timestampStamp());
	await fs.mkdir(backupDir, { recursive: true });

	const backups: Array<{ file: string; backup: string }> = [];
	for (const [index, session] of owned.entries()) {
		const backup = uniqueBackupPath(backupDir, session.path, index);
		await fs.copyFile(session.path, backup);
		backups.push({ file: session.path, backup });
	}

	// 释放内存里仍以旧 cwd 加载的会话 runtime（不 streaming 的可安全回收）
	const active = getLoadedActiveStatus();
	const loaded = owned.filter((session) => Boolean(active[session.path]) || Boolean(active[path.resolve(session.path)]));
	if (loaded.length > 0) {
		const { disposeSessionPath } = await import("./agent-manager");
		for (const session of loaded) {
			await disposeSessionPath(session.path);
		}
	}

	const rewritten: string[] = [];
	try {
		for (const session of owned) {
			await rewriteSessionHeaderCwd(session.path, toResolved);
			rewritten.push(session.path);
			invalidateSessionListCache(session.path);
		}
	} catch (error) {
		// 回滚已改写的文件（从备份恢复原字节）
		for (const file of rewritten) {
			const entry = backups.find((item) => item.file === file);
			if (entry) await fs.copyFile(entry.backup, file).catch(() => undefined);
			invalidateSessionListCache(file);
		}
		invalidateSessionListCache();
		throw error;
	}

	let replaced: Awaited<ReturnType<typeof replaceWorkspacePath>>;
	try {
		replaced = await replaceWorkspacePath(fromResolved, toResolved);
	} catch (error) {
		// 注册表写入失败：把已改写的会话文件全部从备份恢复，保持磁盘与注册表一致
		for (const file of rewritten) {
			const entry = backups.find((item) => item.file === file);
			if (entry) await fs.copyFile(entry.backup, file).catch(() => undefined);
			invalidateSessionListCache(file);
		}
		invalidateSessionListCache();
		throw error;
	}
	invalidateSessionListCache();
	const registry = await getWorkspaceRegistry();
	return {
		from: fromResolved,
		to: toResolved,
		movedSessions: rewritten.length,
		skippedSessions: 0,
		backupDir,
		workspaces: replaced.workspaces,
		aliases: replaced.aliases,
		archivedSessions: registry.archivedSessions,
	};
}

export interface ArchiveWorkspaceProjectResult {
	archivedSessions: string[];
	archivedAt: Record<string, number>;
	archivedPaths: string[];
	archivedCount: number;
	stoppedSessions: number;
	workspaces: string[];
	removedWorkspaces: string[];
	aliases: Record<string, string>;
}

/**
 * 归档项目：把归属该项目的未归档会话全部归档（运行中的先 dispose 停止），
 * 然后只把项目从侧栏已添加列表隐藏（不写 removedWorkspaces，取消归档后项目自动回到侧栏）。
 * 磁盘上的文件夹与文件保持不动。
 */
export function archiveWorkspaceProject(dir: string): Promise<ArchiveWorkspaceProjectResult> {
	return serializeFolderTask(() => archiveWorkspaceProjectUnlocked(dir));
}

async function archiveWorkspaceProjectUnlocked(dir: string): Promise<ArchiveWorkspaceProjectResult> {
	if (typeof dir !== "string" || !dir.trim()) throw new Error("missing workspace path");
	const registry = await getWorkspaceRegistry();
	let resolved = path.resolve(dir.trim());
	try {
		resolved = await resolveWorkspacePath(dir.trim());
	} catch {
		// 目录已不存在也允许归档其会话记录
	}
	const archivedKeys = new Set(registry.archivedSessions.map(normKey));
	const owned = (await listSessions()).filter((session) => (
		Boolean(session.cwd) && sessionsBelongingTo(session.cwd, [resolved, dir.trim()])
	));
	const toArchive = owned.filter((session) => !archivedKeys.has(normKey(session.path)));

	let stopped = 0;
	if (toArchive.length > 0) {
		const active = getLoadedActiveStatus();
		let disposeSessionPath: ((sessionPath: string) => Promise<void>) | null = null;
		for (const session of toArchive) {
			const status = active[session.path] ?? active[path.resolve(session.path)];
			if (isRunningStatus(status)) stopped += 1;
			if (status) {
				if (!disposeSessionPath) {
					({ disposeSessionPath } = await import("./agent-manager"));
				}
				await disposeSessionPath(session.path);
			}
			await archiveSession(session.path);
		}
	}

	const hiddenDir = resolved !== path.resolve(dir.trim()) ? resolved : dir.trim();
	const hidden = await hideWorkspaceForArchive(hiddenDir);
	await rememberHiddenProject(hiddenDir);
	invalidateSessionListCache();
	const finalRegistry = await getWorkspaceRegistry();
	return {
		archivedSessions: finalRegistry.archivedSessions,
		archivedAt: finalRegistry.archivedAt,
		archivedPaths: toArchive.map((session) => path.resolve(session.path)),
		archivedCount: toArchive.length,
		stoppedSessions: stopped,
		workspaces: hidden.workspaces,
		removedWorkspaces: hidden.removedWorkspaces,
		aliases: hidden.aliases,
	};
}
