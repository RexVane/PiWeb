import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { APP_ROOT } from "@/lib/app-root";
import type { McpUpsertInput } from "@/lib/contracts/marketplace-settings";
import { isMcpExposure, parseMcpImportInput } from "@/lib/mcp-import-parser";
import {
	enableBuiltinMcp,
	getMcpOAuthStatus,
	listMcpServers,
	logoutMcpOAuth,
	removeMcpServer,
	setMcpProjectOverride,
	startMcpOAuth,
	testMcpServer,
	toggleMcpServer,
	upsertMcpServer,
} from "@/lib/mcp-service";
import { BoundaryError, resolveWorkspacePath } from "@/lib/path-security";
import { ResourceRefreshError } from "@/lib/plugins-service";
import { redactSecrets } from "@/lib/secret-redaction";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
	return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function failure(error: unknown) {
	const result = apiError(error, "MCP 操作失败，请检查配置和文件权限后重试。");
	return json({ success: false, ...result, error: redactSecrets(result.error) }, error instanceof BoundaryError || error instanceof SyntaxError ? 400 : 500);
}

function fields(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new BoundaryError("请求参数必须是 JSON 对象。");
	return value as Record<string, unknown>;
}

function target({ name, scope }: Record<string, unknown>): Pick<McpUpsertInput, "name" | "scope"> {
	if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new BoundaryError("MCP 服务名称无效。");
	if (scope !== "user" && scope !== "project") throw new BoundaryError("MCP 作用域必须是 user 或 project。");
	return { name, scope };
}

export async function GET(req: Request) {
	try {
		const cwd = await resolveWorkspacePath(new URL(req.url).searchParams.get("cwd") || APP_ROOT);
		return json({ success: true, data: await listMcpServers(cwd) });
	} catch (error) { return failure(error); }
}

export async function POST(req: Request) {
	try {
		const { action, cwd: workspace = APP_ROOT, ...body } = fields(await req.json());
		const cwd = await resolveWorkspacePath(workspace);
		switch (action) {
			case "parse": {
				const raw = body.input ?? body.raw;
				if (typeof raw !== "string") throw new BoundaryError("缺少待解析的 MCP 输入。");
				return json({ success: true, data: { candidates: parseMcpImportInput(raw) } });
			}
			case "upsert": {
				const input = fields(body.input ?? body.server ?? body);
				const { transport } = input;
				if (transport !== "stdio" && transport !== "http") throw new BoundaryError("MCP 传输方式必须是 stdio 或 http。");
				await upsertMcpServer({ ...input, ...target(input), transport }, cwd);
				break;
			}
			case "toggle": {
				const { enabled, projectOverride } = body;
				if (typeof enabled !== "boolean" || (projectOverride !== undefined && typeof projectOverride !== "boolean")) {
					throw new BoundaryError("enabled 和 projectOverride 必须是布尔值。");
				}
				await toggleMcpServer({ ...target(body), enabled, projectOverride, cwd });
				break;
			}
			case "override": {
				const { name, scope } = target({ scope: "user", ...body });
				if (scope !== "user") throw new BoundaryError("只能覆盖用户作用域的 MCP 服务。");
				const { enabled, exposure } = body;
				if (enabled === undefined && exposure === undefined) throw new BoundaryError("项目覆盖需要指定 enabled 或 exposure。");
				if (enabled !== undefined && enabled !== null && typeof enabled !== "boolean") {
					throw new BoundaryError("项目覆盖的 enabled 必须是布尔值或 null。");
				}
				if (exposure !== undefined && exposure !== null && !isMcpExposure(exposure)) {
					throw new BoundaryError("项目覆盖的 exposure 必须是 codemode、deferred、direct、hidden 或 null。");
				}
				await setMcpProjectOverride({ name, cwd, enabled, exposure });
				break;
			}
			case "remove":
				return json({ success: true, data: { removed: await removeMcpServer({ ...target(body), cwd }) } });
			case "test":
				return json({ success: true, data: await testMcpServer({ ...target(body), cwd }) });
			case "oauthStart":
				return json({ success: true, data: await startMcpOAuth({ ...target(body), cwd }) });
			case "oauthStatus": {
				const { loginId } = body;
				if (typeof loginId !== "string" || !loginId.trim()) throw new BoundaryError("缺少有效的授权会话标识。");
				return json({ success: true, data: getMcpOAuthStatus(loginId) });
			}
			case "oauthLogout":
				return json({ success: true, data: { removed: await logoutMcpOAuth({ ...target(body), cwd }) } });
			case "enableBuiltin":
				await enableBuiltinMcp(cwd);
				break;
			default:
				throw new BoundaryError("未知的 MCP 操作。");
		}
		return json({ success: true, data: { applied: true } });
	} catch (error) {
		if (error instanceof ResourceRefreshError) {
			return json({ success: true, data: { applied: true, warning: "MCP 配置已保存，但刷新失败，请重载会话。" } });
		}
		return failure(error);
	}
}
