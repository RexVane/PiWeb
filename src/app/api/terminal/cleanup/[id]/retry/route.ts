import { jsonOk, jsonTerminalError } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		return jsonOk({ retried: getTerminalManager().retryCleanup(id) });
	} catch (error) {
		return jsonTerminalError(error, "重试清理终端进程失败。");
	}
}
