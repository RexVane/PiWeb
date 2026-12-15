// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TerminalPanel } from "@/components/TerminalPanel";
import { resetTerminalClientState, writeTerminalInput } from "@/lib/terminal-client";

const xtermMocks = vi.hoisted(() => ({
	instances: [] as Array<{
		written: string[];
		disposed: boolean;
		options: Record<string, unknown>;
		textarea: HTMLTextAreaElement | null;
		clearedCount: number;
		customKeyHandler: ((e: KeyboardEvent) => boolean) | null;
	}>,
	onDataHandlers: [] as Array<(data: string) => void>,
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({
	FitAddon: class {
		fit() {}
	},
}));
vi.mock("@xterm/xterm", () => ({
	Terminal: class {
		cols = 80;
		rows = 24;
		options: Record<string, unknown>;
		written: string[] = [];
		disposed = false;
		textarea: HTMLTextAreaElement | null = null;
		clearedCount = 0;
		customKeyHandler: ((e: KeyboardEvent) => boolean) | null = null;
		constructor(opts: Record<string, unknown>) {
			this.options = opts;
			xtermMocks.instances.push(this);
		}
		loadAddon() {}
		open(el: HTMLElement) {
			const ta = document.createElement("textarea");
			el.appendChild(ta);
			this.textarea = ta;
		}
		reset() {
			this.written.length = 0;
		}
		clear() {
			this.clearedCount += 1;
		}
		resize(cols: number, rows: number) {
			this.cols = cols;
			this.rows = rows;
		}
		write(data: string) {
			this.written.push(data);
		}
		focus() {}
		attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean) {
			this.customKeyHandler = fn;
		}
		onData(cb: (data: string) => void) {
			xtermMocks.onDataHandlers.push(cb);
			return { dispose: () => {} };
		}
		dispose() {
			this.disposed = true;
		}
	},
}));

describe("TerminalPanel", () => {
	const shell = { path: "/bin/zsh", name: "zsh", args: ["-i"] };
	let serverTerminals: Array<{
		id: string;
		sessionPath: string;
		title: string;
		shell: typeof shell;
		cwd: string;
		cols: number;
		rows: number;
		state: "running";
		exitCode: null;
		controllerId?: string;
	}>;
	let nextId: number;
	let deleteCalls: string[];
	let createBodies: Array<{ shellPath?: string }>;
	let inputCalls: Array<{ id: string; data: string }>;
	let esInstances: Array<{
		onopen: (() => void) | null;
		onmessage: ((e: MessageEvent) => void) | null;
		listeners: Map<string, Array<(e: Event) => void>>;
	}>;
	let snapshotOverride: (() => Promise<{ info: (typeof serverTerminals)[number]; screen: string; sequence: number }>) | null;

	beforeEach(() => {
		resetTerminalClientState();
		xtermMocks.instances = [];
		xtermMocks.onDataHandlers = [];
		serverTerminals = [];
		nextId = 1;
		deleteCalls = [];
		createBodies = [];
		inputCalls = [];
		esInstances = [];
		snapshotOverride = null;

		vi.stubGlobal(
			"EventSource",
			class {
				onopen: (() => void) | null = null;
				onmessage: ((e: MessageEvent) => void) | null = null;
				listeners = new Map<string, Array<(e: Event) => void>>();
				constructor() {
					esInstances.push(this);
				}
				addEventListener(type: string, cb: (e: Event) => void) {
					const list = this.listeners.get(type) ?? [];
					list.push(cb);
					this.listeners.set(type, list);
				}
				close() {}
			},
		);

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				if (url.startsWith("/api/terminal?") && method === "GET") {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								support: { available: true },
								environment: { cwd: "/workspace", maxCols: 500, maxRows: 200, maxInputBytes: 65536, scrollback: 1000 },
								shells: [shell, { path: "/bin/bash", name: "bash", args: ["-i"] }],
								defaultShell: shell,
								terminals: serverTerminals,
								cleanup: [],
							},
						}),
					};
				}
				if (url === "/api/terminal" && method === "POST") {
					const body = JSON.parse(String(init?.body ?? "{}")) as { shellPath?: string };
					createBodies.push(body);
					const chosenShell = body.shellPath === "/bin/bash"
						? { path: "/bin/bash", name: "bash", args: ["-l", "-i"] }
						: shell;
					const created = {
						id: `term-${nextId++}`,
						sessionPath: "/session-1",
						title: chosenShell.name,
						shell: chosenShell,
						cwd: "/workspace",
						cols: 80,
						rows: 24,
						state: "running" as const,
						exitCode: null,
					};
					serverTerminals.push(created);
					return { ok: true, status: 201, json: async () => ({ success: true, data: { terminal: created } }) };
				}
				const attachMatch = url.match(/\/api\/terminal\/([^/]+)\/attach$/);
				if (attachMatch && method === "POST") {
					const body = JSON.parse(String(init?.body ?? "{}")) as { attachmentId: string };
					const term = serverTerminals.find((item) => item.id === attachMatch[1])!;
					term.controllerId = body.attachmentId;
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { info: term, screen: `prompt:${term.id}$ `, sequence: 0 } }),
					};
				}
				const delMatch = url.match(/\/api\/terminal\/([^/]+)$/);
				if (delMatch && method === "DELETE") {
					deleteCalls.push(delMatch[1]!);
					serverTerminals = serverTerminals.filter((item) => item.id !== delMatch[1]);
					return { ok: true, status: 200, json: async () => ({ success: true, data: { closed: true } }) };
				}
				const snapshotMatch = url.match(/\/api\/terminal\/([^/]+)\/snapshot$/);
				if (snapshotMatch && method === "GET") {
					if (snapshotOverride) {
						const data = await snapshotOverride();
						return { ok: true, status: 200, json: async () => ({ success: true, data }) };
					}
					const term = serverTerminals.find((item) => item.id === snapshotMatch[1])!;
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { info: term, screen: `prompt:${term.id}$ `, sequence: 0 } }),
					};
				}
				const inputMatch = url.match(/\/api\/terminal\/([^/]+)\/input$/);
				if (inputMatch && method === "POST") {
					const body = JSON.parse(String(init?.body ?? "{}")) as { data: string };
					inputCalls.push({ id: inputMatch[1]!, data: body.data });
					return { ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) };
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) };
			}),
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("stays empty on open without auto-spawning, creates terminals on click, and kills the shell when its tab is closed", async () => {
		render(<TerminalPanel cwd="/workspace" sessionPath="/session-1" onClose={() => {}} />);

		// Opening the terminal panel should never auto-create a shell process.
		expect(await screen.findByTestId("terminal-empty")).toBeTruthy();
		expect(createBodies).toHaveLength(0);

		// Explicitly creating the first terminal starts the default shell and renders its snapshot.
		fireEvent.click(screen.getByTestId("terminal-empty-new-btn"));
		const firstTab = await screen.findByTestId("terminal-tab-term-1");
		expect(firstTab.textContent).toContain("zsh");
		await waitFor(() => expect(xtermMocks.instances[0]?.written.join("")).toContain("prompt:term-1$"));

		// Select bash via custom popover menu before creating second terminal tab
		fireEvent.click(screen.getByTestId("terminal-shell-select"));
		const listbox = await screen.findByRole("listbox", { name: "默认 Shell" });
		fireEvent.click(within(listbox).getByRole("option", { name: "bash" }));
		fireEvent.click(screen.getByTestId("terminal-new-btn"));
		expect(await screen.findByTestId("terminal-tab-term-2")).toBeTruthy();
		expect(createBodies[1]?.shellPath).toBe("/bin/bash");

		// Closing tab 2 calls DELETE /api/terminal/term-2 to stop its backing shell
		fireEvent.click(screen.getByTestId("terminal-tab-close-term-2"));
		await waitFor(() => expect(deleteCalls).toContain("term-2"));
		expect(screen.queryByTestId("terminal-tab-term-2")).toBeNull();
		expect(screen.getByTestId("terminal-tab-term-1")).toBeTruthy();

		// Closing the last tab kills its shell and stays empty instead of respawning
		fireEvent.click(screen.getByTestId("terminal-tab-close-term-1"));
		await waitFor(() => expect(deleteCalls).toContain("term-1"));
		expect(await screen.findByTestId("terminal-empty")).toBeTruthy();

		// User can explicitly create a new terminal afterwards
		fireEvent.click(screen.getByTestId("terminal-empty-new-btn"));
		expect(await screen.findByTestId("terminal-tab-term-3")).toBeTruthy();
	});

	it("detaches instead of killing the shell when the panel unmounts (e.g. switching drawer tabs)", async () => {
		const beacon = vi.fn(() => true);
		Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });

		const { unmount } = render(<TerminalPanel cwd="/workspace" sessionPath="/session-1" onClose={() => {}} />);
		fireEvent.click(await screen.findByTestId("terminal-empty-new-btn"));
		await screen.findByTestId("terminal-tab-term-1");
		await waitFor(() => expect(xtermMocks.instances[0]?.written.join("")).toContain("prompt:term-1$"));

		unmount();
		expect(deleteCalls).toEqual([]);
		expect(beacon).toHaveBeenCalledWith("/api/terminal/term-1/detach", expect.any(Blob));
	});

	it("displays active workspace directory and deduplicates double IME commits without blocking intentional repeats", async () => {
		render(<TerminalPanel cwd="/Users/demo/Agent/PiWeb" sessionPath="/session-1" onClose={() => {}} />);
		fireEvent.click(await screen.findByTestId("terminal-empty-new-btn"));
		await screen.findByTestId("terminal-tab-term-1");
		await waitFor(() => expect(xtermMocks.onDataHandlers.length).toBeGreaterThan(0));

		const cwdBadge = screen.getByTestId("terminal-cwd");
		expect(cwdBadge.getAttribute("title")).toBe("/workspace");
		expect(cwdBadge.textContent).toBe("workspace");

		const instance = xtermMocks.instances[0]!;
		const emit = xtermMocks.onDataHandlers[0]!;
		const textarea = instance.textarea!;

		// Cmd+K clears viewport locally
		expect(instance.customKeyHandler?.(new KeyboardEvent("keydown", { key: "k", metaKey: true }))).toBe(false);
		expect(instance.clearedCount).toBe(1);

		// Simulate IME commit emitting twice (keydown finalize + compositionend setTimeout)
		fireEvent.compositionStart(textarea);
		fireEvent.compositionUpdate(textarea, { data: "codex" });
		fireEvent.compositionEnd(textarea, { data: "codex" });
		emit("codex");
		emit("codex");
		emit("\r");

		await waitFor(() => expect(inputCalls.map((item) => item.data).join("")).toBe("codex\r"));

		// A fresh composition can intentionally commit the same string again
		fireEvent.compositionStart(textarea);
		fireEvent.compositionUpdate(textarea, { data: "codex" });
		fireEvent.compositionEnd(textarea, { data: "codex" });
		emit("codex");

		await waitFor(() => expect(inputCalls.map((item) => item.data).join("")).toBe("codex\rcodex"));
	});

	it("serializes queued terminal writes strictly in FIFO order", async () => {
		const order: string[] = [];
		let releaseFirst: (() => void) | null = null;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body ?? "{}")) as { data: string };
				order.push(body.data);
				if (order.length === 1) {
					await new Promise<void>((resolve) => {
						releaseFirst = resolve;
					});
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) };
			}),
		);

		const p1 = writeTerminalInput("term-fifo", "att-1", "a");
		const p2 = writeTerminalInput("term-fifo", "att-1", "b");
		const p3 = writeTerminalInput("term-fifo", "att-1", "c");
		expect(order).toEqual(["a"]);
		releaseFirst!();
		await Promise.all([p1, p2, p3]);
		expect(order).toEqual(["a", "bc"]);
	});

	it("preserves newer live frames when an older HTTP resync snapshot arrives late", async () => {
		let resolveSnapshot: ((value: { info: (typeof serverTerminals)[number]; screen: string; sequence: number }) => void) | null = null;
		snapshotOverride = () =>
			new Promise((resolve) => {
				resolveSnapshot = resolve;
			});

		render(<TerminalPanel cwd="/workspace" sessionPath="/session-1" onClose={() => {}} />);
		fireEvent.click(await screen.findByTestId("terminal-empty-new-btn"));
		await screen.findByTestId("terminal-tab-term-1");
		await waitFor(() => expect(xtermMocks.instances[0]?.written.join("")).toContain("prompt:term-1$ "));

		const es = esInstances[0]!;
		const sendOutput = (sequence: number, data: string) => {
			es.onmessage?.(
				new MessageEvent("message", {
					data: JSON.stringify({ type: "terminal_output", terminalId: "term-1", sessionPath: "/session-1", sequence, data }),
				}),
			);
		};

		// Advance live stream to seq 1, then trigger resync while HTTP snapshot stays in flight.
		sendOutput(1, "L1|");
		expect(xtermMocks.instances[0]!.written.join("")).toBe("prompt:term-1$ L1|");

		for (const cb of es.listeners.get("resync") ?? []) cb(new Event("resync"));
		await waitFor(() => expect(resolveSnapshot).not.toBeNull());

		// Live frames 2 and 3 arrive before the delayed HTTP snapshot settles.
		sendOutput(2, "L2|");
		sendOutput(3, "L3|");

		// Delayed snapshot only contains up to seq 1 (older than live frames 2 and 3).
		resolveSnapshot!({ info: serverTerminals[0]!, screen: "S1|", sequence: 1 });
		await waitFor(() => expect(xtermMocks.instances[0]!.written.join("")).toBe("S1|L2|L3|"));

		// Follow-up frame 4 continues seamlessly with no lost output.
		sendOutput(4, "L4|");
		expect(xtermMocks.instances[0]!.written.join("")).toBe("S1|L2|L3|L4|");
	});
});
