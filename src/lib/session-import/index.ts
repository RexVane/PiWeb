/**
 * 导入会话的门面：扫描 → 选择 → 写入 pi 会话。
 *
 * 两条刻意的设计：
 *  1. **不从客户端拿路径**。前端只回传 `{source, externalId}`，服务端在导入时按来源重新扫描一次
 *     把 summary 解出来（扫描很便宜：SQLite 6~42ms，文件类只读文件头）。这样路径遍历之类的输入
 *     完全进不来，也不会因为前端缓存了过期数据而写错文件。
 *  2. **单来源失败不影响其他来源**。某个工具没装 / 库损坏时，那一组空着并带错误原因，其余照常。
 */
import path from "node:path";
import fs from "node:fs/promises";
import type { ExternalSessionSummary, ImportSource, ImportSourceModule } from "./types";
import { IMPORT_SOURCES } from "./types";
import { claudeSource } from "./claude";
import { codexSource } from "./codex";
import { grokSource } from "./grok";
import { dshSource } from "./dsh";
import { zcodeSource } from "./zcode";
import { opencodeSource } from "./opencode";
import { kimiSource } from "./kimi";
import { workbuddySource } from "./workbuddy";
import { antigravitySource, antigravityCliSource } from "./antigravity";
import { qwenSource } from "./qwen";
import { cursorSource } from "./cursor";
import { importedKey, listImportedSessions, writeImportedSession } from "./writer";
import { getArchivedSessions, unarchiveSession } from "../workspace-store";
import { readHead } from "./files";
import { INITIAL_SCAN_LIMIT } from "./limits";
import { withSettingsWriteLock, withExternalSettingsLock } from "../settings-write-lock";

export const IMPORT_SOURCE_MODULES: Record<ImportSource, ImportSourceModule> = {
	claude: claudeSource,
	codex: codexSource,
	grok: grokSource,
	zcode: zcodeSource,
	dsh: dshSource,
	opencode: opencodeSource,
	kimi: kimiSource,
	workbuddy: workbuddySource,
	antigravity: antigravitySource,
	"antigravity-cli": antigravityCliSource,
	qwen: qwenSource,
	cursor: cursorSource,
};

/** 单来源扫描超时：库被别的进程锁死时不让整个面板卡住 */
const SCAN_TIMEOUT_MS = 30_000;
/** 首次只加载最近的会话；界面可继续扩大扫描范围。 */
export const SCAN_LIMIT_PER_SOURCE = INITIAL_SCAN_LIMIT;
/** 单会话上限：超过就别导了，内存和解压都吃不消（dsh 解压后能膨胀到几百 MB） */
const MAX_SOURCE_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 50_000;

export interface SourceScanError {
	source: ImportSource;
	message: string;
}

export interface ScanReport {
	summaries: ExternalSessionSummary[];
	errors: SourceScanError[];
	/** 已导入过的键，界面禁止重复导入；其中已归档的键可选择恢复。 */
	imported: string[];
	/** 已导入但被归档的会话，再次选择时恢复原会话。 */
	archived: string[];
	/** 多读一条确认是否还有更早的会话，避免把加载上限误报成总数。 */
	hasMore: Partial<Record<ImportSource, boolean>>;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string, onTimeout?: () => void, signal?: AbortSignal): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); };
		const cancel = () => { finish(); reject(signal?.reason ?? new Error("扫描已取消")); };
		const timer = setTimeout(() => { finish(); onTimeout?.(); reject(new Error(message)); }, ms);
		if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
		promise.then(
			(value) => {
				finish();
				resolve(value);
			},
			(error) => {
				finish();
				reject(error);
			},
		);
	});
}

/** 扫描全部来源；返回的 summary 带 imported 标记，且已按时间倒序 */
export async function scanAllSources(agentDir: string, options: { sources?: ImportSource[]; limit?: number; signal?: AbortSignal } = {}): Promise<ScanReport> {
	options.signal?.throwIfAborted();
	const sources = options.sources ?? IMPORT_SOURCES;
	const limit = options.limit ?? SCAN_LIMIT_PER_SOURCE;
	const summaries: ExternalSessionSummary[] = [];
	const errors: SourceScanError[] = [];
	const hasMore: Partial<Record<ImportSource, boolean>> = {};
	const imported = await listImportedSessions(agentDir);
	const archivedPaths = new Set((await getArchivedSessions(agentDir)).map(pathKey));
	const archived = [...imported].filter(([, file]) => archivedPaths.has(pathKey(file))).map(([key]) => key);

	await Promise.all(sources.map(async (source) => {
		options.signal?.throwIfAborted();
		const module = IMPORT_SOURCE_MODULES[source];
		if (!module) return;
		try {
			const controller = new AbortController();
			const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
			const found = await withTimeout(module.scan({ limit: limit > 0 ? limit + 1 : 0, signal }), SCAN_TIMEOUT_MS, "扫描超时（30 秒）", () => controller.abort(), signal);
			hasMore[source] = limit > 0 && found.length > limit;
			summaries.push(...(limit > 0 ? found.slice(0, limit) : found));
		} catch (error) {
			options.signal?.throwIfAborted();
			errors.push({ source, message: error instanceof Error ? error.message : String(error) });
		}
	}));

	summaries.sort((left, right) => (right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0));
	return { summaries, errors, imported: [...imported.keys()], archived, hasMore };
}

export interface ImportSelection {
	source: ImportSource;
	externalId: string;
}

export interface ImportOutcome {
	source: ImportSource;
	externalId: string;
	title?: string;
	status: "imported" | "restored" | "skipped" | "failed";
	reason?: string;
	messageCount?: number;
	/** 导入到的 pi 会话文件（成功时） */
	path?: string;
	/** 导入到的工作区目录 */
	workspace?: string;
	skipped?: string[];
}

export interface ImportReport {
	imported: number;
	restored: number;
	skipped: number;
	failed: number;
	results: ImportOutcome[];
	/** 本次涉及到的目录（调用方据此注册工作区） */
	workspaces: string[];
}

export interface ImportOptions {
	signal?: AbortSignal;
	agentDir: string;
	now?: number;
	onProgress?: (done: number, total: number, outcome?: ImportOutcome) => void;
}

async function isDirectory(target: string | undefined): Promise<boolean> {
	if (!target || !path.isAbsolute(target)) return false;
	try {
		return (await fs.stat(target)).isDirectory();
	} catch {
		return false;
	}
}

function pathKey(value: string): string {
	const resolved = path.resolve(value);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** 源文件大小闸门：`file|id` 形式的 SQLite 位置没有单文件概念，直接放行（读的是库里的行） */
async function oversize(location: string): Promise<boolean> {
	if (location.includes("|")) return false;
	try {
		return (await fs.stat(location)).size > MAX_SOURCE_BYTES;
	} catch {
		return false;
	}
}

export async function importSessions(items: ImportSelection[], options: ImportOptions): Promise<ImportReport> {
	const lock = path.join(options.agentDir, "piweb-session-import");
	return withSettingsWriteLock(lock, () => { options.signal?.throwIfAborted(); return withExternalSettingsLock(lock, () => { options.signal?.throwIfAborted(); return importSessionsLocked(items, options); }); });
}

async function importSessionsLocked(items: ImportSelection[], options: ImportOptions): Promise<ImportReport> {
	const results: ImportOutcome[] = [];
	const imported = await listImportedSessions(options.agentDir);
	const archived = new Set((await getArchivedSessions(options.agentDir)).map(pathKey));
	const workspaces = new Set<string>();
	const scanned = new Map<ImportSource, Map<string, ExternalSessionSummary>>();
	const seen = new Set<string>();

	const resolveSummary = async (source: ImportSource, externalId: string): Promise<ExternalSessionSummary | undefined> => {
		let cache = scanned.get(source);
		if (!cache) {
			const module = IMPORT_SOURCE_MODULES[source];
			if (!module) return undefined;
			cache = new Map();
			// limit: 0 = 不限：这里要按 id 反查任意一条会话（面板只列最近的 15 条，
			// 但选择来自面板、且可能已经过几分钟，所以解析一定要能看到全部，不能跟着截断）
			const controller = new AbortController();
			const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
			for (const summary of await withTimeout(module.scan({ limit: 0, signal }), SCAN_TIMEOUT_MS, "源会话扫描超时", () => controller.abort(), signal)) cache.set(summary.externalId, summary);
			scanned.set(source, cache);
		}
		return cache.get(externalId);
	};

	let done = 0;
	for (const item of items) {
		options.signal?.throwIfAborted();
		const { source, externalId } = item;
		const outcome: ImportOutcome = { source, externalId, status: "failed" };
		try {
			const identity = importedKey(source, externalId);
			const existing = IMPORT_SOURCE_MODULES[source] && !seen.has(identity) ? imported.get(identity) : undefined;
			if (!IMPORT_SOURCE_MODULES[source]) {
				outcome.reason = "不支持的来源";
			} else if (seen.has(importedKey(source, externalId))) {
				outcome.status = "skipped";
				outcome.reason = "同一次导入里重复选择";
			} else if (existing) {
				const header = JSON.parse((await readHead(existing)).split("\n")[0]);
				if (header.type !== "session" || typeof header.cwd !== "string" || !path.isAbsolute(header.cwd)) throw new Error("既有会话的工作区信息无效");
				outcome.path = existing;
				outcome.workspace = header.cwd;
				workspaces.add(header.cwd);
				seen.add(identity);
				if (archived.has(pathKey(existing))) {
					// 恢复既有文件，保留导入后在 Pi 中追加的内容；不依赖源会话仍然存在。
					// 重新导入算一次活动：自动归档不会在保留期内把刚恢复的会话再次收走。
					await unarchiveSession(existing, options.agentDir);
					archived.delete(pathKey(existing));
					outcome.status = "restored";
				} else {
					outcome.status = "skipped";
					outcome.reason = "已经导入过";
				}
			} else {
				const summary = await resolveSummary(source, externalId);
				if (!summary) {
					outcome.reason = "源会话已不存在（可能被源工具删掉或移动）";
				} else if (await oversize(summary.location)) {
					outcome.reason = "源会话过大（超过 200MB），已跳过";
				} else {
					const session = await IMPORT_SOURCE_MODULES[source].read(summary);
					options.signal?.throwIfAborted();
					if (!session) {
						outcome.reason = "源会话读不出可导入的消息";
					} else if (session.entries.length > MAX_ENTRIES) {
						outcome.reason = `消息过多（${session.entries.length} 条），已跳过`;
					} else {
						// 只导回在本机仍存在的原项目目录；目录不存在或缺失时直接失败，不做工作区兜底
						const sourceProject = session.summary.projectPath;
						const target = (await isDirectory(sourceProject)) ? path.resolve(sourceProject as string) : undefined;
						if (!target) {
							outcome.reason = sourceProject ? `源项目目录不存在：${sourceProject}` : "源会话没有项目目录";
						} else {
							const written = await writeImportedSession(session, { cwd: target, agentDir: options.agentDir, now: options.now });
							outcome.status = "imported";
							outcome.path = written.path;
							imported.set(identity, written.path);
							outcome.messageCount = written.messageCount;
							outcome.workspace = target;
							outcome.title = session.summary.title;
							if (written.skipped.length) outcome.skipped = written.skipped;
							workspaces.add(target);
							seen.add(importedKey(source, externalId));
						}
					}
				}
			}
		} catch (error) {
			outcome.reason = error instanceof Error ? error.message : String(error);
		}
		results.push(outcome);
		done += 1;
		options.onProgress?.(done, items.length, outcome);
	}

	return {
		imported: results.filter((result) => result.status === "imported").length,
		restored: results.filter((result) => result.status === "restored").length,
		skipped: results.filter((result) => result.status === "skipped").length,
		failed: results.filter((result) => result.status === "failed").length,
		results,
		workspaces: [...workspaces],
	};
}
