import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nextAfter = vi.hoisted(() => ({ callbacks: [] as Array<() => unknown> }));
vi.mock("next/server", async (original) => ({
	...(await original<typeof import("next/server")>()),
	after: (callback: () => unknown) => { nextAfter.callbacks.push(callback); },
}));
vi.mock("@/lib/agent-manager", () => ({
	disposeSessionPath: vi.fn(async (_sessionPath: string) => {}),
}));

import { POST } from "@/app/api/workspaces/route";
import { GET } from "@/app/api/sessions/route";
import { addWorkspace, getWorkspaceRegistry, setAlias } from "@/lib/workspace-store";
import { recycleFixture } from "../fixtures/recycle";

const keyOf = (value: string) => (process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value));

function post(body: unknown): Promise<Response> {
	return POST(new Request("http://127.0.0.1/api/workspaces", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
}

function getSessions(): Promise<Response> {
	return GET(new Request("http://localhost/api/sessions"));
}

async function writeSession(agentDir: string, name: string, cwd: string, text: string): Promise<string> {
	const dir = path.join(agentDir, "sessions", "route-proj");
	await fs.mkdir(dir, { recursive: true });
	const file = path.join(dir, name);
	const content = [
		JSON.stringify({ type: "session", id: name, timestamp: "2026-12-01T00:00:00.000Z", cwd }),
		JSON.stringify({ type: "message", timestamp: "2026-12-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text }], timestamp: 1_700_000_001_000 } }),
	].join("\n") + "\n";
	await fs.writeFile(file, content, "utf8");
	return file;
}

function tailAfterFirstLine(buffer: Buffer): Buffer {
	const idx = buffer.indexOf(0x0a);
	return idx >= 0 ? buffer.subarray(idx + 1) : Buffer.alloc(0);
}

describe("/api/workspaces changeFolder* & archiveProject actions", () => {
	let root: string;
	let agentDir: string;
	let proj: string;
	let other: string;
	let target: string;
	let firstSession: string;
	let previousAgentDir: string | undefined;

	beforeEach(async () => {
		previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-ws-project-actions-")));
		agentDir = path.join(root, "agent");
		proj = path.join(root, "proj");
		other = path.join(root, "other");
		target = path.join(root, "target");
		await fs.mkdir(agentDir);
		await fs.mkdir(proj);
		await fs.mkdir(other);
		await fs.mkdir(target);
		process.env.PI_CODING_AGENT_DIR = agentDir;
		nextAfter.callbacks = [];
		await addWorkspace(proj);
		await addWorkspace(other);
		await setAlias(proj, "别名项目");
		firstSession = await writeSession(agentDir, "first.jsonl", proj, "会话内容 body");
	});

	afterEach(async () => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await recycleFixture(root);
	});

	it("validates action payloads: invalid to type, missing fields, unsafe path, unknown action", async () => {
		const badTo = await post({ action: "changeFolderCheck", path: proj, to: 123 });
		expect(badTo.status).toBe(400);
		expect((await badTo.json()).errorCode).toBe("VALIDATION_ERROR");

		const missingTo = await post({ action: "changeFolderCheck", path: proj });
		expect(missingTo.status).toBe(400);
		expect((await missingTo.json()).error).toBe("missing target folder");

		const missingPath = await post({ action: "changeFolder", to: target });
		expect(missingPath.status).toBe(400);
		expect((await missingPath.json()).error).toBe("missing path");

		const unsafe = await post({ action: "changeFolder", path: proj, to: "bad\0path" });
		expect(unsafe.status).toBe(400);
		expect((await unsafe.json()).errorCode).toBe("VALIDATION_ERROR");

		const unknown = await post({ action: "notAnAction" });
		expect(unknown.status).toBe(400);
		expect((await unknown.json()).error).toBe("unknown action");

		const archiveNoPath = await post({ action: "archiveProject" });
		expect(archiveNoPath.status).toBe(400);
		expect((await archiveNoPath.json()).error).toBe("missing path");
	});

	it("checks and executes changeFolder, then refuses refused targets with FOLDER_CHANGE_REFUSED", async () => {
		const checkRes = await post({ action: "changeFolderCheck", path: proj, to: target });
		expect(checkRes.status).toBe(200);
		const checkBody = await checkRes.json();
		expect(checkBody.success).toBe(true);
		expect(checkBody.data).toMatchObject({
			from: proj,
			to: target,
			name: "别名项目",
			refusal: null,
			counts: { sessions: 1, archivedSessions: 0, runningSessions: 0 },
		});

		const before = await fs.readFile(firstSession);
		const changeRes = await post({ action: "changeFolder", path: proj, to: target });
		expect(changeRes.status).toBe(200);
		const changeBody = await changeRes.json();
		expect(changeBody.success).toBe(true);
		expect(changeBody.data.movedSessions).toBe(1);
		expect(changeBody.data.skippedSessions).toBe(0);
		expect(changeBody.data.from).toBe(proj);
		expect(changeBody.data.to).toBe(target);
		expect(changeBody.data.workspaces).toContain(target);
		expect(changeBody.data.workspaces).not.toContain(proj);
		expect(changeBody.data.aliases[keyOf(target)]).toBe("别名项目");
		expect(typeof changeBody.data.backupDir).toBe("string");

		const after = await fs.readFile(firstSession);
		expect(tailAfterFirstLine(after).equals(tailAfterFirstLine(before))).toBe(true);
		expect(JSON.parse(after.subarray(0, after.indexOf(0x0a)).toString("utf8")).cwd).toBe(target);

		const registry = await getWorkspaceRegistry();
		expect(registry.workspaces).toContain(target);
		expect(registry.workspaces).not.toContain(proj);

		const refusedMissing = await post({ action: "changeFolder", path: target, to: path.join(root, "missing") });
		expect(refusedMissing.status).toBe(400);
		const refusedMissingBody = await refusedMissing.json();
		expect(refusedMissingBody.success).toBe(false);
		expect(refusedMissingBody.errorCode).toBe("FOLDER_CHANGE_REFUSED");
		expect(refusedMissingBody.refusal).toBe("missing");
		expect(typeof refusedMissingBody.error).toBe("string");
		expect(refusedMissingBody.error.length).toBeGreaterThan(0);

		const refusedNotProject = await post({ action: "changeFolder", path: proj, to: other });
		expect(refusedNotProject.status).toBe(400);
		expect((await refusedNotProject.json()).refusal).toBe("not_project");
	});

	it("archives a project (hiding it from sessions registry) and restores it when one session is unarchived", async () => {
		const secondSession = await writeSession(agentDir, "second.jsonl", proj, "第二个会话");

		const archiveRes = await post({ action: "archiveProject", path: proj });
		expect(archiveRes.status).toBe(200);
		const archiveBody = await archiveRes.json();
		expect(archiveBody.success).toBe(true);
		expect(archiveBody.data.archivedCount).toBe(2);
		expect(archiveBody.data.archivedSessions).toEqual(expect.arrayContaining([firstSession, secondSession]));
		expect(archiveBody.data.workspaces).not.toContain(proj);
		expect(archiveBody.data.removedWorkspaces).toContain(proj);
		expect(Object.keys(archiveBody.data.archivedAt).length).toBe(2);
		expect((await fs.stat(proj)).isDirectory()).toBe(true);
		expect((await fs.stat(firstSession)).isFile()).toBe(true);

		// 会话列表响应里，项目被 removedWorkspaces 挡住，不再自动回填到侧栏工作区
		const hiddenList = await (await getSessions()).json();
		expect(hiddenList.success).toBe(true);
		expect(hiddenList.data.workspaceRegistry.workspaces).not.toContain(proj);
		expect(hiddenList.data.workspaceRegistry.removedWorkspaces).toContain(proj);
		expect(hiddenList.data.workspaceRegistry.archivedSessions).toEqual(expect.arrayContaining([firstSession, secondSession]));

		// 在归档管理里取消归档一个会话：项目重新回到列表工作区
		const unarchiveRes = await post({ action: "forgetSession", path: firstSession });
		expect(unarchiveRes.status).toBe(200);
		expect((await unarchiveRes.json()).success).toBe(true);

		const restoredList = await (await getSessions()).json();
		expect(restoredList.data.workspaceRegistry.workspaces).toContain(proj);
		expect(restoredList.data.workspaceRegistry.removedWorkspaces).not.toContain(proj);
		expect(restoredList.data.workspaceRegistry.archivedSessions).not.toContain(firstSession);
		expect(restoredList.data.workspaceRegistry.archivedSessions).toContain(secondSession);
		const restoredRegistry = await getWorkspaceRegistry();
		expect(restoredRegistry.workspaces).toContain(proj);
		expect(restoredRegistry.aliases[keyOf(proj)]).toBe("别名项目");
	});
});
