import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { isSafeOrigin } from "@/lib/auth";
import { getBoardOverview } from "@/lib/kettu-board";
import { BoundaryError } from "@/lib/path-security";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/**
 * 看板概览接口：GET /api/board?cwd=<工作区路径>[&force=1]
 *
 * 返回本地 Git 摘要（含增删行统计）与 GitHub open PR/Issue 状态。
 * 与 /api/git 一样会起本地子进程并返回仓库信息，GET 也做跨站校验（无 Origin 的 curl/服务端调用照旧放行）。
 */
export async function GET(req: Request) {
	if (!isSafeOrigin(req)) {
		return NextResponse.json({ success: false, error: "cross-origin request rejected" }, { status: 403, headers });
	}
	const url = new URL(req.url);
	const cwd = url.searchParams.get("cwd");
	const force = url.searchParams.get("force") === "1";
	try {
		const data = await getBoardOverview(cwd, force ? { force: true } : undefined);
		return NextResponse.json({ success: true, data }, { headers });
	} catch (err: unknown) {
		if (err instanceof BoundaryError) {
			return NextResponse.json({ success: false, ...apiError(err) }, { status: 400, headers });
		}
		return NextResponse.json({ success: false, ...apiError(err) }, { status: 500, headers });
	}
}
