import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { isSafeOrigin } from "@/lib/auth";
import { BoundaryError } from "@/lib/path-security";
import { FileLookupError, listWorkspaceDir, listWorkspaceIndex, openInEditor, parseUploadLength, readUploadFile, readWorkspaceFile, readWorkspaceImage, saveUploadStream } from "@/lib/files-service";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** 工作区文件浏览：?cwd=&path=（目录）；?read=1（文本）；?image=1（受保护图片）；?index=1（引用候选）。 */
export async function GET(req: Request) {
	if (!isSafeOrigin(req)) return NextResponse.json({ success: false, error: "cross-origin request rejected" }, { status: 403, headers });
	const url = new URL(req.url);
	try {
		if (url.searchParams.get("image") === "1") {
			const image = await readWorkspaceImage(url.searchParams.get("cwd"), url.searchParams.get("path"), url.searchParams.get("sourcePath"), url.searchParams.get("tree"));
			return new Response(Uint8Array.from(image.bytes), { headers: {
				"Content-Type": image.mimeType,
				"Content-Length": String(image.bytes.length),
				"Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff",
				"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
				"Referrer-Policy": "no-referrer",
			} });
		}
		if (url.searchParams.get("upload") === "1") {
			return NextResponse.json({ success: true, data: await readUploadFile(url.searchParams.get("path")) }, { headers });
		}
		if (url.searchParams.get("read") === "1") {
			return NextResponse.json({ success: true, data: await readWorkspaceFile(url.searchParams.get("cwd"), url.searchParams.get("path")) }, { headers });
		}
		if (url.searchParams.get("index") === "1") {
			return NextResponse.json({ success: true, data: await listWorkspaceIndex(url.searchParams.get("cwd")) }, { headers });
		}
		const listing = await listWorkspaceDir(url.searchParams.get("cwd"), url.searchParams.get("path"), url.searchParams.get("offset"), {
			namesOnly: url.searchParams.get("namesOnly") === "1",
		});
		return NextResponse.json({ success: true, data: listing }, { headers });
	} catch (err: any) {
		const failure = apiError(err);
		if (err instanceof FileLookupError) {
			return NextResponse.json({ success: false, ...failure, errorCode: err.code }, { status: err.code === "FILE_NOT_FOUND" ? 404 : 400, headers });
		}
		const status = err instanceof BoundaryError ? 400 : ["EACCES", "EPERM"].includes(failure.errorCode) ? 403 : 500;
		return NextResponse.json({ success: false, ...failure }, { status, headers });
	}
}

/** POST ?action=upload&name= streams bytes; POST { action: "open", cwd, path, line? } opens an editor. */
export async function POST(req: Request) {
	if (!isSafeOrigin(req)) return NextResponse.json({ success: false, error: "cross-origin request rejected" }, { status: 403, headers });
	try {
		const url = new URL(req.url);
		if (url.searchParams.get("action") === "upload") {
			const declared = req.headers.get("x-upload-size");
			const contentLength = req.headers.get("content-length");
			const expectedSize = parseUploadLength(declared ?? contentLength);
			if (declared !== null && contentLength !== null && parseUploadLength(contentLength) !== expectedSize) {
				throw new BoundaryError("conflicting upload sizes");
			}
			return NextResponse.json({ success: true, data: await saveUploadStream(url.searchParams.get("name"), req.body, expectedSize) }, { headers });
		}
		const reader = req.body?.getReader();
		if (!reader) throw new BoundaryError("missing request body");
		const chunks: Uint8Array[] = [];
		let length = 0;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				length += value.byteLength;
				if (length > 64 * 1024) throw new BoundaryError("request body too large");
				chunks.push(value);
			}
		} finally {
			await reader.cancel().catch(() => undefined);
			reader.releaseLock();
		}
		const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new BoundaryError("expected an object body");
		const body = parsed as { action?: string; cwd?: unknown; path?: unknown; line?: unknown; name?: unknown };
		if (body.action === "open") {
			return NextResponse.json({ success: true, data: await openInEditor(body.cwd, body.path, body.line) }, { headers });
		}
		return NextResponse.json({ success: false, error: "unknown action" }, { status: 400, headers });
	} catch (err: any) {
		return NextResponse.json(
			{ success: false, ...apiError(err) },
			{ status: err instanceof BoundaryError || err instanceof SyntaxError ? 400 : 500, headers },
		);
	}
}
