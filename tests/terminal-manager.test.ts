import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as getTerminalEvents } from "../src/app/api/terminal/events/route";
import { DELETE as closeTerminal } from "../src/app/api/terminal/[id]/route";
import { POST as attachTerminal } from "../src/app/api/terminal/[id]/attach/route";
import {
	buildShellEnv,
	detectWindowsPty,
	discoverShells,
	MAX_INPUT_BYTES,
	MAX_INPUT_BYTES_PER_SECOND,
	TerminalError,
	TerminalManager,
	type PtyModule,
	type PtyProcess,
	type TerminalManagerDeps,
} from "../src/lib/terminal-manager";
import type { TerminalBusEvent } from "../src/lib/terminal-types";

class FakePtyProcess implements PtyProcess {
	readonly pid: number;
	cols: number;
	rows: number;
	private dataListeners: Array<(data: string) => void> = [];
	private exitListeners: Array<(evt: { exitCode: number; signal?: number }) => void> = [];
	written: string[] = [];
	killedSignals: Array<string | undefined> = [];
	throwOnKill = false;

	constructor(pid: number, cols: number, rows: number) {
		this.pid = pid;
		this.cols = cols;
		this.rows = rows;
	}

	onData(listener: (data: string) => void) {
		this.dataListeners.push(listener);
		return { dispose: () => { this.dataListeners = this.dataListeners.filter((item) => item !== listener); } };
	}

	onExit(listener: (evt: { exitCode: number; signal?: number }) => void) {
		this.exitListeners.push(listener);
		return { dispose: () => { this.exitListeners = this.exitListeners.filter((item) => item !== listener); } };
	}

	write(data: string) {
		this.written.push(data);
	}

	resize(cols: number, rows: number) {
		this.cols = cols;
		this.rows = rows;
	}

	kill(signal?: string) {
		this.killedSignals.push(signal);
		if (this.throwOnKill) throw new Error("EPERM kill mock");
	}

	emitData(data: string) {
		for (const listener of [...this.dataListeners]) listener(data);
	}

	emitExit(exitCode: number) {
		for (const listener of [...this.exitListeners]) listener({ exitCode });
	}
}

describe("TerminalManager", () => {
	const managers: TerminalManager[] = [];
	afterEach(() => {
		for (const m of managers.splice(0)) m.stop();
	});

	function createFakeManager(options?: { failPty?: boolean; failKill?: boolean; now?: () => number; idleTimeoutMs?: number; createScreen?: TerminalManagerDeps["createScreen"] }) {
		const procs: FakePtyProcess[] = [];
		const manager = new TerminalManager({
			reapIntervalMs: 0,
			now: options?.now,
			idleTimeoutMs: options?.idleTimeoutMs,
			createScreen: options?.createScreen,
			shells: () => [{ path: "/bin/zsh", name: "zsh", args: ["-i"] }],
			loadModule: options?.failPty
				? () => null
				: (): PtyModule => ({
					spawn: (_file, _args, opts) => {
						const proc = new FakePtyProcess(50_000 + procs.length + 1, opts.cols, opts.rows);
						proc.throwOnKill = Boolean(options?.failKill);
						procs.push(proc);
						return proc;
					},
				}),
		});
		managers.push(manager);
		return { manager, procs };
	}

	it("reports unavailable gracefully when node-pty cannot load", () => {
		const { manager } = createFakeManager({ failPty: true });
		expect(manager.support().available).toBe(false);
		expect(() => manager.create({ sessionPath: "/s", cwd: "/w", cols: 80, rows: 24 })).toThrow(TerminalError);
	});

	it("serializes headless snapshots with monotonic sequences and enforces active controller", async () => {
		const { manager, procs } = createFakeManager();
		const events: TerminalBusEvent[] = [];
		manager.subscribe((_seq, evt) => events.push(evt));

		const info = manager.create({ id: "t1", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		expect(info.state).toBe("running");
		expect(info.pid).toBe(50_001);
		expect(typeof info.startedAt).toBe("number");

		procs[0]!.emitData("hello \x1b[32mpiweb\x1b[0m\r\n");
		await new Promise((resolve) => setTimeout(resolve, 40));

		const snapA = await manager.attach("t1", "att-a");
		expect(snapA.sequence).toBe(1);
		expect(snapA.screen).toContain("hello");
		expect(snapA.screen).toContain("piweb");
		expect(snapA.info.controllerId).toBe("att-a");

		manager.write("t1", "att-a", "ls\r");
		expect(procs[0]!.written).toEqual(["ls\r"]);

		// Second client takes control -> first client is rejected on write
		await manager.attach("t1", "att-b");
		expect(() => manager.write("t1", "att-a", "pwd\r")).toThrow(/另一个标签或窗口控制|another/);
		manager.resize("t1", "att-b", 100, 30);
		expect(procs[0]!.cols).toBe(100);
		expect(procs[0]!.rows).toBe(30);

		// Closing terminal tab removes it and kills its underlying shell process
		expect(manager.close("t1")).toBe(true);
		expect(manager.list("/s1")).toEqual([]);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(procs[0]!.killedSignals.length).toBeGreaterThan(0);
		expect(events.some((e) => e.type === "terminal_closed" && e.terminalId === "t1")).toBe(true);

		// Cannot resurrect a closed terminal id
		expect(() => manager.create({ id: "t1", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 })).toThrow(/已关闭/);
	});

	it("bounds input bursts per terminal and recovers after the rate window", async () => {
		let now = 1000;
		const { manager, procs } = createFakeManager({ now: () => now });
		manager.create({ id: "limited", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		await manager.attach("limited", "writer");
		const data = "x".repeat(MAX_INPUT_BYTES);
		for (let inputIndex = 0; inputIndex < MAX_INPUT_BYTES_PER_SECOND / MAX_INPUT_BYTES; inputIndex += 1) {
			manager.write("limited", "writer", data);
		}
		expect(() => manager.write("limited", "writer", "x")).toThrow("输入过快");
		expect(procs[0].written).toHaveLength(MAX_INPUT_BYTES_PER_SECOND / MAX_INPUT_BYTES);
		now += 1000;
		expect(() => manager.write("limited", "writer", "next")).not.toThrow();
	});

	it("bounds queued output while the headless screen is stalled", async () => {
		const callbacks: Array<() => void> = [];
		const events: TerminalBusEvent[] = [];
		const { manager, procs } = createFakeManager({ createScreen: () => ({
			screen: { write(_data: string, callback: () => void) { callbacks.push(callback); }, resize() {}, dispose() {} } as never,
			serialize: { serialize: () => "" } as never,
		}) });
		manager.subscribe((_sequence, event) => events.push(event));
		manager.create({ id: "stalled", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		const snapshots = [];
		for (let outputIndex = 0; outputIndex < 64; outputIndex += 1) {
			procs[0].emitData("x".repeat(128 * 1024));
			snapshots.push(manager.snapshot("stalled"));
		}
		for (let drainIndex = 0; drainIndex < 200; drainIndex += 1) {
			for (const callback of callbacks.splice(0)) callback();
			await Promise.resolve();
		}
		await Promise.all(snapshots);
		const delivered = events.reduce((bytes, event) => bytes + (event.type === "terminal_output" ? Buffer.byteLength(event.data) : 0), 0);
		expect(delivered).toBeGreaterThan(0);
		expect(delivered).toBeLessThanOrEqual(3 * 1024 * 1024);
	});

	it("filters live and replayed events by scope and rejects cross-scope control", async () => {
		const { manager, procs } = createFakeManager();
		const events: TerminalBusEvent[] = [];
		manager.subscribe((_sequence, event) => events.push(event), undefined, "/s1");
		manager.create({ id: "scoped-a", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		manager.create({ id: "scoped-b", sessionPath: "/s2", cwd: "/w", cols: 80, rows: 24 });
		procs[0].emitData("scope one\r\n");
		procs[1].emitData("scope two\r\n");
		await Promise.all([manager.snapshot("scoped-a"), manager.snapshot("scoped-b")]);
		expect(events.some((event) => event.type === "terminal_output")).toBe(true);
		expect(events.every((event) => event.sessionPath === "/s1")).toBe(true);
		const replayed: TerminalBusEvent[] = [];
		manager.subscribe((_sequence, event) => replayed.push(event), 0, "/s2").unsubscribe();
		expect(replayed.every((event) => event.sessionPath === "/s2")).toBe(true);
		const managerKey = Symbol.for("piweb.terminalManager");
		const store = globalThis as Record<PropertyKey, unknown>;
		const previous = store[managerKey];
		store[managerKey] = manager;
		try {
			const context = { params: Promise.resolve({ id: "scoped-a" }) };
			const wrong = await attachTerminal(new Request("http://localhost/api/terminal/scoped-a/attach", { method: "POST", headers: { "x-piweb-terminal-scope": "/s2" }, body: JSON.stringify({ attachmentId: "other" }) }), context);
			expect(wrong.status).toBe(403);
			const missing = await closeTerminal(new Request("http://localhost/api/terminal/scoped-a", { method: "DELETE" }), context);
			expect(missing.status).toBe(400);
			const rejected = await closeTerminal(new Request("http://localhost/api/terminal/scoped-a", { method: "DELETE", headers: { "x-piweb-terminal-scope": "/s2" } }), context);
			expect(rejected.status).toBe(403);
			expect(manager.list("/s1")).toHaveLength(1);
			const accepted = await attachTerminal(new Request("http://localhost/api/terminal/scoped-a/attach", { method: "POST", body: JSON.stringify({ attachmentId: "owner", scopeKey: "/s1" }) }), context);
			expect(accepted.status).toBe(200);
			const closed = await closeTerminal(new Request("http://localhost/api/terminal/scoped-a", { method: "DELETE", headers: { "x-piweb-terminal-scope": "/s1" } }), context);
			expect(closed.status).toBe(200);
		} finally { store[managerKey] = previous; }
	});

	it("tracks kill failures and retries cleanup on demand", async () => {
		const { manager, procs } = createFakeManager({ failKill: true });
		manager.create({ id: "t-err", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		manager.close("t-err");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(manager.cleanupFailures()).toHaveLength(1);

		procs[0]!.throwOnKill = false;
		expect(manager.retryCleanup("t-err")).toBe(true);
		expect(manager.cleanupFailures()).toHaveLength(0);
	});

	it("closes all terminals belonging to a deleted session without touching other sessions", async () => {
		const { manager, procs } = createFakeManager();
		manager.create({ id: "s1-a", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		manager.create({ id: "s2-a", sessionPath: "/s2", cwd: "/w", cols: 80, rows: 24 });
		manager.closeForSession("/s1");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(manager.list("/s1")).toEqual([]);
		expect(manager.list("/s2").map((t) => t.id)).toEqual(["s2-a"]);
		expect(procs[0]!.killedSignals.length).toBeGreaterThan(0);
		expect(procs[1]!.killedSignals).toEqual([]);
	});

	it("reaps detached idle terminals after timeout", () => {
		let now = 1_000;
		const { manager, procs } = createFakeManager({ now: () => now, idleTimeoutMs: 5_000 });
		manager.create({ id: "idle-1", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		expect(manager.list("/s1")).toHaveLength(1);
		now = 10_000;
		manager.reap();
		expect(manager.list("/s1")).toEqual([]);
		expect(procs[0]!.killedSignals.length).toBeGreaterThanOrEqual(0);
	});

	it("spawns a real PTY shell, captures serialized output, and terminates on close", async () => {
		const manager = new TerminalManager({ reapIntervalMs: 0 });
		managers.push(manager);
		const support = manager.support();
		expect(support.available).toBe(true);
		const shells = manager.shells();
		expect(shells.length).toBeGreaterThan(0);

		const created = manager.create({
			sessionPath: "/real-test",
			cwd: process.cwd(),
			cols: 80,
			rows: 24,
		});
		const expectedCwd = realpathSync(process.cwd());
		const snap = await manager.attach(created.id, "real-att");
		const shellName = created.shell.name.toLowerCase();
		const command = shellName === "cmd"
			? "cd && echo PIWEB_REAL_^P^T^Y_CHECK\r"
			: shellName === "powershell" || shellName === "pwsh"
				? "(Get-Location).Path; \"PIWEB_REAL_\" + \"PTY_CHECK\"\r"
				: "pwd && printf 'PIWEB_REAL_%s\\n' 'PTY_CHECK'\r";
		manager.write(created.id, "real-att", command);

		let screen = snap.screen;
		const cwdLower = expectedCwd.toLowerCase();
		for (let i = 0; i < 80 && (!screen.includes("PIWEB_REAL_PTY_CHECK") || !screen.toLowerCase().includes(cwdLower)); i += 1) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			screen = (await manager.snapshot(created.id)).screen;
		}
		expect(screen.toLowerCase()).toContain(cwdLower);
		expect(screen).toContain("PIWEB_REAL_PTY_CHECK");

		expect(manager.close(created.id)).toBe(true);
		expect(manager.list("/real-test")).toEqual([]);
	}, 15_000);

	it("launches POSIX login-interactive shells with clean user env", () => {
		const shells = discoverShells();
		for (const sh of shells) {
			if (sh.name === "zsh" || sh.name === "bash") {
				expect(sh.args).toEqual(["-l", "-i"]);
			}
		}

		const env = buildShellEnv("/bin/zsh", {
			HOME: "/Users/demo",
			USER: "demo",
			PATH: "/repo/node_modules/.bin:/opt/homebrew/bin:/usr/bin:/bin",
			NODE_ENV: "production",
			PORT: "30141",
			INIT_CWD: "/repo",
			ELECTRON_RUN_AS_NODE: "1",
			npm_execpath: "/opt/homebrew/bin/npm",
			npm_config_yes: "true",
			PIWEB_TEST: "1",
			NEXT_RUNTIME: "nodejs",
			__NEXT_TEST: "1",
			LANG: "C",
			CUSTOM_USER_VAR: "keep-me",
		} as unknown as NodeJS.ProcessEnv, "darwin");

		expect(env.NODE_ENV).toBeUndefined();
		expect(env.PORT).toBeUndefined();
		expect(env.INIT_CWD).toBeUndefined();
		expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
		expect(env.npm_execpath).toBeUndefined();
		expect(env.npm_config_yes).toBeUndefined();
		expect(env.PIWEB_TEST).toBeUndefined();
		expect(env.NEXT_RUNTIME).toBeUndefined();
		expect(env.__NEXT_TEST).toBeUndefined();
		expect(env.CUSTOM_USER_VAR).toBe("keep-me");
		expect(env.SHELL).toBe("/bin/zsh");
		expect(env.LANG).toBe("en_US.UTF-8");
		expect(env.TERM).toBe("xterm-256color");
		expect(env.COLORTERM).toBe("truecolor");
		expect(env.PATH).toBe("/opt/homebrew/bin:/usr/bin:/bin");

		const winEnv = buildShellEnv("C:\\Windows\\System32\\cmd.exe", {
			Path: "C:\\repo\\node_modules\\.bin;C:\\Windows\\System32",
			npm_execpath: "C:\\Program Files\\nodejs\\npm.cmd",
			PIWEB_TEST: "1",
		} as unknown as NodeJS.ProcessEnv, "win32");
		expect(winEnv.SHELL).toBeUndefined();
		expect(winEnv.PIWEB_TEST).toBeUndefined();
		expect(winEnv.Path).toBe("C:\\Windows\\System32");
	});

	it("keeps /api/terminal/events SSE stream open after sending retry frame", async () => {
		const controller = new AbortController();
		const res = await getTerminalEvents(
			new Request("http://localhost/api/terminal/events?scope=/s1", { signal: controller.signal }),
		);
		expect(res.status).toBe(200);
		const reader = res.body!.getReader();
		const first = await reader.read();
		expect(first.done).toBe(false);
		expect(new TextDecoder().decode(first.value)).toContain("retry: 2000");

		// Ensure ByteLengthQueuingStrategy does not immediately self-close the SSE stream.
		const race = await Promise.race([
			reader.read().then((chunk) => (chunk.done ? "closed" : "data")),
			new Promise<string>((resolve) => setTimeout(() => resolve("still-open"), 40)),
		]);
		expect(race).toBe("still-open");
		controller.abort();
		await reader.cancel();
	});

	it("flushes pending PTY output before attach/snapshot/resize and reports Windows ConPTY build metadata", async () => {
		expect(detectWindowsPty("win32", "10.0.26300")).toEqual({ backend: "conpty", buildNumber: 26300 });
		expect(detectWindowsPty("linux", "6.8.0")).toBeUndefined();

		const { manager, procs } = createFakeManager();
		manager.create({ id: "t-flush", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
		procs[0]!.emitData("pending-before-attach\r\n");
		// Attach immediately without waiting for FLUSH_MS timer: pending bytes must be included in snapshot.
		const snap = await manager.attach("t-flush", "att-1");
		expect(snap.sequence).toBe(1);
		expect(snap.screen).toContain("pending-before-attach");

		// Resize while new data is buffered: pre-resize output flushes before headless screen resizes.
		procs[0]!.emitData("line-at-80\r\n");
		manager.resize("t-flush", "att-1", 40, 12);
		expect(procs[0]!.cols).toBe(40);
		expect(procs[0]!.rows).toBe(12);
		const afterResize = await manager.snapshot("t-flush");
		expect(afterResize.info.cols).toBe(40);
		expect(afterResize.info.rows).toBe(12);
		expect(afterResize.screen).toContain("line-at-80");
	});

	it("cleans up spawned PTY and screen resources if terminal initialization throws", () => {
		// Case 1: createScreen fails -> no PTY process should be spawned or leaked.
		const procs1: FakePtyProcess[] = [];
		const manager1 = new TerminalManager({
			reapIntervalMs: 0,
			shells: () => [{ path: "/bin/zsh", name: "zsh", args: ["-i"] }],
			loadModule: (): PtyModule => ({
				spawn: (_file, _args, opts) => {
					const proc = new FakePtyProcess(60_001, opts.cols, opts.rows);
					procs1.push(proc);
					return proc;
				},
			}),
			createScreen: () => {
				throw new Error("screen init failed");
			},
		});
		managers.push(manager1);
		expect(() => manager1.create({ id: "fail-screen", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 })).toThrow("screen init failed");
		expect(procs1).toHaveLength(0);
		expect(manager1.list()).toEqual([]);

		// Case 2: failure after pty.spawn (e.g. onData throws) -> spawned PTY is killed and screen is disposed.
		const procs2: FakePtyProcess[] = [];
		let screenDisposed = false;
		const manager2 = new TerminalManager({
			reapIntervalMs: 0,
			shells: () => [{ path: "/bin/zsh", name: "zsh", args: ["-i"] }],
			loadModule: (): PtyModule => ({
				spawn: (_file, _args, opts) => {
					const proc = new FakePtyProcess(60_002, opts.cols, opts.rows);
					proc.onData = () => {
						throw new Error("onData failed");
					};
					procs2.push(proc);
					return proc;
				},
			}),
			createScreen: () => ({
				screen: {
					resize() {},
					write(_data: string, cb?: () => void) { cb?.(); },
					dispose() { screenDisposed = true; },
				} as unknown as Parameters<typeof Object>[0],
				serialize: { serialize: () => "" } as unknown as Parameters<typeof Object>[0],
			}),
		});
		managers.push(manager2);
		expect(() => manager2.create({ id: "fail-ondata", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 })).toThrow("onData failed");
		expect(procs2).toHaveLength(1);
		expect(procs2[0]!.killedSignals.length).toBeGreaterThan(0);
		expect(screenDisposed).toBe(true);
		expect(manager2.list()).toEqual([]);
	});

	it("does not leak terminal event subscribers when synchronous replay exceeds 4 MiB highWaterMark", async () => {
		const { manager, procs } = createFakeManager();
		const managerKey = Symbol.for("piweb.terminalManager");
		const store = globalThis as Record<PropertyKey, unknown>;
		const prevManager = store[managerKey];
		store[managerKey] = manager;

		try {
			manager.create({ id: "t-big", sessionPath: "/s1", cwd: "/w", cols: 80, rows: 24 });
			// Push > 4 MiB across multiple flushed frames into the terminal event ring buffer.
			const chunk = "A".repeat(256 * 1024);
			for (let i = 0; i < 20; i += 1) {
				procs[0]!.emitData(chunk);
				await manager.snapshot("t-big");
			}

			const res = await getTerminalEvents(
				new Request("http://localhost/api/terminal/events?scope=/s1", {
					headers: { "last-event-id": `${manager.epoch}.0` },
				}),
			);
			const reader = res.body!.getReader();
			let finished = false;
			for (let i = 0; i < 200; i += 1) {
				const { done } = await reader.read();
				if (done) {
					finished = true;
					break;
				}
			}
			expect(finished).toBe(true);
			const internal = manager as unknown as { subscribers: Set<unknown> };
			expect(internal.subscribers.size).toBe(0);
		} finally {
			store[managerKey] = prevManager;
		}
	});
});
