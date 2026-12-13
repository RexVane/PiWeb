// @vitest-environment jsdom
/**
 * 上下文圆环与 Magpie 上下文分布检查器：
 * 点圆环直接打开 Magpie 详情窗；头部直接展示并内嵌修改上下文窗口大小；
 * 支持冷会话统计、压缩后估算、图/华夫格切换、非遮挡悬停提示、默认折叠详情与实时刷新。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ContextMeter } from "@/components/ContextMeter";
import type { ContextBreakdown } from "@/lib/types";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const USAGE_LABEL = "12.00% 上下文估算";

const COLD: ContextBreakdown = { systemPrompt: 0, systemTools: 0, customTools: 0, memory: 1200, skills: 300, compacted: 0, autoCompactBuffer: 16384, cold: true, characters: { systemPrompt: 0, systemTools: 0, customTools: 0, memory: 4800, skills: 1200, compacted: 0 } };
const WARM: ContextBreakdown = { systemPrompt: 2500, systemTools: 4100, customTools: 900, memory: 1200, skills: 310, compacted: 0, autoCompactBuffer: 16384, characters: { systemPrompt: 10000, systemTools: 16400, customTools: 3600, memory: 4800, skills: 1240, compacted: 0 } };
const MESSAGES = [{ role: "user", content: [{ type: "text", text: "hello there, please look at the project" }] }];

function meter(breakdown: ContextBreakdown, loadFull?: () => unknown) {
	return <ContextMeter percent={12} tokens={24000} contextWindow={200000} source={{ messages: MESSAGES, breakdown, loadFull }} />;
}

describe("上下文圆环直接打开 Magpie 检查器", () => {
	it("冷会话打开后显示提示与「现在统计」，补齐热分项后提示消失", async () => {
		const loadFull = vi.fn(async () => ({ success: true }));
		const view = render(meter(COLD, loadFull));
		fireEvent.click(screen.getByTitle(USAGE_LABEL));

		expect(await screen.findByTestId("context-inspector-modal")).toBeTruthy();
		expect(screen.queryByTestId("context-bar")).toBeNull();
		expect(screen.getByText(/会话还没启动/)).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "现在统计" }));
		expect(loadFull).toHaveBeenCalledTimes(1);
		expect((screen.getByRole("button", { name: "统计中…" }) as HTMLButtonElement).disabled).toBe(true);

		view.rerender(meter(WARM, loadFull));
		expect(screen.queryByText(/会话还没启动/)).toBeNull();
		expect(screen.queryByRole("button", { name: /统计/ })).toBeNull();
	});

	it("启动失败（例如没配模型）把按钮还回来，可以再点", async () => {
		const loadFull = vi.fn(async () => ({ success: false, error: "no model" }));
		render(meter(COLD, loadFull));
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		await screen.findByTestId("context-inspector-modal");
		fireEvent.click(screen.getByRole("button", { name: "现在统计" }));
		expect(await screen.findByRole("button", { name: "现在统计" })).toBeTruthy();
	});

	it("打开弹窗前不读取消息，点圆环打开后才通过惰性 getter 取最新内容", async () => {
		const getMessages = vi.fn(() => MESSAGES);
		render(<ContextMeter percent={12} tokens={24000} contextWindow={200000} source={{ getMessages, breakdown: WARM }} />);
		expect(getMessages).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		const modal = await screen.findByTestId("context-inspector-modal");
		expect(getMessages).toHaveBeenCalled();
		const turnRow = modal.querySelector("button.pw-ctx-row");
		expect(turnRow).toBeTruthy();
		fireEvent.click(turnRow!);
		fireEvent.click(modal.querySelector(".pw-ctx-detail-toggle") as HTMLElement);
		expect(modal.textContent).toContain("hello there, please look at the project");
	});

	it("没有启动入口（不在会话里）就只展示内容，不给统计按钮", async () => {
		render(meter(COLD));
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		expect(await screen.findByTestId("context-inspector-modal")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "现在统计" })).toBeNull();
	});

	it("压缩后未知真实用量时按字符/4估算圆环与估算说明，普通未知会话保持未知", async () => {
		const COMPACTED: ContextBreakdown = { ...WARM, compacted: 800, characters: { ...WARM.characters!, compacted: 3200 } };
		const postMessages = [
			{ role: "user", content: [{ type: "text", text: "x".repeat(4000) }], timestamp: 1 },
			{ role: "summary", summaryKind: "compaction", content: [], timestamp: 2 },
			{ role: "user", content: [{ type: "text", text: "y".repeat(800) }], timestamp: 3 },
		];
		render(<ContextMeter percent={null} tokens={null} contextWindow={200000} source={{ messages: postMessages, breakdown: COMPACTED }} />);
		const button = screen.getByTitle("5.00% 压缩后估算");
		const ringCircles = button.querySelectorAll("circle");
		expect(Number.parseFloat((ringCircles[1]?.getAttribute("stroke-dasharray") ?? "0").split(" ")[0])).toBeGreaterThan(0);
		fireEvent.click(button);
		const modal = await screen.findByTestId("context-inspector-modal");
		expect(modal.textContent).toContain("10.01K");
		expect(screen.getByText(/已压缩：真实 Token 用量将在下次对话回复后更新/)).toBeTruthy();

		cleanup();
		const getMessages = vi.fn(() => []);
		render(<ContextMeter percent={null} tokens={null} contextWindow={200000} source={{ getMessages, breakdown: WARM }} />);
		expect(getMessages).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTitle("上下文用量未知"));
		await screen.findByTestId("context-inspector-modal");
		expect(screen.queryByText(/已压缩：真实 Token 用量将在下次对话回复后更新/)).toBeNull();
	});
});

describe("弹窗头部内联修改上下文窗口", () => {
	const MODEL = { provider: "anthropic", id: "claude-haiku-4-5" };

	function stubModelsApi(save: (body: Record<string, unknown>) => { status?: number; payload: unknown }, builtin: number | null = 200000) {
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body));
			if (body.action === "contextWindowInfo") return { ok: true, status: 200, json: async () => ({ success: true, data: { contextWindow: 200000, builtin } }) };
			const { status = 200, payload } = save(body);
			return { ok: status < 400, status, json: async () => payload };
		});
		vi.stubGlobal("fetch", fetchMock);
		return fetchMock;
	}
	const input = () => screen.getByRole("textbox", { name: "上下文窗口" }) as HTMLInputElement;

	it("没有模型就不给修改入口", async () => {
		render(meter(WARM));
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		await screen.findByTestId("context-inspector-modal");
		const heading = screen.getByRole("heading", { name: "上下文窗口" });
		expect(heading.parentElement?.textContent).toContain("200K");
		expect(screen.queryByRole("button", { name: /修改/ })).toBeNull();
	});

	it("在「上下文窗口」标题后直接显示数字与带框「修改」按钮，支持实时保存同步重算", async () => {
		const fetchMock = stubModelsApi((body) => ({ payload: { success: true, data: { contextWindow: body.contextWindow, builtin: 200000 } } }));
		const view = render(<ContextMeter percent={12} tokens={24000} contextWindow={200000} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} />);
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		await screen.findByTestId("context-inspector-modal");
		const heading = screen.getByRole("heading", { name: "上下文窗口" });
		expect(heading.parentElement?.textContent).toContain("200K");

		fireEvent.click(screen.getByRole("button", { name: "修改" }));
		expect(input().value).toBe("200K");
		expect(await screen.findByText("pi 内置目录：200,000")).toBeTruthy();
		expect(screen.queryByText(/全局配置（models.json）/)).toBeNull();
		expect(screen.queryByText(/比内置目录大/)).toBeNull();

		fireEvent.change(input(), { target: { value: "1M" } });
		expect(screen.getByText(/比内置目录大/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() => expect(screen.queryByRole("textbox", { name: "上下文窗口" })).toBeNull());
		expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ action: "setContextWindow", providerId: "anthropic", modelId: "claude-haiku-4-5", contextWindow: 1000000 });
		expect(screen.getByText("1M").getAttribute("title")).toBe("1,000,000");
		expect(screen.getByRole("button", { name: "修改" })).toBeTruthy();
		expect(screen.getByTitle("2.40% 上下文估算")).toBeTruthy();

		view.rerender(<ContextMeter percent={2.4} tokens={24000} contextWindow={1000000} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} />);
		expect(screen.getByText("1M")).toBeTruthy();
		view.rerender(<ContextMeter percent={20} tokens={24000} contextWindow={120000} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} />);
		expect(screen.getByText("120K")).toBeTruthy();
	});

	it("保存后快照还没追上时先显示刚保存的值；props 变成别的值（别处改过）就以 props 为准", async () => {
		stubModelsApi((body) => ({ payload: { success: true, data: { contextWindow: body.contextWindow, builtin: 200000 } } }));
		const renderMeter = (contextWindow: number) => (
			<ContextMeter percent={12} tokens={24000} contextWindow={contextWindow} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} />
		);
		const view = render(renderMeter(200000));
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		await screen.findByTestId("context-inspector-modal");
		fireEvent.click(screen.getByRole("button", { name: "修改" }));
		fireEvent.change(input(), { target: { value: "1M" } });
		fireEvent.click(screen.getByRole("button", { name: "保存" }));
		await waitFor(() => expect(screen.queryByRole("textbox", { name: "上下文窗口" })).toBeNull());
		expect(screen.getByText("1M")).toBeTruthy();

		view.rerender(renderMeter(200000));
		expect(screen.getByText("1M")).toBeTruthy();

		view.rerender(renderMeter(150000));
		expect(screen.getByText("150K")).toBeTruthy();
		expect(screen.queryByText("1M")).toBeNull();
	});

	it("非法输入不能保存；「填入」用内置值；Esc 只取消编辑不关闭弹窗", async () => {
		const save = vi.fn(() => ({ payload: { success: true, data: { contextWindow: 1, builtin: 200000 } } }));
		const fetchMock = stubModelsApi(save);
		const outer = vi.fn();
		render(<div onKeyDown={outer}><ContextMeter percent={12} tokens={24000} contextWindow={128000} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} /></div>);
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		await screen.findByTestId("context-inspector-modal");
		fireEvent.click(screen.getByRole("button", { name: "修改" }));
		await screen.findByText("pi 内置目录：200,000");

		for (const bad of ["", "abc", "0", "-5"]) {
			fireEvent.change(input(), { target: { value: bad } });
			expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
			expect(screen.getByText(/填正整数/)).toBeTruthy();
		}
		fireEvent.click(screen.getByRole("button", { name: "填入" }));
		expect(input().value).toBe("200K");

		fireEvent.keyDown(input(), { key: "Escape" });
		expect(screen.getByTestId("context-inspector-modal")).toBeTruthy();
		expect(screen.queryByRole("textbox", { name: "上下文窗口" })).toBeNull();
		expect(outer).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("保存失败留在编辑态并显示原因", async () => {
		stubModelsApi(() => ({ status: 409, payload: { success: false, error: "models.json 已被修改，请重新加载后再保存" } }));
		render(<ContextMeter percent={12} tokens={24000} contextWindow={200000} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} />);
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		await screen.findByTestId("context-inspector-modal");
		fireEvent.click(screen.getByRole("button", { name: "修改" }));
		fireEvent.keyDown(input(), { key: "Enter" });
		expect((await screen.findByRole("alert")).textContent).toContain("models.json 已被修改");
		expect(input().value).toBe("200K");
		expect(screen.getByTitle("12.00% 上下文估算")).toBeTruthy();
	});

	it("contextWindow 为空时有模型仍显示无框「—」与带框「修改」按钮，且 token 单位不误显示成字符", async () => {
		const fetchMock = stubModelsApi((body) => ({ payload: { success: true, data: { contextWindow: body.contextWindow, builtin: 200000 } } }), null);
		render(<ContextMeter percent={null} tokens={88740} contextWindow={null} model={MODEL} source={{ messages: MESSAGES, breakdown: WARM }} />);
		fireEvent.click(screen.getByTitle("上下文用量未知"));

		const modal = await screen.findByTestId("context-inspector-modal");
		const heading = screen.getByRole("heading", { name: "上下文窗口" });
		expect(heading.parentElement?.textContent).toContain("—");
		const editBtn = screen.getByRole("button", { name: "修改" });
		const bigStat = modal.querySelector(".pw-ctx-big");
		expect(bigStat?.textContent).toBe("88.74Ktoken");

		fireEvent.click(editBtn);
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		expect(screen.queryByText(/填模型实际支持的上限/)).toBeNull();
		expect(screen.queryByText(/全局配置（models.json）/)).toBeNull();
		fireEvent.change(input(), { target: { value: "500K" } });
		fireEvent.click(screen.getByRole("button", { name: "保存" }));

		await waitFor(() => expect(screen.queryByRole("textbox", { name: "上下文窗口" })).toBeNull());
		expect(screen.getByText("500K").getAttribute("title")).toBe("500,000");
		expect(screen.getByRole("button", { name: "修改" })).toBeTruthy();
		expect(bigStat?.textContent).toBe("88.74K/ 500.00K token");
		expect(screen.getByTitle("17.75% 上下文估算")).toBeTruthy();
	});
});

describe("Magpie 上下文分布图、悬停定位与详情折叠", () => {
	it("点击圆环直接以默认全部标签打开图模式查看器，悬停浮层不遮挡目标图块，两次 Esc 关闭", async () => {
		render(meter(WARM));
		fireEvent.click(screen.getByTitle(USAGE_LABEL));

		const modal = await screen.findByTestId("context-inspector-modal");
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
		expect(modal.textContent).not.toContain("实时同步");
		expect(modal.textContent).not.toContain("列表模式");

		// 悬停在第一个图块上：浮层默认用 translateY(-100%) 悬在上方 8px 处，避免挡住鼠标下的图块
		const tile = modal.querySelector(".pw-ctx-tile") as HTMLElement;
		fireEvent.mouseEnter(tile);
		const tip = modal.querySelector(".pw-ctx-tip") as HTMLElement;
		expect(tip).toBeTruthy();
		expect(tip.style.transform).toBe("translateY(-100%)");
		fireEvent.mouseLeave(modal.querySelector(".pw-ctx-map") as HTMLElement);
		expect(modal.querySelector(".pw-ctx-tip")).toBeNull();

		// 位于分布图底部的图块：下方不重叠分布图时自动改放在图块下方，避免向上盖住上方图块
		const mapEl = modal.querySelector(".pw-ctx-map") as HTMLElement;
		vi.spyOn(modal, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 820, width: 1000, height: 820, x: 0, y: 0, toJSON: () => {} } as DOMRect);
		vi.spyOn(mapEl, "getBoundingClientRect").mockReturnValue({ left: 20, top: 200, right: 980, bottom: 520, width: 960, height: 320, x: 20, y: 200, toJSON: () => {} } as DOMRect);
		vi.spyOn(tile, "getBoundingClientRect").mockReturnValue({ left: 600, top: 400, right: 760, bottom: 516, width: 160, height: 116, x: 600, y: 400, toJSON: () => {} } as DOMRect);
		fireEvent.mouseEnter(tile);
		const bottomTip = modal.querySelector(".pw-ctx-tip") as HTMLElement;
		expect(bottomTip).toBeTruthy();
		expect(bottomTip.style.transform).toBe("");
		expect(bottomTip.style.top).toBe("524px");
		fireEvent.mouseLeave(mapEl);
		expect(modal.querySelector(".pw-ctx-tip")).toBeNull();

		// 点击内容行打开详情浮层（默认折叠），可展开查看原文
		fireEvent.click(modal.querySelector(".pw-ctx-row") as HTMLElement);
		expect(modal.querySelector(".pw-ctx-inspector-pre")).toBeNull();
		fireEvent.click(modal.querySelector(".pw-ctx-detail-toggle") as HTMLElement);
		expect(modal.textContent).toContain("hello there, please look at the project");

		// 第一次 Esc 回到图模式主视图，第二次 Esc 关闭弹窗
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.getByTestId("context-treemap")).toBeTruthy();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByTestId("context-inspector-modal")).toBeNull();
	});

	it("从 /api/sessions/<id>/context 拉取有效上下文，支持图/华夫格切换、悬停联动、默认折叠复制与随 breakdown 实时刷新", async () => {
		const copySpy = vi.fn(async () => {});
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copySpy } });

		let callCount = 0;
		const fetchMock = vi.fn(async (url: string) => {
			callCount += 1;
			expect(url).toBe("/api/sessions/sess-123/context");
			return {
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: {
						cold: false,
						categories: {
							system: [{ id: "system:main", category: "system", title: "System Prompt", content: `Effective system prompt v${callCount}`, chars: 26 }],
							builtin: [
								{ id: "builtin:ls:0", category: "builtin", title: "ls", subtitle: "List dir", tag: "builtin", content: "# ls", chars: 20 },
								{ id: "builtin:read:1", category: "builtin", title: "read", subtitle: "Read file", tag: "builtin", content: "# read\n\nRead file", chars: 100 },
							],
							custom: [],
							memory: [{ id: "memory:injected", category: "memory", title: "AGENTS.md", content: "Project memory rule", chars: 19 }],
							skills: [],
							user: [
								{ id: "user:0", category: "user", title: "", turn: 1, timestamp: 1000, content: "hi", chars: 2 },
								{ id: "user:1", category: "user", title: "", turn: 2, timestamp: 2000, content: "longest user prompt", chars: 19 },
								{ id: "user:2", category: "user", title: "", turn: 3, timestamp: 3000, content: "medium", chars: 6 },
							],
							text: [],
							thinking: [],
							call: [],
							output: [],
							compacted: [],
						},
						totals: { system: 26, builtin: 120, custom: 0, memory: 19, skills: 0, user: 27, text: 0, thinking: 0, call: 0, output: 0, compacted: 0 },
					},
				}),
			};
		});
		vi.stubGlobal("fetch", fetchMock);

		const view = render(
			<ContextMeter
				percent={12}
				tokens={24000}
				contextWindow={200000}
				source={{ messages: MESSAGES, breakdown: WARM, sessionId: "sess-123" }}
			/>,
		);
		fireEvent.click(screen.getByTitle(USAGE_LABEL));

		const modal = await screen.findByTestId("context-inspector-modal");
		expect(await screen.findByTestId("context-treemap")).toBeTruthy();

		const tabLabels = [...modal.querySelectorAll('[role="tab"]')].map((el) => el.textContent ?? "");
		expect(tabLabels).toEqual(["全部", "系统提示词", "工具", "文件", "工具结果", "会话内容"]);

		fireEvent.click(screen.getByRole("button", { name: "列表模式" }));
		expect(screen.getByTestId("context-waffle")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "图模式" }));
		expect(screen.getByTestId("context-treemap")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: "系统提示词" }));
		const sysRows = [...modal.querySelectorAll(".pw-ctx-row")];
		expect(sysRows.length).toBe(2);
		fireEvent.click(sysRows[0] as HTMLElement);
		expect(modal.querySelector(".pw-ctx-inspector-pre")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "复制" }));
		await waitFor(() => expect(copySpy).toHaveBeenCalledWith("Effective system prompt v1"));
		fireEvent.click(modal.querySelector(".pw-ctx-detail-toggle") as HTMLElement);
		expect(await screen.findByText("Effective system prompt v1")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "关闭" }));
		expect(screen.getByTestId("context-treemap")).toBeTruthy();

		view.rerender(
			<ContextMeter
				percent={13}
				tokens={26000}
				contextWindow={200000}
				source={{ messages: MESSAGES, breakdown: { ...WARM }, sessionId: "sess-123" }}
			/>,
		);
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
	});

	it("详情内多条目默认折叠，点击展开全部后按时间降序排列", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				success: true,
				data: {
					cold: false,
					categories: {
						system: [],
						builtin: [],
						custom: [],
						memory: [],
						skills: [],
						user: [],
						text: [],
						thinking: [],
						call: [
							{ id: "call:0", category: "call", title: "bash", subtitle: "cmd1", timestamp: 1000, turn: 1, content: "{\"cmd\":1}", chars: 50 },
							{ id: "call:1", category: "call", title: "bash", subtitle: "cmd2", timestamp: 2000, turn: 1, content: "{\"cmd\":2}", chars: 10 },
							{ id: "call:2", category: "call", title: "bash", subtitle: "cmd3", timestamp: 2000, turn: 1, content: "{\"cmd\":3}", chars: 5 },
						],
						output: [],
						compacted: [],
					},
					totals: { system: 0, builtin: 0, custom: 0, memory: 0, skills: 0, user: 0, text: 0, thinking: 0, call: 65, output: 0, compacted: 0 },
				},
			}),
		})));
		render(
			<ContextMeter
				percent={12}
				tokens={24000}
				contextWindow={200000}
				source={{ messages: MESSAGES, breakdown: WARM, sessionId: "sess-order" }}
			/>,
		);
		fireEvent.click(screen.getByTitle(USAGE_LABEL));
		const modal = await screen.findByTestId("context-inspector-modal");
		const bashRow = await waitFor(() => {
			const el = modal.querySelector("button.pw-ctx-row");
			if (!el || !el.textContent?.includes("bash")) throw new Error("missing bash row");
			return el;
		});
		fireEvent.click(bashRow);
		expect(modal.querySelectorAll(".pw-ctx-inspector-pre")).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: "展开全部" }));
		const pres = [...modal.querySelectorAll(".pw-ctx-inspector-pre")].map((el) => el.textContent ?? "");
		expect(pres).toEqual(["{\"cmd\":3}", "{\"cmd\":2}", "{\"cmd\":1}"]);
		fireEvent.click(screen.getByRole("button", { name: "折叠全部" }));
		expect(modal.querySelectorAll(".pw-ctx-inspector-pre")).toHaveLength(0);
	});
});
