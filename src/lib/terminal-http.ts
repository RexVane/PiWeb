import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { encodeSessionId } from "@/lib/agent-paths";
import { BoundaryError, resolveSessionPath, resolveWorkspacePath } from "@/lib/path-security";
import { getTerminalManager, TerminalError } from "@/lib/terminal-manager";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";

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

export function assertTerminalRequestScope(req: Request, id: string, body?: Record<string, unknown>): void {
	getTerminalManager().assertScope(id, terminalRequestScope(req, body));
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
		? await resolveSessionPath(encodeSessionId(rawSession), { allowPending: true })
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
