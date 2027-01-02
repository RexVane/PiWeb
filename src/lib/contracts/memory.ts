/**
 * Shared contracts for PiWeb Cross-Session Memory (`记忆`).
 * Frozen before parallel multi-Agent implementation — keep imports side-effect free.
 */

export type MemoryLayer = "project" | "global";

export type MemoryWriteMode = "auto" | "confirm";

export type MemoryMutationOp = "remember" | "update" | "forget";

export interface MemoryConfig {
	enabled: boolean;
	writeMode: MemoryWriteMode;
	maxEntriesPerLayer: number;
}

export const MEMORY_CONFIG_DEFAULTS: MemoryConfig = {
	enabled: true,
	writeMode: "auto",
	maxEntriesPerLayer: 50,
};

export interface MemoryEntry {
	id: string;
	layer: MemoryLayer;
	/** Canonical workspace directory path for project memories; omitted for global memories. */
	cwd?: string;
	title: string;
	/** One-line summary shown in the prompt index and list cards. */
	description: string;
	/** Full Markdown body read on demand by the agent or edited in Marketplace. */
	body: string;
	createdAt: string;
	updatedAt: string;
	updatedBy?: "pi" | "user";
}

export interface MemoryProjectGroup {
	cwd: string;
	workspaceKey: string;
	name: string;
	entries: MemoryEntry[];
}

export interface MemoryUndoRecord {
	token: string;
	op: MemoryMutationOp;
	layer: MemoryLayer;
	cwd?: string;
	id: string;
	title: string;
	before: MemoryEntry | null;
	after: MemoryEntry | null;
	createdAt: string;
	undone?: boolean;
}

export interface MemoryListPayload {
	config: MemoryConfig;
	global: MemoryEntry[];
	projects: MemoryProjectGroup[];
	currentCwd: string;
	storageRoot: string;
}

/** Structured payload embedded inside memory tool results so ChatWindow can render rich cards + 1-click Undo. */
export interface MemoryToolPayload {
	ok: boolean;
	op: "list" | "read" | MemoryMutationOp;
	layer?: MemoryLayer;
	cwd?: string;
	id?: string;
	title?: string;
	description?: string;
	body?: string;
	undoToken?: string;
	before?: { title: string; description: string; body: string } | null;
	after?: { title: string; description: string; body: string } | null;
	rejected?: boolean;
	disabled?: boolean;
	count?: number;
	error?: string;
}

export const MEMORY_TOOL_NAMES = {
	list: "list_memories",
	read: "read_memory",
	remember: "remember",
	update: "update_memory",
	forget: "forget_memory",
} as const;

export type MemoryToolName = (typeof MEMORY_TOOL_NAMES)[keyof typeof MEMORY_TOOL_NAMES];

export const MEMORY_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
	MEMORY_TOOL_NAMES.remember,
	MEMORY_TOOL_NAMES.update,
	MEMORY_TOOL_NAMES.forget,
]);

export const MEMORY_ALL_TOOL_NAMES: ReadonlySet<string> = new Set(Object.values(MEMORY_TOOL_NAMES));

/** Window event dispatched whenever memory config or entries change in Settings, Marketplace, or Chat Undo. */
export const MEMORY_CHANGED_EVENT = "piweb:memory-changed";
