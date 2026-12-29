"use client";

import { useSyncExternalStore } from "react";
import { safeLocalStorage } from "@/lib/browser-storage";
import {
	BOARD_SECTION_IDS,
	type BoardPlacement,
	type BoardSectionId,
	type BoardStoreState,
} from "@/lib/contracts/kettu-refresh";

// v1 默认把看板放进工具抽屉。升级保留顺序/折叠等偏好，首次按独立卡片布局打开。
const STORAGE_KEY = "piweb.boardState.v2";
const LEGACY_STORAGE_KEY = "piweb.boardState.v1";

interface PersistedBoardState {
	boardPlacement: BoardPlacement;
	floatingBoardOpen: boolean;
	sectionOrder: BoardSectionId[];
	collapsedSections: Record<string, boolean>;
	moreDrawerOpen: Record<string, boolean>;
}

type CoreState = Omit<BoardStoreState, "setBoardPlacement" | "setFloatingBoardOpen" | "toggleBoardSection" | "toggleMoreDrawer" | "moveBoardSection" | "resetBoardOrder">;

function isBoardSectionId(value: unknown): value is BoardSectionId {
	return typeof value === "string" && (BOARD_SECTION_IDS as readonly string[]).includes(value);
}

/**
 * 规范化分区顺序：过滤无效项并去重（保留首次出现的位置），再按默认顺序补全缺失分区。
 * 对损坏存储（非数组、重复项、未知 id、非字符串项）都能得到 5 个分区的合法排列。
 */
export function normalizeBoardOrder(value: unknown): BoardSectionId[] {
	const out: BoardSectionId[] = [];
	if (Array.isArray(value)) {
		for (const item of value) {
			if (!isBoardSectionId(item) || out.includes(item)) continue;
			out.push(item);
		}
	}
	for (const id of BOARD_SECTION_IDS) {
		if (!out.includes(id)) out.push(id);
	}
	return out;
}

/** 规范化折叠状态表：只保留已知分区 id 且值为 true 的项。 */
function normalizeFlagMap(value: unknown): Record<string, boolean> {
	const out: Record<string, boolean> = {};
	if (!value || typeof value !== "object" || Array.isArray(value)) return out;
	const record = value as Record<string, unknown>;
	for (const id of BOARD_SECTION_IDS) {
		if (record[id] === true) out[id] = true;
	}
	return out;
}

function createDefaultState(): CoreState {
	return {
		boardPlacement: "floating",
		floatingBoardOpen: false,
		sectionOrder: [...BOARD_SECTION_IDS],
		collapsedSections: {},
		moreDrawerOpen: {},
	};
}

/** SSR 与首次 hydration 使用的恒定默认快照：不读 localStorage，引用稳定，保证服务端与客户端首屏一致。 */
const SERVER_SNAPSHOT: CoreState = createDefaultState();

function loadInitial(): CoreState {
	const fallback = createDefaultState();
	// 服务端渲染不读浏览器存储（避免把请求间的内存兜底状态带进 SSR 输出）。
	if (typeof window === "undefined") return fallback;
	try {
		const current = safeLocalStorage.getItem(STORAGE_KEY);
		const raw = current ?? safeLocalStorage.getItem(LEGACY_STORAGE_KEY);
		if (!raw) return fallback;
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
		const p = parsed as Partial<PersistedBoardState>;
		return {
			boardPlacement: current && p.boardPlacement === "side" ? "side" : "floating",
			floatingBoardOpen: p.floatingBoardOpen === true,
			sectionOrder: normalizeBoardOrder(p.sectionOrder),
			collapsedSections: normalizeFlagMap(p.collapsedSections),
			moreDrawerOpen: normalizeFlagMap(p.moreDrawerOpen),
		};
	} catch {
		return fallback;
	}
}

let state: CoreState = loadInitial();
const listeners = new Set<() => void>();

function persist(): void {
	if (typeof window === "undefined") return;
	try {
		safeLocalStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch {
		/* ignore */
	}
}

function setState(patch: Partial<CoreState>): void {
	state = { ...state, ...patch };
	persist();
	for (const fn of listeners) fn();
}

const actions = {
	setBoardPlacement: (boardPlacement: BoardPlacement) => setState({ boardPlacement }),
	setFloatingBoardOpen: (floatingBoardOpen: boolean) => setState({ floatingBoardOpen }),
	toggleBoardSection: (id: BoardSectionId) => setState({ collapsedSections: { ...state.collapsedSections, [id]: !state.collapsedSections[id] } }),
	toggleMoreDrawer: (id: BoardSectionId) => setState({ moreDrawerOpen: { ...state.moreDrawerOpen, [id]: !state.moreDrawerOpen[id] } }),
	moveBoardSection: (order: readonly BoardSectionId[]) => setState({ sectionOrder: normalizeBoardOrder(order) }),
	resetBoardOrder: () => setState({ sectionOrder: [...BOARD_SECTION_IDS] }),
};

function getSnapshot(): CoreState {
	return state;
}

function getServerSnapshot(): CoreState {
	return SERVER_SNAPSHOT;
}

export function subscribeBoardStore(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getBoardStoreState(): BoardStoreState {
	return { ...state, ...actions };
}

/** 服务端 / hydration 阶段的恒定快照（始终是默认状态，不随客户端本地存储或后续操作变化）。 */
const SERVER_STORE_STATE: BoardStoreState = { ...SERVER_SNAPSHOT, ...actions };

export function getBoardServerSnapshot(): BoardStoreState {
	return SERVER_STORE_STATE;
}

export function useBoardStore(): BoardStoreState {
	const snap = useSyncExternalStore(subscribeBoardStore, getSnapshot, getServerSnapshot);
	return { ...snap, ...actions };
}
