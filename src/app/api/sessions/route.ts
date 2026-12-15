import { createHash } from "node:crypto";
import { after, NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { sortArchivedSessions } from "@/lib/archived-sessions-sort";
import * as sessionReader from "@/lib/session-reader";
import type { SessionSummary } from "@/lib/types";
import { getLoadedActiveStatus } from "@/lib/active-session-registry";
import { resolveNoWorkspaceDir } from "@/lib/no-workspace-server";
import { samePath } from "@/lib/path-boundary";
import { canonicalWorkspacePath, findMissingWorkspaces, getWorkspaceRegistry, type WorkspaceRegistrySnapshot } from "@/lib/workspace-store";
import path from "node:path";

export const dynamic = "force-dynamic";

interface PreparedSessionView {
	at: number;
	visible: SessionSummary[];
	workspaceRegistry: WorkspaceRegistrySnapshot;
	recentCwds: string[];
}

const PREPARED_VIEW_TTL_MS = 1200;
const PREPARED_VIEW_MAX = 8;
const preparedViews = new Map<string, PreparedSessionView>();

function keyOfPath(value: string): string {
	const resolved = path.resolve(value);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function buildPreparedView(
	listed: readonly SessionSummary[],
	baseRegistry: WorkspaceRegistrySnapshot,
	noWorkspaceDir: string,
	scope: string | null,
): Promise<Omit<PreparedSessionView, "at">> {
	// canonicalWorkspacePath 是异步的：必须在这里解析完再放进响应，否则 JSON 会把
	// Promise 序列化成 `{}`（侧栏随后在 cwd.replace 上崩溃）。
	const cwds = new Map(await Promise.all(
		[...new Set(listed.map((session) => session.cwd))].map(async (cwd) => [cwd, await canonicalWorkspacePath(cwd)] as const),
	));
	const isScratchCwd = (cwd: string) => Boolean(cwd) && samePath(cwd, noWorkspaceDir);
	const mapSessionCwd = (cwd: string) => {
		const resolved = cwds.get(cwd) ?? cwd;
		return isScratchCwd(resolved) ? "" : resolved;
	};
	// CLI 会话头保留启动时的符号链接拼写；只统一列表身份，不改原始 JSONL。
	// 「不在文件夹中工作」的受管 scratch 目录对侧栏映射为空 cwd（自然归入未分组，不污染工作区列表）。
	const sessions = listed.map((session) => ({ ...session, cwd: mapSessionCwd(session.cwd) }));
	const recentCwds = sessions.slice(0, 1).map((session) => session.cwd).filter(Boolean);
	// CLI-discovered workspaces belong in this response without forcing a
	// GET request to acquire a write lock or modify the user's registry.
	const removed = new Set(baseRegistry.removedWorkspaces.map(keyOfPath));
	const workspaces = baseRegistry.workspaces.filter((cwd) => !isScratchCwd(cwd));
	const known = new Set(workspaces.map(keyOfPath));
	for (const session of sessions) {
		if (session.cwd && !isScratchCwd(session.cwd) && !removed.has(keyOfPath(session.cwd)) && !known.has(keyOfPath(session.cwd))) {
			known.add(keyOfPath(session.cwd));
			workspaces.push(session.cwd);
		}
	}
	const workspaceRegistry: WorkspaceRegistrySnapshot = { ...baseRegistry, workspaces };
	const archived = new Set(workspaceRegistry.archivedSessions.map(keyOfPath));
	const visible = scope === "only"
		? sortArchivedSessions(
			sessions.filter((session) => archived.has(keyOfPath(session.path))),
			workspaceRegistry.archivedAt,
			workspaceRegistry.archivedSessions,
		)
		: scope === "exclude" ? sessions.filter((session) => !archived.has(keyOfPath(session.path))) : sessions;
	return { visible, workspaceRegistry, recentCwds };
}

function getSnapshotReader(): typeof sessionReader.listSessionsSnapshot | undefined {
	try {
		return typeof sessionReader.listSessionsSnapshot === "function" ? sessionReader.listSessionsSnapshot : undefined;
	} catch {
		return undefined;
	}
}

export async function GET(req: Request) {
	try {
		const params = new URL(req.url).searchParams;
		const q = params.get("q") ?? undefined;
		const offset = params.has("offset") ? Number(params.get("offset")) : 0;
		const limit = params.has("limit") ? Number(params.get("limit")) : null;
		if (!Number.isSafeInteger(offset) || offset < 0 || (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500))) {
			return NextResponse.json({ success: false, error: "invalid session pagination", errorCode: "VALIDATION_ERROR" }, { status: 400, headers: { "Cache-Control": "no-store" } });
		}
		const scope = params.get("archived");
		const [noWorkspaceDir, baseRegistry] = await Promise.all([resolveNoWorkspaceDir(), getWorkspaceRegistry()]);

		let view: Omit<PreparedSessionView, "at">;
		const snapshotReader = getSnapshotReader();
		if (snapshotReader) {
			const snapshot = await snapshotReader(q);
			const registryHash = createHash("sha1").update(JSON.stringify(baseRegistry)).digest("base64url");
			const cacheKey = `${snapshot.source}\0${snapshot.version}\0${q ?? ""}\0${scope ?? ""}\0${noWorkspaceDir}\0${registryHash}`;
			const now = Date.now();
			const cached = preparedViews.get(cacheKey);
			if (cached && now - cached.at < PREPARED_VIEW_TTL_MS) {
				view = cached;
			} else {
				view = await buildPreparedView(snapshot.list, baseRegistry, noWorkspaceDir, scope);
				if (preparedViews.size >= PREPARED_VIEW_MAX) {
					const oldest = preparedViews.keys().next().value;
					if (oldest !== undefined) preparedViews.delete(oldest);
				}
				preparedViews.set(cacheKey, { ...view, at: now });
			}
		} else {
			// 测试局部 mock 仅提供 listSessions 时，不跨调用缓存，确保每次直接反映测试夹具状态。
			const listed = await sessionReader.listSessions(q);
			view = await buildPreparedView(listed, baseRegistry, noWorkspaceDir, scope);
		}

		// 深分页直接从已排序、已规范化且短缓存的 visible 切片（O(limit)），不再二次扫描或重复排序。
		const page = limit === null ? view.visible : view.visible.slice(offset, offset + limit);
		const nextOffset = limit !== null && offset + limit < view.visible.length ? offset + limit : null;
		// 仅在主侧栏首页拉取时检测活跃工作区存在性，跳过已移除工作区、归档管理和翻页切片。
		const missingWorkspaces = scope !== "only" && offset === 0
			? await findMissingWorkspaces(view.workspaceRegistry.workspaces)
			: undefined;
		const body = JSON.stringify({
			success: true,
			data: {
				sessions: page,
				running: getLoadedActiveStatus(),
				workspaceRegistry: view.workspaceRegistry,
				...(missingWorkspaces !== undefined ? { missingWorkspaces } : {}),
				noWorkspaceDir,
				...(limit !== null ? { total: view.visible.length, nextOffset } : {}),
			},
		});
		const etag = `"${createHash("sha1").update(body).digest("base64url")}"`;
		if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "private, no-cache" } });
		// Resource discovery can load extensions and read many source files. Start
		// it after a fresh 200 first-page sidebar response is sent, not on repeated
		// 304 checks, archived management, or deep-pagination follow-up slices.
		if (scope !== "only" && offset === 0) after(() => import("@/lib/agent-manager").then(({ warmSessionResources }) => warmSessionResources(view.recentCwds)));
		return new Response(body, { headers: { "Content-Type": "application/json; charset=utf-8", ETag: etag, "Cache-Control": "private, no-cache" } });
	} catch (err: any) {
		return NextResponse.json({ success: false, ...apiError(err, "会话列表读取失败，请重试。") }, { status: 500, headers: { "Cache-Control": "no-store" } });
	}
}
