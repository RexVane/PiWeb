/**
 * 永久删除已归档会话：只在会话库里动真实的 .jsonl 文件；越界、链接、身份变更一律拒绝并保留原文件。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permanentlyDeleteSession } from "../src/lib/session-reader";
import { recycleFixture } from "./fixtures/recycle";

let agentDir: string;
let sessionsDir: string;

beforeEach(async () => {
	agentDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-delete-forever-")));
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.spyOn(os, "homedir").mockReturnValue(path.join(agentDir, "unrelated-home"));
	sessionsDir = path.join(agentDir, "sessions", "--ws--");
	await fs.mkdir(sessionsDir, { recursive: true });
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	await recycleFixture(agentDir);
});

describe("permanentlyDeleteSession", () => {
	it("deletes the session file for good and leaves its neighbours alone", async () => {
		const target = path.join(sessionsDir, "target.jsonl");
		const sibling = path.join(sessionsDir, "sibling.jsonl");
		await fs.writeFile(target, "gone");
		await fs.writeFile(sibling, "kept");

		expect(await permanentlyDeleteSession(target)).toBeUndefined();
		await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
		expect(await fs.readFile(sibling, "utf8")).toBe("kept");
	});

	it("treats a session without a file (pending record) as nothing to do", async () => {
		expect(await permanentlyDeleteSession(path.join(sessionsDir, "pending.jsonl"))).toBeUndefined();
	});

	it("refuses anything that is not a regular session file inside the store", async () => {
		const outside = path.join(agentDir, "outside.jsonl");
		const wrongType = path.join(sessionsDir, "notes.txt");
		const directory = path.join(sessionsDir, "folder.jsonl");
		await fs.writeFile(outside, "keep");
		await fs.writeFile(wrongType, "keep");
		await fs.mkdir(directory);

		await expect(permanentlyDeleteSession(outside)).rejects.toThrow("outside the Pi session store");
		await expect(permanentlyDeleteSession(path.join(sessionsDir, "..", "..", "outside.jsonl"))).rejects.toThrow("outside the Pi session store");
		await expect(permanentlyDeleteSession(wrongType)).rejects.toThrow("outside the Pi session store");
		await expect(permanentlyDeleteSession(directory)).rejects.toThrow("escapes the Pi session store");

		expect(await fs.readFile(outside, "utf8")).toBe("keep");
		expect(await fs.readFile(wrongType, "utf8")).toBe("keep");
		expect((await fs.stat(directory)).isDirectory()).toBe(true);
	});

	it("never follows a symbolic link standing in for a session", async () => {
		const real = path.join(agentDir, "real.jsonl");
		const link = path.join(sessionsDir, "link.jsonl");
		await fs.writeFile(real, "keep");
		const linked = await fs.symlink(real, link, "file").then(() => true, (error: NodeJS.ErrnoException) => {
			// 没有「创建符号链接」权限的 Windows 上造不出这个场景，无从验证。
			if (error.code === "EPERM" || error.code === "EACCES") return false;
			throw error;
		});
		if (!linked) return;
		try {
			await expect(permanentlyDeleteSession(link)).rejects.toThrow("escapes the Pi session store");
			expect(await fs.readFile(real, "utf8")).toBe("keep");
		} finally {
			await fs.unlink(link);
		}
	});

	it("keeps the file when it was swapped after planning", async () => {
		const target = path.join(sessionsDir, "target.jsonl");
		await fs.writeFile(target, "original");
		const lstat = fs.lstat.bind(fs);
		let looks = 0;
		const targetResolved = path.resolve(target);
		const targetBase = path.basename(target);
		const isTargetStatPath = (input: string) =>
			path.resolve(input) === targetResolved
			|| ((input.startsWith("/proc/self/fd/") || input.startsWith("/.vol/")) && path.basename(input) === targetBase);
		vi.spyOn(fs, "lstat").mockImplementation(async (...args: Parameters<typeof fs.lstat>) => {
			const result = await lstat(...args);
			// NTFS 的相邻文件编号可能在转成 Number 后完全相同。
			// Linux 下 withProtectedRemovalSource 会通过 /proc/self/fd/<fd>/<basename> 复核目标文件。
			if (isTargetStatPath(String(args[0]))) {
				expect(typeof result.ino).toBe("bigint");
				const ino = 2n ** 53n + BigInt(looks++);
				const swapped = Object.create(Object.getPrototypeOf(result), Object.getOwnPropertyDescriptors(result)) as typeof result;
				Object.defineProperty(swapped, "ino", { value: ino, enumerable: true });
				return swapped;
			}
			return result;
		});

		await expect(permanentlyDeleteSession(target)).rejects.toThrow("changed during deletion");
		expect(looks).toBe(2);
		expect(await fs.readFile(target, "utf8")).toBe("original");
	});
});
