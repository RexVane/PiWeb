// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { FileViewer } from "@/components/FileViewer";
import type { GrowthApi } from "@/hooks/useGrowth";
import type { ViewerState, ViewerTab } from "@/hooks/useFileViewer";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const body = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, data }) });

function growth(): GrowthApi {
	return {
		tree: { path: "", name: "", kind: "dir", children: [], counts: { added: 0, modified: 0, deleted: 0, renamed: 0, pending: 0 } },
		expanded: new Set(), fresh: new Set(), filePaths: [], changes: [], rounds: [], selected: null, range: null,
		loading: false, available: true, error: null, scope: "round",
		revealPath: vi.fn(), toggleDir: vi.fn(), expandAll: vi.fn(), collapseAll: vi.fn(), expandLazy: vi.fn(async () => {}),
		selectLatest: vi.fn(), select: vi.fn(), prev: vi.fn(), next: vi.fn(), setScope: vi.fn(), refresh: vi.fn(async () => {}), recordNow: vi.fn(async () => null),
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function Harness({
	initialTabs,
	initialActive,
	...extra
}: {
	initialTabs: ViewerTab[];
	initialActive: string;
	onOpen?: (path: string, opts?: unknown) => void;
	onOpenContent?: (...args: unknown[]) => void;
	onGitMutated?: () => void;
	onTemplateSaved?: () => void;
}) {
	const [state, setState] = useState<ViewerState>({ open: true, tabs: initialTabs, active: initialActive });
	return (
		<FileViewer
			cwd="/ws"
			growth={growth()}
			state={state}
			onClose={vi.fn()}
			onSelectTab={(path) => setState((s) => ({ ...s, active: path }))}
			onCloseTab={vi.fn()}
			onOpen={extra.onOpen ?? vi.fn()}
			onOpenContent={extra.onOpenContent}
			onGitMutated={extra.onGitMutated}
			onTemplateSaved={extra.onTemplateSaved}
		/>
	);
}

const PATCH = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n";

describe("FileViewer regressions: template edit button readiness & async tab hijack", () => {
	it("does not show the template edit button before content is loaded", async () => {
		let resolveRead!: (value: unknown) => void;
		const readGate = new Promise((resolve) => { resolveRead = resolve; });
		vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/prompts" && init?.method === "POST") {
				await readGate;
				return body({ content: "template body" });
			}
			return body({});
		}));
		render(
			<Harness
				initialTabs={[{ path: "review.md", sourcePath: "review.md", sourceCwd: "/ws", editableTemplate: true, lazy: true }]}
				initialActive="review.md"
			/>,
		);
		// 加载未完成前绝不能露出「编辑」按钮
		expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
		await act(async () => { resolveRead(undefined); });
		expect(await screen.findByRole("button", { name: "编辑" })).toBeTruthy();
	});

	it("mutateActiveGitFile refreshes without onOpen hijack when the user switched tabs during staging", async () => {
		const postGate = deferred<unknown>();
		const onOpen = vi.fn();
		const onGitMutated = vi.fn();
		vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/git" && init?.method === "POST") return postGate.promise;
			if (url.startsWith("/api/git")) return body({ patch: PATCH, binary: false, truncated: false });
			return body({ content: "plain text", binary: false, truncated: false });
		}));

		render(
			<Harness
				initialTabs={[
					{ path: "a.ts", git: { mode: "worktree" } },
					{ path: "b.ts", git: { mode: "worktree" } },
				]}
				initialActive="a.ts"
				onOpen={onOpen}
				onGitMutated={onGitMutated}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: "+ 暂存" }));
		// 在 POST 未完成时切到 b.ts
		fireEvent.click(screen.getByTitle("b.ts"));

		await act(async () => {
			postGate.resolve(body({ info: { files: [{ path: "a.ts", kind: "modified" }] } }));
			await postGate.promise;
		});
		await waitFor(() => expect(onGitMutated).toHaveBeenCalledTimes(1));
		// 切走后不得调用 onOpen 把当前页签强行改回 a.ts 的 staged 视图
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("mutateActiveGitFile does not write linkError into another tab after switching", async () => {
		const postGate = deferred<unknown>();
		const onGitMutated = vi.fn();
		vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/git" && init?.method === "POST") return postGate.promise;
			if (url.startsWith("/api/git")) return body({ patch: PATCH, binary: false, truncated: false });
			return body({ content: "plain text", binary: false, truncated: false });
		}));

		const { container } = render(
			<Harness
				initialTabs={[
					{ path: "a.ts", git: { mode: "worktree" } },
					{ path: "b.txt", lazy: true },
				]}
				initialActive="a.ts"
				onGitMutated={onGitMutated}
			/>,
		);
		fireEvent.click(await screen.findByRole("button", { name: "+ 暂存" }));
		fireEvent.click(screen.getByTitle("b.txt"));
		await waitFor(() => expect(container.querySelector('pre:not([aria-hidden])')?.textContent).toBe("plain text"));

		await act(async () => {
			postGate.resolve({ ok: false, status: 400, json: async () => ({ success: false, error: "STALE_STAGE_ERROR" }) });
			await postGate.promise;
		});
		expect(container.textContent).not.toContain("STALE_STAGE_ERROR");
	});

	it("toggleGitHunk does not reopen the original file as untracked after switching tabs", async () => {
		const postGate = deferred<unknown>();
		const onOpen = vi.fn();
		const onGitMutated = vi.fn();
		vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/git" && init?.method === "POST") return postGate.promise;
			if (url.startsWith("/api/git")) return body({ patch: PATCH, binary: false, truncated: false });
			return body({ content: "other file", binary: false, truncated: false });
		}));

		render(
			<Harness
				initialTabs={[
					{ path: "a.ts", git: { mode: "staged" } },
					{ path: "b.txt", lazy: true },
				]}
				initialActive="a.ts"
				onOpen={onOpen}
				onGitMutated={onGitMutated}
			/>,
		);
		fireEvent.click(await screen.findByRole("button", { name: "取消暂存此块 #1" }));
		fireEvent.click(screen.getByTitle("b.txt"));

		await act(async () => {
			postGate.resolve(body({ info: { files: [{ path: "a.ts", kind: "untracked" }] } }));
			await postGate.promise;
		});
		await waitFor(() => expect(onGitMutated).toHaveBeenCalledTimes(1));
		expect(onOpen).not.toHaveBeenCalled();
	});

	it("saveTemplateEdit notifies onTemplateSaved without reopening or closing edit state of a different active tab", async () => {
		const postGate = deferred<unknown>();
		const onOpenContent = vi.fn();
		const onTemplateSaved = vi.fn();
		vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
			if (url === "/api/prompt-templates" && init?.method === "POST") return postGate.promise;
			return body({});
		}));

		render(
			<Harness
				initialTabs={[
					{ path: "t1.md", staticContent: "v1 body", sourcePath: "t1.md", editableTemplate: true, lazy: true },
					{ path: "t2.md", staticContent: "second doc body", lazy: true },
				]}
				initialActive="t1.md"
				onOpenContent={onOpenContent}
				onTemplateSaved={onTemplateSaved}
			/>,
		);

		fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
		fireEvent.change(screen.getByLabelText("完整 Markdown（含可选 YAML frontmatter）"), { target: { value: "v2 body" } });
		fireEvent.click(screen.getByRole("button", { name: "保存" }));
		// 保存请求未返回前切到 t2.md
		fireEvent.click(screen.getByTitle("t2.md"));
		await screen.findByText("second doc body");

		await act(async () => {
			postGate.resolve(body({ changed: true }));
			await postGate.promise;
		});
		await waitFor(() => expect(onTemplateSaved).toHaveBeenCalledTimes(1));
		expect(onOpenContent).not.toHaveBeenCalled();
		// 当前页签仍是 t2.md 的普通预览，没有强行弹出编辑器
		expect(screen.queryByLabelText("完整 Markdown（含可选 YAML frontmatter）")).toBeNull();
		expect(screen.getByText("second doc body")).toBeTruthy();
	});
});
