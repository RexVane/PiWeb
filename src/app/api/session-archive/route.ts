import path from "node:path";
import { NextResponse } from "next/server";
import { encodeSessionId } from "@/lib/agent-paths";
import { apiError } from "@/lib/api-error";
import { AUTO_ARCHIVE_MAX_DAYS } from "@/lib/archive-policy";
import { BoundaryError, resolveSessionPath } from "@/lib/path-security";
import { runAutoArchiveScan } from "@/lib/session-auto-archive";
import { permanentlyDeleteSession } from "@/lib/session-reader";
import {
	forgetSession,
	getArchivedSessions,
	getAutoArchivePolicy,
	getWorkspaceRecoveryNotice,
	setAutoArchivePolicy,
} from "@/lib/workspace-store";

export const dynamic = "force-dynamic";

const keyOf = (value: string) => (process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value));

function json(body: unknown, init: ResponseInit = {}) {
	const headers = new Headers(init.headers);
	headers.set("Cache-Control", "private, no-store");
	return NextResponse.json(body, { ...init, headers });
}

const invalid = (error: string) => json({ success: false, error, errorCode: "VALIDATION_ERROR" }, { status: 400 });

/** 归档管理的服务端入口：自动归档策略，以及只对已归档会话开放的永久删除。 */
export async function GET() {
	try {
		return json({ success: true, data: { autoArchive: await getAutoArchivePolicy() } });
	} catch (err: any) {
		return json({ success: false, ...apiError(err, "归档设置读取失败，请重试。") }, { status: 500 });
	}
}

export async function POST(req: Request) {
	let fallback = "归档设置保存失败，请重试。";
	try {
		const body = (await req.json()) as { action?: unknown; path?: unknown; enabled?: unknown; olderThanDays?: unknown };
		if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("invalid archive action");
		if (body.action === "setAutoArchive") {
			if (typeof body.enabled !== "boolean") return invalid("invalid auto-archive switch");
			// 只拨动开关时不传天数，沿用已保存的值。
			const days = body.olderThanDays === undefined ? (await getAutoArchivePolicy()).olderThanDays : body.olderThanDays;
			if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > AUTO_ARCHIVE_MAX_DAYS) return invalid("invalid auto-archive retention");
			const autoArchive = await setAutoArchivePolicy({ enabled: body.enabled, olderThanDays: days });
			// 打开开关或改动保留时长后立刻扫一轮，不用等下一个定时点。
			const archivedNow = autoArchive.enabled ? (await runAutoArchiveScan()).length : 0;
			return json({ success: true, data: { autoArchive, archivedNow, ...await getWorkspaceRecoveryNotice() } });
		}
		if (body.action === "deleteForever") {
			if (typeof body.path !== "string" || !body.path) return invalid("missing path");
			fallback = "会话删除失败，原会话已保留。";
			const sessionPath = await resolveSessionPath(encodeSessionId(body.path), { allowPending: true });
			// 永久删除只对已归档的会话开放；侧栏等其它入口的删除仍然只进系统回收站。
			if (!(await getArchivedSessions()).some((archived) => keyOf(archived) === keyOf(sessionPath))) {
				return json({ success: false, error: "session is not archived", errorCode: "SESSION_NOT_ARCHIVED" }, { status: 409 });
			}
			try {
				const { getTerminalManager } = await import("@/lib/terminal-manager");
				getTerminalManager().closeForSession(sessionPath);
			} catch {
				/* ignore terminal cleanup failures during session deletion */
			}
			const { disposeSessionPath } = await import("@/lib/agent-manager");
			await disposeSessionPath(sessionPath);
			let warning = (await permanentlyDeleteSession(sessionPath))?.warning;
			try { await forgetSession(sessionPath); }
			catch { warning = "会话已永久删除，但会话列表状态未能全部更新，请刷新列表。"; }
			return json({ success: true, ...(warning ? { data: { warning, warningCode: "SESSION_DELETE_PARTIAL" } } : {}) });
		}
		return invalid("unknown action");
	} catch (err: any) {
		return json(
			{ success: false, ...apiError(err, fallback) },
			{ status: err instanceof BoundaryError || err instanceof SyntaxError ? 400 : 500 },
		);
	}
}
