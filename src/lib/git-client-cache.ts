/**
 * Coalesce concurrent identical GET JSON fetches (e.g., multiple BranchSelectors or Overview/GitHub lookups
 * mounted simultaneously for the same cwd) without caching stale responses after completion.
 */

interface InFlightEntry {
	promise: Promise<unknown>;
	listeners: number;
	controller: AbortController;
}

const inFlight = new Map<string, InFlightEntry>();

function abortError(): DOMException {
	return new DOMException("The operation was aborted.", "AbortError");
}

export async function fetchCoalescedJson<T>(
	key: string,
	request: (signal: AbortSignal) => Promise<T>,
	callerSignal?: AbortSignal,
): Promise<T> {
	if (callerSignal?.aborted) throw abortError();
	let entry = inFlight.get(key);
	if (!entry) {
		const controller = new AbortController();
		const created: InFlightEntry = {
			controller,
			listeners: 0,
			promise: Promise.resolve(),
		};
		created.promise = request(controller.signal).finally(() => {
			if (inFlight.get(key) === created) inFlight.delete(key);
		});
		inFlight.set(key, created);
		entry = created;
	}
	entry.listeners += 1;

	return await new Promise<T>((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			if (settled) return;
			settled = true;
			callerSignal?.removeEventListener("abort", onCallerAbort);
			entry.listeners -= 1;
			if (entry.listeners <= 0) {
				if (inFlight.get(key) === entry) inFlight.delete(key);
				entry.controller.abort();
			}
		};
		const onCallerAbort = () => {
			cleanup();
			reject(abortError());
		};
		callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
		void (entry.promise as Promise<T>).then(
			(value) => {
				cleanup();
				resolve(value);
			},
			(error) => {
				cleanup();
				reject(error);
			},
		);
	});
}
