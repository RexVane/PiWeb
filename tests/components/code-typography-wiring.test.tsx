// @vitest-environment jsdom
/**
 * 代码排版设置端到端接线回归：
 * - DiffView：订阅 codeSize / codeLigatures，行高随字号缩放（默认 12px→18px，18px→27px），绑定 --piweb-font-code 与 --piweb-code-ligatures；
 * - FullDiff：行内/并排视图外层绑定 --piweb-font-code / --piweb-code-ligatures，非默认字号或缩放时同步更新 --pw-fdiff-row-h 与折叠字号；
 * - FileViewer CodeBlock：订阅 codeSize 并与缩放叠加（12px→20px，18px→30px），绑定字体与连字令牌；
 * - ChatInput：主输入 textarea 与 MirrorOverlay 镜像层共同绑定 --piweb-font-prose。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatInput } from "@/components/ChatInput";
import { DiffView, type DiffLine } from "@/components/DiffView";
import { FileViewer } from "@/components/FileViewer";
import { FullDiff } from "@/components/FullDiff";
import type { GrowthApi } from "@/hooks/useGrowth";
import { saveTypographyPrefs } from "@/lib/theme";

const SAMPLE_LINES: DiffLine[] = [
	{ kind: "ctx", old: 1, new: 1, text: "const a = 1;" },
	{ kind: "del", old: 2, text: "const b = a !== 0;" },
	{ kind: "add", new: 2, text: "const b = a >= 0;" },
	{ kind: "ctx", old: 3, new: 3, text: "return b;" },
];

const FOLD_LINES: DiffLine[] = [
	{ kind: "del", old: 1, text: "oldHead();" },
	{ kind: "add", new: 1, text: "newHead();" },
	...Array.from({ length: 12 }, (_, i) => ({
		kind: "ctx" as const,
		old: i + 2,
		new: i + 2,
		text: `ctx_${i}`,
	})),
	{ kind: "add", new: 14, text: "tail();" },
];

function stubGrowth(): GrowthApi {
	return {
		tree: {
			path: "",
			name: "",
			kind: "dir",
			children: [{ path: "app.ts", name: "app.ts", kind: "file" }],
			counts: { added: 0, modified: 0, deleted: 0, renamed: 0, pending: 0 },
		},
		expanded: new Set(),
		fresh: new Set(),
		filePaths: ["app.ts"],
		changes: [],
		rounds: [],
		selected: null,
		range: null,
		loading: false,
		available: true,
		error: null,
		scope: "round",
		revealPath: vi.fn(),
		toggleDir: vi.fn(),
		expandAll: vi.fn(),
		collapseAll: vi.fn(),
		expandLazy: vi.fn(async () => {}),
		selectLatest: vi.fn(),
		select: vi.fn(),
		prev: vi.fn(),
		next: vi.fn(),
		setScope: vi.fn(),
		refresh: vi.fn(async () => {}),
		recordNow: vi.fn(async () => null),
	};
}

beforeEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute("style");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
	document.documentElement.removeAttribute("style");
});

describe("DiffView code typography wiring", () => {
	it("uses code font/ligature CSS vars with 12px/18px defaults and updates live via event and storage", () => {
		const view = render(<DiffView lines={SAMPLE_LINES} language="typescript" />);
		const pre = screen.getByTestId("diff-viewport");
		const rows = () => Array.from(view.container.querySelectorAll<HTMLElement>(".pw-diff-row"));

		expect(pre.style.fontFamily).toBe("var(--piweb-font-code, var(--font-mono))");
		expect(pre.style.fontSize).toBe("12px");
		expect(pre.style.lineHeight).toBe("18px");
		expect(pre.style.fontVariantLigatures).toBe("var(--piweb-code-ligatures, none)");
		expect(rows()[0]?.style.height).toBe("18px");
		expect(rows()[1]?.style.top).toBe("18px");

		act(() => {
			saveTypographyPrefs({ codeFont: "JetBrains Mono", codeSize: 18, codeLigatures: true });
		});

		expect(document.documentElement.style.getPropertyValue("--piweb-font-code")).toContain('"JetBrains Mono"');
		expect(document.documentElement.style.getPropertyValue("--piweb-code-ligatures")).toBe("normal");
		expect(pre.style.fontSize).toBe("18px");
		expect(pre.style.lineHeight).toBe("27px");
		expect(rows()[0]?.style.height).toBe("27px");
		expect(rows()[1]?.style.top).toBe("27px");

		// Unrelated storage key should be ignored
		act(() => {
			localStorage.setItem("piweb.unrelated", "1");
			window.dispatchEvent(new StorageEvent("storage", { key: "piweb.unrelated" }));
		});
		expect(pre.style.fontSize).toBe("18px");

		// Cross-tab storage sync for piweb.typography
		act(() => {
			localStorage.setItem("piweb.typography", JSON.stringify({ codeSize: 16, codeLigatures: false }));
			window.dispatchEvent(new StorageEvent("storage", { key: "piweb.typography" }));
		});
		expect(pre.style.fontSize).toBe("16px");
		expect(pre.style.lineHeight).toBe("24px");
		expect(rows()[1]?.style.top).toBe("24px");

		// Storage clear (key === null) resets back to default 12px / 18px
		act(() => {
			localStorage.clear();
			window.dispatchEvent(new StorageEvent("storage", { key: null }));
		});
		expect(pre.style.fontSize).toBe("12px");
		expect(pre.style.lineHeight).toBe("18px");
	});
});

describe("FullDiff code typography wiring", () => {
	it("preserves default scale=1/codeSize=12 layout while binding font tokens and expanding row height for larger codeSize", () => {
		const view = render(<FullDiff lines={FOLD_LINES} language="typescript" folded layout="inline" />);
		const inlineRoot = view.container.querySelector('.pw-fdiff[data-layout="inline"]') as HTMLElement;

		expect(inlineRoot.style.fontFamily).toBe("var(--piweb-font-code, var(--font-mono))");
		expect(inlineRoot.style.fontVariantLigatures).toBe("var(--piweb-code-ligatures, none)");
		expect(inlineRoot.style.fontSize).toBe("");
		expect(inlineRoot.style.getPropertyValue("--pw-fdiff-row-h")).toBe("");
		expect(inlineRoot.querySelectorAll<HTMLElement>(".pw-fdiff-row")[1]?.style.top).toBe("20px");

		act(() => {
			saveTypographyPrefs({ codeSize: 18, codeLigatures: true });
		});

		expect(inlineRoot.style.fontSize).toBe("18px");
		expect(inlineRoot.style.lineHeight).toBe("30px");
		expect(inlineRoot.style.getPropertyValue("--pw-fdiff-row-h")).toBe("30px");
		expect(inlineRoot.style.getPropertyValue("--pw-fdiff-fold-font")).toBe("17px");
		expect(inlineRoot.querySelectorAll<HTMLElement>(".pw-fdiff-row")[1]?.style.top).toBe("30px");

		// Split layout + zoom scale compose cleanly with codeSize
		view.rerender(<FullDiff lines={FOLD_LINES} language="typescript" folded layout="split" scale={1.2} />);
		const splitRoot = screen.getByTestId("split-diff");
		expect(splitRoot.style.fontFamily).toBe("var(--piweb-font-code, var(--font-mono))");
		expect(splitRoot.style.fontVariantLigatures).toBe("var(--piweb-code-ligatures, none)");
		expect(splitRoot.style.fontSize).toBe("21.6px");
		expect(splitRoot.style.lineHeight).toBe("36px");
		expect(splitRoot.style.getPropertyValue("--pw-fdiff-row-h")).toBe("36px");
		expect(splitRoot.style.getPropertyValue("--pw-fdiff-fold-font")).toBe("20.4px");
		expect(splitRoot.querySelectorAll<HTMLElement>(".pw-sdiff-left .pw-fdiff-row")[1]?.style.top).toBe("36px");

		// Cross-tab storage event returns to default 12px when cleared
		act(() => {
			localStorage.clear();
			window.dispatchEvent(new StorageEvent("storage", { key: null }));
		});
		expect(splitRoot.style.fontSize).toBe("14.4px");
		expect(splitRoot.style.getPropertyValue("--pw-fdiff-row-h")).toBe("24px");
	});
});

describe("FileViewer CodeBlock code typography wiring", () => {
	it("subscribes to codeSize and combines with FileViewer zoom", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ success: true, data: { content: "const x = 1 !== 2;\nconst y = 3;", binary: false, truncated: false } }),
		})));
		render(
			<FileViewer
				growth={stubGrowth()}
				cwd="/ws-code-typography"
				state={{ open: true, tabs: [{ path: "app.ts", lazy: true }], active: "app.ts" }}
				onClose={vi.fn()}
				onSelectTab={vi.fn()}
				onCloseTab={vi.fn()}
				onOpen={vi.fn()}
			/>,
		);

		const codeContainer = await screen.findByTestId("viewer-code");
		expect(codeContainer.style.fontFamily).toBe("var(--piweb-font-code, var(--font-mono))");
		expect(codeContainer.style.fontVariantLigatures).toBe("var(--piweb-code-ligatures, none)");
		expect(codeContainer.style.fontSize).toBe("12px");
		expect(codeContainer.style.lineHeight).toBe("20px");

		act(() => {
			saveTypographyPrefs({ codeSize: 18, codeLigatures: true });
		});
		await waitFor(() => {
			const current = screen.getByTestId("viewer-code");
			expect(current.style.fontSize).toBe("18px");
			expect(current.style.lineHeight).toBe("30px");
		});

		// Combine codeSize=18 with 110% viewer zoom
		fireEvent.click(screen.getByTestId("viewer-zoom-in"));
		await waitFor(() => {
			const current = screen.getByTestId("viewer-code");
			expect(current.style.fontSize).toBe("19.8px");
			expect(current.style.lineHeight).toBe("33px");
		});

		// Cross-tab storage update
		act(() => {
			localStorage.setItem("piweb.typography", JSON.stringify({ codeSize: 16 }));
			window.dispatchEvent(new StorageEvent("storage", { key: "piweb.typography" }));
		});
		await waitFor(() => {
			const current = screen.getByTestId("viewer-code");
			expect(current.style.fontSize).toBe("17.6px");
			expect(current.style.lineHeight).toBe("29px");
		});
	});
});

describe("ChatInput prose font wiring", () => {
	it("binds both main textarea and MirrorOverlay to --piweb-font-prose", () => {
		render(
			<ChatInput
				isStreaming={false}
				model={{ provider: "test", id: "test-model", name: "Test Model" }}
				contextPercent={null}
				contextTokens={null}
				contextWindow={null}
				thinkingLevels={[]}
				models={[]}
				providerNames={{}}
				authByProvider={{}}
				queue={{ steering: [], followUp: [] }}
				initialDraft={{ text: "查看 https://example.com/docs 里的说明", images: [], uploads: [], references: [] }}
				onSend={vi.fn(async () => ({ success: true }))}
				onSteer={vi.fn(async () => ({ success: true }))}
				onAbort={vi.fn()}
				onSelectModel={vi.fn()}
				onSelectLevel={vi.fn()}
			/>,
		);

		const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
		const mirror = screen.getByTestId("composer-mirror");
		expect(textarea.style.fontFamily).toBe("var(--piweb-font-prose, var(--piweb-font-ui))");
		expect(mirror.style.fontFamily).toBe("var(--piweb-font-prose, var(--piweb-font-ui))");
		expect(textarea.style.fontSize).toBe("var(--piweb-chat-font-size, var(--dsh-content-font-size))");
		expect(mirror.style.fontSize).toBe(textarea.style.fontSize);
	});
});
