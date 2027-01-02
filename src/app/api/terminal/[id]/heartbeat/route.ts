import { assertTerminalRequestScope, jsonOk, jsonTerminalError, parseJsonBody, requireNonEmptyString } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const body = await parseJsonBody(req);
		await assertTerminalRequestScope(req, id, body);
		getTerminalManager().heartbeat(id, requireNonEmptyString(body, "attachmentId"));
		return jsonOk({ ok: true });
	} catch (error) {
		return jsonTerminalError(error, "心跳同步失败。");
	}
}
