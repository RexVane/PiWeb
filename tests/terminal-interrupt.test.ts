import { afterEach, describe, expect, it, vi } from "vitest";
import { POST as createTerminal } from "../src/app/api/terminal/route";
import { POST as interruptTerminal } from "../src/app/api/terminal/[id]/interrupt/route";
import { MAX_INPUT_BYTES, TerminalManager, TITLE_LIMIT, type PtyProcess, type TerminalManagerDeps } from "../src/lib/terminal-manager";
import type { TerminalInfo } from "../src/lib/terminal-types";

const managers: TerminalManager[] = [];
const input = { id: "shared", sessionPath: "/s", cwd: process.cwd(), cols: 100, rows: 24 };

function fixture(deps: TerminalManagerDeps = {}) {
	let output!: (value: string) => void;
	let exit!: (event: { exitCode: number }) => void;
	const proc = {
		pid: 0, cols: 100, rows: 24,
		onData(listener) { output = listener; return { dispose() {} }; },
		onExit(listener) { exit = listener; return { dispose() {} }; },
		write: vi.fn(), kill: vi.fn(), resize: vi.fn(),
	} satisfies PtyProcess;
	const manager = new TerminalManager({
		reapIntervalMs: 0,
		shells: () => [{ name: "shell", path: "/bin/shell", args: [] }],
		loadModule: () => ({ spawn: () => proc }),
		...deps,
	});
	managers.push(manager);
	const states: TerminalInfo[] = [];
	manager.subscribe((_seq, event) => { if (event.type === "terminal_state") states.push(event.info); });
	return { manager, proc, output: (value: string) => output(value), exit: (exitCode: number) => exit({ exitCode }), states };
}

afterEach(() => {
	for (const manager of managers.splice(0)) manager.stop();
});

describe("shared PTY", () => {
	it("cleans up a failed initial write without publishing a phantom tab on exit", async () => {
		const { manager, proc, states, exit } = fixture();
		proc.write.mockImplementationOnce(() => { throw new Error("write failed"); });
		expect(() => manager.create({ ...input, initialCommand: "start" })).toThrow("write failed");
		expect(proc.kill).toHaveBeenCalledOnce();
		exit(1);
		await new Promise<void>((resolve) => setImmediate(resolve));
		expect(manager.list()).toEqual([]);
		expect(states).toEqual([]);
	});

	it("writes the original command once, caps its summary and never records interactive input as a command", async () => {
		const { manager, proc } = fixture();
		const launchedBy = { kind: "agent", label: "Model" } as const;
		const command = "  npm  \n run \x1b[32mdev\x1b[0m " + "x".repeat(200);
		const info = manager.create({ ...input, title: "  Dev  ", launchedBy, initialCommand: command });
		expect(info).toMatchObject({ title: "Dev", launchedBy, urls: [], waitingForInput: false });
		expect(info.lastCommand).toMatch(/^npm run dev x+…$/);
		expect(info.lastCommand!.length).toBeLessThanOrEqual(TITLE_LIMIT);
		manager.create({ ...input, initialCommand: "repeat" });
		expect(proc.write.mock.calls).toEqual([[command + "\r"]]);
		expect(manager.writeFromAgent(input.id, "next\n", { command: true })).toEqual({ ok: true });
		expect(proc.write).toHaveBeenLastCalledWith("next\n");
		manager.writeFromAgent(input.id, "y\r");
		await manager.attach(input.id, "viewer");
		manager.write(input.id, "viewer", "answer\r");
		expect(manager.list()[0].lastCommand).toBe("next");
	});

	it("honors the active human, input limits and process state without changing the controller", async () => {
		let now = 0;
		const { manager, proc, exit } = fixture({ now: () => now });
		manager.create(input);
		await manager.attach(input.id, "owner");
		expect(() => manager.write(input.id, "other", "ignored")).toThrow();
		expect(manager.writeFromAgent(input.id, "a")).toEqual({ ok: true });
		manager.write(input.id, "owner", "b");
		now += 4999;
		expect(manager.writeFromAgent(input.id, "c")).toEqual({ ok: false, reason: "user_active" });
		now++;
		expect(manager.writeFromAgent(input.id, "d")).toEqual({ ok: true });
		expect(() => manager.writeFromAgent(input.id, "x".repeat(MAX_INPUT_BYTES + 1))).toThrow();
		expect(manager.list()[0].controllerId).toBe("owner");
		exit(0);
		expect(manager.writeFromAgent(input.id, "e")).toEqual({ ok: false, reason: "not_running" });
		manager.close(input.id);
		expect(manager.writeFromAgent(input.id, "f")).toEqual({ ok: false, reason: "not_running" });
		expect(proc.write.mock.calls).toEqual([["a"], ["b"], ["d"]]);
	});

	it("detects split prompts and URLs without re-announcing stale links on unrelated output", async () => {
		const { manager, output, states, proc } = fixture();
		manager.create(input);
		output("server: \x1b[36mhttp://local\x1b[3");
		await manager.snapshot(input.id);
		output("2mhost:51");
		await manager.snapshot(input.id);
		output("73/\x1b[0m\r\n");
		const { info } = await manager.snapshot(input.id);
		expect(info.urls?.map(({ url }) => url)).toEqual(["http://localhost:5173/"]);
		const count = states.length;
		output("ready\r\nPass\x1b]0;title http://localhost:9876");
		await manager.snapshot(input.id);
		expect(states).toHaveLength(count);
		output("\x07word: ");
		expect(() => manager.writeFromAgent(input.id, "unwanted")).toThrow();
		expect(proc.write).not.toHaveBeenCalled();
		expect(states.at(-1)?.waitingForInput).toBe(true);
		expect(states.at(-1)?.urls).toEqual(info.urls);
		const result = await manager.waitForTerminal(input.id);
		expect(result.reason).toBe("waiting_input");
		expect(result.output).toContain("Password:");
		output("\r\nok\r\n");
		expect((await manager.readPlainOutput(input.id, 2)).output).toBe("Password: \nok");
		expect(states.at(-1)?.waitingForInput).toBe(false);
	});

	it("interrupts without closing and prunes only dead URL observations from before Ctrl+C", async () => {
		const check = vi.fn(async (url: string) => url.includes(":6000/"));
		const { manager, output, states, proc } = fixture({ checkLocalUrlReachable: check });
		manager.create(input);
		await manager.attach(input.id, "viewer");
		output("http://localhost:5000 http://localhost:6000 http://localhost:7000\r\nPassword: ");
		await manager.snapshot(input.id);
		expect(states.at(-1)?.waitingForInput).toBe(true);
		const info = manager.interrupt(input.id);
		expect(proc.write.mock.calls).toEqual([["\x03"]]);
		expect(proc.kill).not.toHaveBeenCalled();
		expect(info).toMatchObject({ state: "running", waitingForInput: false, controllerId: "viewer" });
		expect(info.urls).toHaveLength(3);
		expect(check).not.toHaveBeenCalled();
		output("\r\nrestarted http://localhost:7000\r\n");
		await manager.snapshot(input.id);
		await vi.waitFor(() => expect(states.at(-1)?.urls?.map(({ url }) => url)).toEqual([
			"http://localhost:7000/", "http://localhost:6000/",
		]), { timeout: 2000 });
		expect(check).toHaveBeenCalledTimes(3);
		expect(manager.list("/s")).toHaveLength(1);
		expect(proc.kill).not.toHaveBeenCalled();
	});

	it("waits for quiet, times out, handles abort, and returns the final ANSI-free screen on exit", async () => {
		const { manager, output, exit, proc } = fixture();
		manager.create({ ...input, initialCommand: "test\r\n" });
		expect(proc.write.mock.calls).toEqual([["test\r\n"]]);
		output("first\r\n\x1b[32msecond\x1b[0m\r\n");
		expect(await manager.waitForTerminal(input.id, { quietMs: 10, lines: 1 })).toMatchObject({ reason: "quiet", output: "second" });
		expect((await manager.waitForTerminal(input.id, { timeoutMs: 5 })).reason).toBe("timeout");
		const abort = new AbortController();
		const pending = manager.waitForTerminal(input.id, { signal: abort.signal });
		await Promise.resolve();
		abort.abort();
		expect((await pending).reason).toBe("aborted");
		expect((await manager.waitForTerminal(input.id, { signal: abort.signal })).reason).toBe("aborted");
		const prompt = manager.waitForTerminal(input.id);
		output("http://localhost:5000\r\nContinue? [y/n] ");
		expect((await prompt).reason).toBe("waiting_input");
		manager.writeFromAgent(input.id, "n\r");
		expect(manager.list()[0].waitingForInput).toBe(false);
		const done = manager.waitForTerminal(input.id);
		output("\r\nfinished");
		exit(7);
		expect(await done).toMatchObject({
			reason: "exited", info: { state: "exited", exitCode: 7, urls: [], waitingForInput: false },
			output: expect.stringMatching(/finished$/),
		});
	});

	it("can abort, time out and close even while the screen is stalled", async () => {
		const { manager, output } = fixture({
			createScreen: () => ({
				screen: { write() {}, dispose() {} } as never,
				serialize: { serialize: () => "last screen" } as never,
			}),
		});
		manager.create(input);
		output("waiting for render");
		const abort = new AbortController();
		const pending = manager.waitForTerminal(input.id, { signal: abort.signal, quietMs: 0 });
		abort.abort();
		expect(await pending).toMatchObject({ reason: "aborted", output: "last screen" });
		expect((await manager.waitForTerminal(input.id, { quietMs: 0, timeoutMs: 5 })).reason).toBe("timeout");
		const closing = manager.waitForTerminal(input.id);
		manager.close(input.id, { immediate: true });
		expect(await closing).toMatchObject({ reason: "exited", info: { state: "exited" } });
	});

	it("ignores xterm-256color placeholder reported by Windows ConPTY as processName", () => {
		const { manager, proc } = fixture();
		(proc as PtyProcess & { process?: string }).process = "xterm-256color";
		const info = manager.create(input);
		expect(info.processName).toBeUndefined();
		(proc as PtyProcess & { process?: string }).process = "node";
		expect(manager.list("/s")[0]?.processName).toBe("node");
	});

	it("validates creation and scope in the POST routes and ignores browser-supplied launcher and command", async () => {
		const { manager, proc } = fixture();
		const key = Symbol.for("piweb.terminalManager");
		const store = globalThis as Record<symbol, unknown>;
		const existing = store[key];
		store[key] = manager;
		try {
			const url = "http://localhost/api/terminal";
			const create = (title: unknown) => createTerminal(new Request(url, {
				method: "POST", body: JSON.stringify({ ...input, sessionPath: "", title, launchedBy: { kind: "agent" }, initialCommand: "ignored" }),
			}));
			expect((await create(42)).status).toBe(400);
			const response = await create(" Test ");
			expect(response.status).toBe(201);
			const { data: { terminal } } = await response.json();
			expect(terminal).toMatchObject({ title: "Test", launchedBy: { kind: "user" } });
			const interrupt = (init?: RequestInit) => interruptTerminal(new Request(url + "/shared/interrupt", { method: "POST", ...init }), { params: Promise.resolve({ id: input.id }) });
			expect((await interrupt()).status).toBe(400);
			expect((await interrupt({ body: JSON.stringify({ scopeKey: "/other" }) })).status).toBe(403);
			expect(proc.write).not.toHaveBeenCalled();
			const ok = await interrupt({ headers: { "x-piweb-terminal-scope": encodeURIComponent(terminal.sessionPath) } });
			expect(await ok.json()).toMatchObject({ success: true, data: { terminal: { id: input.id, state: "running" } } });
			expect((await interrupt({ body: JSON.stringify({ scopeKey: terminal.sessionPath }) })).status).toBe(200);
			expect(proc.write.mock.calls).toEqual([["\x03"], ["\x03"]]);
		} finally {
			store[key] = existing;
		}
	});
});
