/**
 * 会话自动归档：只归档、从不删除；没开启时什么都不做；开启时只收走确实长期没有活动的会话。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerActiveSessionRuntime } from "../src/lib/active-session-registry";
import {
	AUTO_ARCHIVE_FIRST_SCAN_DELAY_MS,
	AUTO_ARCHIVE_SCAN_INTERVAL_MS,
	ensureAutoArchiveScheduler,
	runAutoArchiveScan,
} from "../src/lib/session-auto-archive";
import {
	archiveSession,
	forgetSession,
	getWorkspaceRegistry,
	pinSession,
	setAutoArchivePolicy,
	unarchiveSession,
} from "../src/lib/workspace-store";
import { recycleFixture } from "./fixtures/recycle";

const DAY = 24 * 60 * 60 * 1000;
let agentDir: string;
let sessionsDir: string;
let registryPath: string;
const keyOf = (file: string) => (process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file));
const scheduler = globalThis as typeof globalThis & { __piWebAutoArchive?: { first: ReturnType<typeof setTimeout>; repeat?: ReturnType<typeof setInterval> } };

beforeEach(async () => {
	agentDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-auto-archive-")));
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.spyOn(os, "homedir").mockReturnValue(path.join(agentDir, "unrelated-home"));
	sessionsDir = path.join(agentDir, "sessions", "--ws--");
	registryPath = path.join(agentDir, "web-workspaces.json");
	await fs.mkdir(sessionsDir, { recursive: true });
});

afterEach(async () => {
	clearTimeout(scheduler.__piWebAutoArchive?.first);
	clearInterval(scheduler.__piWebAutoArchive?.repeat);
	delete scheduler.__piWebAutoArchive;
	registerActiveSessionRuntime({ activeStatus: () => ({}), syncSessionsFromDisk: () => {} });
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await recycleFixture(agentDir);
});

/** 建一个会话：最后一条消息在 daysAgo 天前（列表里的「最后活动时间」取自最后一条消息）。 */
async function session(name: string, daysAgo: number): Promise<string> {
	const file = path.join(sessionsDir, `${name}.jsonl`);
	const last = Date.now() - daysAgo * DAY;
	const first = last - 60_000;
	await fs.writeFile(file, [
		JSON.stringify({ type: "session", version: 3, id: name, timestamp: new Date(first).toISOString(), cwd: "/ws" }),
		JSON.stringify({ type: "message", id: `${name}-u`, parentId: null, timestamp: new Date(first).toISOString(), message: { role: "user", content: `hello ${name}`, timestamp: first } }),
		JSON.stringify({ type: "message", id: `${name}-a`, parentId: `${name}-u`, timestamp: new Date(last).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: last } }),
	].join("\n") + "\n");
	return file;
}

const storedRegistry = async () => JSON.parse(await fs.readFile(registryPath, "utf8")) as Record<string, any>;
const archivedKeys = async () => (await getWorkspaceRegistry()).archivedSessions.map(keyOf).sort();

describe("auto-archive scan", () => {
	it("does nothing while the policy is off: the registry is not rewritten and no session is touched", async () => {
		const old = await session("old", 400);
		const original = JSON.stringify({ workspaces: [], archivedSessions: [], pinnedSessions: [] });
		await fs.writeFile(registryPath, original);

		expect(await runAutoArchiveScan(Date.now())).toEqual([]);
		expect(await fs.readFile(registryPath, "utf8")).toBe(original);
		expect((await fs.stat(old)).isFile()).toBe(true);
		expect((await getWorkspaceRegistry()).autoArchive).toEqual({ enabled: false, olderThanDays: 30 });
	});

	it("archives only stale, unpinned, inactive sessions and writes the registry once", async () => {
		const stale = await session("stale", 40);
		const ancient = await session("ancient", 400);
		const idle = await session("idle", 60);
		const fresh = await session("fresh", 1);
		const pinned = await session("pinned", 40);
		const running = await session("running", 40);
		const viewed = await session("viewed", 40);
		const already = await session("already", 40);
		await archiveSession(already);
		await pinSession(pinned);
		const released: string[] = [];
		registerActiveSessionRuntime({
			activeStatus: () => ({ [running]: { streaming: true } }),
			syncSessionsFromDisk: () => {},
			releaseForArchive: async (sessionPath) => {
				if (sessionPath === viewed) return false;
				released.push(sessionPath);
				return true;
			},
		});
		const writes = vi.spyOn(fs, "writeFile");
		await setAutoArchivePolicy({ enabled: true, olderThanDays: 30 });
		writes.mockClear();

		const now = Date.now();
		expect((await runAutoArchiveScan(now)).map(keyOf).sort()).toEqual([stale, ancient, idle].map(keyOf).sort());
		expect(writes.mock.calls.filter((call) => String(call[0]).startsWith(registryPath))).toHaveLength(1);
		expect(await archivedKeys()).toEqual([stale, ancient, idle, already].map(keyOf).sort());
		const snapshot = await getWorkspaceRegistry();
		expect(snapshot.archivedAt[keyOf(stale)]).toBe(now);
		expect(snapshot.archivedAt[keyOf(already)]).toBeLessThan(now);
		// 列表按最后活动倒序给出候选；已归档、已置顶的会话连收工都不做。
		expect(released).toEqual([stale, idle, ancient]);
		// 自动归档只归档，从不删除。
		for (const file of [stale, ancient, idle, fresh, pinned, running, viewed, already]) {
			expect((await fs.stat(file)).isFile()).toBe(true);
		}
	});

	it("keeps a manually restored session out of auto-archive until another retention period has passed", async () => {
		const old = await session("old", 400);
		const restoredAt = Date.now();
		vi.spyOn(Date, "now").mockReturnValue(restoredAt);
		await archiveSession(old);
		await unarchiveSession(old);
		await setAutoArchivePolicy({ enabled: true, olderThanDays: 30 });

		expect(await runAutoArchiveScan(restoredAt + 10 * DAY)).toEqual([]);
		expect(await archivedKeys()).toEqual([]);
		expect(await runAutoArchiveScan(restoredAt + 31 * DAY)).toEqual([path.resolve(old)]);
		// 再次归档后，上次的恢复记录随之清掉。
		expect((await storedRegistry()).restoredAt ?? {}).toEqual({});
	});

	it("does not treat the registry cleanup after a deletion as a restore", async () => {
		const old = await session("old", 400);
		await archiveSession(old);
		await forgetSession(old);
		expect((await storedRegistry()).restoredAt ?? {}).toEqual({});
	});

	it("ignores a malformed policy instead of treating the registry as corrupt", async () => {
		await fs.writeFile(registryPath, JSON.stringify({
			workspaces: [],
			autoArchive: { enabled: "yes", olderThanDays: 9999 },
			restoredAt: { broken: "x", kept: 5 },
		}));
		const snapshot = await getWorkspaceRegistry();
		expect(snapshot.autoArchive).toEqual({ enabled: false, olderThanDays: 30 });
		expect(snapshot.errorCode).toBeUndefined();

		await setAutoArchivePolicy({ enabled: true, olderThanDays: 7 });
		const after = await getWorkspaceRegistry();
		expect(after.autoArchive).toEqual({ enabled: true, olderThanDays: 7 });
		expect(after.recovery).toBeUndefined();
		expect((await storedRegistry()).restoredAt).toEqual({ kept: 5 });
	});

	it("refuses to save an out-of-range policy", async () => {
		await expect(setAutoArchivePolicy({ enabled: true, olderThanDays: 0 })).rejects.toThrow(RangeError);
		await expect(setAutoArchivePolicy({ enabled: true, olderThanDays: 366 })).rejects.toThrow(RangeError);
		expect(await fs.stat(registryPath).then(() => true, () => false)).toBe(false);
	});
});

describe("auto-archive scheduler", () => {
	it("registers a single timer, scans once the startup delay passes and then keeps the interval", async () => {
		// 策略保持关闭：每轮扫描只读一次注册表，不扫会话、不写盘、不取锁。
		// 这里不去验证「扫描会归档」——那由上面的用例用真实时钟覆盖；假时钟下推进真实锁的保活定时器
		// 会撞上锁库自己的竞态，和调度器无关。
		vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
		const stats = vi.spyOn(fs, "stat");
		const registryStats = () => stats.mock.calls.filter((call) => call[0] === registryPath).length;
		// 假时钟只拦截 setTimeout/setInterval，fs.stat 仍是真实磁盘 I/O；
		// 在推进下一轮间隔前等当前这轮扫描的 fs.stat 与 finally 收尾，避免高负载 CI 上落入重入合并分支。
		const settleRegistryStats = async () => {
			for (let i = 0; i < stats.mock.calls.length; i += 1) {
				if (stats.mock.calls[i]?.[0] === registryPath) {
					await Promise.resolve(stats.mock.results[i]?.value).catch(() => {});
				}
			}
			await new Promise((resolve) => setImmediate(resolve));
		};

		ensureAutoArchiveScheduler();
		// 重复启动（开发模式热重载）不会叠加定时器。
		ensureAutoArchiveScheduler();
		expect(vi.getTimerCount()).toBe(1);

		await vi.advanceTimersByTimeAsync(AUTO_ARCHIVE_FIRST_SCAN_DELAY_MS - 1);
		expect(registryStats()).toBe(0);

		await vi.advanceTimersByTimeAsync(1);
		await settleRegistryStats();
		// 每轮扫描的第一步就是读注册表。
		expect(registryStats()).toBe(1);
		// 首扫之后由固定间隔接手；再次启动不会叠加定时器。
		expect(scheduler.__piWebAutoArchive?.repeat).toBeDefined();
		expect(vi.getTimerCount()).toBe(1);
		ensureAutoArchiveScheduler();
		expect(vi.getTimerCount()).toBe(1);

		// 间隔是 5 分钟整：差 1 毫秒还没到，到了就再读一次。
		await vi.advanceTimersByTimeAsync(AUTO_ARCHIVE_SCAN_INTERVAL_MS - 1);
		expect(registryStats()).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		await settleRegistryStats();
		expect(registryStats()).toBe(2);
		expect(await fs.stat(registryPath).then(() => true, () => false)).toBe(false);
	});
});
