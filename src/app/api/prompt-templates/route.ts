import { NextResponse } from "next/server";
import { BoundaryError, resolveWorkspacePath } from "@/lib/path-security";
import { APP_ROOT } from "@/lib/app-root";
import { apiError } from "@/lib/api-error";
import { SettingsWriteBusyError } from "@/lib/settings-write-lock";
import {
	createPromptTemplate,
	deletePromptTemplate,
	importPromptTemplates,
	isProjectPromptScopeTrusted,
	listPromptTemplates,
	previewDeletePromptTemplate,
	PromptTemplateConflictError,
	readPromptTemplate,
	setPromptTemplateDisabled,
	updatePromptTemplate,
} from "@/lib/prompt-templates-service";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

function failure(error: unknown) {
	const busy = error instanceof SettingsWriteBusyError;
	const conflict = error instanceof PromptTemplateConflictError;
	return NextResponse.json({
		success: false,
		...apiError(error, "提示词模板操作失败，请检查文件权限或稍后重试。"),
		...(conflict && error.conflicts ? { conflicts: error.conflicts } : {}),
	}, {
		status: busy || conflict ? 409 : error instanceof BoundaryError || error instanceof SyntaxError ? 400 : 500,
		headers: { ...headers, ...(busy ? { "Retry-After": String(error.retryAfterSeconds) } : {}) },
	});
}

function requireFilePath(filePath: unknown): string {
	if (typeof filePath !== "string" || !filePath || filePath.length > 4096) {
		throw new BoundaryError("Missing or invalid template path.");
	}
	return filePath;
}

function requireScope(scope: unknown): "user" | "project" {
	if (scope !== "user" && scope !== "project") throw new BoundaryError("Invalid template scope.");
	return scope;
}

export async function GET(req: Request) {
	try {
		const cwd = await resolveWorkspacePath(new URL(req.url).searchParams.get("cwd") || APP_ROOT);
		const templates = await listPromptTemplates(cwd);
		const projectTrusted = typeof isProjectPromptScopeTrusted === "function" ? isProjectPromptScopeTrusted(cwd) : true;
		return NextResponse.json({ success: true, data: { templates, projectTrusted } }, { headers });
	} catch (error) { return failure(error); }
}

export async function POST(req: Request) {
	try {
		const body: unknown = await req.json();
		if (!body || typeof body !== "object" || Array.isArray(body)) throw new BoundaryError("Expected an object body.");
		const {
			action,
			filePath,
			disabled,
			cwd: rawCwd,
			expectedPath,
			name,
			scope,
			content,
			overwrite,
			expectedOriginal,
			items,
		} = body as Record<string, unknown>;
		if (rawCwd !== undefined && typeof rawCwd !== "string") throw new BoundaryError("Invalid workspace path.");
		const cwd = await resolveWorkspacePath(rawCwd || APP_ROOT);
		let data: unknown;
		switch (action) {
			case "read":
				data = { content: await readPromptTemplate(requireFilePath(filePath), cwd) };
				break;
			case "toggle":
				if (typeof disabled !== "boolean") throw new BoundaryError("Missing disabled state.");
				data = await setPromptTemplateDisabled(requireFilePath(filePath), disabled, cwd);
				break;
			case "previewDelete":
				data = await previewDeletePromptTemplate(requireFilePath(filePath), cwd);
				break;
			case "delete":
				if (typeof expectedPath !== "string" || !expectedPath || expectedPath.length > 4096) throw new BoundaryError("Review the removal path before deleting.");
				data = await deletePromptTemplate(requireFilePath(filePath), cwd, expectedPath);
				break;
			case "create":
				if (typeof name !== "string" || typeof content !== "string") throw new BoundaryError("Missing template name or content.");
				if (overwrite !== undefined && typeof overwrite !== "boolean") throw new BoundaryError("Invalid overwrite flag.");
				data = await createPromptTemplate({ name, scope: requireScope(scope), content, cwd, overwrite: overwrite === true });
				break;
			case "update":
				if (typeof content !== "string") throw new BoundaryError("Missing template content.");
				if (expectedOriginal !== undefined && typeof expectedOriginal !== "string") throw new BoundaryError("Invalid expectedOriginal value.");
				data = await updatePromptTemplate({
					filePath: requireFilePath(filePath),
					content,
					cwd,
					...(expectedOriginal !== undefined ? { expectedOriginal } : {}),
				});
				break;
			case "import":
				if (!Array.isArray(items)) throw new BoundaryError("Missing templates to import.");
				if (overwrite !== undefined && typeof overwrite !== "boolean") throw new BoundaryError("Invalid overwrite flag.");
				data = await importPromptTemplates({
					scope: requireScope(scope),
					cwd,
					items: items as Array<{ name: string; content: string }>,
					overwrite: overwrite === true,
				});
				break;
			default:
				throw new BoundaryError("Unknown template action.");
		}
		return NextResponse.json({ success: true, data }, { headers });
	} catch (error) { return failure(error); }
}
