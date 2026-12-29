import { deriveOverviewOutputs, stripWorkspacePrefix, type OverviewToolSnapshot } from "@/lib/overview-data";
import type { GrowthChange, GrowthRound, WebMessage } from "@/lib/types";

export type ArtifactScope = "session" | "project" | "computer";

export interface ArtifactVersion {
	version: number;
	tree: string;
	ts: number;
	commit: string;
	status: GrowthChange["status"];
	from?: string;
}

export interface DrawerArtifact {
	key: string;
	projectCwd: string;
	projectLabel: string;
	path: string;
	fileName: string;
	dirPath: string;
	versions: ArtifactVersion[];
	version: number;
	latestTree?: string;
	latestTs?: number;
	latestFrom?: string;
	fromSessionTools: boolean;
}

export interface ProjectGrowthData {
	available: boolean;
	hasSnapshot: boolean;
	rounds: GrowthRound[];
}

export interface ToolArtifactFile {
	path: string;
	ts?: number;
}

export const ARTIFACT_READ_STORAGE_KEY = "piweb.artifacts.readVersions";
export type ArtifactReadMap = Record<string, number>;

function normalizeSlashes(input: string): string {
	const slashed = input.replace(/\\/g, "/");
	if (/^\/\/[^/]/.test(slashed)) return `//${slashed.slice(2).replace(/\/+/g, "/")}`;
	return slashed.replace(/\/+/g, "/");
}

function isWindowsAbsolutePath(value: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^\/\/[^/]/.test(value);
}

function isAbsoluteLikePath(value: string): boolean {
	return value.startsWith("/") || /^[A-Za-z]:\//.test(value);
}

function normalizeTimestampValue(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
	return value < 1e12 ? value * 1000 : value;
}

function readToolPathArg(args: unknown): string | null {
	if (!args || typeof args !== "object") return null;
	const record = args as Record<string, unknown>;
	const raw = record.path ?? record.file_path ?? record.file;
	return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function artifactProjectKey(cwd: string): string {
	const raw = cwd.trim();
	if (!raw) return "";
	const normalized = normalizeSlashes(raw).replace(/\/+$/, "") || (raw.startsWith("/") ? "/" : "");
	return isWindowsAbsolutePath(raw) || isWindowsAbsolutePath(normalized) ? normalized.toLowerCase() : normalized;
}

export function artifactProjectLabel(cwd: string): string {
	const raw = cwd.trim();
	if (!raw) return "";
	const normalized = normalizeSlashes(raw).replace(/\/+$/, "");
	if (!normalized) return raw.startsWith("/") ? "/" : raw;
	if (/^[A-Za-z]:$/.test(normalized)) return normalized;
	const parts = normalized.split("/").filter(Boolean);
	return parts[parts.length - 1] ?? normalized;
}

export function compactArtifactProjectPath(cwd: string): string {
	const raw = cwd.trim();
	if (!raw) return "";
	const normalized = normalizeSlashes(raw).replace(/\/+$/, "");
	if (!normalized) return raw.startsWith("/") ? "/" : raw;
	const parts = normalized.split("/").filter(Boolean);
	if (parts.length <= 2) return normalized;
	return parts.slice(-2).join("/");
}

export function normalizeArtifactRelativePath(rawPath: string, cwd: string): string | null {
	const raw = rawPath.trim();
	if (!raw) return null;
	let value = cwd.trim() ? stripWorkspacePrefix(raw, cwd) : raw;
	value = normalizeSlashes(value);
	if (isAbsoluteLikePath(value)) return null;
	const parts: string[] = [];
	for (const segment of value.split("/")) {
		if (!segment || segment === ".") continue;
		if (segment === "..") {
			if (!parts.length) return null;
			parts.pop();
		} else {
			parts.push(segment);
		}
	}
	const normalized = parts.join("/");
	return normalized && normalized !== "." ? normalized : null;
}

export function artifactPathKey(projectCwd: string, relPath: string): string {
	const project = artifactProjectKey(projectCwd);
	const path = isWindowsAbsolutePath(projectCwd.trim()) ? relPath.toLowerCase() : relPath;
	return `${project}\u0000${path}`;
}

function splitArtifactPath(path: string): { fileName: string; dirPath: string } {
	const slash = path.lastIndexOf("/");
	if (slash < 0) return { fileName: path, dirPath: "" };
	return { fileName: path.slice(slash + 1), dirPath: path.slice(0, slash) };
}

export function parseProjectGrowthData(value: unknown): ProjectGrowthData {
	if (!value || typeof value !== "object") throw new Error("invalid growth response");
	const record = value as Record<string, unknown>;
	const rawRounds = Array.isArray(record.rounds) ? record.rounds : [];
	const rounds = rawRounds.filter((round): round is GrowthRound => Boolean(round) && typeof round === "object");
	return {
		available: record.available !== false,
		hasSnapshot: typeof record.hasSnapshot === "boolean" ? record.hasSnapshot : rounds.length > 0,
		rounds,
	};
}

export function parseGrowthApiResponse(payload: unknown): ProjectGrowthData {
	if (!payload || typeof payload !== "object") throw new Error("invalid growth response");
	const record = payload as Record<string, unknown>;
	if (record.success !== true) {
		const message = typeof record.error === "string" && record.error.trim() ? record.error : "request failed";
		throw new Error(message);
	}
	return parseProjectGrowthData(record.data);
}

export function mergeGrowthRounds(base: readonly GrowthRound[], extra: readonly GrowthRound[]): GrowthRound[] {
	const seen = new Set<string>();
	const out: GrowthRound[] = [];
	for (const round of [...base, ...extra]) {
		if (!round || typeof round !== "object") continue;
		const key = round.commit || round.tree || `${round.ts}:${round.session}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(round);
	}
	return out;
}

interface InternalArtifact {
	path: string;
	versions: ArtifactVersion[];
	versionRounds: Set<string>;
	active: boolean;
	deletedAt?: number;
	lastSnapshotTs?: number;
	latestTree?: string;
	latestFrom?: string;
	toolTs?: number;
	fromSessionTools: boolean;
}

export function sortDrawerArtifacts<T extends DrawerArtifact>(artifacts: readonly T[]): T[] {
	const seen = new Set<string>();
	const unique: T[] = [];
	for (const artifact of artifacts) {
		if (seen.has(artifact.key)) continue;
		seen.add(artifact.key);
		unique.push(artifact);
	}
	return unique.sort((a, b) => {
		const at = a.latestTs ?? 0;
		const bt = b.latestTs ?? 0;
		if (at !== bt) return bt - at;
		if (a.version !== b.version) return b.version - a.version;
		const pathCompare = a.path.localeCompare(b.path);
		if (pathCompare !== 0) return pathCompare;
		return a.projectLabel.localeCompare(b.projectLabel);
	});
}

export function deriveArtifactsForProject({
	cwd,
	rounds,
	toolFiles = [],
}: {
	cwd: string;
	rounds: readonly GrowthRound[];
	toolFiles?: readonly ToolArtifactFile[];
}): DrawerArtifact[] {
	const map = new Map<string, InternalArtifact>();
	const getEntry = (path: string): InternalArtifact => {
		const key = artifactPathKey(cwd, path);
		let entry = map.get(key);
		if (!entry) {
			entry = {
				path,
				versions: [],
				versionRounds: new Set(),
				active: true,
				fromSessionTools: false,
			};
			map.set(key, entry);
		}
		return entry;
	};

	const sortedRounds = [...rounds].sort((a, b) => {
		const at = normalizeTimestampValue(a?.ts) ?? 0;
		const bt = normalizeTimestampValue(b?.ts) ?? 0;
		return at - bt;
	});

	for (const round of sortedRounds) {
		if (!round || round.kind !== "round" || round.initial) continue;
		const roundTs = normalizeTimestampValue(round.ts);
		const roundKey = round.commit || round.tree || `${round.ts}:${round.session}:${round.kind}`;
		const tree = typeof round.tree === "string" ? round.tree.trim() : "";
		const changes = Array.isArray(round.changes) ? round.changes : [];
		for (const change of changes) {
			if (!change || typeof change.path !== "string") continue;
			const path = normalizeArtifactRelativePath(change.path, cwd);
			if (!path) continue;
			if (change.status === "D") {
				const entry = getEntry(path);
				entry.active = false;
				entry.latestTree = undefined;
				entry.latestFrom = undefined;
				if (roundTs !== undefined) entry.deletedAt = Math.max(entry.deletedAt ?? 0, roundTs);
				continue;
			}
			const from = typeof change.from === "string" ? normalizeArtifactRelativePath(change.from, cwd) : null;
			if (change.status === "R" && from && from !== path) {
				const old = getEntry(from);
				old.active = false;
				old.latestTree = undefined;
				old.latestFrom = undefined;
				if (roundTs !== undefined) old.deletedAt = Math.max(old.deletedAt ?? 0, roundTs);
			}
			const entry = getEntry(path);
			entry.active = true;
			entry.deletedAt = undefined;
			if (roundTs !== undefined) entry.lastSnapshotTs = Math.max(entry.lastSnapshotTs ?? 0, roundTs);
			entry.latestFrom = change.status === "R" && from ? from : undefined;
			entry.latestTree = tree || undefined;
			if (tree && !entry.versionRounds.has(roundKey)) {
				entry.versionRounds.add(roundKey);
				entry.versions.push({
					version: entry.versions.length + 1,
					tree,
					ts: roundTs ?? 0,
					commit: round.commit,
					status: change.status,
					...(change.status === "R" && from ? { from } : {}),
				});
			}
		}
	}

	for (const file of toolFiles) {
		const path = normalizeArtifactRelativePath(file.path, cwd);
		if (!path) continue;
		const entry = getEntry(path);
		entry.fromSessionTools = true;
		const toolTs = normalizeTimestampValue(file.ts);
		if (toolTs !== undefined) entry.toolTs = Math.max(entry.toolTs ?? 0, toolTs);
		if (entry.active) continue;
		if (entry.deletedAt === undefined || (toolTs !== undefined && toolTs > entry.deletedAt)) {
			entry.active = true;
			entry.deletedAt = undefined;
			entry.latestTree = undefined;
			entry.latestFrom = undefined;
		}
	}

	const artifacts: DrawerArtifact[] = [];
	for (const entry of map.values()) {
		if (!entry.active) continue;
		const latestTs = Math.max(entry.lastSnapshotTs ?? 0, entry.toolTs ?? 0);
		const { fileName, dirPath } = splitArtifactPath(entry.path);
		artifacts.push({
			key: artifactPathKey(cwd, entry.path),
			projectCwd: cwd,
			projectLabel: artifactProjectLabel(cwd),
			path: entry.path,
			fileName,
			dirPath,
			versions: entry.versions,
			version: entry.versions.length,
			latestTree: entry.latestTree,
			...(latestTs > 0 ? { latestTs } : {}),
			...(entry.latestFrom ? { latestFrom: entry.latestFrom } : {}),
			fromSessionTools: entry.fromSessionTools,
		});
	}
	return sortDrawerArtifacts(artifacts);
}

export function parseArtifactReadMap(raw: string | null | undefined): ArtifactReadMap {
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: ArtifactReadMap = {};
		for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (!key || typeof value !== "number" || !Number.isFinite(value) || value < 0) continue;
			out[key] = Math.floor(value);
		}
		return out;
	} catch {
		return {};
	}
}

export function markArtifactRead(map: ArtifactReadMap, key: string, version: number): ArtifactReadMap {
	if (!key) return map;
	const normalized = Number.isFinite(version) ? Math.max(0, Math.floor(version)) : 0;
	const previous = map[key];
	if (previous !== undefined && previous >= normalized) return map;
	return { ...map, [key]: normalized };
}

export function deriveCurrentSessionToolFiles({
	cwd,
	sessionPath,
	messages,
	tools,
}: {
	cwd: string;
	sessionPath: string;
	messages: readonly WebMessage[];
	tools: Record<string, OverviewToolSnapshot>;
}): ToolArtifactFile[] {
	if (!sessionPath.trim()) return [];
	const resultById = new Map<string, { isError: boolean; timestamp?: number; hasResult: boolean }>();
	const callById = new Map<string, { name: string; args: unknown; timestamp?: number }>();
	for (const message of messages ?? []) {
		const messageTs = normalizeTimestampValue(message.timestamp);
		for (const part of message.content ?? []) {
			if (part.type === "toolCall" && part.id) {
				callById.set(part.id, { name: part.name, args: part.arguments, timestamp: messageTs });
			} else if (part.type === "toolResult" && part.toolCallId) {
				resultById.set(part.toolCallId, { isError: Boolean(part.isError), timestamp: messageTs, hasResult: true });
			}
		}
	}

	const successfulIds = new Set<string>();
	const timestampByPathKey = new Map<string, number>();

	const consider = (id: string, name: string | undefined, args: unknown, live: OverviewToolSnapshot | undefined) => {
		if (!name) return;
		const toolName = name.toLowerCase();
		if (toolName !== "write" && toolName !== "edit") return;
		if (live && live.state !== "done") return;
		if (live?.isError) return;
		const result = resultById.get(id);
		if (result?.isError) return;
		if (!result?.hasResult && live?.state !== "done") return;
		const rawPath = readToolPathArg(live?.args) ?? readToolPathArg(args);
		if (!rawPath) return;
		const normalized = normalizeArtifactRelativePath(rawPath, cwd);
		if (!normalized) return;
		const ts = normalizeTimestampValue(live?.endedAt)
			?? normalizeTimestampValue(live?.startedAt)
			?? result?.timestamp
			?? normalizeTimestampValue(callById.get(id)?.timestamp);
		successfulIds.add(id);
		if (ts !== undefined) {
			const key = artifactPathKey(cwd, normalized);
			const previous = timestampByPathKey.get(key);
			if (previous === undefined || ts > previous) timestampByPathKey.set(key, ts);
		}
	};

	for (const [id, live] of Object.entries(tools ?? {})) {
		consider(id, live.name ?? callById.get(id)?.name, callById.get(id)?.args, live);
	}
	for (const [id, call] of callById.entries()) {
		if (successfulIds.has(id) || Object.prototype.hasOwnProperty.call(tools ?? {}, id)) continue;
		consider(id, call.name, call.args, undefined);
	}
	if (successfulIds.size === 0) return [];

	const filteredMessages: WebMessage[] = [];
	for (const message of messages ?? []) {
		const content = (message.content ?? []).filter((part) => {
			if (part.type === "toolCall") return successfulIds.has(part.id);
			if (part.type === "toolResult") return part.toolCallId ? successfulIds.has(part.toolCallId) : false;
			return false;
		});
		if (content.length > 0) filteredMessages.push({ ...message, content });
	}
	const filteredTools: Record<string, OverviewToolSnapshot> = {};
	for (const [id, live] of Object.entries(tools ?? {})) {
		if (successfulIds.has(id)) filteredTools[id] = live;
	}

	const derived = deriveOverviewOutputs({
		gitFiles: [],
		messages: filteredMessages,
		tools: filteredTools,
		cwd,
	});
	const out: ToolArtifactFile[] = [];
	for (const item of derived.items) {
		const normalized = normalizeArtifactRelativePath(item.path, cwd);
		if (!normalized) continue;
		const key = artifactPathKey(cwd, normalized);
		const ts = timestampByPathKey.get(key);
		out.push({ path: normalized, ...(ts !== undefined ? { ts } : {}) });
	}
	return out;
}
