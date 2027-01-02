import { assertTerminalRequestScope, jsonOk, jsonTerminalError, parseJsonBody } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const hasScope = req.headers.has("x-piweb-terminal-scope") || new URL(req.url).searchParams.has("scope");
		const body = !hasScope && req.body ? await parseJsonBody(req) : undefined;
		await assertTerminalRequestScope(req, id, body);
		const terminal = getTerminalManager().interrupt(id);
		return jsonOk({ terminal });
	} catch (error) {
		return jsonTerminalError(error, "中断终端命令失败，请重试。");
	}
}
