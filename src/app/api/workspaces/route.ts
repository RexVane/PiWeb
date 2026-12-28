import { NextResponse } from "next/server";
import {
	addWorkspace,
	archiveSession,
	findMissingWorkspaces,
	getRemovedWorkspaces,
	getWorkspaceRegistry,
	getWorkspaceRecoveryNotice,
	pickFolderNative,
	pinSession,
	registerCwds,
	removeWorkspace,
	setAlias,
	unarchiveSession,
	unpinSession,
} from "@/lib/workspace-store";
import { BoundaryError, resolveSessionPath, resolveWorkspacePath, strictWorkspaceModeEnabled } from "@/lib/path-security";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import { createVirtualWorkspaceDir, isNoWorkspaceDir } from "@/lib/no-workspace-server";
import { isLoopbackClientRequest } from "@/lib/web-auth";
import { apiError } from "@/lib/api-error";
import {
	FolderChangeRefusedError,
	archiveWorkspaceProject,
	changeWorkspaceFolder,
	checkWorkspaceFolderChange,
	describeFolderChangeRefusal,
	restoreArchivedProjectForSession,
} from "@/lib/workspace-change-folder";
import path from "node:path";

export const dynamic = "force-dynamic";

/** 工作区别名上限：过长的名字会被原样持久化进 web-workspaces.json，撑大注册表与前端渲染 */
const MAX_WORKSPACE_NAME_LENGTH = 1000;

function json(body: unknown, init: ResponseInit = {}) {
	const headers = new Headers(init.headers);
	headers.set("Cache-Control", "private, no-store");
	return NextResponse.json(body, { ...init, headers });
}

async function mutationResponse(data: Record<string, unknown>) {
	return json({ success: true, data: { ...data, ...await getWorkspaceRecoveryNotice() } });
}

async function archiveMutationResponse() {
	const { archivedSessions, archivedAt, error, errorCode, warning, recovery } = await getWorkspaceRegistry();
	return json({ success: true, data: { archivedSessions, archivedAt,
		...(error ? { error } : {}), ...(errorCode ? { errorCode } : {}),
		...(warning ? { warning } : {}), ...(recovery ? { recovery } : {}),
	} });
}

/**
 * 请求是否来自本机回环直连。
 * 原生文件夹对话框只会在运行 PiWeb 的那台机器上弹出，所以对手机/平板这类远程设备
 * 它等于没有反应——那种情况要让客户端改用应用内目录浏览器（/api/fs）。
 * 复用 web-auth 的 isLoopbackClientRequest：放行 Next.js 为本机回环连接自动注入的
 * x-forwarded-* 头，同时继续拦截局域网代理、隧道与外网转发请求。
 */
function isLoopbackRequest(req: Request): boolean {
	return isLoopbackClientRequest(req);
}

function isSafePathArg(value: string): boolean {
	return value.trim().length > 0 && value.length <= 4096 && !value.includes("\0");
}

export async function GET() {
	try {
		const registry = await getWorkspaceRegistry();
		const filtered: string[] = [];
		for (const cwd of registry.workspaces) {
			if (!(await isNoWorkspaceDir(cwd))) filtered.push(cwd);
		}
		const missingWorkspaces = await findMissingWorkspaces(filtered);
		return json({ success: true, data: { ...registry, workspaces: filtered, missingWorkspaces } });
	} catch (err: any) {
		return json({ success: false, ...apiError(err, "工作区记录读取失败，请重试。") }, { status: 500 });
	}
}

export async function POST(req: Request) {
	try {
		const body = (await req.json()) as {
			action:
				| "add"
				| "createVirtual"
				| "remove"
				| "pick"
				| "pickDirectory"
				| "rename"
				| "archiveSession"
				| "forgetSession"
				| "registerCwds"
				| "pinSession"
				| "unpinSession"
				| "changeFolderCheck"
				| "changeFolder"
				| "archiveProject";
			path?: string;
			to?: string;
			name?: string;
			cwds?: string[];
		};
		if (!body || typeof body !== "object" || Array.isArray(body)
			|| (body.path !== undefined && typeof body.path !== "string")
			|| (body.to !== undefined && typeof body.to !== "string")
			|| (body.name !== undefined && typeof body.name !== "string")
			|| (body.cwds !== undefined && (!Array.isArray(body.cwds) || body.cwds.some((cwd) => typeof cwd !== "string")))) {
			return json({ success: false, error: "invalid workspace action", errorCode: "VALIDATION_ERROR" }, { status: 400 });
		}
		if (typeof body.name === "string" && body.name.length > MAX_WORKSPACE_NAME_LENGTH) {
			return json({ success: false, error: "workspace name is too long", errorCode: "VALIDATION_ERROR" }, { status: 400 });
		}
		if (body.action === "pick" || body.action === "pickDirectory") {
			if (!isLoopbackRequest(req)) {
				// 远程设备：不弹主机上的对话框，让前端改用应用内目录浏览器。
				return json({ success: true, data: { path: null, canceled: false, remote: true } });
			}
			let r;
			try {
				r = await pickFolderNative(body.action === "pickDirectory" ? "source" : "workspace");
			} catch {
				// 无可用原生对话框或超时：保留在页面里选目录的入口。
				return json({ success: true, data: { path: null, canceled: false, browse: true } });
			}
			if (body.action === "pickDirectory") return json({ success: true, data: r });
			const registry = r.path ? await addWorkspace(await resolveWorkspacePath(r.path)) : null;
			return registry ? mutationResponse({ ...r, ...registry }) : json({ success: true, data: r });
		}
		if (body.action === "add") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			if (!isSafePathArg(body.path) || isNoWorkspaceSentinel(body.path.trim())) {
				return json({ success: false, error: "invalid workspace path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			}
			const resolved = await resolveWorkspacePath(body.path);
			if (await isNoWorkspaceDir(resolved)) {
				return json({ success: false, error: "cannot register scratch directory as workspace", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			}
			const added = await addWorkspace(resolved);
			const customName = body.name?.trim();
			if (customName && customName !== path.basename(resolved)) {
				const aliases = await setAlias(resolved, customName);
				return mutationResponse({ ...added, aliases, path: resolved });
			}
			return mutationResponse({ ...added, path: resolved });
		}
		if (body.action === "createVirtual") {
			if (strictWorkspaceModeEnabled()) {
				return json({ success: false, error: "virtual workspace creation is disabled in strict workspace mode", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			}
			const customName = body.name?.trim();
			if (!customName) return json({ success: false, error: "missing name", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const dir = await createVirtualWorkspaceDir(customName);
			const added = await addWorkspace(dir);
			const aliases = await setAlias(dir, customName);
			return mutationResponse({ ...added, aliases, path: dir });
		}
		if (body.action === "remove") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			if (!isSafePathArg(body.path)) return json({ success: false, error: "invalid workspace path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const r = await removeWorkspace(body.path);
			return mutationResponse(r);
		}
		if (body.action === "rename") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			if (!isSafePathArg(body.path)) return json({ success: false, error: "invalid workspace path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const aliases = await setAlias(body.path, body.name ?? "");
			return mutationResponse({ aliases });
		}
		if (body.action === "archiveSession") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const [{ encodeSessionId }, { disposeSessionPath }] = await Promise.all([import("@/lib/agent-paths"), import("@/lib/agent-manager")]);
			const sessionPath = await resolveSessionPath(encodeSessionId(body.path), { allowPending: true });
			// 归档即收工：会话随即从工作区消失，不能让它继续在后台跑（看不见却仍消耗 token）。
			// 只影响这一个会话，其它运行中的会话不受影响。
			await disposeSessionPath(sessionPath);
			await archiveSession(sessionPath);
			return await archiveMutationResponse();
		}
		if (body.action === "forgetSession") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const { encodeSessionId } = await import("@/lib/agent-paths");
			const sessionPath = await resolveSessionPath(encodeSessionId(body.path), { allowPending: true });
			// 取消归档 = 一次活动：记下恢复时间，自动归档在保留期内不会再把它收走。
			await unarchiveSession(sessionPath);
			// 若该项目曾因「归档项目」被隐藏，取消归档后自动把项目加回侧栏。
			await restoreArchivedProjectForSession(sessionPath);
			return await archiveMutationResponse();
		}
		if (body.action === "pinSession") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const { encodeSessionId } = await import("@/lib/agent-paths");
			const sessionPath = await resolveSessionPath(encodeSessionId(body.path), { allowPending: true });
			const pinnedSessions = await pinSession(sessionPath);
			return mutationResponse({ pinnedSessions });
		}
		if (body.action === "unpinSession") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const { encodeSessionId } = await import("@/lib/agent-paths");
			const sessionPath = await resolveSessionPath(encodeSessionId(body.path), { allowPending: true });
			const pinnedSessions = await unpinSession(sessionPath);
			return mutationResponse({ pinnedSessions });
		}
		if (body.action === "registerCwds") {
			if (!Array.isArray(body.cwds) || body.cwds.length > 200) {
				return json({ success: false, error: "invalid cwds", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			}
			const validated: string[] = [];
			for (const entry of body.cwds) {
				if (!isSafePathArg(entry) || isNoWorkspaceSentinel(entry.trim())) {
					throw new BoundaryError("invalid workspace path");
				}
				const resolved = await resolveWorkspacePath(entry);
				if (!(await isNoWorkspaceDir(resolved))) validated.push(resolved);
			}
			const workspaces = await registerCwds(validated);
			const removedWorkspaces = await getRemovedWorkspaces();
			return mutationResponse({ workspaces, removedWorkspaces });
		}
		if (body.action === "changeFolderCheck" || body.action === "changeFolder") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			if (typeof body.to !== "string" || !body.to.trim()) {
				return json({ success: false, error: "missing target folder", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			}
			if (!isSafePathArg(body.path) || !isSafePathArg(body.to)) {
				return json({ success: false, error: "invalid workspace path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			}
			if (body.action === "changeFolderCheck") {
				const check = await checkWorkspaceFolderChange(body.path, body.to);
				return json({ success: true, data: check });
			}
			try {
				const result = await changeWorkspaceFolder(body.path, body.to);
				return mutationResponse({ ...result });
			} catch (error) {
				if (error instanceof FolderChangeRefusedError) {
					return json({
						success: false,
						error: describeFolderChangeRefusal(error.refusal),
						errorCode: "FOLDER_CHANGE_REFUSED",
						refusal: error.refusal.reason,
					}, { status: 400 });
				}
				throw error;
			}
		}
		if (body.action === "archiveProject") {
			if (!body.path) return json({ success: false, error: "missing path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			if (!isSafePathArg(body.path)) return json({ success: false, error: "invalid workspace path", errorCode: "VALIDATION_ERROR" }, { status: 400 });
			const result = await archiveWorkspaceProject(body.path);
			return mutationResponse({ ...result });
		}
		return json({ success: false, error: "unknown action", errorCode: "VALIDATION_ERROR" }, { status: 400 });
	} catch (err: any) {
		return json(
			{ success: false, ...apiError(err, "工作区修改失败，请重试。") },
			{ status: err instanceof BoundaryError || err instanceof SyntaxError ? 400 : 500 },
		);
	}
}
