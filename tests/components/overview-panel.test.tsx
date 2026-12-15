// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OverviewPanel } from "@/components/OverviewPanel";
import { I18nProvider } from "@/i18n";
import { resetTerminalClientState } from "@/lib/terminal-client";
import type { WebMessage } from "@/lib/types";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => { resolve = res; });
	return { promise, resolve };
}

function sectionIdsInDom(): string[] {
	return [...document.querySelectorAll<HTMLElement>("[data-overview-section]")].map((el) => el.dataset.overviewSection!);
}

describe("OverviewPanel", () => {
	beforeEach(() => {
		localStorage.clear();
		resetTerminalClientState();
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("branches=1")) {
					return {
						ok: true,
						json: async () => ({
							success: true,
							data: {
								available: true,
								isRepo: true,
								root: "/repo/demo",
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
				return {
					ok: true,
					json: async () => ({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: "/repo/demo",
							branch: "main",
							ahead: 2,
							behind: 1,
							detached: false,
							files: [],
						},
					}),
				};
			}),
		);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.unstubAllGlobals();
	});

	it("renders environment without model, branch or upstream, and omits any progress or context section", async () => {
		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		expect(sectionIdsInDom()).toEqual(["environment", "outputs"]);
		expect(screen.getByTestId("overview-env-host").textContent).toContain("本机");
		expect(screen.getByTestId("overview-env-workspace").textContent).toContain("Demo");
		expect(screen.getByTestId("overview-workspace-path").textContent).toBe("/repo/demo");
		expect(screen.queryByTestId("overview-env-model")).toBeNull();
		expect(screen.queryByTestId("overview-thinking-badge")).toBeNull();
		expect(screen.queryByTestId("overview-env-branch")).toBeNull();
		expect(screen.queryByTestId("overview-env-upstream")).toBeNull();
		expect(screen.queryByTestId("overview-section-progress")).toBeNull();
		expect(screen.queryByTestId("overview-progress-idle")).toBeNull();
		expect(screen.getByTestId("overview-outputs-empty").textContent).toContain("暂无文件改动或产出");

		// Explicitly ensure no Context or Progress section exists
		expect(screen.queryByText("上下文")).toBeNull();
		expect(screen.queryByText("Context")).toBeNull();
		expect(screen.queryByText("进度")).toBeNull();
		expect(screen.queryByText("Progress")).toBeNull();
	});

	it("renders empty workspace placeholder cleanly and hides GitHub identity outside git repo", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({
					success: true,
					data: { available: true, isRepo: false, root: null, branch: null, ahead: 0, behind: 0, detached: false, files: [] },
				}),
			})),
		);

		const { rerender } = render(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="" workspaceName="" hasSession={false} onClose={() => {}} />
			</I18nProvider>,
		);

		expect(screen.getByTestId("overview-env-workspace").textContent).toContain("未选择工作区");
		expect(screen.queryByTestId("overview-env-model")).toBeNull();
		expect(screen.queryByTestId("overview-env-branch")).toBeNull();
		expect(screen.queryByTestId("overview-env-github")).toBeNull();

		rerender(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/plain/dir" workspaceName="Plain" hasSession={false} onClose={() => {}} />
			</I18nProvider>,
		);

		await waitFor(() => expect(screen.queryByTestId("overview-env-github")).toBeNull());
	});

	it("supports collapsing sections, renders compact environment summary when collapsed, and persists across remounts", async () => {
		const view = render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		await waitFor(() => expect(screen.getByTestId("overview-env-host")).toBeTruthy());
		expect(screen.queryByTestId("overview-env-compact")).toBeNull();

		const envToggle = screen.getByTestId("overview-toggle-environment");
		expect(envToggle.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(envToggle);
		expect(envToggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("overview-env-host")).toBeNull();
		expect(screen.getByTestId("overview-env-compact").textContent).toBe("Demo");

		view.unmount();

		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);
		expect(screen.getByTestId("overview-toggle-environment").getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("overview-env-host")).toBeNull();
		await waitFor(() => {
			expect(screen.getByTestId("overview-env-compact").textContent).toBe("Demo");
		});

		// Expanding again hides compact summary and restores full environment section
		fireEvent.click(screen.getByTestId("overview-toggle-environment"));
		expect(screen.queryByTestId("overview-env-compact")).toBeNull();
		expect(screen.getByTestId("overview-env-host")).toBeTruthy();
	});

	it("supports drag-and-drop and keyboard reordering of sections and resets to default order", async () => {
		const view = render(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/repo/demo" workspaceName="Demo" hasSession={true} onClose={() => {}} />
			</I18nProvider>,
		);

		expect(screen.queryByTestId("overview-reset-order")).toBeNull();

		// Drag "environment" onto "outputs"
		const envHeader = screen.getByTestId("overview-section-header-environment");
		const outputsSection = screen.getByTestId("overview-section-outputs");
		fireEvent.dragStart(envHeader);
		fireEvent.dragOver(outputsSection);
		fireEvent.drop(outputsSection);
		fireEvent.dragEnd(envHeader);

		expect(sectionIdsInDom()).toEqual(["outputs", "environment"]);
		expect(screen.getByTestId("overview-reset-order")).toBeTruthy();

		// Remount and confirm persisted order
		view.unmount();
		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/repo/demo" workspaceName="Demo" hasSession={true} onClose={() => {}} />
			</I18nProvider>,
		);
		expect(sectionIdsInDom()).toEqual(["outputs", "environment"]);

		// Keyboard move "environment" up
		fireEvent.keyDown(screen.getByTestId("overview-drag-environment"), { key: "ArrowUp" });
		expect(sectionIdsInDom()).toEqual(["environment", "outputs"]);
		expect(screen.queryByTestId("overview-reset-order")).toBeNull();

		// Move "outputs" up and reset with button
		fireEvent.keyDown(screen.getByTestId("overview-drag-outputs"), { key: "ArrowUp" });
		expect(sectionIdsInDom()).toEqual(["outputs", "environment"]);
		fireEvent.click(screen.getByTestId("overview-reset-order"));
		expect(sectionIdsInDom()).toEqual(["environment", "outputs"]);
		expect(screen.queryByTestId("overview-reset-order")).toBeNull();
	});

	it("lists merged Git + session write/edit outputs, collapses >5 files, and opens FileViewer or Git diff", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("branches=1")) {
					return {
						ok: true,
						json: async () => ({
							success: true,
							data: { available: true, isRepo: true, root: "/repo/demo", current: "main", detached: false, local: [{ name: "main", kind: "local", current: true }], remote: [] },
						}),
					};
				}
				return {
					ok: true,
					json: async () => ({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: "/repo/demo",
							branch: "main",
							ahead: 0,
							behind: 0,
							detached: false,
							files: [
								{ path: "src/a.ts", indexStatus: " ", workStatus: "M", kind: "modified" },
								{ path: "src/b.ts", indexStatus: "A", workStatus: " ", kind: "added" },
								{ path: "src/c.ts", indexStatus: " ", workStatus: "?", kind: "untracked" },
								{ path: "src/d.ts", indexStatus: " ", workStatus: "M", kind: "modified" },
							],
						},
					}),
				};
			}),
		);

		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [
					{ type: "toolCall", id: "w1", name: "write", arguments: { path: "/repo/demo/src/e.ts" } },
					{ type: "toolCall", id: "w2", name: "edit", arguments: { path: "/repo/demo/src/f.ts" } },
				],
			},
		] as unknown as WebMessage[];
		const onOpenGitDiff = vi.fn();
		const onOpenFile = vi.fn();

		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					messages={messages}
					tools={{
						w1: { name: "write", args: { path: "/repo/demo/src/e.ts" }, state: "done", patch: "@@ -0,0 +1,1 @@\n+hi" },
						w2: { name: "edit", args: { path: "/repo/demo/src/f.ts" }, state: "done" },
					}}
					onOpenGitDiff={onOpenGitDiff}
					onOpenFile={onOpenFile}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		await waitFor(() => expect(screen.getAllByTestId("overview-output-item")).toHaveLength(5));
		const moreBtn = screen.getByTestId("overview-outputs-toggle");
		expect(moreBtn.textContent).toContain("还有 1 个文件");
		fireEvent.click(moreBtn);
		expect(screen.getAllByTestId("overview-output-item")).toHaveLength(6);

		const items = screen.getAllByTestId("overview-output-item");
		// Click Git modified file -> opens Git diff in FileViewer
		fireEvent.click(items[0]!);
		expect(onOpenGitDiff).toHaveBeenCalledWith({
			path: "src/a.ts",
			mode: "worktree",
			label: "工作区差异",
		});

		// Click Git staged file -> staged mode
		fireEvent.click(items[1]!);
		expect(onOpenGitDiff).toHaveBeenCalledWith({
			path: "src/b.ts",
			mode: "staged",
			label: "暂存区差异",
		});

		// Click session-only write/edit file -> opens FileViewer directly
		fireEvent.click(items[4]!);
		expect(onOpenFile).toHaveBeenCalledWith("src/f.ts");
	});

	it("ignores stale git responses when cwd changes rapidly and keeps session outputs on git failure", async () => {
		const slow = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
		vi.stubGlobal(
			"fetch",
			vi.fn((input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("cwd=%2Frepo%2Fold")) return slow.promise;
				if (url.includes("branches=1")) {
					return Promise.resolve({ ok: true, json: async () => ({ success: true, data: { available: true, isRepo: false, root: null, current: null, detached: false, local: [], remote: [] } }) });
				}
				return Promise.resolve({ ok: false, json: async () => ({ success: false, error: "git failed" }) });
			}),
		);

		const messages = [
			{
				role: "assistant",
				id: "a1",
				content: [{ type: "toolCall", id: "w1", name: "write", arguments: { path: "/repo/new/out.md" } }],
			},
		] as unknown as WebMessage[];

		const view = render(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/repo/old" workspaceName="Old" hasSession={true} onClose={() => {}} />
			</I18nProvider>,
		);

		view.rerender(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/repo/new" workspaceName="New" hasSession={true} messages={messages} onClose={() => {}} />
			</I18nProvider>,
		);

		await act(async () => {
			slow.resolve({
				ok: true,
				json: async () => ({
					success: true,
					data: {
						available: true,
						isRepo: true,
						root: "/repo/old",
						files: [{ path: "stale-old-file.ts", indexStatus: " ", workStatus: "M", kind: "modified" }],
					},
				}),
			});
		});

		await waitFor(() => expect(screen.getByTestId("overview-outputs-body").textContent).toContain("Git 状态读取失败"));
		expect(screen.queryByText("stale-old-file.ts")).toBeNull();
		expect(screen.getByTestId("overview-outputs-body").textContent).toContain("out.md");
	});

	it("suppresses no-op drag indicator on top half of next section and preserves drag handle focus on keyboard reorder", async () => {
		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/repo/demo" workspaceName="Demo" hasSession={true} onClose={() => {}} />
			</I18nProvider>,
		);

		const envHeader = screen.getByTestId("overview-section-header-environment");
		const outputsSection = screen.getByTestId("overview-section-outputs");
		vi.spyOn(outputsSection, "getBoundingClientRect").mockReturnValue({
			x: 0,
			y: 0,
			top: 0,
			bottom: 100,
			left: 0,
			right: 240,
			width: 240,
			height: 100,
			toJSON: () => ({}),
		});

		const dispatchDrag = (el: HTMLElement, type: "dragOver" | "drop", clientY: number) => {
			const ev = createEvent[type](el);
			Object.defineProperty(ev, "clientY", { value: clientY });
			fireEvent(el, ev);
		};

		fireEvent.dragStart(envHeader);
		// Top half of the immediately following section ("outputs") is a no-op drop for "environment"
		dispatchDrag(outputsSection, "dragOver", 15);
		expect(outputsSection.dataset.dropPosition).toBeUndefined();

		// Bottom half moves "environment" after "outputs"
		dispatchDrag(outputsSection, "dragOver", 85);
		expect(outputsSection.dataset.dropPosition).toBe("after");

		dispatchDrag(outputsSection, "drop", 85);
		fireEvent.dragEnd(envHeader);
		expect(sectionIdsInDom()).toEqual(["outputs", "environment"]);

		const dragHandle = screen.getByTestId("overview-drag-environment");
		dragHandle.focus();
		fireEvent.keyDown(dragHandle, { key: "ArrowUp" });
		expect(sectionIdsInDom()).toEqual(["environment", "outputs"]);
		await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("overview-drag-environment")));
	});

	it("refreshes git status when clicking the overview refresh button without calling branches=1", async () => {
		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel cwd="/repo/demo" workspaceName="Demo" hasSession={true} onClose={() => {}} />
			</I18nProvider>,
		);

		const fetchMock = vi.mocked(fetch);
		await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/api/git?"))).toBe(true));
		const gitCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/git?")).length;
		expect(fetchMock.mock.calls.some(([input]) => String(input).includes("branches=1"))).toBe(false);

		fireEvent.click(screen.getByRole("button", { name: "刷新" }));

		await waitFor(() => {
			const gitCallsAfter = fetchMock.mock.calls.filter(([input]) => String(input).includes("/api/git?")).length;
			expect(gitCallsAfter).toBeGreaterThan(gitCallsBefore);
		});
	});

	it("renders GitHub identity in Environment without model, branch, upstream, or Git drawer button", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/github")) {
					return {
						ok: true,
						json: async () => ({
							success: true,
							data: {
								identity: {
									login: "RexVane",
									name: "Rex Vane",
									avatar: "https://example.com/avatar.png",
									url: "https://github.com/RexVane",
									repo: "RexVane/PiWeb",
								},
							},
						}),
					};
				}
				return {
					ok: true,
					json: async () => ({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: "/repo/demo",
							branch: "main",
							upstream: "origin/main",
							ahead: 0,
							behind: 1,
							detached: false,
							files: [{ path: "src/a.ts", indexStatus: " ", workStatus: "M", kind: "modified" }],
						},
					}),
				};
			}),
		);

		const view = render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		await screen.findByTestId("overview-output-item");
		expect(screen.queryByTestId("overview-open-git")).toBeNull();
		const gh = await screen.findByTestId("overview-env-github");
		expect(gh.textContent).toContain("@RexVane");
		expect(gh.textContent).toContain("RexVane/PiWeb");
		expect(screen.queryByTestId("overview-env-branch")).toBeNull();
		expect(screen.queryByTestId("overview-env-upstream")).toBeNull();
		expect(screen.queryByTestId("overview-env-model")).toBeNull();

		// Omits GitHub row when identity is null
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes("/api/github")) {
					return { ok: true, json: async () => ({ success: true, data: { identity: null } }) };
				}
				return {
					ok: true,
					json: async () => ({
						success: true,
						data: {
							available: true,
							isRepo: true,
							root: "/repo/demo",
							branch: "topic",
							upstream: null,
							ahead: 0,
							behind: 0,
							detached: false,
							files: [],
						},
					}),
				};
			}),
		);

		view.rerender(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					gitRefreshKey={1}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		await waitFor(() => expect(screen.queryByTestId("overview-env-github")).toBeNull());
		expect(screen.queryByTestId("overview-open-git")).toBeNull();
	});

	it("resets expanded output lists when switching sessions in the same workspace and suppresses empty message on git error", async () => {
		const manyMessages = [
			{ role: "user", id: "u1", content: [{ type: "text", text: "go" }] },
			{
				role: "assistant",
				id: "a1",
				content: Array.from({ length: 6 }, (_, i) => ({
					type: "toolCall",
					id: `s${i + 1}`,
					name: "write",
					arguments: { path: `/repo/demo/file-${i + 1}.ts` },
				})),
			},
		] as unknown as WebMessage[];

		const view = render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					sessionKey="/session-1"
					messages={manyMessages}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		fireEvent.click(screen.getByTestId("overview-outputs-toggle"));
		expect(screen.getAllByTestId("overview-output-item")).toHaveLength(6);

		// Switching to another session in the same cwd resets outputs expansion
		view.rerender(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					sessionKey="/session-2"
					messages={manyMessages}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		expect(screen.getAllByTestId("overview-output-item")).toHaveLength(5);

		// When git fails with 0 session outputs, show the error notice without claiming no outputs exist
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: false,
				json: async () => ({ success: false, error: "git failed" }),
			})),
		);
		view.rerender(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					sessionKey="/session-3"
					gitRefreshKey={1}
					messages={[]}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		await waitFor(() => expect(screen.getByTestId("overview-outputs-body").textContent).toContain("Git 状态读取失败"));
		expect(screen.queryByTestId("overview-outputs-empty")).toBeNull();
	});

	it("shows live background terminal tasks in Overview progress, jumps to tab, and stops process on demand", async () => {
		const onOpenTerminal = vi.fn();
		const deleteCalls: string[] = [];
		let terminals = [
			{
				id: "term-bg-1",
				sessionPath: "/session-bg",
				title: "zsh",
				shell: { path: "/bin/zsh", name: "zsh", args: ["-l", "-i"] },
				cwd: "/repo/demo",
				cols: 80,
				rows: 24,
				state: "running" as const,
				exitCode: null,
				pid: 4242,
				processName: "codex",
				startedAt: 1000,
			},
		];

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				if (url.startsWith("/api/terminal?") && method === "GET") {
					return {
						ok: true,
						json: async () => ({
							success: true,
							data: {
								support: { available: true },
								environment: { cwd: "/repo/demo", maxCols: 500, maxRows: 200, maxInputBytes: 65536, scrollback: 1000 },
								shells: [],
								defaultShell: null,
								terminals,
								cleanup: [],
							},
						}),
					};
				}
				const del = url.match(/\/api\/terminal\/([^/]+)$/);
				if (del && method === "DELETE") {
					deleteCalls.push(del[1]!);
					terminals = terminals.filter((t) => t.id !== del[1]);
					return { ok: true, json: async () => ({ success: true, data: { closed: true } }) };
				}
				if (url.includes("branches=1")) {
					return {
						ok: true,
						json: async () => ({
							success: true,
							data: { available: true, isRepo: true, root: "/repo/demo", current: "main", detached: false, local: [{ name: "main", kind: "local", current: true }], remote: [] },
						}),
					};
				}
				return {
					ok: true,
					json: async () => ({ success: true, data: { available: true, isRepo: true, root: "/repo/demo", branch: "main", files: [] } }),
				};
			}),
		);

		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/repo/demo"
					workspaceName="Demo"
					hasSession={true}
					sessionKey="/session-bg"
					onOpenTerminal={onOpenTerminal}
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		const bgBlock = await screen.findByTestId("overview-bg-tasks");
		expect(bgBlock.textContent).toContain("后台任务");
		expect(bgBlock.textContent).toContain("1 个进行中");
		const taskRow = screen.getByTestId("overview-bg-task");
		expect(taskRow.textContent).toContain("codex");
		expect(taskRow.textContent).toContain("zsh · PID 4242");

		fireEvent.click(taskRow.querySelector("button")!);
		expect(onOpenTerminal).toHaveBeenCalledWith("term-bg-1");

		// 运行中的后台任务采用两击二次确认停止，防误杀
		const stopBtn = screen.getByTestId("overview-bg-stop-term-bg-1");
		fireEvent.click(stopBtn);
		expect(deleteCalls).toEqual([]);
		expect(stopBtn.getAttribute("data-stop-state")).toBe("armed");
		expect(stopBtn.textContent).toBe("停止");

		fireEvent.click(stopBtn);
		await waitFor(() => expect(deleteCalls).toEqual(["term-bg-1"]));
		await waitFor(() => expect(screen.queryByTestId("overview-bg-tasks")).toBeNull());
	});

	it("shows stopping and error states without dropping the terminal row when DELETE fails", async () => {
		let resolveDelete!: (res: Response) => void;
		const deletePromise = new Promise<Response>((resolve) => {
			resolveDelete = resolve;
		});
		const terminalInfo = {
			id: "term-bg-fail",
			sessionPath: "/session-bg-fail",
			cwd: "/workspace/bg",
			title: "long-job",
			shell: { name: "zsh", path: "/bin/zsh", family: "posix" as const },
			pid: 5151,
			cols: 80,
			rows: 24,
			state: "running" as const,
			lifecycle: "alive" as const,
			exitCode: null,
			startedAt: Date.now() - 5000,
			lastActivity: Date.now(),
			attachments: 1,
			controllerId: null,
			processName: "long-job",
		};
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/terminal/term-bg-fail") && init?.method === "DELETE") {
				return deletePromise;
			}
			if (url.startsWith("/api/terminal")) {
				return new Response(JSON.stringify({
					success: true,
					data: {
						support: { available: true, platform: "darwin", reason: null },
						environment: { platform: "darwin", hostLabel: "macOS", shellFamily: "posix" },
						shells: [],
						defaultShell: null,
						terminals: [terminalInfo],
						cleanup: [],
					},
				}), { status: 200, headers: { "Content-Type": "application/json" } });
			}
			if (url.startsWith("/api/git/status")) {
				return new Response(JSON.stringify({
					success: true,
					data: { available: true, isRepo: true, root: "/workspace/bg", branch: "main", files: [] },
				}), { status: 200, headers: { "Content-Type": "application/json" } });
			}
			return new Response(JSON.stringify({
				success: true,
				data: { available: false, isRepo: false, root: null, current: null, detached: false, local: [], remote: [] },
			}), { status: 200, headers: { "Content-Type": "application/json" } });
		}));

		render(
			<I18nProvider initialLang="zh">
				<OverviewPanel
					cwd="/workspace/bg"
					workspaceName="BG"
					hasSession={true}
					sessionKey="/session-bg-fail"
					onClose={() => {}}
				/>
			</I18nProvider>,
		);

		const stopBtn = await screen.findByTestId("overview-bg-stop-term-bg-fail");
		// Two-click arm -> stop
		fireEvent.click(stopBtn);
		expect(stopBtn.getAttribute("data-stop-state")).toBe("armed");
		fireEvent.click(stopBtn);

		const stoppingNote = await screen.findByTestId("overview-bg-stopping-term-bg-fail");
		expect(stoppingNote.textContent).toBe("正在停止");
		// Row stays mounted while stop is in flight
		expect(screen.getByTestId("overview-bg-task")).toBeTruthy();

		resolveDelete(new Response(JSON.stringify({ success: false, error: "permission denied" }), {
			status: 500,
			headers: { "Content-Type": "application/json" },
		}));

		const failedNote = await screen.findByTestId("overview-bg-stop-failed-term-bg-fail");
		expect(failedNote.textContent).toBe("无法停止");
		// Row remains visible because termination failed
		expect(screen.getByTestId("overview-bg-task")).toBeTruthy();
	});
});
