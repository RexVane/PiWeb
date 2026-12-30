import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Managed } from "../src/lib/agent-manager";
import { TerminalManager, type PtyProcess } from "../src/lib/terminal-manager";
import type { WebEvent } from "../src/lib/types";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

vi.mock("../src/lib/growth-tracker", () => ({
	GROWTH_TRACKER_VERSION: 1,
	createGrowthTracker: () => ({ version: 1, prepare: async () => {}, onEvent() {}, getError: () => null, dispose() {} }),
}));

function fakePty() {
	const events = new EventEmitter();
	return {
		pid: 0, cols: 120, rows: 30, write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
		onData(listener) {
			events.on("data", listener);
			return { dispose: () => events.off("data", listener) };
		},
		onExit(listener) {
			events.on("exit", listener);
			return { dispose: () => events.off("exit", listener) };
		},
		output: (data: string) => events.emit("data", data),
		exit: () => events.emit("exit", { exitCode: 0 }),
	} satisfies PtyProcess & { output(data: string): void; exit(): void };
}

const procs: ReturnType<typeof fakePty>[] = [];
const host = new TerminalManager({
	reapIntervalMs: 0,
	shells: () => [{ name: "shell", path: "/bin/shell", args: [] }],
	loadModule: () => ({
		spawn: () => {
			const proc = fakePty();
			procs.push(proc);
			return proc;
		},
	}),
});
let root: string;
let manager: typeof import("../src/lib/agent-manager");
const managed: Managed[] = [];

beforeAll(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-terminal-ext-")));
	const agentDir = path.join(root, "agent");
	await fs.mkdir(agentDir);
	await fs.mkdir(path.join(root, "project", "sub"), { recursive: true });
	await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always", compaction: { enabled: false } }));
	await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({
		providers: { local: {
			api: "openai-completions", baseUrl: "https://test.invalid/v1", apiKey: "fixture",
			models: ["Alpha", "Beta"].map((name) => ({ id: name.toLowerCase(), name, contextWindow: 4096, maxTokens: 512 })),
		} },
	}));
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("PI_OFFLINE", "1");
	vi.stubGlobal(Symbol.for("piweb.terminalManager"), host);
	vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network disabled for terminal extension tests"); }));
	vi.resetModules();
	manager = await import("../src/lib/agent-manager");
});

afterEach(async () => {
	for (const m of managed.splice(0)) await manager.disposeSession(m);
	host.stop();
	procs.length = 0;
});

afterAll(async () => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	await recycleGeneratedFixture(root);
});

async function create() {
	const cwd = path.join(root, "project");
	const { sessionPath } = await manager.createNewSession(cwd, { provider: "local", modelId: "alpha" });
	const m = manager.getManaged(sessionPath);
	managed.push(m);
	const cold = await manager.buildSnapshot(m);
	const session = await manager.ensureSession(m);
	const activity: Extract<WebEvent, { type: "terminal_activity" }>[] = [];
	manager.observeManagedEvents(m, (event) => { if (event.type === "terminal_activity") activity.push(event); });
	const call = (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
		const tool = session.agent.state.tools.find((tool) => tool.name === name);
		if (!tool) throw new Error("Missing tool " + name);
		return tool.execute("test-id", args, signal);
	};
	return { sessionPath, cwd, m, session, cold, activity, call };
}

describe("Pi visible terminal extension", () => {
	it("uses the public tool registry, preserves the original system prompt and reads the current model at launch", async () => {
		const { m, session, sessionPath, cold, call, cwd } = await create();
		const names = ["terminal_input", "terminal_list", "terminal_read", "terminal_run", "terminal_stop", "terminal_wait"];
		expect(cold.tools.active.filter((name) => name.startsWith("terminal_")).sort()).toEqual(names);
		expect(session.getActiveToolNames().filter((name) => name.startsWith("terminal_")).sort()).toEqual(names);
		expect(session.getActiveToolNames()).toContain("bash");
		const { systemPromptOptions } = await session.extensionRunner.emitBeforeAgentStart(
			{ messageType: "user", prompt: "hello" }, { cwd, forceSystemPrompt: "Prior instructions" },
		);
		const prompt = systemPromptOptions.forceSystemPrompt!;
		expect(prompt).toMatch(/^Prior instructions\n\n/);
		expect(prompt).toMatch(/bash.*powershell/);
		expect(prompt).toMatch(/terminal_run.*dev servers.*watchers.*long builds.*interactive/);
		expect(prompt).toMatch(/Never guess or type passwords/);
		const first = await call("terminal_run", { name: "Dev", command: "npm run dev", cwd: "sub" });
		expect(first.details).toMatchObject({ title: "Dev", cwd: path.join(cwd, "sub"), launchedBy: { kind: "agent", label: "Alpha", provider: "local", modelId: "alpha" } });
		expect(procs[0].write.mock.calls).toEqual([["npm run dev\r"]]);
		expect(await manager.execute(m, { cmd: "setModel", provider: "local", modelId: "beta" })).toMatchObject({ ok: true });
		const second = await call("terminal_run", { command: "watch" });
		expect(second.details).toMatchObject({ cwd, launchedBy: { label: "Beta", modelId: "beta" } });
		expect(host.list(sessionPath)).toHaveLength(2);
		expect((await call("terminal_list")).details.terminals).toHaveLength(2);
	});

	it("publishes each state transition once, survives reload, reads and waits on the same PTY", async () => {
		const { sessionPath, session, call, activity } = await create();
		const { terminalId } = (await call("terminal_run", { command: "serve" })).details;
		procs[0].output("\x1b[32mhttp://0.0.0.0:8000\x1b[0m\r\nEnter PIN: ");
		const waiting = await call("terminal_wait", { terminalId, lines: 1 });
		expect(waiting.details).toMatchObject({ reason: "waiting_input", waitingForInput: true });
		expect(waiting.content[0]).toMatchObject({ text: expect.stringMatching(/\nEnter PIN:$/) });
		expect((await call("terminal_read", { terminalId })).content[0]).toMatchObject({ text: expect.stringContaining("http://0.0.0.0:8000\n") });
		await expect(call("terminal_input", { terminalId, data: "ignored" })).rejects.toThrow();
		await host.attach(terminalId, "browser");
		await session.reload();
		expect(activity.map((item) => item.action)).toEqual(["opened", "url_detected", "waiting_input"]);
		expect(activity[1].url).toBe("http://127.0.0.1:8000/");
		procs[0].exit();
		await vi.waitFor(() => expect(activity.at(-1)?.action).toBe("exited"));
		expect(activity).toHaveLength(4);
		for (const event of activity) expect(event).toMatchObject({ terminalId, scopeKey: sessionPath, ts: expect.any(Number) });
		expect((await call("terminal_wait", { terminalId })).details.reason).toBe("exited");
		expect(procs[0].write.mock.calls).toEqual([["serve\r"]]);
	});

	it("reuses a terminal, honors human input and distinguishes Ctrl+C from explicit close", async () => {
		const { sessionPath, cwd, call, activity } = await create();
		const { id: terminalId } = host.create({ sessionPath, cwd, cols: 100, rows: 24 });
		expect(activity).toEqual([]);
		await call("terminal_run", { terminalId, command: "first" });
		await call("terminal_run", { terminalId, command: "second" });
		expect(host.list()[0].launchedBy).toEqual({ kind: "user" });
		await call("terminal_input", { terminalId, data: "a", enter: false });
		await call("terminal_input", { terminalId, data: "b" });
		await call("terminal_input", { terminalId, data: "c\n" });
		expect(procs).toHaveLength(1);
		const signal = AbortSignal.abort();
		expect((await call("terminal_wait", { terminalId }, signal)).details.reason).toBe("aborted");
		await host.attach(terminalId, "browser");
		host.write(terminalId, "browser", "human");
		for (const [tool, args] of [["terminal_run", { command: "ignored" }], ["terminal_input", { data: "ignored" }]] as const) {
			expect(await call(tool, { terminalId, ...args })).toMatchObject({ isError: true, details: { ok: false, reason: "user_active" } });
		}
		host.detach(terminalId, "browser");
		expect((await call("terminal_stop", { terminalId })).details).toMatchObject({ state: "running", lastCommand: "second" });
		expect(procs[0].write.mock.calls).toEqual([["first\r"], ["second\r"], ["a"], ["b\r"], ["c\n"], ["human"], ["\x03"]]);
		expect(procs[0].kill).not.toHaveBeenCalled();
		expect((await call("terminal_stop", { terminalId, close: true })).details.closed).toBe(true);
		expect(host.list()).toEqual([]);
		expect(activity.map((item) => item.action)).toEqual(["opened", "exited"]);
	});

	it("isolates same-workspace sessions for every operation and unsubscribes on shutdown", async () => {
		const a = await create();
		const b = await create();
		const { terminalId } = (await a.call("terminal_run", { command: "test" })).details;
		expect((await b.call("terminal_list")).details.terminals).toEqual([]);
		for (const tool of ["terminal_read", "terminal_wait", "terminal_run", "terminal_input", "terminal_stop"]) {
			await expect(b.call(tool, { terminalId, command: "ignored", data: "ignored", close: true })).rejects.toThrow(/终端不属于/);
		}
		expect(b.activity).toEqual([]);
		expect(procs[0].write.mock.calls).toEqual([["test\r"]]);
		await manager.disposeSession(a.m);
		procs[0].output("Password: ");
		await host.snapshot(terminalId);
		expect(a.activity).toHaveLength(1);
		expect(b.activity).toEqual([]);
	});
});
