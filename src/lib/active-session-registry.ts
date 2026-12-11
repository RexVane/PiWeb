/**
 * Lightweight bridge for live session status and disk-sync triggers.
 * Read-only startup routes inspect whether sessions are active without loading the Pi SDK first.
 */
export interface ActiveSessionRuntimeHooks {
	activeStatus: () => Record<string, { streaming: boolean; lastStep?: string }>;
	syncSessionsFromDisk: () => void;
}

const RUNTIME_KEY = Symbol.for("piweb.activeSessionRuntime");

function currentHooks(): ActiveSessionRuntimeHooks | undefined {
	return (globalThis as Record<PropertyKey, unknown>)[RUNTIME_KEY] as ActiveSessionRuntimeHooks | undefined;
}

/** Register live session runtime handlers once agent-manager initializes. */
export function registerActiveSessionRuntime(hooks: ActiveSessionRuntimeHooks): void {
	(globalThis as Record<PropertyKey, unknown>)[RUNTIME_KEY] = hooks;
}

/** Read status of already-loaded sessions without eagerly loading the Pi runtime. */
export function getLoadedActiveStatus(): Record<string, { streaming: boolean; lastStep?: string }> {
	return currentHooks()?.activeStatus() ?? {};
}

/** Trigger disk-sync on already-loaded sessions without eagerly loading the Pi runtime. */
export function syncLoadedSessionsFromDisk(): void {
	currentHooks()?.syncSessionsFromDisk();
}
