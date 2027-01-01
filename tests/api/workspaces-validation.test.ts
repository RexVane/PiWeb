/**
 * J-ISSUE-03：工作区别名（rename/add 的 name）无长度上限，100,000 字符会被持久化。
 * 修复：route 层超过 1000 字符直接 400；正常长度不误伤。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/workspaces/route";
import { NO_WORKSPACE_CWD } from "@/lib/no-workspace";
import * as workspaceStore from "@/lib/workspace-store";

function post(body: unknown): Promise<Response> {
	return POST(new Request("http://127.0.0.1/api/workspaces", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
}

describe("/api/workspaces alias length validation", () => {
	it("rejects a 100,000 character alias on rename with 400", async () => {
		const response = await post({ action: "rename", path: "C:\\project", name: "N".repeat(100_000) });
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.success).toBe(false);
		expect(body.errorCode).toBe("VALIDATION_ERROR");
		expect(body.error).toContain("too long");
	});

	it("rejects an over-long alias on add too", async () => {
		const response = await post({ action: "add", path: "C:\\project", name: "N".repeat(1001) });
		expect(response.status).toBe(400);
		expect((await response.json()).errorCode).toBe("VALIDATION_ERROR");
	});

	it("does not reject an alias at the 1000-character limit as over-long", async () => {
		// 只带 name 不带 path：长度检查通过后应报 missing path，而不是 workspace name is too long
		const response = await post({ action: "rename", name: "N".repeat(1000) });
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toBe("missing path");
	});
});

describe("/api/workspaces registerCwds & strict boundary validation", () => {
	it("rejects unregistered directories in registerCwds under PIWEB_FS_STRICT_WORKSPACES=1", async () => {
		const prevStrict = process.env.PIWEB_FS_STRICT_WORKSPACES;
		const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-ws-strict-"));
		try {
			const agentDir = path.join(root, "agent");
			const forbiddenDir = path.join(root, "forbidden");
			await fs.mkdir(agentDir, { recursive: true });
			await fs.mkdir(forbiddenDir, { recursive: true });
			process.env.PI_CODING_AGENT_DIR = agentDir;
			process.env.PIWEB_FS_STRICT_WORKSPACES = "1";

			const response = await post({ action: "registerCwds", cwds: [forbiddenDir] });
			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.success).toBe(false);
		} finally {
			if (prevStrict === undefined) delete process.env.PIWEB_FS_STRICT_WORKSPACES;
			else process.env.PIWEB_FS_STRICT_WORKSPACES = prevStrict;
			if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	it("rejects scratch sentinel and over-sized arrays in registerCwds", async () => {
		const sentinelRes = await post({ action: "registerCwds", cwds: [NO_WORKSPACE_CWD] });
		expect(sentinelRes.status).toBe(400);

		const tooManyRes = await post({ action: "registerCwds", cwds: Array.from({ length: 201 }, (_, i) => `/tmp/w-${i}`) });
		expect(tooManyRes.status).toBe(400);
	});
});

describe("/api/workspaces native folder picker loopback detection", () => {
	beforeEach(() => {
		vi.stubEnv("PI_WEB_LISTEN_HOST", "127.0.0.1");
		vi.stubEnv("PI_WEB_REQUIRE_LOCAL_AUTH", "");
		vi.stubEnv("PI_WEB_PUBLIC_URL", "");
		vi.stubEnv("PI_WEB_TRUSTED_HOSTS", "");
		vi.stubEnv("PI_WEB_ALLOWED_HOSTS", "");
	});
	afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

	it("invokes pickFolderNative on a direct local request", async () => {
		const spy = vi.spyOn(workspaceStore, "pickFolderNative").mockResolvedValueOnce({ path: "D:\\proj\\demo", canceled: false });
		try {
			const res = await POST(new Request("http://127.0.0.1:30141/api/workspaces", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					host: "127.0.0.1:30141",
				},
				body: JSON.stringify({ action: "pickDirectory" }),
			}));
			expect(res.status).toBe(200);
			const body = await res.json();
			expect(body).toEqual({ success: true, data: { path: "D:\\proj\\demo", canceled: false } });
			expect(spy).toHaveBeenCalledWith("source");
		} finally {
			spy.mockRestore();
		}
	});

	it.each([
		["PI_WEB_LISTEN_HOST", "0.0.0.0"],
		["PI_WEB_REQUIRE_LOCAL_AUTH", "1"],
		["PI_WEB_PUBLIC_URL", "https://pi.example.com"],
		["PI_WEB_TRUSTED_HOSTS", "localhost,pi.example.com"],
		["PI_WEB_ALLOWED_HOSTS", "pi.example.com"],
	])("does not open a native picker for a loopback Host when %s disables direct access", async (name, value) => {
		vi.stubEnv(name, value);
		const picker = vi.spyOn(workspaceStore, "pickFolderNative").mockResolvedValue({ path: null, canceled: true });
		for (const action of ["pick", "pickDirectory"]) {
			const response = await post({ action });
			expect(await response.json()).toEqual({ success: true, data: { path: null, canceled: false, remote: true } });
		}
		expect(picker).not.toHaveBeenCalled();
	});

	it("falls back to remote directory browser for proxied or tunnelled requests", async () => {
		const spy = vi.spyOn(workspaceStore, "pickFolderNative").mockResolvedValue({ path: null, canceled: true });
		try {
			for (const headers of [
				{ "x-piweb-remote": "1" },
				{ "x-forwarded-for": "192.168.1.25" },
				{ "x-forwarded-for": "127.0.0.1, 203.0.113.10" },
				{ "cf-connecting-ip": "203.0.113.11" },
				{ forwarded: "for=127.0.0.1" },
				{ "x-forwarded-host": "127.0.0.1:30141" },
				{ "x-forwarded-host": "demo.trycloudflare.com", "x-forwarded-proto": "https" },
			] as Record<string, string>[]) {
				const res = await POST(new Request("http://127.0.0.1:30141/api/workspaces", {
					method: "POST",
					headers: { "content-type": "application/json", host: "127.0.0.1:30141", ...headers },
					body: JSON.stringify({ action: "pickDirectory" }),
				}));
				expect(res.status).toBe(200);
				expect(await res.json()).toEqual({ success: true, data: { path: null, canceled: false, remote: true } });
			}
			expect(spy).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});
});
