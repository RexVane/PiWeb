"use client";

import { useSyncExternalStore } from "react";
import { safeLocalStorage } from "@/lib/browser-storage";
import { clientFetch as fetch } from "@/lib/client-fetch";
import { pollEventStream, usesEventPolling } from "@/lib/chat/event-stream";
import {
	TERMINAL_DEFAULT_SHELL_STORAGE_KEY,
	TERMINAL_PLACEMENT_STORAGE_KEY,
	type TerminalBusEvent,
	type TerminalCleanupFailure,
	type TerminalEnvironment,
	type TerminalInfo,
	type TerminalPlacement,
	type TerminalShell,
	type TerminalSnapshot,
	type TerminalSupport,
} from "@/lib/terminal-types";

export interface TerminalOutputFrame {
	sequence: number;
	data: string;
}

export interface TerminalClientState {
	support: TerminalSupport | null;
	environment: TerminalEnvironment | null;
	shells: TerminalShell[];
	defaultShell: TerminalShell | null;
	cleanup: TerminalCleanupFailure[];
	byScope: Record<string, TerminalInfo[]>;
	activeIdByScope: Record<string, string>;
}

const EMPTY_TERMINALS: TerminalInfo[] = [];

const INITIAL_STATE: TerminalClientState = {
	support: null,
	environment: null,
	shells: [],
	defaultShell: null,
	cleanup: [],
	byScope: {},
	activeIdByScope: {},
};

let currentState: TerminalClientState = INITIAL_STATE;
const storeListeners = new Set<() => void>();
const outputListeners = new Map<string, Set<(frame: TerminalOutputFrame) => void>>();
const resyncListeners = new Set<() => void>();
const MAX_INPUT_CHARS = 32_768;
type InputBatch = {
	attachmentId: string;
	data: string;
	waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }>;
};
const pendingInputById = new Map<string, InputBatch[]>();
const activeInputPumpById = new Map<string, Promise<void>>();
const inflightRefreshByScope = new Map<string, Promise<{
	support: TerminalSupport;
	environment: TerminalEnvironment;
	shells: TerminalShell[];
	defaultShell: TerminalShell | null;
	terminals: TerminalInfo[];
	cleanup: TerminalCleanupFailure[];
}>>();
const scopeMutationSeq = new Map<string, number>();
const streamsByScope = new Map<string, { references: number; stop: () => void }>();

function bumpScopeMutation(scopeKey: string): void {
	if (!scopeKey) return;
	scopeMutationSeq.set(scopeKey, (scopeMutationSeq.get(scopeKey) ?? 0) + 1);
}

function notifyStore(): void {
	for (const listener of [...storeListeners]) listener();
}

function updateState(updater: (prev: TerminalClientState) => TerminalClientState): void {
	const next = updater(currentState);
	if (next === currentState) return;
	currentState = next;
	notifyStore();
}

export function useTerminalStore(): TerminalClientState {
	return useSyncExternalStore(
		(listener) => {
			storeListeners.add(listener);
			return () => storeListeners.delete(listener);
		},
		() => currentState,
		() => INITIAL_STATE,
	);
}

export function getTerminalClientState(): TerminalClientState {
	return currentState;
}

export function terminalsForScope(state: TerminalClientState, scopeKey: string): TerminalInfo[] {
	return state.byScope[scopeKey] ?? EMPTY_TERMINALS;
}

export function resetTerminalClientState(): void {
	for (const stream of streamsByScope.values()) stream.stop();
	streamsByScope.clear();
	currentState = INITIAL_STATE;
	outputListeners.clear();
	resyncListeners.clear();
	for (const batches of pendingInputById.values()) {
		const cancelled = new Error("Terminal state reset");
		for (const batch of batches) {
			for (const waiter of batch.waiters) waiter.reject(cancelled);
		}
	}
	pendingInputById.clear();
	activeInputPumpById.clear();
	inflightRefreshByScope.clear();
	scopeMutationSeq.clear();
	notifyStore();
}

export function subscribeTerminalOutput(id: string, listener: (frame: TerminalOutputFrame) => void): () => void {
	const set = outputListeners.get(id) ?? new Set();
	set.add(listener);
	outputListeners.set(id, set);
	return () => {
		set.delete(listener);
		if (set.size === 0) outputListeners.delete(id);
	};
}

export function subscribeTerminalResync(listener: () => void): () => void {
	resyncListeners.add(listener);
	return () => resyncListeners.delete(listener);
}

function emitOutput(id: string, frame: TerminalOutputFrame): void {
	const set = outputListeners.get(id);
	if (!set) return;
	for (const listener of [...set]) {
		try {
			listener(frame);
		} catch {
			// Terminal unmounting.
		}
	}
}

function emitResync(): void {
	for (const listener of [...resyncListeners]) {
		try {
			listener();
		} catch {
			// Ignore.
		}
	}
}

function handleBusEvent(event: TerminalBusEvent): void {
	switch (event.type) {
		case "terminal_output":
			emitOutput(event.terminalId, { sequence: event.sequence, data: event.data });
			return;
		case "terminal_state":
			upsertTerminalInfo(event.info);
			return;
		case "terminal_closed":
			removeTerminalInfo(event.sessionPath, event.terminalId);
			return;
		case "terminal_cleanup_failed":
			updateState((prev) => ({
				...prev,
				cleanup: [
					...prev.cleanup.filter((item) => item.id !== event.terminalId),
					{ id: event.terminalId, sessionPath: event.sessionPath, message: event.message },
				],
			}));
			return;
	}
}

function upsertTerminalInfo(info: TerminalInfo): void {
	updateState((prev) => {
		const list = prev.byScope[info.sessionPath] ?? [];
		const index = list.findIndex((item) => item.id === info.id);
		const nextList = index === -1 ? [...list, info] : list.map((item, i) => (i === index ? info : item));
		return {
			...prev,
			byScope: { ...prev.byScope, [info.sessionPath]: nextList },
			activeIdByScope: prev.activeIdByScope[info.sessionPath]
				? prev.activeIdByScope
				: { ...prev.activeIdByScope, [info.sessionPath]: info.id },
		};
	});
}

function removeTerminalInfo(scopeKey: string, id: string): void {
	updateState((prev) => {
		const list = prev.byScope[scopeKey] ?? [];
		if (!list.some((item) => item.id === id)) return prev;
		const nextList = list.filter((item) => item.id !== id);
		const nextActive = { ...prev.activeIdByScope };
		if (nextActive[scopeKey] === id) {
			if (nextList.length > 0) nextActive[scopeKey] = nextList[nextList.length - 1]!.id;
			else delete nextActive[scopeKey];
		}
		return {
			...prev,
			byScope: { ...prev.byScope, [scopeKey]: nextList },
			activeIdByScope: nextActive,
			cleanup: prev.cleanup.filter((item) => item.id !== id),
		};
	});
}

export function setActiveTerminalId(scopeKey: string, id: string): void {
	updateState((prev) => ({
		...prev,
		activeIdByScope: { ...prev.activeIdByScope, [scopeKey]: id },
	}));
}

export function retainTerminalStream(scopeKey: string): () => void {
	if (!scopeKey || typeof window === "undefined") return () => {};
	const stream = streamsByScope.get(scopeKey) ?? { references: 0, stop: startTerminalStream(scopeKey) };
	stream.references += 1;
	streamsByScope.set(scopeKey, stream);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		stream.references = Math.max(0, stream.references - 1);
		if (stream.references === 0) {
			stream.stop();
			if (streamsByScope.get(scopeKey) === stream) streamsByScope.delete(scopeKey);
		}
	};
}

function startTerminalStream(scopeKey: string): () => void {
	const url = `/api/terminal/events?${new URLSearchParams({ scope: scopeKey })}`;
	let hadStreamOpen = false;
	const processPayload = (raw: string) => {
		try {
			const event = JSON.parse(raw) as TerminalBusEvent | { type?: string };
			if (event?.type === "resync") {
				emitResync();
				return;
			}
			if (event && typeof event.type === "string" && "sessionPath" in event && event.sessionPath === scopeKey) handleBusEvent(event as TerminalBusEvent);
		} catch {
			emitResync();
		}
	};

	if (usesEventPolling(window.location.hostname) || typeof EventSource === "undefined") {
		const poller = pollEventStream(url, {
			onOpen: () => {
				if (hadStreamOpen) emitResync();
				hadStreamOpen = true;
			},
			onMessage: processPayload,
			onError: () => {},
		});
		return () => poller.close();
	}

	const es = new EventSource(url);
	es.onopen = () => {
		if (hadStreamOpen) emitResync();
		hadStreamOpen = true;
	};
	es.onmessage = (evt) => processPayload(evt.data);
	es.addEventListener?.("resync", () => emitResync());
	return () => es.close();
}

export class TerminalApiError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "TerminalApiError";
		this.status = status;
	}
}

async function unwrapResponse<T>(res: Response): Promise<T> {
	let body: { success?: boolean; data?: T; error?: string } | null = null;
	try {
		body = (await res.json()) as { success?: boolean; data?: T; error?: string };
	} catch {
		// Fallback below.
	}
	if (!res.ok || !body?.success) {
		throw new TerminalApiError(res.status, body?.error || `HTTP ${res.status}`);
	}
	return body.data as T;
}

/** Load the persisted terminal placement; invalid or blocked storage falls back to the side drawer. */
export function loadTerminalPlacement(): TerminalPlacement {
	try {
		const stored = safeLocalStorage.getItem(TERMINAL_PLACEMENT_STORAGE_KEY);
		if (stored === "side" || stored === "bottom" || stored === "floating") return stored;
	} catch {
		// Storage blocked: fall back silently.
	}
	return "side";
}

/** Persist the terminal placement (side / bottom / floating). */
export function saveTerminalPlacement(placement: TerminalPlacement): void {
	if (placement !== "side" && placement !== "bottom" && placement !== "floating") return;
	try {
		safeLocalStorage.setItem(TERMINAL_PLACEMENT_STORAGE_KEY, placement);
	} catch {
		// safeLocalStorage keeps a memory fallback; ignore unexpected storage errors.
	}
}

/** Load the user's preferred default shell path from browser storage. */
export function loadPreferredTerminalShell(): string {
	try {
		const stored = safeLocalStorage.getItem(TERMINAL_DEFAULT_SHELL_STORAGE_KEY);
		return typeof stored === "string" ? stored.trim() : "";
	} catch {
		return "";
	}
}

/** Persist the user's preferred default shell path (empty string clears override). */
export function savePreferredTerminalShell(shellPath: string): void {
	const trimmed = shellPath.trim();
	try {
		if (trimmed) safeLocalStorage.setItem(TERMINAL_DEFAULT_SHELL_STORAGE_KEY, trimmed);
		else safeLocalStorage.removeItem(TERMINAL_DEFAULT_SHELL_STORAGE_KEY);
	} catch {
		// safeLocalStorage keeps a memory fallback; ignore unexpected storage errors.
	}
}

function sameShellPath(a: string, b: string): boolean {
	if (a === b) return true;
	// Match Windows shell paths case-insensitively (e.g. C:\Windows vs c:\windows).
	const isWin = /^[A-Za-z]:[\\/]/.test(a) || /^[A-Za-z]:[\\/]/.test(b);
	return isWin && a.toLowerCase() === b.toLowerCase();
}

/** Resolve preferred shell against discovered shells, falling back to host default. */
export function resolvePreferredTerminalShell(
	shells: readonly TerminalShell[],
	defaultShell: TerminalShell | null,
): string | undefined {
	const preferred = loadPreferredTerminalShell();
	if (preferred) {
		const matched = shells.find((item) => sameShellPath(item.path, preferred));
		if (matched) return matched.path;
	}
	return defaultShell?.path ?? shells[0]?.path;
}

function extractTerminalInfo(data: unknown): TerminalInfo | null {
	if (!data || typeof data !== "object") return null;
	const record = data as Record<string, unknown>;
	for (const candidate of [record.terminal, record.info, record]) {
		if (candidate && typeof candidate === "object" && typeof (candidate as { id?: unknown }).id === "string") {
			return candidate as TerminalInfo;
		}
	}
	return null;
}

/**
 * Send Ctrl+C (SIGINT) to the foreground process without closing the terminal tab.
 * Updates the client store with the terminal state returned by the host.
 */
export async function interruptTerminal(scopeKey: string, id: string): Promise<TerminalInfo> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/interrupt`, {
		method: "POST",
		headers: terminalRequestHeaders(id, scopeKey),
		body: JSON.stringify({}),
	});
	const data = await unwrapResponse<unknown>(res);
	const terminal = extractTerminalInfo(data);
	if (terminal) {
		bumpScopeMutation(scopeKey || terminal.sessionPath);
		upsertTerminalInfo(terminal);
		return terminal;
	}
	const existing = terminalsForScope(currentState, scopeKey).find((item) => item.id === id)
		?? Object.values(currentState.byScope).flat().find((item) => item.id === id);
	if (existing) return existing;
	throw new TerminalApiError(res.status, "Invalid interrupt response");
}

export async function refreshTerminalState(options: { sessionPath: string; cwd: string; scopeKey: string }): Promise<{
	support: TerminalSupport;
	environment: TerminalEnvironment;
	shells: TerminalShell[];
	defaultShell: TerminalShell | null;
	terminals: TerminalInfo[];
	cleanup: TerminalCleanupFailure[];
}> {
	const inflight = inflightRefreshByScope.get(options.scopeKey);
	if (inflight) return inflight;
	const startSeq = scopeMutationSeq.get(options.scopeKey) ?? 0;
	const request = (async () => {
		const params = new URLSearchParams();
		if (options.sessionPath) params.set("sessionPath", options.sessionPath);
		if (options.cwd) params.set("cwd", options.cwd);
		const res = await fetch(`/api/terminal?${params.toString()}`, { cache: "no-store" });
		const data = await unwrapResponse<{
			support?: TerminalSupport;
			environment?: TerminalEnvironment;
			shells?: TerminalShell[];
			defaultShell?: TerminalShell | null;
			terminals?: TerminalInfo[];
			cleanup?: TerminalCleanupFailure[];
		}>(res);
		const terminals = Array.isArray(data?.terminals) ? data.terminals : [];
		const shells = Array.isArray(data?.shells) ? data.shells : [];
		const cleanup = Array.isArray(data?.cleanup) ? data.cleanup : [];
		const normalized = {
			support: data?.support ?? null,
			environment: data?.environment ?? null,
			shells,
			defaultShell: data?.defaultShell ?? null,
			terminals,
			cleanup,
		};
		// 若请求在途期间该作用域发生过新建/关闭变更，避免旧快照覆盖新状态。
		if ((scopeMutationSeq.get(options.scopeKey) ?? 0) === startSeq) {
			updateState((prev) => {
				const currentActive = prev.activeIdByScope[options.scopeKey];
				const stillPresent = currentActive && terminals.some((item) => item.id === currentActive);
				const nextActive = { ...prev.activeIdByScope };
				if (stillPresent) nextActive[options.scopeKey] = currentActive;
				else if (terminals.length > 0) nextActive[options.scopeKey] = terminals[0]!.id;
				else delete nextActive[options.scopeKey];
				return {
					...prev,
					support: normalized.support ?? prev.support,
					environment: normalized.environment ?? prev.environment,
					shells: normalized.shells,
					defaultShell: normalized.defaultShell,
					cleanup: normalized.cleanup,
					byScope: { ...prev.byScope, [options.scopeKey]: terminals },
					activeIdByScope: nextActive,
				};
			});
		}
		return {
			support: normalized.support ?? { available: false },
			environment: normalized.environment ?? { cwd: options.cwd, maxCols: 500, maxRows: 200, maxInputBytes: 65536, scrollback: 1000 },
			shells: normalized.shells,
			defaultShell: normalized.defaultShell,
			terminals,
			cleanup: normalized.cleanup,
		};
	})();
	inflightRefreshByScope.set(options.scopeKey, request);
	try {
		return await request;
	} finally {
		if (inflightRefreshByScope.get(options.scopeKey) === request) {
			inflightRefreshByScope.delete(options.scopeKey);
		}
	}
}

export async function createTerminalTab(input: {
	scopeKey: string;
	sessionPath: string;
	cwd: string;
	cols: number;
	rows: number;
	shellPath?: string;
}): Promise<TerminalInfo> {
	const effectiveShellPath = input.shellPath || resolvePreferredTerminalShell(currentState.shells, currentState.defaultShell);
	const res = await fetch("/api/terminal", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			sessionPath: input.sessionPath,
			cwd: input.cwd,
			cols: input.cols,
			rows: input.rows,
			...(effectiveShellPath ? { shellPath: effectiveShellPath } : {}),
		}),
	});
	const { terminal } = await unwrapResponse<{ terminal: TerminalInfo }>(res);
	bumpScopeMutation(terminal.sessionPath);
	updateState((prev) => {
		const list = prev.byScope[terminal.sessionPath] ?? [];
		const nextList = list.some((item) => item.id === terminal.id) ? list : [...list, terminal];
		return {
			...prev,
			byScope: { ...prev.byScope, [terminal.sessionPath]: nextList },
			activeIdByScope: { ...prev.activeIdByScope, [terminal.sessionPath]: terminal.id },
		};
	});
	return terminal;
}

export async function attachTerminal(id: string, attachmentId: string): Promise<TerminalSnapshot> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/attach`, {
		method: "POST",
		headers: terminalRequestHeaders(id),
		body: JSON.stringify({ attachmentId }),
	});
	const snapshot = await unwrapResponse<TerminalSnapshot>(res);
	upsertTerminalInfo(snapshot.info);
	return snapshot;
}

export async function fetchTerminalSnapshot(id: string): Promise<TerminalSnapshot> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/snapshot`, { cache: "no-store", headers: terminalRequestHeaders(id) });
	const snapshot = await unwrapResponse<TerminalSnapshot>(res);
	upsertTerminalInfo(snapshot.info);
	return snapshot;
}

async function sendTerminalInputRequest(id: string, attachmentId: string, data: string): Promise<void> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/input`, {
		method: "POST",
		headers: terminalRequestHeaders(id),
		body: JSON.stringify({ attachmentId, data }),
	});
	await unwrapResponse<{ ok: boolean }>(res);
}

async function drainTerminalInputQueue(id: string): Promise<void> {
	try {
		while (true) {
			const queue = pendingInputById.get(id);
			const next = queue?.shift();
			if (!next) {
				pendingInputById.delete(id);
				break;
			}
			try {
				await sendTerminalInputRequest(id, next.attachmentId, next.data);
				for (const waiter of next.waiters) waiter.resolve();
			} catch (err) {
				for (const waiter of next.waiters) waiter.reject(err);
			}
		}
	} finally {
		activeInputPumpById.delete(id);
		const tail = pendingInputById.get(id);
		if (tail && tail.length > 0 && !activeInputPumpById.has(id)) {
			activeInputPumpById.set(id, drainTerminalInputQueue(id));
		}
	}
}

/**
 * Send terminal keyboard/IME/paste input in strict FIFO order per terminal id,
 * coalescing buffered bursts across in-flight requests so fast typing cannot reorder.
 */
export function writeTerminalInput(id: string, attachmentId: string, data: string): Promise<void> {
	if (!data) return Promise.resolve();
	const parts: string[] = [];
	for (let i = 0; i < data.length; i += MAX_INPUT_CHARS) {
		parts.push(data.slice(i, i + MAX_INPUT_CHARS));
	}
	return new Promise<void>((resolve, reject) => {
		const queue = pendingInputById.get(id) ?? [];
		for (let i = 0; i < parts.length; i += 1) {
			const chunk = parts[i]!;
			const isLast = i === parts.length - 1;
			const lastBatch = queue[queue.length - 1];
			if (
				lastBatch
				&& lastBatch.attachmentId === attachmentId
				&& lastBatch.data.length + chunk.length <= MAX_INPUT_CHARS
			) {
				lastBatch.data += chunk;
				if (isLast) lastBatch.waiters.push({ resolve, reject });
			} else {
				queue.push({
					attachmentId,
					data: chunk,
					waiters: isLast ? [{ resolve, reject }] : [],
				});
			}
		}
		pendingInputById.set(id, queue);
		if (!activeInputPumpById.has(id)) {
			activeInputPumpById.set(id, drainTerminalInputQueue(id));
		}
	});
}

export async function resizeTerminal(id: string, attachmentId: string, cols: number, rows: number): Promise<void> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/resize`, {
		method: "POST",
		headers: terminalRequestHeaders(id),
		body: JSON.stringify({ attachmentId, cols, rows }),
	});
	await unwrapResponse<{ ok: boolean }>(res);
}

export async function heartbeatTerminal(id: string, attachmentId: string): Promise<void> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}/heartbeat`, {
		method: "POST",
		headers: terminalRequestHeaders(id),
		body: JSON.stringify({ attachmentId }),
	});
	await unwrapResponse<{ ok: boolean }>(res);
}

export async function renameTerminalTab(id: string, title: string): Promise<TerminalInfo> {
	const res = await fetch(`/api/terminal/${encodeURIComponent(id)}`, {
		method: "PATCH",
		headers: terminalRequestHeaders(id),
		body: JSON.stringify({ title }),
	});
	const { terminal } = await unwrapResponse<{ terminal: TerminalInfo }>(res);
	upsertTerminalInfo(terminal);
	return terminal;
}

/** Close a terminal tab and immediately terminate its shell process on the host. */
export async function closeTerminalTab(
	scopeKey: string,
	id: string,
	options?: { optimistic?: boolean },
): Promise<boolean> {
	const optimistic = options?.optimistic !== false;
	const previousInfo = terminalsForScope(currentState, scopeKey).find((item) => item.id === id);
	const commitRemoval = () => {
		bumpScopeMutation(scopeKey);
		removeTerminalInfo(scopeKey, id);
	};
	if (optimistic) commitRemoval();
	try {
		const res = await fetch(`/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE", headers: terminalRequestHeaders(id, scopeKey) });
		const { closed } = await unwrapResponse<{ closed: boolean }>(res);
		if (!optimistic) commitRemoval();
		return closed;
	} catch (error) {
		if (optimistic && previousInfo) {
			bumpScopeMutation(scopeKey);
			upsertTerminalInfo(previousInfo);
		}
		throw error;
	}
}

export function detachTerminal(id: string, attachmentId: string, scopeKey = terminalScopeOf(id)): void {
	const url = `/api/terminal/${encodeURIComponent(id)}/detach`;
	const body = JSON.stringify({ attachmentId, scopeKey });
	if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
		const blob = new Blob([body], { type: "application/json" });
		if (navigator.sendBeacon(url, blob)) return;
	}
	void globalThis.fetch?.(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body,
		keepalive: true,
	}).catch(() => {});
}

function terminalScopeOf(id: string): string {
	for (const [scopeKey, terminals] of Object.entries(currentState.byScope)) {
		if (terminals.some((terminal) => terminal.id === id)) return scopeKey;
	}
	return "";
}

function terminalRequestHeaders(id: string, scopeKey = terminalScopeOf(id)): Record<string, string> {
	return { "Content-Type": "application/json", "X-PiWeb-Terminal-Scope": encodeURIComponent(scopeKey) };
}
