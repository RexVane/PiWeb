/**
 * /api/session-archive：自动归档策略的读写，以及只对已归档会话开放的永久删除。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
	resolve: vi.fn(), archived: vi.fn(), policy: vi.fn(), setPolicy: vi.fn(), notice: vi.fn(), scan: vi.fn(),
	dispose: vi.fn(), remove: vi.fn(), forget: vi.fn(), closeTerminals: vi.fn(),
}));
vi.mock("@/lib/path-security", () => ({ BoundaryError: class BoundaryError extends Error {}, resolveSessionPath: deps.resolve }));
vi.mock("@/lib/workspace-store", () => ({
	forgetSession: deps.forget, getArchivedSessions: deps.archived, getAutoArchivePolicy: deps.policy,
	setAutoArchivePolicy: deps.setPolicy, getWorkspaceRecoveryNotice: deps.notice,
}));
vi.mock("@/lib/session-reader", () => ({ permanentlyDeleteSession: deps.remove }));
vi.mock("@/lib/agent-manager", () => ({ disposeSessionPath: deps.dispose }));
vi.mock("@/lib/terminal-manager", () => ({ getTerminalManager: () => ({ closeForSession: deps.closeTerminals }) }));
vi.mock("@/lib/session-auto-archive", () => ({ runAutoArchiveScan: deps.scan }));
import { BoundaryError } from "@/lib/path-security";
import { encodeSessionId } from "@/lib/agent-paths";
import { GET, POST } from "@/app/api/session-archive/route";

const SESSION = "/isolated/sessions/abc.jsonl";
const post = (body: unknown) => POST(new Request("http://127.0.0.1/api/session-archive", {
	method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body),
}));
/** 客户端发的是会话文件的原始路径；路由自己把它编成会话 ID 再解析。 */
const deleteForever = (path = SESSION) => post({ action: "deleteForever", path });

beforeEach(() => {
	vi.resetAllMocks();
	deps.resolve.mockResolvedValue(SESSION);
	deps.policy.mockResolvedValue({ enabled: false, olderThanDays: 30 });
	deps.setPolicy.mockImplementation(async (policy) => policy);
	deps.notice.mockResolvedValue({});
	deps.scan.mockResolvedValue([]);
	deps.archived.mockResolvedValue([]);
	deps.forget.mockResolvedValue([]);
});

describe("GET /api/session-archive", () => {
	it("returns the current policy without storing it", async () => {
		const response = await GET();
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ success: true, data: { autoArchive: { enabled: false, olderThanDays: 30 } } });
		expect(response.headers.get("Cache-Control")).toContain("no-store");
		expect(deps.setPolicy).not.toHaveBeenCalled();
	});

	it("reports a read failure without leaking local paths", async () => {
		deps.policy.mockRejectedValue(new Error("EACCES: C:\\private\\web-workspaces.json"));
		const response = await GET();
		expect(response.status).toBe(500);
		expect(JSON.stringify(await response.json())).not.toContain("private");
	});
});

describe("POST /api/session-archive setAutoArchive", () => {
	it.each([
		["{", "INVALID_JSON"], ["null", "VALIDATION_ERROR"], ["[]", "VALIDATION_ERROR"], ['{"action":"nope"}', "VALIDATION_ERROR"],
		['{"action":"setAutoArchive"}', "VALIDATION_ERROR"], ['{"action":"setAutoArchive","enabled":"yes"}', "VALIDATION_ERROR"],
		['{"action":"setAutoArchive","enabled":true,"olderThanDays":0}', "VALIDATION_ERROR"],
		['{"action":"setAutoArchive","enabled":true,"olderThanDays":366}', "VALIDATION_ERROR"],
		['{"action":"setAutoArchive","enabled":true,"olderThanDays":7.5}', "VALIDATION_ERROR"],
		['{"action":"setAutoArchive","enabled":true,"olderThanDays":"7"}', "VALIDATION_ERROR"],
		['{"action":"deleteForever"}', "VALIDATION_ERROR"], ['{"action":"deleteForever","path":42}', "VALIDATION_ERROR"],
	])("rejects %s without touching anything", async (body, errorCode) => {
		const response = await post(body);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ success: false, errorCode });
		expect(deps.setPolicy).not.toHaveBeenCalled();
		expect(deps.scan).not.toHaveBeenCalled();
		expect(deps.resolve).not.toHaveBeenCalled();
	});

	it("keeps the saved retention when only the switch is sent", async () => {
		deps.policy.mockResolvedValue({ enabled: false, olderThanDays: 7 });
		const response = await post({ action: "setAutoArchive", enabled: true });
		expect(await response.json()).toMatchObject({ success: true, data: { autoArchive: { enabled: true, olderThanDays: 7 }, archivedNow: 0 } });
		expect(deps.setPolicy).toHaveBeenCalledWith({ enabled: true, olderThanDays: 7 });
	});

	it("scans immediately when the switch is turned on and reports how many sessions were archived", async () => {
		deps.scan.mockResolvedValue([SESSION, "/isolated/sessions/def.jsonl"]);
		const response = await post({ action: "setAutoArchive", enabled: true, olderThanDays: 3 });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ success: true, data: { autoArchive: { enabled: true, olderThanDays: 3 }, archivedNow: 2 } });
		expect(deps.scan).toHaveBeenCalledOnce();
		expect(response.headers.get("Cache-Control")).toContain("no-store");
	});

	it("never scans when the switch is turned off", async () => {
		const response = await post({ action: "setAutoArchive", enabled: false, olderThanDays: 14 });
		expect(await response.json()).toMatchObject({ success: true, data: { autoArchive: { enabled: false, olderThanDays: 14 }, archivedNow: 0 } });
		expect(deps.scan).not.toHaveBeenCalled();
	});

	it("returns a validation error when the path of a session cannot be resolved", async () => {
		deps.resolve.mockRejectedValue(new BoundaryError("invalid session"));
		const response = await deleteForever();
		expect(response.status).toBe(400);
		expect(deps.dispose).not.toHaveBeenCalled();
	});
});

describe("POST /api/session-archive deleteForever", () => {
	it("refuses a session that is not archived and deletes nothing", async () => {
		deps.archived.mockResolvedValue(["/isolated/sessions/other.jsonl"]);
		const response = await deleteForever();
		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ success: false, error: "session is not archived", errorCode: "SESSION_NOT_ARCHIVED" });
		expect(deps.dispose).not.toHaveBeenCalled();
		expect(deps.remove).not.toHaveBeenCalled();
		expect(deps.forget).not.toHaveBeenCalled();
	});

	it("stops the session, deletes it for good, then forgets it — in that order", async () => {
		const order: string[] = [];
		deps.archived.mockResolvedValue([SESSION]);
		deps.dispose.mockImplementation(async () => { order.push("dispose"); });
		deps.remove.mockImplementation(async () => { order.push("delete"); });
		deps.forget.mockImplementation(async () => { order.push("forget"); });
		deps.closeTerminals.mockImplementation(() => { order.push("terminals"); });

		const response = await deleteForever();
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ success: true });
		expect(deps.resolve).toHaveBeenCalledWith(encodeSessionId(SESSION), { allowPending: true });
		expect(deps.closeTerminals).toHaveBeenCalledWith(SESSION);
		expect(order).toEqual(["terminals", "dispose", "delete", "forget"]);
	});

	it("does not delete or forget when the session cannot be stopped", async () => {
		deps.archived.mockResolvedValue([SESSION]);
		deps.dispose.mockRejectedValue(new Error("still writing"));
		const response = await deleteForever();
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({ success: false });
		expect(deps.remove).not.toHaveBeenCalled();
		expect(deps.forget).not.toHaveBeenCalled();
	});

	it("keeps the archive record when the file could not be deleted", async () => {
		deps.archived.mockResolvedValue([SESSION]);
		deps.remove.mockRejectedValue(new BoundaryError("Session file changed during deletion; nothing was deleted."));
		const response = await deleteForever();
		expect(response.status).toBe(400);
		expect(deps.forget).not.toHaveBeenCalled();
	});

	it("reports a partial success when attachments or the archive record could not be cleaned up", async () => {
		deps.archived.mockResolvedValue([SESSION]);
		deps.remove.mockResolvedValue({ warning: "附件未能回收" });
		deps.forget.mockRejectedValue(new Error("registry unavailable"));
		const response = await deleteForever();
		expect(await response.json()).toMatchObject({ success: true, data: { warningCode: "SESSION_DELETE_PARTIAL" } });
	});
});
