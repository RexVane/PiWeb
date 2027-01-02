// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppShell } from "@/components/AppShell";
import { NO_WORKSPACE_CWD } from "@/lib/no-workspace";
import { updateUiPref } from "@/lib/ui-prefs";

const mocks = vi.hoisted(() => ({
	currentPath: null as string | null,
	currentId: null as string | null,
	sessions: [] as Array<{ path: string; cwd: string; name: string }>,
	addedWorkspaces: ["/workspace-a", "/workspace-b"] as string[],
	removedWorkspaces: [] as string[],
	missingWorkspaces: [] as string[],
	snapshotCwd: "/workspace-a",
	sendCommand: vi.fn<(...args: unknown[]) => Promise<any>>(async () => ({ success: true })),
	openSession: vi.fn<(path: string) => void>(),
	closeSession: vi.fn<() => void>(),
	refreshModels: vi.fn<() => Promise<{ success: boolean; error?: string }>>(async () => ({ success: true })),
	setError: vi.fn<(msg: string) => void>(),
	sidebarProps: null as null | Record<string, (...args: any[]) => any>,
	chatInputProps: null as null | Record<string, any>,
}));

const model = { id: "test-model", name: "Test", provider: "test", reasoning: false, contextWindow: 1000, thinkingLevels: [] };
const noop = () => {};

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/lib/theme", () => ({ syncPebrelTheme: () => {} }));
vi.mock("@/hooks/useGrowth", () => ({
	useGrowth: () => ({
		rounds: [], select: noop, selectLatest: noop,
	}),
}));
vi.mock("@/components/ChatWindow", () => ({ ChatWindow: () => null, SessionStatsBar: () => null }));
vi.mock("@/components/ExtensionUI", () => ({
	ExtensionDialogHost: () => null,
	ExtensionNotices: () => null,
	ExtensionWidgets: () => null,
}));
vi.mock("@/components/SessionSidebar", () => ({
	SessionSidebar: (props: Record<string, (...args: any[]) => any>) => {
		mocks.sidebarProps = props;
		return (
			<div>
				<button type="button" onClick={() => props.onNew()}>Sidebar New</button>
				<button type="button" onClick={() => props.onNewInWorkspace("/workspace-b")}>Sidebar New In B</button>
			</div>
		);
	},
}));
vi.mock("@/components/ChatInput", () => ({
	EMPTY_CHAT_DRAFT: { text: "", images: [], uploads: [], references: [] },
	ChatInput: (props: Record<string, any>) => {
		mocks.chatInputProps = props;
		return (
			<div>
				<textarea />
				{props.projectPicker}
			</div>
		);
	},
}));
vi.mock("@/hooks/usePiWeb", () => ({
	usePiWeb: () => ({
		sessions: mocks.sessions,
		archivedSessions: [],
		archivedSessionPaths: [],
		pinnedSessionPaths: [],
		addedWorkspaces: mocks.addedWorkspaces,
		removedWorkspaces: mocks.removedWorkspaces,
		missingWorkspaces: mocks.missingWorkspaces,
		workspaceAliases: {},
		currentPath: mocks.currentPath,
		currentId: mocks.currentId,
		models: { models: [model], providers: [{ id: "test", name: "Test", authReady: true }] },
		state: {
			snapshot: mocks.currentId
				? {
					sessionPath: mocks.currentPath,
					cwd: mocks.snapshotCwd,
					model,
					trajectory: [],
					messages: [],
					userTurns: [],
					queue: { steering: [], followUp: [] },
				}
				: null,
			messages: [],
			tools: {},
			growth: { rounds: [], error: null },
			extensionStatuses: {},
			extensionDialogs: [],
			extensionNotices: [],
			connected: true,
		},
		getWorkspaceName: (cwd: string) => cwd.split("/").filter(Boolean).pop() ?? cwd,
		sendCommand: mocks.sendCommand,
		newSession: async () => null,
		openSession: mocks.openSession,
		closeSession: mocks.closeSession,
		renameWorkspace: noop,
		patchSessionName: noop,
		archiveSession: noop,
		unarchiveSession: noop,
		pinSession: noop,
		unpinSession: noop,
		deleteSession: noop,
		resync: noop,
		setGroupBy: noop,
		setOrderBy: noop,
		addWorkspaceByPicker: async () => null,
		removeWorkspace: noop,
		refreshModels: mocks.refreshModels,
		clearError: noop,
		clearCompaction: noop,
		setError: mocks.setError,
		answerExtensionDialog: noop,
		dismissExtensionNotice: noop,
	}),
}));

const pickerTrigger = () => screen.getByTestId("composer-project-picker");
const chatInput = () => {
	expect(mocks.chatInputProps).not.toBeNull();
	return mocks.chatInputProps!;
};

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	mocks.currentPath = null;
	mocks.currentId = null;
	mocks.sessions = [];
	mocks.addedWorkspaces = ["/workspace-a", "/workspace-b"];
	mocks.removedWorkspaces = [];
	mocks.missingWorkspaces = [];
	mocks.snapshotCwd = "/workspace-a";
	mocks.sidebarProps = null;
	mocks.chatInputProps = null;
	mocks.sendCommand.mockReset().mockResolvedValue({ success: true });
	mocks.openSession.mockReset();
	mocks.closeSession.mockReset();
	mocks.refreshModels.mockReset().mockResolvedValue({ success: true });
	mocks.setError.mockReset();
	vi.stubGlobal("fetch", vi.fn(async () => ({
		ok: true,
		json: async () => ({ success: true, data: { modelThinkingLevels: {}, skills: [], promptTemplates: [], extensionCommands: [] } }),
	})));
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	sessionStorage.clear();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("AppShell defaultNewSessionWorkspace", () => {
	it("persists piweb.lastWorkspace when opening a real session or picking a real workspace, ignoring no-workspace", async () => {
		mocks.currentPath = "/sessions/a.jsonl";
		mocks.currentId = "session-a";
		mocks.sessions = [{ path: "/sessions/a.jsonl", cwd: "/workspace-a", name: "a" }];
		const view = render(<AppShell />);
		await waitFor(() => expect(localStorage.getItem("piweb.lastWorkspace")).toBe("/workspace-a"));

		// 切回 Hero 后在选择器中切换为「无项目」，不能覆盖已记住的真实工作区
		mocks.currentPath = null;
		mocks.currentId = null;
		view.rerender(<AppShell />);
		fireEvent.click(pickerTrigger());
		fireEvent.click(screen.getByTestId("workspace-none-option"));
		expect(pickerTrigger().textContent).toContain("无项目");
		expect(localStorage.getItem("piweb.lastWorkspace")).toBe("/workspace-a");

		// 选定另一个真实工作区时更新 piweb.lastWorkspace
		fireEvent.click(pickerTrigger());
		fireEvent.click(screen.getByRole("button", { name: "workspace-b" }));
		await waitFor(() => expect(localStorage.getItem("piweb.lastWorkspace")).toBe("/workspace-b"));
	});

	it("restores piweb.lastWorkspace on initial Hero entry when preference is last", async () => {
		localStorage.setItem("piweb.lastWorkspace", "/workspace-a");
		render(<AppShell />);
		await waitFor(() => expect(pickerTrigger().textContent).toContain("workspace-a"));
	});

	it("skips removed or missing piweb.lastWorkspace and falls back to first alive workspace", async () => {
		localStorage.setItem("piweb.lastWorkspace", "/missing-ws");
		mocks.missingWorkspaces = ["/missing-ws"];
		mocks.addedWorkspaces = ["/workspace-a", "/workspace-b"];
		render(<AppShell />);
		await waitFor(() => expect(pickerTrigger().textContent).toContain("workspace-b"));
	});

	it("defaults initial Hero to NO_WORKSPACE_CWD when preference is no-workspace", async () => {
		updateUiPref("defaultNewSessionWorkspace", "no-workspace");
		localStorage.setItem("piweb.lastWorkspace", "/workspace-a");
		render(<AppShell />);
		await waitFor(() => expect(pickerTrigger().textContent).toContain("无项目"));
		expect(mocks.chatInputProps?.cwd).toBe("");
		expect(mocks.sidebarProps?.draftCwd).toBe("__ungrouped__");
		expect(NO_WORKSPACE_CWD).toBe("__no_workspace__");
	});

	it("preserves explicit heroCwd restored from sessionStorage even when preference is no-workspace", async () => {
		updateUiPref("defaultNewSessionWorkspace", "no-workspace");
		sessionStorage.setItem("piweb.drafts", JSON.stringify({
			version: 1,
			heroKey: "__hero__:0",
			heroCwd: "/workspace-a",
			drafts: [],
		}));
		render(<AppShell />);
		await waitFor(() => expect(pickerTrigger().textContent).toContain("workspace-a"));
	});

	it("applies defaultNewSessionWorkspace on top New and /new while keeping per-workspace new unaffected", async () => {
		mocks.currentPath = "/sessions/a.jsonl";
		mocks.currentId = "session-a";
		mocks.sessions = [{ path: "/sessions/a.jsonl", cwd: "/workspace-a", name: "a" }];
		localStorage.setItem("piweb.lastWorkspace", "/workspace-b");

		// 模式为 no-workspace：点侧栏顶部「新会话」直接切到无项目模式
		updateUiPref("defaultNewSessionWorkspace", "no-workspace");
		const view = render(<AppShell />);
		fireEvent.click(screen.getByRole("button", { name: "Sidebar New" }));
		expect(mocks.closeSession).toHaveBeenCalledTimes(1);
		mocks.currentPath = null;
		mocks.currentId = null;
		view.rerender(<AppShell />);
		expect(pickerTrigger().textContent).toContain("无项目");

		// 模式为 no-workspace 时，在具体工作区行点「在此工作区新会话」仍显式选中该工作区
		fireEvent.click(screen.getByRole("button", { name: "Sidebar New In B" }));
		expect(pickerTrigger().textContent).toContain("workspace-b");

		// 验证回落优先级：当前会话工作区缺失且 heroCwd 为空时，/new 优先采用 piweb.lastWorkspace
		cleanup();
		sessionStorage.clear();
		updateUiPref("defaultNewSessionWorkspace", "last");
		mocks.currentPath = "/sessions/missing.jsonl";
		mocks.currentId = "session-missing";
		mocks.snapshotCwd = "/missing-ws";
		mocks.sessions = [{ path: "/sessions/missing.jsonl", cwd: "/missing-ws", name: "missing" }];
		mocks.missingWorkspaces = ["/missing-ws"];
		localStorage.setItem("piweb.lastWorkspace", "/workspace-a");
		const missingView = render(<AppShell />);
		const res = await act(async () => await chatInput().onCommand("new", ""));
		expect(res).toEqual({ success: true });
		expect(mocks.closeSession).toHaveBeenCalled();
		mocks.currentPath = null;
		mocks.currentId = null;
		missingView.rerender(<AppShell />);
		expect(pickerTrigger().textContent).toContain("workspace-a");

		// 若 piweb.lastWorkspace 也无效（已移除），再回落到首个可用 knownCwds（knownWorkspaceCwds 逆序取 /workspace-b）
		cleanup();
		sessionStorage.clear();
		mocks.currentPath = "/sessions/missing.jsonl";
		mocks.currentId = "session-missing";
		mocks.removedWorkspaces = ["/workspace-a"];
		localStorage.setItem("piweb.lastWorkspace", "/workspace-a");
		const fallbackView = render(<AppShell />);
		await act(async () => await chatInput().onCommand("new", ""));
		mocks.currentPath = null;
		mocks.currentId = null;
		fallbackView.rerender(<AppShell />);
		expect(pickerTrigger().textContent).toContain("workspace-b");
	});
});

describe("AppShell runSlashCommand results & clearQueuePrompt", () => {
	it("returns structured results for compact, export, new, fork, reload, and unknown commands", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		mocks.currentPath = null;
		mocks.currentId = null;
		const view = render(<AppShell />);

		// 无 currentId：export 与 fork 返回失败并报错，不再静默吞掉
		const exportNoSession = await act(async () => await chatInput().onCommand("export", ""));
		expect(exportNoSession.success).toBe(false);
		expect(exportNoSession.error).toBeTruthy();
		expect(mocks.setError).toHaveBeenCalled();
		expect(openSpy).not.toHaveBeenCalled();

		mocks.setError.mockClear();
		const forkNoSession = await act(async () => await chatInput().onCommand("fork", ""));
		expect(forkNoSession.success).toBe(false);
		expect(forkNoSession.error).toBeTruthy();

		// 无 currentId：reload 刷新资源与模型并返回成功
		const reloadHero = await act(async () => await chatInput().onCommand("reload", ""));
		expect(reloadHero).toEqual({ success: true });
		expect(mocks.refreshModels).toHaveBeenCalledTimes(1);

		// 切换到有活动会话
		mocks.currentPath = "/sessions/a.jsonl";
		mocks.currentId = "session-a";
		mocks.sessions = [{ path: "/sessions/a.jsonl", cwd: "/workspace-a", name: "a" }];
		view.rerender(<AppShell />);

		// compact 成功与失败
		mocks.sendCommand.mockResolvedValueOnce({ success: true });
		expect(await act(async () => await chatInput().onCommand("compact", "focus"))).toEqual({ success: true });
		expect(mocks.sendCommand).toHaveBeenLastCalledWith({ cmd: "compact", instructions: "focus" });

		mocks.sendCommand.mockResolvedValueOnce({ success: false, error: "compact failed" });
		expect(await act(async () => await chatInput().onCommand("compact", ""))).toEqual({ success: false, error: "compact failed" });

		// export 有 currentId 时打开导出链接并返回成功
		expect(await act(async () => await chatInput().onCommand("export", ""))).toEqual({ success: true });
		expect(openSpy).toHaveBeenCalledWith("/api/sessions/session-a/export?format=jsonl", "_blank");

		// fork 成功打开新会话；失败返回 error
		mocks.sendCommand.mockResolvedValueOnce({ success: true, data: { sessionPath: "/sessions/forked.jsonl" } });
		expect(await act(async () => await chatInput().onCommand("fork", ""))).toEqual({ success: true });
		expect(mocks.openSession).toHaveBeenCalledWith("/sessions/forked.jsonl");

		mocks.sendCommand.mockResolvedValueOnce({ success: false, error: "fork denied" });
		expect(await act(async () => await chatInput().onCommand("fork", ""))).toEqual({ success: false, error: "fork denied" });

		// reload 有 currentId 时成功刷新模型并返回成功，失败返回 error
		mocks.refreshModels.mockClear();
		mocks.sendCommand.mockResolvedValueOnce({ success: true });
		expect(await act(async () => await chatInput().onCommand("reload", ""))).toEqual({ success: true });
		expect(mocks.refreshModels).toHaveBeenCalledTimes(1);

		mocks.sendCommand.mockResolvedValueOnce({ success: false, error: "reload failed" });
		expect(await act(async () => await chatInput().onCommand("reload", ""))).toEqual({ success: false, error: "reload failed" });
		expect(mocks.refreshModels).toHaveBeenCalledTimes(1);

		// 未知命令返回明确错误
		const unknownRes = await act(async () => await chatInput().onCommand("nope", ""));
		expect(unknownRes.success).toBe(false);
		expect(unknownRes.error).toContain("nope");

		// clearQueuePrompt 透传 sendCommand({ cmd: "clearQueue" }) 返回值给 ChatInput
		const queuePayload = { success: true, data: { steering: ["s1"], followUp: ["f1"] } };
		mocks.sendCommand.mockResolvedValueOnce(queuePayload);
		const cleared = await act(async () => await chatInput().onClearQueue());
		expect(mocks.sendCommand).toHaveBeenLastCalledWith({ cmd: "clearQueue" });
		expect(cleared).toEqual(queuePayload);
	});
});
