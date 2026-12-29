// @vitest-environment jsdom
/**
 * 上下文检查器交互与状态回归（补足 context-meter.test.tsx / session.test.tsx 未覆盖的能力）：
 * - 提示词缓存三种展示口径（命中 / 0% 命中 / 上游未上报 / 暂无统计）与服务端实测用量优先；
 * - 剩余空间块、图例、悬停提示、Auto-Compact Buffer、可承载请求估算与压缩后估算提示；
 * - 图/华夫格偏好持久化、华夫格格子点击进详情、切换布局清理悬停浮层；
 * - initialCategory 预选分组、分组过滤与「显示其余 N 项」在详情往返/Esc 后的保留；
 * - 聚合工具结果块悬停子项摘要（最多 5 项 + 剩余计数）与点入全量条目；
 * - 详情长文本分段展开、复制全文与反馈不干扰展开态、50 条步进分页；
 * - 切换 sessionId 丢弃迟到旧响应、接口失败回退本地投影 + 手动刷新恢复；
 * - 非空冷会话顶部统计提示的异常恢复，以及遮罩/内部点击与 open 开关语义。
 *
 * 断言以 role / aria-* / 现有 data-testid / i18n 模板为主；夹具全内存构造，fetch 全部拦截，不访问外部网络。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ContextInspectorModal } from "@/components/ContextInspectorModal";
import { TRANSLATIONS } from "@/i18n";
import type {
	ContextCategoryKey,
	ContextInspectItem,
	ContextMessageLike,
	EffectiveContextResponse,
	EffectiveContextUsage,
} from "@/lib/effective-context";

const t = TRANSLATIONS.zh;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
});

function jsonResponse(body: unknown, status = 200) {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
	};
}

function contextOk(data: EffectiveContextResponse) {
	return jsonResponse({ success: true, data });
}

function emptyCategories(): Record<ContextCategoryKey, ContextInspectItem[]> {
	return {
		system: [],
		builtin: [],
		custom: [],
		memory: [],
		skills: [],
		user: [],
		text: [],
		thinking: [],
		call: [],
		output: [],
		compacted: [],
	};
}

function item(partial: Partial<ContextInspectItem> & Pick<ContextInspectItem, "id" | "category" | "content">): ContextInspectItem {
	return {
		title: "",
		chars: partial.content.length,
		...partial,
	};
}

function serverData(
	partialCategories: Partial<Record<ContextCategoryKey, ContextInspectItem[]>>,
	options: { cold?: boolean; usage?: EffectiveContextUsage } = {},
): EffectiveContextResponse {
	const categories = { ...emptyCategories(), ...partialCategories };
	const totals = { ...emptyCategories() } as unknown as Record<ContextCategoryKey, number>;
	for (const key of Object.keys(categories) as ContextCategoryKey[]) {
		totals[key] = categories[key].reduce((sum, entry) => sum + entry.chars, 0);
	}
	return {
		cold: options.cold ?? false,
		categories,
		totals,
		...(options.usage ? { usage: options.usage } : {}),
	};
}

function stubContextApi(handler: (url: string) => unknown | Promise<unknown>) {
	const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (!url.startsWith("/api/sessions/")) throw new Error(`unexpected external fetch: ${url}`);
		return handler(url);
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

function renderModal(props: Partial<ComponentProps<typeof ContextInspectorModal>> = {}) {
	const onClose = props.onClose ?? vi.fn();
	const view = render(<ContextInspectorModal open messages={[]} {...props} onClose={onClose} />);
	return { onClose, ...view };
}

function statCard(labelText: string): HTMLElement {
	const label = screen.getAllByText(labelText).find((el) => el.closest(".pw-ctx-stat"));
	if (!label) throw new Error(`missing overview stat card for ${labelText}`);
	return label.closest(".pw-ctx-stat") as HTMLElement;
}

function usedCard(): HTMLElement {
	return statCard(t.contextUsedTitle);
}

function remainingCard(): HTMLElement {
	return statCard(t.contextRemainingSpace);
}

function cacheCard(): HTMLElement {
	return statCard(t.contextPromptCache);
}

function usedBigNumber(): string {
	return usedCard().querySelector("b")?.textContent ?? "";
}

function remainingBigNumber(): string {
	return remainingCard().querySelector("b")?.textContent ?? "";
}

function contentRows(modal: HTMLElement): HTMLElement[] {
	return [...modal.querySelectorAll<HTMLElement>(".pw-ctx-row")];
}

function detailToggles(): HTMLElement[] {
	return screen.queryAllByRole("button").filter((el) => el.getAttribute("aria-expanded") !== null);
}

function tooltipIn(modal: HTMLElement): HTMLElement | null {
	return modal.querySelector<HTMLElement>('[role="tooltip"]') ?? modal.querySelector<HTMLElement>(".pw-ctx-tip");
}

const warmUserMessage: ContextMessageLike = {
	id: "u-1",
	role: "user",
	content: [{ type: "text", text: "inspect current context usage" }],
	timestamp: 1,
};

describe("提示词缓存口径与服务端实测用量", () => {
	it("上报了缓存读时展示命中率与缓存/新增量，且服务端实测 input tokens 优先于过期 prop", async () => {
		const data = serverData(
			{ system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "s".repeat(4000) })] },
			{
				usage: {
					lastUsage: { input: 2000, output: 300, cacheRead: 18000, cacheWrite: 0 },
					measuredInputTokens: 20000,
					requestPoints: [{ index: 1, tokens: 20000, input: 2000, cacheRead: 18000, cacheWrite: 0 }],
					turns: 1,
				},
			},
		);
		stubContextApi(() => contextOk(data));
		renderModal({ sessionId: "sess-cache-hit", usedTokens: 88888, contextWindow: 100000 });

		await waitFor(() => expect(cacheCard().querySelector("b")?.textContent).toBe("90%"));
		expect(cacheCard().textContent).toContain(t.contextCacheHit);
		expect(cacheCard().textContent).toContain(`${t.contextCacheFromCache.replace("{n}", "18.00K")}`);
		expect(cacheCard().textContent).toContain(`${t.contextCacheAdded.replace("{n}", "2.00K")}`);
		expect(cacheCard().textContent).not.toContain(t.contextCacheUnreported);

		// 服务端 measuredInputTokens=20000 覆盖外部传入的 88888，剩余空间按 100K-20K=80K 计算
		expect(usedBigNumber()).toBe("20.00K");
		expect(usedCard().textContent).not.toContain(`(${t.contextUsedEstimated})`);
		expect(remainingBigNumber()).toBe("80.00K");
	});

	it("仅有 cacheWrite（首次写缓存）时算已上报并显示 0% 命中，不误判为未上报", async () => {
		const data = serverData(
			{ system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "s".repeat(1000) })] },
			{
				usage: {
					lastUsage: { input: 7000, output: 100, cacheRead: 0, cacheWrite: 5000 },
					measuredInputTokens: 12000,
					requestPoints: [],
					turns: 1,
				},
			},
		);
		stubContextApi(() => contextOk(data));
		renderModal({ sessionId: "sess-cache-write" });

		await waitFor(() => expect(cacheCard().querySelector("b")?.textContent).toBe("0%"));
		expect(cacheCard().textContent).toContain(t.contextCacheHit);
		expect(cacheCard().textContent).toContain(t.contextCacheAdded.replace("{n}", "12.00K"));
		expect(cacheCard().textContent).not.toContain(t.contextCacheUnreported);
		expect(cacheCard().textContent).not.toContain(t.contextCacheNone);
	});

	it("有 input 用量但 cacheRead/cacheWrite 均为 0 时显示「未上报」而非 0%，完全无用量时显示「暂无缓存统计」", async () => {
		const withInput = serverData(
			{ system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "s".repeat(1000) })] },
			{
				usage: {
					lastUsage: { input: 12000, output: 300, cacheRead: 0, cacheWrite: 0 },
					measuredInputTokens: 12000,
					requestPoints: [{ index: 1, tokens: 12000, input: 12000, cacheRead: 0, cacheWrite: 0 }],
					turns: 1,
				},
			},
		);
		const withoutUsage = serverData({
			system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "s".repeat(1000) })],
		});

		stubContextApi((url) => contextOk(url.includes("unreported") ? withInput : withoutUsage));
		const view = renderModal({ sessionId: "sess-unreported" });

		await waitFor(() => expect(cacheCard().textContent).toContain(t.contextCacheUnreported));
		expect(cacheCard().querySelector("b")?.textContent).toBe("—");
		expect(cacheCard().textContent).not.toContain(t.contextCacheHit);

		view.rerender(<ContextInspectorModal open sessionId="sess-none" messages={[]} onClose={() => {}} />);
		await waitFor(() => expect(cacheCard().textContent).toContain(t.contextCacheNone));
		expect(cacheCard().querySelector("b")?.textContent).toBe("—");
		expect(cacheCard().textContent).not.toContain(t.contextCacheUnreported);
	});
});

describe("剩余空间、估算标记与可承载请求估算", () => {
	it("剩余空间色块/图例/悬停浮层与 Auto-Compact Buffer、按历史中位增量估算剩余请求数一致展示", async () => {
		const messages: ContextMessageLike[] = [
			{ role: "user", content: [{ type: "text", text: "q1" }], timestamp: 1 },
			{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "a1" }], usage: { input: 10000, output: 50, cacheRead: 0, cacheWrite: 0 }, timestamp: 2 },
			{ role: "user", content: [{ type: "text", text: "q2" }], timestamp: 3 },
			{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "a2" }], usage: { input: 20000, output: 50, cacheRead: 0, cacheWrite: 0 }, timestamp: 4 },
			{ role: "user", content: [{ type: "text", text: "q3" }], timestamp: 5 },
			{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "a3" }], usage: { input: 30000, output: 50, cacheRead: 0, cacheWrite: 0 }, timestamp: 6 },
			{ role: "user", content: [{ type: "text", text: "q4" }], timestamp: 7 },
			{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "a4" }], usage: { input: 40000, output: 50, cacheRead: 0, cacheWrite: 0 }, timestamp: 8 },
		];
		renderModal({
			messages,
			contextWindow: 200000,
			reservedTokens: 16384,
		});

		const treemap = await screen.findByTestId("context-treemap");
		// 40K 已用 / 200K 窗口 -> 160K 剩余（80%）
		expect(usedBigNumber()).toBe("40.00K");
		expect(remainingBigNumber()).toBe("160.00K");
		expect(remainingCard().textContent).toContain("80.00%");

		// 剩余空间概览卡展示中位增长 10K 推算出的 16 次请求；Auto-Compact Buffer 在已用卡里
		expect(remainingCard().textContent).toContain(t.contextRemainingReqEst.replace("{n}", "16"));
		expect(usedCard().textContent).toContain(t.contextAutoCompactBuffer);
		expect(usedCard().textContent).toContain("16.38K");

		// 分布图上的剩余色块与图例同样给出剩余数值；悬停色块出浮层，移出后消失
		const freeLabels = screen.getAllByText(t.contextRemainingSpace);
		const freeTileLabel = freeLabels.find((el) => el.tagName === "B" && el.closest("[data-testid='context-treemap']")) as HTMLElement;
		const freeTile = freeTileLabel.parentElement as HTMLElement;
		expect(freeTile.textContent).toContain("160.00K");
		expect(freeTile.textContent).toContain("80.00%");

		const legendLabel = freeLabels.find((el) => el.tagName === "SPAN") as HTMLElement;
		expect(legendLabel.parentElement?.textContent).toContain("160.00K");

		const modal = screen.getByTestId("context-inspector-modal");
		fireEvent.mouseEnter(freeTile);
		expect(tooltipIn(modal)?.textContent).toContain(t.contextRemainingSpace);
		expect(tooltipIn(modal)?.textContent).toContain("160.00K");
		fireEvent.mouseLeave(treemap);
		expect(tooltipIn(modal)).toBeNull();
	});

	it("无 API usage 而只有外部估算用量时标注「估算」、不虚构剩余请求数，压缩后非实测显示提示", async () => {
		const view = renderModal({
			messages: [warmUserMessage],
			usedTokens: 20000,
			contextWindow: 200000,
			isPostCompaction: true,
		});
		await screen.findByTestId("context-treemap");
		expect(usedBigNumber()).toBe("20.00K");
		expect(usedCard().textContent).toContain(`(${t.contextUsedEstimated})`);
		expect(remainingBigNumber()).toBe("180.00K");
		expect(remainingCard().textContent).not.toContain("{n}");
		expect(remainingCard().textContent).not.toContain(t.contextRemainingReqEst.replace("{n}", "0"));
		expect(screen.getByText(t.contextPostCompactionHint)).toBeTruthy();

		// 用量逼近窗口时剩余空间卡片同步缩小到真实差值（2K / 1%），图例仍保留剩余入口
		view.rerender(
			<ContextInspectorModal
				open
				messages={[warmUserMessage]}
				usedTokens={198000}
				contextWindow={200000}
				onClose={() => {}}
			/>,
		);
		expect(usedBigNumber()).toBe("198.00K");
		expect(remainingBigNumber()).toBe("2.00K");
		expect(remainingCard().textContent).toContain("1.00%");
		expect(screen.queryAllByText(t.contextRemainingSpace).some((el) => el.tagName === "SPAN")).toBe(true);
	});
});

describe("布局偏好持久化与华夫格交互", () => {
	it("记住上次选择的列表（华夫格）模式，格子可点入详情并 Esc 返回华夫格，切回图模式会清掉浮层并持久化", async () => {
		localStorage.setItem("piweb.ctxLook", "grid");
		const messages: ContextMessageLike[] = [
			{ role: "user", content: [{ type: "text", text: "waffle layout prompt" }], timestamp: 1 },
			{
				role: "assistant",
				stopReason: "stop",
				content: [{ type: "text", text: "waffle answer" }],
				usage: { input: 12000, output: 200, cacheRead: 0, cacheWrite: 0 },
				timestamp: 2,
			},
		];
		const view = renderModal({ messages, contextWindow: 100000 });

		const waffle = await screen.findByTestId("context-waffle");
		expect(screen.queryByTestId("context-treemap")).toBeNull();
		expect(screen.getByRole("button", { name: t.contextViewList }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByRole("button", { name: t.contextViewMap }).getAttribute("aria-pressed")).toBe("false");

		const cells = [...waffle.querySelectorAll("i")];
		expect(cells.length).toBe(400);
		const nonFreeCells = cells.filter((el) => !el.classList.contains("free"));
		expect(nonFreeCells.length).toBeGreaterThan(0);

		// 悬停格子出浮层，切布局时浮层被清理并写入 localStorage
		fireEvent.mouseEnter(nonFreeCells[0]);
		const modal = screen.getByTestId("context-inspector-modal");
		expect(tooltipIn(modal)).not.toBeNull();
		fireEvent.click(screen.getByRole("button", { name: t.contextViewMap }));
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
		expect(tooltipIn(modal)).toBeNull();
		expect(localStorage.getItem("piweb.ctxLook")).toBe("map");

		fireEvent.click(screen.getByRole("button", { name: t.contextViewList }));
		expect(localStorage.getItem("piweb.ctxLook")).toBe("grid");

		// 点华夫格色块进入详情，Esc 返回仍是华夫格
		const cellNow = [...screen.getByTestId("context-waffle").querySelectorAll("i")].find((el) => !el.classList.contains("free"))!;
		fireEvent.click(cellNow);
		expect(screen.queryByTestId("context-waffle")).toBeNull();
		expect(screen.getByRole("heading").textContent).toContain("·");
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.getByTestId("context-waffle")).toBeTruthy();

		// 卸载重开仍恢复华夫格偏好
		view.unmount();
		renderModal({ messages, contextWindow: 100000 });
		expect(await screen.findByTestId("context-waffle")).toBeTruthy();
	});
});

describe("分组预选、内容过滤与聚合详情往返", () => {
	function makeRichData(): EffectiveContextResponse {
		const readOutputs = Array.from({ length: 12 }, (_, idx) => {
			const n = String(idx).padStart(2, "0");
			return item({
				id: `output:read:${idx}`,
				category: "output",
				title: "read",
				subtitle: `/repo/src/file-${n}.ts`,
				content: `contents of file ${n}`,
				chars: 500 - idx * 10,
				timestamp: 1000 + idx,
			});
		});
		return serverData({
			system: [
				item({ id: "system:main", category: "system", title: "System Prompt", content: "system prompt body", chars: 800 }),
			],
			memory: [
				item({ id: "memory:injected", category: "memory", title: "AGENTS.md", content: "memory body", chars: 300 }),
			],
			output: readOutputs,
		});
	}

	it("initialCategory=memory 预选「系统提示词」组；文件过滤、展开更多行与详情往返/Esc 后状态保留", async () => {
		stubContextApi(() => contextOk(makeRichData()));
		const { onClose } = renderModal({
			sessionId: "sess-filter",
			initialCategory: "memory",
			usedTokens: 30000,
			contextWindow: 100000,
		});
		const modal = await screen.findByTestId("context-inspector-modal");
		await waitFor(() => expect(contentRows(modal).length).toBe(2));

		const allTab = screen.getByRole("tab", { name: t.contextGroupAll });
		const systemTab = screen.getByRole("tab", { name: t.contextGroupSystem });
		const filesTab = screen.getByRole("tab", { name: t.contextGroupFiles });
		expect(systemTab.getAttribute("aria-selected")).toBe("true");
		expect(allTab.getAttribute("aria-selected")).toBe("false");

		fireEvent.click(filesTab);
		expect(filesTab.getAttribute("aria-selected")).toBe("true");
		expect(systemTab.getAttribute("aria-selected")).toBe("false");
		// 默认只展示 8 行，剩余 4 项通过「显示其余 4 项」展开
		expect(contentRows(modal).length).toBe(8);
		fireEvent.click(screen.getByRole("button", { name: t.contextInspectorShowMore.replace("{count}", "4") }));
		expect(contentRows(modal).length).toBe(12);

		// 打开 file-09 的详情：展示文件名与目录副标题，默认折叠
		const targetRow = contentRows(modal).find((row) => row.textContent?.includes("file-09.ts"))!;
		fireEvent.click(targetRow);
		expect(contentRows(modal)).toHaveLength(0);
		expect(screen.getByRole("heading").textContent).toContain("file-09.ts");
		expect(screen.getAllByRole("button", { expanded: false }).length).toBe(1);
		fireEvent.click(screen.getByRole("button", { expanded: false }));
		expect(screen.getByRole("button", { expanded: true }).textContent).toContain("/repo/src/");
		expect(screen.getByText("contents of file 09")).toBeTruthy();

		// 第一次 Esc 只退出详情回到主视图，过滤器与已展开行数都保留，onClose 未触发
		fireEvent.keyDown(document, { key: "Escape" });
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
		expect(filesTab.getAttribute("aria-selected")).toBe("true");
		expect(contentRows(modal).length).toBe(12);

		// 从聚合图块（「文件 ×12」）点入详情可看到全部 12 个文件条目，底部关闭仍不退出整个弹窗
		const treemap = screen.getByTestId("context-treemap");
		const filesTile = within(treemap).getByRole("button", { name: new RegExp(t.contextGroupFiles) });
		fireEvent.click(filesTile);
		expect(detailToggles()).toHaveLength(12);
		expect(modal.textContent).toContain(t.contextInspectorItemsCount.replace("{count}", "12"));
		fireEvent.click(screen.getByRole("button", { name: t.close }));
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
	});

	it("工具结果聚合图块悬停只列出前 5 个子项与「还有 N 项」，点击后详情汇总全部子项", async () => {
		const outputs = Array.from({ length: 7 }, (_, idx) =>
			item({
				id: `output:tool:${idx}`,
				category: "output",
				title: `tool-${idx}`,
				content: `output body ${idx}`,
				chars: 700 - idx * 100,
				timestamp: 1000 + idx,
			}),
		);
		stubContextApi(() => contextOk(serverData({ output: outputs })));
		renderModal({ sessionId: "sess-tool-agg" });
		const modal = await screen.findByTestId("context-inspector-modal");
		await waitFor(() => expect(modal.querySelectorAll("button.pw-ctx-tile").length).toBeGreaterThan(0));

		const treemap = screen.getByTestId("context-treemap");
		const toolTile = within(treemap).getByRole("button", { name: new RegExp(t.contextGroupToolResults) });
		fireEvent.mouseEnter(toolTile);
		const tip = tooltipIn(modal) as HTMLElement;
		expect(tip).toBeTruthy();
		expect(tip.textContent).toContain("tool-0");
		expect(tip.textContent).toContain("tool-4");
		expect(tip.textContent).not.toContain("tool-5");
		expect(tip.textContent).not.toContain("tool-6");
		expect(tip.textContent).toContain(t.contextMoreItems.replace("{n}", "2"));

		fireEvent.click(toolTile);
		expect(detailToggles()).toHaveLength(7);
		expect(modal.textContent).toContain(t.contextInspectorItemsCount.replace("{count}", "7"));
		expect(tooltipIn(modal)).toBeNull();
	});
});

describe("详情长文本、复制与分页", () => {
	it("超长条目按 2 万字符分段展开，复制按钮复制完整原文并给出已复制反馈且不改变展开态", async () => {
		const writeText = vi.fn(async (_text: string) => {});
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		const fullContent = `${"A".repeat(20000)}${"B".repeat(20000)}${"C".repeat(5000)}`;
		const data = serverData({
			system: [item({ id: "system:main", category: "system", title: "System Prompt", content: fullContent, chars: fullContent.length })],
		});
		stubContextApi(() => contextOk(data));
		renderModal({ sessionId: "sess-long-text" });
		const modal = await screen.findByTestId("context-inspector-modal");
		await waitFor(() => expect(contentRows(modal).length).toBe(1));

		fireEvent.click(contentRows(modal)[0]);
		fireEvent.click(screen.getByRole("button", { expanded: false }));

		let pre = modal.querySelector("pre") as HTMLPreElement;
		expect(pre.textContent).toHaveLength(20000);
		fireEvent.click(screen.getByRole("button", { name: t.contextShowMoreChars.replace("{n}", "25000") }));
		pre = modal.querySelector("pre") as HTMLPreElement;
		expect(pre.textContent).toHaveLength(40000);
		fireEvent.click(screen.getByRole("button", { name: t.contextShowMoreChars.replace("{n}", "5000") }));
		pre = modal.querySelector("pre") as HTMLPreElement;
		expect(pre.textContent).toBe(fullContent);
		expect(screen.queryByRole("button", { name: t.contextShowMoreChars.replace("{n}", "5000") })).toBeNull();

		// 复制始终拿完整 content，不受当前截断预览或折叠状态影响
		fireEvent.click(screen.getByRole("button", { name: t.copy }));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith(fullContent));
		expect(await screen.findByRole("button", { name: t.contextInspectorCopied })).toBeTruthy();
		expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
	});

	it("同一详情超过 50 条时按 50 步进翻页直到全部加载，并按时间倒序排列", async () => {
		const calls = Array.from({ length: 120 }, (_, idx) =>
			item({
				id: `call:${idx}`,
				category: "call",
				title: "bash",
				subtitle: `cmd-${idx}`,
				content: JSON.stringify({ idx }),
				chars: 40,
				timestamp: 1000 + idx,
			}),
		);
		stubContextApi(() => contextOk(serverData({ call: calls })));
		renderModal({ sessionId: "sess-paging" });
		const modal = await screen.findByTestId("context-inspector-modal");
		await waitFor(() => expect(contentRows(modal).length).toBe(1));
		fireEvent.click(contentRows(modal)[0]);

		expect(detailToggles()).toHaveLength(50);
		fireEvent.click(screen.getByRole("button", { name: t.contextMoreItems.replace("{n}", "70") }));
		expect(detailToggles()).toHaveLength(100);
		fireEvent.click(screen.getByRole("button", { name: t.contextMoreItems.replace("{n}", "20") }));
		const all = detailToggles();
		expect(all).toHaveLength(120);
		expect(all[0].textContent).toContain("cmd-119");
		expect(all[all.length - 1].textContent).toContain("cmd-0");
		expect(screen.queryByRole("button", { name: t.contextMoreItems.replace("{n}", "20") })).toBeNull();
	});
});

describe("会话切换竞态、错误恢复与冷启动提示", () => {
	it("切换 sessionId 后丢弃旧会话迟到的响应，只展示当前会话数据", async () => {
		let resolveOld!: (value: ReturnType<typeof contextOk>) => void;
		const slowOld = new Promise<ReturnType<typeof contextOk>>((resolve) => { resolveOld = resolve; });
		const oldData = serverData(
			{ system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "old sys" })] },
			{ usage: { measuredInputTokens: 11000, requestPoints: [], turns: 1 } },
		);
		const newData = serverData(
			{ system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "new sys" })] },
			{ usage: { measuredInputTokens: 55000, requestPoints: [], turns: 1 } },
		);
		const fetchMock = stubContextApi((url) => {
			if (url === "/api/sessions/sess-old/context") return slowOld;
			if (url === "/api/sessions/sess-new/context") return contextOk(newData);
			throw new Error(`unexpected ${url}`);
		});

		const view = renderModal({ sessionId: "sess-old", contextWindow: 100000 });
		view.rerender(<ContextInspectorModal open sessionId="sess-new" messages={[]} contextWindow={100000} onClose={() => {}} />);
		await waitFor(() => expect(usedBigNumber()).toBe("55.00K"));

		await act(async () => {
			resolveOld(contextOk(oldData));
			await slowOld;
		});
		expect(usedBigNumber()).toBe("55.00K");
		expect(screen.queryByRole("alert")).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("接口报错时显示告警并回退到客户端消息投影，点刷新成功后清掉告警并换用服务端数据", async () => {
		const recovered = serverData(
			{ system: [item({ id: "system:main", category: "system", title: "System Prompt", content: "recovered system" })] },
			{ usage: { measuredInputTokens: 42000, requestPoints: [], turns: 1 } },
		);
		let attempt = 0;
		const fetchMock = stubContextApi(() => {
			attempt += 1;
			if (attempt === 1) return jsonResponse({ success: false, error: "ctx-boom-500" }, 500);
			return contextOk(recovered);
		});
		renderModal({
			sessionId: "sess-recover",
			messages: [warmUserMessage],
			usedTokens: 8000,
			contextWindow: 100000,
		});

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("ctx-boom-500");
		// 本地投影兜底让分布图仍然可看
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
		expect(usedBigNumber()).toBe("8.00K");

		fireEvent.click(screen.getByRole("button", { name: t.promptRefresh }));
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		await waitFor(() => expect(usedBigNumber()).toBe("42.00K"));
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("非空冷会话显示顶部统计提示；onLoadFull reject 或 success:false 都恢复按钮可重试，转热后提示消失", async () => {
		const onLoadFull = vi.fn()
			.mockRejectedValueOnce(new Error("network down"))
			.mockResolvedValueOnce({ success: false })
			.mockResolvedValueOnce({ success: true });
		const view = renderModal({
			messages: [warmUserMessage],
			cold: true,
			usedTokens: 5000,
			contextWindow: 100000,
			onLoadFull,
		});
		await screen.findByTestId("context-treemap");
		expect(screen.getByText(t.contextColdHint)).toBeTruthy();

		// 第一次 reject 后按钮恢复可点
		fireEvent.click(screen.getByRole("button", { name: t.contextCountNow }));
		expect((screen.getByRole("button", { name: t.contextCounting }) as HTMLButtonElement).disabled).toBe(true);
		await waitFor(() => expect((screen.getByRole("button", { name: t.contextCountNow }) as HTMLButtonElement).disabled).toBe(false));

		// 第二次 success:false 同样恢复可点
		fireEvent.click(screen.getByRole("button", { name: t.contextCountNow }));
		await waitFor(() => expect(onLoadFull).toHaveBeenCalledTimes(2));
		await waitFor(() => expect((screen.getByRole("button", { name: t.contextCountNow }) as HTMLButtonElement).disabled).toBe(false));

		// 第三次成功后冷标记清除，提示消失
		fireEvent.click(screen.getByRole("button", { name: t.contextCountNow }));
		view.rerender(
			<ContextInspectorModal
				open
				messages={[warmUserMessage]}
				cold={false}
				usedTokens={5000}
				contextWindow={100000}
				onLoadFull={onLoadFull}
				onClose={() => {}}
			/>,
		);
		await waitFor(() => expect(screen.queryByText(t.contextColdHint)).toBeNull());
		expect(screen.queryByRole("button", { name: t.contextCountNow })).toBeNull();
	});

	it("点击弹窗内部不冒泡关闭，点击遮罩才触发 onClose；open=false 不渲染", () => {
		const onClose = vi.fn();
		const view = render(<ContextInspectorModal open messages={[warmUserMessage]} usedTokens={1000} contextWindow={10000} onClose={onClose} />);
		const modal = screen.getByTestId("context-inspector-modal");
		fireEvent.click(within(modal).getByRole("heading"));
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.click(modal.parentElement as HTMLElement);
		expect(onClose).toHaveBeenCalledTimes(1);

		view.rerender(<ContextInspectorModal open={false} messages={[warmUserMessage]} onClose={onClose} />);
		expect(screen.queryByTestId("context-inspector-modal")).toBeNull();
	});
});

describe("低占比地图可读性与移动端统计对齐回归", () => {
	function lowFillCategories(): Partial<Record<ContextCategoryKey, ContextInspectItem[]>> {
		return {
			system: [
				item({ id: "system:main", category: "system", title: "System Prompt", content: "s".repeat(4000), chars: 4000 }),
			],
			builtin: [
				item({ id: "builtin:read:0", category: "builtin", title: "read", content: "r".repeat(2000), chars: 2000 }),
			],
			output: [
				item({ id: "output:bash:0", category: "output", title: "bash", content: "o".repeat(3000), chars: 3000 }),
			],
			user: [
				item({ id: "user:1", category: "user", turn: 1, content: "u".repeat(2000), chars: 2000, timestamp: 1 }),
			],
			text: [
				item({ id: "text:1", category: "text", turn: 1, content: "t".repeat(1000), chars: 1000, timestamp: 2 }),
			],
		};
	}

	function pctOf(styleWidth: string | undefined): number {
		const m = String(styleWidth ?? "").match(/([\d.]+)%/);
		return m ? Number(m[1]) : 0;
	}

	function installMapClientSize(width: number, height: number) {
		const cwDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
		const chDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
			if (this.classList?.contains("pw-ctx-map")) return width;
			return cwDesc?.get?.call(this) ?? 0;
		});
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
			if (this.classList?.contains("pw-ctx-map")) return height;
			return chDesc?.get?.call(this) ?? 0;
		});
	}

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("1.5% 低占比（3K/200K）复用幂曲线视觉宽度：桌面与移动窄屏图块均非细条可点击，文案与统计仍显示真实占比", async () => {
		const data = serverData(lowFillCategories());
		stubContextApi(() => contextOk(data));

		for (const vp of [{ w: 930, h: 140, label: "desktop" }, { w: 356, h: 110, label: "mobile" }]) {
			installMapClientSize(vp.w, vp.h);
			const view = renderModal({
				sessionId: `sess-low-${vp.label}`,
				messages: [warmUserMessage],
				usedTokens: 3000,
				contextWindow: 200000,
			});
			const treemap = await screen.findByTestId("context-treemap");
			await waitFor(() => expect(treemap.querySelectorAll("button.pw-ctx-tile").length).toBeGreaterThanOrEqual(1));
			fireEvent.click(screen.getByRole("button", { name: t.contextViewList }));
			fireEvent.click(screen.getByRole("button", { name: t.contextViewMap }));
			await waitFor(() => expect(screen.getByTestId("context-treemap").querySelectorAll("button.pw-ctx-tile").length).toBeGreaterThanOrEqual(1));

			const map = screen.getByTestId("context-treemap");
			const tiles = [...map.querySelectorAll<HTMLButtonElement>("button.pw-ctx-tile")];

			// 每个已用图块都不能是细条（bare），换算回模型像素坐标系的最小边须 >= 15px 可点击尺寸
			const canvasW = Math.max(240, vp.w);
			const canvasH = Math.max(140, vp.h);
			for (const tile of tiles) {
				expect(tile.classList.contains("bare")).toBe(false);
				const wPx = (pctOf(tile.style.width) / 100) * canvasW;
				const hPx = (pctOf(tile.style.height) / 100) * canvasH;
				expect(Math.min(wPx, hPx), `${vp.label} tile size ${wPx}x${hPx}`).toBeGreaterThanOrEqual(15);
			}

			// 已用块视觉区域由幂曲线宽度放大（明显大于线性 1.5%），但统计卡、已用百分比与剩余空间仍保持真实口径
			const maxRight = Math.max(...tiles.map((tile) => pctOf(tile.style.left) + pctOf(tile.style.width)));
			expect(maxRight).toBeGreaterThan(15);
			expect(maxRight).toBeLessThan(90);
			expect(usedBigNumber()).toBe("3.00K");
			expect(usedCard().textContent).toContain("1.50%");
			expect(remainingBigNumber()).toBe("197.00K");
			expect(remainingCard().textContent).toContain("98.50%");

			// 剩余块仍显示真实剩余量 197K / 98.50%
			const freeTile = map.querySelector<HTMLElement>(".pw-ctx-tile.free");
			expect(freeTile).not.toBeNull();
			expect(freeTile!.textContent).toContain("197.00K");
			expect(freeTile!.textContent).toContain("98.50%");

			// 图块悬停浮层显示真实窗口占比（总占比之和≈1.5%，而非幂曲线视觉面积）
			let shareSum = 0;
			for (const tile of tiles) {
				fireEvent.mouseEnter(tile);
				const tip = tooltipIn(screen.getByTestId("context-inspector-modal"))?.textContent ?? "";
				const m = tip.match(/·\s*([\d.]+)%/);
				if (m) shareSum += Number(m[1]);
				fireEvent.mouseLeave(map);
			}
			expect(shareSum).toBeGreaterThan(1);
			expect(shareSum).toBeLessThan(2.2);

			// 点击任意图块仍能正常打开详情
			fireEvent.click(tiles[0]);
			expect(screen.queryByTestId("context-treemap")).toBeNull();
			view.unmount();
		}
	});

	it("满态（usedTokens >= contextWindow）与极近满态（剩余不足 14px）不留缝不溢出，压缩后无有效块时展示空态不崩溃", async () => {
		const data = serverData(lowFillCategories());
		const emptyData = serverData({});
		stubContextApi((url) => contextOk(url.includes("empty") ? emptyData : data));

		for (const usedTokens of [200000, 210000, 199000]) {
			const view = renderModal({ sessionId: `sess-full-${usedTokens}`, usedTokens, contextWindow: 200000 });
			await screen.findByTestId("context-treemap");
			await waitFor(() => expect(usedBigNumber()).toBe(usedTokens >= 200000 ? (usedTokens === 200000 ? "200.00K" : "210.00K") : "199.00K"));
			await waitFor(() => expect(screen.getByTestId("context-treemap").querySelectorAll("button.pw-ctx-tile").length).toBeGreaterThan(0));
			const map = screen.getByTestId("context-treemap");
			expect(map.querySelector(".pw-ctx-tile.free")).toBeNull();
			const tiles = [...map.querySelectorAll<HTMLButtonElement>("button.pw-ctx-tile")];
			// 已用块铺满整个画布（左边界最小≈0，右边界最大≈100%），且不越界
			const minLeft = Math.min(...tiles.map((tile) => pctOf(tile.style.left)));
			const maxRight = Math.max(...tiles.map((tile) => pctOf(tile.style.left) + pctOf(tile.style.width)));
			expect(minLeft).toBeLessThan(1);
			expect(maxRight).toBeGreaterThan(99);
			for (const tile of tiles) {
				expect(pctOf(tile.style.left) + pctOf(tile.style.width)).toBeLessThanOrEqual(100.5);
				expect(pctOf(tile.style.top) + pctOf(tile.style.height)).toBeLessThanOrEqual(100.5);
			}
			view.unmount();
		}

		// 剩余充足（5%，10K/200K）时保留清晰的剩余空间色块
		const roomy = renderModal({ sessionId: "sess-roomy", usedTokens: 10000, contextWindow: 200000 });
		await screen.findByTestId("context-treemap");
		await waitFor(() => expect(screen.getByTestId("context-treemap").querySelector(".pw-ctx-tile.free")).not.toBeNull());
		roomy.unmount();

		// 压缩后服务端返回空分类（无有效块）：走既有空态分支展示空态文案，不渲染空地图也不报错
		const emptyView = renderModal({ sessionId: "sess-compacted-empty", usedTokens: 4000, contextWindow: 200000, isPostCompaction: true });
		await waitFor(() => expect(screen.getByText(t.contextInspectorEmpty)).toBeTruthy());
		expect(screen.queryByTestId("context-treemap")).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
		emptyView.unmount();

		// 压缩后仅剩摘要等少量内容：地图正常铺满渲染且不抛错
		const summaryOnly = serverData({
			compacted: [item({ id: "compacted:1", category: "compacted", title: "Compaction summary", tag: "compaction", content: "summary body", chars: 1200 })],
		});
		stubContextApi(() => contextOk(summaryOnly));
		const postView = renderModal({ sessionId: "sess-compacted-summary", usedTokens: 4000, contextWindow: 200000, isPostCompaction: true });
		await screen.findByTestId("context-treemap");
		await waitFor(() => expect(screen.getByTestId("context-treemap").querySelectorAll("button.pw-ctx-tile").length).toBe(1));
		const postTiles = [...screen.getByTestId("context-treemap").querySelectorAll<HTMLButtonElement>("button.pw-ctx-tile")];
		expect(postTiles[0].classList.contains("bare")).toBe(false);
		expect(usedBigNumber()).toBe("4.00K");
		postView.unmount();
	});

	it("移动端 <=460px 断点将 .pw-ctx-used 重置为 align-items: stretch，避免继承 720px 的居中对齐", async () => {
		const { readFileSync } = await import("node:fs");
		const { resolve } = await import("node:path");
		const postcss = (await import("postcss")).default;
		const root = postcss.parse(readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8"));
		const found: Array<{ display: string | undefined; alignItems: string | undefined }> = [];
		root.walkAtRules("media", (media) => {
			if (media.params !== "(max-width: 460px)") return;
			media.walkRules((rule) => {
				if (rule.selector !== ".pw-ctx-used") return;
				let display: string | undefined;
				let alignItems: string | undefined;
				rule.walkDecls((d) => {
					if (d.prop === "display") display = d.value;
					if (d.prop === "align-items") alignItems = d.value;
				});
				found.push({ display, alignItems });
			});
		});
		expect(found.length).toBe(1);
		expect(found[0].display).toBe("flex");
		expect(found[0].alignItems).toBe("stretch");
	});
});
