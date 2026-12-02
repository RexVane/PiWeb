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
	it("excludes the lint toolchain and CI-only scripts from the installed artifact", () => {
		const scripts = manifest.files.indexOf("scripts");
		expect(scripts).toBeGreaterThanOrEqual(0);
		for (const name of ["lint", "check-skips.mjs", "prepare-sdk-tools.mjs"]) {
			expect(manifest.files.indexOf(`!scripts/testing/${name}`)).toBeGreaterThan(scripts);
		}
	});
	it("ships the third-party license notice that the npm tarball cannot discover automatically", async () => {
		expect(manifest.files).toContain("THIRD-PARTY-NOTICES.md");
		const notice = await fs.readFile(path.join(process.cwd(), "THIRD-PARTY-NOTICES.md"), "utf8");
		expect(notice).toContain("LGPL");
	});
});
