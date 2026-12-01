import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ activeStatus: vi.fn(), runUpdate: vi.fn(), checkForUpdate: vi.fn(), ensureStartupCheck: vi.fn(), recordCheck: vi.fn(), markUpdated: vi.fn() }));
vi.mock("../src/lib/agent-manager", () => ({ activeStatus: mocks.activeStatus }));
vi.mock("../src/lib/update-service", () => ({
	runUpdate: mocks.runUpdate,
	checkForUpdate: mocks.checkForUpdate,
	UpdateBusyError: class UpdateBusyError extends Error {},
}));

vi.mock("../src/lib/update/startup-check", () => ({ ensureStartupCheck: mocks.ensureStartupCheck, recordCheck: mocks.recordCheck, markUpdated: mocks.markUpdated }));

import { GET, POST } from "../src/app/api/update/route";

function request(body: unknown) {
	return new Request("http://127.0.0.1/api/update", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.activeStatus.mockReturnValue({});
	mocks.runUpdate.mockResolvedValue({ version: "2.0.0", needsRestart: true, buildDir: ".next-releases/test", buildId: "new" });
	mocks.checkForUpdate.mockResolvedValue({ current: "1.0.0", latest: "2.0.0", canUpdate: true });
});

describe("update API input and maintenance guard", () => {
	it.each([null, [], "piweb", 42, true, {}, { target: "shell", action: "update" }, { target: "pi", action: "install arbitrary" }])("rejects invalid body %j before touching update state", async (body) => {
		const response = await POST(request(body));
		expect(response.status).toBe(400);
		expect((await response.json()).success).toBe(false);
		expect(mocks.runUpdate).not.toHaveBeenCalled();
		expect(mocks.checkForUpdate).not.toHaveBeenCalled();
	});

	it("returns 400 for malformed JSON rather than an internal error", async () => {
		const response = await POST(new Request("http://127.0.0.1/api/update", { method: "POST", body: "{invalid" }));
		expect(response.status).toBe(400);
		expect(mocks.runUpdate).not.toHaveBeenCalled();
	});

	it("refuses updates while any session is streaming without starting a release", async () => {
		mocks.activeStatus.mockReturnValue({ a: { streaming: false }, b: { streaming: true } });
		const response = await POST(request({ target: "piweb", action: "update" }));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ success: false, error: expect.stringContaining("会话"), errorCode: "UPDATE_BUSY" });
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(mocks.runUpdate).not.toHaveBeenCalled();
	});

	it("provides a live idle recheck to the service and reports newly started sessions as busy", async () => {
		mocks.activeStatus.mockReturnValueOnce({}).mockReturnValue({ a: { streaming: true } });
		mocks.runUpdate.mockImplementation(async (_target, { assertIdle }) => { await assertIdle(); return {}; });
		const response = await POST(request({ target: "pi", action: "update" }));
		expect(response.status).toBe(409);
		expect((await response.json()).success).toBe(false);
	});

	it("does not mark a failed build successful and returns ready metadata only after completion", async () => {
		mocks.runUpdate.mockRejectedValueOnce(new Error("build failed"));
		const failed = await POST(request({ target: "piweb", action: "update" }));
		expect(failed.status).toBe(500);
		expect(await failed.json()).toEqual({ success: false, error: "更新失败，请检查网络和安装状态后重试。", errorCode: "REQUEST_FAILED" });
		expect(failed.headers.get("cache-control")).toBe("no-store");
		const ready = await POST(request({ target: "piweb", action: "update" }));
		expect(ready.status).toBe(200);
		expect(await ready.json()).toMatchObject({ success: true, data: { needsRestart: true, buildDir: ".next-releases/test", buildId: "new" } });
	});

	it("checks versions without trying to update or interrupt a running session", async () => {
		mocks.activeStatus.mockReturnValue({ a: { streaming: true } });
		const response = await POST(request({ target: "pi", action: "check" }));
		expect(response.status).toBe(200);
		expect(mocks.checkForUpdate).toHaveBeenCalledWith("pi");
		expect(mocks.runUpdate).not.toHaveBeenCalled();
	});
});

describe("startup update results", () => {
	it("returns a safe noncached failure when reading startup results fails", async () => {
		mocks.ensureStartupCheck.mockRejectedValueOnce(new Error("private-server C:\\private-server\\auth.json secret-token npm --config=private-server"));
		const response = await GET();
		expect(response.status).toBe(500);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ success: false, error: "更新状态暂时无法读取，请稍后重试。", errorCode: "REQUEST_FAILED" });
	});
	it("retains OS error categories without exposing failed update commands or paths", async () => {
		mocks.checkForUpdate.mockRejectedValueOnce(Object.assign(new Error("npm failed at C:\\private-server\\config secret-token"), { code: "EACCES" }));
		const response = await POST(request({ target: "pi", action: "check" }));
		expect(response.status).toBe(500);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ success: false, error: "没有权限访问请求的资源。", errorCode: "EACCES" });
	});
	it("GET returns the startup check (waiting for it) and is never cached", async () => {
		mocks.ensureStartupCheck.mockResolvedValue({ startId: "start-1", results: { piweb: { current: "1.0.0", latest: "2.0.0", canUpdate: true, selfUpdate: true } } });
		const response = await GET();
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ success: true, data: { startId: "start-1", results: { piweb: { current: "1.0.0", latest: "2.0.0", canUpdate: true, selfUpdate: true } } } });
	});

	it("GET without a startup check (PI_WEB_UPDATE_CHECK=0) leaves the page on manual checks", async () => {
		mocks.ensureStartupCheck.mockResolvedValue(null);
		expect(await (await GET()).json()).toEqual({ success: true, data: { startId: null, results: {} } });
	});

	it("manual checks and finished updates rewrite the cached result; failures do not", async () => {
		await POST(request({ target: "pi", action: "check" }));
		expect(mocks.recordCheck).toHaveBeenCalledWith("pi", { current: "1.0.0", latest: "2.0.0", canUpdate: true });
		mocks.runUpdate.mockRejectedValueOnce(new Error("build failed"));
		await POST(request({ target: "piweb", action: "update" }));
		expect(mocks.markUpdated).not.toHaveBeenCalled();
		await POST(request({ target: "piweb", action: "update" }));
		expect(mocks.markUpdated).toHaveBeenCalledWith("piweb", "2.0.0");
	});

	it("skips markUpdated for deferred launcher updates and exposes/clears deferredUpdateError", async () => {
		const previousError = process.env.PIWEB_DEFERRED_UPDATE_ERROR;
		try {
			mocks.runUpdate.mockResolvedValueOnce({ version: "2.0.0", needsRestart: true, deferredUpdate: true, buildDir: ".next", buildId: "" });
			const updateRes = await POST(request({ target: "piweb", action: "update" }));
			expect(updateRes.status).toBe(200);
			expect(await updateRes.json()).toMatchObject({ success: true, data: { version: "2.0.0", deferredUpdate: true } });
			expect(mocks.markUpdated).not.toHaveBeenCalled();

			process.env.PIWEB_DEFERRED_UPDATE_ERROR = "后台自动安装新版失败，已恢复原服务";
			mocks.ensureStartupCheck.mockResolvedValue({ startId: "start-recovery", results: {} });
			const getRes = await GET();
			expect(await getRes.json()).toMatchObject({ success: true, data: { startId: "start-recovery", deferredUpdateError: "后台自动安装新版失败，已恢复原服务" } });

			await POST(request({ target: "piweb", action: "check" }));
			expect(process.env.PIWEB_DEFERRED_UPDATE_ERROR).toBeUndefined();
		} finally {
			if (previousError === undefined) delete process.env.PIWEB_DEFERRED_UPDATE_ERROR;
			else process.env.PIWEB_DEFERRED_UPDATE_ERROR = previousError;
		}
	});
});
