import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "../package.json";

describe("published package file policy", () => {
	it("excludes every build diagnostic the runtime inventory also ignores", () => {
		expect(manifest.files).toContain("!.next/cache");
		expect(manifest.files).toContain("!.next/diagnostics");
		// Covers both .next/trace and .next/trace-build.
		expect(manifest.files).toContain("!.next/trace*");
	});
	it("excludes README screenshot assets from the published npm tarball", () => {
		expect(manifest.files).not.toContain("assets");
	});
	it("excludes the testing helpers and dev-only scripts from the installed artifact", () => {
		const scripts = manifest.files.indexOf("scripts");
		expect(scripts).toBeGreaterThanOrEqual(0);
		for (const excluded of [
			"!scripts/testing",
			"!scripts/apply-global.mjs",
			"!scripts/dev.mjs",
			"!scripts/sync-file-icons.mjs",
			"!scripts/sync-provider-icons.mjs",
			"!scripts/verify-package.mjs",
		]) {
			expect(manifest.files.indexOf(excluded)).toBeGreaterThan(scripts);
		}
	});
	it("ships the third-party license notice that the npm tarball cannot discover automatically", async () => {
		expect(manifest.files).toContain("THIRD-PARTY-NOTICES.md");
		const notice = await fs.readFile(path.join(process.cwd(), "THIRD-PARTY-NOTICES.md"), "utf8");
		expect(notice).toContain("LGPL");
	});
});
