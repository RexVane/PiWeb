// @vitest-environment jsdom
/**
 * 过程时间轴（Phase Relay / 原位思考穿插 / ActionCluster / 语义命令 / 纯心跳 π 行）验证。
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatWindow } from "@/components/ChatWindow";
import type { ToolCardState } from "@/hooks/usePiWeb";
import {
	LIVE_FRONTIER_KEEP_TAIL,
	LIVE_FRONTIER_MAX_ITEMS,
	buildProcessBlocks,
	countActivity,
	type ProcessItem,
} from "@/lib/process-phases";
import type { WebMessage } from "@/lib/types";

beforeAll(async () => {
	await import("@/components/MarkdownBlock");
}, 20_000);

afterEach(cleanup);

function makeBashItem(key: string, msgIndex: number, command: string): Extract<ProcessItem, { kind: "tool" }> {
	return {
		kind: "tool",
		key,
		msgIndex,
		call: { type: "toolCall", id: `call-${key}`, name: "bash", arguments: { command } },
		state: {
			name: "bash",
			args: { command },
			state: "done",
			result: "ok",
			startedAt: msgIndex * 1000,
			endedAt: msgIndex * 1000 + 2000,
		},
	};
}

describe("buildProcessBlocks relay collapsing", () => {
	it("collapses completed prior phase when next narration begins while streaming", () => {
		const items: ProcessItem[] = [
			{ kind: "think", key: "1-0", msgIndex: 1, text: "Check port 15721 first.", live: false },
			makeBashItem("1-1", 1, "Get-NetTCPConnection -LocalPort 15721"),
			{ kind: "narr", key: "2-0", msgIndex: 2, text: "Found listener, checking logs.", live: false, error: false },
			{ kind: "think", key: "2-1", msgIndex: 2, text: "Now reading config database.", live: true },
		];
		const spanOf = (a: number, b: number) => (b - a + 1) * 2000;
		const blocks = buildProcessBlocks(items, spanOf, { turnLive: true });

		expect(blocks[0].kind).toBe("run");
		if (blocks[0].kind === "run") {
			expect(blocks[0].intentCategories).toEqual(["port_proc"]);
		}
		expect(blocks[1]).toMatchObject({ kind: "item", item: { kind: "narr" } });
		expect(blocks[2]).toMatchObject({ kind: "item", item: { kind: "think", live: true } });
	});

	it("folds earlier prefix items when narration-less streak exceeds frontier threshold", () => {
		const count = LIVE_FRONTIER_MAX_ITEMS + 2;
		const items: ProcessItem[] = Array.from({ length: count }, (_, idx) =>
			makeBashItem(`1-${idx}`, 1, idx % 2 === 0 ? "Get-ChildItem src" : "Get-NetTCPConnection -LocalPort 8080"),
		);
		const blocks = buildProcessBlocks(items, () => 4000, { turnLive: true });

		expect(blocks[0].kind).toBe("run");
		if (blocks[0].kind === "run") {
			expect(blocks[0].items.length).toBe(count - LIVE_FRONTIER_KEEP_TAIL);
		}
		expect(blocks.slice(1).length).toBe(LIVE_FRONTIER_KEEP_TAIL);
		expect(blocks.slice(1).every((b) => b.kind === "item")).toBe(true);
	});
});

describe("ChatWindow process phases UI", () => {
	it("keeps WorkingStep non-expandable without step counters while live thinking streams in place", () => {
		const messages: WebMessage[] = [
			{ role: "user", content: [{ type: "text", text: "check service" }], timestamp: 1_000 },
			{
				role: "assistant",
				content: [{ type: "thinking", thinking: "Inspecting local TCP listeners on port 15721." }],
				timestamp: 2_000,
			},
		];

		const { container } = render(<ChatWindow messages={messages} tools={{}} isStreaming />);

		// Active thinking row renders in-situ with outline brain SVG icon, clickable expansion and live copy
		const thinkStep = container.querySelector('.pw-step[data-kind="think"][data-tone="live"]');
		expect(thinkStep?.querySelectorAll(".pw-icon svg path").length).toBeGreaterThanOrEqual(3);
		expect(thinkStep?.querySelector(".pw-icon svg circle")).toBeNull();
		const thinkBtn = screen.getByRole("button", { name: /正在思考下一步/ });
		expect(container.querySelector(".pw-tail")?.textContent).toContain("15721");
		fireEvent.click(thinkBtn);
		expect(container.querySelector(".pw-think-full")?.textContent).toContain("Inspecting local TCP listeners");

		// Bottom π row stays purely informational and non-expandable with vector PiMark SVG
		const workStep = container.querySelector('.pw-step[data-kind="work"]') as HTMLElement | null;
		expect(workStep).not.toBeNull();
		expect(workStep!.querySelector(".pw-pi svg")).not.toBeNull();
		// The fallback label follows the interface language instead of hardcoded English.
		expect(workStep!.textContent).toContain("工作中…");
		expect(workStep!.querySelector("button")).toBeNull();
		expect(workStep!.textContent).not.toContain("已推进");
		expect(workStep!.textContent).not.toContain("查看实时思路");
	});

	it("relays completed phase into summary header while keeping current phase live", async () => {
		const messages: WebMessage[] = [
			{ role: "user", content: [{ type: "text", text: "diagnose" }], timestamp: 1_000 },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Step one thinking." },
					{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "Get-NetTCPConnection -LocalPort 15721" } },
				],
				timestamp: 2_000,
				durationMs: 3000,
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "First phase found port 15721." },
					{ type: "thinking", thinking: "Now checking directory contents." },
				],
				timestamp: 6_000,
			},
		];
		const tools: Record<string, ToolCardState> = {
			t1: {
				name: "bash",
				args: { command: "Get-NetTCPConnection -LocalPort 15721" },
				state: "done",
				result: "OwningProcess: 9912",
				startedAt: 2_000,
				endedAt: 5_000,
			},
		};

		const { container } = render(<ChatWindow messages={messages} tools={tools} isStreaming />);

		// Prior completed phase collapsed into an activity-stats header with its leading icon; thinking is not counted
		const summaryBtn = container.querySelector(".pw-summary") as HTMLElement | null;
		expect(summaryBtn).not.toBeNull();
		expect(summaryBtn!.textContent).toBe("已执行 1 命令");
		expect(summaryBtn!.textContent).not.toContain("探测端口与进程");
		expect(summaryBtn!.textContent).not.toContain("阶段 1");
		expect(container.querySelector(".pw-step-summary .pw-icon svg")).not.toBeNull();

		// Active phase remains expanded below
		expect(await screen.findByText("First phase found port 15721.", {}, { timeout: 5000 })).toBeTruthy();
		expect(screen.getByRole("button", { name: /正在思考下一步/ })).toBeTruthy();
	});

	it("keeps completed thoughts chronologically interleaved with tool steps inside expanded phase, shows raw commands directly, and keeps raw user ! commands", () => {
		const fullPsCmd = "Get-NetTCPConnection -LocalPort 15721 | Select-Object LocalPort, OwningProcess";
		const messages: WebMessage[] = [
			{ role: "user", content: [{ type: "text", text: "audit proxy" }], timestamp: 0 },
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Alpha thought paragraph one." },
					{ type: "toolCall", id: "t1", name: "bash", arguments: { command: fullPsCmd } },
					{ type: "thinking", thinking: "Beta thought paragraph two." },
					{ type: "thinking", thinking: "Gamma thought paragraph three." },
				],
				timestamp: 1_000,
				durationMs: 4000,
			},
			{
				role: "bashExecution",
				content: [],
				bash: { command: "Get-NetTCPConnection -LocalPort 18080", output: "ok" },
				timestamp: 5_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "Done auditing." }],
				timestamp: 60_000,
				endedAt: 60_000,
			},
		];
		const tools: Record<string, ToolCardState> = {
			t1: {
				name: "bash",
				args: { command: fullPsCmd },
				state: "done",
				result: "LocalPort: 15721",
				startedAt: 1_500,
				endedAt: 3_500,
			},
		};

		const { container } = render(<ChatWindow messages={messages} tools={tools} isStreaming={false} />);

		// Completed turn defaults to collapsed; the header is the turn's activity stats (the user's `!` command is not counted)
		const turnToggle = screen.getByRole("button", { name: "已执行 1 命令" });
		expect(turnToggle.getAttribute("aria-expanded")).toBe("false");
		expect(turnToggle.getAttribute("title")).toBe("已执行 1 命令");
		expect(turnToggle.querySelector(".pw-turn-icon svg")).not.toBeNull();
		expect(turnToggle.textContent).not.toContain("思考");
		expect(turnToggle.textContent).not.toContain("用时");
		expect(turnToggle.querySelector(".pw-cluster")).toBeNull();
		expect(container.querySelector(".pw-turn-body")?.getAttribute("data-collapsed")).toBe("true");

		fireEvent.click(turnToggle);
		expect(turnToggle.getAttribute("aria-expanded")).toBe("true");
		expect(container.querySelector(".pw-turn-body")?.getAttribute("data-collapsed")).toBeNull();

		// A turn with an outside step keeps its group header; the user's `!` bash command stays outside
		const summaryBtn = container.querySelector(".pw-summary") as HTMLElement;
		expect(summaryBtn.textContent).toBe("已执行 1 命令");
		expect(container.querySelector(".pw-step-summary .pw-icon svg")).not.toBeNull();
		expect(screen.getByText("Get-NetTCPConnection -LocalPort 18080")).toBeTruthy();

		// Expanding the group keeps thoughts chronologically interleaved with the command step
		fireEvent.click(summaryBtn);
		const phaseSteps = Array.from(container.querySelectorAll(".pw-phase-body > .pw-step"));
		expect(phaseSteps.map((el) => el.getAttribute("data-kind"))).toEqual(["think", "cmd", "think", "think"]);
		// Several thinking blocks in one message cannot be timed apart, so each row falls back to its first sentence
		expect(phaseSteps[0]!.textContent).toContain("思考");
		expect(phaseSteps[0]!.textContent).not.toContain("持续");

		const firstThinkBtn = screen.getByRole("button", { name: /Alpha thought paragraph one/ });
		fireEvent.click(firstThinkBtn);
		expect(container.querySelector(".pw-think-full")?.textContent).toBe("Alpha thought paragraph one.");

		const cmdStep = phaseSteps[1] as HTMLElement;
		expect(cmdStep.querySelector('.pw-icon[data-badge="exec"] svg')).not.toBeNull();
		expect(cmdStep.textContent).toContain(fullPsCmd);
		expect(cmdStep.textContent).toContain("已执行");

		const toolToggle = cmdStep.querySelector('[role="button"]') as HTMLElement;
		fireEvent.click(toolToggle);
		expect(cmdStep.querySelector(".pw-output .cmdline")?.textContent).toBe(fullPsCmd);
	});

	it("folds write+run debug loops into one group under the turn activity header in original order with file icons and clean +N diffs", () => {
		const tempDir = "/c/Users/guica/AppData/Local/Temp/codex-sniff";
		const scripts = ["devs.py", "capture.py", "peek.py", "analyze.py", "report.py", "reqs.py", "dump.py", "probe.py"];
		const assistantMsgs: WebMessage[] = [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Find the proxy port and inspect config dir." },
					{ type: "toolCall", id: "p1", name: "bash", arguments: { command: 'cd ~/.cc-switch && python -c "\nimport sqlite3, json\nprint(1)\n"' } },
					{ type: "toolCall", id: "p2", name: "bash", arguments: { command: `cd "${tempDir}" && rm -f s*.bin && python devs.py` } },
					{ type: "toolCall", id: "p3", name: "bash", arguments: { command: `python "${tempDir}/devs.py"` } },
				],
				timestamp: 1_000,
				durationMs: 25_000,
			},
			...scripts.map((file, idx): WebMessage => ({
				role: "assistant",
				content: [
					{ type: "thinking", thinking: `Iterate on ${file}` },
					{ type: "toolCall", id: `w-${idx}`, name: "write", arguments: { path: `${tempDir}/${file}`, content: "print('hi')\nprint('ok')\n" } },
					{ type: "toolCall", id: `r-${idx}`, name: "bash", arguments: { command: `python "${tempDir}/${file}"` } },
				],
				timestamp: 30_000 + idx * 10_000,
				durationMs: 8_000,
			})),
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "The probes show in 7 out 11 at 00:55:52 — trailing raw English thought." },
					{ type: "text", text: "最终分析完成。" },
				],
				timestamp: 180_000,
				endedAt: 180_000,
			},
		];

		const tools: Record<string, ToolCardState> = {
			p1: { name: "bash", args: {}, state: "done", result: "ok", startedAt: 1_000, endedAt: 5_000 },
			p2: { name: "bash", args: {}, state: "done", result: "dir", startedAt: 5_000, endedAt: 10_000 },
			p3: { name: "bash", args: {}, state: "done", result: "ok", startedAt: 10_000, endedAt: 15_000 },
		};
		scripts.forEach((file, idx) => {
			tools[`w-${idx}`] = { name: "write", args: { path: `${tempDir}/${file}`, content: "print('hi')\nprint('ok')\n" }, state: "done", startedAt: 30_000 + idx * 10_000, endedAt: 32_000 + idx * 10_000 };
			tools[`r-${idx}`] = { name: "bash", args: { command: `python "${tempDir}/${file}"` }, state: "done", result: "ok", startedAt: 32_000 + idx * 10_000, endedAt: 38_000 + idx * 10_000 };
		});

		const { container } = render(
			<ChatWindow
				messages={[{ role: "user", content: [{ type: "text", text: "抓包分析" }], timestamp: 0 }, ...assistantMsgs]}
				tools={tools}
				isStreaming={false}
			/>,
		);

		// Collapsed by default after completion; the header is the whole turn's activity stats (3 probes + 8 runs, 8 distinct files)
		const turnToggle = screen.getByRole("button", { name: "已执行 11 命令，已修改 8 文件" });
		expect(turnToggle.getAttribute("title")).toBe("已执行 11 命令，已修改 8 文件");
		expect(container.querySelector(".pw-turn-body")?.getAttribute("data-collapsed")).toBe("true");
		fireEvent.click(turnToggle);
		expect(container.querySelector(".pw-turn-body")?.getAttribute("data-collapsed")).toBeNull();

		const turnBody = container.querySelector(".pw-turn-body-inner")!;
		// The whole turn is a single group, so the header is the group head: one click reveals the rows, no second stats line
		expect(turnBody.querySelectorAll(".pw-summary")).toHaveLength(0);

		// Edits sit inside the group in chronological order with row icon, file-type icon + bare file name, +2 lines and duration
		const phaseSteps = Array.from(turnBody.querySelectorAll(".pw-phase-body > .pw-step"));
		const expectedKinds = ["think", "cmd", "cmd", "cmd", ...scripts.flatMap(() => ["think", "write", "cmd"]), "think"];
		expect(phaseSteps.map((el) => el.getAttribute("data-kind"))).toEqual(expectedKinds);
		const writes = phaseSteps.filter((el) => el.getAttribute("data-kind") === "write");
		expect(writes).toHaveLength(scripts.length);
		expect(writes[0]!.querySelector(".pw-icon svg")).not.toBeNull();
		const chip = writes[0]!.querySelector(".pw-arg-file")!;
		expect(chip.querySelector("img.pw-file-icon")?.getAttribute("src")).toMatch(/^\/file-icons\/.*\.svg$/);
		expect(chip.textContent).toBe("devs.py");
		expect(chip.getAttribute("title")).toBe(`${tempDir}/devs.py`);
		// The Temp path only remains inside the run commands, compacted
		expect(turnBody.textContent).toContain("Temp/codex-sniff/");
		expect(turnBody.textContent).not.toContain("/cTemp/");
		expect(turnBody.textContent).not.toContain("/c/Users/guica/AppData/Local/Temp");
		expect(turnBody.querySelectorAll(".pw-phase-diff .pw-add")).toHaveLength(scripts.length);
		expect(turnBody.querySelectorAll(".pw-phase-diff .pw-del")).toHaveLength(0);
		expect(turnBody.textContent).not.toContain("已删除");
		expect(turnBody.textContent).not.toContain("−0");

		// A message with a single thinking block and no prose lends its generation time to that block
		expect(phaseSteps[0]!.textContent).toContain("持续 25s");
		expect(phaseSteps[4]!.textContent).toContain("持续 8s");

		// Command formatting and the trailing thought of the final message are preserved in place
		expect(turnBody.textContent).toContain('cd ~/.cc-switch && python -c "import sqlite3, json …"');
		expect(turnBody.textContent).toContain("· 4L");
		expect(turnBody.textContent).not.toContain("行脚本");
		expect(turnBody.textContent).toContain("The probes show in 7 out 11");
	});

	it("keeps pure code exploration consolidated and folds a successful edit into the same group as a modified file", () => {
		const exploreItems: ProcessItem[] = [
			...Array.from({ length: 14 }, (_, idx) =>
				makeBashItem(
					`s-${idx}`,
					1 + idx,
					idx % 2 === 0
						? `rg -n -C 30 "activatedOnRegistration" src/components`
						: `Get-ChildItem -Path src/agent -Filter *.ts`,
				),
			),
			{
				kind: "tool",
				key: "w-loader",
				msgIndex: 15,
				call: { type: "toolCall", id: "w-loader", name: "write", arguments: { path: "Temp/loader_test.mjs", content: "console.log(1)\n" } },
				state: { name: "write", args: { path: "Temp/loader_test.mjs", content: "console.log(1)\n" }, state: "done", startedAt: 15000, endedAt: 16000 },
			},
			makeBashItem("r-loader", 16, "node Temp/loader_test.mjs"),
			makeBashItem("s-after-1", 17, `rg -n -g "*.ts" "disabledPackages" src/lib/route.ts`),
			makeBashItem("s-after-2", 18, `Get-Content web-resources.json -TotalCount 60`),
		];

		const blocks = buildProcessBlocks(exploreItems, () => 4000, { turnLive: false });
		// A successful edit belongs to the surrounding exploration group in place (like ZCode) and counts as a modified file
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toMatchObject({ kind: "run", closed: true, cmds: 17, writes: 1, writtenFiles: ["loader_test.mjs"] });
		expect(blocks[0]).toMatchObject({ kind: "run", activity: { inspected: 0, executed: 17, modified: 1 } });
		if (blocks[0].kind === "run") {
			expect(blocks[0].items.map((item) => item.key).slice(14, 17)).toEqual(["w-loader", "r-loader", "s-after-1"]);
			expect(blocks[0].intentTargets.map((t) => t.target)).toContain("activatedOnRegistration");
			expect(blocks[0].intentTargets.map((t) => t.target).join(" ")).not.toMatch(/\b30\b|\*\.ts|\*/);
		}
	});

	it("keeps failed and cancelled edits outside groups and out of the modified count", () => {
		const edit = (key: string, state: Partial<ToolCardState>): Extract<ProcessItem, { kind: "tool" }> => ({
			kind: "tool",
			key,
			msgIndex: 1,
			call: { type: "toolCall", id: key, name: "edit", arguments: { path: "src/a.ts", oldText: "a", newText: "b" } },
			state: { name: "edit", args: { path: "src/a.ts" }, state: "done", ...state },
		});
		const blocks = buildProcessBlocks(
			[makeBashItem("c1", 1, "npm test"), edit("e-failed", { isError: true, result: "oldText not found" }), edit("e-cancelled", { isError: true, result: "AbortError" })],
			() => 4000,
			{ turnLive: false },
		);
		// Failures stay visible on their own rows; the lone successful command before them is not folded behind a header either
		expect(blocks.map((b) => (b.kind === "item" ? `item:${b.item.key}` : "run"))).toEqual(["item:c1", "item:e-failed", "item:e-cancelled"]);
	});

	it("counts activity: reads / searches / web lookups as inspected, commands as executed, distinct edited paths as modified", () => {
		const tool = (key: string, name: string, args: Record<string, unknown>, state: Partial<ToolCardState> = {}): Extract<ProcessItem, { kind: "tool" }> => ({
			kind: "tool",
			key,
			msgIndex: 1,
			call: { type: "toolCall", id: key, name, arguments: args },
			state: { name, args, state: "done", result: "ok", ...state },
		});
		const items: ProcessItem[] = [
			tool("c1", "bash", { command: "npm test" }),
			tool("r1", "read", { path: "src/a.ts" }),
			tool("g1", "grep", { pattern: "summar", path: "src" }),
			tool("e1", "edit", { path: "src/a.ts" }),
			tool("e2", "edit", { path: "src/a.ts", oldText: "x", newText: "y" }),
			tool("w1", "write", { path: "docs/new.md", content: "hi" }),
			// The same file name in another directory is a different file
			tool("w2", "write", { path: "other/new.md", content: "hi" }),
			// Failed calls, the user's `!` commands and skill reads are not the model's accomplished work
			tool("c-bad", "bash", { command: "false" }, { isError: true, result: "exit 1" }),
			{ ...tool("c-user", "bash", { command: "git status" }), badge: "!" },
			tool("r-skill", "read", { path: "C:\\Users\\demo\\.agents\\skills\\plan-review\\SKILL.md" }),
			{ kind: "think", key: "t1", msgIndex: 1, text: "plan", live: false },
		];
		expect(countActivity(items)).toEqual({ inspected: 2, executed: 1, modified: 3 });
	});

	it("keeps the live frontier prefix group open with present-tense stats until the turn ends", () => {
		const count = LIVE_FRONTIER_MAX_ITEMS + 2;
		const items: ProcessItem[] = Array.from({ length: count }, (_, idx) => makeBashItem(`1-${idx}`, 1, "Get-ChildItem src"));
		const [live] = buildProcessBlocks(items, () => 4000, { turnLive: true });
		expect(live).toMatchObject({ kind: "run", closed: false, activity: { executed: count - LIVE_FRONTIER_KEEP_TAIL } });
		const [done] = buildProcessBlocks(items, () => 4000, { turnLive: false });
		expect(done).toMatchObject({ kind: "run", closed: true, activity: { executed: count } });
	});

	it("renders a lone successful step in place instead of wrapping a one-row group", () => {
		const lone = makeBashItem("c1", 1, "ls");
		expect(buildProcessBlocks([lone], () => 1000, { turnLive: false })).toEqual([{ kind: "item", item: lone }]);
	});

	it("renders aligned single-icon summary headers with a clean failure callout while preserving step order", () => {
		const targetPath = "~/.pi/agent/npm/node_modules/@juicesharp/rpiv-todo/todo-overlay.ts";
		const winPkgDir = "C:\\Users\\guica\\.pi\\agent\\npm\\node_modules\\@juicesharp\\rpiv-todo";
		const psErr = [
			"Line |",
			'   2 | ... Host "---"; Select-String -Path "C:\\Users\\guica\\.pi\\agent\\npm\\node_mo ...',
			"     |                        ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~",
			`     | Cannot find path '${winPkgDir}' because it does not exist.`,
			"",
			"Command exited with code 1",
		].join("\n");

		const assistantMsgs: WebMessage[] = [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Inspect plugin files first" },
					{ type: "toolCall", id: "r_ok", name: "read", arguments: { path: "src/app/globals.css" } },
					{ type: "toolCall", id: "g_ok", name: "grep", arguments: { pattern: "rpiv-todo", path: "src" } },
					{ type: "thinking", thinking: "Try fallback location next" },
				],
				timestamp: 1_000,
				durationMs: 4_000,
			},
			{
				role: "assistant",
				content: [
					{ type: "text", text: "面板没出来，先继续排查。" },
					{ type: "toolCall", id: "r1", name: "read", arguments: { path: targetPath } },
					{ type: "toolCall", id: "b1", name: "bash", arguments: { command: `Select-String -Path "${winPkgDir}" -Pattern list` } },
				],
				timestamp: 6_000,
				durationMs: 6_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "未能读取该目录。" }],
				timestamp: 13_000,
				endedAt: 13_000,
			},
		];

		const tools: Record<string, ToolCardState> = {
			r_ok: {
				name: "read",
				args: { path: "src/app/globals.css" },
				state: "done",
				result: "/* ok */",
				startedAt: 1_500,
				endedAt: 2_500,
			},
			g_ok: {
				name: "grep",
				args: { pattern: "rpiv-todo", path: "src" },
				state: "done",
				result: "no match",
				startedAt: 2_500,
				endedAt: 4_000,
			},
			r1: {
				name: "read",
				args: { path: targetPath },
				state: "done",
				isError: true,
				result: `ENOENT: no such file or directory, access '${winPkgDir}\\todo-overlay.ts'`,
				startedAt: 6_500,
				endedAt: 8_000,
			},
			b1: {
				name: "bash",
				args: { command: `Select-String -Path "${winPkgDir}" -Pattern list` },
				state: "done",
				isError: true,
				result: psErr,
				startedAt: 8_000,
				endedAt: 11_000,
			},
		};

		const { container } = render(
			<ChatWindow
				messages={[{ role: "user", content: [{ type: "text", text: "查一下 rpiv-todo" }], timestamp: 0 }, ...assistantMsgs]}
				tools={tools}
				isStreaming={false}
			/>,
		);

		const turnToggle = screen.getByRole("button", { name: "已查阅 2 项" });
		expect(turnToggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(turnToggle);

		const turnBody = container.querySelector(".pw-turn-body-inner");
		expect(turnBody).not.toBeNull();

		// Pre-narration phase collapses into its stats header (read + grep = 2 inspected, thinking not counted); failed tools stay outside
		const summaryBtn = turnBody!.querySelector(".pw-summary") as HTMLElement | null;
		expect(summaryBtn).not.toBeNull();
		expect(summaryBtn!.textContent).toBe("已查阅 2 项");
		expect(turnBody!.querySelector(".pw-cluster")).toBeNull();
		expect(turnBody!.querySelector(".pw-step-summary .pw-icon svg")).not.toBeNull();

		fireEvent.click(summaryBtn!);
		const stepEls = Array.from(turnBody!.querySelectorAll(".pw-phase-body > .pw-step"));
		expect(stepEls.map((el) => el.getAttribute("data-kind"))).toEqual(["think", "read", "search", "think"]);
		expect(stepEls[1]!.querySelector(".pw-icon svg")).not.toBeNull();
		// File rows show the file-type icon and the bare file name; the full path is kept for hover
		const readChip = stepEls[1]!.querySelector(".pw-arg-file")!;
		expect(readChip.querySelector("img.pw-file-icon")?.getAttribute("src")).toMatch(/^\/file-icons\/.*\.svg$/);
		expect(readChip.textContent).toBe("globals.css");
		expect(readChip.getAttribute("title")).toBe("src/app/globals.css");
		expect(stepEls[2]!.querySelector(".pw-icon svg")).not.toBeNull();
		const stepTexts = stepEls.map((el) => el.textContent ?? "");
		expect(stepTexts[0]).toContain("思考");
		expect(stepTexts[0]).toContain("Inspect plugin files first");
		expect(stepTexts[1]).toContain("已读取");
		expect(stepTexts[2]).toContain("已搜索");
		// Pattern and scope stay two separated tokens instead of collapsing into one path-looking string
		expect(stepEls[2]!.querySelector(".pw-arg-search")?.textContent).toBe("rpiv-todo · src");
		expect(stepTexts[3]).toContain("Try fallback location next");

		// Failed steps stay outside phase summaries with far-left alert icons, inline status heads, and borderless note rails
		const turnText = turnBody!.textContent ?? "";
		expect(turnBody!.querySelector(".pw-narr")).not.toBeNull();
		expect(turnBody!.querySelectorAll('.pw-step[data-tone="fail"] .pw-icon svg').length).toBe(2);
		expect(turnBody!.querySelectorAll(".pw-result[data-failed='true']").length).toBe(2);
		const failedToolSteps = Array.from(turnBody!.querySelectorAll('.pw-step[data-tone="fail"]'));
		expect(failedToolSteps).toHaveLength(2);
		// A failed read keeps the file row (type icon + name) with the full path on hover
		const failedChip = failedToolSteps[0]!.querySelector(".pw-arg-file")!;
		expect(failedChip.textContent).toBe("todo-overlay.ts");
		expect(failedChip.getAttribute("title")).toBe(targetPath);
		// Single-line failed read step does not attach a redundant raw toggle button
		expect(failedToolSteps[0]!.querySelector('[role="button"]')).toBeNull();
		// Failed bash command keeps a clickable toggle that expands .pw-output .cmdline inline
		const bashToggle = failedToolSteps[1]!.querySelector('[role="button"]') as HTMLElement | null;
		expect(bashToggle).not.toBeNull();
		fireEvent.click(bashToggle!);
		expect(failedToolSteps[1]!.querySelector(".pw-output .cmdline")?.textContent).toContain("Select-String");

		expect(turnText).toContain("失败 · 退出码 1");
		expect(turnText).toContain("Cannot find path '~/.pi/agent/npm/node_modules/@juicesharp/rpiv-todo' because it does not exist.");
		expect(turnText).not.toContain("Line |");
		expect(turnText).not.toContain("~~~~");
		expect(turnBody!.querySelector(".pw-rail")).toBeNull();
		expect(turnText).not.toContain("⎿");
	});

	it("renders timed-out/failed short commands directly in order and avoids redundant .cmdline and blank gaps", () => {
		const assistantMsgs: WebMessage[] = [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "Try first echo command." },
					{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "echo stop" } },
					{ type: "thinking", thinking: "Wait, echo stop timed out; try last." },
					{ type: "toolCall", id: "b2", name: "bash", arguments: { command: 'echo "last"' } },
					{ type: "thinking", thinking: "Now check a passing command." },
					{ type: "toolCall", id: "b3", name: "bash", arguments: { command: "echo ok" } },
				],
				timestamp: 1_000,
				durationMs: 12_000,
			},
			{
				role: "assistant",
				content: [{ type: "text", text: "测试结束。" }],
				timestamp: 15_000,
				endedAt: 15_000,
			},
		];
		const tools: Record<string, ToolCardState> = {
			b1: { name: "bash", args: { command: "echo stop" }, state: "done", isError: true, result: "stop\n\n\nCommand timed out after 2 seconds" },
			b2: { name: "bash", args: { command: 'echo "last"' }, state: "done", isError: true, result: "last\n\n\n\nCommand timed out after 2 seconds" },
			b3: { name: "bash", args: { command: "echo ok" }, state: "done", result: "ok" },
		};

		const { container } = render(
			<ChatWindow
				messages={[{ role: "user", content: [{ type: "text", text: "测试命令" }], timestamp: 0 }, ...assistantMsgs]}
				tools={tools}
				isStreaming={false}
			/>,
		);

		// The two timed-out commands are not counted as executed; only the passing one is
		const turnToggle = screen.getByRole("button", { name: "已执行 1 命令" });
		expect(turnToggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(turnToggle);

		const turnBody = container.querySelector(".pw-turn-body-inner")!;
		const failedCmds = Array.from(turnBody.querySelectorAll('.pw-step[data-kind="cmd"][data-tone="fail"]'));
		expect(failedCmds).toHaveLength(2);

		const secondCmd = failedCmds[1]!;
		const toggle = secondCmd.querySelector('[role="button"]') as HTMLElement;
		fireEvent.click(toggle);
		expect(secondCmd.querySelector(".pw-output .cmdline")).toBeNull();
		const outputPreText = secondCmd.querySelector(".pw-output pre")?.textContent ?? "";
		expect(outputPreText).toBe("last\n\nCommand timed out after 2 seconds");
	});

	it("splits subsequent assistant turns after a final answer instead of merging behind the previous result", () => {
		const initialAnswer: WebMessage = {
			role: "assistant",
			id: "prev-final",
			content: [{ type: "text", text: "上一轮结论完成。" }],
			stopReason: "stop",
			timestamp: 2_000,
			endedAt: 5_000,
		};
		const followUpTool: WebMessage = {
			role: "assistant",
			id: "goal-step-1",
			content: [
				{ type: "thinking", thinking: "Continue goal verification next." },
				{ type: "toolCall", id: "e-next", name: "edit", arguments: { path: "src/app.ts", oldText: "a", newText: "b" } },
			],
			stopReason: "toolUse",
			timestamp: 6_000,
			durationMs: 2_000,
		};
		const followUpAborted: WebMessage = {
			role: "assistant",
			id: "goal-abort",
			content: [],
			stopReason: "aborted",
			timestamp: 8_000,
		};
		const followUpDone: WebMessage = {
			role: "assistant",
			id: "goal-final",
			content: [{ type: "text", text: "自动续跑完成。" }],
			stopReason: "stop",
			timestamp: 10_000,
			endedAt: 10_000,
		};
		const tools: Record<string, ToolCardState> = {
			"e-next": {
				name: "edit",
				args: { path: "src/app.ts" },
				state: "done",
				patch: "@@ -1,1 +1,1 @@\n-a\n+b\n",
				startedAt: 6_500,
				endedAt: 7_500,
			},
		};
		const baseMessages: WebMessage[] = [
			{ role: "user", id: "u1", content: [{ type: "text", text: "开始" }], timestamp: 1_000 },
			initialAnswer,
		];

		const { container, rerender } = render(
			<ChatWindow messages={[...baseMessages, followUpTool, followUpAborted]} tools={tools} isStreaming={false} />,
		);

		// First turn's final answer remains outside in its own FinalAnswer block rather than merged into follow-up steps
		let finalBlocks = Array.from(container.querySelectorAll('[data-role="assistant"]'));
		expect(finalBlocks).toHaveLength(1);
		expect(finalBlocks[0]!.textContent).toContain("上一轮结论完成。");
		expect(finalBlocks[0]!.textContent).not.toContain("Continue goal verification");
		const processTurns = Array.from(container.querySelectorAll(".pw-turn"));
		expect(processTurns).toHaveLength(1);
		// The aborted follow-up keeps its edit folded behind the group's stats instead of a bare file row
		expect(processTurns[0]!.textContent).toContain("已修改 1 文件");
		expect(processTurns[0]!.textContent).not.toContain("上一轮结论完成。");

		// When the follow-up round finishes with its own final answer, it defaults to collapsed; a single-group turn
		// opens straight onto its rows: a timed thinking row and the edit's file name + line counts
		rerender(<ChatWindow messages={[...baseMessages, followUpTool, followUpDone]} tools={tools} isStreaming={false} />);
		finalBlocks = Array.from(container.querySelectorAll('[data-role="assistant"]'));
		expect(finalBlocks).toHaveLength(2);
		expect(finalBlocks[0]!.textContent).toContain("上一轮结论完成。");
		expect(finalBlocks[1]!.textContent).toContain("自动续跑完成。");
		expect(container.querySelector(".pw-turn-body")?.getAttribute("data-collapsed")).toBe("true");
		fireEvent.click(screen.getByRole("button", { name: "已修改 1 文件" }));
		expect(container.querySelector(".pw-turn-body")?.getAttribute("data-collapsed")).toBeNull();
		const bodyText = container.querySelector(".pw-turn-body-inner")!.textContent!;
		expect(bodyText).toContain("app.ts");
		expect(bodyText).not.toContain("src/app.ts");
		expect(container.querySelector(".pw-phase-diff")?.textContent).toBe("+1−1");
		const thinkRow = screen.getByRole("button", { name: /^思考\s*持续 2s$/ });
		fireEvent.click(thinkRow);
		expect(container.querySelector(".pw-think-full")?.textContent).toBe("Continue goal verification next.");
	});
});
