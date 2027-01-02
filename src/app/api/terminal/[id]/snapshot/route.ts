import { assertTerminalRequestScope, jsonOk, jsonTerminalError } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		await assertTerminalRequestScope(req, id);
		return jsonOk(await getTerminalManager().snapshot(id));
	} catch (error) {
		return jsonTerminalError(error, "读取终端快照失败，请重试。");
	}
}
