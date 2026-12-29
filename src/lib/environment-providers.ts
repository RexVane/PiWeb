import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { invalidateJsonFile, readJsonObject, readJsonObjectFresh } from "./agent-config";
import { replaceFileAtomically } from "./atomic-file";
import { withExternalSettingsLock, withSettingsWriteLock } from "./settings-write-lock";

// PiWeb only. Pi CLI, the parent process and other apps keep their credentials.
export const WEB_MODELS_FILE = "web-models.json";

function readIds(settings: Record<string, unknown>): Set<string> {
	const ids = settings.hiddenEnvironmentProviders ?? [];
	if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) throw new Error("Invalid PiWeb model preferences");
	return new Set(ids);
}

export async function saveEnvironmentVisibility(agentDir: string, id: string, hidden: boolean): Promise<void> {
	const file = path.join(agentDir, WEB_MODELS_FILE);
	await withSettingsWriteLock(file, () => withExternalSettingsLock(file, async () => {
		const settings = await readJsonObjectFresh(file);
		const ids = readIds(settings);
		if (hidden === ids.has(id)) return;
		if (hidden) ids.add(id);
		else ids.delete(id);
		const temporary = file + "." + randomUUID() + ".tmp";
		try {
			const next = { ...settings, hiddenEnvironmentProviders: [...ids].sort() };
			await fs.writeFile(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx", mode: 0o600 });
			await replaceFileAtomically(temporary, file);
			invalidateJsonFile(file);
		} finally {
			await fs.unlink(temporary).catch(() => undefined);
		}
	}));
}

const preferences = new WeakMap<ModelRuntime, Set<string>>();

/** A later explicit login or an extension with the same ID takes precedence. */
export function isEnvironmentHidden(runtime: ModelRuntime, id: string): boolean {
	return preferences.get(runtime)?.has(id) === true
		&& runtime.getProviderAuthStatus(id).source === "environment"
		&& !runtime.getRegisteredProviderIds().includes(id);
}

/** Only filter selectable models. Keep the full catalog for metadata, edits and existing chats. */
export async function attachEnvironmentVisibility(runtime: ModelRuntime, agentDir: string): Promise<void> {
	const file = path.join(agentDir, WEB_MODELS_FILE);
	const load = async () => { preferences.set(runtime, readIds(await readJsonObject(file))); };
	await load();
	const refresh = runtime.refresh.bind(runtime);
	runtime.refresh = async (options) => {
		await load();
		return refresh(options);
	};
	const available = runtime.getAvailable.bind(runtime);
	const snapshot = runtime.getAvailableSnapshot.bind(runtime);
	const configured = runtime.hasConfiguredAuth.bind(runtime);
	const filter = (models: ReturnType<ModelRuntime["getAvailableSnapshot"]>) =>
		preferences.get(runtime)?.size ? models.filter((m) => !isEnvironmentHidden(runtime, m.provider)) : models;
	runtime.getAvailable = async (...args) => filter(await available(...args));
	runtime.getAvailableSnapshot = () => filter(snapshot());
	runtime.hasConfiguredAuth = (id) => configured(id) && !isEnvironmentHidden(runtime, id);
}
