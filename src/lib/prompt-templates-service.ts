/**
 * Manage user-owned prompt templates through Pi's public resource resolver.
 * Disabled templates remain discoverable. Toggles change the official prompts /
 * packages filters, never Markdown contents or a PiWeb-only enabled flag.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseFrontmatter, type ResolvedResource } from "@earendil-works/pi-coding-agent";
import { getAgentDir, getPackageManager, getSettingsManager, reloadAllLoaders, resolveProjectTrust } from "./pi";
import { reloadSessionsForCwd } from "./agent-manager";
import { replaceFileAtomically } from "./atomic-file";
import { BoundaryError, isPathInside, samePath } from "./path-boundary";
import { resolveDiscoveredPath } from "./path-security";
import { invalidateJsonFile } from "./agent-config";
import { mutateJsoncSettingsFileSync, readJsoncSettingsObjectSync } from "./jsonc-settings-storage";
import { flushSettingsOrThrow, withSettingsWriteLock } from "./settings-write-lock";
import { readFileBounded } from "./read-file-bounded";
import { moveToTrash } from "./recycle-bin";
import { validatePromptTemplateName } from "./prompt-template-markdown";
import type { PromptTemplateView } from "./prompt-template-view";

export const MAX_PROMPT_TEMPLATE_BYTES = 1024 * 1024;
export const MAX_PROMPT_TEMPLATE_IMPORT_COUNT = 50;
export const MAX_PROMPT_TEMPLATE_IMPORT_TOTAL_BYTES = 10 * 1024 * 1024;
const REFRESH_WARNING = "提示词模板更改已保存，资源刷新失败，请重载会话。";

export class PromptTemplateConflictError extends BoundaryError {
	readonly conflicts?: string[];
	constructor(message: string, code: "TEMPLATE_EXISTS" | "TEMPLATE_CHANGED", conflicts?: string[]) {
		super(message, code);
		this.name = "PromptTemplateConflictError";
		this.conflicts = conflicts;
	}
}

export function isProjectPromptScopeTrusted(cwd: string): boolean {
	return resolveProjectTrust(cwd).trusted;
}

async function resolveTemplates(cwd: string): Promise<ResolvedResource[]> {
	const manager = getSettingsManager(cwd);
	await flushSettingsOrThrow(manager);
	await manager.reload();
	await flushSettingsOrThrow(manager);
	manager.setProjectTrusted(resolveProjectTrust(cwd).trusted);
	// Catalog reads must not install packages or execute extension factories.
	return (await getPackageManager(cwd).resolve(async () => "skip")).prompts;
}

function findResource(resources: ResolvedResource[], filePath: string): ResolvedResource | undefined {
	return resources.find((resource) => samePath(resource.path, filePath));
}

async function authorizedResource(filePath: string, cwd: string): Promise<ResolvedResource> {
	if (typeof filePath !== "string" || !path.isAbsolute(filePath) || filePath.length > 4096 || path.extname(filePath) !== ".md") {
		throw new BoundaryError("Invalid prompt template path.");
	}
	const resources = await resolveTemplates(cwd);
	// Check spelling first to preserve the original link / declaration when removing.
	const declared = findResource(resources, filePath);
	if (declared) return declared;
	const canonical = await resolveDiscoveredPath(filePath, resources.map((resource) => resource.path));
	for (const resource of resources) {
		if (await fs.realpath(resource.path).then((value) => samePath(value, canonical), () => false)) return resource;
	}
	throw new BoundaryError("Prompt template is no longer configured; refresh the list.");
}

function sourceLabel(resource: ResolvedResource, cwd: string): string {
	if (resource.metadata.origin === "package") return resource.metadata.source.replace(/^npm:/, "");
	const directory = resource.metadata.baseDir || path.dirname(resource.path);
	for (const [root, label] of [[cwd, "."], [os.homedir(), "~"]]) {
		if (isPathInside(root, directory)) {
			const relative = path.relative(root, directory).replace(/\\/g, "/");
			return relative ? `${label}/${relative}` : label;
		}
	}
	return directory;
}

interface RemovalPlan {
	removed: string;
	link: boolean;
	managedRoot: string;
	expectedCanonical?: string;
}

interface RemovalContext {
	canonicalCacheRoots: string[];
	roots: string[];
	projectPiDir: string;
}

async function createRemovalContext(cwd: string): Promise<RemovalContext> {
	const agentDir = getAgentDir();
	const cacheRoots = [path.join(agentDir, "npm"), path.join(agentDir, "git"), path.join(cwd, ".pi", "npm"), path.join(cwd, ".pi", "git")];
	const canonicalCacheRoots = await Promise.all(
		cacheRoots.map((cache) => fs.realpath(cache).catch(() => path.resolve(cache))),
	);
	return {
		canonicalCacheRoots,
		roots: [path.join(agentDir, "prompts"), path.join(cwd, ".pi", "prompts")],
		projectPiDir: path.join(cwd, ".pi"),
	};
}

/** Only remove a single Markdown entry in a personal/project prompt directory. */
async function removalPlan(resource: ResolvedResource, cwd: string, context?: RemovalContext): Promise<RemovalPlan> {
	if (resource.metadata.origin === "package" || resource.metadata.scope === "temporary") {
		throw new BoundaryError("Package or temporary templates cannot be deleted here; disable them instead.");
	}
	const resolvedContext = context ?? await createRemovalContext(cwd);
	const target = await fs.realpath(resource.path);
	for (const canonical of resolvedContext.canonicalCacheRoots) {
		if (isPathInside(canonical, target)) throw new BoundaryError("Package-managed templates must be disabled, not deleted.");
	}
	const targetKey = target.replace(/\\/g, "/");
	if ((process.platform === "win32" ? targetKey.toLowerCase() : targetKey).includes("/node_modules/")) {
		throw new BoundaryError("Package-managed templates must be disabled, not deleted.");
	}

	for (const rawRoot of resolvedContext.roots) {
		if (!isPathInside(rawRoot, resource.path) || samePath(rawRoot, resource.path)) continue;
		const declaredParent = path.dirname(rawRoot);
		if (samePath(declaredParent, resolvedContext.projectPiDir) && (await fs.lstat(declaredParent)).isSymbolicLink()) {
			throw new BoundaryError("Project .pi directory must not be a link for template removal.");
		}
		const rootParent = await fs.realpath(declaredParent);
		const root = path.join(rootParent, path.basename(rawRoot));
		// Never follow a prompt-directory alias into another user's source tree.
		if ((await fs.lstat(root)).isSymbolicLink()) continue;
		const relative = path.relative(rawRoot, resource.path);
		let parent = root;
		for (const segment of path.dirname(relative).split(path.sep).filter((value) => value !== ".")) {
			parent = path.join(parent, segment);
			if ((await fs.lstat(parent)).isSymbolicLink()) throw new BoundaryError("Remove linked template directories from their original source.");
		}
		const physicalParent = await fs.realpath(parent);
		if (!isPathInside(root, physicalParent)) throw new BoundaryError("Template removal path changed; original files were retained.");
		const removed = path.join(physicalParent, path.basename(relative));
		const stat = await fs.lstat(removed);
		if (!stat.isSymbolicLink() && (!stat.isFile() || !samePath(await fs.realpath(removed), removed))) {
			throw new BoundaryError("Template removal path changed; original files were retained.");
		}
		return { removed, link: stat.isSymbolicLink(), managedRoot: root, ...(stat.isSymbolicLink() ? {} : { expectedCanonical: removed }) };
	}
	throw new BoundaryError("External templates must be removed from their original source; disable them here instead.");
}

export async function listPromptTemplates(cwd: string): Promise<PromptTemplateView[]> {
	const [resources, removalContext] = await Promise.all([resolveTemplates(cwd), createRemovalContext(cwd)]);
	const templates = await Promise.all(resources.map(async (resource): Promise<PromptTemplateView> => {
		let description = "";
		let argumentHint: string | undefined;
		let readError = false;
		const [contentResult, removal] = await Promise.all([
			readFileBounded(resource.path, MAX_PROMPT_TEMPLATE_BYTES).then((buf) => buf.toString("utf8"), () => null),
			removalPlan(resource, cwd, removalContext).catch(() => null),
		]);
		if (contentResult === null) {
			readError = true;
		} else {
			try {
				const { frontmatter, body } = parseFrontmatter(contentResult);
				description = typeof frontmatter.description === "string" ? frontmatter.description : "";
				if (!description) {
					const first = body.split("\n").find((line) => line.trim()) || "";
					description = first.slice(0, 60) + (first.length > 60 ? "..." : "");
				}
				if (typeof frontmatter["argument-hint"] === "string") argumentHint = frontmatter["argument-hint"].slice(0, 400);
			} catch { readError = true; }
		}
		const canDelete = removal !== null;
		const canEdit = removal !== null && !removal.link;
		return {
			name: path.basename(resource.path).replace(/\.md$/, ""), description: description.slice(0, 1000),
			...(argumentHint ? { argumentHint } : {}), filePath: resource.path,
			scope: resource.metadata.scope, origin: resource.metadata.origin,
			sourceLabel: sourceLabel(resource, cwd), disabled: !resource.enabled,
			canToggle: resource.metadata.scope === "user" || resource.metadata.scope === "project", canEdit, canDelete,
			...(readError ? { readError: true } : {}),
		};
	}));
	return templates.sort((a, b) => a.name.localeCompare(b.name) || a.filePath.localeCompare(b.filePath));
}

export async function readPromptTemplate(filePath: string, cwd: string): Promise<string> {
	const resource = await authorizedResource(filePath, cwd);
	return (await readFileBounded(resource.path, MAX_PROMPT_TEMPLATE_BYTES)).toString("utf8");
}

function patternsOf(value: unknown): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) throw new BoundaryError("Prompt filters must be an array of strings.");
	return value;
}

function patternPath(value: string, baseDir: string): string {
	const home = os.homedir();
	const expanded = value === "~" ? home : /^~[\\/]/.test(value) ? path.join(home, value.slice(2)) : value;
	return path.resolve(baseDir, expanded);
}

/** Keep source declarations / glob filters; replace only this file's exact overrides. */
function overridePatterns(current: string[], file: string, baseDir: string, disabled: boolean): string[] {
	const rest = current.filter((entry) => {
		if (!/^[+!-]/.test(entry)) return true;
		return !samePath(patternPath(entry.slice(1), baseDir), file);
	});
	const relative = path.relative(baseDir, file).replace(/\\/g, "/");
	const pattern = relative && relative !== ".." && !relative.startsWith("../") && !path.isAbsolute(relative) ? relative : file.replace(/\\/g, "/");
	return [...rest, `${disabled ? "-" : "+"}${pattern}`];
}

function sameDeclaration(left: ResolvedResource, right: ResolvedResource): boolean {
	return left.metadata.scope === right.metadata.scope && left.metadata.origin === right.metadata.origin
		&& left.metadata.source === right.metadata.source && left.metadata.baseDir === right.metadata.baseDir;
}

async function refreshSavedTemplates(cwd: string, scope: string): Promise<{ warning?: string }> {
	let failed = false;
	try { await reloadAllLoaders(); } catch { failed = true; }
	try { await reloadSessionsForCwd(scope === "project" ? cwd : undefined); } catch { failed = true; }
	return failed ? { warning: REFRESH_WARNING } : {};
}

export async function setPromptTemplateDisabled(filePath: string, disabled: boolean, cwd: string): Promise<{ changed: boolean; warning?: string }> {
	const resource = await authorizedResource(filePath, cwd);
	if (resource.metadata.scope !== "user" && resource.metadata.scope !== "project") throw new BoundaryError("Temporary templates cannot be toggled in settings.");
	const isProject = resource.metadata.scope === "project";
	const baseDir = isProject ? path.join(cwd, ".pi") : getAgentDir();
	const file = path.join(baseDir, "settings.json");
	const boundary = isProject ? { projectRoot: cwd } : undefined;
	const changed = await withSettingsWriteLock(file, async () => {
		readJsoncSettingsObjectSync(file, boundary); // Invalid JSON or project links must never be overwritten.
		const fresh = findResource(await resolveTemplates(cwd), resource.path);
		if (!fresh || !sameDeclaration(resource, fresh)) throw new BoundaryError("Template configuration changed; refresh the list.");
		if (fresh.enabled === !disabled) return false;
		mutateJsoncSettingsFileSync(file, (settings) => {
			if (fresh.metadata.origin === "top-level") {
				return { ...settings, prompts: overridePatterns(patternsOf(settings.prompts), fresh.path, fresh.metadata.baseDir || baseDir, disabled) };
			}
			if (!Array.isArray(settings.packages)) throw new BoundaryError("Template package is no longer configured.");
			let found = false;
			const packages = settings.packages.map((entry: unknown) => {
				const source = typeof entry === "string" ? entry : (entry as { source?: unknown } | null)?.source;
				if (source !== fresh.metadata.source) return entry;
				found = true;
				const pkg: Record<string, unknown> = typeof entry === "string" ? { source: entry } : entry as Record<string, unknown>;
				const current = patternsOf(pkg.prompts);
				const packageRoot = fresh.metadata.baseDir || fresh.metadata.packageRoot;
				if (!packageRoot) throw new BoundaryError("Template package root is unavailable.");
				// [] means load none, unlike an omitted filter. Enabling one must not enable all siblings.
				const relative = path.relative(packageRoot, fresh.path).replace(/\\/g, "/");
				const prompts = Array.isArray(pkg.prompts) && current.length === 0 && pkg.autoload !== false && !disabled
					? [relative] : overridePatterns(current, fresh.path, packageRoot, disabled);
				return { ...pkg, prompts };
			});
			if (!found) throw new BoundaryError("Template package is no longer configured.");
			return { ...settings, packages };
		}, boundary);
		invalidateJsonFile(file);
		const updated = findResource(await resolveTemplates(cwd), fresh.path);
		if (!updated || updated.enabled === disabled) throw new Error("Prompt template enabled state was not applied by Pi.");
		return true;
	});
	return changed ? { changed, ...await refreshSavedTemplates(cwd, resource.metadata.scope) } : { changed };
}

export async function previewDeletePromptTemplate(filePath: string, cwd: string): Promise<{ removed: string; link: boolean }> {
	const plan = await removalPlan(await authorizedResource(filePath, cwd), cwd);
	return { removed: plan.removed, link: plan.link };
}

export async function deletePromptTemplate(filePath: string, cwd: string, expectedPath: string): Promise<{ removed: string; warning?: string }> {
	const resource = await authorizedResource(filePath, cwd);
	const plan = await removalPlan(resource, cwd);
	if (!samePath(expectedPath, plan.removed)) throw new BoundaryError("Template removal path changed; review it again.");
	const result = await moveToTrash(plan.removed, { managedRoot: plan.managedRoot, expectedLink: plan.link, expectedCanonical: plan.expectedCanonical, expectedKind: "file" });
	return { removed: result.removed, ...await refreshSavedTemplates(cwd, resource.metadata.scope) };
}

function assertValidTemplateName(raw: unknown): string {
	if (typeof raw !== "string") throw new BoundaryError("Template name is required.", "INVALID_TEMPLATE_NAME");
	const checked = validatePromptTemplateName(raw);
	if (!checked.ok) {
		const message = checked.reason === "empty"
			? "Template name is required."
			: checked.reason === "too-long"
				? "Template name is too long (max 80 characters)."
				: checked.reason === "reserved"
					? "Template name uses a reserved filename."
					: "Template name cannot contain spaces, slashes, path segments, or invalid filename characters.";
		throw new BoundaryError(message, "INVALID_TEMPLATE_NAME");
	}
	return checked.name;
}

function assertValidTemplateContent(raw: unknown): string {
	if (typeof raw !== "string") throw new BoundaryError("Template content must be a string.");
	if (raw.includes("\0")) throw new BoundaryError("Template content contains unsupported null bytes.");
	if (!raw.trim()) throw new BoundaryError("Template content cannot be empty.");
	if (Buffer.byteLength(raw, "utf8") > MAX_PROMPT_TEMPLATE_BYTES) {
		throw new BoundaryError("Template exceeds the 1 MiB size limit.");
	}
	return raw;
}

async function statIfExists(target: string) {
	try { return await fs.lstat(target); }
	catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		throw error;
	}
}

/** Resolve and ensure the personal (~/.pi/agent/prompts) or trusted project (.pi/prompts) directory without following unsafe links. */
async function resolveWritablePromptsDir(scope: "user" | "project", cwd: string): Promise<string> {
	if (scope === "project") {
		if (!resolveProjectTrust(cwd).trusted) {
			throw new BoundaryError("Trust this workspace before saving project prompt templates.", "PROJECT_UNTRUSTED");
		}
		const canonicalCwd = await fs.realpath(cwd);
		const piDir = path.join(canonicalCwd, ".pi");
		const piStat = await statIfExists(piDir);
		if (piStat) {
			if (piStat.isSymbolicLink() || !piStat.isDirectory()) {
				throw new BoundaryError("Project .pi directory must not be a link for saving templates.");
			}
		} else {
			await fs.mkdir(piDir, { recursive: true });
		}
		const promptsDir = path.join(piDir, "prompts");
		const promptsStat = await statIfExists(promptsDir);
		if (promptsStat) {
			if (promptsStat.isSymbolicLink() || !promptsStat.isDirectory()) {
				throw new BoundaryError("Project .pi/prompts directory must not be a link.");
			}
		} else {
			await fs.mkdir(promptsDir, { recursive: true });
		}
		const finalStat = await fs.lstat(promptsDir);
		if (finalStat.isSymbolicLink() || !finalStat.isDirectory()) {
			throw new BoundaryError("Project .pi/prompts directory must not be a link.");
		}
		const canonicalPrompts = await fs.realpath(promptsDir);
		if (!isPathInside(canonicalCwd, canonicalPrompts)) {
			throw new BoundaryError("Project prompts directory resolved outside the workspace.");
		}
		return canonicalPrompts;
	}

	const agentDir = getAgentDir();
	await fs.mkdir(agentDir, { recursive: true });
	const canonicalAgent = await fs.realpath(agentDir);
	const promptsDir = path.join(canonicalAgent, "prompts");
	const promptsStat = await statIfExists(promptsDir);
	if (promptsStat) {
		if (promptsStat.isSymbolicLink() || !promptsStat.isDirectory()) {
			throw new BoundaryError("Personal prompts directory must not be a link.");
		}
	} else {
		await fs.mkdir(promptsDir, { recursive: true });
	}
	const finalStat = await fs.lstat(promptsDir);
	if (finalStat.isSymbolicLink() || !finalStat.isDirectory()) {
		throw new BoundaryError("Personal prompts directory must not be a link.");
	}
	return fs.realpath(promptsDir);
}

async function writeManagedMarkdownAtomically(
	targetPath: string,
	content: string,
	options: { name: string; overwrite: boolean; expectedOriginal?: string },
): Promise<{ overwritten: boolean }> {
	const existing = await statIfExists(targetPath);
	let overwritten = false;
	if (existing) {
		if (existing.isSymbolicLink() || !existing.isFile()) {
			throw new BoundaryError("Linked or non-file prompt templates cannot be modified here.");
		}
		if (!options.overwrite) {
			throw new PromptTemplateConflictError(`Prompt template "${options.name}" already exists.`, "TEMPLATE_EXISTS", [options.name]);
		}
		if (options.expectedOriginal !== undefined) {
			const current = (await readFileBounded(targetPath, MAX_PROMPT_TEMPLATE_BYTES)).toString("utf8");
			if (current !== options.expectedOriginal) {
				throw new PromptTemplateConflictError("Prompt template changed on disk; refresh before saving again.", "TEMPLATE_CHANGED");
			}
		}
		overwritten = true;
	} else if (options.expectedOriginal !== undefined) {
		throw new PromptTemplateConflictError("Prompt template no longer exists; refresh the list.", "TEMPLATE_CHANGED");
	}

	const temporary = `${targetPath}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: existing ? existing.mode : 0o644 });
		await replaceFileAtomically(temporary, targetPath, async () => {
			const currentStat = await statIfExists(targetPath);
			if (currentStat && (currentStat.isSymbolicLink() || !currentStat.isFile())) {
				throw new BoundaryError("Template destination changed unexpectedly; save aborted.");
			}
			if (!options.overwrite && currentStat) {
				throw new PromptTemplateConflictError(`Prompt template "${options.name}" already exists.`, "TEMPLATE_EXISTS", [options.name]);
			}
			if (options.expectedOriginal !== undefined) {
				if (!currentStat) throw new PromptTemplateConflictError("Prompt template no longer exists; refresh the list.", "TEMPLATE_CHANGED");
				const current = (await readFileBounded(targetPath, MAX_PROMPT_TEMPLATE_BYTES)).toString("utf8");
				if (current !== options.expectedOriginal) {
					throw new PromptTemplateConflictError("Prompt template changed on disk; refresh before saving again.", "TEMPLATE_CHANGED");
				}
			}
		});
	} finally {
		await fs.unlink(temporary).catch(() => undefined);
	}
	return { overwritten };
}

export async function createPromptTemplate(input: {
	name: string;
	scope: "user" | "project";
	content: string;
	cwd: string;
	overwrite?: boolean;
}): Promise<{ filePath: string; name: string; scope: "user" | "project"; overwritten: boolean; warning?: string }> {
	const name = assertValidTemplateName(input.name);
	const content = assertValidTemplateContent(input.content);
	if (input.scope !== "user" && input.scope !== "project") throw new BoundaryError("Invalid template scope.");
	const managedRoot = await resolveWritablePromptsDir(input.scope, input.cwd);
	const targetPath = path.join(managedRoot, `${name}.md`);
	if (!isPathInside(managedRoot, targetPath) || samePath(managedRoot, targetPath)) {
		throw new BoundaryError("Invalid template destination path.");
	}
	const { overwritten } = await withSettingsWriteLock(managedRoot, () =>
		writeManagedMarkdownAtomically(targetPath, content, { name, overwrite: input.overwrite === true }),
	);
	return { filePath: targetPath, name, scope: input.scope, overwritten, ...await refreshSavedTemplates(input.cwd, input.scope) };
}

export async function updatePromptTemplate(input: {
	filePath: string;
	content: string;
	cwd: string;
	expectedOriginal?: string;
}): Promise<{ filePath: string; changed: boolean; warning?: string }> {
	const content = assertValidTemplateContent(input.content);
	const resource = await authorizedResource(input.filePath, input.cwd);
	const plan = await removalPlan(resource, input.cwd);
	if (plan.link) throw new BoundaryError("Linked prompt templates cannot be edited here.");
	if (resource.metadata.scope === "project" && !resolveProjectTrust(input.cwd).trusted) {
		throw new BoundaryError("Trust this workspace before saving project prompt templates.", "PROJECT_UNTRUSTED");
	}
	const name = path.basename(plan.removed).replace(/\.md$/i, "");
	const changed = await withSettingsWriteLock(plan.removed, async () => {
		const current = (await readFileBounded(plan.removed, MAX_PROMPT_TEMPLATE_BYTES)).toString("utf8");
		if (input.expectedOriginal !== undefined && current !== input.expectedOriginal) {
			throw new PromptTemplateConflictError("Prompt template changed on disk; refresh before saving again.", "TEMPLATE_CHANGED");
		}
		if (current === content) return false;
		await writeManagedMarkdownAtomically(plan.removed, content, { name, overwrite: true, expectedOriginal: current });
		return true;
	});
	return changed
		? { filePath: plan.removed, changed: true, ...await refreshSavedTemplates(input.cwd, resource.metadata.scope) }
		: { filePath: plan.removed, changed: false };
}

export async function importPromptTemplates(input: {
	scope: "user" | "project";
	cwd: string;
	items: Array<{ name: string; content: string }>;
	overwrite?: boolean;
}): Promise<{ imported: string[]; overwritten: string[]; warning?: string }> {
	if (input.scope !== "user" && input.scope !== "project") throw new BoundaryError("Invalid template scope.");
	if (!Array.isArray(input.items) || input.items.length === 0) {
		throw new BoundaryError("Provide at least one prompt template to import.");
	}
	if (input.items.length > MAX_PROMPT_TEMPLATE_IMPORT_COUNT) {
		throw new BoundaryError(`Cannot import more than ${MAX_PROMPT_TEMPLATE_IMPORT_COUNT} templates at once.`);
	}
	const normalized: Array<{ name: string; content: string }> = [];
	const seen = new Set<string>();
	let totalBytes = 0;
	for (const raw of input.items) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
			throw new BoundaryError("Each imported template must include name and content.");
		}
		const name = assertValidTemplateName(raw.name);
		const key = name.toLowerCase();
		if (seen.has(key)) throw new BoundaryError(`Duplicate template name in import batch: "${name}".`);
		seen.add(key);
		const content = assertValidTemplateContent(raw.content);
		totalBytes += Buffer.byteLength(content, "utf8");
		if (totalBytes > MAX_PROMPT_TEMPLATE_IMPORT_TOTAL_BYTES) {
			throw new BoundaryError("Imported templates exceed the 10 MiB total size limit.");
		}
		normalized.push({ name, content });
	}

	const managedRoot = await resolveWritablePromptsDir(input.scope, input.cwd);
	const { imported, overwritten } = await withSettingsWriteLock(managedRoot, async () => {
		const targets = normalized.map((item) => {
			const targetPath = path.join(managedRoot, `${item.name}.md`);
			if (!isPathInside(managedRoot, targetPath) || samePath(managedRoot, targetPath)) {
				throw new BoundaryError("Invalid template destination path.");
			}
			return { ...item, targetPath };
		});
		const conflicts: string[] = [];
		for (const item of targets) {
			const existing = await statIfExists(item.targetPath);
			if (!existing) continue;
			if (existing.isSymbolicLink() || !existing.isFile()) {
				throw new BoundaryError(`Cannot overwrite linked or non-file entry "${item.name}".`);
			}
			conflicts.push(item.name);
		}
		if (conflicts.length > 0 && input.overwrite !== true) {
			throw new PromptTemplateConflictError(
				`Prompt template(s) already exist: ${conflicts.join(", ")}.`,
				"TEMPLATE_EXISTS",
				conflicts,
			);
		}
		const written: string[] = [];
		const replaced: string[] = [];
		for (const item of targets) {
			const result = await writeManagedMarkdownAtomically(item.targetPath, item.content, {
				name: item.name,
				overwrite: input.overwrite === true,
			});
			written.push(item.name);
			if (result.overwritten) replaced.push(item.name);
		}
		return { imported: written, overwritten: replaced };
	});
	return { imported, overwritten, ...await refreshSavedTemplates(input.cwd, input.scope) };
}
