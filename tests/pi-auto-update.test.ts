/**
 * pi-auto-update.mjs 的 npm 调用：Windows 上 npm 是 `npm.cmd` shim，直接 spawnSync("npm") 会 ENOENT；
 * 现在统一经 scripts/npm-command.mjs 的 npmCommand 用 node 直接执行 npm-cli.js（绝不 shell:true），
 * 并保持官方 registry 参数与 Linux 行为不变。check 走假 npm-cli.js 端到端验证，不触网、不执行 apply。
 */
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawnSync: vi.fn(), realSpawnSync: null as typeof import("node:child_process").spawnSync | null }));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	mocks.realSpawnSync = actual.spawnSync;
	return { ...actual, spawnSync: mocks.spawnSync };
});

import { resolveCommand, run } from "../.github/scripts/pi-auto-update.mjs";
import { PI_PACKAGE, verifyPiRuntimePins } from "../scripts/runtime/pi-packages.mjs";
import { OFFICIAL_REGISTRY_ARGS } from "../scripts/update-environment.mjs";
import { recycleFixture } from "./fixtures/recycle";

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SCRIPT_PATH = path.join(PROJECT_ROOT, ".github", "scripts", "pi-auto-update.mjs");

/** 假 npm-cli.js：记录收到的参数；`view` 打印 FAKE_NPM_VERSION，其它命令直接失败（防止误跑真实 npm） */
const FAKE_NPM_CLI = `"use strict";
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.FAKE_NPM_LOG) fs.appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "view") {
	process.stdout.write((process.env.FAKE_NPM_VERSION || "0.0.0") + "\\n");
	process.exit(0);
}
process.stderr.write("fake npm-cli: unexpected command " + args.join(" ") + "\\n");
process.exit(1);
`;

const tempDirs: string[] = [];

async function makeFakeNpmCli(): Promise<{ dir: string; cli: string }> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-pi-auto-update-"));
	tempDirs.push(dir);
	const cli = path.join(dir, "npm-cli.js");
	await fs.writeFile(cli, FAKE_NPM_CLI, "utf8");
	return { dir, cli };
}

function currentPinnedPiVersion(): string {
	const manifest = JSON.parse(readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf8"));
	return verifyPiRuntimePins(manifest);
}

/**
 * 构造子进程环境：过滤基环境中所有大小写形式的 npm_execpath。
 * Windows 上 `npm test` 注入的是大写 `NPM_EXECPATH`；若它与我们的小写 `npm_execpath` 同时进入
 * 子进程环境块，Windows 大小写不敏感查找会让真实 npm 抢先，假 cli 根本不会被调用。
 */
function childEnv(base: Record<string, string | undefined>, overrides: Record<string, string>): NodeJS.ProcessEnv {
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(base)) {
		if (value === undefined || /^npm_execpath$/i.test(key)) continue;
		result[key] = value;
	}
	for (const [key, value] of Object.entries(overrides)) {
		for (const existing of Object.keys(result)) {
			if (existing.toLowerCase() === key.toLowerCase()) delete result[existing];
		}
		result[key] = value;
	}
	// Next 的全局类型把 NODE_ENV 标成 ProcessEnv 的必填项；env 只是字符串映射，按约定返回。
	return result as NodeJS.ProcessEnv;
}

beforeEach(() => {
	mocks.spawnSync.mockReset();
});

afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await recycleFixture(dir).catch(() => undefined);
	}
});

describe("pi-auto-update npm invocation", () => {
	it("resolves npm to node + npm-cli.js and leaves other commands untouched", async () => {
		const { cli } = await makeFakeNpmCli();
		const args = ["view", `${PI_PACKAGE}@latest`, "version", ...OFFICIAL_REGISTRY_ARGS];
		const resolved = resolveCommand("npm", args, { npm_execpath: cli });
		expect(resolved).toEqual({ command: process.execPath, args: [cli, ...args] });
		// 官方 registry 参数原样保留
		expect(resolved.args.slice(-OFFICIAL_REGISTRY_ARGS.length)).toEqual([...OFFICIAL_REGISTRY_ARGS]);
		expect(resolveCommand("git", ["status"], {})).toEqual({ command: "git", args: ["status"] });
	});

	it("runs check and every apply npm call via node + npm-cli.js without shell:true", async () => {
		const { cli } = await makeFakeNpmCli();
		vi.stubEnv("npm_execpath", cli);
		mocks.spawnSync.mockReturnValue({ status: 0, stdout: "1.12.0\n", stderr: "" });

		const invocations = [
			// check
			["view", `${PI_PACKAGE}@latest`, "version", ...OFFICIAL_REGISTRY_ARGS],
			// apply：安装、同步 provider 图标、升补丁版本
			["install", "--save-exact", `${PI_PACKAGE}@1.12.0`, "--no-audit", "--no-fund", "--ignore-scripts", ...OFFICIAL_REGISTRY_ARGS],
			["run", "sync:provider-icons"],
			["version", "patch", "--no-git-tag-version"],
		];
		for (const args of invocations) {
			expect(run("npm", args, { capture: true })).toBe("1.12.0\n");
		}

		expect(mocks.spawnSync).toHaveBeenCalledTimes(invocations.length);
		invocations.forEach((args, index) => {
			const [command, spawnArgs, options] = mocks.spawnSync.mock.calls[index];
			expect(command).toBe(process.execPath);
			expect(spawnArgs).toEqual([cli, ...args]);
			expect(options).toMatchObject({ cwd: PROJECT_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
			// 绝不使用 shell:true（Windows 上绕过 .cmd shim 靠的是 node 直接执行 npm-cli.js）
			expect(options.shell).toBeUndefined();
		});
	});

	it("surfaces spawn errors and non-zero exit statuses from npm", async () => {
		const { cli } = await makeFakeNpmCli();
		vi.stubEnv("npm_execpath", cli);

		mocks.spawnSync.mockReturnValueOnce({ status: 1, stdout: "", stderr: "" });
		expect(() => run("npm", ["install", "--save-exact", "pkg@1.2.3"])).toThrow("npm install --save-exact pkg@1.2.3 exited with 1");

		const spawnError = Object.assign(new Error("spawn failed"), { code: "ENOENT" });
		mocks.spawnSync.mockReturnValueOnce({ error: spawnError });
		expect(() => run("npm", ["run", "sync:provider-icons"])).toThrow(spawnError);
	});
});

describe("pi-auto-update check end-to-end", () => {
	it("runs check through node + npm-cli.js, reports to GITHUB_OUTPUT and keeps the official registry", async () => {
		const { dir, cli } = await makeFakeNpmCli();
		const outputFile = path.join(dir, "github-output.txt");
		const logFile = path.join(dir, "npm-calls.jsonl");
		await fs.writeFile(outputFile, "", "utf8");
		const current = currentPinnedPiVersion();

		const result = mocks.realSpawnSync!(process.execPath, [SCRIPT_PATH, "check"], {
			cwd: PROJECT_ROOT,
			encoding: "utf8",
			windowsHide: true,
			env: childEnv(process.env, {
				npm_execpath: cli,
				GITHUB_OUTPUT: outputFile,
				FAKE_NPM_LOG: logFile,
				FAKE_NPM_VERSION: current,
			}),
		});
		expect(result.error).toBeUndefined();
		expect(result.status, String(result.stderr ?? "")).toBe(0);

		const output = await fs.readFile(outputFile, "utf8");
		expect(output).toContain(`current=${current}\n`);
		expect(output).toContain(`latest=${current}\n`);
		expect(output).toContain("update=false\n");
		expect(output).toMatch(/reason=Pi \S+ is up to date/);

		// 只调用了一次 npm view，参数保留官方 registry 覆盖
		const logged = (await fs.readFile(logFile, "utf8")).trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as string[]);
		expect(logged).toEqual([["view", `${PI_PACKAGE}@latest`, "version", ...OFFICIAL_REGISTRY_ARGS]]);
	}, 30_000);
});
