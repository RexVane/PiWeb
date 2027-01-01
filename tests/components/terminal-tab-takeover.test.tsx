// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TerminalPanel } from "@/components/TerminalPanel";
import { resetTerminalClientState } from "@/lib/terminal-client";
import type { TerminalInfo } from "@/lib/terminal-types";

const xtermMocks = vi.hoisted(() => ({
	instances: [] as Array<{
		cols: number;
		rows: number;
		options: Record<string, unknown>;
		written: string[];
		disabledStdinHistory: boolean[];
		reset(): void;
	}> ,
	fitCols: 115,
	fitRows: 35,
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({
	FitAddon: class {
		fit() {
			const term = xtermMocks.instances[xtermMocks.instances.length - 1] as unknown as { cols: number; rows: number } | undefined;
			if (term) {
				term.cols = xtermMocks.fitCols;
				term.rows = xtermMocks.fitRows;
			}
		}
	},
}));
vi.mock("@xterm/xterm", () => ({
	Terminal: class {
		cols = 80;
		rows = 24;
		options: Record<string, unknown> = {};
		written: string[] = [];
		textarea: HTMLTextAreaElement | null = null;
		constructor(opts: Record<string, unknown>) {
			this.options = opts;
			xtermMocks.instances.push(this as never);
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
		resize(cols: number, rows: number) {
			this.cols = cols;
			this.rows = rows;
		}
		write(data: string) {
			this.written.push(data);
		}
		focus() {}
		onData() {
			return { dispose: () => {} };
		}
		attachCustomKeyEventHandler() {}
		dispose() {}
	},
}));

const SCOPE_KEY = "/session-takeover";
const SESSION_ID = "term-takeover";

describe("TerminalTab take control (read-only → writable)", () => {
	let term: TerminalInfo;
	let attachCalls: Array<{ body: { attachmentId: string } }>;
	let resizeCalls: Array<{ cols: number; rows: number; attachmentId: string }>;
	let attachQueue: Array<() => Promise<{ info: TerminalInfo; screen: string; sequence: number }>>;
	let esInstances: Array<{ onmessage: ((e: MessageEvent) => void) | null; url: string }>;

	beforeEach(() => {
		resetTerminalClientState();
		xtermMocks.instances = [];
		xtermMocks.fitCols = 115;
		xtermMocks.fitRows = 35;
		attachCalls = [];
		resizeCalls = [];
		attachQueue = [];
		esInstances = [];

		term = {
			id: SESSION_ID,
			sessionPath: SCOPE_KEY,
			title: "bash",
			shell: { path: "/bin/bash", name: "bash", args: [] },
			cwd: "/workspace/demo",
			cols: 80,
			rows: 24,
			state: "running",
			exitCode: null,
			controllerId: "other-writer",
		};

		Object.defineProperty(navigator, "sendBeacon", { value: vi.fn(() => true), configurable: true });
		vi.stubGlobal(
			"EventSource",
			class {
				onopen: (() => void) | null = null;
				onmessage: ((e: MessageEvent) => void) | null = null;
				url: string;
				constructor(url: string) {
					this.url = url;
					esInstances.push(this);
				}
				addEventListener() {}
				close() {}
			},
		);

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				const respond = (data: unknown, status = 200) => ({
					ok: status >= 200 && status < 300,
					status,
					json: async () => ({ success: true, data }),
				});
				if (url.startsWith("/api/terminal?") && method === "GET") {
					return respond({
						support: { available: true },
						environment: { cwd: "/workspace/demo", maxCols: 500, maxRows: 200, maxInputBytes: 65536, scrollback: 1000 },
						shells: [],
						defaultShell: null,
						terminals: [term],
						cleanup: [],
					});
				}
				const attachMatch = url.match(/\/api\/terminal\/([^/]+)\/attach$/);
				if (attachMatch && method === "POST") {
					const body = JSON.parse(String(init?.body ?? "{}")) as { attachmentId: string };
					attachCalls.push({ body });
					const handler = attachQueue.shift();
					if (handler) return respond(await handler());
					return respond({ info: { ...term, controllerId: body.attachmentId }, screen: "ATTACHED", sequence: 20 });
				}
				const resizeMatch = url.match(/\/api\/terminal\/([^/]+)\/resize$/);
				if (resizeMatch && method === "POST") {
					resizeCalls.push(JSON.parse(String(init?.body ?? "{}")) as { cols: number; rows: number; attachmentId: string });
					return respond({ ok: true });
				}
				const delMatch = url.match(/\/api\/terminal\/([^/]+)$/);
				if (delMatch && method === "DELETE") {
					return respond({ closed: true });
				}
				return respond({});
			}),
		);
	});

	afterEach(() => {
		cleanup();
		resetTerminalClientState();
		vi.unstubAllGlobals();
	});

	it("updates expectedSeq from the takeover snapshot (skipping stale frames), drains buffered frames, and syncs size after writable", async () => {
		// 首次 attach：只读，快照序号 10
		attachQueue.push(async () => ({
			info: { ...term, controllerId: "other-writer", cols: 80, rows: 24 },
			screen: "INITIAL-SCREEN-10",
			sequence: 10,
		}));

		render(<TerminalPanel cwd="/workspace/demo" sessionPath={SCOPE_KEY} onClose={() => {}} />);
		await waitFor(() => expect(screen.getByTestId("terminal-readonly-notice")).toBeTruthy());
		const instance = xtermMocks.instances[0]!;
		await waitFor(() => expect(instance.written.join("")).toContain("INITIAL-SCREEN-10"));
		expect(instance.options.disableStdin).toBe(true);
		// 只读期间不做 PTY 尺寸同步
		expect(resizeCalls).toHaveLength(0);

		// 第二次 attach（接管）挂起，手动控制 resolve 时机
		let resolveTakeover!: () => void;
		const takeoverGate = new Promise<void>((resolve) => {
			resolveTakeover = resolve;
		});
		attachQueue.push(async () => {
			await takeoverGate;
			return {
				info: { ...term, controllerId: attachCalls[1]!.body.attachmentId, cols: 80, rows: 24 },
				screen: "TAKEOVER-SCREEN-20",
				sequence: 20,
			};
		});

		fireEvent.click(screen.getByRole("button", { name: "接管输入" }));
		await waitFor(() => expect(attachCalls).toHaveLength(2));

		// attach 请求在途期间到达序号 11、12（此时 expectedSeq 从 10 推进到 12）
		const es = esInstances.find((item) => item.url.includes("/api/terminal/events"))!;
		act(() => {
			es.onmessage?.({
				data: JSON.stringify({ type: "terminal_output", sessionPath: SCOPE_KEY, terminalId: SESSION_ID, sequence: 11, data: "LIVE-11" }),
			} as MessageEvent);
			es.onmessage?.({
				data: JSON.stringify({ type: "terminal_output", sessionPath: SCOPE_KEY, terminalId: SESSION_ID, sequence: 12, data: "LIVE-12" }),
			} as MessageEvent);
		});

		// 返回序号 20 的接管快照（已包含 11..20 的全部输出）
		await act(async () => {
			resolveTakeover();
			await takeoverGate;
		});
		await waitFor(() => expect(instance.written.join("")).toContain("TAKEOVER-SCREEN-20"));

		// 接管后才迟到的旧帧 13、14 不得重复写入屏幕；紧接着的新帧 21 必须正常写入
		act(() => {
			for (const [sequence, data] of [[13, "STALE-13"], [14, "STALE-14"], [21, "LIVE-21"]] as const) {
				es.onmessage?.({
					data: JSON.stringify({ type: "terminal_output", sessionPath: SCOPE_KEY, terminalId: SESSION_ID, sequence, data }),
				} as MessageEvent);
			}
		});

		const screenText = instance.written.join("");
		expect(screenText).toBe("TAKEOVER-SCREEN-20LIVE-21");
		expect(screenText).not.toContain("STALE-13");
		expect(screenText).not.toContain("STALE-14");

		// 写权限生效后同步本地视口尺寸（115x35）给后端 PTY
		await waitFor(() => {
			expect(resizeCalls.some((call) => call.cols === 115 && call.rows === 35 && call.attachmentId === attachCalls[1]!.body.attachmentId)).toBe(true);
		});
		expect(screen.queryByTestId("terminal-readonly-notice")).toBeNull();
	});
});
