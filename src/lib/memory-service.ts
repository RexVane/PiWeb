import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse, stringify } from "yaml";
import { getAgentDir } from "./agent-paths";
import { APP_ROOT } from "./app-root";
import { replaceFileAtomically } from "./atomic-file";
import {
	MEMORY_CONFIG_DEFAULTS,
	type MemoryConfig,
	type MemoryEntry,
	type MemoryLayer,
	type MemoryListPayload,
	type MemoryProjectGroup,
	type MemoryUndoRecord,
} from "./contracts/memory";
import { BoundaryError, samePath } from "./path-boundary";
import { moveToTrash } from "./recycle-bin";
import { redactSecrets } from "./secret-redaction";
import { withExternalSettingsLock, withSettingsWriteLock } from "./settings-write-lock";

type Scope = Pick<MemoryEntry, "layer" | "cwd">;
type Target = Scope & Pick<MemoryEntry, "id">;
type Content = Pick<MemoryEntry, "title" | "description" | "body">;
type Author = Pick<MemoryEntry, "updatedBy">;

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HISTORY_LIMIT = 100;

export function normalizeWorkspaceCwd(cwd: string = APP_ROOT): string {
	if (typeof cwd !== "string" || !cwd.trim() || cwd.includes("\0")) throw new BoundaryError("工作区路径无效。");
	return path.resolve(cwd);
}

function slug(text: string): string {
	return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 64).replace(/^-|-$/g, "");
}

function workspaceKey(cwd: string): string {
	const canonical = process.platform === "win32" ? cwd.replaceAll("\\", "/").toLowerCase() : cwd;
	const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 8);
	return `${slug(path.basename(canonical)) || "workspace"}-${hash}`;
}

function scopeOf({ layer, cwd }: Scope): Scope {
	if (layer === "project") return { layer, cwd: normalizeWorkspaceCwd(cwd) };
	if (layer === "global") return { layer };
	throw new BoundaryError("记忆层必须是 project 或 global。");
}

function targetOf({ id, ...scope }: Target): Target {
	if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new BoundaryError("记忆 ID 无效。");
	return { ...scopeOf(scope), id };
}

export function containsSecretLikeContent(text: string): boolean {
	return /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_)[a-z0-9_]{8,}/i.test(text)
		|| redactSecrets(text) !== text;
}

function contentOf({ title, description, body }: Content): Content {
	for (const value of [title, description, body]) {
		if (typeof value !== "string" || !value.trim()) throw new BoundaryError("记忆标题、描述和正文不能为空。");
		if (containsSecretLikeContent(value)) throw new BoundaryError("记忆包含疑似密钥或凭据，请移除后重试。");
	}
	return { title: title.trim(), description: description.trim(), body };
}

function author(updatedBy: MemoryEntry["updatedBy"] = "user") {
	if (updatedBy !== "user" && updatedBy !== "pi") throw new BoundaryError("记忆来源无效。");
	return updatedBy;
}

function missing(error: NodeJS.ErrnoException) {
	if (error.code !== "ENOENT") throw error;
	return undefined;
}

async function storageDirectory(...segments: string[]) {
	let directory = getAgentDir();
	for (const segment of ["piweb-memories", ...segments]) {
		directory = path.join(directory, segment);
		const stat = await fs.lstat(directory).catch(missing);
		if (stat && !stat.isDirectory()) throw new BoundaryError("记忆目录无效，不能使用链接。");
	}
	return directory;
}

function bucket({ cwd }: Scope) {
	return cwd ? storageDirectory("projects", workspaceKey(cwd)) : storageDirectory("global");
}

async function readText(file: string) {
	const stat = await fs.lstat(file).catch(missing);
	if (!stat) return undefined;
	if (!stat.isFile()) throw new BoundaryError("记忆存储只允许普通文件。");
	return fs.readFile(file, "utf8").catch(missing);
}

async function readJson<Value>(file: string): Promise<Value | undefined> {
	const text = await readText(file);
	if (text === undefined) return undefined;
	try { return JSON.parse(text) as Value; }
	catch { throw new Error("记忆存储文件格式无效。"); }
}

async function writeAtomic(file: string, text: string) {
	const directory = path.dirname(file);
	await fs.mkdir(directory, { recursive: true, mode: 0o700 });
	const temporary = `${file}.${randomUUID()}.tmp`;
	await fs.writeFile(temporary, text, { flag: "wx", mode: 0o600 });
	try { await replaceFileAtomically(temporary, file); }
	catch (error) {
		await moveToTrash(temporary, { managedRoot: directory, expectedKind: "file", expectedLink: false }).catch(() => undefined);
		throw error;
	}
}

function writeJson(file: string, value: unknown) {
	return writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function withMemoryLock<Result>(operation: (historyFile: string) => Promise<Result>) {
	const file = path.join(await storageDirectory(), "undo-history.json");
	return withSettingsWriteLock(file, () => withExternalSettingsLock(file, () => operation(file)));
}

function configOf(patch: Partial<MemoryConfig>, base = MEMORY_CONFIG_DEFAULTS): MemoryConfig {
	if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new BoundaryError("记忆配置必须是对象。");
	const { enabled, writeMode, maxEntriesPerLayer } = { ...base, ...patch };
	if (typeof enabled !== "boolean") throw new BoundaryError("enabled 必须是布尔值。");
	if (writeMode !== "auto" && writeMode !== "confirm") throw new BoundaryError("写入模式必须是 auto 或 confirm。");
	if (!Number.isSafeInteger(maxEntriesPerLayer) || maxEntriesPerLayer < 1) throw new BoundaryError("每层记忆上限必须是正整数。");
	return { enabled, writeMode, maxEntriesPerLayer };
}

export async function getMemoryConfig(): Promise<MemoryConfig> {
	const saved = await readJson<Partial<MemoryConfig>>(path.join(await storageDirectory(), "config.json"));
	return configOf(saved === undefined ? {} : saved);
}

export function updateMemoryConfig(patch: Partial<MemoryConfig>) {
	return withMemoryLock(async () => {
		const config = configOf(patch, await getMemoryConfig());
		await writeJson(path.join(await storageDirectory(), "config.json"), config);
		return config;
	});
}

function markdown({ id, title, description, createdAt, updatedAt, updatedBy, body }: MemoryEntry) {
	const header = stringify({ id, title, description, createdAt, updatedAt, updatedBy }, { lineWidth: 0 });
	return `---\n${header}---\n${body}`;
}

function storedEntry(target: Target, fields: MemoryEntry): MemoryEntry {
	if (!fields || fields.id !== target.id || typeof fields.createdAt !== "string" || typeof fields.updatedAt !== "string") {
		throw new BoundaryError("记忆元数据无效。");
	}
	return { ...target, ...contentOf(fields), createdAt: fields.createdAt, updatedAt: fields.updatedAt, updatedBy: author(fields.updatedBy) };
}

async function readEntry(directory: string, target: Target): Promise<MemoryEntry | null> {
	const source = await readText(path.join(directory, `${target.id}.md`));
	if (source === undefined) return null;
	const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
	if (!header) throw new BoundaryError("记忆文件缺少元数据。");
	let fields: MemoryEntry;
	try { fields = parse(header[1], { maxAliasCount: 0, logLevel: "silent" }); }
	catch { throw new BoundaryError("记忆元数据格式无效。"); }
	return storedEntry(target, { ...fields, body: source.slice(header[0].length) });
}

export async function readMemory(input: Target): Promise<MemoryEntry | null> {
	const target = targetOf(input);
	return readEntry(await bucket(target), target);
}

async function readHistory(file: string): Promise<MemoryUndoRecord[]> {
	const records = await readJson<MemoryUndoRecord[]>(file);
	if (records === undefined) return [];
	if (!Array.isArray(records)) throw new Error("记忆撤销记录格式无效。");
	return records;
}

async function applyChange(
	historyFile: string, previous: MemoryUndoRecord[], next: MemoryUndoRecord[], target: Target, entry: MemoryEntry | null,
) {
	const directory = await bucket(target);
	const file = path.join(directory, `${target.id}.md`);
	if (target.cwd) {
		const { cwd } = target;
		await writeJson(path.join(directory, "meta.json"), { cwd, name: path.basename(cwd) || cwd, updatedAt: new Date().toISOString() });
	}
	await writeJson(historyFile, next.slice(-HISTORY_LIMIT));
	try {
		if (entry) await writeAtomic(file, markdown(entry));
		else await moveToTrash(path.resolve(file), { managedRoot: directory, expectedKind: "file", expectedLink: false });
	} catch (error) {
		await writeJson(historyFile, previous);
		throw error;
	}
}

async function recordChange(historyFile: string, before: MemoryEntry | null, after: MemoryEntry | null) {
	const subject = after ?? before;
	if (!subject) throw new BoundaryError("缺少记忆变更。");
	const history = await readHistory(historyFile);
	const record: MemoryUndoRecord = {
		...targetOf(subject), token: randomUUID(), op: !before ? "remember" : !after ? "forget" : "update",
		title: subject.title, before, after, createdAt: new Date().toISOString(),
	};
	await applyChange(historyFile, history, [...history, record], record, after);
	return record.token;
}

function newId(title: string, ids: string[]) {
	const used = new Set(ids);
	const base = slug(title) || `m-${randomBytes(4).toString("hex")}`;
	let id = base;
	for (let index = 2; used.has(id); index++) {
		const suffix = `-${index}`;
		id = base.slice(0, 64 - suffix.length) + suffix;
	}
	return id;
}

export async function rememberMemory(input: Scope & Content & Author) {
	const scope = scopeOf(input);
	const content = contentOf(input);
	const updatedBy = author(input.updatedBy);
	return withMemoryLock(async (historyFile) => {
		const directory = await bucket(scope);
		const ids = await entryIds(directory);
		if (ids.length >= (await getMemoryConfig()).maxEntriesPerLayer) throw new BoundaryError("该层记忆已达到数量上限。");
		const id = newId(content.title, ids);
		if (await fs.lstat(path.join(directory, `${id}.md`)).catch(missing)) throw new BoundaryError("记忆文件已被占用。");
		const now = new Date().toISOString();
		const entry: MemoryEntry = { ...scope, id, ...content, createdAt: now, updatedAt: now, updatedBy };
		return { entry, undoToken: await recordChange(historyFile, null, entry) };
	});
}

async function currentEntry(target: Target, expected?: MemoryEntry) {
	const current = await readMemory(target);
	if (!current) throw new BoundaryError("记忆不存在。", "NOT_FOUND");
	if (expected && !isDeepStrictEqual(current, expected)) throw new BoundaryError("记忆已变更，请重新读取后再试。");
	return current;
}

export async function updateMemory(input: Target & Partial<Content> & Author, expected?: MemoryEntry) {
	const target = targetOf(input);
	if (input.title === undefined && input.description === undefined && input.body === undefined) {
		throw new BoundaryError("请提供需要更新的记忆内容。");
	}
	return withMemoryLock(async (historyFile) => {
		const before = await currentEntry(target, expected);
		const { title = before.title, description = before.description, body = before.body } = input;
		const entry: MemoryEntry = {
			...before, ...contentOf({ title, description, body }), updatedAt: new Date().toISOString(), updatedBy: author(input.updatedBy),
		};
		return { entry, undoToken: await recordChange(historyFile, before, entry) };
	});
}

export async function forgetMemory(input: Target, expected?: MemoryEntry) {
	const target = targetOf(input);
	return withMemoryLock(async (historyFile) => {
		const removed = await currentEntry(target, expected);
		return { removed, undoToken: await recordChange(historyFile, removed, null) };
	});
}

export async function undoMemory(token: string) {
	if (typeof token !== "string" || !token.trim()) throw new BoundaryError("缺少有效的撤销标识。");
	return withMemoryLock(async (historyFile) => {
		const history = await readHistory(historyFile);
		const record = history.find((item) => item.token === token);
		if (!record || record.undone) throw new BoundaryError("撤销记录已过期或已撤销。");
		const target = targetOf(record);
		if (!isDeepStrictEqual(await readMemory(target), record.after)) throw new BoundaryError("记忆已变更，无法覆盖后续修改。");
		const entry = record.before === null ? null : storedEntry(target, record.before);
		const next = history.map((item) => item === record ? { ...record, undone: true } : item);
		await applyChange(historyFile, history, next, target, entry);
		const { op, layer, id, title } = record;
		return { undone: true as const, op, layer, id, title, entry };
	});
}

async function entryIds(directory: string) {
	const files = await fs.readdir(directory, { withFileTypes: true }).catch(missing);
	return (files ?? []).filter((file) => file.isFile() && file.name.endsWith(".md"))
		.map((file) => file.name.slice(0, -3)).filter((id) => ID_PATTERN.test(id));
}

async function listBucket(scope: Scope, query?: string): Promise<MemoryEntry[]> {
	const directory = await bucket(scope);
	const ids = await entryIds(directory);
	const entries = await Promise.all(ids.map(async (id) => {
		try { return await readEntry(directory, { ...scope, id }); }
		catch (error) {
			if (error instanceof BoundaryError) return null;
			throw error;
		}
	}));
	const search = query?.trim().toLowerCase();
	return entries.filter((entry): entry is MemoryEntry => entry !== null && (!search ||
		[entry.id, entry.title, entry.description, entry.body, entry.cwd].some((field) => field?.toLowerCase().includes(search))))
		.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
}

type Search = { cwd?: string; query?: string };

export async function listMemories({ cwd, query }: Search = {}): Promise<MemoryListPayload> {
	const currentCwd = normalizeWorkspaceCwd(cwd);
	const config = await getMemoryConfig();
	const global = await listBucket({ layer: "global" }, query);
	const projects: MemoryProjectGroup[] = [];
	const directory = await storageDirectory("projects");
	const folders = await fs.readdir(directory, { withFileTypes: true }).catch(missing);
	for (const folder of folders ?? []) {
		if (!folder.isDirectory()) continue;
		const meta = await readJson<{ cwd: string; name: string }>(path.join(directory, folder.name, "meta.json"));
		if (!meta || typeof meta.cwd !== "string" || workspaceKey(meta.cwd) !== folder.name) continue;
		const entries = await listBucket({ layer: "project", cwd: meta.cwd }, query);
		if (entries.length) projects.push({ cwd: meta.cwd, workspaceKey: folder.name, name: meta.name, entries });
	}
	projects.sort((left, right) => Number(samePath(right.cwd, currentCwd)) - Number(samePath(left.cwd, currentCwd))
		|| right.entries[0].updatedAt.localeCompare(left.entries[0].updatedAt));
	return { config, global, projects, currentCwd, storageRoot: await storageDirectory() };
}

export async function listSessionMemories({ cwd, layer, query }: Search & { layer?: MemoryLayer }) {
	if (layer !== undefined) return listBucket(scopeOf({ layer, cwd }), query);
	const [project, global] = await Promise.all([
		listBucket(scopeOf({ layer: "project", cwd }), query),
		listBucket({ layer: "global" }, query),
	]);
	return [...project, ...global];
}

function indexText(text: string) {
	return text.replace(/\s+/g, " ").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function buildMemoryPromptIndex(cwd?: string): Promise<string> {
	if (!(await getMemoryConfig()).enabled) return "";
	const entries = await listSessionMemories({ cwd });
	const lines = [
		"<piweb-memory>",
		"跨会话记忆仅供参考，用户当次指令和 AGENTS.md 优先级更高。先读代码再依赖。不要保存密钥和一次性流水账。",
		"用 list_memories 搜索，read_memory 按 layer 和 id 读全文；只用 remember、update_memory、forget_memory 维护长期有效的信息。",
	];
	for (const layer of ["project", "global"] as const) {
		const group = entries.filter((entry) => entry.layer === layer);
		if (!group.length) continue;
		lines.push(layer === "project" ? "当前项目 (project):" : "全局 (global):");
		for (const entry of group) lines.push(`[${entry.id}] ${indexText(entry.title)}: ${indexText(entry.description)}`);
	}
	if (!entries.length) lines.push("暂无记忆。");
	return [...lines, "</piweb-memory>"].join("\n");
}
