// @vitest-environment jsdom
/**
 * Track 1B — Kettu 级终端 UI：
 * - terminal-client: interruptTerminal（带 scope 头的 POST /interrupt）与停靠位置持久化；
 * - TerminalPanel: 启动归因 / cwd / URL 胶囊 / 等待输入提示 / 停止(Ctrl+C) 与 × 关闭语义 / 三态位置切换；
 * - TerminalTab: 监听 TYPOGRAPHY_CHANGED_EVENT 与根元素 style 变更，实时更新字号/字体并重新 fit + 同步 PTY；
 * - TerminalDockHost: 底部停靠可拖高（180px..70vh，piweb.terminalBottomH）与悬浮窗拖拽/缩放/安全持久化；
 * - TerminalsSection: 「停止」(interrupt) 与「关闭」(两击确认 closeTerminalTab) 分离 + URL 胶囊 + 智能体徽标。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TerminalsSection } from "@/components/board/TerminalsSection";
import type { BoardSectionShellProps } from "@/components/board/BoardSection";
import { TerminalDockHost, clampTerminalFloatBounds, loadTerminalFloatBounds } from "@/components/TerminalDockHost";
import { TerminalPanel } from "@/components/TerminalPanel";
import { GeneralSection } from "@/components/settings/GeneralSection";
import { partitionTerminals, type TerminalPartitionResult } from "@/lib/kettu-board-client";
import {
	getTerminalClientState,
	interruptTerminal,
	loadTerminalPlacement,
	refreshTerminalState,
	resetTerminalClientState,
	saveTerminalPlacement,
	terminalsForScope,
} from "@/lib/terminal-client";
import { TERMINAL_DEFAULT_SHELL_STORAGE_KEY, TERMINAL_PLACEMENT_STORAGE_KEY, type TerminalInfo } from "@/lib/terminal-types";
import { saveTypographyPrefs } from "@/lib/theme";
import { TYPOGRAPHY_CHANGED_EVENT } from "@/lib/typography-contract";

interface MockXtermInstance {
	cols: number;
	rows: number;
	options: Record<string, unknown>;
	written: string[];
	disposed: boolean;
	textarea: HTMLTextAreaElement | null;
	clearedCount: number;
	customKeyHandler: ((e: KeyboardEvent) => boolean) | null;
}

const xtermMocks = vi.hoisted(() => ({
	instances: [] as MockXtermInstance[],
	onDataHandlers: [] as Array<(data: string) => void>,
	fitCalls: 0,
	fitCols: 100,
	fitRows: 30,
}));

vi.mock("@xterm/xterm/css/xterm.css", () => ({}));
vi.mock("@xterm/addon-fit", () => ({
	FitAddon: class {
		fit() {
			xtermMocks.fitCalls += 1;
			const term = xtermMocks.instances[xtermMocks.instances.length - 1];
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

type MockTerminal = TerminalInfo & { state: TerminalInfo["state"] };

let serverTerminals: MockTerminal[];
let nextId: number;
let interruptCalls: Array<{ id: string; scopeHeader: string | null; body: unknown }>;
let resizeCalls: Array<{ id: string; body: { attachmentId: string; cols: number; rows: number } }>;
let deleteCalls: string[];
let createBodies: Array<Record<string, unknown>>;

function headerValue(headers: HeadersInit | undefined, name: string): string | null {
	if (!headers) return null;
	const target = name.toLowerCase();
	if (typeof Headers !== "undefined" && headers instanceof Headers) return headers.get(name);
	if (Array.isArray(headers)) {
		const hit = headers.find(([key]) => key.toLowerCase() === target);
		return hit ? hit[1] : null;
	}
	const record = headers as Record<string, string>;
	for (const key of Object.keys(record)) {
		if (key.toLowerCase() === target) return record[key] ?? null;
	}
	return null;
}

function seedTerminal(overrides: Partial<MockTerminal> = {}): MockTerminal {
	const term: MockTerminal = {
		id: overrides.id ?? `term-${nextId++}`,
		sessionPath: "/session-1",
		title: "zsh",
		shell: { path: "/bin/zsh", name: "zsh", args: ["-i"] },
		cwd: "/workspace/demo",
		cols: 80,
		rows: 24,
		state: "running",
		exitCode: null,
		startedAt: Date.now() - 4_000,
		launchedBy: { kind: "user" },
		urls: [],
		waitingForInput: false,
		...overrides,
	};
	serverTerminals.push(term);
	return term;
}

beforeEach(() => {
	resetTerminalClientState();
	xtermMocks.instances = [];
	xtermMocks.onDataHandlers = [];
	xtermMocks.fitCalls = 0;
	xtermMocks.fitCols = 100;
	xtermMocks.fitRows = 30;
	serverTerminals = [];
	nextId = 1;
	interruptCalls = [];
	resizeCalls = [];
	deleteCalls = [];
	createBodies = [];
	localStorage.clear();
	document.documentElement.removeAttribute("style");
	document.documentElement.removeAttribute("data-ds-dark-theme");
	document.documentElement.removeAttribute("data-ds-light-theme");

	const beacon = vi.fn(() => true);
	Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });

	vi.stubGlobal(
		"EventSource",
		class {
			onopen: (() => void) | null = null;
			onmessage: ((e: MessageEvent) => void) | null = null;
			listeners = new Map<string, Array<(e: Event) => void>>();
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
							environment: { cwd: "/workspace/demo", maxCols: 500, maxRows: 200, maxInputBytes: 65536, scrollback: 1000 },
							shells: [{ path: "/bin/zsh", name: "zsh", args: ["-i"] }],
							defaultShell: { path: "/bin/zsh", name: "zsh", args: ["-i"] },
							terminals: serverTerminals,
							cleanup: [],
						},
					}),
				};
			}
			if (url === "/api/terminal" && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				createBodies.push(body);
				const created = seedTerminal({
					id: `term-${nextId++}`,
					state: "running",
					exitCode: null,
					cwd: typeof body.cwd === "string" ? body.cwd : "/workspace/demo",
				});
				return { ok: true, status: 201, json: async () => ({ success: true, data: { terminal: created } }) };
			}
			const interruptMatch = url.match(/\/api\/terminal\/([^/]+)\/interrupt$/);
			if (interruptMatch && method === "POST") {
				const id = decodeURIComponent(interruptMatch[1]!);
				interruptCalls.push({
					id,
					scopeHeader: headerValue(init?.headers, "X-PiWeb-Terminal-Scope"),
					body: JSON.parse(String(init?.body ?? "{}")),
				});
				const term = serverTerminals.find((item) => item.id === id);
				if (term) {
					term.waitingForInput = false;
					term.state = "running";
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { terminal: term } }) };
			}
			const resizeMatch = url.match(/\/api\/terminal\/([^/]+)\/resize$/);
			if (resizeMatch && method === "POST") {
				resizeCalls.push({
					id: decodeURIComponent(resizeMatch[1]!),
					body: JSON.parse(String(init?.body ?? "{}")) as { attachmentId: string; cols: number; rows: number },
				});
				return { ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) };
			}
			const attachMatch = url.match(/\/api\/terminal\/([^/]+)\/attach$/);
			if (attachMatch && method === "POST") {
				const body = JSON.parse(String(init?.body ?? "{}")) as { attachmentId: string };
				const term = serverTerminals.find((item) => item.id === decodeURIComponent(attachMatch[1]!))!;
				term.controllerId = body.attachmentId;
				return {
					ok: true,
					status: 200,
					json: async () => ({ success: true, data: { info: term, screen: `prompt:${term.id}$ `, sequence: 0 } }),
				};
			}
			const snapshotMatch = url.match(/\/api\/terminal\/([^/]+)\/snapshot$/);
			if (snapshotMatch && method === "GET") {
				const term = serverTerminals.find((item) => item.id === decodeURIComponent(snapshotMatch[1]!))!;
				return {
					ok: true,
					status: 200,
					json: async () => ({ success: true, data: { info: term, screen: "ready", sequence: 0 } }),
				};
			}
			const delMatch = url.match(/\/api\/terminal\/([^/]+)$/);
			if (delMatch && method === "DELETE") {
				const id = decodeURIComponent(delMatch[1]!);
				deleteCalls.push(id);
				serverTerminals = serverTerminals.filter((item) => item.id !== id);
				return { ok: true, status: 200, json: async () => ({ success: true, data: { closed: true } }) };
			}
			return { ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) };
		}),
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	document.documentElement.removeAttribute("style");
	localStorage.clear();
});

function pointerEvent(type: string, clientX: number, clientY: number): MouseEvent {
	return new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 });
}

describe("terminal-client placement + interrupt", () => {
	it("persists placement with safe fallback and interrupts through the scoped endpoint", async () => {
		expect(loadTerminalPlacement()).toBe("side");
		expect(localStorage.getItem(TERMINAL_PLACEMENT_STORAGE_KEY)).toBeNull();
		saveTerminalPlacement("floating");
		expect(localStorage.getItem(TERMINAL_PLACEMENT_STORAGE_KEY)).toBe("floating");
		expect(loadTerminalPlacement()).toBe("floating");
		localStorage.setItem(TERMINAL_PLACEMENT_STORAGE_KEY, "garbage");
		expect(loadTerminalPlacement()).toBe("side");
		saveTerminalPlacement("bottom");
		expect(loadTerminalPlacement()).toBe("bottom");

		const term = seedTerminal({ id: "term-int", waitingForInput: true, state: "running" });
		await refreshTerminalState({ sessionPath: "/session-1", cwd: "/workspace/demo", scopeKey: "/session-1" });
		const updated = await interruptTerminal("/session-1", term.id);

		expect(interruptCalls).toHaveLength(1);
		expect(interruptCalls[0]).toEqual({
			id: "term-int",
			scopeHeader: encodeURIComponent("/session-1"),
			body: {},
		});
		expect(updated.waitingForInput).toBe(false);
		const stored = terminalsForScope(getTerminalClientState(), "/session-1").find((item) => item.id === "term-int");
		expect(stored?.waitingForInput).toBe(false);
	});
});

describe("TerminalPanel Kettu metadata bar", () => {
	it("shows agent attribution, cwd tooltip, URL pills, waiting hint and interrupts without closing the tab", async () => {
		seedTerminal({
			id: "term-meta",
			cwd: "/workspace/demo",
			launchedBy: { kind: "agent", label: "Pi" },
			startedAt: Date.now() - 5_000,
			urls: [
				{ url: "http://localhost:5173/", display: "localhost:5173", detectedAt: Date.now() },
				{ url: "http://127.0.0.1:3000/api", display: "127.0.0.1:3000/api", detectedAt: Date.now() - 1000 },
			],
			waitingForInput: true,
		});
		render(<TerminalPanel cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />);
		await waitFor(() => expect(xtermMocks.instances.length).toBe(1));
		await waitFor(() => expect(xtermMocks.instances[0]!.written.join("")).toContain("prompt:term-meta$"));

		expect(screen.getByTestId("terminal-launcher").textContent).toContain("由 Pi 启动 · 刚刚");
		const cwd = screen.getByTestId("terminal-cwd");
		expect(cwd.getAttribute("title")).toBe("/workspace/demo");
		expect(cwd.textContent).toBe("workspace/demo");

		const pills = screen.getAllByTestId("terminal-url-pill");
		expect(pills).toHaveLength(2);
		expect(pills[0]!.tagName).toBe("A");
		expect(pills[0]!.getAttribute("href")).toBe("http://localhost:5173/");
		expect(pills[0]!.getAttribute("target")).toBe("_blank");
		expect(pills[0]!.getAttribute("rel")).toBe("noopener noreferrer");
		expect(pills[0]!.textContent).toBe("localhost:5173");
		expect(pills[0]!.querySelector("svg")).toBeTruthy();
		expect(pills[1]!.getAttribute("href")).toBe("http://127.0.0.1:3000/api");

		expect(screen.getByTestId("terminal-waiting-hint").textContent).toBe("等待输入");

		const stop = screen.getByTestId("terminal-stop-btn") as HTMLButtonElement;
		expect(stop.textContent).toBe("停止");
		expect(stop.title).toBe("发送 Ctrl+C 中断当前命令，不关闭终端标签");
		expect(stop.disabled).toBe(false);
		fireEvent.click(stop);

		await waitFor(() => expect(interruptCalls).toHaveLength(1));
		expect(interruptCalls[0]!.id).toBe("term-meta");
		expect(interruptCalls[0]!.scopeHeader).toBe(encodeURIComponent("/session-1"));
		expect(deleteCalls).toEqual([]);
		expect(screen.getByTestId("terminal-tab-term-meta")).toBeTruthy();
		await waitFor(() => expect(screen.queryByTestId("terminal-waiting-hint")).toBeNull());
		expect(screen.getByTestId("terminal-viewport-term-meta")).toBeTruthy();
	});

	it("labels manually launched terminals and disables Stop unless running", async () => {
		seedTerminal({
			id: "term-exit",
			state: "exited",
			exitCode: 0,
			launchedBy: undefined,
			startedAt: Date.now() - 120_000,
		});
		render(<TerminalPanel cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />);
		await screen.findByTestId("terminal-meta-bar");
		expect(screen.getByTestId("terminal-launcher").textContent).toContain("手动启动 · 2 分钟前");
		expect((screen.getByTestId("terminal-stop-btn") as HTMLButtonElement).disabled).toBe(true);
		expect(screen.queryByTestId("terminal-waiting-hint")).toBeNull();
		expect(screen.queryByTestId("terminal-url-pill")).toBeNull();
	});

	it("renders the placement switcher only when onPlacementChange is provided", () => {
		const onPlacementChange = vi.fn();
		const { unmount } = render(
			<TerminalPanel
				cwd="/workspace/demo"
				sessionPath="/session-1"
				onClose={() => {}}
				placement="side"
				onPlacementChange={onPlacementChange}
			/>,
		);
		const bottom = screen.getByTestId("terminal-placement-bottom");
		const floating = screen.getByTestId("terminal-placement-floating");
		const side = screen.getByTestId("terminal-placement-side");
		expect(bottom.getAttribute("aria-label")).toBe("停靠底部");
		expect(floating.getAttribute("aria-label")).toBe("悬浮窗口");
		expect(side.getAttribute("aria-label")).toBe("停靠右侧");
		expect(side.getAttribute("aria-pressed")).toBe("true");
		expect(bottom.getAttribute("aria-pressed")).toBe("false");
		expect(screen.getByRole("group", { name: "终端停靠位置" })).toBeTruthy();
		fireEvent.click(bottom);
		expect(onPlacementChange).toHaveBeenCalledWith("bottom");
		fireEvent.click(floating);
		expect(onPlacementChange).toHaveBeenLastCalledWith("floating");
		unmount();

		render(<TerminalPanel cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} placement="floating" />);
		expect(screen.queryByTestId("terminal-placement-switcher")).toBeNull();
	});

	it("hides the inner header in embedded mode for 0 or 1 terminal and shows it for 2+ terminals", async () => {
		const { rerender } = render(<TerminalPanel embedded cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />);
		await screen.findByTestId("terminal-empty");
		expect(screen.queryByTestId("terminal-inner-header")).toBeNull();
		expect(screen.queryByTestId("terminal-shell-select")).toBeNull();

		fireEvent.click(screen.getByTestId("terminal-empty-new-btn"));
		await screen.findByTestId("terminal-meta-bar");
		expect(screen.queryByTestId("terminal-inner-header")).toBeNull();
		expect(screen.queryByTestId("terminal-shell-select")).toBeNull();

		seedTerminal({ id: "term-second", title: "pwsh" });
		await refreshTerminalState({ sessionPath: "/session-1", cwd: "/workspace/demo", scopeKey: "/session-1" });
		rerender(<TerminalPanel embedded cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />);
		await screen.findByTestId("terminal-inner-header");
		expect(screen.getByTestId("terminal-tabs")).toBeTruthy();
		expect(screen.queryByTestId("terminal-shell-select")).toBeNull();
	});
});

describe("GeneralSection default shell setting", () => {
	it("loads host shells from /api/terminal and persists selection to localStorage", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url === "/api/terminal") {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								shells: [
									{ path: "C:\\Windows\\System32\\cmd.exe", name: "cmd", args: [] },
									{ path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", name: "powershell", args: [] },
								],
								defaultShell: { path: "C:\\Windows\\System32\\cmd.exe", name: "cmd", args: [] },
							},
						}),
					};
				}
				if (url === "/api/pi-settings") {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
								retry: { enabled: true, maxRetries: 5 },
								steeringMode: "one-at-a-time",
								followUpMode: "one-at-a-time",
								httpProxy: "",
							},
						}),
					};
				}
				if (url === "/api/version") {
					return { ok: true, status: 200, json: async () => ({ success: true, data: { piWeb: "0.4.0", piEngine: "1.12.0" } }) };
				}
				if (url === "/api/web-auth") {
					return { ok: true, status: 200, json: async () => ({ success: true, data: { enabled: false, authenticated: true, localBypass: true } }) };
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { sans: [], cjk: [], mono: [], source: "fallback" } }) };
			}),
		);
		render(<GeneralSection lang="zh" setLang={() => {}} />);
		const trigger = await screen.findByRole("button", { name: "默认 Shell" });
		expect(trigger.textContent).toContain("cmd");
		fireEvent.click(trigger);
		const listbox = await screen.findByRole("listbox");
		fireEvent.click(within(listbox).getByRole("option", { name: "powershell" }));
		expect(localStorage.getItem(TERMINAL_DEFAULT_SHELL_STORAGE_KEY)).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
	});
});

describe("TerminalTab live typography sync", () => {
	it("reads CSS variables, clamps 9..24, refits and syncs PTY size on event and root style mutations", async () => {
		seedTerminal({ id: "term-font" });
		render(<TerminalPanel cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />);
		await waitFor(() => expect(xtermMocks.instances.length).toBe(1));
		const instance = xtermMocks.instances[0]!;
		await waitFor(() => expect(instance.written.join("")).toContain("prompt:term-font$"));
		expect(instance.options.fontSize).toBe(13);
		resizeCalls.length = 0;
		const fitBefore = xtermMocks.fitCalls;
		// 更大字号下 FitAddon 重新计算出的行列数会变少：新版面应同步给后端 PTY。
		xtermMocks.fitCols = 84;
		xtermMocks.fitRows = 26;

		document.documentElement.style.setProperty("--piweb-terminal-font-size", "18px");
		document.documentElement.style.setProperty("--piweb-terminal-font-family", '"JetBrains Mono", monospace');
		window.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));

		expect(instance.options.fontSize).toBe(18);
		expect(instance.options.fontFamily).toBe('"JetBrains Mono", monospace');
		expect(xtermMocks.fitCalls).toBeGreaterThan(fitBefore);
		await waitFor(() => expect(resizeCalls.some((call) => call.body.cols === 84 && call.body.rows === 26)).toBe(true));

		// document-level event also works
		document.documentElement.style.setProperty("--piweb-terminal-font-size", "17px");
		document.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));
		expect(instance.options.fontSize).toBe(17);

		// clamp 9..24
		document.documentElement.style.setProperty("--piweb-terminal-font-size", "42px");
		window.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));
		expect(instance.options.fontSize).toBe(24);
		document.documentElement.style.setProperty("--piweb-terminal-font-size", "3px");
		window.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));
		expect(instance.options.fontSize).toBe(9);

		// remove both -> defaults 13 + --font-mono fallback
		document.documentElement.style.removeProperty("--piweb-terminal-font-size");
		document.documentElement.style.removeProperty("--piweb-terminal-font-family");
		document.documentElement.style.setProperty("--font-mono", "Consolas, monospace");
		window.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));
		expect(instance.options.fontSize).toBe(13);
		expect(instance.options.fontFamily).toBe("Consolas, monospace");

		// mutating document.documentElement's style attribute alone triggers the MutationObserver path
		instance.options.fontSize = 13;
		document.documentElement.style.setProperty("--piweb-terminal-font-size", "16px");
		await waitFor(() => expect(instance.options.fontSize).toBe(16));
	});

	it("prefers --piweb-font-terminal written by saveTypographyPrefs over the legacy font var on TYPOGRAPHY_CHANGED_EVENT", async () => {
		seedTerminal({ id: "term-font-var" });
		render(<TerminalPanel cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />);
		await waitFor(() => expect(xtermMocks.instances.length).toBe(1));
		const instance = xtermMocks.instances[0]!;
		await waitFor(() => expect(instance.written.join("")).toContain("prompt:term-font-var$"));

		// Legacy var is present, but --piweb-font-terminal (written by applyTypography / saveTypographyPrefs) must win.
		document.documentElement.style.setProperty("--piweb-terminal-font-family", '"Legacy Mono", monospace');
		saveTypographyPrefs({ terminalFont: "Cascadia Code" });
		const expected = document.documentElement.style.getPropertyValue("--piweb-font-terminal").trim();
		expect(expected).toContain('"Cascadia Code"');
		expect(instance.options.fontFamily).toBe(expected);
		expect(instance.options.fontFamily).not.toBe('"Legacy Mono", monospace');

		// Directly setting --piweb-font-terminal and broadcasting the event also updates immediately.
		document.documentElement.style.setProperty("--piweb-font-terminal", '"Fira Code", monospace');
		window.dispatchEvent(new Event(TYPOGRAPHY_CHANGED_EVENT));
		expect(instance.options.fontFamily).toBe('"Fira Code", monospace');
	});
});

describe("TerminalDockHost", () => {
	it("docks bottom with a draggable handle clamped to [180px, 70vh] and persisted in piweb.terminalBottomH", async () => {
		localStorage.setItem("piweb.terminalBottomH", "260");
		render(<TerminalDockHost cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} placement="bottom" />);
		const dock = await screen.findByTestId("terminal-dock-bottom");
		await waitFor(() => expect(dock.style.height).toBe("260px"));
		const handle = screen.getByTestId("terminal-dock-bottom-handle");
		expect(handle.getAttribute("aria-valuemin")).toBe("180");
		expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
		expect(handle.getAttribute("title")).toBe("拖动调整终端高度");

		// drag up 100px -> 360px and persist
		fireEvent(handle, pointerEvent("pointerdown", 200, 400));
		fireEvent(window, pointerEvent("pointermove", 200, 300));
		expect(dock.style.height).toBe("360px");
		fireEvent(window, pointerEvent("pointerup", 200, 300));
		expect(localStorage.getItem("piweb.terminalBottomH")).toBe("360");

		// very high -> clamped to floor(70vh) for the 768px jsdom viewport
		fireEvent(handle, pointerEvent("pointerdown", 200, 500));
		fireEvent(window, pointerEvent("pointermove", 200, -700));
		expect(dock.style.height).toBe("537px");
		fireEvent(window, pointerEvent("pointerup", 200, -700));
		expect(localStorage.getItem("piweb.terminalBottomH")).toBe("537");

		// very low -> clamped to 180px
		fireEvent(handle, pointerEvent("pointerdown", 200, 100));
		fireEvent(window, pointerEvent("pointermove", 200, 5000));
		expect(dock.style.height).toBe("180px");
		fireEvent(window, pointerEvent("pointerup", 200, 5000));
		expect(localStorage.getItem("piweb.terminalBottomH")).toBe("180");

		// keyboard resizing on the separator
		fireEvent.keyDown(handle, { key: "ArrowUp" });
		expect(dock.style.height).toBe("204px");
		expect(localStorage.getItem("piweb.terminalBottomH")).toBe("204");
	});

	it("floats as a draggable, viewport-clamped window with edge/corner resize and persisted bounds", async () => {
		localStorage.setItem("piweb.terminalFloatingBounds", JSON.stringify({ x: 100, y: 80, width: 600, height: 400 }));
		render(<TerminalDockHost cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} placement="floating" />);
		const win = await screen.findByTestId("terminal-dock-floating");
		await waitFor(() => {
			expect(win.style.left).toBe("100px");
			expect(win.style.top).toBe("80px");
			expect(win.style.width).toBe("600px");
			expect(win.style.height).toBe("400px");
		});
		const header = screen.getByTestId("terminal-dock-float-handle");
		expect(header.getAttribute("title")).toBe("拖动移动终端窗口");

		// drag by +50/+30
		fireEvent(header, pointerEvent("pointerdown", 300, 100));
		fireEvent(window, pointerEvent("pointermove", 350, 130));
		expect(win.style.left).toBe("150px");
		expect(win.style.top).toBe("110px");
		fireEvent(window, pointerEvent("pointerup", 350, 130));
		expect(JSON.parse(localStorage.getItem("piweb.terminalFloatingBounds")!)).toEqual({ x: 150, y: 110, width: 600, height: 400 });

		// drag past top-left -> clamped to 0,0
		fireEvent(header, pointerEvent("pointerdown", 300, 100));
		fireEvent(window, pointerEvent("pointermove", -2000, -2000));
		expect(win.style.left).toBe("0px");
		expect(win.style.top).toBe("0px");
		fireEvent(window, pointerEvent("pointerup", -2000, -2000));
		expect(JSON.parse(localStorage.getItem("piweb.terminalFloatingBounds")!)).toEqual({ x: 0, y: 0, width: 600, height: 400 });

		// corner (se) resize +50/+40 -> 650x440
		const se = screen.getByTestId("terminal-dock-resize-se");
		fireEvent(se, pointerEvent("pointerdown", 600, 400));
		fireEvent(window, pointerEvent("pointermove", 650, 440));
		expect(win.style.width).toBe("650px");
		expect(win.style.height).toBe("440px");
		fireEvent(window, pointerEvent("pointerup", 650, 440));
		expect(JSON.parse(localStorage.getItem("piweb.terminalFloatingBounds")!)).toEqual({ x: 0, y: 0, width: 650, height: 440 });

		// east edge resize beyond viewport clamps to jsdom's 1024px viewport width
		const east = screen.getByTestId("terminal-dock-resize-e");
		fireEvent(east, pointerEvent("pointerdown", 650, 200));
		fireEvent(window, pointerEvent("pointermove", 5000, 200));
		expect(win.style.width).toBe("1024px");
		fireEvent(window, pointerEvent("pointerup", 5000, 200));

		// west edge dragged far right shrinks to the minimum width 360px
		const west = screen.getByTestId("terminal-dock-resize-w");
		fireEvent(west, pointerEvent("pointerdown", 0, 100));
		fireEvent(window, pointerEvent("pointermove", 5000, 100));
		expect(win.style.width).toBe("360px");
		fireEvent(window, pointerEvent("pointerup", 5000, 100));
		expect(JSON.parse(localStorage.getItem("piweb.terminalFloatingBounds")!).width).toBe(360);

		// all 8 resize handles are present
		for (const dir of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
			expect(screen.getByTestId(`terminal-dock-resize-${dir}`)).toBeTruthy();
		}
	});

	it("recovers safely from corrupted or off-screen persisted floating bounds", () => {
		localStorage.setItem("piweb.terminalFloatingBounds", "{bad json");
		const fallback = loadTerminalFloatBounds(1280, 800);
		expect(fallback).toEqual(clampTerminalFloatBounds({ x: Number.NaN, y: Number.NaN, width: 620, height: 420 }, 1280, 800));
		expect(fallback.x).toBeGreaterThanOrEqual(0);
		expect(fallback.y).toBeGreaterThanOrEqual(0);

		localStorage.setItem("piweb.terminalFloatingBounds", JSON.stringify({ x: -500, y: 99999, width: 200, height: 100 }));
		expect(loadTerminalFloatBounds(1280, 800)).toEqual({ x: 0, y: 580, width: 360, height: 220 });
	});

	it("renders side placement in-flow and persists placement switches (controlled callback + uncontrolled host)", () => {
		const onPlacementChange = vi.fn();
		const { unmount } = render(
			<TerminalDockHost
				cwd="/workspace/demo"
				sessionPath="/session-1"
				onClose={() => {}}
				placement="side"
				onPlacementChange={onPlacementChange}
			/>,
		);
		expect(screen.getByTestId("terminal-dock-host").getAttribute("data-placement")).toBe("side");
		fireEvent.click(screen.getByTestId("terminal-placement-bottom"));
		expect(onPlacementChange).toHaveBeenCalledWith("bottom");
		expect(localStorage.getItem(TERMINAL_PLACEMENT_STORAGE_KEY)).toBe("bottom");
		// controlled placement remains side until the parent updates it
		expect(screen.getByTestId("terminal-dock-host").getAttribute("data-placement")).toBe("side");
		unmount();

		localStorage.setItem(TERMINAL_PLACEMENT_STORAGE_KEY, "bottom");
		const { unmount: unmount2 } = render(
			<TerminalDockHost cwd="/workspace/demo" sessionPath="/session-1" onClose={() => {}} />,
		);
		expect(screen.getByTestId("terminal-dock-bottom")).toBeTruthy();
		fireEvent.click(screen.getByTestId("terminal-placement-floating"));
		expect(screen.getByTestId("terminal-dock-floating")).toBeTruthy();
		expect(localStorage.getItem(TERMINAL_PLACEMENT_STORAGE_KEY)).toBe("floating");
		unmount2();
	});
});

describe("TerminalsSection board actions", () => {
	it("separates Stop (Ctrl+C interrupt) from two-click Close (kill tab) and shows URL chip + agent badge", async () => {
		const term = seedTerminal({
			id: "term-board",
			title: "dev server",
			processName: "npm",
			state: "running",
			startedAt: Date.now() - 10_000,
			launchedBy: { kind: "agent", label: "Codex" },
			urls: [{ url: "http://localhost:5173", display: "localhost:5173", detectedAt: Date.now() }],
		});
		const partition: TerminalPartitionResult = partitionTerminals([term]);
		const shell: BoardSectionShellProps = {
			index: 0,
			open: true,
			onToggleOpen: vi.fn(),
			drawerOpen: false,
			onToggleDrawer: vi.fn(),
			dragging: false,
			dropPosition: null,
			onDragStart: vi.fn(),
			onDragEnd: vi.fn(),
			onDragOver: vi.fn(),
			onDragLeave: vi.fn(),
			onDrop: vi.fn(),
			gripRef: vi.fn(),
			onGripKeyDown: vi.fn(),
		};
		render(
			<TerminalsSection
				shell={shell}
				partition={partition}
				scopeKey="/session-1"
				active
				now={Date.now()}
				durationLabels={{ seconds: "{n}s", minutes: "{n}m", hours: "{n}h", days: "{n}d" }}
			/>,
		);
		await waitFor(() => expect(screen.getByTestId("board-term-output-term-board").textContent).toBe("ready"));

		const stop = screen.getByTestId("board-term-stop-term-board");
		const close = screen.getByTestId("board-term-close-term-board");
		expect(stop.textContent).toBe("停止");
		expect(close.textContent).toBe("关闭");
		expect(stop.getAttribute("title")).toBe("发送 Ctrl+C 中断当前命令，不关闭终端标签");
		expect(close.getAttribute("title")).toBe("关闭终端并结束进程");
		expect(stop.getAttribute("aria-label")).toBe("停止 npm");
		expect(close.getAttribute("aria-label")).toBe("关闭终端并结束进程 npm");

		// Stop sends Ctrl+C through interruptTerminal and does not close the tab
		fireEvent.click(stop);
		await waitFor(() => expect(interruptCalls).toHaveLength(1));
		expect(interruptCalls[0]!.id).toBe("term-board");
		expect(interruptCalls[0]!.scopeHeader).toBe(encodeURIComponent("/session-1"));
		expect(deleteCalls).toEqual([]);
		expect(screen.getByTestId("board-term-active")).toBeTruthy();

		// Close arms on the first click and only kills the PTY on the second click
		fireEvent.click(close);
		expect(close.getAttribute("data-stop-state")).toBe("armed");
		expect(close.getAttribute("data-close-state")).toBe("armed");
		expect(close.textContent).toBe("确认关闭");
		expect(close.getAttribute("aria-label")).toBe("再点一次确认关闭并结束进程");
		expect(deleteCalls).toEqual([]);
		fireEvent.click(close);
		await waitFor(() => expect(deleteCalls).toContain("term-board"));
		// Stop was not triggered by closing
		expect(interruptCalls).toHaveLength(1);

		const urlChip = screen.getByTestId("board-term-url-term-board");
		expect(urlChip.tagName).toBe("A");
		expect(urlChip.getAttribute("href")).toBe("http://localhost:5173");
		expect(urlChip.getAttribute("target")).toBe("_blank");
		expect(urlChip.getAttribute("rel")).toBe("noopener noreferrer");
		expect(urlChip.textContent).toContain("localhost:5173");
		const badge = screen.getByTestId("board-term-agent-term-board");
		expect(badge.textContent).toContain("Codex");
		expect(badge.getAttribute("title")).toBe("由 Codex 启动");
	});

	it("hides the agent badge for manual terminals and omits the URL row when no URL was detected", async () => {
		const term = seedTerminal({
			id: "term-manual",
			title: "build",
			state: "running",
			launchedBy: { kind: "user" },
			urls: [],
		});
		const partition: TerminalPartitionResult = partitionTerminals([term]);
		const shell: BoardSectionShellProps = {
			index: 0,
			open: true,
			onToggleOpen: vi.fn(),
			drawerOpen: false,
			onToggleDrawer: vi.fn(),
			dragging: false,
			dropPosition: null,
			onDragStart: vi.fn(),
			onDragEnd: vi.fn(),
			onDragOver: vi.fn(),
			onDragLeave: vi.fn(),
			onDrop: vi.fn(),
			gripRef: vi.fn(),
			onGripKeyDown: vi.fn(),
		};
		render(
			<TerminalsSection
				shell={shell}
				partition={partition}
				scopeKey="/session-1"
				active
				now={Date.now()}
				durationLabels={{ seconds: "{n}s", minutes: "{n}m", hours: "{n}h", days: "{n}d" }}
			/>,
		);
		await waitFor(() => expect(screen.getByTestId("board-term-output-term-manual").textContent).toBe("ready"));
		expect(screen.queryByTestId("board-term-agent-term-manual")).toBeNull();
		expect(screen.queryByTestId("board-term-url-term-manual")).toBeNull();
		expect(screen.queryByTestId("board-term-meta-term-manual")).toBeNull();
		const row = screen.getByTestId("board-term-active");
		expect(within(row).getByRole("button", { name: "停止 build" })).toBeTruthy();
		expect(within(row).getByRole("button", { name: "关闭终端并结束进程 build" })).toBeTruthy();
	});
});
