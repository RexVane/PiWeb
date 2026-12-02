// @vitest-environment jsdom
import { useEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FileViewer } from "@/components/FileViewer";
import { useFileViewer } from "@/hooks/useFileViewer";
import type { GrowthApi } from "@/hooks/useGrowth";
import { TRANSLATIONS } from "@/i18n";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
});

const emptyGrowth = {
	rounds: [],
	range: null,
	selected: null,
	changes: [],
	filePaths: [],
	tree: { path: "", name: "", kind: "dir", children: [] },
} as unknown as GrowthApi;

function Harness({ cwd, initialPath }: { cwd: string; initialPath: string }) {
	const viewer = useFileViewer({ cwd, sessionPath: `${cwd}/session` });
	const openRef = useRef(viewer.open);
	openRef.current = viewer.open;
	useEffect(() => {
		openRef.current(initialPath);
	}, [initialPath]);
	return (
		<FileViewer
			state={viewer.state}
			growth={emptyGrowth}
			cwd={cwd}
			onClose={viewer.close}
			onSelectTab={viewer.select}
			onCloseTab={viewer.closeTab}
			onOpen={viewer.open}
			onReplaceTab={viewer.replaceTab}
		/>
	);
}

describe("FileViewer 裸文件名自动解析", () => {
	it("唯一同名匹配时直接无感打开真实路径并原位替换页签", async () => {
		const cwd = "/ws-bare-unique";
		const files: Record<string, string> = {
			"docs/resources.md": "# Pi 资源说明\n\n真实文档内容",
		};
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://piweb.local");
			if (url.searchParams.get("index") === "1") {
				return { ok: true, status: 200, json: async () => ({ success: true, data: { files: Object.keys(files), source: "git", truncated: false } }) };
			}
			const path = url.searchParams.get("path") ?? "";
			if (path in files) {
				return { ok: true, status: 200, json: async () => ({ success: true, data: { content: files[path], binary: false, truncated: false } }) };
			}
			return { ok: false, status: 404, json: async () => ({ success: false, errorCode: "NOT_FOUND", error: "file not found" }) };
		}));

		render(<Harness cwd={cwd} initialPath="resources.md" />);

		await waitFor(() => expect(screen.getByText(/真实文档内容/)).toBeTruthy());
		expect(screen.queryByText(TRANSLATIONS.zh.viewerMissing)).toBeNull();
		// 页签已被原位替换为 docs/resources.md，没有残留坏页签
		const dialog = screen.getByTestId("file-viewer");
		expect(dialog.textContent).toContain("docs");
		expect(dialog.textContent).toContain("resources.md");
	});

	it("多个同名文件时自动弹出候选列表，点击后原位替换并打开", async () => {
		const cwd = "/ws-bare-multi";
		const files: Record<string, string> = {
			"src/app/api/files/route.ts": "export const ROUTE = 'files';",
			"src/app/api/git/route.ts": "export const ROUTE = 'git';",
			"tests/api/model-route-errors.test.ts": "export const OTHER = 1;",
		};
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://piweb.local");
			if (url.searchParams.get("index") === "1") {
				return { ok: true, status: 200, json: async () => ({ success: true, data: { files: Object.keys(files), source: "git", truncated: false } }) };
			}
			const path = url.searchParams.get("path") ?? "";
			if (path in files) {
				return { ok: true, status: 200, json: async () => ({ success: true, data: { content: files[path], binary: false, truncated: false } }) };
			}
			return { ok: false, status: 404, json: async () => ({ success: false, errorCode: "NOT_FOUND", error: "file not found" }) };
		}));

		render(<Harness cwd={cwd} initialPath="route.ts" />);

		// 自动弹出快速打开候选框，且精确同名排在最前面
		const quickDialog = await screen.findByRole("dialog", { name: TRANSLATIONS.zh.viewerQuickOpen });
		await waitFor(() => {
			const items = within(quickDialog).getAllByRole("button");
			expect(items.length).toBeGreaterThanOrEqual(2);
			expect(items[0].textContent).toContain("src/app/api/git/route.ts");
			expect(items[1].textContent).toContain("src/app/api/files/route.ts");
		});

		fireEvent.click(within(quickDialog).getByRole("button", { name: /src\/app\/api\/files\/route\.ts/ }));

		await waitFor(() => expect(screen.getByTestId("file-viewer").textContent).toContain("ROUTE = 'files'"));
		expect(screen.queryByRole("dialog", { name: TRANSLATIONS.zh.viewerQuickOpen })).toBeNull();
		expect(screen.queryByText(TRANSLATIONS.zh.viewerMissing)).toBeNull();
	});

	it("索引里没有同名文件时仍正常显示不存在，不自动弹窗", async () => {
		const cwd = "/ws-bare-none";
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://piweb.local");
			if (url.searchParams.get("index") === "1") {
				return { ok: true, status: 200, json: async () => ({ success: true, data: { files: ["docs/resources.md"], source: "git", truncated: false } }) };
			}
			return { ok: false, status: 404, json: async () => ({ success: false, errorCode: "NOT_FOUND", error: "file not found" }) };
		}));

		render(<Harness cwd={cwd} initialPath="totally-missing.ts" />);

		expect((await screen.findAllByText(TRANSLATIONS.zh.viewerMissing)).length).toBeGreaterThan(0);
		expect(screen.queryByRole("dialog", { name: TRANSLATIONS.zh.viewerQuickOpen })).toBeNull();
		expect(screen.queryByTestId("viewer-bare-matches")).toBeNull();
	});
});
