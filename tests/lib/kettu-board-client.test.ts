import { afterEach, describe, expect, it, vi } from "vitest";
import { BOARD_DICTS, translateBoard, type BoardI18nKey } from "@/i18n-board";
import { BOARD_SECTION_IDS, type BoardGitSummary, type BoardStatusItem } from "@/lib/contracts/kettu-refresh";
import {
	BOARD_ARTIFACT_PREVIEW_LIMIT,
	BOARD_RAIL_DEFAULT_WIDTH,
	BOARD_RAIL_MAX_WIDTH,
	BOARD_RAIL_MIN_WIDTH,
	BOARD_STATUS_LIMIT,
	EMPTY_GIT_SUMMARY,
	basenameOfPath,
	buildAgentsRollup,
	buildArtifactsRollup,
	buildGitRollup,
	buildStatusRollup,
	buildTerminalsRollup,
	clampRailWidth,
	collectFinishedTools,
	deriveBoardGitSummary,
	diffModeForGitFile,
	encodeSessionId,
	fetchBoardGitInfo,
	fetchBoardPayload,
	fetchBoardSessionMessages,
	formatRelativeAgo,
	formatTokenCount,
	gitKindBadge,
	isDefaultBoardOrder,
	isStatusItemSettled,
	lastMeaningfulLine,
	moveBoardSectionOrder,
	normalizeTimestamp,
	parseRailWidth,
	partitionArtifacts,
	partitionBoardItems,
	partitionStatusItems,
	partitionTerminals,
	runBoardGitAction,
	shouldAutoPeekDrawer,
	shortenDisplayPath,
	sortBoardStatusItems,
	statusItemIconTone,
	statusItemLabelTone,
	stripAnsiAndClean,
	truncateText,
} from "@/lib/kettu-board-client";
import type { OverviewGitFile, OverviewOutputItem, OverviewToolSnapshot } from "@/lib/overview-data";
import type { TerminalInfo } from "@/lib/terminal-types";

function makeStatusItem(overrides: Partial<BoardStatusItem> & { key: string }): BoardStatusItem {
	return {
		kind: "pull",
		number: 1,
		title: "PR",
		url: "https://github.com/o/r/pull/1",
		stateLabel: "就绪",
		tone: "success",
		updatedAt: 1_000,
		priority: 0,
		...overrides,
	};
}

function makeTerminal(overrides: Partial<TerminalInfo> & { id: string }): TerminalInfo {
	return {
		sessionPath: "/scope",
		title: "终端",
		shell: { path: "/bin/bash", name: "bash", args: [] },
		cwd: "/repo",
		cols: 80,
		rows: 24,
		state: "running",
		exitCode: null,
		...overrides,
	};
}

function makeGitFile(path: string, kind: OverviewGitFile["kind"] = "modified"): OverviewGitFile {
	return { path, indexStatus: " ", workStatus: "M", kind };
}

describe("stripAnsiAndClean / lastMeaningfulLine", () => {
	it("removes CSI color codes, OSC titles and control characters", () => {
		const raw = "\x1b]0;window title\x07\x1b[1;32mPASS\x1b[0m \x1b[31mFAIL\x1b[0m\x07";
		expect(stripAnsiAndClean(raw)).toBe("PASS FAIL");
	});

	it("resolves carriage-return overwrites to the last written segment", () => {
		expect(stripAnsiAndClean("progress 10%\rprogress 55%\rprogress 100%\nnext")).toBe("progress 100%\nnext");
		expect(stripAnsiAndClean("done\r\n")).toBe("done\n");
	});

	it("returns the last non-empty meaningful line, trimmed and truncated", () => {
		const screen = "\x1b[32m✓ built\x1b[0m\r\n\r\n   \r\n  npm   run   dev  \r\n\r\n";
		expect(lastMeaningfulLine(screen)).toBe("npm run dev");
		expect(lastMeaningfulLine("\x1b[31merror:\x1b[0m   something   failed\r\n")).toBe("error: something failed");
		expect(lastMeaningfulLine("   \n\t\n")).toBe("");
		expect(lastMeaningfulLine("x".repeat(200))).toHaveLength(120);
		expect(lastMeaningfulLine("x".repeat(200)).endsWith("…")).toBe(true);
	});

	it("truncateText keeps total length within limit", () => {
		expect(truncateText("abcdef", 4)).toBe("abc…");
		expect(truncateText("abc", 4)).toBe("abc");
		expect(truncateText("abc", 0)).toBe("");
	});
});

describe("path and number formatting", () => {
	it("basenameOfPath handles Windows and POSIX separators", () => {
		expect(basenameOfPath("D:\\workspace\\demo-app\\")).toBe("demo-app");
		expect(basenameOfPath("/repo/demo")).toBe("demo");
		expect(basenameOfPath("")).toBe("");
	});

	it("shortenDisplayPath collapses home prefix and deep paths", () => {
		expect(shortenDisplayPath("D:\\workspace\\demo-app")).toBe("D:\\workspace\\demo-app");
		expect(shortenDisplayPath("/repo/demo")).toBe("/repo/demo");
		expect(shortenDisplayPath("C:\\Users\\demo\\AppData\\Local\\Temp\\x\\repo")).toBe("~\\…\\x\\repo");
		expect(shortenDisplayPath("/home/me/a/b/c/d")).toBe("~/…/c/d");
		expect(shortenDisplayPath("")).toBe("");
	});

	it("formatTokenCount compacts thousands and millions", () => {
		expect(formatTokenCount(0)).toBe("0");
		expect(formatTokenCount(999)).toBe("999");
		expect(formatTokenCount(24_000)).toBe("24K");
		expect(formatTokenCount(16_384)).toBe("16.4K");
		expect(formatTokenCount(200_000)).toBe("200K");
		expect(formatTokenCount(1_000_000)).toBe("1M");
		expect(formatTokenCount(1_500_000)).toBe("1.5M");
		expect(formatTokenCount(null)).toBe("—");
	});
});

describe("partitionBoardItems / status / terminals / artifacts", () => {
	it("keeps active items up to limit, folds overflow and settled items, and supports single-layer fallback", () => {
		const items = [1, 2, 3, 4].map((n) => ({ id: `i${n}`, settled: false, priority: false }));
		const result = partitionBoardItems(items, { limit: 2, isSettled: (x) => x.settled, isPriority: (x) => x.priority });
		expect(result.active.map((x) => x.id)).toEqual(["i1", "i2"]);
		expect(result.folded.map((x) => x.id)).toEqual(["i3", "i4"]);
		expect(result.hasMore).toBe(true);
		expect(result.singleLayer).toBe(false);

		const onlySettled = partitionBoardItems([{ id: "a", settled: true }, { id: "b", settled: true }], { isSettled: (x) => x.settled });
		expect(onlySettled.active).toEqual([]);
		expect(onlySettled.folded).toHaveLength(2);
		expect(onlySettled.singleLayer).toBe(true);
		expect(onlySettled.hasMore).toBe(false);

		const priority = partitionBoardItems(
			[
				{ id: "low", p: false },
				{ id: "high", p: true },
			],
			{ limit: 1, isPriority: (x) => x.p },
		);
		expect(priority.active.map((x) => x.id)).toEqual(["high"]);
		expect(priority.folded.map((x) => x.id)).toEqual(["low"]);
	});

	it("sorts status items by priority then updatedAt and folds merged / closed items", () => {
		const items: BoardStatusItem[] = [
			makeStatusItem({ key: "old", priority: 1, updatedAt: 100 }),
			makeStatusItem({ key: "new", priority: 1, updatedAt: 300 }),
			makeStatusItem({ key: "urgent", priority: 5, updatedAt: 50 }),
			makeStatusItem({ key: "merged", priority: 99, updatedAt: 999, tone: "merged", stateLabel: "已合并" }),
			makeStatusItem({ key: "closed", priority: 98, updatedAt: 998, tone: "neutral", stateLabel: "closed" }),
		];
		expect(sortBoardStatusItems(items).map((x) => x.key)).toEqual(["merged", "closed", "urgent", "new", "old"]);
		expect(isStatusItemSettled(items[3]!)).toBe(true);
		expect(isStatusItemSettled(items[4]!)).toBe(true);
		expect(isStatusItemSettled(items[0]!)).toBe(false);

		const result = partitionStatusItems(items, 2);
		expect(result.active.map((x) => x.key)).toEqual(["urgent", "new"]);
		expect(result.folded.map((x) => x.key)).toEqual(["old", "merged", "closed"]);
		expect(result.hasMore).toBe(true);
	});

	it("limits active status items to BOARD_STATUS_LIMIT by default and single-layers when only merged items exist", () => {
		const many = Array.from({ length: BOARD_STATUS_LIMIT + 2 }, (_, index) =>
			makeStatusItem({ key: `pr-${index}`, priority: 10 - index, updatedAt: 1000 + index }),
		);
		const result = partitionStatusItems(many);
		expect(result.active).toHaveLength(BOARD_STATUS_LIMIT);
		expect(result.folded).toHaveLength(2);

		const mergedOnly = partitionStatusItems([makeStatusItem({ key: "m", tone: "merged", stateLabel: "已合并" })]);
		expect(mergedOnly.singleLayer).toBe(true);
	});

	it("partitions terminals: ongoing (active command first) in main, ended in drawer with failures first", () => {
		const terminals: TerminalInfo[] = [
			makeTerminal({ id: "idle", state: "running", startedAt: 300 }),
			makeTerminal({ id: "busy", state: "running", processName: "npm", startedAt: 100 }),
			makeTerminal({ id: "ok-exit", state: "exited", exitCode: 0, startedAt: 200 }),
			makeTerminal({ id: "bad-exit", state: "exited", exitCode: 2, startedAt: 150 }),
			makeTerminal({ id: "failed", state: "failed", error: "spawn failed", startedAt: 50 }),
		];
		const result = partitionTerminals(terminals);
		expect(result.active.map((t) => t.id)).toEqual(["busy", "idle"]);
		expect(result.folded.map((t) => t.id)).toEqual(["bad-exit", "failed", "ok-exit"]);
		expect(result.failedCount).toBe(2);
		expect(result.hasMore).toBe(true);
		expect(result.singleLayer).toBe(false);

		const endedOnly = partitionTerminals([makeTerminal({ id: "done", state: "exited", exitCode: 0 })]);
		expect(endedOnly.singleLayer).toBe(true);
		expect(endedOnly.hasMore).toBe(false);
	});

	it("partitions artifacts with preview limit and no single-layer for overflow", () => {
		const items: OverviewOutputItem[] = Array.from({ length: BOARD_ARTIFACT_PREVIEW_LIMIT + 3 }, (_, index) => ({
			path: `src/f${index}.ts`,
			fileName: `f${index}.ts`,
			dirPath: "src",
			writtenInSession: false,
		}));
		const result = partitionArtifacts(items);
		expect(result.active).toHaveLength(BOARD_ARTIFACT_PREVIEW_LIMIT);
		expect(result.folded).toHaveLength(3);
		expect(result.hasMore).toBe(true);
		expect(result.singleLayer).toBe(false);
		expect(partitionArtifacts([]).singleLayer).toBe(false);
	});
});

describe("collectFinishedTools / shouldAutoPeekDrawer", () => {
	it("collects done top-level tools sorted by endedAt desc and limits count", () => {
		const tools: Record<string, OverviewToolSnapshot> = {
			a: { name: "bash", args: { command: "npm test" }, state: "done", startedAt: 100, endedAt: 500 },
			b: { name: "read", args: { path: "src/a.ts" }, state: "done", isError: true, startedAt: 200, endedAt: 900 },
			c: { name: "bash", args: { command: "running" }, state: "running", startedAt: 1000 },
			d: { name: "read", args: { path: "nested" }, state: "done", parentId: "c", startedAt: 100, endedAt: 2000 },
		};
		const list = collectFinishedTools(tools, 10);
		expect(list.map((t) => t.id)).toEqual(["b", "a"]);
		expect(list[0]).toMatchObject({ name: "read", detail: "src/a.ts", isError: true, durationMs: 700 });
		expect(list[1]).toMatchObject({ detail: "npm test", isError: false, durationMs: 400 });
		expect(collectFinishedTools(tools, 1)).toHaveLength(1);
	});

	it("orders cold-session tools without endedAt/startedAt most-recent-first and keeps timestamped tools ahead", () => {
		const coldTools: Record<string, OverviewToolSnapshot> = {
			c1: { name: "read", args: { path: "src/first.ts" }, state: "done" },
			c2: { name: "grep", args: { pattern: "needle" }, state: "done" },
			c3: { name: "bash", args: { command: "npm test" }, state: "done" },
			c4: { name: "edit", args: { path: "src/latest.ts" }, state: "done" },
		};
		const coldList = collectFinishedTools(coldTools, 2);
		expect(coldList.map((t) => t.id)).toEqual(["c4", "c3"]);
		expect(coldList.every((t) => t.durationMs === undefined)).toBe(true);
		expect(collectFinishedTools(coldTools, 10).map((t) => `${t.id}:${t.detail}`)).toEqual([
			"c4:src/latest.ts",
			"c3:npm test",
			"c2:needle",
			"c1:src/first.ts",
		]);

		const mixedTools: Record<string, OverviewToolSnapshot> = {
			coldOld: { name: "read", args: { path: "old.ts" }, state: "done" },
			coldNew: { name: "read", args: { path: "new.ts" }, state: "done" },
			zeroTs: { name: "bash", args: { command: "echo 0" }, state: "done", endedAt: 0 },
			liveTie1: { name: "bash", args: { command: "first" }, state: "done", startedAt: 900, endedAt: 1000 },
			liveTie2: { name: "bash", args: { command: "second" }, state: "done", startedAt: 950, endedAt: 1000 },
		};
		expect(collectFinishedTools(mixedTools, 10).map((t) => t.id)).toEqual([
			"liveTie2",
			"liveTie1",
			"zeroTs",
			"coldNew",
			"coldOld",
		]);
	});

	it("auto-peeks only when an item moves from active to folded, drawer is closed, untouched and not single-layer", () => {
		// 运行中的 b 刚结束：上一帧在主区、这一帧进了折叠区 → 自动 peek
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: ["a", "b"],
				prevFoldedKeys: ["x"],
				nextFoldedKeys: ["x", "b"],
				drawerOpen: false,
				userTouched: false,
				singleLayer: false,
			}),
		).toBe(true);
		// 首次数据加载（上一帧主区为空）不自动 peek
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: [],
				prevFoldedKeys: [],
				nextFoldedKeys: ["a", "b"],
				drawerOpen: false,
				userTouched: false,
				singleLayer: false,
			}),
		).toBe(false);
		// 已在折叠区的键保持不变
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: ["a"],
				prevFoldedKeys: ["a"],
				nextFoldedKeys: ["a"],
				drawerOpen: false,
				userTouched: false,
				singleLayer: false,
			}),
		).toBe(false);
		// 首帧还没有上一帧基线
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: null,
				prevFoldedKeys: null,
				nextFoldedKeys: ["a"],
				drawerOpen: false,
				userTouched: false,
				singleLayer: false,
			}),
		).toBe(false);
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: ["a"],
				prevFoldedKeys: [],
				nextFoldedKeys: ["a"],
				drawerOpen: true,
				userTouched: false,
				singleLayer: false,
			}),
		).toBe(false);
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: ["a"],
				prevFoldedKeys: [],
				nextFoldedKeys: ["a"],
				drawerOpen: false,
				userTouched: true,
				singleLayer: false,
			}),
		).toBe(false);
		expect(
			shouldAutoPeekDrawer({
				prevActiveKeys: ["a"],
				prevFoldedKeys: [],
				nextFoldedKeys: ["a"],
				drawerOpen: false,
				userTouched: false,
				singleLayer: true,
			}),
		).toBe(false);
	});
});

describe("board order helpers", () => {
	it("moves sections before/after targets and detects default order", () => {
		const order = [...BOARD_SECTION_IDS];
		expect(moveBoardSectionOrder(order, "artifacts", "git", false)).toEqual(["artifacts", "git", "agents", "terminals", "status"]);
		expect(moveBoardSectionOrder(order, "git", "terminals", true)).toEqual(["agents", "terminals", "git", "status", "artifacts"]);
		expect(moveBoardSectionOrder(order, "git", "git", true)).toEqual(order);
		expect(isDefaultBoardOrder(order)).toBe(true);
		expect(isDefaultBoardOrder(["git", "agents", "terminals", "artifacts", "status"])).toBe(false);
	});
});

describe("rollup builders", () => {
	it("builds git, agents, terminals, status and artifacts rollups", () => {
		const cleanGit: BoardGitSummary = {
			available: true,
			isRepo: true,
			root: "/repo",
			branch: "main",
			upstream: "origin/main",
			ahead: 0,
			behind: 0,
			detached: false,
			changesCount: 0,
			insertions: 0,
			deletions: 0,
		};
		const gitLabels = { clean: "干净", changes: "{n} 改动", noRepo: "非 Git 仓库" };
		expect(buildGitRollup(cleanGit, true, gitLabels)).toBe("干净");
		expect(buildGitRollup({ ...cleanGit, changesCount: 3 }, true, gitLabels)).toBe("3 改动");
		expect(buildGitRollup(cleanGit, false, gitLabels)).toBe("非 Git 仓库");
		expect(buildGitRollup({ ...cleanGit, isRepo: false }, true, gitLabels)).toBe("非 Git 仓库");

		const agentLabels = { idle: "空闲", attention: "{n} 待答", running: "{n} 运行中", ended: "已结束 · {n}" };
		expect(buildAgentsRollup({ attentionCount: 1, runningCount: 2, endedCount: 3 }, agentLabels)).toBe("1 待答 · 2 运行中");
		expect(buildAgentsRollup({ attentionCount: 0, runningCount: 0, endedCount: 3 }, agentLabels)).toBe("已结束 · 3");
		expect(buildAgentsRollup({ attentionCount: 0, runningCount: 0, endedCount: 0 }, agentLabels)).toBe("空闲");

		const termLabels = { idle: "无终端", running: "{n} 运行中", ended: "已结束 · {n}" };
		expect(buildTerminalsRollup({ activeCount: 2, endedCount: 1 }, termLabels)).toBe("2 运行中");
		expect(buildTerminalsRollup({ activeCount: 0, endedCount: 1 }, termLabels)).toBe("已结束 · 1");
		expect(buildTerminalsRollup({ activeCount: 0, endedCount: 0 }, termLabels)).toBe("无终端");

		const statusLabels = { none: "暂无 PR / Issue", open: "{n} 打开", settled: "{n} 已归档" };
		expect(buildStatusRollup([], statusLabels)).toBe("暂无 PR / Issue");
		expect(
			buildStatusRollup(
				[
					makeStatusItem({ key: "a" }),
					makeStatusItem({ key: "b", tone: "merged", stateLabel: "已合并" }),
				],
				statusLabels,
			),
		).toBe("1 打开 · 1 已归档");

		const artLabels = { none: "暂无产物", count: "{n} 个产物" };
		expect(buildArtifactsRollup({ total: 0 }, artLabels)).toBe("暂无产物");
		expect(buildArtifactsRollup({ total: 7 }, artLabels)).toBe("7 个产物");
	});
});

describe("git summary and status mappings", () => {
	it("prefers board git summary when it is a repo, otherwise derives from /api/git files", () => {
		const boardGit: BoardGitSummary = {
			available: true,
			isRepo: true,
			root: "/repo",
			branch: "main",
			upstream: "origin/main",
			ahead: 1,
			behind: 2,
			detached: false,
			changesCount: 4,
			insertions: 12,
			deletions: 3,
		};
		expect(deriveBoardGitSummary(boardGit, null)).toBe(boardGit);

		const files = [makeGitFile("a.ts"), makeGitFile("b.ts", "untracked")];
		const derived = deriveBoardGitSummary(
			{ ...boardGit, isRepo: false, available: true },
			{
				available: true,
				isRepo: true,
				root: "/repo",
				branch: "dev",
				files,
				counts: { total: 2, conflicts: 0, staged: 0, unstaged: 2, untracked: 1 },
				insertions: 14,
				deletions: 6,
				ahead: 1,
			},
		);
		expect(derived).toMatchObject({ isRepo: true, branch: "dev", changesCount: 2, insertions: 14, deletions: 6, ahead: 1, behind: 0 });

		// 旧服务端缺少 counts / insertions / deletions 时退回 files.length 与 0
		const legacy = deriveBoardGitSummary(null, { available: true, isRepo: true, root: "/repo", branch: "dev", files });
		expect(legacy).toMatchObject({ changesCount: 2, insertions: 0, deletions: 0 });

		// counts.total 优先于 files.length（状态读取失败时 files 为空但 counts 仍在）
		const withCounts = deriveBoardGitSummary(null, { available: true, isRepo: true, root: "/repo", branch: "dev", files: [], counts: { total: 5 } });
		expect(withCounts.changesCount).toBe(5);

		const none = deriveBoardGitSummary(null, null);
		expect(none).toMatchObject({ isRepo: false, changesCount: 0 });

		const notRepo = deriveBoardGitSummary(null, { available: true, isRepo: false, root: null });
		expect(notRepo.isRepo).toBe(false);
	});

	it("infers diff mode and artifact badge letters", () => {
		expect(diffModeForGitFile({ kind: "untracked", indexStatus: " ", workStatus: "?" })).toBe("untracked");
		expect(diffModeForGitFile({ kind: "modified", indexStatus: "M", workStatus: " " })).toBe("staged");
		expect(diffModeForGitFile({ kind: "modified", indexStatus: "M", workStatus: "M" })).toBe("worktree");
		expect(gitKindBadge("modified")).toBe("M");
		expect(gitKindBadge("added")).toBe("A");
		expect(gitKindBadge("deleted")).toBe("D");
		expect(gitKindBadge("untracked")).toBe("U");
		expect(gitKindBadge("renamed")).toBe("R");
		expect(gitKindBadge("conflict")).toBe("!");
		expect(gitKindBadge(undefined)).toBe("");
	});

	it("maps status tones for PR and issue rows", () => {
		expect(statusItemIconTone(makeStatusItem({ key: "m", tone: "merged", stateLabel: "已合并" }))).toBe("merged");
		expect(statusItemIconTone(makeStatusItem({ key: "p", tone: "success" }))).toBe("success");
		expect(statusItemIconTone(makeStatusItem({ key: "p2", tone: "draft" }))).toBe("draft");
		expect(statusItemIconTone(makeStatusItem({ key: "i", kind: "issue", tone: "info" }))).toBe("success");
		expect(statusItemIconTone(makeStatusItem({ key: "i2", kind: "issue", tone: "neutral" }))).toBe("neutral");
		expect(statusItemLabelTone(makeStatusItem({ key: "p", tone: "warn" }))).toBe("warn");
	});
});

describe("relative time and rail width", () => {
	it("formats relative ago and normalizes second-based timestamps", () => {
		const labels = { justNow: "刚刚", minutesAgo: "{n}分钟前", hoursAgo: "{n}小时前", daysAgo: "{n}天前" };
		const now = 1_800_000_000_000;
		expect(normalizeTimestamp(1_700_000_000)).toBe(1_700_000_000_000);
		expect(normalizeTimestamp(1_700_000_000_000)).toBe(1_700_000_000_000);
		expect(normalizeTimestamp(0)).toBe(0);
		expect(formatRelativeAgo(now - 10_000, now, labels)).toBe("刚刚");
		expect(formatRelativeAgo(now - 5 * 60_000, now, labels)).toBe("5分钟前");
		expect(formatRelativeAgo(now - 3 * 3_600_000, now, labels)).toBe("3小时前");
		expect(formatRelativeAgo(now - 2 * 86_400_000, now, labels)).toBe("2天前");
		expect(formatRelativeAgo(0, now, labels)).toBe("");
	});

	it("clamps and parses rail width within bounds", () => {
		expect(clampRailWidth(100)).toBe(BOARD_RAIL_MIN_WIDTH);
		expect(clampRailWidth(9999)).toBe(BOARD_RAIL_MAX_WIDTH);
		expect(clampRailWidth(Number.NaN)).toBe(BOARD_RAIL_DEFAULT_WIDTH);
		expect(parseRailWidth(null)).toBe(BOARD_RAIL_DEFAULT_WIDTH);
		expect(parseRailWidth("bad")).toBe(BOARD_RAIL_DEFAULT_WIDTH);
		expect(parseRailWidth("400")).toBe(400);
		expect(parseRailWidth("50")).toBe(BOARD_RAIL_MIN_WIDTH);
	});

	it("encodes session path ids as base64url without padding", () => {
		expect(encodeSessionId("/repo/demo.jsonl")).toBe("L3JlcG8vZGVtby5qc29ubA");
		expect(encodeSessionId("a/b?c")).not.toMatch(/[+/=]/);
	});
});

describe("board i18n dictionaries", () => {
	it("provides every key in all five languages", () => {
		const keys = Object.keys(BOARD_DICTS.zh) as BoardI18nKey[];
		for (const lang of ["zh", "en", "zh-Hant", "ja", "ru"] as const) {
			for (const key of keys) {
				const value = BOARD_DICTS[lang][key];
				expect(typeof value, `${lang}.${key}`).toBe("string");
				expect(value.length, `${lang}.${key}`).toBeGreaterThan(0);
			}
		}
	});

	it("translates and interpolates placeholders", () => {
		expect(translateBoard("zh", "changesCount", { n: 3 })).toBe("3 处改动");
		expect(translateBoard("en", "changesCount", { n: 3 })).toBe("3 changes");
		expect(translateBoard("ja", "boardTitle")).toBe("ボード");
		expect(translateBoard("ru", "boardTitle")).toBe("Доска");
		expect(translateBoard("zh-Hant", "boardTitle")).toBe("看板");
		expect(translateBoard("zh", "sectionAgents")).toBe("智能体活动");
		expect(translateBoard("en", "sectionAgents")).toBe("Agent activity");
		expect(translateBoard("zh-Hant", "sectionAgents")).toBe("智慧體活動");
		expect(translateBoard("ja", "sectionAgents")).toBe("エージェント活動");
		expect(translateBoard("ru", "sectionAgents")).toBe("Активность агента");
	});
});

describe("API client wrappers", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("adds force=1 to /api/board only when explicitly requested", async () => {
		const calls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				calls.push(String(input));
				return { ok: true, status: 200, json: async () => ({ success: true, data: { git: EMPTY_GIT_SUMMARY, items: [], fetchedAt: 1 } }) };
			}),
		);
		const plain = await fetchBoardPayload("/repo/demo");
		const forced = await fetchBoardPayload("/repo/demo", { force: true });
		expect(plain.ok).toBe(true);
		expect(forced.ok).toBe(true);
		expect(calls).toEqual(["/api/board?cwd=%2Frepo%2Fdemo", "/api/board?cwd=%2Frepo%2Fdemo&force=1"]);
	});

	it("reads /api/git and /api/sessions/[id] envelopes consistently and degrades on failures", async () => {
		const calls: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				calls.push(url);
				if (url.startsWith("/api/git")) {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								available: true,
								isRepo: true,
								root: "/repo",
								branch: "main",
								upstream: "origin/main",
								ahead: 2,
								behind: 1,
								detached: false,
								files: [],
								counts: { total: 0, conflicts: 0, staged: 0, unstaged: 0, untracked: 0 },
								insertions: 5,
								deletions: 2,
								commits: [],
							},
						}),
					};
				}
				if (url.startsWith("/api/sessions/")) {
					if (url.includes(encodeSessionId("/sessions/missing.jsonl"))) {
						return { ok: false, status: 404, json: async () => ({ success: false, error: "session not found" }) };
					}
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: { cwd: "/repo", name: "demo", messages: [{ role: "user", content: [] }], historyPage: { total: 1 } },
						}),
					};
				}
				return { ok: false, status: 500, json: async () => ({ success: false, error: "boom" }) };
			}),
		);

		const git = await fetchBoardGitInfo("/repo");
		expect(git.ok).toBe(true);
		expect(git.data).toMatchObject({ branch: "main", insertions: 5, deletions: 2, counts: { total: 0 } });
		expect(calls[0]).toBe("/api/git?cwd=%2Frepo");

		const messages = await fetchBoardSessionMessages("/sessions/demo.jsonl");
		expect(messages).toEqual([{ role: "user", content: [] }]);
		expect(calls[1]).toBe(`/api/sessions/${encodeSessionId("/sessions/demo.jsonl")}`);
		expect(encodeSessionId("/sessions/demo.jsonl")).toMatch(/^[A-Za-z0-9_-]+$/);

		// 会话不存在 / 接口失败：返回空数组而不是抛错
		expect(await fetchBoardSessionMessages("/sessions/missing.jsonl")).toEqual([]);
		// 空 cwd / sessionPath 不发请求
		const before = calls.length;
		expect((await fetchBoardPayload("")).ok).toBe(false);
		expect((await fetchBoardGitInfo("")).ok).toBe(false);
		expect(await fetchBoardSessionMessages("")).toEqual([]);
		expect(calls).toHaveLength(before);
	});

	it("posts pull / push actions to /api/git with { action, cwd } and surfaces server errors", async () => {
		const posts: Array<{ url: string; body: unknown; method: string }> = [];
		let failNext = false;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				posts.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")), method: String(init?.method) });
				if (failNext) return { ok: false, status: 409, json: async () => ({ success: false, error: "no upstream" }) };
				return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
			}),
		);
		expect(await runBoardGitAction("/repo/demo", "pull")).toEqual({ ok: true });
		expect(await runBoardGitAction("/repo/demo", "push")).toEqual({ ok: true });
		expect(posts).toEqual([
			{ url: "/api/git", body: { action: "pull", cwd: "/repo/demo" }, method: "POST" },
			{ url: "/api/git", body: { action: "push", cwd: "/repo/demo" }, method: "POST" },
		]);
		failNext = true;
		expect(await runBoardGitAction("/repo/demo", "push")).toEqual({ ok: false, error: "no upstream" });
	});
});
