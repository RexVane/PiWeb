// @vitest-environment jsdom
/**
 * 市场四块面板（MCP / 扩展 / 技能 / 提示词模板）的响应解析兜底。
 *
 * 服务端在网关报错、鉴权失败或反向代理异常时会返回 HTML 错误页而不是 JSON：
 * 裸调 `response.json()` 会把 `SyntaxError: Unexpected token '<'` 直接抛到界面，
 * 用户看到的是解析异常而不是可读的错误文案。这里统一验证：解析失败 → 通用文案。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { McpServersPanel } from "@/components/marketplace/McpServersPanel";
import { PluginsSection } from "@/components/settings/PluginsSection";
import { SkillsSection } from "@/components/settings/SkillsSection";
import { PromptTemplatesSection } from "@/components/settings/PromptTemplatesSection";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

/** 反向代理挂掉时的典型响应：HTML 错误页 + 502。 */
function htmlErrorResponse(): Response {
	return new Response("<!doctype html><html><body><h1>502 Bad Gateway</h1></body></html>", {
		status: 502,
		headers: { "Content-Type": "text/html" },
	});
}

function stubHtmlError(): void {
	vi.stubGlobal("fetch", vi.fn(async () => htmlErrorResponse()));
}

describe("市场面板的 JSON 解析兜底", () => {
	it("MCP 服务器列表：HTML 错误页回落到「读取失败」", async () => {
		stubHtmlError();
		render(<McpServersPanel cwd="/ws" />);
		await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
		expect(screen.getByRole("alert").textContent).toContain("读取失败，请稍后重试。");
	});

	it("扩展列表：HTML 错误页回落到「操作失败」", async () => {
		stubHtmlError();
		render(<PluginsSection cwd="/ws" />);
		await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
		expect(screen.getByRole("status").textContent).toBe("操作失败");
	});

	it("技能列表：HTML 错误页回落到「操作失败」", async () => {
		stubHtmlError();
		render(<SkillsSection cwd="/ws" hideDesc />);
		await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
		expect(screen.getByRole("alert").textContent).toBe("操作失败");
	});

	it("提示词模板列表：HTML 错误页回落到「操作失败」", async () => {
		stubHtmlError();
		render(<PromptTemplatesSection cwd="/ws" />);
		await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
		expect(screen.getByRole("alert").textContent).toBe("操作失败");
	});
});
