import { assertTerminalRequestScope, jsonOk, jsonTerminalError, parseJsonBody } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		await assertTerminalRequestScope(req, id);
		return jsonOk(await getTerminalManager().snapshot(id));
	} catch (error) {
		return jsonTerminalError(error, "读取终端画面失败，请重试。");
	}
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const body = await parseJsonBody(req);
		await assertTerminalRequestScope(req, id, body);
		const title = typeof body.title === "string" ? body.title : "";
		return jsonOk({ terminal: getTerminalManager().rename(id, title) });
	} catch (error) {
		return jsonTerminalError(error, "重命名终端失败，请重试。");
	}
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		await assertTerminalRequestScope(req, id);
		return jsonOk({ closed: getTerminalManager().close(id) });
	} catch (error) {
		return jsonTerminalError(error, "关闭终端失败，请重试。");
	}
}
