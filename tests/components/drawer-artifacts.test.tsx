// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ArtifactsPanel, type ArtifactsPanelProps } from "@/components/drawer/ArtifactsPanel";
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

describe("ArtifactsPanel session-only view", () => {
	it("shows current-session artifacts without scope tabs, snapshot notices, or /api/growth fetches", () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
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
		expect(screen.getByTestId("artifacts-panel").getAttribute("data-scope")).toBe("session");
		expect(screen.queryByTestId("artifacts-scope-session")).toBeNull();
		expect(screen.queryByTestId("artifacts-scope-project")).toBeNull();
		expect(screen.queryByTestId("artifacts-scope-computer")).toBeNull();
		expect(screen.queryByTestId("artifacts-notice")).toBeNull();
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

	it("renders unread dots, version expansion, and persists read versions", () => {
		const key = artifactPathKey("/repo", "src/app.ts");
		localStorage.setItem(ARTIFACT_READ_STORAGE_KEY, JSON.stringify({ [key]: 1 }));
		const rounds = [
			round({ commit: "r1", tree: "tree-1", ts: NOW - 2 * DAY, changes: [change("src/app.ts", "A")] }),
			round({ commit: "r2", tree: "tree-2", ts: NOW - DAY, changes: [change("src/app.ts", "M")] }),
		];
		const { onOpenArtifact } = renderPanel({ rounds });
		expect(screen.getByTestId("artifact-unread")).toBeTruthy();

		fireEvent.click(screen.getByTestId("artifact-versions-toggle"));
		const versions = screen.getAllByTestId("artifact-version");
		expect(versions).toHaveLength(2);
		fireEvent.click(versions[1]!);
		expect(onOpenArtifact).toHaveBeenCalledWith("/repo", "src/app.ts", "tree-1");

		fireEvent.click(screen.getByTestId("artifact-open"));
		expect(screen.queryByTestId("artifact-unread")).toBeNull();
		expect(JSON.parse(localStorage.getItem(ARTIFACT_READ_STORAGE_KEY) ?? "{}")).toEqual({ [key]: 2 });
	});

	it("shows honest no-session and empty-session states without snapshot notices", () => {
		const { rerender } = renderPanel({ sessionPath: "" });
		expect(screen.getByTestId("artifacts-no-session").textContent).toContain("当前没有会话");
		expect(screen.queryByTestId("artifacts-notice")).toBeNull();

		rerender(<ArtifactsPanel {...BASE_PROPS} />);
		expect(screen.getByTestId("artifacts-empty")).toBeTruthy();
		expect(screen.queryByTestId("artifacts-notice")).toBeNull();
		expect(screen.queryByText(/项目历史尚未记录|未启用快照/)).toBeNull();
	});

	it("shows live tool files directly without any missing-history banner", () => {
		const tools: Record<string, OverviewToolSnapshot> = {
			w1: liveTool("write", { path: "notes/live.md" }, { endedAt: NOW - HOUR }),
		};
		renderPanel({ tools });
		expect(rowPaths()).toEqual(["notes/live.md"]);
		expect(screen.queryByTestId("artifacts-notice")).toBeNull();
	});

	it("keeps narrow-layout truncation CSS contract", () => {
		const cssText = readFileSync(resolve(process.cwd(), "src/components/drawer/ArtifactsPanel.module.css"), "utf8");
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
