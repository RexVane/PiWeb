import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import type { MemoryConfig, MemoryLayer } from "@/lib/contracts/memory";
import { forgetMemory, listMemories, rememberMemory, undoMemory, updateMemory, updateMemoryConfig } from "@/lib/memory-service";
import { BoundaryError } from "@/lib/path-security";
import { SettingsWriteBusyError } from "@/lib/settings-write-lock";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

function success(data: unknown) {
	return NextResponse.json({ success: true, data }, { headers });
}

function failure(error: unknown) {
	const busy = error instanceof SettingsWriteBusyError;
	return NextResponse.json({ success: false, ...apiError(error, "记忆操作失败，请检查文件权限后重试。") }, {
		status: busy ? 409 : error instanceof BoundaryError || error instanceof SyntaxError ? 400 : 500,
		headers: busy ? { ...headers, "Retry-After": String(error.retryAfterSeconds) } : headers,
	});
}

function fields(body: unknown): Record<string, unknown> {
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new BoundaryError("请求参数必须是 JSON 对象。");
	return body as Record<string, unknown>;
}

function text(value: unknown): string {
	if (typeof value !== "string") throw new BoundaryError("缺少有效的记忆参数。");
	return value;
}

function scope({ layer, cwd }: Record<string, unknown>): { layer: MemoryLayer; cwd?: string } {
	if (layer !== "project" && layer !== "global") throw new BoundaryError("记忆层必须是 project 或 global。");
	if (cwd !== undefined && typeof cwd !== "string") throw new BoundaryError("工作区路径无效。");
	return { layer, cwd };
}

export async function GET(req: Request) {
	try {
		const params = new URL(req.url).searchParams;
		return success(await listMemories({ cwd: params.get("cwd") || undefined, query: params.get("q") ?? undefined }));
	} catch (error) { return failure(error); }
}

export async function POST(req: Request) {
	try {
		const body = fields(await req.json());
		switch (body.action) {
			case "config": {
				const patch = body.patch === undefined ? body : fields(body.patch);
				if (patch.enabled === undefined && patch.writeMode === undefined && patch.maxEntriesPerLayer === undefined) {
					throw new BoundaryError("请提供需要更新的记忆配置。");
				}
				return success({ config: await updateMemoryConfig(patch as Partial<MemoryConfig>) });
			}
			case "remember":
				return success(await rememberMemory({
					...scope(body), title: text(body.title), description: text(body.description), body: text(body.body), updatedBy: "user",
				}));
			case "update":
				return success(await updateMemory({
					...scope(body), id: text(body.id), updatedBy: "user",
					title: body.title === undefined ? undefined : text(body.title),
					description: body.description === undefined ? undefined : text(body.description),
					body: body.body === undefined ? undefined : text(body.body),
				}));
			case "forget":
				return success(await forgetMemory({ ...scope(body), id: text(body.id) }));
			case "undo":
				return success(await undoMemory(text(body.token)));
			default:
				throw new BoundaryError("未知的记忆操作。");
		}
	} catch (error) { return failure(error); }
}
