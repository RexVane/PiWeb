import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitBranches, gitSwitchBranch, GitActionError } from "../src/lib/git-service";

function gitIn(cwd: string, ...args: string[]): string {
	return execFileSync(
		"git",
		["-C", cwd, "-c", "user.name=tester", "-c", "user.email=tester@example.com", ...args],
		{ windowsHide: true, encoding: "utf8" },
	);
}

describe("Git branches service", () => {
	it("returns isRepo: false for non-git directories", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-nongit-"));
		try {
			const result = await gitBranches(dir);
			expect(result.isRepo).toBe(false);
			expect(result.local).toEqual([]);
			expect(result.remote).toEqual([]);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});

	it("lists, creates, switches local branches and guards conflicts and invalid names", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-branches-"));
		try {
			gitIn(dir, "init", "-q", "-b", "main");
			await fs.writeFile(path.join(dir, "file.txt"), "base\n");
			gitIn(dir, "add", ".");
			gitIn(dir, "commit", "-q", "-m", "initial");

			gitIn(dir, "switch", "-q", "-c", "feat/ui");

			await fs.writeFile(path.join(dir, "file.txt"), "feat change\n");
			gitIn(dir, "add", ".");
			gitIn(dir, "commit", "-q", "-m", "feat commit");

			const listed = await gitBranches(dir);
			expect(listed.isRepo).toBe(true);
			expect(listed.current).toBe("feat/ui");
			expect(listed.local.map((b) => b.name)).toEqual(["feat/ui", "main"]);

			// Uncommitted conflicting change blocks switching
			await fs.writeFile(path.join(dir, "file.txt"), "dirty local edit\n");
			await expect(gitSwitchBranch(dir, "main", "local")).rejects.toThrow(GitActionError);

			// Clean working tree switches cleanly
			gitIn(dir, "checkout", "--", "file.txt");
			const switched = await gitSwitchBranch(dir, "main", "local");
			expect(switched.current).toBe("main");
			expect((await gitBranches(dir)).current).toBe("main");

			// Rejects invalid branch names
			await expect(gitSwitchBranch(dir, "-bad", "local")).rejects.toThrow(GitActionError);
			await expect(gitSwitchBranch(dir, "a..b", "local")).rejects.toThrow(GitActionError);
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	}, 20_000);

	it("tracks and switches to a remote-only branch", async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-remote-branch-"));
		const bare = path.join(root, "remote.git");
		const seed = path.join(root, "seed");
		const work = path.join(root, "work");
		try {
			execFileSync("git", ["init", "-q", "--bare", bare], { windowsHide: true });
			execFileSync("git", ["clone", "-q", bare, seed], { windowsHide: true });
			gitIn(seed, "checkout", "-q", "-b", "main");
			await fs.writeFile(path.join(seed, "a.txt"), "1\n");
			gitIn(seed, "add", ".");
			gitIn(seed, "commit", "-q", "-m", "init");
			gitIn(seed, "push", "-q", "-u", "origin", "main");

			gitIn(seed, "checkout", "-q", "-b", "topic/alpha");
			await fs.writeFile(path.join(seed, "b.txt"), "2\n");
			gitIn(seed, "add", ".");
			gitIn(seed, "commit", "-q", "-m", "alpha");
			gitIn(seed, "push", "-q", "-u", "origin", "topic/alpha");

			execFileSync("git", ["clone", "-q", "-b", "main", bare, work], { windowsHide: true });
			const before = await gitBranches(work);
			expect(before.local.map((b) => b.name)).toEqual(["main"]);
			expect(before.remote.map((b) => b.name)).toContain("origin/topic/alpha");

			const switched = await gitSwitchBranch(work, "origin/topic/alpha", "remote");
			expect(switched.current).toBe("topic/alpha");

			const after = await gitBranches(work);
			expect(after.current).toBe("topic/alpha");
			expect(after.local.find((b) => b.name === "topic/alpha")?.upstream).toBe("origin/topic/alpha");
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	}, 20_000);
});
