import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: () => {} }));
import { NO_WORKSPACE_CWD } from "@/lib/no-workspace";
import { comparable } from "@/lib/path-boundary";
import { resolveWorkspacePath } from "@/lib/path-security";
import { POST as postWorkspaces } from "@/app/api/workspaces/route";
import { GET as getSessions } from "@/app/api/sessions/route";

describe("no-folder mode and virtual workspace creation", () => {
	let tempDir = "";
	let prevAgentDir: string | undefined;
	let prevStrict: string | undefined;

	beforeEach(async () => {
		prevAgentDir = process.env.PI_CODING_AGENT_DIR;
		prevStrict = process.env.PIWEB_FS_STRICT_WORKSPACES;
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-no-ws-"));
		process.env.PI_CODING_AGENT_DIR = path.join(tempDir, "agent");
	});

	afterEach(async () => {
		if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
		if (prevStrict === undefined) delete process.env.PIWEB_FS_STRICT_WORKSPACES;
		else process.env.PIWEB_FS_STRICT_WORKSPACES = prevStrict;
		await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
	});

	it("resolves NO_WORKSPACE_CWD to the managed scratch directory even in strict workspace mode", async () => {
		process.env.PIWEB_FS_STRICT_WORKSPACES = "1";
		const resolved = await resolveWorkspacePath(NO_WORKSPACE_CWD);
		const stat = await fs.stat(resolved);
		expect(stat.isDirectory()).toBe(true);
		expect(path.basename(resolved)).toBe("scratch");
	});

	it("creates a named virtual workspace without binding an existing local project folder", async () => {
		const res = await postWorkspaces(
			new Request("http://127.0.0.1/api/workspaces", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "createVirtual", name: "临时实验区" }),
			}),
		);
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.success).toBe(true);
		expect(typeof json.data.path).toBe("string");
		expect((await fs.stat(json.data.path)).isDirectory()).toBe(true);
		expect(json.data.workspaces).toContain(json.data.path);
		expect(json.data.aliases[comparable(json.data.path)]).toBe("临时实验区");
	});

	it("supports adding a local folder with a custom alias name in a single action", async () => {
		const project = path.join(tempDir, "my-folder");
		await fs.mkdir(project, { recursive: true });
		const res = await postWorkspaces(
			new Request("http://127.0.0.1/api/workspaces", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "add", path: project, name: "我的项目" }),
			}),
		);
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.success).toBe(true);
		expect(json.data.aliases[comparable(json.data.path)]).toBe("我的项目");
	});

	it("hides the managed scratch directory from workspaceRegistry and lists scratch sessions as ungrouped", async () => {
		const scratch = await resolveWorkspacePath(NO_WORKSPACE_CWD);
		const sessionDir = path.join(process.env.PI_CODING_AGENT_DIR!, "sessions", "--scratch--");
		await fs.mkdir(sessionDir, { recursive: true });
		const sessionFile = path.join(sessionDir, "scratch-1.jsonl");
		await fs.writeFile(
			sessionFile,
			[
				JSON.stringify({ type: "session", version: 3, id: "s-scratch", timestamp: "2026-12-14T00:00:00.000Z", cwd: scratch }),
				JSON.stringify({ type: "message", id: "u1", timestamp: "2026-12-14T00:00:01.000Z", message: { role: "user", content: "随便聊聊", timestamp: 1797200000000 } }),
			].join("\n") + "\n",
		);

		const res = await getSessions(new Request("http://127.0.0.1/api/sessions"));
		expect(res.status).toBe(200);
		const json = await res.json();
		expect(json.success).toBe(true);
		expect(json.data.workspaceRegistry.workspaces).not.toContain(scratch);
		expect(json.data.noWorkspaceDir).toBe(scratch);
		const found = (json.data.sessions as Array<{ path: string; cwd: string; firstMessage: string }>).find((s) => s.firstMessage === "随便聊聊");
		expect(found).toBeTruthy();
		expect(found!.cwd).toBe("");
	});
});
