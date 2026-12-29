// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ArtifactsPanel, type ArtifactsPanelProps } from "@/components/drawer/ArtifactsPanel";
import { I18nProvider } from "@/i18n";
import { ARTIFACT_READ_STORAGE_KEY, artifactPathKey, normalizeArtifactRelativePath } from "@/lib/drawer-artifacts";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { GrowthChange, GrowthRound, WebMessage } from "@/lib/types";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

beforeEach(() => {
	vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	localStorage.clear();
});

function round(overrides: Partial<GrowthRound> = {}): GrowthRound {
	return {
		commit: "c1",
		parent: "c0",
		tree: "t1",
		parentTree: "t0",
		ts: NOW - DAY,
		kind: "round",
		title: "round",
		session: "session.jsonl",
		promptIds: ["p1"],
		status: "done",
		changes: [],
		stats: { added: 0, modified: 0, deleted: 0, renamed: 0, add: 0, del: 0 },
		...overrides,
	};
}

function change(path: string, status: GrowthChange["status"], extra: Partial<GrowthChange> = {}): GrowthChange {
	return { path, status, ...extra };
}

function callMessage(id: string, name: string, args: Record<string, unknown>, ts: number): WebMessage {
	return { id, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], timestamp: ts };
}

function resultMessage(id: string, toolCallId: string, isError: boolean, ts: number): WebMessage {
	return {
		id,
		role: "toolResult",
		content: [{ type: "toolResult", toolCallId, text: isError ? "failed" : "ok", isError }],
		timestamp: ts,
	};
}

function liveTool(name: string, args: Record<string, unknown>, overrides: Partial<OverviewToolSnapshot> = {}): OverviewToolSnapshot {
	return { name, args, state: "done", ...overrides };
}

function growthResponse(rounds: GrowthRound[], dataExtra: Record<string, unknown> = {}) {
	return {
		ok: true,
		status: 200,
		json: async () => ({
			success: true,
			data: { available: true, hasSnapshot: rounds.length > 0, rounds, ...dataExtra },
		}),
	};
}

type FetchHandler = (url: string, init?: RequestInit) => unknown | Promise<unknown>;

function stubFetch(handler: FetchHandler) {
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		return await handler(url, init);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

const BASE_PROPS: ArtifactsPanelProps = {
	cwd: "/repo",
	sessionPath: "/sessions/session.jsonl",
	knownCwds: ["/repo"],
	rounds: [],
	messages: [],
	tools: {},
	onOpenArtifact: vi.fn(),
};

function renderPanel(overrides: Partial<ArtifactsPanelProps> = {}) {
	const onOpenArtifact = overrides.onOpenArtifact ?? vi.fn();
	const props: ArtifactsPanelProps = { ...BASE_PROPS, ...overrides, onOpenArtifact };
	return { ...render(<ArtifactsPanel {...props} />), props, onOpenArtifact };
}

function rowPaths(): string[] {
	return screen.queryAllByTestId("artifact-row").map((row) => row.getAttribute("data-path") ?? "");
}

describe("ArtifactsPanel session scope", () => {
	it("shows real snapshot versions and successful tools, excludes invalid tools and non-round history, newest first", () => {
		const fetchMock = stubFetch(() => growthResponse([]));
		const rounds = [
			round({
				commit: "base",
				tree: "base-tree",
				kind: "baseline",
				ts: NOW - 10 * DAY,
				changes: [change("src/base.ts", "A")],
			}),
			round({
				commit: "r1",
				tree: "tree-1",
				ts: NOW - 3 * DAY,
				changes: [change("src/app.ts", "A"), change("README.md", "M")],
			}),
			round({
				commit: "u1",
				tree: "user-tree",
				kind: "user",
				ts: NOW - 2 * DAY,
				changes: [change("notes/user.md", "M")],
			}),
			round({
				commit: "r2",
				tree: "tree-2",
				ts: NOW - DAY,
				changes: [change("src/app.ts", "M")],
			}),
		];
		const messages: WebMessage[] = [
			callMessage("w1", "write", { path: "src/new.ts" }, NOW - 2 * HOUR),
			callMessage("e-fail", "edit", { path: "src/failed.ts" }, NOW - HOUR),
			callMessage("w-run", "write", { path: "src/running.ts" }, NOW - HOUR),
			callMessage("w-out", "write", { path: "/other/out.ts" }, NOW - HOUR),
			callMessage("e-escape", "edit", { path: "../escape.ts" }, NOW - HOUR),
			resultMessage("res-w1", "w1", false, NOW - 2 * HOUR),
			resultMessage("res-fail", "e-fail", true, NOW - HOUR),
		];
		const tools: Record<string, OverviewToolSnapshot> = {
			w1: liveTool("write", { path: "src/new.ts" }, { endedAt: NOW - 2 * HOUR }),
			"e-fail": liveTool("edit", { path: "src/failed.ts" }, { isError: true, endedAt: NOW - HOUR }),
			"w-run": liveTool("write", { path: "src/running.ts" }, { state: "running" }),
			"w-out": liveTool("write", { path: "/other/out.ts" }, { endedAt: NOW - HOUR }),
			"e-escape": liveTool("edit", { path: "../escape.ts" }, { endedAt: NOW - HOUR }),
		};

		const { onOpenArtifact } = renderPanel({ rounds, messages, tools });
		expect(fetchMock).not.toHaveBeenCalled();
		expect(rowPaths()).toEqual(["src/new.ts", "src/app.ts", "README.md"]);

		const newRow = screen.getAllByTestId("artifact-row")[0]!;
		expect(newRow.textContent).toContain("new.ts");
		expect(newRow.textContent).toContain("2小时");
		expect(newRow.textContent).not.toContain("v1");

		const appRow = screen.getAllByTestId("artifact-row")[1]!;
		expect(appRow.textContent).toContain("v2");
		expect(appRow.textContent).toContain("1天");
		expect(appRow.textContent).toContain("src");

		expect(screen.queryByText("failed.ts")).toBeNull();
		expect(screen.queryByText("running.ts")).toBeNull();
		expect(screen.queryByText("out.ts")).toBeNull();
		expect(screen.queryByText("escape.ts")).toBeNull();
		expect(screen.queryByText("user.md")).toBeNull();
		expect(screen.queryByText("base.ts")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: /app\.ts/ }));
		expect(onOpenArtifact).toHaveBeenCalledWith("/repo", "src/app.ts", "tree-2");

		fireEvent.click(screen.getByRole("button", { name: /new\.ts/ }));
		expect(onOpenArtifact).toHaveBeenCalledWith("/repo", "src/new.ts", undefined);
	});

	it("deduplicates a snapshot path with a later tool write and keeps the real snapshot version", () => {
		const rounds = [round({ commit: "r1", tree: "tree-1", changes: [change("src/shared.ts", "A")] })];
		const messages = [callMessage("w1", "write", { path: "./src/shared.ts" }, NOW - HOUR), resultMessage("res", "w1", false, NOW - HOUR)];
		const { onOpenArtifact } = renderPanel({
			rounds,
			messages,
			tools: { w1: liveTool("write", { path: "src/shared.ts" }, { endedAt: NOW - HOUR }) },
		});

		expect(rowPaths()).toEqual(["src/shared.ts"]);
		expect(screen.getAllByTestId("artifact-row")).toHaveLength(1);
		const row = screen.getByTestId("artifact-row");
		expect(row.textContent).toContain("v1");
		expect(row.textContent).toContain("1小时");
		fireEvent.click(screen.getByTestId("artifact-open"));
		expect(onOpenArtifact).toHaveBeenCalledWith("/repo", "src/shared.ts", "tree-1");
	});

	it("removes deleted and renamed old paths and exposes older snapshot trees", () => {
		const rounds = [
			round({ commit: "r1", tree: "tree-1", ts: NOW - 4 * DAY, changes: [change("src/old.ts", "A"), change("src/gone.ts", "A")] }),
			round({ commit: "r2", tree: "tree-2", ts: NOW - 3 * DAY, changes: [change("src/new.ts", "R", { from: "src/old.ts" })] }),
			round({ commit: "r3", tree: "tree-3", ts: NOW - DAY, changes: [change("src/new.ts", "M"), change("src/gone.ts", "D")] }),
		];
		const { onOpenArtifact } = renderPanel({ rounds });

		expect(rowPaths()).toEqual(["src/new.ts"]);
		const row = screen.getAllByTestId("artifact-row")[0]!;
		expect(row.textContent).toContain("v2");

		fireEvent.click(screen.getByTestId("artifact-versions-toggle"));
		const versions = screen.getAllByTestId("artifact-version");
		expect(versions.map((item) => item.getAttribute("data-version"))).toEqual(["2", "1"]);

		fireEvent.click(versions[1]!);
		expect(onOpenArtifact).toHaveBeenCalledWith("/repo", "src/new.ts", "tree-2");

		fireEvent.click(screen.getByTestId("artifact-open"));
		expect(onOpenArtifact).toHaveBeenCalledWith("/repo", "src/new.ts", "tree-3");
	});

	it("never mixes rounds or tools into a session scope without a session", () => {
		const rounds = [round({ changes: [change("src/app.ts", "A")] })];
		const messages = [callMessage("w1", "write", { path: "src/tool.ts" }, NOW - HOUR), resultMessage("res", "w1", false, NOW - HOUR)];
		renderPanel({ sessionPath: "", rounds, messages, tools: { w1: liveTool("write", { path: "src/tool.ts" }, { endedAt: NOW - HOUR }) } });

		expect(screen.getByTestId("artifacts-no-session").textContent).toContain("当前没有会话");
		expect(screen.queryAllByTestId("artifact-row")).toHaveLength(0);
	});

	it("shows an honest missing-history hint when only live tool files exist", () => {
		const messages = [callMessage("w1", "write", { path: "src/live.ts" }, NOW - HOUR), resultMessage("res", "w1", false, NOW - HOUR)];
		renderPanel({ messages, tools: { w1: liveTool("write", { path: "src/live.ts" }, { endedAt: NOW - HOUR }) } });

		expect(screen.getByTestId("artifacts-notice").textContent).toContain("项目历史尚未记录");
		expect(screen.getByTestId("artifact-row").textContent).not.toContain("v1");
	});

	it("shows the unread dot only when a local read version is older, then clears it on open", async () => {
		const rounds = [
			round({ commit: "r1", tree: "tree-1", ts: NOW - 2 * DAY, changes: [change("src/app.ts", "A")] }),
			round({ commit: "r2", tree: "tree-2", ts: NOW - DAY, changes: [change("src/app.ts", "M")] }),
		];
		renderPanel({ rounds });
		expect(screen.queryByTestId("artifact-unread")).toBeNull();

		cleanup();
		localStorage.setItem(ARTIFACT_READ_STORAGE_KEY, JSON.stringify({ [artifactPathKey("/repo", "src/app.ts")]: 1 }));
		const second = renderPanel({ rounds });
		await waitFor(() => expect(screen.getByTestId("artifact-unread")).toBeTruthy());
		expect(screen.getByTestId("artifact-unread").getAttribute("aria-label")).toBe("有未读更新");

		fireEvent.click(screen.getByRole("button", { name: /app\.ts/ }));
		expect(second.onOpenArtifact).toHaveBeenCalledWith("/repo", "src/app.ts", "tree-2");
		await waitFor(() => expect(screen.queryByTestId("artifact-unread")).toBeNull());
		expect(JSON.parse(localStorage.getItem(ARTIFACT_READ_STORAGE_KEY) ?? "{}")).toEqual({
			[artifactPathKey("/repo", "src/app.ts")]: 2,
		});
	});
});

describe("ArtifactsPanel project scope", () => {
	it("fetches all project rounds only after selecting Project, includes session tools, and reuses the cache", async () => {
		const fetchedRounds = [
			round({ commit: "r1", tree: "tree-1", ts: NOW - 3 * DAY, session: "a.jsonl", changes: [change("src/app.ts", "A")] }),
			round({ commit: "r2", tree: "tree-2", ts: NOW - DAY, session: "b.jsonl", changes: [change("src/app.ts", "M"), change("src/other.ts", "A")] }),
			round({ commit: "base", tree: "base-tree", kind: "baseline", changes: [change("src/base.ts", "A")] }),
			round({ commit: "user", tree: "user-tree", kind: "user", changes: [change("notes/user.md", "M")] }),
		];
		const fetchMock = stubFetch(() => growthResponse(fetchedRounds));
		const messages = [callMessage("w1", "write", { path: "src/live.ts" }, NOW - 2 * HOUR), resultMessage("res", "w1", false, NOW - 2 * HOUR)];
		renderPanel({ messages, tools: { w1: liveTool("write", { path: "src/live.ts" }, { endedAt: NOW - 2 * HOUR }) } });

		expect(fetchMock).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(rowPaths()).toContain("src/live.ts"));
		await waitFor(() => expect(screen.getAllByTestId("artifact-row")).toHaveLength(3));
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const url = String(fetchMock.mock.calls[0]?.[0]);
		expect(url).toBe("/api/growth?cwd=%2Frepo");
		expect(url).not.toContain("session=");
		expect(rowPaths()).toEqual(expect.arrayContaining(["src/app.ts", "src/other.ts", "src/live.ts"]));
		expect(rowPaths()).not.toContain("src/base.ts");
		expect(rowPaths()).not.toContain("notes/user.md");
		const appRow = screen.getAllByTestId("artifact-row").find((row) => row.getAttribute("data-path") === "src/app.ts");
		expect(appRow?.textContent).toContain("v2");

		fireEvent.click(screen.getByRole("tab", { name: "本会话" }));
		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(rowPaths()).toContain("src/app.ts"));
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("shows honest no-history and Git-unavailable states for a project", async () => {
		let calls = 0;
		stubFetch(() => {
			calls += 1;
			if (calls === 1) {
				return { ok: true, status: 200, json: async () => ({ success: true, data: { available: true, hasSnapshot: false, rounds: [] } }) };
			}
			return { ok: true, status: 200, json: async () => ({ success: true, data: { available: false, hasSnapshot: false, rounds: [] } }) };
		});
		const view = renderPanel();
		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(screen.getByTestId("artifacts-empty").textContent).toContain("该项目尚未记录项目历史"));
		view.rerender(<ArtifactsPanel {...view.props} refreshKey={2} />);
		await waitFor(() => expect(screen.getByTestId("artifacts-notice").textContent).toContain("Git 不可用"));
	});

	it("shows a localized project error and retries on demand", async () => {
		let calls = 0;
		const fetchMock = stubFetch(() => {
			calls += 1;
			if (calls === 1) {
				return { ok: false, status: 500, json: async () => ({ success: false, error: "boom" }) };
			}
			return growthResponse([round({ commit: "r1", tree: "tree-1", changes: [change("src/recovered.ts", "A")] })]);
		});
		renderPanel();
		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(screen.getByTestId("artifacts-notice").textContent).toContain("项目历史读取失败"));
		expect(screen.getByTestId("artifacts-notice").textContent).toContain("boom");
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		await waitFor(() => expect(rowPaths()).toEqual(["src/recovered.ts"]));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
	});

	it("aborts project requests on scope change and unmount", async () => {
		const signals: AbortSignal[] = [];
		const fetchMock = stubFetch((_url, init) => new Promise((_resolve, reject) => {
			const signal = init?.signal;
			if (signal) {
				signals.push(signal);
				signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
			}
		}));
		const view = renderPanel();
		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(signals[0]?.aborted).toBe(false);
		fireEvent.click(screen.getByRole("tab", { name: "本会话" }));
		await waitFor(() => expect(signals[0]?.aborted).toBe(true));

		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(signals[1]?.aborted).toBe(false);
		view.unmount();
		await waitFor(() => expect(signals[1]?.aborted).toBe(true));
	});

	it("refetches project history when refreshKey changes", async () => {
		let calls = 0;
		const fetchMock = stubFetch(() => {
			calls += 1;
			return growthResponse([round({ commit: `c${calls}`, tree: `t${calls}`, changes: [change(`src/file${calls}.ts`, "A")] })]);
		});
		const view = renderPanel({ refreshKey: 1 });
		fireEvent.click(screen.getByRole("tab", { name: "本项目" }));
		await waitFor(() => expect(rowPaths()).toEqual(["src/file1.ts"]));
		view.rerender(<ArtifactsPanel {...view.props} refreshKey={2} />);
		await waitFor(() => expect(rowPaths()).toEqual(["src/file2.ts"]));
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

describe("ArtifactsPanel computer scope", () => {
	it("loads known projects with limited concurrency and includes current session files", async () => {
		const projects = ["/repo", "/a", "/b", "/c", "/d", "/e"];
		const pending: Array<() => void> = [];
		let active = 0;
		let maxActive = 0;
		const fetchMock = stubFetch((url, init) => new Promise((resolve, reject) => {
			active += 1;
			maxActive = Math.max(maxActive, active);
			const cwd = new URL(url, "http://localhost").searchParams.get("cwd") ?? "";
			const name = cwd.split("/").filter(Boolean).pop() ?? "project";
			pending.push(() => {
				active -= 1;
				resolve(growthResponse([round({ commit: `c-${name}`, tree: `t-${name}`, ts: NOW - HOUR, changes: [change(`src/${name}.ts`, "A")] })]));
			});
			init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
		}));
		const messages = [callMessage("w1", "write", { path: "src/live.ts" }, NOW - 30 * 60 * 1000), resultMessage("res", "w1", false, NOW - 30 * 60 * 1000)];
		renderPanel({
			knownCwds: projects,
			messages,
			tools: { w1: liveTool("write", { path: "src/live.ts" }, { endedAt: NOW - 30 * 60 * 1000 }) },
		});

		expect(fetchMock).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("tab", { name: "这台电脑" }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
		expect(maxActive).toBe(4);
		for (let i = 0; i < projects.length; i += 1) {
			await waitFor(() => expect(pending.length).toBeGreaterThan(i));
			pending[i]!();
		}
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(6));
		await waitFor(() => expect(screen.getAllByTestId("artifact-row")).toHaveLength(7));
		expect(maxActive).toBeLessThanOrEqual(4);
		expect(rowPaths()).toContain("src/live.ts");
		const liveRow = screen.getAllByTestId("artifact-row").find((row) => row.getAttribute("data-path") === "src/live.ts");
		expect(liveRow?.textContent).toContain("repo");
		expect(screen.getByText("a · src")).toBeTruthy();
	});

	it("shows partial errors and retries only failed projects", async () => {
		let alphaCalls = 0;
		const fetchMock = stubFetch((url) => {
			const cwd = new URL(url, "http://localhost").searchParams.get("cwd");
			if (cwd === "/alpha") {
				alphaCalls += 1;
				if (alphaCalls === 1) {
					return { ok: false, status: 500, json: async () => ({ success: false, error: "alpha down" }) };
				}
				return growthResponse([round({ commit: "ca", tree: "ta", changes: [change("src/alpha.ts", "A")] })]);
			}
			return growthResponse([round({ commit: "cr", tree: "tr", changes: [change("src/repo.ts", "A")] })]);
		});
		renderPanel({ knownCwds: ["/repo", "/alpha"] });
		fireEvent.click(screen.getByRole("tab", { name: "这台电脑" }));
		await waitFor(() => expect(screen.getByTestId("artifacts-notice").textContent).toContain("1 个项目读取失败"));
		await waitFor(() => expect(rowPaths()).toEqual(["src/repo.ts"]));
		expect(screen.getByTestId("artifacts-notice").textContent).toContain("alpha down");
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		await waitFor(() => expect(rowPaths()).toContain("src/alpha.ts"));
		expect(fetchMock).toHaveBeenCalledTimes(3);
		const urls = fetchMock.mock.calls.map(([input]) => String(input));
		expect(urls.filter((url) => url.includes("%2Falpha"))).toHaveLength(2);
		expect(urls.filter((url) => url.includes("%2Frepo"))).toHaveLength(1);
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
	});
});

describe("ArtifactsPanel accessibility and presentation", () => {
	it("supports keyboard navigation across the three scopes", () => {
		stubFetch(() => growthResponse([]));
		renderPanel();
		const sessionTab = screen.getByRole("tab", { name: "本会话" });
		expect(sessionTab.getAttribute("aria-selected")).toBe("true");
		sessionTab.focus();
		fireEvent.keyDown(sessionTab, { key: "ArrowRight" });
		const projectTab = screen.getByRole("tab", { name: "本项目" });
		expect(projectTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(projectTab);
		fireEvent.keyDown(projectTab, { key: "End" });
		const computerTab = screen.getByRole("tab", { name: "这台电脑" });
		expect(computerTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(computerTab);
		fireEvent.keyDown(computerTab, { key: "Home" });
		expect(sessionTab.getAttribute("aria-selected")).toBe("true");
		expect(document.activeElement).toBe(sessionTab);
	});

	it("renders English scope labels through the shared i18n provider", () => {
		render(
			<I18nProvider initialLang="en">
				<ArtifactsPanel {...BASE_PROPS} onOpenArtifact={vi.fn()} />
			</I18nProvider>,
		);
		expect(screen.getByRole("tab", { name: "Session" })).toBeTruthy();
		expect(screen.getByRole("tab", { name: "Project" })).toBeTruthy();
		expect(screen.getByRole("tab", { name: "Computer" })).toBeTruthy();
	});

	it("keeps the segmented control and narrow-layout CSS contract", () => {
		const cssText = readFileSync(resolve(process.cwd(), "src/components/drawer/ArtifactsPanel.module.css"), "utf8");
		expect(cssText).toMatch(/\.scopeTabs\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
		expect(cssText).toMatch(/\.scopeTabs\s*\{[^}]*border:\s*1px solid var\(--dsw-border-l2\)/s);
		expect(cssText).toMatch(/\.scopeTabs\s*\{[^}]*border-radius:\s*10px/s);
		expect(cssText).toMatch(/\.name\s*\{[^}]*text-overflow:\s*ellipsis/s);
		expect(cssText).toMatch(/\.meta\s*\{[^}]*overflow:\s*hidden/s);
	});
});

describe("drawer-artifacts path helpers", () => {
	it("normalizes Windows workspace paths and deduplicates case-insensitively", () => {
		expect(normalizeArtifactRelativePath("C:\\Repo\\src\\App.ts", "c:\\repo")).toBe("src/App.ts");
		expect(normalizeArtifactRelativePath("C:\\Other\\App.ts", "C:\\Repo")).toBeNull();
		expect(normalizeArtifactRelativePath("src/../../escape.ts", "C:\\Repo")).toBeNull();
		expect(artifactPathKey("C:\\Repo", "src/App.ts")).toBe(artifactPathKey("c:/repo/", "src/app.ts"));
	});
});
