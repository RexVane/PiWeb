// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "@/components/AppShell";
import type { TrajEntry, WebMessage } from "@/lib/types";

const scenario = vi.hoisted(() => ({ hero: false, sessionOnlyOutput: false }));
const noop = () => {};
const model = { id: "claude-sonnet-4-5", name: "Sonnet 4.5", provider: "anthropic", reasoning: true, contextWindow: 200_000, thinkingLevels: ["off", "low", "medium", "high"] };
const messages = [
	{ role: "user", id: "u1", content: [{ type: "text", text: "编辑文件" }], timestamp: 1 },
	{ role: "assistant", id: "a1", content: [{ type: "toolCall", id: "t1", name: "edit", arguments: { path: "src/app.ts" } }], stopReason: "toolUse", timestamp: 2 },
] as unknown as WebMessage[];
const sessionOnlyMessages = [
	{ role: "user", id: "u1", content: [{ type: "text", text: "创建文件" }], timestamp: 1 },
	{ role: "assistant", id: "a1", content: [{ type: "toolCall", id: "t2", name: "write", arguments: { path: "src/session-only.ts" } }], stopReason: "toolUse", timestamp: 2 },
] as unknown as WebMessage[];
const trajectory = [{ seq: 1, kind: "tool", ts: 2, title: "edit", toolName: "edit", toolCallId: "t1", argSummary: "src/app.ts", detail: "edited" }] as unknown as TrajEntry[];

vi.mock("@/lib/theme", () => ({ syncPebrelTheme: () => {} }));
vi.mock("@/hooks/useGrowth", () => ({
	useGrowth: () => ({
		available: true, loading: false, error: null, rounds: [], selected: null, scope: "session", range: undefined,
		changes: [], changesReady: true, tree: null, filePaths: [], expanded: new Set<string>(), fresh: false,
		selectLatest: noop, select: noop, prev: noop, next: noop, setScope: noop, toggleDir: noop, revealPath: noop,
		expandAll: noop, collapseAll: noop, expandLazy: noop, refresh: noop, recordNow: noop,
	}),
}));
vi.mock("@/components/SessionSidebar", () => ({ SessionSidebar: () => null }));
vi.mock("@/components/ChatInput", () => ({ ChatInput: () => null, EMPTY_CHAT_DRAFT: { text: "", images: [], uploads: [] } }));
vi.mock("@/components/ExtensionUI", () => ({ ExtensionDialogHost: () => null, ExtensionNotices: () => null, ExtensionWidgets: () => null }));
vi.mock("@/components/ProjectPanel", () => ({ ProjectPanel: () => <div data-testid="project-panel">project</div> }));
vi.mock("@/components/SessionImportSection", () => ({ SessionImportSection: () => <div>import</div> }));

vi.mock("@/hooks/usePiWeb", () => ({
	usePiWeb: () => ({
		sessions: [{ path: "/session-a", cwd: "/workspace", name: "session-a" }],
		archivedSessions: [], archivedSessionPaths: [], addedWorkspaces: ["/workspace"], removedWorkspaces: [], workspaceAliases: {},
		pinnedSessionPaths: [],
		currentPath: scenario.hero ? null : "/session-a",
		currentId: scenario.hero ? null : "session-a",
		models: { models: [model], providers: [{ id: "anthropic", name: "Anthropic", authReady: true }] },
		state: {
			snapshot: scenario.hero ? null : {
				sessionPath: "/session-a",
				cwd: "/workspace",
				model,
				thinkingLevel: "high",
				thinkingLevels: ["off", "low", "medium", "high"],
				trajectory,
				messages: scenario.sessionOnlyOutput ? sessionOnlyMessages : messages,
				userTurns: [],
				queue: { steering: [], followUp: [] },
				isStreaming: false,
			},
			messages: scenario.hero ? [] : (scenario.sessionOnlyOutput ? sessionOnlyMessages : messages),
			tools: scenario.hero
				? {}
				: scenario.sessionOnlyOutput
					? { t2: { name: "write", args: { path: "src/session-only.ts" }, state: "done" } }
					: { t1: { name: "edit", args: { path: "src/app.ts" }, state: "done", patch: "@@ -1,1 +1,1 @@\n-old\n+new" } },
			growth: { rounds: [], error: null },
			extensionStatuses: {},
			extensionWidgets: {},
			extensionDialogs: [],
			extensionNotices: [],
			connected: true,
		},
		getWorkspaceName: () => "PiWeb",
		sendCommand: async () => ({ success: true }),
		newSession: async () => null,
		openSession: noop,
		closeSession: noop,
		renameWorkspace: noop,
		patchSessionName: noop,
		archiveSession: noop,
		unarchiveSession: noop,
		pinSession: noop,
		unpinSession: noop,
		deleteSession: noop,
		resync: noop,
		groupBy: "workspace",
		orderBy: "updated",
		setGroupBy: noop,
		setOrderBy: noop,
		addWorkspaceByPicker: noop,
		dirPickerOpen: false,
		confirmDirPicker: noop,
		cancelDirPicker: noop,
		removeWorkspace: noop,
		refreshModels: noop,
		clearError: noop,
		clearCompaction: noop,
		setError: noop,
		answerExtensionDialog: noop,
		dismissExtensionNotice: noop,
	}),
}));

beforeAll(async () => {
	await import("@/components/OverviewPanel");
	await import("@/components/DrawerPanel");
	await import("@/components/FileViewer");
	await import("@/components/TrajectoryView");
});

beforeEach(() => {
	scenario.hero = false;
	scenario.sessionOnlyOutput = false;
	localStorage.clear();
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/api/git") && init?.method === "POST") {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						success: true,
						data: {
							current: "feat/overview",
							branches: {
								available: true,
								isRepo: true,
								root: "/workspace",
								current: "feat/overview",
								detached: false,
								local: [
									{ name: "main", kind: "local", current: false },
									{ name: "feat/overview", kind: "local", current: true },
								],
								remote: [],
							},
						},
					}),
				};
			}
			if (url.includes("branches=1")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: "/workspace",
							current: "main",
							detached: false,
							local: [
								{ name: "main", kind: "local", current: true },
								{ name: "feat/overview", kind: "local", current: false },
							],
							remote: [],
						},
					}),
				};
			}
			if (url.includes("/api/git") && url.includes("diff=")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						success: true,
						data: { patch: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new", binary: false, truncated: false },
					}),
				};
			}
			if (url.includes("/api/github")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						success: true,
						data: {
							identity: { login: "RexVane", repo: "RexVane/PiWeb", url: "https://github.com/RexVane" },
						},
					}),
				};
			}
			if (url.includes("/api/git")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: "/workspace",
							branch: "main",
							upstream: "origin/main",
							ahead: 0,
							behind: 0,
							detached: false,
							files: scenario.sessionOnlyOutput ? [] : [{ path: "src/app.ts", indexStatus: " ", workStatus: "M", kind: "modified" }],
						},
					}),
				};
			}
			if (url.includes("/api/files")) {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						success: true,
						data: { content: "export const created = true;\n", size: 29, mtimeMs: 1, binary: false },
					}),
				};
			}
			return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
		}),
	);
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("AppShell overview popover integration", () => {
	it("places overview-toggle immediately left of drawer-toggle in both session and hero views", () => {
		const view = render(<AppShell />);
		const overviewBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");
		expect(overviewBtn.compareDocumentPosition(drawerBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		scenario.hero = true;
		view.rerender(<AppShell />);
		const heroOverviewBtn = screen.getByTestId("overview-toggle");
		const heroDrawerBtn = screen.getByTestId("drawer-toggle");
		expect(heroOverviewBtn.compareDocumentPosition(heroDrawerBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("opens OverviewPanel inside an anchored popover card without squeezing center chat columns", async () => {
		render(<AppShell />);
		const shell = document.querySelector<HTMLElement>(".pw-app-shell")!;
		const overviewBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");

		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("0px");
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("false");
		expect(overviewBtn.getAttribute("aria-haspopup")).toBe("dialog");
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("false");

		// Open Overview popover -> zero impact on --pw-right-width and no DrawerPanel
		fireEvent.click(overviewBtn);
		const popover = await screen.findByTestId("overview-popover");
		expect(popover.className).toContain("popover");
		expect(popover.className).toContain("pw-overview-popover");
		expect(popover.getAttribute("role")).toBe("dialog");
		expect(await screen.findByTestId("overview-panel")).toBeTruthy();
		expect(screen.queryByTestId("drawer-panel")).toBeNull();
		expect(screen.queryByTestId("drawer-entry-overview")).toBeNull();
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("0px");
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("true");
		expect(overviewBtn.style.background).toBeTruthy();
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("false");
		expect(screen.getByTestId("overview-env-workspace").textContent).toContain("workspace");
		expect(screen.queryByTestId("overview-env-model")).toBeNull();
		expect(screen.queryByTestId("overview-env-branch")).toBeNull();
		expect(screen.queryByTestId("overview-env-upstream")).toBeNull();

		// Clicking overview-toggle again closes the popover
		fireEvent.click(overviewBtn);
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("false");
		expect(overviewBtn.style.background).toBe("");
	});

	it("opens independently while DrawerPanel or TrajInspector is open", async () => {
		render(<AppShell />);
		const shell = document.querySelector<HTMLElement>(".pw-app-shell")!;
		const overviewBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");

		// 1) Open DrawerPanel first, then open Overview popover -> both coexist cleanly
		fireEvent.click(drawerBtn);
		expect(await screen.findByTestId("drawer-panel")).toBeTruthy();
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("360px");

		fireEvent.click(overviewBtn);
		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		expect(await screen.findByTestId("overview-panel")).toBeTruthy();
		expect(screen.getByTestId("drawer-panel")).toBeTruthy();
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("true");
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("true");
		expect(shell.style.getPropertyValue("--pw-right-width")).toBe("360px");

		// Closing Overview via Escape leaves DrawerPanel open and returns focus to overview-toggle
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		expect(screen.getByTestId("drawer-panel")).toBeTruthy();
		expect(document.activeElement).toBe(overviewBtn);

		// 2) Open TrajInspector from chat tool row, then open Overview popover -> both coexist cleanly
		await waitFor(() => expect(document.querySelector(".pw-turn")).toBeTruthy());
		const summary = document.querySelector(".pw-run [aria-expanded]") as HTMLElement | null;
		if (summary) fireEvent.click(summary);
		fireEvent.click(await screen.findByRole("button", { name: /在轨迹中查看|View in trajectory/ }));
		expect(await screen.findByText("会话 · edit")).toBeTruthy();

		fireEvent.click(overviewBtn);
		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		expect(screen.getByText("会话 · edit")).toBeTruthy();
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("true");
	});

	it("closes on outside click/pointerdown, close button, and clicking drawer-toggle", async () => {
		render(<AppShell />);
		const overviewBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");

		// Close via outside mousedown
		fireEvent.click(overviewBtn);
		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		fireEvent.mouseDown(document.body);
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());

		// Close via outside click
		fireEvent.click(overviewBtn);
		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		fireEvent.click(document.body);
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());

		// Close via panel close button and restore focus
		fireEvent.click(overviewBtn);
		const closeBtn = await screen.findByTestId("overview-close");
		fireEvent.click(closeBtn);
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		expect(document.activeElement).toBe(overviewBtn);

		// Clicking drawer-toggle while Overview is open closes Overview and opens DrawerPanel
		fireEvent.click(overviewBtn);
		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		fireEvent.mouseDown(drawerBtn);
		fireEvent.click(drawerBtn);
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		expect(await screen.findByTestId("project-panel")).toBeTruthy();
		expect(drawerBtn.getAttribute("aria-expanded")).toBe("true");
	});

	it("navigates from Overview steps, outputs, and Git quick jump while dismissing the popover cleanly", async () => {
		render(<AppShell />);
		const overviewBtn = screen.getByTestId("overview-toggle");
		const drawerBtn = screen.getByTestId("drawer-toggle");

		// 1) Click step -> opens TrajInspector & closes popover
		fireEvent.click(overviewBtn);
		const stepBtn = await screen.findByTestId("overview-step-item");
		fireEvent.click(stepBtn);
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		expect(await screen.findByText("会话 · edit")).toBeTruthy();
		const trajCloseBtn = screen.getByText("会话 · edit").parentElement?.querySelector('button[aria-label="关闭"]');
		fireEvent.click(trajCloseBtn!);

		// 2) Click output item -> opens FileViewer & closes popover
		fireEvent.click(overviewBtn);
		const outputItem = await screen.findByTestId("overview-output-item");
		fireEvent.click(outputItem);
		await screen.findByTestId("file-viewer");
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		fireEvent.click(screen.getByTestId("viewer-close"));

		// 3) Environment displays GitHub identity without model, branch, upstream, or Git drawer button
		fireEvent.click(overviewBtn);
		expect((await screen.findByTestId("overview-env-github")).textContent).toContain("@RexVane");
		expect(screen.queryByTestId("overview-env-branch")).toBeNull();
		expect(screen.queryByTestId("overview-env-upstream")).toBeNull();
		expect(screen.queryByTestId("overview-env-model")).toBeNull();
		expect(screen.queryByTestId("overview-open-git")).toBeNull();
		fireEvent.click(drawerBtn);
		expect(await screen.findByTestId("project-panel")).toBeTruthy();
		expect(screen.queryByTestId("drawer-entry-git")).toBeNull();
	});

	it("closes the Overview popover cleanly on Escape without stray selectors inside", async () => {
		render(<AppShell />);
		const overviewBtn = screen.getByTestId("overview-toggle");
		fireEvent.click(overviewBtn);

		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		expect(screen.queryByTestId("composer-branch-btn")).toBeNull();

		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
	});

	it("opens and closes Overview popover cleanly in Hero view", async () => {
		scenario.hero = true;
		render(<AppShell />);

		const overviewBtn = screen.getByTestId("overview-toggle");
		fireEvent.click(overviewBtn);
		expect(await screen.findByTestId("overview-popover")).toBeTruthy();
		expect(await screen.findByTestId("overview-panel")).toBeTruthy();
		expect(screen.queryByTestId("drawer-panel")).toBeNull();
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("true");

		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
		expect(overviewBtn.getAttribute("aria-expanded")).toBe("false");
	});

	it("opens session-only output files lazily from workspace disk instead of growth snapshot errors", async () => {
		scenario.sessionOnlyOutput = true;
		render(<AppShell />);

		fireEvent.click(screen.getByTestId("overview-toggle"));
		const outputItem = await screen.findByTestId("overview-output-item");
		expect(outputItem.textContent).toContain("session-only.ts");

		fireEvent.click(outputItem);
		await screen.findByTestId("file-viewer");

		const fetchCalls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
		expect(fetchCalls.some((url) => url.includes("/api/files") && url.includes("read=1") && url.includes("session-only.ts"))).toBe(true);
		expect(fetchCalls.some((url) => url.includes("/api/growth"))).toBe(false);
	});

	it("ignores stale piweb.overviewOpen storage and migrates legacy piweb.drawerSection storage", async () => {
		localStorage.setItem("piweb.overviewOpen", "1");
		localStorage.setItem("piweb.drawerSection", "git");
		render(<AppShell />);

		expect(screen.queryByTestId("overview-popover")).toBeNull();
		expect(screen.getByTestId("overview-toggle").getAttribute("aria-expanded")).toBe("false");
		expect(localStorage.getItem("piweb.overviewOpen")).toBeNull();

		fireEvent.click(screen.getByTestId("drawer-toggle"));
		expect(await screen.findByTestId("project-panel")).toBeTruthy();
		expect(localStorage.getItem("piweb.drawerSection")).toBe("project");
	});

	it("clamps overview popover horizontally within narrow 390px viewports", async () => {
		const originalInnerWidth = window.innerWidth;
		const originalInnerHeight = window.innerHeight;
		Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
		Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });

		const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			if (this.dataset.testid === "overview-toggle") {
				return { x: 306, y: 12, top: 12, bottom: 42, left: 306, right: 336, width: 30, height: 30, toJSON: () => ({}) };
			}
			if (this.dataset.testid === "overview-popover") {
				// Simulate right: 0px before clamping on 390px viewport (336 - 360 = -24px left overflow)
				return { x: -24, y: 50, top: 50, bottom: 410, left: -24, right: 336, width: 360, height: 360, toJSON: () => ({}) };
			}
			return { x: 0, y: 0, top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) };
		});

		try {
			render(<AppShell />);
			fireEvent.click(screen.getByTestId("overview-toggle"));
			const popover = await screen.findByTestId("overview-popover");
			expect(popover.style.getPropertyValue("--overview-popover-right")).toBe("-36px");
			expect(popover.style.getPropertyValue("--overview-popover-max-h")).toBe("560px");
		} finally {
			rectSpy.mockRestore();
			Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
			Object.defineProperty(window, "innerHeight", { value: originalInnerHeight, configurable: true });
		}
	});

	it("aligns overview popover flush right on desktop without shifting chat or header layout", async () => {
		const originalInnerWidth = window.innerWidth;
		const originalInnerHeight = window.innerHeight;
		Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true });
		Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });

		const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			if (this.classList.contains("pi-main")) {
				return { x: 260, y: 0, top: 0, bottom: 900, left: 260, right: 1440, width: 1180, height: 900, toJSON: () => ({}) };
			}
			if (this.dataset.testid === "overview-toggle") {
				return { x: 1352, y: 12, top: 12, bottom: 42, left: 1352, right: 1382, width: 30, height: 30, toJSON: () => ({}) };
			}
			if (this.dataset.testid === "overview-popover") {
				return { x: 1094, y: 50, top: 50, bottom: 450, left: 1094, right: 1382, width: 288, height: 400, toJSON: () => ({}) };
			}
			return { x: 0, y: 0, top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, toJSON: () => ({}) };
		});

		try {
			const { container } = render(<AppShell />);
			fireEvent.click(screen.getByTestId("overview-toggle"));
			const popover = await screen.findByTestId("overview-popover");
			const mainEl = container.querySelector(".pi-main") as HTMLElement;

			// Target right is mainRect.right - 12 = 1428; initial right = 1382 -> shift rightward 46px (CSS right: -46px)
			expect(popover.style.getPropertyValue("--overview-popover-right")).toBe("-46px");
			expect(mainEl.getAttribute("data-overview-open")).toBe("true");
			expect(mainEl.getAttribute("data-overview-cleared")).toBeNull();
			expect(mainEl.style.getPropertyValue("--pw-overview-clearance")).toBe("");

			fireEvent.keyDown(document, { key: "Escape" });
			await waitFor(() => expect(screen.queryByTestId("overview-popover")).toBeNull());
			expect(mainEl.getAttribute("data-overview-open")).toBeNull();
		} finally {
			rectSpy.mockRestore();
			Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true });
			Object.defineProperty(window, "innerHeight", { value: originalInnerHeight, configurable: true });
		}
	});
});
