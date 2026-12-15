// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n";
import { OverviewPanel } from "@/components/OverviewPanel";
import { SessionIslandToggle } from "@/components/SessionIslandToggle";
import { buildGlowTrack, createBorderGlowController, glowBeadSpecs, remapGlowDistance } from "@/lib/border-glow";
import {
	buildSessionIslandParts,
	extractRunningTools,
	formatElapsedDuration,
	sortBackgroundTerminals,
} from "@/lib/session-island";
import { resetTerminalClientState } from "@/lib/terminal-client";
import type { TerminalInfo } from "@/lib/terminal-types";

function makeTerminal(overrides: Partial<TerminalInfo> = {}): TerminalInfo {
	return {
		id: "term-1",
		sessionPath: "/session-a",
		title: "zsh",
		shell: { name: "zsh", path: "/bin/zsh", args: ["-l"] },
		cwd: "/repo/demo",
		cols: 100,
		rows: 30,
		state: "running",
		exitCode: null,
		pid: 4242,
		processName: "vite",
		startedAt: Date.now() - 65_000,
		...overrides,
	};
}

beforeEach(() => {
	resetTerminalClientState();
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	resetTerminalClientState();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("border-glow math and controller", () => {
	it("builds a clockwise rounded-rectangle track and remaps progress across resizes", () => {
		const square = buildGlowTrack(30, 30, 8);
		const pill = buildGlowTrack(116, 30, 8);
		expect(square).not.toBeNull();
		expect(pill).not.toBeNull();
		expect(square!.keyframes[0]?.offset).toBe(0);
		expect(square!.keyframes[square!.keyframes.length - 1]?.offset).toBe(1);
		expect(pill!.perimeter).toBeGreaterThan(square!.perimeter);

		// Halfway along the top edge stays halfway along the top edge after expanding into a pill.
		const midTop = remapGlowDistance(square!, square!.top / 2, pill!);
		expect(midTop).toBeCloseTo(pill!.top / 2, 3);

		// Leading head bead sits at the end of paint order with overlapping tail beads behind it.
		const specs = glowBeadSpecs(pill!.perimeter, Math.min(pill!.width, pill!.height));
		expect(specs.length).toBeGreaterThan(2);
		expect(specs[specs.length - 1]?.kind).toBe("head");
		expect(specs[0]?.kind).toBe("tail");
	});

	it("mounts beads while active and cleans up cleanly on dispose", () => {
		const glow = document.createElement("span");
		const track = document.createElement("span");
		glow.appendChild(track);
		document.body.appendChild(glow);
		glow.getBoundingClientRect = () => ({
			x: 0,
			y: 0,
			top: 0,
			left: 0,
			right: 112,
			bottom: 30,
			width: 112,
			height: 30,
			toJSON: () => ({}),
		});

		const animateMock = vi.fn(() => {
			let currentTime: number | null = 0;
			return {
				get currentTime() {
					return currentTime;
				},
				set currentTime(val: number | null) {
					currentTime = val;
				},
				effect: { setKeyframes: vi.fn(), updateTiming: vi.fn() },
				play: vi.fn(),
				pause: vi.fn(),
				cancel: vi.fn(),
			} as unknown as Animation;
		});
		Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animateMock });

		const controller = createBorderGlowController(glow, track, { head: "head", tail: "tail" });
		controller.setActive(true, false);
		expect(track.hasAttribute("data-active")).toBe(true);
		expect(track.children.length).toBeGreaterThan(2);
		expect(animateMock).toHaveBeenCalled();

		controller.setActive(false, true);
		expect(track.hasAttribute("data-active")).toBe(false);
		expect(track.children.length).toBe(0);

		controller.dispose();
		glow.remove();
	});
});

describe("session-island model", () => {
	it("extracts only top-level running tools, sorts background terminals active-first, and formats elapsed durations", () => {
		const tools = extractRunningTools({
			t1: { name: "bash", args: { command: "npm run build" }, state: "running", startedAt: 100 },
			t2: { name: "read", args: { path: "a.ts" }, state: "running", startedAt: 200, parentId: "t1" },
			t3: { name: "edit", args: { path: "b.ts" }, state: "done", startedAt: 300 },
			t4: { name: "web_search", args: { query: "piweb" }, state: "running", startedAt: 400 },
		});
		expect(tools.map((item) => item.id)).toEqual(["t4", "t1"]);
		expect(tools[1]?.detail).toBe("npm run build");

		const sorted = sortBackgroundTerminals([
			makeTerminal({ id: "exited", state: "exited", exitCode: 0, processName: "zsh", startedAt: 500 }),
			makeTerminal({ id: "idle", state: "running", processName: "zsh", startedAt: 400 }),
			makeTerminal({ id: "busy", state: "running", processName: "vitest", startedAt: 300 }),
			makeTerminal({ id: "failed", state: "exited", exitCode: 1, processName: "zsh", startedAt: 600 }),
		]);
		expect(sorted.map((item) => item.id)).toEqual(["busy", "idle", "failed", "exited"]);

		const labels = { seconds: "{s}秒", minutes: "{m}分{s}秒", hours: "{h}小时{m}分", days: "{d}天{h}小时" };
		expect(formatElapsedDuration(9_000, labels)).toBe("9秒");
		expect(formatElapsedDuration(125_000, labels)).toBe("2分5秒");
		expect(formatElapsedDuration(3_900_000, labels)).toBe("1小时5分");

		const parts = buildSessionIslandParts({
			attentionCount: 0,
			backgroundCount: 1,
			runningToolsCount: 2,
			labels: { attention: "待处理", background: "后台任务", tools: "执行中" },
		});
		expect(parts).toEqual([
			{ id: "attention", title: "待处理", count: 0 },
			{ id: "background", title: "后台任务", count: 1 },
			{ id: "tools", title: "执行中", count: 2 },
		]);
	});
});

describe("SessionIslandToggle behavior", () => {
	it("expands into a titled pill for a single activity, collapses titles for multi-activity, and shrinks back to icon when open while keeping glow active", async () => {
		let terminals: TerminalInfo[] = [makeTerminal()];
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({
					success: true,
					data: {
						support: { available: true },
						environment: { cwd: "/repo/demo", maxCols: 200, maxRows: 80, maxInputBytes: 65536, scrollback: 1000 },
						shells: [{ name: "zsh", path: "/bin/zsh", args: ["-l"] }],
						defaultShell: { name: "zsh", path: "/bin/zsh", args: ["-l"] },
						terminals,
						cleanup: [],
					},
				}),
			})),
		);

		const view = render(
			<I18nProvider initialLang="zh">
				<SessionIslandToggle
					open={false}
					controlsId="overview-pop"
					sessionKey="/session-a"
					cwd="/repo/demo"
					tools={{}}
					attentionCount={0}
					onToggle={() => {}}
				/>
			</I18nProvider>,
		);

		const toggle = screen.getByTestId("overview-toggle");

		// 1) Single running category (background tasks = 1) -> expands into [ >_ 后台任务 1 ] with border glow
		await waitFor(() => expect(toggle.hasAttribute("data-summarized")).toBe(true));
		expect(toggle.hasAttribute("data-running")).toBe(true);
		expect(toggle.getAttribute("aria-label")).toBe("摘要 后台任务 1");
		const bgPart = toggle.querySelector('[data-part-id="background"]') as HTMLElement;
		expect(bgPart.hasAttribute("data-collapsed")).toBe(false);
		expect(bgPart.textContent).toContain("后台任务");
		expect(bgPart.textContent).toContain("1");
		// Title inside single active part is NOT collapsed
		const bgTitle = bgPart.querySelector("[data-part-id]") === null ? bgPart.querySelectorAll("span > span")[1] : null;
		expect(bgTitle?.hasAttribute("data-collapsed")).toBe(false);

		// 2) Multi-category running (background = 1 + tools = 2) -> both parts expand and titles collapse
		view.rerender(
			<I18nProvider initialLang="zh">
				<SessionIslandToggle
					open={false}
					controlsId="overview-pop"
					sessionKey="/session-a"
					cwd="/repo/demo"
					tools={{
						t1: { name: "bash", args: { command: "npm test" }, state: "running", startedAt: Date.now() },
						t2: { name: "read", args: { path: "README.md" }, state: "running", startedAt: Date.now() },
					}}
					attentionCount={0}
					onToggle={() => {}}
				/>
			</I18nProvider>,
		);
		expect(toggle.getAttribute("aria-label")).toBe("摘要 后台任务 1，执行中 2");
		const toolsPart = toggle.querySelector('[data-part-id="tools"]') as HTMLElement;
		expect(bgPart.hasAttribute("data-collapsed")).toBe(false);
		expect(toolsPart.hasAttribute("data-collapsed")).toBe(false);
		// Titles collapse when 2+ categories run simultaneously
		expect(bgPart.querySelector("span > span:nth-child(2)")?.hasAttribute("data-collapsed")).toBe(true);
		expect(toolsPart.querySelector("span > span:nth-child(2)")?.hasAttribute("data-collapsed")).toBe(true);

		// 3) Opening the summary popover collapses the pill back to the icon while preserving data-running glow
		view.rerender(
			<I18nProvider initialLang="zh">
				<SessionIslandToggle
					open={true}
					controlsId="overview-pop"
					sessionKey="/session-a"
					cwd="/repo/demo"
					tools={{
						t1: { name: "bash", args: { command: "npm test" }, state: "running", startedAt: Date.now() },
					}}
					attentionCount={0}
					onToggle={() => {}}
				/>
			</I18nProvider>,
		);
		expect(toggle.hasAttribute("data-running")).toBe(true);
		expect(toggle.hasAttribute("data-summarized")).toBe(false);
		expect(toggle.getAttribute("aria-label")).toBe("摘要");
		expect(bgPart.hasAttribute("data-collapsed")).toBe(true);

		// 4) No running work -> returns to idle icon with no glow
		terminals = [];
		view.rerender(
			<I18nProvider initialLang="zh">
				<SessionIslandToggle
					open={false}
					controlsId="overview-pop"
					sessionKey="/session-empty"
					cwd="/repo/demo"
					tools={{}}
					attentionCount={0}
					onToggle={() => {}}
				/>
			</I18nProvider>,
		);
		await waitFor(() => expect(toggle.hasAttribute("data-running")).toBe(false));
		expect(toggle.hasAttribute("data-summarized")).toBe(false);
	});
});

describe("OverviewPanel enhanced interactions", () => {
	it("shows live running tools, attention dialogs, elapsed duration, hover detail card, and disarms stop on mouse leave", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
			matches: query === "(hover: hover)",
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}));
		try {
			const now = Date.now();
			const terminals: TerminalInfo[] = [
				makeTerminal({ id: "t-run", processName: "npm", startedAt: now - 72_000 }),
				makeTerminal({ id: "t-done", state: "exited", exitCode: 0, processName: "zsh", startedAt: now - 120_000 }),
			];
			const deleted: string[] = [];
			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					if (url.includes("/api/terminal/")) {
						if (init?.method === "DELETE") {
							const id = url.split("/api/terminal/")[1]!;
							deleted.push(id);
						}
						return { ok: true, json: async () => ({ success: true, data: { closed: true } }) };
					}
					if (url.includes("/api/terminal")) {
						return {
							ok: true,
							json: async () => ({
								success: true,
								data: {
									support: { available: true },
									environment: { cwd: "/repo/demo", maxCols: 200, maxRows: 80, maxInputBytes: 65536, scrollback: 1000 },
									shells: [{ name: "zsh", path: "/bin/zsh", args: ["-l"] }],
									defaultShell: { name: "zsh", path: "/bin/zsh", args: ["-l"] },
									terminals,
									cleanup: [],
								},
							}),
						};
					}
					return { ok: true, json: async () => ({ success: true, data: { available: true, isRepo: false, files: [] } }) };
				}),
			);

			const onFocusAttention = vi.fn();
			render(
				<I18nProvider initialLang="zh">
					<OverviewPanel
						cwd="/repo/demo"
						workspaceName="Demo"
						hasSession={true}
						sessionKey="/session-a"
						tools={{
							run1: { name: "bash", args: { command: "pnpm test" }, state: "running", startedAt: now - 15_000 },
						}}
						attentionDialogs={[{ id: "dlg-1", title: "确认执行命令", ts: now - 8_000 }]}
						onFocusAttention={onFocusAttention}
					/>
				</I18nProvider>,
			);

			expect(screen.getByTestId("overview-attention-tasks").textContent).toContain("确认执行命令");
			expect(screen.getByTestId("overview-running-tools").textContent).toContain("pnpm test");

			fireEvent.click(screen.getByTestId("overview-attention-task").querySelector("button")!);
			expect(onFocusAttention).toHaveBeenCalledTimes(1);

			await waitFor(() => expect(screen.getByTestId("overview-bg-time-t-run")).toBeTruthy());
			expect(screen.getByTestId("overview-bg-time-t-run").textContent).toMatch(/1分1\d秒/);

			// Hovering a running task row opens the left-side HoverCard after 450ms
			const rows = screen.getAllByTestId("overview-bg-task");
			const runningRow = rows[0]!;
			runningRow.getBoundingClientRect = () => ({
				x: 900,
				y: 120,
				top: 120,
				left: 900,
				right: 1160,
				bottom: 148,
				width: 260,
				height: 28,
				toJSON: () => ({}),
			});
			fireEvent.mouseEnter(runningRow);
			await act(async () => {
				vi.advanceTimersByTime(500);
			});
			expect(screen.getByTestId("overview-hover-card").textContent).toContain("/repo/demo");

			// Hovering the stop button dismisses the hover card immediately; 1st click arms, mouseLeave disarms
			const runStopBtn = screen.getByTestId("overview-bg-stop-t-run");
			fireEvent.mouseEnter(runStopBtn);
			expect(screen.queryByTestId("overview-hover-card")).toBeNull();
			fireEvent.click(runStopBtn);
			expect(runStopBtn.getAttribute("data-stop-state")).toBe("armed");
			expect(deleted).toEqual([]);
			fireEvent.mouseLeave(runningRow);
			expect(runStopBtn.getAttribute("data-stop-state")).toBe("idle");

			// Already-exited terminal dismisses in a single click
			const doneStopBtn = screen.getByTestId("overview-bg-stop-t-done");
			fireEvent.click(doneStopBtn);
			await waitFor(() => expect(deleted).toEqual(["t-done"]));
		} finally {
			vi.useRealTimers();
		}
	});
});
