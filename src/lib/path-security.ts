import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodeSessionId, getAgentDir, isSessionId } from "./agent-paths";
import { isNoWorkspaceSentinel } from "./no-workspace";
import { ensureNoWorkspaceDir } from "./no-workspace-server";
import { BoundaryError, isPathInside, samePath } from "./path-boundary";

export { BoundaryError, isPathInside, samePath } from "./path-boundary";

export async function resolveSessionPath(id: string, options?: { allowPending?: boolean }): Promise<string> {
	if (!isSessionId(id)) throw new BoundaryError("invalid session id");
	const decoded = decodeSessionId(id);
	if (decoded.length === 0 || decoded.length > 4096 || decoded.includes("\0")) {
		throw new BoundaryError("invalid session path");
	}
	if (!path.isAbsolute(decoded) || path.extname(decoded).toLowerCase() !== ".jsonl") {
		throw new BoundaryError("invalid session path");
	}
	const normalized = path.resolve(decoded);
	if (path.extname(normalized).toLowerCase() !== ".jsonl") {
		throw new BoundaryError("invalid session path");
	}

	const sessionsRoot = path.join(getAgentDir(), "sessions");
	const realRoot = await fs.realpath(sessionsRoot).catch(() => path.resolve(sessionsRoot));
	// Compare canonical paths, not spellings: Windows short paths and junctions
	// can give the same store several legitimate absolute names.
	const realFile = await fs.realpath(normalized).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw error;
	});
	if (realFile) {
		if (!isPathInside(realRoot, realFile)) throw new BoundaryError("session path escapes the Pi session store");
		const stat = await fs.stat(realFile);
		if (!stat.isFile()) throw new BoundaryError("session is not a file");
		return options?.allowPending ? normalized : realFile;
	}
	if (!options?.allowPending) throw new BoundaryError("session not found");

	// SessionManager creates files lazily. The nearest existing parent must
	// resolve inside the store AND the normalized target below it must stay inside.
	let parent = path.dirname(normalized);
	for (;;) {
		const realParent = await fs.realpath(parent).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return null;
			throw error;
		});
		if (realParent) {
			const pendingTarget = path.join(realParent, path.relative(parent, normalized));
			if (isPathInside(realRoot, realParent) && isPathInside(realRoot, pendingTarget)) {
				return normalized;
			}
			// Pi 1.8 also creates the session store itself lazily. When the walk stops at an
			// existing ancestor of the store, every segment below it is missing and cannot be
			// a link, so a path lexically inside the store stays inside it once created.
			if (isPathInside(parent, sessionsRoot) && isPathInside(sessionsRoot, normalized)) {
				const pendingRoot = path.join(realParent, path.relative(parent, sessionsRoot));
				if (isPathInside(pendingRoot, pendingTarget)) return normalized;
			}
			throw new BoundaryError("session path escapes the Pi session store");
		}
		const next = path.dirname(parent);
		if (next === parent) throw new BoundaryError("session store not found");
		parent = next;
	}
}

/**
 * 可选严格工作区模式（默认关闭，保持现状）：
 * `PIWEB_FS_STRICT_WORKSPACES=1` 时，`resolveWorkspacePath` 除了原有的存在性/目录校验，
 * 还要求目标位于「已注册工作区」或 `PIWEB_FS_ALLOWED_ROOTS`（用 path.delimiter 分隔）之内。
 * 认证后的文件接口因此不再能拿任意现存目录当 cwd；未开启时行为逐字不变。
 */
export function strictWorkspaceModeEnabled(): boolean {
	const raw = process.env.PIWEB_FS_STRICT_WORKSPACES?.trim().toLowerCase();
	return raw === "1" || raw === "true" || raw === "yes";
}

/** 显式允许的根目录（严格模式用）：部署方可以给出工作区之外但明确可用的目录。 */
function configuredAllowedRoots(): string[] {
	return (process.env.PIWEB_FS_ALLOWED_ROOTS ?? "")
		.split(path.delimiter)
		.map((value) => value.trim())
		.filter(Boolean);
}

/** 已注册工作区根：读注册表失败时按「没有注册」处理，不影响普通路径校验的报错口径。 */
async function registeredWorkspaceRoots(): Promise<string[]> {
	try {
		const { listAdded } = await import("./workspace-store");
		return await listAdded();
	} catch {
		return [];
	}
}

async function assertStrictWorkspace(real: string): Promise<void> {
	const roots = [...configuredAllowedRoots(), ...await registeredWorkspaceRoots()];
	for (const root of roots) {
		let realRoot: string;
		try {
			realRoot = await fs.realpath(root);
		} catch {
			realRoot = path.resolve(root);
		}
		if (isPathInside(realRoot, real)) return;
	}
	throw new BoundaryError("workspace is not registered; add it as a workspace or set PIWEB_FS_ALLOWED_ROOTS");
}

export async function resolveWorkspacePath(value: unknown): Promise<string> {
	if (typeof value !== "string" || value.trim().length === 0 || value.length > 4096 || value.includes("\0")) {
		throw new BoundaryError("invalid workspace path");
	}
	if (isNoWorkspaceSentinel(value.trim())) {
		return ensureNoWorkspaceDir();
	}
	const real = await fs.realpath(path.resolve(value.trim())).catch(() => {
		throw new BoundaryError("workspace not found");
	});
	const stat = await fs.stat(real);
	if (!stat.isDirectory()) throw new BoundaryError("workspace is not a directory");
	if (strictWorkspaceModeEnabled()) await assertStrictWorkspace(real);
	return real;
}

export async function resolveDiscoveredPath(requested: string, allowed: string[]): Promise<string> {
	if (typeof requested !== "string" || !path.isAbsolute(requested) || requested.length > 4096) {
		throw new BoundaryError("invalid resource path");
	}
	const realRequested = await fs.realpath(requested).catch(() => {
		throw new BoundaryError("resource not found");
	});
	for (const candidate of allowed) {
		if (!candidate) continue;
		const realCandidate = await fs.realpath(candidate).catch(() => null);
		if (realCandidate && samePath(realRequested, realCandidate)) return realRequested;

	}
	throw new BoundaryError("resource is not part of the discovered Pi configuration");
}

/** 与 pi 的 resolveToCwd 对齐：去 `@` 前缀、把各种不间断空格换成普通空格、展开 `~`。 */
export function resolveModelPath(raw: string, cwd: string, home: string = os.homedir()): string {
	let cleaned = raw
		.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ")
		.trim()
		.replace(/^@/, "");
	// Match pi's resolveToCwd on Windows; authorization and the SDK must agree
	// on Git Bash / MSYS / WSL drive spellings before choosing an execution scope.
	if (process.platform === "win32" && cleaned.startsWith("/") && !cleaned.startsWith("//") && !cleaned.includes("\\")) {
		const drive = cleaned.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
		if (drive) cleaned = `${drive[1].toUpperCase()}:\\${drive[2]?.replaceAll("/", "\\") ?? ""}`;
	}
	if (/^file:/i.test(cleaned)) return fileURLToPath(cleaned);
	if (/^[a-z][a-z\d+.-]*:/i.test(cleaned) && !/^[a-z]:[\\/]/i.test(cleaned)) throw new Error("unsupported file path scheme");
	const expanded = cleaned === "~"
		? home
		: cleaned.startsWith("~/") || cleaned.startsWith("~\\")
			? path.join(home, cleaned.slice(2))
			: cleaned;
	return path.resolve(cwd, expanded);
}
