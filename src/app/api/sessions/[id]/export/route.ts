import { NextResponse } from "next/server";
import { exportSession, getManaged } from "@/lib/agent-manager";
import { BoundaryError, resolveSessionPath } from "@/lib/path-security";
import { apiError } from "@/lib/api-error";
import { isSafeOrigin } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * 下载文件名：filename= 里放 ASCII 兜底，filename*= 按 RFC 6266/5987 放 UTF-8 原名。
 * 只写百分号编码的 filename= 时浏览器不解码，中文会话名下载下来就是一串 %E4%BD%A0…
 */
function attachmentDisposition(filename: string): string {
	const fallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "session";
	const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

type ExportContext = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: ExportContext) {
	if (!isSafeOrigin(req)) return NextResponse.json({ success: false, error: "cross-origin request rejected" }, { status: 403 });
	const url = new URL(req.url);
	const format = url.searchParams.get("format") === "html" ? "html" : "jsonl";
	const rawParam = url.searchParams.get("raw");
	if (rawParam === "1" || rawParam === "true") {
		return NextResponse.json({ success: false, error: "raw exports require an explicit POST request" }, { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } });
	}
	return download(context, format, false);
}

export async function POST(req: Request, context: ExportContext) {
	if (!isSafeOrigin(req)) return NextResponse.json({ success: false, error: "cross-origin request rejected" }, { status: 403 });
	let body: unknown;
	try { body = await req.json(); }
	catch { return NextResponse.json({ success: false, error: "invalid JSON body" }, { status: 400 }); }
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return NextResponse.json({ success: false, error: "invalid export request" }, { status: 400 });
	}
	const { format = "jsonl", raw = false } = body as { format?: unknown; raw?: unknown };
	if ((format !== "html" && format !== "jsonl") || typeof raw !== "boolean") {
		return NextResponse.json({ success: false, error: "invalid export format or raw flag" }, { status: 400 });
	}
	return download(context, format, raw);
}

async function download({ params }: ExportContext, format: "html" | "jsonl", raw: boolean) {
	const { id } = await params;
	try {
		// 与 /api/agent/[id] 同一种解析（allowPending 返回原写法而不是 realpath）：会话表按路径字符串做键，
		// ~/.pi 经过 junction / 符号链接时两种写法不同，导出 HTML 就会给同一个文件再起一个 agent
		const m = getManaged(await resolveSessionPath(id, { allowPending: true }));
		const { filename, content, contentType } = await exportSession(m, format, { raw });
		return new Response(content, {
			headers: {
				"Content-Type": `${contentType}; charset=utf-8`,
				"Content-Disposition": attachmentDisposition(filename),
				"Cache-Control": "no-store",
				...(raw ? {} : { "X-PiWeb-Redacted": "1" }),
			},
		});
	} catch (error) {
		return NextResponse.json(
			{ success: false, ...apiError(error, "会话导出失败，请稍后重试。") },
			{ status: error instanceof BoundaryError ? 400 : 500, headers: { "Cache-Control": "no-store" } },
		);
	}
}
