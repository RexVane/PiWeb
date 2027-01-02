import { assertTerminalRequestScope, jsonOk, jsonTerminalError, parseJsonBody, requireNonEmptyString } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const body = await parseJsonBody(req);
		await assertTerminalRequestScope(req, id, body);
		return jsonOk(await getTerminalManager().attach(id, requireNonEmptyString(body, "attachmentId")));
	} catch (error) {
		return jsonTerminalError(error, "连接终端失败，请重试。");
	}
}
