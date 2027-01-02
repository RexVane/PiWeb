import { assertTerminalRequestScope, jsonOk, jsonTerminalError, parseJsonBody, requireNonEmptyString, requireStringField } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const body = await parseJsonBody(req);
		await assertTerminalRequestScope(req, id, body);
		getTerminalManager().write(id, requireNonEmptyString(body, "attachmentId"), requireStringField(body, "data"));
		return jsonOk({ ok: true });
	} catch (error) {
		return jsonTerminalError(error, "发送终端输入失败，请重试。");
	}
}
