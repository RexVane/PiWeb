import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/version", () => ({ getRuntimeVersions: async () => ({ piWeb: "1.0.0", piEngine: "1.0.0" }) }));

import { createUpdateService, canSelfUpdateNpmInstall, UpdateBusyError } from "../src/lib/update-service";
import { installPiUpdate, prepareRelease } from "../scripts/release.mjs";
import { selectProductionBuild } from "../scripts/build-output.mjs";

type CommandOptions = { cwd: string; env?: Record<string, string | undefined>; timeoutMs?: number; signal?: AbortSignal };
const normalizeArgs = (args: string[]) => args.filter((arg) => arg !== "--ignore-scripts" && !arg.startsWith("--registry=") && !arg.startsWith("--@"));
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

async function installation() {
	// The launcher and the update service canonicalize the installation directory
	// (Windows can hand out 8.3 short paths such as RUNNER~1), so the fixture is
	// canonical too and \`options.cwd\` comparisons stay exact on every runner.
	const created = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-update-"));
	const root = await fs.realpath(created);
	roots.push(root);
	await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "pi-web", version: "1.0.0" }));
	await fs.writeFile(path.join(root, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true }, exclude: [".next-releases"] }));
	await build(root, ".next", "old-serving-build");
	return root;
}

async function build(root: string, buildDir: string, buildId = "new-build") {
	const files = ["BUILD_ID", "routes-manifest.json", "build-manifest.json", "prerender-manifest.json", "server/app-paths-manifest.json"];
	for (const file of files) {
		const target = path.join(root, buildDir, file);
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, file === "BUILD_ID" ? buildId : "{}");
	}
	await fs.writeFile(path.join(root, buildDir, "required-server-files.json"), JSON.stringify({
		version: 1, config: { distDir: buildDir }, files: files.map((file) => path.join(buildDir, file)),
	}));
}

async function manifest(root: string) {
	return JSON.parse(await fs.readFile(path.join(root, ".next-releases", "active.json"), "utf8"));
}

function mockCommands(root: string, fail = "") {
	return vi.fn(async (command: string, args: string[], options: CommandOptions) => {
		expect(options.cwd).toBe(root);
		if (command === "git" && args[0] === "rev-parse") return root;
		if (command === "git" && args[0] === "status") return "";
		const key = command === process.execPath ? "verify" : `${command} ${args.join(" ")}`;
		const state = await manifest(root);
		expect(state.state).toBe("building");
		if (command === process.execPath || (command === "npm" && args[0] === "run")) expect(options.env?.PIWEB_BUILD_DIR).toBe(state.buildDir);
		else expect(options.env?.PIWEB_BUILD_DIR).toBeUndefined();
		if (fail && key.includes(fail)) {
			// Even a command that leaves a seemingly complete build must not publish on failure.
			await build(root, state.buildDir, "partial-or-stale");
			throw new Error(`simulated ${fail} failure`);
		}
		if (command === "npm" && args[0] === "view") return "2.5.0\n";
		if (key === "git pull --ff-only origin main") {
			await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "pi-web", version: "2.0.0" }));
		} else if (command === "npm" && args[0] === "install" && args.includes("--save-exact")) {
			const packageFile = path.join(root, "node_modules", "@earendil-works", "pi-coding-agent", "package.json");
			await fs.mkdir(path.dirname(packageFile), { recursive: true });
			await fs.writeFile(packageFile, JSON.stringify({ version: "2.5.0" }));
		} else if (key === "npm run check") {
			await build(root, state.buildDir);
		}
		return "";
	});
}

describe("current update proxy settings", () => {
	it("reads proxy changes for each check while keeping process credentials out of child commands", async () => {
		const root = await installation(); const agentRoot = path.join(root, "agent");
		await fs.mkdir(agentRoot);
		const settings = path.join(agentRoot, "settings.json");
		const seen: Array<Record<string, string | undefined>> = [];
		const run = vi.fn(async (command: string, args: string[], options: CommandOptions) => {
			seen.push(options.env ?? {});
			if (command === "git" && args[0] === "rev-list") return "0";
			if (command === "git" && args[0] === "show") return JSON.stringify({ name: "pi-web", version: "1.0.0" });
			return "";
		});
		const service = createUpdateService({ root, run, env: { PI_CODING_AGENT_DIR: agentRoot, PI_WEB_LAUNCH_TOKEN: "do-not-inherit", NODE_OPTIONS: "do-not-inherit", HTTP_PROXY: "http://old-startup:8080", HTTPS_PROXY: "http://old-startup:8080", PIWEB_PROXY_SOURCE: "settings", PIWEB_INHERITED_HTTP_PROXY: "http://inherited:8080", PIWEB_INHERITED_HTTPS_PROXY: "http://inherited:8080" } });
		await fs.writeFile(settings, JSON.stringify({ httpProxy: "http://current-settings:9090" }));
		await service.checkForUpdate("piweb");
		expect(seen[0]).toMatchObject({ HTTP_PROXY: "http://current-settings:9090", HTTPS_PROXY: "http://current-settings:9090" });
		expect(seen[0]).not.toHaveProperty("PI_WEB_LAUNCH_TOKEN"); expect(seen[0]).not.toHaveProperty("NODE_OPTIONS");
		seen.length = 0;
		await fs.writeFile(settings, JSON.stringify({ httpProxy: "" }));
		await service.checkForUpdate("piweb");
		expect(seen[0]).toMatchObject({ HTTP_PROXY: "http://inherited:8080", HTTPS_PROXY: "http://inherited:8080" });
	});
});

describe("checked staged releases", () => {
	it("builds without Git, preserves serving output/config and promotes only a fresh complete build", async () => {
		const root = await installation();
		const initialConfig = await fs.readFile(path.join(root, "tsconfig.json"), "utf8");
		const run = mockCommands(root);
		const result = await prepareRelease({ root, run });
		expect(run.mock.calls.map(([command, args]) => command === process.execPath ? args[1] : `${command} ${normalizeArgs(args).join(" ")}`)).toEqual(["--verify-config", "npm run check"]);
		expect(result).toMatchObject({ needsRestart: true, buildId: "new-build", version: "1.0.0" });
		expect(result.buildDir).toMatch(/^\.next-releases\/[A-Za-z0-9_-]+$/);
		expect(await manifest(root)).toMatchObject({ schema: 1, state: "ready", buildDir: result.buildDir, buildId: "new-build" });
		expect(selectProductionBuild(root)).toEqual({ buildDir: result.buildDir, buildId: "new-build" });
		expect(await fs.readFile(path.join(root, ".next", "BUILD_ID"), "utf8")).toBe("old-serving-build");
		expect(await fs.readFile(path.join(root, "tsconfig.json"), "utf8")).toBe(initialConfig);
		const typeConfig = JSON.parse(await fs.readFile(path.join(root, ".next-releases", "tsconfig.json"), "utf8"));
		expect(typeConfig.extends).toBe("../tsconfig.json");
		expect(typeConfig.include).toContain(`./${result.buildDir.split("/")[1]}/types/**/*.ts`);
		expect(typeConfig.exclude).not.toContain(".next-releases");
		await expect(fs.stat(path.join(root, ".next-releases", "update.lock"))).rejects.toMatchObject({ code: "ENOENT" });
		expect((await fs.readdir(path.join(root, ".next-releases"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
	});

	it("rejects zero-exit check without fresh complete output instead of reusing old BUILD_ID", async () => {
		const root = await installation();
		const run = vi.fn(async () => "");
		await expect(prepareRelease({ root, run })).rejects.toThrow();
		expect((await manifest(root)).state).toBe("failed");
		expect(selectProductionBuild(root)).toEqual({ buildDir: ".next", buildId: "old-serving-build" });
		expect(await fs.readFile(path.join(root, ".next", "BUILD_ID"), "utf8")).toBe("old-serving-build");
	});

	it("blocks concurrent release preparation before source changes and releases the lock after failure", async () => {
		const root = await installation();
		let entered!: () => void;
		let fail!: (error: Error) => void;
		const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
		const gate = new Promise<void>((_resolve, reject) => { fail = reject; });
		const first = prepareRelease({ root, run: vi.fn(async () => ""), prepare: async () => { entered(); await gate; } });
		const firstFailure = expect(first).rejects.toThrow("aborted fake update");
		await enteredPromise;
		const prepare = vi.fn();
		await expect(prepareRelease({ root, prepare })).rejects.toThrow(/already running/);
		expect(prepare).not.toHaveBeenCalled();
		fail(new Error("aborted fake update"));
		await firstFailure;
		expect((await manifest(root)).state).toBe("failed");
		const failedDir = (await manifest(root)).buildDir;
		const recovered = await prepareRelease({ root, run: mockCommands(root) });
		expect(recovered.buildDir).not.toBe(failedDir);
	});

	it("fails closed on cancellation without promoting output", async () => {
		const root = await installation();
		const controller = new AbortController();
		const run = vi.fn(async () => "");
		await expect(prepareRelease({ root, run, signal: controller.signal, prepare: async () => { controller.abort(); } })).rejects.toThrow();
		expect(run).not.toHaveBeenCalled();
		expect((await manifest(root)).state).toBe("failed");
		expect(selectProductionBuild(root)).toEqual({ buildDir: ".next", buildId: "old-serving-build" });
	});

	it("rejects wrong installation roots and linked release directories before running commands", async () => {
		const root = await installation();
		const run = vi.fn(async () => "");
		await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "other-app" }));
		await expect(prepareRelease({ root, run })).rejects.toThrow(/outside the PiWeb/);
		await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "pi-web" }));
		const other = await installation();
		await fs.symlink(other, path.join(root, ".next-releases"), process.platform === "win32" ? "junction" : "dir");
		await expect(prepareRelease({ root, run })).rejects.toThrow(/linked/);
		expect(run).not.toHaveBeenCalled();
	});
});

describe("update service transactions", () => {
	it("runs fixed PiWeb pull/install/check commands and returns ready only after promotion", async () => {
		const root = await installation();
		const run = mockCommands(root);
		const service = createUpdateService({ root, run });
		const idle = vi.fn(async () => {});
		const result = await service.runUpdate("piweb", { assertIdle: idle });
		expect(result).toMatchObject({ version: "2.0.0", needsRestart: true, buildId: "new-build" });
		expect(run.mock.calls.map(([command, args]) => command === process.execPath ? "verify" : `${command} ${normalizeArgs(args).join(" ")}`)).toEqual([
			"git rev-parse --show-toplevel", "git status --porcelain --untracked-files=no", "git pull --ff-only origin main", "npm install --no-audit --no-fund", "verify", "npm run check",
		]);
		expect(idle).toHaveBeenCalledTimes(4);
		expect((await manifest(root)).state).toBe("ready");
	});

	it("Pi engine update also synchronizes icons and builds the new release", async () => {
		const root = await installation();
		const run = mockCommands(root);
		const result = await createUpdateService({ root, run }).runUpdate("pi");
		expect(result.version).toBe("2.5.0");
		expect(run.mock.calls.map(([command, args]) => command === process.execPath ? "verify" : `${command} ${normalizeArgs(args).join(" ")}`)).toEqual([
			"npm view @earendil-works/pi-coding-agent@latest version",
			"npm install --save-exact @earendil-works/pi-coding-agent@2.5.0 @earendil-works/pi-ai@2.5.0 @earendil-works/pi-agent-core@2.5.0 @earendil-works/pi-codemode@2.5.0 @earendil-works/pi-mcp@2.5.0 @earendil-works/pi-telemetry@2.5.0 @earendil-works/pi-tui@2.5.0 @earendil-works/chord@2.5.0 --no-audit --no-fund", "npm run sync:provider-icons", "verify", "npm run check",
		]);
		expect((await manifest(root)).state).toBe("ready");
	});

	it("CLI Pi installation helper uses the same transaction before mutations", async () => {
		const root = await installation();
		const run = mockCommands(root);
		await prepareRelease({ root, run, prepare: async (context) => { expect(await installPiUpdate(context)).toBe("2.5.0"); } });
		expect((await manifest(root)).state).toBe("ready");
	});

	it.each(["git pull", "npm install", "verify", "npm run check"])("does not publish after %s failure and a retry gets a new directory", async (failure) => {
		const root = await installation();
		const previous = await prepareRelease({ root, run: mockCommands(root) });
		const service = createUpdateService({ root, run: mockCommands(root, failure) });
		await expect(service.runUpdate("piweb")).rejects.toThrow(/simulated/);
		const failed = await manifest(root);
		expect(failed.state).toBe("failed");
		expect(selectProductionBuild(root)).toEqual({ buildDir: previous.buildDir, buildId: previous.buildId });
		expect(await fs.readFile(path.join(root, previous.buildDir, "BUILD_ID"), "utf8")).toBe("new-build");
		expect(await fs.readFile(path.join(root, ".next", "BUILD_ID"), "utf8")).toBe("old-serving-build");
		const recovered = await createUpdateService({ root, run: mockCommands(root) }).runUpdate("piweb");
		expect(recovered.buildDir).not.toBe(failed.buildDir);
	});

	it("refuses tracked local changes, wrong git roots and streaming before modifying the manifest", async () => {
		const root = await installation();
		const previous = await prepareRelease({ root, run: mockCommands(root) });
		const readyText = await fs.readFile(path.join(root, ".next-releases", "active.json"), "utf8");
		const dirty = vi.fn(async (_command: string, args: string[]) => args[0] === "rev-parse" ? root : " M src/user.ts");
		await expect(createUpdateService({ root, run: dirty }).runUpdate("piweb")).rejects.toThrow(/local tracked changes/);
		expect(dirty).toHaveBeenCalledTimes(2);
		const other = await installation();
		const wrongRoot = vi.fn(async () => other);
		await expect(createUpdateService({ root, run: wrongRoot }).runUpdate("piweb")).rejects.toThrow(/Git installation root/);
		const run = vi.fn(async () => "");
		await expect(createUpdateService({ root, run }).runUpdate("pi", { assertIdle: async () => { throw new Error("session busy"); } })).rejects.toThrow(/busy/);
		expect(run).not.toHaveBeenCalled();
		expect(await fs.readFile(path.join(root, ".next-releases", "active.json"), "utf8")).toBe(readyText);
		expect(selectProductionBuild(root)?.buildDir).toBe(previous.buildDir);
	});

	it("rejects an invalid runtime target before any commands", async () => {
		const root = await installation();
		const run = vi.fn(async () => "");
		await expect(createUpdateService({ root, run }).runUpdate("x; echo nope" as "pi")).rejects.toThrow(/unknown target/);
		expect(run).not.toHaveBeenCalled();
	});

	it("checks only the branch version which its fixed pull command will install", async () => {
		const root = await installation();
		const run = vi.fn(async (_command: string, args: string[]) => {
			if (args[0] === "rev-list") return "2\n";
			if (args[0] === "show") return JSON.stringify({ name: "pi-web", version: "1.2.0" });
			return "";
		});
		expect(await createUpdateService({ root, run }).checkForUpdate("piweb")).toEqual({ current: "1.0.0", latest: "1.2.0", behind: 2, canUpdate: true, selfUpdate: true });
		expect(run.mock.calls.some(([, args]) => args[0] === "tag")).toBe(false);
	});

	it("does not treat extra upstream commits as an update when the version is unchanged", async () => {
		const root = await installation();
		const run = vi.fn(async (_command: string, args: string[]) => {
			if (args[0] === "rev-list") return "5\n";
			if (args[0] === "show") return JSON.stringify({ name: "pi-web", version: "1.0.0" });
			return "";
		});
		// 版本号没变：behind 只保留作信息，不再触发「有新版本」。
		expect(await createUpdateService({ root, run }).checkForUpdate("piweb")).toEqual({ current: "1.0.0", latest: "1.0.0", behind: 5, canUpdate: false, selfUpdate: true });
	});
});

/**
 * 用户装的是 npm 成品包（<prefix>/node_modules/@rexvane/piweb），那里没有 Git 仓库，
 * 更新只能走 npm；以前这条路会直接抛 "fatal: not a git repository"。
 */
describe("npm-installed PiWeb updates from the registry", () => {
	/** 复刻 npm 全局安装的目录布局。 */
	async function npmInstallation(version = "1.0.0") {
		const prefix = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-npm-")));
		roots.push(prefix);
		const root = path.join(prefix, "node_modules", "@rexvane", "piweb");
		await fs.mkdir(root, { recursive: true });
		await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@rexvane/piweb", version }));
		await build(root, ".next", "installed-build");
		return root;
	}

	const versions = async () => ({ piWeb: "1.0.0", piEngine: "1.0.0" });

	it("compares the registry version instead of touching Git", async () => {
		const root = await npmInstallation();
		const run = vi.fn(async (command: string, args: string[]) => {
			expect(command).toBe("npm");
			return args[0] === "view" ? "2.0.0\n" : "";
		});
		const check = await createUpdateService({ root, run, versions }).checkForUpdate("piweb");
		// 判定要带上安装目录：Windows 上只有「工作目录在安装目录之外」才允许自更新
		expect(check).toMatchObject({ current: "1.0.0", latest: "2.0.0", canUpdate: true, selfUpdate: canSelfUpdateNpmInstall(process.platform, root) });
		// 不能原地替换的平台上，界面改显示这条命令
		expect(check.command).toBe(canSelfUpdateNpmInstall(process.platform, root) ? undefined : "npm install -g @rexvane/piweb@latest");
		expect(run.mock.calls.map(([, args]) => normalizeArgs(args).join(" "))).toEqual(["view @rexvane/piweb version"]);
	});

	it("allows in-place global self-update on POSIX even when cwd is inside the installation", async () => {
		const root = await npmInstallation();
		const run = vi.fn(async (_command: string, args: string[]) => args[0] === "view" ? "2.0.0\n" : "");
		const previous = process.cwd();
		process.chdir(root);
		try {
			expect(canSelfUpdateNpmInstall("darwin", root)).toBe(true);
			expect(canSelfUpdateNpmInstall("linux", root)).toBe(true);
			const check = await createUpdateService({ root, run, versions, platform: "darwin" }).checkForUpdate("piweb");
			expect(check).toMatchObject({ canUpdate: true, selfUpdate: true });
			expect(check.command).toBeUndefined();
		} finally {
			process.chdir(previous);
		}
	});

	it("falls back to the install command on Windows when serving from inside the installation", async () => {
		// Windows 不允许改名任何进程的当前工作目录，而 npm 替换全局包要先挪走整个包目录。
		// 若服务的工作目录落在安装目录里（旧行为），更新必然 EBUSY，所以必须给出命令而不是按钮。
		const root = await npmInstallation();
		const run = vi.fn(async (_command: string, args: string[]) => args[0] === "view" ? "2.0.0\n" : "");
		const previous = process.cwd();
		process.chdir(root);
		try {
			const check = await createUpdateService({ root, run, versions, platform: "win32" }).checkForUpdate("piweb");
			expect(check).toMatchObject({ canUpdate: true, selfUpdate: false, command: "npm install -g @rexvane/piweb@latest" });

			const service = createUpdateService({ root, run, versions, platform: "win32" });
			await expect(service.runUpdate("piweb", { assertIdle: async () => {} })).rejects.toThrow(/npm install -g @rexvane\/piweb@latest/);
			expect(run.mock.calls.some(([, args]) => args[0] === "install")).toBe(false);
		} finally {
			process.chdir(previous);
		}
	});

	it("offers the button on Windows once the server runs outside the installation", async () => {
		// 启动器把服务的工作目录移出安装目录（scripts/launcher.mjs），这样 Windows 上 npm
		// 也能替换运行中的包；此时界面应给出可点的按钮，而不是复制命令。
		const root = await npmInstallation();
		const run = vi.fn(async (_command: string, args: string[]) => args[0] === "view" ? "2.0.0\n" : "");
		const previous = process.cwd();
		// 测试进程的 cwd 本来就在安装目录之外（临时目录里的 npm 安装），这里显式确认这一点
		process.chdir(os.tmpdir());
		try {
			const check = await createUpdateService({ root, run, versions, platform: "win32" }).checkForUpdate("piweb");
			expect(check).toMatchObject({ canUpdate: true, selfUpdate: true });
			expect(check.command).toBeUndefined();
		} finally {
			process.chdir(previous);
		}
	});

	it("defers Windows global npm updates to the supervising launcher when PIWEB_RESTART_SUPPORTED=1", async () => {
		const root = await npmInstallation();
		const run = vi.fn(async (_command: string, args: string[]) => args[0] === "view" ? "2.0.0\n" : "");
		const previous = process.cwd();
		process.chdir(root);
		try {
			const service = createUpdateService({ root, run, versions, platform: "win32", env: { PIWEB_RESTART_SUPPORTED: "1" } });
			const check = await service.checkForUpdate("piweb");
			expect(check).toMatchObject({ canUpdate: true, selfUpdate: true });
			expect(check.command).toBeUndefined();

			const result = await service.runUpdate("piweb", { assertIdle: async () => {} });
			expect(result).toEqual({ version: "2.0.0", needsRestart: true, deferredUpdate: true, buildDir: ".next", buildId: "" });
			expect(run.mock.calls.some(([, args]) => args[0] === "install")).toBe(false);
		} finally {
			process.chdir(previous);
		}
	});

	it("installs the published package itself where the platform allows it", async () => {
		const root = await npmInstallation();
		const calls: string[][] = [];
		const run = vi.fn(async (command: string, args: string[]) => {
			expect(command).toBe("npm");
			calls.push(args);
			if (args[0] === "install") {
				// npm 用新版本的成品包替换目录内容（含 .next），服务进程仍跑旧代码直到重启
				await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@rexvane/piweb", version: "2.0.0" }));
				await build(root, ".next", "new-installed-build");
			}
			return "";
		});
		const result = await createUpdateService({ root, run, versions, platform: "linux" }).runUpdate("piweb", { assertIdle: async () => {} });
		expect(calls.map(normalizeArgs)).toEqual([["install", "-g", "@rexvane/piweb@latest", "--no-audit", "--no-fund"]]);
		expect(result).toEqual({ buildDir: ".next", buildId: "new-installed-build", version: "2.0.0", needsRestart: true });
		// 不走 git、也不产生 release 清单：成品包自带构建
		await expect(fs.access(path.join(root, ".next-releases", "active.json"))).rejects.toThrow();
	});

	it("refuses to report success when npm updated a different copy", async () => {
		const root = await npmInstallation();
		const run = vi.fn(async (_command: string, args: string[]) => args[0] === "view" ? "2.0.0\n" : "");
		await expect(createUpdateService({ root, run, versions, platform: "linux" }).runUpdate("piweb", { assertIdle: async () => {} }))
			.rejects.toThrow(/not the global package/);
	});

	it("fails on a truncated installed build instead of after a restart", async () => {
		const root = await npmInstallation();
		const run = vi.fn(async (_command: string, args: string[]) => {
			if (args[0] === "install") {
				await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "@rexvane/piweb", version: "2.0.0" }));
				// 0.3.7 就是这样发的：BUILD_ID 在，运行时清单不在
				await fs.rm(path.join(root, ".next", "required-server-files.json"));
			}
			return "";
		});
		await expect(createUpdateService({ root, run, versions, platform: "linux" }).runUpdate("piweb", { assertIdle: async () => {} }))
			.rejects.toThrow(/incomplete production build/);
	});

	/**
	 * 成品包没有 devDependencies，以前单独更新 pi 会走「装依赖 + npm run check」，在成品包里注定失败。
	 * 现在只换 pi 和配套依赖：引擎与 pi-ai 在 serverExternalPackages 里，重启即生效。
	 */
	describe("updating only pi inside the installed package", () => {
		const PI_VIEW = ["view", "@earendil-works/pi-coding-agent@latest", "version"];
		const PI_INSTALL = ["install", "--save-exact", "@earendil-works/pi-coding-agent@2.5.0", "@earendil-works/pi-ai@2.5.0", "@earendil-works/pi-agent-core@2.5.0", "@earendil-works/pi-codemode@2.5.0", "@earendil-works/pi-mcp@2.5.0", "@earendil-works/pi-telemetry@2.5.0", "@earendil-works/pi-tui@2.5.0", "@earendil-works/chord@2.5.0", "--omit=dev", "--no-audit", "--no-fund"];

		function piInstaller(root: string, version = "2.5.0") {
			return vi.fn(async (command: string, args: string[], options: CommandOptions) => {
				expect(command).toBe("npm");
				expect(options.cwd).toBe(root);
				if (args[0] === "view") return version + "\n";
				if (args[0] === "install") {
					const manifestFile = path.join(root, "node_modules", "@earendil-works", "pi-coding-agent", "package.json");
					await fs.mkdir(path.dirname(manifestFile), { recursive: true });
					await fs.writeFile(manifestFile, JSON.stringify({ version }));
				}
				return "";
			});
		}

		it("runs only the fixed npm command, without Git, a rebuild or a release manifest", async () => {
			const root = await npmInstallation();
			const run = piInstaller(root);
			const result = await createUpdateService({ root, run, versions, platform: "linux" }).runUpdate("pi", { assertIdle: async () => {} });
			expect(run.mock.calls.map(([, args]) => normalizeArgs(args))).toEqual([PI_VIEW, PI_INSTALL]);
			expect(result).toEqual({ buildDir: ".next", buildId: "installed-build", version: "2.5.0", needsRestart: true });
			await expect(fs.access(path.join(root, ".next-releases", "active.json"))).rejects.toThrow();
		});

		it("works on Windows too: the package directory itself is not replaced", async () => {
			const root = await npmInstallation();
			const service = createUpdateService({ root, run: piInstaller(root), versions, platform: "win32" });
			expect(await service.checkForUpdate("pi").then((check) => check.selfUpdate)).toBe(true);
			await expect(service.runUpdate("pi", { assertIdle: async () => {} })).resolves.toMatchObject({ version: "2.5.0" });
		});

		it("refuses while a session is running, before touching node_modules", async () => {
			const root = await npmInstallation();
			const run = piInstaller(root);
			const busy = async () => { throw new UpdateBusyError("session running"); };
			await expect(createUpdateService({ root, run, versions, platform: "linux" }).runUpdate("pi", { assertIdle: busy })).rejects.toThrow(/session running/);
			expect(run).not.toHaveBeenCalled();
		});

		it("fails when the installed build is incomplete instead of after a restart", async () => {
			const root = await npmInstallation();
			await fs.rm(path.join(root, ".next", "required-server-files.json"));
			await expect(createUpdateService({ root, run: piInstaller(root), versions, platform: "linux" }).runUpdate("pi", { assertIdle: async () => {} }))
				.rejects.toThrow(/incomplete production build/);
		});
	});
});
