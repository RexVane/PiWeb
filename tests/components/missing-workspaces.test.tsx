// @vitest-environment jsdom
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/i18n";
import { SessionSidebar } from "@/components/SessionSidebar";
import { findMissingWorkspaces } from "@/lib/workspace-store";

afterEach(() => {
	cleanup();
});

describe("findMissingWorkspaces", () => {
	it("returns deleted directories and non-directory files while keeping existing directories", async () => {
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-missing-ws-"));
		const existingDir = path.join(tmp, "alive");
		const deletedDir = path.join(tmp, "gone");
		const plainFile = path.join(tmp, "not-a-dir");
		try {
			await fs.mkdir(existingDir);
			await fs.writeFile(plainFile, "hello");

			const missing = await findMissingWorkspaces(["", existingDir, deletedDir, deletedDir, plainFile]);
			expect(missing).toEqual([deletedDir, plainFile]);
		} finally {
			await fs.rm(tmp, { recursive: true, force: true });
		}
	});
});

describe("SessionSidebar missing workspaces", () => {
	it("renders locally deleted workspaces in a faint muted style, hides the add-session button, and leaves alive/ungrouped rows normal", () => {
		const noop = () => {};
		const asyncNoop = async () => {};

		render(
			<I18nProvider initialLang="zh">
				<SessionSidebar
					sessions={[
						{ path: "/s/alive.jsonl", cwd: "/ws/alive", name: "正常会话", created: "2026-12-15T10:00:00Z", modified: "2026-12-15T10:00:00Z", messageCount: 2, firstMessage: "hi", streaming: false },
						{ path: "/s/gone.jsonl", cwd: "/ws/gone", name: "历史会话", created: "2026-12-15T09:00:00Z", modified: "2026-12-15T09:00:00Z", messageCount: 2, firstMessage: "hi", streaming: false },
						{ path: "/s/free.jsonl", cwd: "", name: "自由对话", created: "2026-12-15T08:00:00Z", modified: "2026-12-15T08:00:00Z", messageCount: 2, firstMessage: "hi", streaming: false },
					]}
					addedWorkspaces={["/ws/alive", "/ws/gone"]}
					missingWorkspaces={["/ws/gone"]}
					currentPath={null}
					groupBy="workspace"
					orderBy="updated"
					setGroupBy={noop}
					setOrderBy={noop}
					collapsed={false}
					onToggleCollapse={noop}
					onOpen={noop}
					onNew={noop}
					onNewInWorkspace={noop}
					onRename={asyncNoop}
					onOpenSettings={noop}
					onAddWorkspace={noop}
				/>
			</I18nProvider>,
		);

		const goneBtn = screen.getByRole("button", { name: "gone" });
		const goneRow = goneBtn.closest("[data-workspace-missing]") as HTMLElement | null;
		expect(goneRow).not.toBeNull();
		expect(goneBtn.style.opacity).toBe("0.42");
		expect(goneBtn.getAttribute("title")).toContain("本地目录已不存在");
		// Missing workspace keeps workspace-actions menu (`···`) but hides the `+` new-session button
		expect(goneRow!.querySelector('[aria-label="workspace-actions"]')).not.toBeNull();
		expect(goneRow!.querySelector('[title="在此工作区新会话"]')).toBeNull();

		const aliveBtn = screen.getByRole("button", { name: "alive" });
		const aliveRow = aliveBtn.parentElement as HTMLElement;
		expect(aliveRow.getAttribute("data-workspace-missing")).toBeNull();
		expect(aliveBtn.style.opacity).toBe("");
		expect(aliveRow.querySelector('[title="在此工作区新会话"]')).not.toBeNull();

		const ungroupedBtn = screen.getByRole("button", { name: "未分组" });
		expect(ungroupedBtn.parentElement?.getAttribute("data-workspace-missing")).toBeNull();
		expect(ungroupedBtn.style.opacity).toBe("");
	});
});
