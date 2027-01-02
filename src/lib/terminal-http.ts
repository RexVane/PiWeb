import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { encodeSessionId, getAgentDir } from "@/lib/agent-paths";
import { BoundaryError, isPathInside, resolveSessionPath, resolveWorkspacePath } from "@/lib/path-security";
import { getTerminalManager, TerminalError } from "@/lib/terminal-manager";
import { canonicalizeTerminalScopeKey, normalizeTerminalScopeKey } from "@/lib/terminal-types";

export function jsonOk(data: unknown, status = 200): NextResponse {
	return NextResponse.json({ success: true, data }, { status, headers: { "Cache-Control": "no-store" } });
}

export function jsonTerminalError(error: unknown, fallback: string): NextResponse {
	if (error instanceof TerminalError) {
		return NextResponse.json(
			{ success: false, ...apiError(error, fallback) },
			{ status: error.status, headers: { "Cache-Control": "no-store" } },
		);
	}
	if (error instanceof BoundaryError || error instanceof SyntaxError) {
		return NextResponse.json(
			{ success: false, ...apiError(error, fallback) },
			{ status: 400, headers: { "Cache-Control": "no-store" } },
		);
	}
	return NextResponse.json(
		{ success: false, ...apiError(error, fallback) },
		{ status: 500, headers: { "Cache-Control": "no-store" } },
	);
}

export async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
	const parsed = await req.json();
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new TerminalError(400, "请求体必须是 JSON 对象", "VALIDATION_ERROR");
	}
	return parsed as Record<string, unknown>;
}

export function terminalRequestScope(req: Request, body?: Record<string, unknown>): string {
	const header = req.headers.get("x-piweb-terminal-scope");
	let scope: unknown = new URL(req.url).searchParams.get("scope") ?? body?.scopeKey;
	if (header !== null) {
		try { scope = decodeURIComponent(header); }
		catch { throw new TerminalError(400, "终端作用域编码无效", "VALIDATION_ERROR"); }
	}
	if (typeof scope !== "string" || !scope.trim() || scope.length > 4096 || scope.includes("\0")) {
		throw new TerminalError(400, "缺少终端会话或工作区", "VALIDATION_ERROR");
	}
	return scope.trim();
}

function hasParentTraversal(rawPath: string): boolean {
	return /(?:^|[\\/])\.\.(?:$|[\\/])/.test(rawPath);
}

function isAbsoluteScopePath(rawPath: string): boolean {
	return path.posix.isAbsolute(rawPath) || /^[a-zA-Z]:[\\/]/.test(rawPath) || rawPath.startsWith("\\\\");
}

function isNativeAbsolutePath(rawPath: string): boolean {
	if (process.platform === "win32") {
		return /^[a-zA-Z]:[\\/]/.test(rawPath) || rawPath.startsWith("\\\\");
	}
	return path.isAbsolute(rawPath);
}

function isNotFoundBoundaryError(error: unknown): boolean {
	if (error instanceof BoundaryError) {
		return error.code === "NOT_FOUND" || /not found/i.test(error.message);
	}
	return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

async function resolveExistingAncestorPath(rawPath: string): Promise<string> {
	const trimmed = rawPath.trim();
	if (!isNativeAbsolutePath(trimmed)) return trimmed;
	const resolved = path.resolve(trimmed);
	let current = resolved;
	for (;;) {
		try {
			const real = await fs.realpath(current);
			const rel = path.relative(current, resolved);
			return rel ? path.join(real, rel) : real;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (code !== "ENOENT") throw error;
			const parent = path.dirname(current);
			if (parent === current) return resolved;
			current = parent;
		}
	}
}

async function resolveCanonicalSessionFile(resolved: string): Promise<string> {
	try {
		return await fs.realpath(resolved);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | null)?.code;
		if (code !== "ENOENT") throw error;
		return resolveExistingAncestorPath(resolved);
	}
}

async function isInsideSessionStore(rawScope: string): Promise<boolean> {
	const sessionsRoot = path.join(getAgentDir(), "sessions");
	const realRoot = await fs.realpath(sessionsRoot).catch(() => path.resolve(sessionsRoot));
	const resolvedScope = isNativeAbsolutePath(rawScope) ? path.resolve(rawScope) : rawScope;
	if (isPathInside(sessionsRoot, resolvedScope) || isPathInside(realRoot, resolvedScope)) {
		return true;
	}
	if (isNativeAbsolutePath(rawScope)) {
		const parent = await resolveExistingAncestorPath(path.dirname(resolvedScope)).catch(() => null);
		if (parent && (isPathInside(sessionsRoot, parent) || isPathInside(realRoot, parent))) {
			return true;
		}
	}
	return false;
}

async function canonicalizeScopeString(rawScope: string): Promise<string> {
	if (rawScope.startsWith("workspace:")) {
		const rawCwd = rawScope.slice("workspace:".length);
		if (hasParentTraversal(rawCwd)) {
			throw new BoundaryError("invalid workspace path");
		}
		try {
			const realCwd = await resolveWorkspacePath(rawCwd);
			return normalizeTerminalScopeKey("", realCwd);
		} catch (error) {
			if (!isNotFoundBoundaryError(error)) throw error;
			const trimmed = rawCwd.trim();
			if (!isAbsoluteScopePath(trimmed)) throw error;
			const resolvedMissing = await resolveExistingAncestorPath(trimmed);
			return normalizeTerminalScopeKey("", resolvedMissing);
		}
	}

	if (hasParentTraversal(rawScope) || !isAbsoluteScopePath(rawScope)) {
		throw new BoundaryError("invalid session path");
	}
	try {
		const resolved = await resolveSessionPath(encodeSessionId(rawScope), { allowPending: true });
		const canonical = await resolveCanonicalSessionFile(resolved);
		return canonicalizeTerminalScopeKey(canonical);
	} catch (error) {
		if (!(error instanceof BoundaryError)) throw error;
		if (error.message === "session is not a file") throw error;
		if (error.message === "session path escapes the Pi session store" && await isInsideSessionStore(rawScope)) {
			throw error;
		}
		return canonicalizeTerminalScopeKey(rawScope);
	}
}

export async function resolveTerminalRequestScope(req: Request, body?: Record<string, unknown>): Promise<string> {
	const rawScope = terminalRequestScope(req, body);
	return canonicalizeScopeString(rawScope);
}

export async function assertTerminalRequestScope(req: Request, id: string, body?: Record<string, unknown>): Promise<void> {
	const resolvedScope = await resolveTerminalRequestScope(req, body);
	const manager = getTerminalManager();
	const stored = typeof manager.list === "function"
		? manager.list().find((item) => item.id === id)
		: undefined;
	const failure = !stored && typeof manager.cleanupFailures === "function"
		? manager.cleanupFailures().find((item) => item.id === id)
		: undefined;
	const recordScope = stored?.sessionPath ?? failure?.sessionPath;
	if (recordScope !== undefined && recordScope !== resolvedScope) {
		const canonicalRecordScope = await canonicalizeScopeString(recordScope).catch(() => canonicalizeTerminalScopeKey(recordScope));
		if (canonicalRecordScope === resolvedScope) {
			manager.assertScope(id, recordScope);
			return;
		}
	}
	manager.assertScope(id, resolvedScope);
}

export function requireNonEmptyString(body: Record<string, unknown>, field: string): string {
	const value = body[field];
	if (typeof value !== "string" || value.length === 0) {
		throw new TerminalError(400, `缺少参数：${field}`, "VALIDATION_ERROR");
	}
	return value;
}

export function requireStringField(body: Record<string, unknown>, field: string): string {
	const value = body[field];
	if (typeof value !== "string") {
		throw new TerminalError(400, `缺少参数：${field}`, "VALIDATION_ERROR");
	}
	return value;
}

export function requireFiniteNumber(body: Record<string, unknown>, field: string): number {
	const value = body[field];
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new TerminalError(400, `参数 ${field} 必须是有效数字`, "VALIDATION_ERROR");
	}
	return value;
}

export async function resolveTerminalScope(options: { sessionPath?: unknown; cwd?: unknown; requireWorkspace?: boolean }): Promise<{ scopeKey: string; realCwd: string }> {
	const rawSession = typeof options.sessionPath === "string" ? options.sessionPath.trim() : "";
	const rawCwd = typeof options.cwd === "string" ? options.cwd.trim() : "";
	const canonicalSession = rawSession
		? await resolveCanonicalSessionFile(await resolveSessionPath(encodeSessionId(rawSession), { allowPending: true }))
		: "";
	let realCwd = "";
	if (rawCwd || options.requireWorkspace) {
		realCwd = await resolveWorkspacePath(rawCwd);
	}
	return {
		scopeKey: normalizeTerminalScopeKey(canonicalSession, realCwd),
		realCwd,
	};
}
