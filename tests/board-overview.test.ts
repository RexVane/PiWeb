/**
 * 看板数据聚合（src/lib/kettu-board.ts）与 /api/board 路由的真实路径校验。
 * 使用真实临时仓库 + PI_OFFLINE=1（不调用 gh / 不触网）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/board/route";
import { getBoardOverview } from "../src/lib/kettu-board";
import { BoundaryError } from "../src/lib/path-security";
import { recycleFixture } from "./fixtures/recycle";

function gitIn(cwd: string) {
	return (...args: string[]) =>
		execFileSync(
			"git",
			["-C", cwd, "-c", "core.autocrlf=false", "-c", "user.name=test", "-c", "user.email=test@example.test", ...args],
			{ windowsHide: true, encoding: "utf8" },
		);
}

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

beforeEach(() => {
	vi.stubEnv("PI_OFFLINE", "1");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await recycleFixture(dir).catch(() => undefined);
	}
});

describe("getBoardOverview", () => {
	it("rejects missing or nonexistent workspace paths with BoundaryError", async () => {
		await expect(getBoardOverview(undefined)).rejects.toBeInstanceOf(BoundaryError);
		await expect(getBoardOverview("")).rejects.toBeInstanceOf(BoundaryError);
		await expect(getBoardOverview("   ")).rejects.toBeInstanceOf(BoundaryError);
		const missing = path.join(os.tmpdir(), `piweb-board-missing-${Date.now()}-${Math.random().toString(16).slice(2)}`);
		await expect(getBoardOverview(missing)).rejects.toBeInstanceOf(BoundaryError);
	});

	it("returns an empty summary for a non-git directory", async () => {
		const dir = await makeTempDir("piweb-board-nongit-");
		const payload = await getBoardOverview(dir);
		expect(payload.git).toEqual({
			available: true,
			isRepo: false,
			root: null,
			branch: null,
			upstream: null,
			ahead: 0,
			behind: 0,
			detached: false,
			changesCount: 0,
			insertions: 0,
			deletions: 0,
		});
		expect(payload.items).toEqual([]);
		expect(payload.githubRepo).toBeNull();
		expect(payload.error).toBeUndefined();
		expect(typeof payload.fetchedAt).toBe("number");
		expect(payload.fetchedAt).toBeGreaterThan(0);
	}, 15_000);

	it("aggregates git summary (changes count + line stats) and GitHub repo for a git workspace", async () => {
		const dir = await makeTempDir("piweb-board-repo-");
		const git = gitIn(dir);
		git("init", "-q", "-b", "main");
		await fs.writeFile(path.join(dir, "base.txt"), "a\nb\nc\n");
		git("add", "base.txt");
		git("commit", "-q", "-m", "base");
		git("remote", "add", "origin", "https://github.com/acme/web.git");

		// 工作区改动：+1 -1
		await fs.writeFile(path.join(dir, "base.txt"), "a\nc\nd\n");
		// 已暂存新文件：+2
		await fs.writeFile(path.join(dir, "staged.txt"), "s1\ns2\n");
		git("add", "staged.txt");
		// 未跟踪：计入 changesCount，不计入增删行数
		await fs.writeFile(path.join(dir, "untracked.txt"), "u1\nu2\nu3\n");

		const payload = await getBoardOverview(dir);
		const realDir = await fs.realpath(dir);
		expect(payload.git.available).toBe(true);
		expect(payload.git.isRepo).toBe(true);
		expect(payload.git.root?.toLowerCase()).toBe(realDir.toLowerCase());
		expect(payload.git.branch).toBe("main");
		expect(payload.git.upstream).toBeNull();
		expect(payload.git.ahead).toBe(0);
		expect(payload.git.behind).toBe(0);
		expect(payload.git.detached).toBe(false);
		expect(payload.git.changesCount).toBe(3);
		expect(payload.git.insertions).toBe(3);
		expect(payload.git.deletions).toBe(1);
		expect(payload.git.statusError).toBeUndefined();
		// 离线模式：不调 gh，安静降级
		expect(payload.items).toEqual([]);
		expect(payload.githubRepo).toBe("acme/web");
		expect(payload.error).toContain("离线");
		expect(typeof payload.fetchedAt).toBe("number");
	}, 30_000);

	it("returns githubRepo: null for a repo whose origin is not GitHub", async () => {
		const dir = await makeTempDir("piweb-board-gitlab-");
		const git = gitIn(dir);
		git("init", "-q", "-b", "main");
		await fs.writeFile(path.join(dir, "a.txt"), "a\n");
		git("add", "a.txt");
		git("commit", "-q", "-m", "base");
		git("remote", "add", "origin", "https://gitlab.com/acme/web.git");

		const payload = await getBoardOverview(dir);
		expect(payload.git.isRepo).toBe(true);
		expect(payload.items).toEqual([]);
		expect(payload.githubRepo).toBeNull();
		expect(payload.error).toBeUndefined();
	}, 30_000);
});

describe("GET /api/board validation", () => {
	it("returns 400 for a missing cwd parameter", async () => {
		const response = await GET(new Request("http://127.0.0.1:30141/api/board"));
		expect(response.status).toBe(400);
		const body = (await response.json()) as { success: boolean; error: string };
		expect(body.success).toBe(false);
		expect(body.error).toBeTruthy();
		expect(response.headers.get("Cache-Control")).toContain("no-store");
	});

	it("returns 400 for a nonexistent workspace path", async () => {
		const missing = path.join(os.tmpdir(), `piweb-board-route-missing-${Date.now()}`);
		const response = await GET(new Request(`http://127.0.0.1:30141/api/board?cwd=${encodeURIComponent(missing)}`));
		expect(response.status).toBe(400);
		const body = (await response.json()) as { success: boolean; error: string; errorCode: string };
		expect(body).toMatchObject({ success: false, errorCode: "VALIDATION_ERROR" });
	});

	it("returns the payload for a valid workspace", async () => {
		const dir = await makeTempDir("piweb-board-route-");
		const response = await GET(new Request(`http://127.0.0.1:30141/api/board?cwd=${encodeURIComponent(dir)}`));
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		const body = (await response.json()) as { success: boolean; data: { git: { isRepo: boolean }; items: unknown[]; fetchedAt: number } };
		expect(body.success).toBe(true);
		expect(body.data.git.isRepo).toBe(false);
		expect(body.data.items).toEqual([]);
		expect(typeof body.data.fetchedAt).toBe("number");
	}, 15_000);
});
