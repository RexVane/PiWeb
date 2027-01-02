import { jsonOk, jsonTerminalError, parseJsonBody, requireFiniteNumber, requireStringField, resolveTerminalScope } from "@/lib/terminal-http";
import { getTerminalManager } from "@/lib/terminal-manager";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	try {
		const { searchParams } = new URL(req.url);
		const rawSession = searchParams.get("sessionPath") ?? "";
		const rawCwd = searchParams.get("cwd") ?? "";
		const { scopeKey, realCwd } = await resolveTerminalScope({ sessionPath: rawSession, cwd: rawCwd });
		const manager = getTerminalManager();
		const shells = manager.shells();
		return jsonOk({
			scopeKey,
			support: manager.support(),
			environment: manager.environment(realCwd),
			shells,
			defaultShell: shells[0] ?? null,
			terminals: scopeKey ? manager.list(scopeKey) : [],
			cleanup: manager.cleanupFailures().filter((failure) => failure.sessionPath === scopeKey),
		});
	} catch (error) {
		return jsonTerminalError(error, "读取终端列表失败，请重试。");
	}
}

export async function POST(req: Request) {
	try {
		const body = await parseJsonBody(req);
		const { scopeKey, realCwd } = await resolveTerminalScope({
			sessionPath: body.sessionPath,
			cwd: body.cwd,
			requireWorkspace: true,
		});
		const cols = requireFiniteNumber(body, "cols");
		const rows = requireFiniteNumber(body, "rows");
		const title = body.title === undefined ? undefined : requireStringField(body, "title");
		const id = typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined;
		const shellPath = typeof body.shellPath === "string" && body.shellPath.trim() ? body.shellPath.trim() : undefined;
		const terminal = getTerminalManager().create({
			id,
			sessionPath: scopeKey,
			cwd: realCwd,
			cols,
			rows,
			shellPath,
			title,
			launchedBy: { kind: "user" },
		});
		return jsonOk({ terminal }, 201);
	} catch (error) {
		return jsonTerminalError(error, "打开终端失败，请检查工作区目录与 shell 配置。");
	}
}
