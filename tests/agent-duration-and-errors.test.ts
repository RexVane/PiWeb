import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recycleFixture } from "./fixtures/recycle";

vi.mock("../src/lib/growth-tracker", () => ({
	GROWTH_TRACKER_VERSION: 1,
	createGrowthTracker: () => ({ version: 1, prepare: async () => {}, onEvent: () => {}, getError: () => null, dispose: () => {} }),
}));

import { applySettingsToSessions, execute, sessionDisplayMessages, toWebMessage } from "../src/lib/agent-manager";
import type { Managed } from "../src/lib/agent-manager";
import { commandErrorCodeOf, readableCommandError } from "../src/hooks/usePiWeb";
import { getSettingsManager } from "../src/lib/pi";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

type Pool = Map<string, Managed>;
const pool = (globalThis as unknown as { __piWebSessions?: Pool }).__piWebSessions ??= new Map();

const temporaryRoots: string[] = [];

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	for (const root of temporaryRoots.splice(0)) await recycleFixture(root);
});

describe("assistant endedAt persistence", () => {
	it("copies finite endedAt through toWebMessage and drops invalid values", () => {
		expect(toWebMessage({ role: "assistant", content: [], timestamp: 1_000, endedAt: 45_000 })).toMatchObject({ timestamp: 1_000, endedAt: 45_000 });
		for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, "45000", null]) {
			expect(toWebMessage({ role: "assistant", content: [], endedAt: invalid })).not.toHaveProperty("endedAt");
		}
	});

	it("rebuilds endedAt from the persisted message entry timestamp for assistant messages", () => {
		const entry = {
			type: "message", id: "a1", parentId: null,
			timestamp: "2027-01-02T10:00:45.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: Date.parse("2027-01-02T10:00:00.000Z"), stopReason: "stop" },
		} as unknown as SessionEntry;
		const messages = sessionDisplayMessages({ getBranch: () => [entry] } as never);
		expect(messages).toHaveLength(1);
		expect(messages[0].endedAt).toBe(Date.parse("2027-01-02T10:00:45.000Z"));
		expect(messages[0].endedAt! - messages[0].timestamp!).toBe(45_000);
		// 不虚构 SDK 没有记录的 durationMs，前端按 endedAt - timestamp 计算耗时
		expect(messages[0].durationMs).toBeUndefined();
	});

	it("keeps an explicit endedAt and ignores invalid or earlier entry timestamps", () => {
		const base = { type: "message", parentId: null } as const;
		const explicit = { ...base, id: "a2", timestamp: "2027-01-02T10:00:45.000Z", message: { role: "assistant", content: [], timestamp: 1_000, endedAt: 2_000 } } as unknown as SessionEntry;
		expect(sessionDisplayMessages({ getBranch: () => [explicit] } as never)[0].endedAt).toBe(2_000);
		const earlier = { ...base, id: "a3", timestamp: "2027-01-02T10:00:00.000Z", message: { role: "assistant", content: [], timestamp: Date.parse("2027-01-02T10:00:05.000Z") } } as unknown as SessionEntry;
		expect(sessionDisplayMessages({ getBranch: () => [earlier] } as never)[0].endedAt).toBeUndefined();
		const invalid = { ...base, id: "a4", timestamp: "not-a-date", message: { role: "assistant", content: [], timestamp: 1_000 } } as unknown as SessionEntry;
		expect(sessionDisplayMessages({ getBranch: () => [invalid] } as never)[0].endedAt).toBeUndefined();
		const user = { ...base, id: "u1", timestamp: "2027-01-02T10:00:45.000Z", message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1_000 } } as unknown as SessionEntry;
		expect(sessionDisplayMessages({ getBranch: () => [user] } as never)[0].endedAt).toBeUndefined();
	});

	it("keeps realtime and refreshed snapshot endedAt consistent on a live session", async () => {
		const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-ended-at-")));
		temporaryRoots.push(root);
		const cwd = path.join(root, "workspace");
		const agentDir = path.join(root, "agent");
		await fs.mkdir(cwd, { recursive: true });
		await fs.mkdir(agentDir, { recursive: true });
		await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always", compaction: { enabled: false } }));
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		vi.stubEnv("PI_OFFLINE", "1");
		vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network forbidden"); }));
		vi.resetModules();
		const manager = await import("../src/lib/agent-manager");
		const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
		let live: Managed | undefined;
		let reopened: Managed | undefined;
		try {
			const { sessionPath } = await manager.createNewSession(cwd);
			live = manager.getManaged(sessionPath);
			const session = await manager.ensureSession(live);
			const rt = session.modelRuntime;
			const model = rt.getModels().find((candidate) => candidate.provider === "openai");
			expect(model).toBeTruthy();
			session.agent.state.model = model!;
			const auth = vi.spyOn(rt, "hasConfiguredAuth").mockReturnValue(true);
			const stream = createAssistantMessageEventStream();
			session.agent.streamFunction = () => stream as never;
			const raw = {
				role: "assistant" as const, content: [{ type: "text" as const, text: "done" }],
				api: model!.api, provider: model!.provider, model: model!.id, timestamp: Date.now(),
				stopReason: "stop" as const,
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			};
			try {
				expect(await manager.execute(live, { cmd: "prompt", text: "offline stream" })).toMatchObject({ ok: true });
				stream.push({ type: "start", partial: raw });
				stream.push({ type: "text_delta", contentIndex: 0, delta: "done", partial: raw });
				stream.push({ type: "done", reason: "stop", message: raw });
				await session.waitForIdle();
				const end = live.buffer.map((frame) => JSON.parse(frame.json)).find((event) => event.type === "message" && event.phase === "end" && event.message.role === "assistant");
				expect(typeof end?.message?.endedAt).toBe("number");
				const entry = live.sm.getEntries().find((item) => item.type === "message" && item.message.role === "assistant");
				expect(entry).toBeTruthy();
				const entryEnd = Date.parse((entry as { timestamp: string }).timestamp);
				const hot = await manager.buildSnapshot(live);
				const hotAssistant = hot.messages.find((message) => message.role === "assistant");
				expect(hotAssistant?.endedAt).toBe(entryEnd);
				expect(Math.abs(hotAssistant!.endedAt! - end!.message.endedAt)).toBeLessThan(2_000);
				await manager.disposeSession(live);
				reopened = manager.getManaged(live.sessionPath);
				const cold = await manager.buildSnapshot(reopened);
				const coldAssistant = cold.messages.find((message) => message.role === "assistant");
				expect(coldAssistant?.endedAt).toBe(hotAssistant?.endedAt);
				await manager.disposeSession(reopened);
				reopened = undefined;
				live = undefined;
			} finally {
				auth.mockRestore();
			}
		} finally {
			if (live) await manager.disposeSession(live);
			if (reopened) await manager.disposeSession(reopened);
			if (live) await manager.disposeSessionPath(live.sessionPath);
			vi.unstubAllGlobals();
		}
	}, 90_000);
});

function commandFixture(extra: Record<string, unknown> = {}) {
	const tools = ["read", "bash", "edit"].map((name) => ({ name, execute: vi.fn(async () => ({ content: [] })) }));
	const session = {
		agent: { state: { tools } },
		prompt: vi.fn(async () => {}),
		isStreaming: false,
		isIdle: true,
		getAllTools: () => tools,
		getActiveToolNames: () => tools.map((tool) => tool.name),
		setActiveToolsByName: vi.fn(),
		extensionRunner: { getCommand: () => undefined },
		...extra,
	};
	const m = {
		session, creating: null, disposed: false, promptSubmitting: false, runActive: false,
		resourceReloading: false, resourceReloadPending: false, cwd: "test", sessionPath: "test",
		seq: 0, buffer: [] as { json: string }[], subscribers: new Set(), lastActive: 0,
		requestedTools: new Set<string>(),
		ledger: { entries: [], statsVersion: 0, onEvent: () => {}, drainDirty: () => [] },
		messageIds: new WeakMap(),
		growth: { version: 1, prepare: vi.fn(async () => {}), onEvent: () => {} },
	} as unknown as Managed;
	return { m, session };
}

describe("normalized command error codes", () => {
	it("attaches stable errorCode values while preserving the original English error text", async () => {
		const empty = commandFixture();
		expect(await execute(empty.m, { cmd: "prompt", text: "   " })).toMatchObject({ ok: false, error: "empty prompt", errorCode: "EMPTY_PROMPT" });
		expect(await execute(empty.m, { cmd: "steer", text: "" })).toMatchObject({ ok: false, error: "empty prompt", errorCode: "EMPTY_PROMPT" });
		expect(await execute(empty.m, { cmd: "followUp", text: "  " })).toMatchObject({ ok: false, error: "empty prompt", errorCode: "EMPTY_PROMPT" });
		expect(await execute(empty.m, { cmd: "editAndResend", entryId: "entry-1", text: "  " })).toMatchObject({ ok: false, error: "empty prompt", errorCode: "EMPTY_PROMPT" });

		const streaming = commandFixture();
		streaming.session.isStreaming = true;
		streaming.session.isIdle = false;
		expect(await execute(streaming.m, { cmd: "prompt", text: "hello" })).toMatchObject({ ok: false, error: "session is busy; choose steer or followUp", errorCode: "SESSION_BUSY" });

		const idle = commandFixture();
		expect(await execute(idle.m, { cmd: "steer", text: "queued" })).toMatchObject({ ok: false, error: "session is not accepting queued messages", errorCode: "SESSION_NOT_STREAMING" });
		expect(await execute(idle.m, { cmd: "followUp", text: "queued" })).toMatchObject({ ok: false, error: "session is not accepting queued messages", errorCode: "SESSION_NOT_STREAMING" });

		const busy = commandFixture();
		busy.m.promptSubmitting = true;
		expect(await execute(busy.m, { cmd: "prompt", text: "again" })).toMatchObject({ ok: false, error: "session is busy accepting another command", errorCode: "SESSION_COMMAND_BUSY" });
		expect(await execute(busy.m, { cmd: "steer", text: "again" })).toMatchObject({ ok: false, errorCode: "SESSION_COMMAND_BUSY" });

		const disposed = commandFixture();
		disposed.m.disposed = true;
		expect(await execute(disposed.m, { cmd: "prompt", text: "hello" })).toMatchObject({ ok: false, error: "session is disposed", errorCode: "SESSION_DISPOSED" });

		const reloadBusy = commandFixture();
		reloadBusy.m.runActive = true;
		expect(await execute(reloadBusy.m, { cmd: "reload" })).toEqual({ ok: false, error: "session is busy", errorCode: "SESSION_BUSY" });
	});

	it("exposes SESSION_BUSY on navigate without breaking strict legacy result comparisons", async () => {
		const { m } = commandFixture();
		m.runActive = true;
		const result = await execute(m, { cmd: "navigate", entryId: "entry-1" });
		expect(result).toEqual({ ok: false, error: "session is busy" });
		expect(result).toMatchObject({ ok: false, error: "session is busy", errorCode: "SESSION_BUSY" });
		expect(result.errorCode).toBe("SESSION_BUSY");
	});
});

describe("clearQueue keeps queued images", () => {
	it("returns queued text together with the images attached to queued messages", async () => {
		const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };
		const { m } = commandFixture({
			agent: { steeringQueue: { messages: [{ role: "user", content: [{ type: "text", text: "排队" }, image] }] }, followUpQueue: { messages: [] } },
			clearQueue: vi.fn(() => ({ steering: ["排队"], followUp: [] })),
		});
		expect(await execute(m, { cmd: "clearQueue" })).toEqual({
			ok: true,
			data: { steering: ["排队"], followUp: [], images: [image] },
		});
	});

	it("omits the images field when the cleared queue had none", async () => {
		const { m } = commandFixture({
			agent: { steeringQueue: { messages: [] }, followUpQueue: { messages: [{ role: "user", content: [{ type: "text", text: "保留" }] }] } },
			clearQueue: vi.fn(() => ({ steering: [], followUp: ["保留"] })),
		});
		expect(await execute(m, { cmd: "clearQueue" })).toEqual({ ok: true, data: { steering: [], followUp: ["保留"] } });
	});
});

describe("frontend command error localization", () => {
	it("maps known internal errors to readable Chinese while keeping unknown errors untouched", () => {
		expect(commandErrorCodeOf("SESSION_BUSY", "whatever")).toBe("SESSION_BUSY");
		expect(commandErrorCodeOf(undefined, "session is busy; choose steer or followUp")).toBe("SESSION_BUSY");
		expect(commandErrorCodeOf(undefined, "prompt acceptance pending")).toBe("PROMPT_ACCEPTANCE_PENDING");
		expect(commandErrorCodeOf(undefined, "provider down")).toBeUndefined();
		expect(readableCommandError("SESSION_NOT_STREAMING", "session is not accepting queued messages")).toContain("排队");
		expect(readableCommandError(undefined, "empty prompt")).toContain("消息内容为空");
		expect(readableCommandError(undefined, "session disposed")).toBe("session disposed");
		expect(readableCommandError(undefined, "provider down")).toBe("provider down");
	});
});

describe("applySettingsToSessions per-workspace reload", () => {
	it("re-reads workspace settings from disk so global edits keep project overrides", async () => {
		const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-settings-apply-")));
		temporaryRoots.push(root);
		const agentDir = path.join(root, "agent");
		const first = path.join(root, "first");
		const second = path.join(root, "second");
		await Promise.all([fs.mkdir(agentDir), fs.mkdir(path.join(first, ".pi"), { recursive: true }), fs.mkdir(second)]);
		const globalFile = path.join(agentDir, "settings.json");
		const writeGlobal = (steeringMode: string) => fs.writeFile(globalFile, JSON.stringify({
			defaultProjectTrust: "always", steeringMode, followUpMode: "one-at-a-time", cacheWarming: "off", compaction: { enabled: false },
		}));
		await writeGlobal("one-at-a-time");
		await fs.writeFile(path.join(first, ".pi", "settings.json"), JSON.stringify({ steeringMode: "all" }));
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		vi.stubEnv("PI_OFFLINE", "1");
		// 先创建缓存实例（此刻磁盘还是旧值），之后直接改磁盘模拟外部/全局设置更新
		expect(getSettingsManager(first).getSteeringMode()).toBe("all");
		expect(getSettingsManager(second).getSteeringMode()).toBe("one-at-a-time");
		const makeManaged = (sessionPath: string, cwd: string) => ({
			cwd, sessionPath, disposed: false, creating: null, session: {
				agent: { steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" },
				setCacheWarmingMode: vi.fn(),
			},
			seq: 0, buffer: [], subscribers: new Set(), lastActive: 0,
		} as unknown as Managed);
		const firstPath = path.join(root, "first.jsonl");
		const secondPath = path.join(root, "second.jsonl");
		const a = makeManaged(firstPath, first);
		const b = makeManaged(secondPath, second);
		pool.set(firstPath, a);
		pool.set(secondPath, b);
		try {
			// 全局改成 all：项目覆盖仍是 all，另一个工作区也要同步到 all
			await writeGlobal("all");
			expect(applySettingsToSessions({ steeringMode: "all" })).toBeGreaterThanOrEqual(2);
			expect(a.session!.agent.steeringMode).toBe("all");
			expect(b.session!.agent.steeringMode).toBe("all");

			// 全局改回 one-at-a-time：有项目覆盖的会话保留项目级生效值 all，不被全局值误覆盖
			await writeGlobal("one-at-a-time");
			expect(applySettingsToSessions({ steeringMode: "one-at-a-time" })).toBeGreaterThanOrEqual(2);
			expect(a.session!.agent.steeringMode).toBe("all");
			expect(b.session!.agent.steeringMode).toBe("one-at-a-time");
		} finally {
			pool.delete(firstPath);
			pool.delete(secondPath);
		}
	});
});
