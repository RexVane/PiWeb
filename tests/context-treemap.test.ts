import { describe, expect, it } from "vitest";
import { buildContextTreemapModel, buildWaffleCells, squarifyTreemap } from "@/lib/context-treemap";
import type { EffectiveContextResponse } from "@/lib/effective-context";

describe("squarifyTreemap", () => {
	it("preserves total area and keeps all rectangles within container bounds", () => {
		const layout = squarifyTreemap([
			{ id: "a", value: 60 },
			{ id: "b", value: 25 },
			{ id: "c", value: 10 },
			{ id: "d", value: 5 },
		], 100, 100);

		expect(layout).toHaveLength(4);
		let totalArea = 0;
		for (const rect of layout) {
			expect(rect.x).toBeGreaterThanOrEqual(0);
			expect(rect.y).toBeGreaterThanOrEqual(0);
			expect(rect.w).toBeGreaterThan(0);
			expect(rect.h).toBeGreaterThan(0);
			expect(rect.x + rect.w).toBeLessThanOrEqual(100.0001);
			expect(rect.y + rect.h).toBeLessThanOrEqual(100.0001);
			totalArea += rect.w * rect.h;
		}
		expect(totalArea).toBeCloseTo(10000, 4);
	});

	it("returns empty array for empty or non-positive items", () => {
		expect(squarifyTreemap([], 100, 100)).toEqual([]);
		expect(squarifyTreemap([{ id: "zero", value: 0 }, { id: "neg", value: -5 }], 100, 100)).toEqual([]);
	});
});

describe("buildContextTreemapModel", () => {
	it("groups context items into 5 semantic groups, aggregates read files & tool results, places compacted under conversation, and computes cache & trend", () => {
		const readItems = Array.from({ length: 8 }, (_, idx) => ({
			id: `output:read:${idx}`,
			category: "output" as const,
			title: "read",
			subtitle: `/repo/src/file-${idx}.ts`,
			chars: (10 - idx) * 100,
			content: "x",
		}));

		const data: EffectiveContextResponse = {
			cold: false,
			categories: {
				system: [{ id: "system:main", category: "system", title: "System Prompt", chars: 4000, content: "sys" }],
				builtin: [
					{ id: "builtin:bash:0", category: "builtin", title: "bash", chars: 800, content: "bash" },
					{ id: "builtin:read:1", category: "builtin", title: "read", chars: 900, content: "read" },
				],
				custom: [],
				memory: [{ id: "memory:injected", category: "memory", title: "AGENTS.md", chars: 1200, content: "mem" }],
				skills: [{ id: "skills:injected", category: "skills", title: "Skills", chars: 600, content: "skills" }],
				user: [{ id: "user:1", category: "user", title: "", turn: 1, chars: 500, content: "hi" }],
				text: [{ id: "text:1", category: "text", title: "", turn: 1, chars: 1500, content: "hello" }],
				thinking: [{ id: "thinking:1", category: "thinking", title: "", turn: 1, chars: 1000, content: "think" }],
				call: [{ id: "call:1", category: "call", title: "bash", chars: 300, content: "{}" }],
				output: [
					...readItems,
					{ id: "output:bash:1", category: "output", title: "bash", chars: 5000, content: "ok" },
					{ id: "output:bash:2", category: "output", title: "bash", chars: 3000, content: "ok2" },
				],
				compacted: [{ id: "compacted:0", category: "compacted", title: "Compacted", tag: "compaction", chars: 2000, content: "summary" }],
			},
			totals: {
				system: 4000,
				builtin: 1700,
				custom: 0,
				memory: 1200,
				skills: 600,
				user: 500,
				text: 1500,
				thinking: 1000,
				call: 300,
				output: 8000 + readItems.reduce((s, r) => s + r.chars, 0),
				compacted: 2000,
			},
		};

		const model = buildContextTreemapModel({
			data,
			usedTokens: 120000,
			contextWindow: 500000,
			messages: [
				{ role: "user", content: [{ type: "text", text: "q1" }] },
				{ role: "assistant", content: [], stopReason: "stop", usage: { input: 1000, cacheRead: 9000, cacheWrite: 0 } },
				{ role: "user", content: [{ type: "text", text: "q2" }] },
				{ role: "assistant", content: [], stopReason: "stop", usage: { input: 500, cacheRead: 119000, cacheWrite: 500 } },
			],
		});

		expect(model.usedTokens).toBe(120000);
		expect(model.usedTokensSource).toBe("measured");
		expect(model.freeTokens).toBe(380000);
		expect(model.usedPercent).toBeCloseTo(24, 6);
		expect(model.health).toBe("healthy");
		expect(model.freeRect).not.toBeNull();
		expect(model.freeRect!.x).toBeCloseTo(Math.pow(0.24, 0.35) * 100, 4);

		// Cache hit from last valid assistant usage: 119000 / 120000 = 99%
		expect(model.cache.reported).toBe(true);
		expect(model.cache.hitPercent).toBe(99);
		expect(model.cache.cachedTokens).toBe(119000);
		expect(model.cache.addedTokens).toBe(1000);

		// Session trend: 2 turns, 2 requests
		expect(model.trend.turns).toBe(2);
		expect(model.trend.requests).toBe(2);
		expect(model.trend.points.map((p) => p.tokens)).toEqual([10000, 120000]);

		// 5 semantic groups laid out strictly in semantic order (not sorted by size descending)
		expect(model.groups.map((g) => g.key)).toEqual(["system", "tools", "files", "toolResults", "conversation"]);
		for (let i = 1; i < model.groups.length; i += 1) {
			const prev = model.groups[i - 1].rect;
			const curr = model.groups[i].rect;
			const rightOf = curr.x >= prev.x + prev.w - 0.01;
			const below = curr.y >= prev.y + prev.h - 0.01;
			expect(rightOf || below).toBe(true);
		}
		expect(model.groups[model.groups.length - 1].rect.x).toBeGreaterThan(model.groups[0].rect.x);
		expect(model.allBlocks.map((b) => b.group)).toEqual([
			"system", "system", "system",
			"tools",
			"files", "files", "files", "files", "files", "files", "files", "files",
			"toolResults",
			"conversation", "conversation",
		]);

		// Files: 8 distinct files merged into ONE single treemap tile ("files:all"), individual files preserved in allBlocks
		const filesGroup = model.groups.find((g) => g.key === "files")!;
		expect(filesGroup.blocks).toHaveLength(1);
		expect(filesGroup.blocks[0].id).toBe("files:all");
		expect(filesGroup.blocks[0].count).toBe(8);
		expect(filesGroup.blocks[0].subItems).toHaveLength(8);
		const fileRows = model.allBlocks.filter((b) => b.group === "files");
		expect(fileRows).toHaveLength(8);
		expect(fileRows.every((b) => b.tileId === "files:all")).toBe(true);
		expect(fileRows.some((b) => b.label === "file-0.ts" && b.sublabel === "/repo/src")).toBe(true);

		// ToolResults: bash call + 2 bash outputs -> merged into ONE single treemap tile ("toolResults:all"),
		// while individual tool rows remain preserved in allBlocks
		const toolResultsGroup = model.groups.find((g) => g.key === "toolResults")!;
		expect(toolResultsGroup.blocks).toHaveLength(1);
		expect(toolResultsGroup.blocks[0].id).toBe("toolResults:all");
		expect(toolResultsGroup.blocks[0].isGroupTile).toBe(true);
		expect(toolResultsGroup.blocks[0].count).toBe(3);
		expect(toolResultsGroup.blocks[0].chars).toBe(8300);
		expect(toolResultsGroup.blocks[0].subItems).toHaveLength(1);
		expect(toolResultsGroup.blocks[0].subItems![0].label).toBe("bash");
		const toolRows = model.allBlocks.filter((b) => b.group === "toolResults");
		expect(toolRows).toHaveLength(1);
		expect(toolRows[0].label).toBe("bash");
		expect(toolRows[0].count).toBe(3);
		expect(toolRows[0].chars).toBe(8300);
		expect(toolRows[0].tileId).toBe("toolResults:all");

		// Conversation includes turn 1 (user+text+thinking) AND compacted summary (not in system)
		const convGroup = model.groups.find((g) => g.key === "conversation")!;
		expect(convGroup.blocks.some((b) => b.turn === 1 && b.chars === 3000)).toBe(true);
		expect(convGroup.blocks.some((b) => b.primaryCategory === "compacted" && b.chars === 2000)).toBe(true);

		const sysGroup = model.groups.find((g) => g.key === "system")!;
		expect(sysGroup.blocks.some((b) => b.primaryCategory === "compacted")).toBe(false);

		// itemsById & allBlocks keep uncollapsed items accessible for detail inspection
		expect(model.itemsById["output:bash:1"]?.content).toBe("ok");
		expect(model.allBlocks.length).toBeGreaterThan(model.blocks.length);

		// Waffle cells sum to 400 and allocate ~76% to free space
		const cells = buildWaffleCells(model, 400);
		expect(cells).toHaveLength(400);
		const freeCells = cells.filter((c) => c.group === "free").length;
		expect(freeCells).toBeGreaterThan(290);
		expect(freeCells).toBeLessThan(315);
	});

	it("marks cache as unreported when provider reports zero cacheRead and zero cacheWrite, and reports 0% when cacheWrite > 0", () => {
		const emptyData: EffectiveContextResponse = {
			cold: false,
			categories: {
				system: [{ id: "system:main", category: "system", title: "System Prompt", chars: 1000, content: "sys" }],
				builtin: [], custom: [], memory: [], skills: [], user: [], text: [], thinking: [], call: [], output: [], compacted: [],
			},
			totals: { system: 1000, builtin: 0, custom: 0, memory: 0, skills: 0, user: 0, text: 0, thinking: 0, call: 0, output: 0, compacted: 0 },
		};

		const unreported = buildContextTreemapModel({
			data: emptyData,
			usedTokens: 12000,
			contextWindow: 128000,
			lastUsage: { input: 12000, output: 300, cacheRead: 0, cacheWrite: 0 },
		});
		expect(unreported.cache.reported).toBe(false);
		expect(unreported.cache.hitPercent).toBeNull();
		expect(unreported.cache.totalInputTokens).toBe(12000);

		const firstWrite = buildContextTreemapModel({
			data: emptyData,
			usedTokens: 12000,
			contextWindow: 128000,
			lastUsage: { input: 7000, output: 300, cacheRead: 0, cacheWrite: 5000 },
		});
		expect(firstWrite.cache.reported).toBe(true);
		expect(firstWrite.cache.hitPercent).toBe(0);
		expect(firstWrite.cache.cacheWriteTokens).toBe(5000);
		expect(firstWrite.cache.addedTokens).toBe(12000);
	});

	it("folds 50+ turns cleanly without sliver tiles (< 18px) while preserving allBlocks", () => {
		const userItems = Array.from({ length: 50 }, (_, idx) => ({
			id: `user:${idx + 1}`,
			category: "user" as const,
			title: "",
			turn: idx + 1,
			chars: 120 + (idx % 7) * 80,
			content: `第 ${idx + 1} 轮用户问题内容`,
		}));
		const textItems = Array.from({ length: 50 }, (_, idx) => ({
			id: `text:${idx + 1}`,
			category: "text" as const,
			title: "",
			turn: idx + 1,
			chars: 240 + (idx % 5) * 100,
			content: `第 ${idx + 1} 轮助手回复内容`.repeat(3),
		}));
		const data: EffectiveContextResponse = {
			cold: false,
			categories: {
				system: [{ id: "system:main", category: "system", title: "System Prompt", chars: 3000, content: "sys".repeat(1000) }],
				builtin: [], custom: [], memory: [], skills: [],
				user: userItems,
				text: textItems,
				thinking: [], call: [], output: [], compacted: [],
			},
			totals: {
				system: 3000, builtin: 0, custom: 0, memory: 0, skills: 0,
				user: userItems.reduce((s, x) => s + x.chars, 0),
				text: textItems.reduce((s, x) => s + x.chars, 0),
				thinking: 0, call: 0, output: 0, compacted: 0,
			},
		};
		const model = buildContextTreemapModel({
			data,
			usedTokens: 80000,
			contextWindow: 200000,
			viewport: { width: 1000, height: 320 },
		});
		const convGroup = model.groups.find((g) => g.key === "conversation")!;
		expect(convGroup.blocks.length).toBeLessThanOrEqual(11);
		expect(convGroup.blocks.some((b) => b.isEarlierTurns || b.isGroupTile || b.isOther)).toBe(true);
		for (const block of model.blocks) {
			expect(Math.min(block.pxRect.w, block.pxRect.h)).toBeGreaterThanOrEqual(17.99);
			expect(block.rect.x).toBeGreaterThanOrEqual(-0.001);
			expect(block.rect.y).toBeGreaterThanOrEqual(-0.001);
			expect(block.rect.x + block.rect.w).toBeLessThanOrEqual(100.01);
			expect(block.rect.y + block.rect.h).toBeLessThanOrEqual(100.01);
		}
		expect(model.allBlocks.filter((b) => b.group === "conversation")).toHaveLength(50);
	});

	it("keeps tiny semantic groups >= 18px on both sides even beside a giant group", () => {
		const data: EffectiveContextResponse = {
			cold: false,
			categories: {
				system: [{ id: "system:main", category: "system", title: "System Prompt", chars: 50, content: "tiny system prompt text" }],
				builtin: [], custom: [], memory: [], skills: [], user: [], text: [], thinking: [], call: [],
				output: [{ id: "output:bash:0", category: "output", title: "bash", chars: 200000, content: "x".repeat(200000) }],
				compacted: [],
			},
			totals: { system: 50, builtin: 0, custom: 0, memory: 0, skills: 0, user: 0, text: 0, thinking: 0, call: 0, output: 200000, compacted: 0 },
		};
		const model = buildContextTreemapModel({
			data,
			usedTokens: 52000,
			contextWindow: 200000,
			viewport: { width: 960, height: 320 },
		});
		const sysBlock = model.blocks.find((b) => b.group === "system")!;
		expect(sysBlock).toBeDefined();
		expect(Math.min(sysBlock.pxRect.w, sysBlock.pxRect.h)).toBeGreaterThanOrEqual(17.99);
	});

	it("prefers authoritative server data.usage for real tokens, cache, trend, and median headroom even when client messages are empty", () => {
		const data: EffectiveContextResponse = {
			cold: false,
			categories: {
				system: [{ id: "system:main", category: "system", title: "System Prompt", chars: 4000, content: "system" }],
				builtin: [], custom: [], memory: [], skills: [], user: [], text: [], thinking: [], call: [], output: [], compacted: [],
			},
			totals: { system: 4000, builtin: 0, custom: 0, memory: 0, skills: 0, user: 0, text: 0, thinking: 0, call: 0, output: 0, compacted: 0 },
			usage: {
				lastUsage: { input: 2000, output: 500, cacheRead: 38000, cacheWrite: 0 },
				measuredInputTokens: 40000,
				turns: 4,
				requestPoints: [
					{ index: 1, tokens: 10000, input: 10000, cacheRead: 0, cacheWrite: 0, turn: 1 },
					{ index: 2, tokens: 20000, input: 2000, cacheRead: 18000, cacheWrite: 0, turn: 2 },
					{ index: 3, tokens: 30000, input: 2000, cacheRead: 28000, cacheWrite: 0, turn: 3 },
					{ index: 4, tokens: 40000, input: 2000, cacheRead: 38000, cacheWrite: 0, turn: 4 },
				],
			},
		};
		const model = buildContextTreemapModel({
			data,
			usedTokens: null,
			contextWindow: 200000,
			messages: [],
		});
		expect(model.usedTokens).toBe(40000);
		expect(model.usedTokensSource).toBe("measured");
		expect(model.cache.reported).toBe(true);
		expect(model.cache.hitPercent).toBe(95);
		expect(model.cache.cachedTokens).toBe(38000);
		expect(model.trend.turns).toBe(4);
		expect(model.trend.requests).toBe(4);
		expect(model.remainingRequestsEstimate).toBe(16);
	});

	it("orders conversation treemap turns chronologically by send order and folds only oldest prefix", () => {
		const sizes = [80, 90, 2220, 4100, 120, 850, 110, 980, 720, 2600, 950, 900, 910, 1920];
		const userItems = sizes.map((chars, idx) => ({
			id: `user:${idx + 1}`,
			category: "user" as const,
			title: "",
			turn: idx + 1,
			chars,
			content: `turn ${idx + 1}`,
		}));
		const data: EffectiveContextResponse = {
			cold: false,
			categories: {
				system: [{ id: "system:main", category: "system", title: "System Prompt", chars: 1200, content: "sys" }],
				builtin: [], custom: [], memory: [], skills: [],
				user: userItems,
				text: [], thinking: [], call: [], output: [], compacted: [],
			},
			totals: {
				system: 1200, builtin: 0, custom: 0, memory: 0, skills: 0,
				user: sizes.reduce((s, x) => s + x, 0),
				text: 0, thinking: 0, call: 0, output: 0, compacted: 0,
			},
		};
		const model = buildContextTreemapModel({
			data,
			usedTokens: 16000,
			contextWindow: 100000,
			viewport: { width: 960, height: 320 },
		});
		const convBlocks = model.groups.find((g) => g.key === "conversation")!.blocks;
		expect(convBlocks.length).toBeGreaterThan(1);

		const directTurns = convBlocks.filter((b) => typeof b.turn === "number").map((b) => b.turn!);
		expect(directTurns).toEqual([...directTurns].sort((a, b) => a - b));
		if (convBlocks[0].isEarlierTurns) {
			expect(convBlocks[0].id).toBe("conv:earlier");
			expect(directTurns[0]).toBe(convBlocks[0].count + 1);
		}
		for (let i = 1; i < convBlocks.length; i += 1) {
			const prev = convBlocks[i - 1].pxRect;
			const curr = convBlocks[i].pxRect;
			expect(curr.y).toBeGreaterThanOrEqual(prev.y - 0.01);
			if (Math.abs(curr.y - prev.y) < 0.01) {
				expect(curr.x).toBeGreaterThanOrEqual(prev.x - 0.01);
			}
		}
		for (const block of convBlocks) {
			expect(Math.min(block.pxRect.w, block.pxRect.h)).toBeGreaterThanOrEqual(17.99);
		}
	});
});
