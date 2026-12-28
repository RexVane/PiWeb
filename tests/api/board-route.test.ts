/**
 * /api/board 路由行为：参数缺失 / BoundaryError → 400，正常返回 payload，其它异常 → 500，跨站请求 → 403。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ overview: vi.fn() }));
vi.mock("@/lib/kettu-board", () => ({ getBoardOverview: deps.overview }));

import { GET } from "@/app/api/board/route";
import type { BoardStatusPayload } from "@/lib/contracts/kettu-refresh";
import { BoundaryError } from "@/lib/path-security";

const HOST = "127.0.0.1:30141";

function request(path = "/api/board?cwd=%2Fproject", headers: Record<string, string> = {}): Request {
	return new Request(`http://${HOST}${path}`, { headers });
}

const PAYLOAD: BoardStatusPayload = {
	git: {
		available: true,
		isRepo: true,
		root: "/project",
		branch: "main",
		upstream: "origin/main",
		ahead: 1,
		behind: 0,
		detached: false,
		changesCount: 2,
		insertions: 12,
		deletions: 3,
	},
	items: [
		{
			key: "pr:https://github.com/acme/web/pull/1",
			kind: "pull",
			number: 1,
			title: "feat",
			url: "https://github.com/acme/web/pull/1",
			stateLabel: "就绪",
			tone: "success",
			head: "feat/x",
			base: "main",
			updatedAt: 1_700_000_000_000,
			priority: 25,
		},
	],
	githubRepo: "acme/web",
	fetchedAt: 1_700_000_000_000,
};

beforeEach(() => {
	vi.resetAllMocks();
	deps.overview.mockResolvedValue(PAYLOAD);
});

describe("/api/board GET", () => {
	it("returns the aggregated payload with no-store caching", async () => {
		const response = await GET(request("/api/board?cwd=%2Fproject"));
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ success: true, data: PAYLOAD });
		expect(deps.overview).toHaveBeenCalledWith("/project", undefined);
	});

	it("passes force=1 through to the overview service", async () => {
		const response = await GET(request("/api/board?cwd=%2Fproject&force=1"));
		expect(response.status).toBe(200);
		expect(deps.overview).toHaveBeenCalledWith("/project", { force: true });
	});

	it("returns 400 with { success: false, error } for missing cwd (BoundaryError)", async () => {
		deps.overview.mockRejectedValueOnce(new BoundaryError("invalid workspace path"));
		const response = await GET(request("/api/board"));
		expect(response.status).toBe(400);
		expect(response.headers.get("Cache-Control")).toContain("no-store");
		const body = (await response.json()) as { success: boolean; error: string; errorCode: string };
		expect(body).toMatchObject({ success: false, error: "invalid workspace path", errorCode: "VALIDATION_ERROR" });
		expect(deps.overview).toHaveBeenCalledWith(null, undefined);
	});

	it("returns 400 for a workspace outside the boundary", async () => {
		deps.overview.mockRejectedValueOnce(new BoundaryError("workspace not found"));
		const response = await GET(request("/api/board?cwd=%2Fmissing"));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ success: false, error: "workspace not found" });
	});

	it("returns 500 with a sanitized error for unexpected failures", async () => {
		deps.overview.mockRejectedValueOnce(new Error("boom at C:\\Users\\secret\\project"));
		const response = await GET(request("/api/board?cwd=%2Fproject"));
		expect(response.status).toBe(500);
		const body = (await response.json()) as { success: boolean; error: string; errorCode: string };
		expect(body).toEqual({ success: false, error: "请求失败，请重试。", errorCode: "REQUEST_FAILED" });
	});

	it("rejects cross-origin browser requests before running any subprocess", async () => {
		const response = await GET(request("/api/board?cwd=%2Fproject", { origin: "https://evil.test" }));
		expect(response.status).toBe(403);
		expect(deps.overview).not.toHaveBeenCalled();
	});
});
