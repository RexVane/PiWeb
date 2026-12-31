/**
 * Per-model remembered thinking level (stored locally in the browser).
 * Keyed by `${provider}/${id}`, capped at 200 entries with LRU eviction.
 */

const STORAGE_KEY = "piweb.modelThinkingLevels.v1";
const MAX_ENTRIES = 200;

export function modelThinkingKey(provider: string, id: string): string {
	return `${provider}/${id}`;
}

function readMap(storage: Pick<Storage, "getItem"> | null | undefined): Record<string, string> {
	if (!storage) return {};
	try {
		const raw = storage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (typeof value === "string" && value.trim()) out[key] = value.trim();
		}
		return out;
	} catch {
		return {};
	}
}

export function readRememberedModelThinking(
	storage: Pick<Storage, "getItem"> | null | undefined,
	provider: string,
	id: string,
): string | null {
	if (!provider || !id) return null;
	const map = readMap(storage);
	return map[modelThinkingKey(provider, id)] ?? null;
}

export function writeRememberedModelThinking(
	storage: (Pick<Storage, "getItem"> & Pick<Storage, "setItem">) | null | undefined,
	provider: string,
	id: string,
	level: string,
): void {
	if (!storage || !provider || !id) return;
	const trimmed = level.trim();
	if (!trimmed) return;
	try {
		const map = readMap(storage);
		const key = modelThinkingKey(provider, id);
		delete map[key];
		map[key] = trimmed;
		const entries = Object.entries(map);
		const kept = entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries;
		storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
	} catch {
		/* ignore storage quota or privacy-mode errors */
	}
}
