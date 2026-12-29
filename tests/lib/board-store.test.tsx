// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { BOARD_SECTION_IDS } from "@/lib/contracts/kettu-refresh";
import { normalizeBoardOrder } from "@/lib/board-store";

const STORAGE_KEY = "piweb.boardState.v2";

/** 每次拿到全新的 board-store 模块实例（模块级状态从当前 localStorage 重新加载）。 */
async function freshStore() {
	vi.resetModules();
	return import("@/lib/board-store");
}

beforeEach(() => {
	localStorage.clear();
	vi.resetModules();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
});

it("upgrades the legacy drawer board without losing its order or the next explicit placement", async () => {
	localStorage.setItem("piweb.boardState.v1", JSON.stringify({ boardPlacement: "side", sectionOrder: ["status"], collapsedSections: { agents: true } }));
	const store = await freshStore();
	expect(store.getBoardStoreState().boardPlacement).toBe("floating");
	expect(store.getBoardStoreState().sectionOrder[0]).toBe("status");
	expect(store.getBoardStoreState().collapsedSections.agents).toBe(true);
	store.getBoardStoreState().setBoardPlacement("side");
	expect((await freshStore()).getBoardStoreState().boardPlacement).toBe("side");
});

describe("normalizeBoardOrder", () => {
	it("returns the default order for non-array input", () => {
		for (const input of [null, undefined, "git", 42, {}, { 0: "git" }]) {
			expect(normalizeBoardOrder(input)).toEqual([...BOARD_SECTION_IDS]);
		}
	});

	it("dedupes duplicates, drops unknown / non-string items and appends missing sections in default order", () => {
		expect(
			normalizeBoardOrder(["terminals", "git", "terminals", "nope", 42, null, { id: "agents" }, "git", "terminals"]),
		).toEqual(["terminals", "git", "agents", "status", "artifacts"]);
		expect(normalizeBoardOrder(["artifacts", "artifacts"])).toEqual(["artifacts", "git", "agents", "terminals", "status"]);
		expect(normalizeBoardOrder([])).toEqual([...BOARD_SECTION_IDS]);
	});

	it("keeps a valid complete order untouched and always returns all five sections", () => {
		const reordered = ["artifacts", "status", "terminals", "agents", "git"];
		expect(normalizeBoardOrder(reordered)).toEqual(reordered);
		expect(normalizeBoardOrder(reordered)).toHaveLength(BOARD_SECTION_IDS.length);
		expect(new Set(normalizeBoardOrder(["git", "git", "git"])).size).toBe(BOARD_SECTION_IDS.length);
	});
});

describe("board store persistence", () => {
	it("sanitizes corrupted persisted state: dedupes order, drops unknown ids, completes sections and filters flags", async () => {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({
				boardPlacement: "bogus",
				floatingBoardOpen: "yes",
				sectionOrder: ["terminals", "git", "terminals", "nope", 42, null, { id: "agents" }, "terminals"],
				collapsedSections: { git: true, agents: "true", bogus: true, terminals: false, status: 1 },
				moreDrawerOpen: { status: true, unknown: true },
			}),
		);
		const store = await freshStore();
		const state = store.getBoardStoreState();
		expect(state.boardPlacement).toBe("floating");
		expect(state.floatingBoardOpen).toBe(false);
		expect(state.sectionOrder).toEqual(["terminals", "git", "agents", "status", "artifacts"]);
		expect(state.collapsedSections).toEqual({ git: true });
		expect(state.moreDrawerOpen).toEqual({ status: true });
	});

	it("falls back to defaults for invalid JSON or non-object payloads", async () => {
		for (const raw of [
			"not json",
			"null",
			"[]",
			"42",
			'"git"',
			JSON.stringify({ sectionOrder: "git", collapsedSections: [], moreDrawerOpen: "yes" }),
		]) {
			localStorage.setItem(STORAGE_KEY, raw);
			const store = await freshStore();
			const state = store.getBoardStoreState();
			expect(state.boardPlacement, raw).toBe("floating");
			expect(state.floatingBoardOpen, raw).toBe(false);
			expect(state.sectionOrder, raw).toEqual([...BOARD_SECTION_IDS]);
			expect(state.collapsedSections, raw).toEqual({});
			expect(state.moreDrawerOpen, raw).toEqual({});
		}
	});

	it("restores a valid persisted order and placement without reordering", async () => {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({
				boardPlacement: "floating",
				floatingBoardOpen: true,
				sectionOrder: ["artifacts", "status", "terminals", "agents", "git"],
				collapsedSections: { status: true },
				moreDrawerOpen: { artifacts: true },
			}),
		);
		const store = await freshStore();
		const state = store.getBoardStoreState();
		expect(state.boardPlacement).toBe("floating");
		expect(state.floatingBoardOpen).toBe(true);
		expect(state.sectionOrder).toEqual(["artifacts", "status", "terminals", "agents", "git"]);
		expect(state.collapsedSections).toEqual({ status: true });
		expect(state.moreDrawerOpen).toEqual({ artifacts: true });
	});

	it("normalizes order and persists through actions", async () => {
		const store = await freshStore();
		const state = store.getBoardStoreState();
		state.toggleBoardSection("agents");
		state.toggleMoreDrawer("terminals");
		state.moveBoardSection(["status", "git", "status", "bogus"] as never);
		const persisted = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as {
			sectionOrder: string[];
			collapsedSections: Record<string, boolean>;
			moreDrawerOpen: Record<string, boolean>;
		};
		expect(persisted.collapsedSections).toEqual({ agents: true });
		expect(persisted.moreDrawerOpen).toEqual({ terminals: true });
		expect(persisted.sectionOrder).toEqual(["status", "git", "agents", "terminals", "artifacts"]);

		state.resetBoardOrder();
		expect(store.getBoardStoreState().sectionOrder).toEqual([...BOARD_SECTION_IDS]);
	});
});

describe("SSR stability", () => {
	it("keeps a constant default snapshot for SSR even when client storage has data and after actions", async () => {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({ boardPlacement: "floating", floatingBoardOpen: true, sectionOrder: ["status", "git"], collapsedSections: { git: true } }),
		);
		const store = await freshStore();
		// 客户端实例从 localStorage 恢复
		expect(store.getBoardStoreState().boardPlacement).toBe("floating");
		// 服务端 / hydration 快照始终是恒定默认值，引用稳定
		const server1 = store.getBoardServerSnapshot();
		const server2 = store.getBoardServerSnapshot();
		expect(server1).toBe(server2);
		expect(server1.boardPlacement).toBe("floating");
		expect(server1.floatingBoardOpen).toBe(false);
		expect(server1.sectionOrder).toEqual([...BOARD_SECTION_IDS]);
		expect(server1.collapsedSections).toEqual({});

		store.getBoardStoreState().setBoardPlacement("side");
		store.getBoardStoreState().toggleBoardSection("git");
		expect(store.getBoardServerSnapshot().boardPlacement).toBe("floating");
		expect(store.getBoardServerSnapshot().collapsedSections).toEqual({});
	});

	it("uses defaults on the server (no window) and never writes storage from server actions", async () => {
		const ls = localStorage;
		ls.setItem(STORAGE_KEY, JSON.stringify({ boardPlacement: "floating", floatingBoardOpen: true, sectionOrder: ["status"] }));
		vi.stubGlobal("window", undefined);
		const store = await freshStore();
		expect(store.getBoardStoreState().boardPlacement).toBe("floating");
		expect(store.getBoardStoreState().floatingBoardOpen).toBe(false);
		expect(store.getBoardStoreState().sectionOrder).toEqual([...BOARD_SECTION_IDS]);

		store.getBoardStoreState().setBoardPlacement("floating");
		store.getBoardStoreState().toggleBoardSection("agents");
		const raw = JSON.parse(ls.getItem(STORAGE_KEY) ?? "{}") as { boardPlacement: string; sectionOrder: string[]; collapsedSections?: unknown };
		expect(raw.boardPlacement).toBe("floating");
		expect(raw.sectionOrder).toEqual(["status"]);
		expect(raw.collapsedSections).toBeUndefined();
	});

	it("renders the stable server snapshot during SSR and the persisted client snapshot after mount", async () => {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({ boardPlacement: "floating", floatingBoardOpen: true, sectionOrder: ["artifacts", "git"] }),
		);
		const store = await freshStore();
		function Probe() {
			const s = store.useBoardStore();
			return <span data-testid="probe">{`${s.boardPlacement}|${s.sectionOrder.join(",")}`}</span>;
		}
		const html = renderToString(<Probe />);
		expect(html).toContain("floating|git,agents,terminals,status,artifacts");
		expect(html).not.toContain("floating|artifacts");

		render(<Probe />);
		expect(screen.getByTestId("probe").textContent).toBe("floating|artifacts,git,agents,terminals,status");
	});
});
