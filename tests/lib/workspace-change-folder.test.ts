import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	FolderChangeRefusedError,
	archiveWorkspaceProject,
	changeWorkspaceFolder,
	checkWorkspaceFolderChange,
	restoreArchivedProjectForSession,
	rewriteSessionHeaderCwd,
} from "@/lib/workspace-change-folder";
import {
	addWorkspace,
	archiveSession,
	getWorkspaceRegistry,
	pinSession,
	removeWorkspace,
	setAlias,
	unarchiveSession,
} from "@/lib/workspace-store";
import { registerActiveSessionRuntime } from "@/lib/active-session-registry";
import { listSessions } from "@/lib/session-reader";
import { recycleFixture } from "../fixtures/recycle";

const disposeMock = vi.hoisted(() => vi.fn(async (_sessionPath: string) => {}));
vi.mock("@/lib/agent-manager", () => ({ disposeSessionPath: disposeMock }));

const keyOf = (value: string) => (process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value));

function setActiveStatus(status: Record<string, { streaming: boolean; lastStep?: string }>) {
	registerActiveSessionRuntime({
		activeStatus: () => status,
		syncSessionsFromDisk: () => {},
	});
}

async function writeSessionFile(agentDir: string, name: string, cwd: string, bodyText: string, lineEnding = "\n"): Promise<string> {
	const dir = path.join(agentDir, "sessions", "proj");
	await fs.mkdir(dir, { recursive: true });
	const file = path.join(dir, name);
	const lines = [
		JSON.stringify({ type: "session", id: name, timestamp: "2026-12-01T00:00:00.000Z", cwd }),
		JSON.stringify({ type: "message", timestamp: "2026-12-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: bodyText }], timestamp: 1_700_000_001_000 } }),
		JSON.stringify({ type: "message", timestamp: "2026-12-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "中文回复 ✅ / 旧路径" }], timestamp: 1_700_000_002_000 } }),
	];
	await fs.writeFile(file, lines.join(lineEnding) + lineEnding, "utf8");
	return file;
}

function tailAfterFirstLine(buffer: Buffer): Buffer {
	const idx = buffer.indexOf(0x0a);
	return idx >= 0 ? buffer.subarray(idx + 1) : Buffer.alloc(0);
}

describe("workspace folder change / archive project", () => {
	let root: string;
	let agentDir: string;
	let proj: string;
	let other: string;
	let target: string;
	let inside: string;
	let previousAgentDir: string | undefined;

	beforeEach(async () => {
		previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-folder-change-")));
		agentDir = path.join(root, "agent");
		proj = path.join(root, "proj");
		other = path.join(root, "other");
		target = path.join(root, "target");
		inside = path.join(proj, "nested");
		await fs.mkdir(agentDir);
		await fs.mkdir(proj);
		await fs.mkdir(other);
		await fs.mkdir(target);
		await fs.mkdir(inside);
		process.env.PI_CODING_AGENT_DIR = agentDir;
		disposeMock.mockClear();
		setActiveStatus({});
		await addWorkspace(proj);
		await addWorkspace(other);
	});

	afterEach(async () => {
		setActiveStatus({});
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await recycleFixture(root);
	});

	it("refuses missing, same, inside, contains, unregistered and conflicting targets", async () => {
		const unregistered = path.join(root, "unregistered");
		await fs.mkdir(unregistered);
		const plainFile = path.join(root, "plain.txt");
		await fs.writeFile(plainFile, "not a folder", "utf8");

		expect((await checkWorkspaceFolderChange(proj, path.join(root, "gone"))).refusal?.reason).toBe("missing");
		expect((await checkWorkspaceFolderChange(proj, plainFile)).refusal?.reason).toBe("missing");
		expect((await checkWorkspaceFolderChange(proj, proj)).refusal?.reason).toBe("same");
		expect((await checkWorkspaceFolderChange(proj, inside)).refusal?.reason).toBe("inside");
		expect((await checkWorkspaceFolderChange(proj, root)).refusal?.reason).toBe("contains");
		expect((await checkWorkspaceFolderChange(unregistered, target)).refusal?.reason).toBe("not_project");
		expect((await checkWorkspaceFolderChange(proj, other)).refusal).toEqual({ reason: "project", conflictName: "other" });

		await setAlias(other, "另一个项目");
		expect((await checkWorkspaceFolderChange(proj, other)).refusal).toEqual({ reason: "project", conflictName: "另一个项目" });

		const ok = await checkWorkspaceFolderChange(proj, target);
		expect(ok.refusal).toBeNull();
		expect(ok.from).toBe(proj);
		expect(ok.to).toBe(target);
		expect(ok.name).toBe("proj");
	});

	it("counts sessions, archived sessions and running sessions, and refuses while a session is running", async () => {
		const first = await writeSessionFile(agentDir, "first.jsonl", proj, "第一条");
		const second = await writeSessionFile(agentDir, "second.jsonl", proj, "第二条");
		await archiveSession(second);
		await setAlias(proj, "我的项目");
		setActiveStatus({ [first]: { streaming: true, lastStep: "bash" } });

		const check = await checkWorkspaceFolderChange(proj, target);
		expect(check.name).toBe("我的项目");
		expect(check.counts).toEqual({ sessions: 2, archivedSessions: 1, runningSessions: 1 });
		expect(check.refusal).toEqual({ reason: "session_running" });

		const before = await fs.readFile(first);
		await expect(changeWorkspaceFolder(proj, target)).rejects.toBeInstanceOf(FolderChangeRefusedError);
		expect((await fs.readFile(first)).equals(before)).toBe(true);
		// 拒绝时注册表不变
		const registry = await getWorkspaceRegistry();
		expect(registry.workspaces).toContain(proj);
		expect(registry.workspaces).not.toContain(target);
	});

	it("rewrites only the header cwd in place, preserves tail bytes, backs up originals and migrates registry entries", async () => {
		const oldPathText = `请检查旧路径 ${proj} 是否还存在`;
		const first = await writeSessionFile(agentDir, "first.jsonl", proj, oldPathText);
		const second = await writeSessionFile(agentDir, "second.jsonl", proj, "CRLF 文件 ✅", "\r\n");
		const firstBefore = await fs.readFile(first);
		const secondBefore = await fs.readFile(second);
		await archiveSession(second);
		await pinSession(first);
		await setAlias(proj, "自定义名称");
		// 目标文件夹此前被移除：更换后应从 removedWorkspaces 清掉
		await addWorkspace(target);
		await removeWorkspace(target);

		const result = await changeWorkspaceFolder(proj, target);
		expect(result.from).toBe(proj);
		expect(result.to).toBe(target);
		expect(result.movedSessions).toBe(2);
		expect(result.skippedSessions).toBe(0);
		expect(disposeMock).not.toHaveBeenCalled();

		for (const [file, before] of [[first, firstBefore], [second, secondBefore]] as const) {
			const after = await fs.readFile(file);
			// 除首行 cwd 外，其余字节完全不变（含中文多字节内容与体中的旧路径）
			expect(tailAfterFirstLine(after).equals(tailAfterFirstLine(before))).toBe(true);
			const firstLineAfter = after.subarray(0, after.indexOf(0x0a)).toString("utf8");
			const header = JSON.parse(firstLineAfter);
			expect(header.type).toBe("session");
			expect(header.cwd).toBe(target);
			const firstLineBefore = JSON.parse(before.subarray(0, before.indexOf(0x0a)).toString("utf8"));
			expect({ ...header, cwd: firstLineBefore.cwd }).toEqual(firstLineBefore);
			const lines = after.toString("utf8").trimEnd().split(/\r?\n/);
			expect(lines).toHaveLength(3);
			// 消息正文里的旧路径保持原样（仅 JSON 字符串转义）
			if (file === first) expect(after.toString("utf8")).toContain(JSON.stringify(oldPathText).slice(1, -1));
			expect(after.toString("utf8")).toContain("中文回复 ✅ / 旧路径");
		}

		// 备份目录里保存了原始文件副本
		expect(result.backupDir.startsWith(path.join(agentDir, "backups", "folder-change"))).toBe(true);
		const backups = await fs.readdir(result.backupDir);
		expect(backups).toHaveLength(2);
		const backupContents = await Promise.all(backups.map((name) => fs.readFile(path.join(result.backupDir, name))));
		expect(backupContents.some((content) => content.equals(firstBefore))).toBe(true);
		expect(backupContents.some((content) => content.equals(secondBefore))).toBe(true);

		// 注册表：路径替换、别名迁移（保留用户起的名字）、removed 清掉新路径，归档/置顶不变
		const registry = await getWorkspaceRegistry();
		expect(registry.workspaces).toContain(target);
		expect(registry.workspaces).not.toContain(proj);
		expect(registry.workspaces).toContain(other);
		expect(registry.aliases[keyOf(target)]).toBe("自定义名称");
		expect(registry.aliases[keyOf(proj)]).toBeUndefined();
		expect(registry.removedWorkspaces).not.toContain(target);
		expect(registry.archivedSessions).toContain(second);
		expect(registry.pinnedSessions).toContain(first);
		expect(result.archivedSessions).toEqual(registry.archivedSessions);
		expect(result.workspaces).toContain(target);
		expect(result.aliases[keyOf(target)]).toBe("自定义名称");

		// 会话列表读到新的 cwd
		const sessions = await listSessions();
		expect(sessions).toHaveLength(2);
		expect(sessions.every((session) => session.cwd === target)).toBe(true);
	});

	it("handles CRLF headers without changing the line ending or tail", async () => {
		const file = await writeSessionFile(agentDir, "crlf.jsonl", proj, "CRLF body", "\r\n");
		const before = await fs.readFile(file);
		await rewriteSessionHeaderCwd(file, target);
		const after = await fs.readFile(file);
		const head = after.subarray(0, after.indexOf(0x0a) + 1).toString("utf8");
		expect(head.endsWith("\r\n")).toBe(true);
		expect(JSON.parse(head.trim()).cwd).toBe(target);
		expect(tailAfterFirstLine(after).equals(tailAfterFirstLine(before))).toBe(true);
	});

	it("archives every unarchived session of a project, stops running ones, hides the project and can restore it", async () => {
		await setAlias(proj, "归档项目");
		const archivedAlready = await writeSessionFile(agentDir, "old.jsonl", proj, "早已归档");
		await archiveSession(archivedAlready);
		const running = await writeSessionFile(agentDir, "running.jsonl", proj, "正在跑");
		const idle = await writeSessionFile(agentDir, "idle.jsonl", proj, "空闲");
		setActiveStatus({ [running]: { streaming: true, lastStep: "edit" } });

		const result = await archiveWorkspaceProject(proj);
		expect(result.archivedCount).toBe(2);
		expect(result.stoppedSessions).toBe(1);
		expect(disposeMock).toHaveBeenCalledTimes(1);
		expect(disposeMock).toHaveBeenCalledWith(running);
		expect(result.archivedSessions).toEqual(expect.arrayContaining([archivedAlready, running, idle]));
		expect(result.archivedPaths).toEqual(expect.arrayContaining([running, idle]));
		expect(result.archivedPaths).not.toContain(archivedAlready);

		// 项目从侧栏隐藏（removedWorkspaces 拦住 /api/sessions 的 cwd 回填），别名保留
		const registry = await getWorkspaceRegistry();
		expect(registry.workspaces).not.toContain(proj);
		expect(registry.workspaces).toContain(other);
		expect(registry.removedWorkspaces).toContain(proj);
		expect(registry.aliases[keyOf(proj)]).toBe("归档项目");
		expect(registry.archivedSessions).toEqual(expect.arrayContaining([archivedAlready, running, idle]));
		// 文件夹和会话文件原样保留
		expect((await fs.stat(proj)).isDirectory()).toBe(true);
		expect((await fs.stat(running)).isFile()).toBe(true);
		expect((await fs.stat(idle)).isFile()).toBe(true);

		// 取消归档其中一个会话 + 触发恢复：项目重新回到 workspaces
		await unarchiveSession(idle);
		const restored = await restoreArchivedProjectForSession(idle);
		expect(restored).toBe(proj);
		const after = await getWorkspaceRegistry();
		expect(after.workspaces).toContain(proj);
		expect(after.removedWorkspaces).not.toContain(proj);
		expect(after.archivedSessions).not.toContain(idle);
		expect(after.aliases[keyOf(proj)]).toBe("归档项目");
		// 标记已清理，再调用不会重复恢复
		expect(await restoreArchivedProjectForSession(idle)).toBeNull();
	});

	it("serializes concurrent folder changes so only one succeeds", async () => {
		await writeSessionFile(agentDir, "a.jsonl", proj, "并发");
		const target2 = path.join(root, "target-2");
		await fs.mkdir(target2);
		const results = await Promise.allSettled([
			changeWorkspaceFolder(proj, target),
			changeWorkspaceFolder(proj, target2),
		]);
		expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
		expect(results.filter((item) => item.status === "rejected")).toHaveLength(1);
	});
});
