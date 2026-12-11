import fs from "node:fs";
import path from "node:path";
import appManifest from "../../package.json";
import { APP_ROOT } from "./app-root";

function readPiEngineVersionFromPackageJson(): string | null {
	let dir = path.resolve(APP_ROOT);
	for (;;) {
		try {
			const candidate = path.join(dir, "node_modules", "@earendil-works", "pi-coding-agent", "package.json");
			const raw = fs.readFileSync(candidate, "utf8");
			const parsed = JSON.parse(raw) as { version?: unknown };
			if (typeof parsed.version === "string" && parsed.version) return parsed.version;
		} catch { /* continue walking parent node_modules if hoisted */ }
		const parent = path.dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

export async function getRuntimeVersions(): Promise<{ piWeb: string; piEngine: string }> {
	const piEngine = readPiEngineVersionFromPackageJson() ?? (await import("@earendil-works/pi-coding-agent")).VERSION;
	return { piWeb: appManifest.version, piEngine };
}
