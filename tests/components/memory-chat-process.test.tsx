// @vitest-environment jsdom
/** 跨会话记忆：对话过程摘要、叠放微图标、单步记忆卡片与一键撤销。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ChatWindow } from "@/components/ChatWindow";
import { ActivityRun, MemoryIcon } from "@/components/chat/ActivityRun";
import { MemoryToolStep } from "@/components/chat/MemoryToolStep";
import type { ToolCardState } from "@/hooks/usePiWeb";
import { BASE_DICTS, type Dict } from "@/i18n-base";
import { ja } from "@/i18n-locales/ja";
import { ru } from "@/i18n-locales/ru";
import { zhHant } from "@/i18n-locales/zh-Hant";
import {
	MEMORY_CHANGED_EVENT,
	MEMORY_TOOL_NAMES,
	type MemoryToolPayload,
} from "@/lib/contracts/memory";
import { buildProcessBlocks, type ProcessItem, type ProcessRun } from "@/lib/process-phases";
import type { WebMessage } from "@/lib/types";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

beforeEach(() => {
	document.documentElement.lang = "zh-CN";
});

function toolItem(
	key: string,
	msgIndex: number,
	name: string,
	args: Record<string, unknown>,
	result?: unknown,
	extra?: Partial<ToolCardState>,
): Extract<ProcessItem, { kind: "tool" }> {
	const textResult = typeof result === "string" ? result : result !== undefined ? JSON.stringify(result) : undefined;
	return {
		kind: "tool",
		key,
		msgIndex,
		call: { type: "toolCall", id: `call-${key}`, name, arguments: args },
		state: { name, args, state: "done", result: textResult, startedAt: msgIndex * 10_000, endedAt: msgIndex * 10_000 + 2000, ...extra },
	};
}

function spanOf(a: number, b: number): number {
	return (b - a + 1) * 2000;
}

function makePayload(overrides: Partial<MemoryToolPayload> = {}): MemoryToolPayload {
	return {
		ok: true,
		op: "remember",
		layer: "project",
		id: "piweb-m1",
		title: "多代理分工规则",
		description: "主代理负责架构与验收",
		body: "主代理固定架构师与验收师。\n编码优先分派子代理。",
		undoToken: "undo-token-1",
		...overrides,
	};
}

describe("process-phases memory statistics and grouping", () => {
	it("counts successful memory writes into dedicated fields, excludes them from tools, and records memory order", () => {
		const items: ProcessItem[] = [
			{ kind: "think", key: "th1", msgIndex: 1, text: "Decide durable rule", live: false },
			toolItem("r1", 1, "read", { path: "src/a.ts" }, "code"),
			toolItem("g1", 2, "grep", { pattern: "memo" }, "src/a.ts:1"),
			toolItem("m1", 3, MEMORY_TOOL_NAMES.remember, { title: "规则A", layer: "project", description: "d", body: "b" }, makePayload({ op: "remember" })),
			toolItem("m2", 4, MEMORY_TOOL_NAMES.update, { id: "piweb-m2" }, makePayload({ op: "update", id: "piweb-m2", undoToken: "u2" })),
			toolItem("m3", 5, MEMORY_TOOL_NAMES.forget, { id: "piweb-m3" }, makePayload({ op: "forget", id: "piweb-m3", undoToken: "u3" })),
			toolItem("b1", 6, "bash", { command: "npm test" }, "ok"),
		];
		const blocks = buildProcessBlocks(items, spanOf, { turnLive: false });
		expect(blocks).toHaveLength(1);
		const run = blocks[0] as ProcessRun;
		expect(run.kind).toBe("run");
		expect(run.memoryRemembered).toBe(1);
		expect(run.memoryUpdated).toBe(1);
		expect(run.memoryForgotten).toBe(1);
		expect(run.memoryRead).toBe(0);
		// read + grep = 2 non-memory tools; bash counted in cmds; memory writes not double-counted in tools
		expect(run.tools).toBe(2);
		expect(run.cmds).toBe(1);
		expect(run.hasThink).toBe(true);
		expect(run.order).toEqual(["tool", "memory", "cmd"]);
	});

	it("keeps a lone memory write call as an in-place item for ToolStep -> MemoryToolStep", () => {
		const loneRemember = toolItem("m1", 1, MEMORY_TOOL_NAMES.remember, { title: "规则", layer: "global" }, makePayload({ layer: "global", title: "规则" }));
		expect(buildProcessBlocks([loneRemember], spanOf, { turnLive: false })).toEqual([{ kind: "item", item: loneRemember }]);

		const loneRunning: Extract<ProcessItem, { kind: "tool" }> = {
			...loneRemember,
			state: { name: MEMORY_TOOL_NAMES.remember, args: loneRemember.call.arguments, state: "running" },
		};
		expect(buildProcessBlocks([loneRunning], spanOf, { turnLive: true })).toEqual([{ kind: "item", item: loneRunning }]);
	});

	it("counts failed, rejected or disabled memory writes as ordinary failed/non-memory calls", () => {
		const items: ProcessItem[] = [
			toolItem("ok-read", 1, MEMORY_TOOL_NAMES.read, { id: "m1" }, makePayload({ op: "read", undoToken: undefined })),
			toolItem("rejected", 2, MEMORY_TOOL_NAMES.remember, { title: "草稿" }, makePayload({ ok: true, rejected: true, undoToken: undefined })),
			toolItem("disabled", 3, MEMORY_TOOL_NAMES.remember, { title: "关闭" }, makePayload({ ok: false, disabled: true, undoToken: undefined }), { isError: true }),
			toolItem("failed", 4, MEMORY_TOOL_NAMES.update, { id: "nope" }, "entry not found", { isError: true }),
		];
		const withThink: ProcessItem[] = [
			{ kind: "think", key: "th", msgIndex: 1, text: "thinking", live: false },
			...items,
		];
		const blocks = buildProcessBlocks(withThink, spanOf, { turnLive: false });
		const run = blocks.find((b): b is ProcessRun => b.kind === "run")!;
		expect(run.memoryRemembered).toBe(0);
		expect(run.memoryUpdated).toBe(0);
		expect(run.memoryRead).toBe(1);
		// rejected & disabled are non-error user/config choices; only the genuinely failed update counts as failed
		expect(run.failed).toBe(1);
		expect(run.tools).toBe(4); // read_memory + rejected + disabled + failed update
	});

	it("recovers undoToken and op from long tool results whose leading bytes were sliced off by preview truncation", () => {
		// Simulate a leading cut where body text precedes undoToken in the surviving tail (undoToken remains intact)
		const fullPayload = makePayload({ op: "remember", undoToken: "tail-token-99", body: "B".repeat(6000) });
		const fullJson = JSON.stringify(fullPayload);
		const tokenIndex = fullJson.indexOf('"undoToken"');
		const truncated = fullJson.slice(tokenIndex - 60, tokenIndex + 200);
		expect(truncated.startsWith("{")).toBe(false);
		const items: ProcessItem[] = [
			toolItem("t1", 1, "read", { path: "a" }, "ok"),
			toolItem("m-long", 1, MEMORY_TOOL_NAMES.remember, { title: "长正文规则", layer: "global" }, truncated),
		];
		const run = buildProcessBlocks(items, spanOf, { turnLive: false })[0] as ProcessRun;
		expect(run.memoryRemembered).toBe(1);
		expect(run.tools).toBe(1);

		const { unmount } = render(
			<MemoryToolStep
				name={MEMORY_TOOL_NAMES.remember}
				args={{ title: "长正文规则", layer: "global" }}
				state={{ name: MEMORY_TOOL_NAMES.remember, args: {}, state: "done", result: truncated }}
			/>,
		);
		expect(screen.getByText("已记住")).toBeTruthy();
		expect(screen.getByTestId("memory-step-undo")).toBeTruthy();
		unmount();
	});

	it("counts read_memory/list_memories without erasing non-memory tool count", () => {
		const items: ProcessItem[] = [
			toolItem("r1", 1, MEMORY_TOOL_NAMES.read, { id: "m1" }, makePayload({ op: "read" })),
			toolItem("r2", 2, MEMORY_TOOL_NAMES.list, { layer: "project" }, makePayload({ op: "list", count: 3 })),
		];
		const blocks = buildProcessBlocks(items, spanOf, { turnLive: false });
		const run = blocks[0] as ProcessRun;
		expect(run.memoryRead).toBe(2);
		expect(run.memoryRemembered).toBe(0);
		expect(run.tools).toBe(2);
	});
});

describe("ActivityRun memory summary and stacked icons", () => {
	function renderRun(items: ProcessItem[]) {
		const run = buildProcessBlocks(items, spanOf, { turnLive: false }).find((b): b is ProcessRun => b.kind === "run")!;
		return render(<ActivityRun run={run} renderItem={(item) => (
			item.kind === "tool"
				? <div key={item.key}><MemoryToolStep name={item.call.name} args={item.call.arguments} state={item.state} /></div>
				: <div key={item.key} />
		)} />);
	}

	it("renders '使用了 2 个工具 · 更新了 1 次记忆' with [brain][memory][tool] stacked icons and expands to undoable memory steps", () => {
		const items: ProcessItem[] = [
			{ kind: "think", key: "th1", msgIndex: 1, text: "Plan rule", live: false },
			toolItem("g1", 1, "grep", { pattern: "rule" }, "a.ts:1"),
			toolItem("r1", 1, "read", { path: "a.ts" }, "ok"),
			toolItem("m1", 1, MEMORY_TOOL_NAMES.update, { id: "m-1" }, makePayload({ op: "update", title: "多代理分工规则", undoToken: "tok-update" })),
		];
		const { container } = renderRun(items);
		const summary = container.querySelector(".pw-summary") as HTMLElement;
		expect(summary.textContent).toContain("使用了 2 个工具 · 更新了 1 次记忆");

		const cluster = container.querySelector(".pw-activity-icon-cluster") as HTMLElement;
		const clusterIcons = [
			...(cluster.querySelector(".pw-activity-think-icon") ? ["think"] : []),
			...Array.from(cluster.querySelectorAll(".pw-activity-icons > .pw-icon")).map((el) => el.getAttribute("data-kind")),
		];
		expect(clusterIcons).toEqual(["think", "tool", "memory"]);
		expect(container.querySelectorAll('[data-icon="memory"]').length).toBeGreaterThanOrEqual(1);

		// Collapsed by default: expanded undo row not mounted yet
		expect(screen.queryByTestId("memory-step-undo")).toBeNull();
		fireEvent.click(summary);
		expect(summary.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByTestId("memory-step-undo")).toBeTruthy();
	});

	it("prioritizes remembered / updated / forgotten segments and falls back to memoryRead when no writes", () => {
		const writeMix = renderRun([
			toolItem("m1", 1, MEMORY_TOOL_NAMES.remember, { title: "A" }, makePayload({ op: "remember", title: "A" })),
			toolItem("m2", 1, MEMORY_TOOL_NAMES.update, { id: "m2" }, makePayload({ op: "update", id: "m2" })),
			toolItem("m3", 1, MEMORY_TOOL_NAMES.forget, { id: "m3" }, makePayload({ op: "forget", id: "m3" })),
		]);
		expect(writeMix.container.querySelector(".pw-summary")?.textContent).toContain("记住了 1 条记忆 · 更新了 1 次记忆 · 移除了 1 条记忆");
		writeMix.unmount();

		const readOnly = renderRun([
			toolItem("r1", 1, MEMORY_TOOL_NAMES.read, { id: "m1" }, makePayload({ op: "read" })),
			toolItem("r2", 2, MEMORY_TOOL_NAMES.read, { id: "m2" }, makePayload({ op: "read", id: "m2" })),
		]);
		expect(readOnly.container.querySelector(".pw-summary")?.textContent).toContain("查阅了 2 条记忆");
	});

	it("exports a 14px MemoryIcon", () => {
		const { container } = render(<MemoryIcon />);
		const svg = container.querySelector("svg")!;
		expect(svg.getAttribute("width")).toBe("14");
		expect(svg.getAttribute("height")).toBe("14");
	});
});

describe("ChatWindow memory process integration", () => {
	it("renders memory runs in a full ChatWindow turn as '使用了 3 个工具 · 更新了 1 次记忆 · 19.4s' style summary", () => {
		const messages: WebMessage[] = [
			{ role: "user", content: [{ type: "text", text: "记住分工规则" }], timestamp: 1_000 },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "先读取项目记忆确认是否已有分工规则。" },
					{ type: "toolCall", id: "t1", name: "read", arguments: { path: "AGENTS.md" } },
					{ type: "toolCall", id: "t2", name: "grep", arguments: { pattern: "代理" } },
					{ type: "toolCall", id: "t3", name: "list_memories", arguments: {} },
					{ type: "toolCall", id: "t4", name: "update_memory", arguments: { id: "m-rule", title: "多代理分工规则" } },
				],
				timestamp: 2_000,
				durationMs: 6_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "已更新分工规则记忆。" }],
				timestamp: 21_400,
				endedAt: 21_400,
			},
		];
		const tools: Record<string, ToolCardState> = {
			t1: { name: "read", args: { path: "AGENTS.md" }, state: "done", result: "rules", startedAt: 2_000, endedAt: 7_400 },
			t2: { name: "grep", args: { pattern: "代理" }, state: "done", result: "AGENTS.md:1", startedAt: 7_400, endedAt: 12_400 },
			t3: { name: "list_memories", args: {}, state: "done", result: JSON.stringify(makePayload({ op: "list", count: 3 })), startedAt: 12_400, endedAt: 15_000 },
			t4: {
				name: "update_memory",
				args: { id: "m-rule", title: "多代理分工规则" },
				state: "done",
				result: JSON.stringify(makePayload({ op: "update", title: "多代理分工规则", before: { title: "旧", description: "", body: "old" }, after: { title: "多代理分工规则", description: "d", body: "new body" }, undoToken: "tok-cw" })),
				startedAt: 15_000,
				endedAt: 21_400,
			},
		};

		const { container } = render(<ChatWindow messages={messages} tools={tools} isStreaming={false} />);
		const summary = container.querySelector(".pw-summary") as HTMLElement;
		expect(summary).not.toBeNull();
		expect(summary.textContent).toContain("使用了 3 个工具 · 更新了 1 次记忆 · 19.4s");

		fireEvent.click(summary);
		const phaseBody = container.querySelector(".pw-phase-body") as HTMLElement;
		expect(phaseBody.querySelectorAll(".pw-memory-step").length).toBe(2);
		const updateStep = phaseBody.querySelector('.pw-memory-step[data-op="update"]') as HTMLElement;
		expect(updateStep.textContent).toContain("已更新记忆");
		expect(updateStep.textContent).toContain("多代理分工规则");
		expect(within(updateStep).getByTestId("memory-step-undo")).toBeTruthy();

		const listStep = phaseBody.querySelector('.pw-memory-step[data-op="list"]') as HTMLElement;
		expect(listStep.textContent).toContain("已查阅记忆列表");
	});
});

describe("MemoryToolStep standalone states and one-click undo", () => {
	it("shows running shimmer with args title and layer badge", () => {
		render(<MemoryToolStep name={MEMORY_TOOL_NAMES.remember} args={{ title: "新规则", layer: "global", body: "body" }} state={{ name: MEMORY_TOOL_NAMES.remember, args: {}, state: "running" }} />);
		expect(screen.getByText("正在记住…")).toBeTruthy();
		expect(screen.getByText("新规则")).toBeTruthy();
		expect(screen.getByText("全局")).toBeTruthy();
		expect(screen.queryByTestId("memory-step-undo")).toBeNull();
	});

	it("renders remembered state, expands details, and executes one-click undo with MEMORY_CHANGED_EVENT", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(JSON.stringify({ ok: true, success: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
		);
		const onMemoryChanged = vi.fn();
		window.addEventListener(MEMORY_CHANGED_EVENT, onMemoryChanged);

		const payload = makePayload({ layer: "project", title: "多代理分工规则", undoToken: "tok-remember" });
		const { container } = render(
			<MemoryToolStep
				name={MEMORY_TOOL_NAMES.remember}
				args={{ title: "fallback title", layer: "global" }}
				state={{ name: MEMORY_TOOL_NAMES.remember, args: {}, state: "done", result: JSON.stringify(payload) }}
			/>,
		);

		expect(screen.getByText("已记住")).toBeTruthy();
		// title from result payload wins over args
		expect(screen.getByText("多代理分工规则")).toBeTruthy();
		expect(screen.getByText("项目")).toBeTruthy();
		expect(container.textContent).not.toContain("主代理固定架构师与验收师。");

		const mainBtn = container.querySelector("button.pw-memory-step-main") as HTMLElement;
		fireEvent.click(mainBtn);
		expect(mainBtn.getAttribute("aria-expanded")).toBe("true");
		expect(container.textContent).toContain("主代理负责架构与验收");
		expect(container.textContent).toContain("主代理固定架构师与验收师。");

		fireEvent.click(screen.getByTestId("memory-step-undo"));
		await waitFor(() => {
			expect(screen.getByTestId("memory-step-undo").textContent).toBe("已撤销");
		});
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0]!;
		expect(url).toBe("/api/memories");
		expect(init?.method).toBe("POST");
		expect(JSON.parse(String(init?.body))).toEqual({ action: "undo", token: "tok-remember" });
		expect((screen.getByTestId("memory-step-undo") as HTMLButtonElement).disabled).toBe(true);
		expect(onMemoryChanged).toHaveBeenCalledTimes(1);
		window.removeEventListener(MEMORY_CHANGED_EVENT, onMemoryChanged);
	});

	it("shows before/after compare on update_memory expansion and forget label with undo", () => {
		const updatePayload = makePayload({
			op: "update",
			before: { title: "旧标题", description: "旧描述", body: "旧正文" },
			after: { title: "新标题", description: "新描述", body: "新正文" },
			title: "新标题",
			undoToken: "tok-upd",
		});
		const { container, unmount } = render(
			<MemoryToolStep name={MEMORY_TOOL_NAMES.update} args={{ id: "m1" }} state={{ name: MEMORY_TOOL_NAMES.update, args: {}, state: "done", result: JSON.stringify(updatePayload) }} />,
		);
		expect(screen.getByText("已更新记忆")).toBeTruthy();
		fireEvent.click(container.querySelector("button.pw-memory-step-main")!);
		expect(screen.getByText("变更前")).toBeTruthy();
		expect(screen.getByText("变更后")).toBeTruthy();
		expect(screen.getByText("旧正文")).toBeTruthy();
		expect(screen.getByText("新正文")).toBeTruthy();
		expect(screen.getByTestId("memory-step-undo")).toBeTruthy();
		unmount();

		const forgetPayload = makePayload({ op: "forget", body: undefined, undoToken: "tok-forget" });
		render(<MemoryToolStep name={MEMORY_TOOL_NAMES.forget} args={{ id: "m1" }} state={{ name: MEMORY_TOOL_NAMES.forget, args: {}, state: "done", result: JSON.stringify(forgetPayload) }} />);
		expect(screen.getByText("已移除记忆")).toBeTruthy();
		expect(screen.getByTestId("memory-step-undo")).toBeTruthy();
	});

	it("handles rejected saves, read/list operations, failures, and undo failure feedback", async () => {
		const { unmount } = render(
			<MemoryToolStep
				name={MEMORY_TOOL_NAMES.remember}
				args={{ title: "待定" }}
				state={{ name: MEMORY_TOOL_NAMES.remember, args: {}, state: "done", result: JSON.stringify(makePayload({ ok: true, rejected: true, undoToken: undefined })) }}
			/>,
		);
		expect(screen.getByText("已取消保存记忆")).toBeTruthy();
		expect(screen.queryByTestId("memory-step-undo")).toBeNull();
		unmount();

		const disabledView = render(
			<MemoryToolStep
				name={MEMORY_TOOL_NAMES.remember}
				args={{ title: "未启用" }}
				state={{ name: MEMORY_TOOL_NAMES.remember, args: {}, state: "done", isError: true, result: JSON.stringify({ ok: false, op: "remember", disabled: true, error: "Memory is disabled in PiWeb settings." }) }}
			/>,
		);
		expect(disabledView.getByText("记忆功能未启用，未保存")).toBeTruthy();
		expect(disabledView.queryByTestId("memory-step-undo")).toBeNull();
		disabledView.unmount();

		const listEntries = {
			...makePayload({ op: "list", count: 2, undoToken: undefined, description: undefined, body: undefined, title: undefined }),
			entries: [
				{ layer: "project", id: "m1", title: "项目记忆A", description: "摘要A" },
				{ layer: "global", id: "m2", title: "全局记忆B", description: "摘要B" },
			],
		};
		const listView = render(
			<MemoryToolStep name={MEMORY_TOOL_NAMES.list} args={{}} state={{ name: MEMORY_TOOL_NAMES.list, args: {}, state: "done", result: JSON.stringify(listEntries) }} />,
		);
		expect(listView.getByText("已查阅记忆列表")).toBeTruthy();
		fireEvent.click(listView.container.querySelector("button.pw-memory-step-main")!);
		expect(listView.getByText("项目记忆A")).toBeTruthy();
		expect(listView.getByText("全局记忆B")).toBeTruthy();
		expect(listView.queryByTestId("memory-step-undo")).toBeNull();
		listView.unmount();

		const readView = render(
			<MemoryToolStep name={MEMORY_TOOL_NAMES.read} args={{ id: "m9", layer: "global" }} state={{ name: MEMORY_TOOL_NAMES.read, args: {}, state: "done", result: JSON.stringify(makePayload({ op: "read", title: "已读记忆", layer: "global", undoToken: undefined })) }} />,
		);
		expect(readView.getByText("已读取记忆")).toBeTruthy();
		expect(readView.queryByTestId("memory-step-undo")).toBeNull();
		readView.unmount();

		const failView = render(
			<MemoryToolStep name={MEMORY_TOOL_NAMES.update} args={{ id: "bad" }} state={{ name: MEMORY_TOOL_NAMES.update, args: {}, state: "done", isError: true, result: "memory entry not found" }} />,
		);
		expect(failView.getByText("记忆操作失败")).toBeTruthy();
		expect(failView.getByText(/memory entry not found/)).toBeTruthy();
		expect(failView.queryByTestId("memory-step-undo")).toBeNull();
		failView.unmount();

		vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
			new Response(JSON.stringify({ ok: false, error: "撤销令牌已过期" }), { status: 400 }),
		);
		render(
			<MemoryToolStep
				name={MEMORY_TOOL_NAMES.remember}
				args={{ title: "A" }}
				state={{ name: MEMORY_TOOL_NAMES.remember, args: {}, state: "done", result: JSON.stringify(makePayload({ undoToken: "expired" })) }}
			/>,
		);
		fireEvent.click(screen.getByTestId("memory-step-undo"));
		expect((await screen.findByRole("alert")).textContent).toContain("撤销令牌已过期");
		expect((screen.getByTestId("memory-step-undo") as HTMLButtonElement).disabled).toBe(false);
	});
});

describe("Memory i18n dictionaries", () => {
	it("keeps all 5 locales symmetrical on the new memory keys and placeholders", () => {
		const memoryKeys = Object.keys(BASE_DICTS.zh).filter((key) => /memory|Memory/.test(key) && /sumMemory|memoryTool|memoryLayer|memoryUndo|memoryBefore|memoryAfter|memoryExpand/.test(key));
		expect(memoryKeys.length).toBeGreaterThanOrEqual(25);
		const dicts: Record<string, Dict> = { zh: BASE_DICTS.zh, en: BASE_DICTS.en, "zh-Hant": zhHant, ja, ru };
		const placeholders = (value: string) => [...value.matchAll(/\{[a-zA-Z0-9_]+\}/g)].map((m) => m[0]).sort();
		for (const [lang, dict] of Object.entries(dicts)) {
			for (const key of memoryKeys) {
				const value = dict[key as keyof Dict];
				expect(value, `${lang}:${key}`).toBeTruthy();
				expect(placeholders(value), `${lang}:${key}`).toEqual(placeholders(BASE_DICTS.zh[key as keyof Dict]));
			}
		}
		expect(BASE_DICTS.zh.sumMemoryUpdated1).toBe("更新了 {n} 次记忆");
		expect(BASE_DICTS.en.memoryUndo).toBe("Undo");
		expect(zhHant.memoryUndo).toBe("復原");
		expect(ja.memoryUndo).toBe("取り消す");
		expect(ru.memoryUndo).toBe("Отменить");
	});
});
