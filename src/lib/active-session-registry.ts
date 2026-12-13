/**
 * Lightweight bridge for live session status and disk-sync triggers.
 * Read-only startup routes inspect whether sessions are active without loading the Pi SDK first.
 */
export interface ActiveSessionRuntimeHooks {
	activeStatus: () => Record<string, { streaming: boolean; lastStep?: string }>;
	syncSessionsFromDisk: () => void;
	/**
	 * 归档前让已加载的会话收工并回收。有人正开着时返回 false（调用方应跳过这次归档）；
	 * 回收完成返回 true。SDK 尚未加载时没有东西需要回收，视为 true。
	 */
	releaseForArchive?: (sessionPath: string) => Promise<boolean>;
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

/** Let a loaded session finish before archiving it, without eagerly loading the Pi runtime. */
export async function releaseLoadedSessionForArchive(sessionPath: string): Promise<boolean> {
	return (await currentHooks()?.releaseForArchive?.(sessionPath)) ?? true;
}
