import { assertTerminalRequestScope, jsonOk, jsonTerminalError, parseJsonBody, requireFiniteNumber, requireNonEmptyString } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const body = await parseJsonBody(req);
		await assertTerminalRequestScope(req, id, body);
		getTerminalManager().resize(
			id,
			requireNonEmptyString(body, "attachmentId"),
			requireFiniteNumber(body, "cols"),
			requireFiniteNumber(body, "rows"),
		);
		return jsonOk({ ok: true });
	} catch (error) {
		return jsonTerminalError(error, "调整终端尺寸失败。");
	}
}
