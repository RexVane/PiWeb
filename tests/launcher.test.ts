import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http, { type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyProxyEnv, browserLaunchSpec, createLaunchPlan, isLoopback, isPiWebRunning, localUrl, nodeSupportsEnvProxy, parseLauncherArgs, probePort, readHttpProxySetting, readLaunchToken, RESTART_EXIT_CODE, runLauncher, tokenLoginUrl, UPDATE_AND_RESTART_EXIT_CODE, warmFirstPaint, FIRST_PAINT_ROUTES } from "../scripts/launcher.mjs";
import { runDev } from "../scripts/dev.mjs";
import { resolveBuildOutput, selectProductionBuild } from "../scripts/build-output.mjs";
import { recycleFixture } from "./fixtures/recycle";

vi.mock("../scripts/system-proxy.mjs", () => ({ readSystemProxy: vi.fn(() => null) }));

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it("keeps browser URLs out of Windows command text", () => {
	const url = "https://pi.example/?x=one&calc.exe&value='literal'";
	const spec = browserLaunchSpec(url, "win32");
	expect(spec.command).toBe("powershell.exe");
	expect(spec.args.join(" ")).not.toContain(url);
	expect(spec.args.join(" ")).not.toContain("calc.exe");
	expect(spec.env.PIWEB_BROWSER_URL).toBe(url);
});
it("rejects explicit auth-off for externally bound or public URL launches", async () => {
	const root = await installation(); await productionBuild(root);
	for (const args of [["--hostname", "0.0.0.0"], ["--public-url", "https://pi.example"]]) {
		expect(() => createLaunchPlan(root, parseLauncherArgs(args, {}), { PI_WEB_AUTH: "0" })).toThrow(/必须启用认证/);
	}
	expect(createLaunchPlan(root, parseLauncherArgs([], {}), { PI_WEB_AUTH: "0" }).env.PI_WEB_AUTH).toBe("0");
});

async function installation() {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-launcher-")));
	cleanups.push(() => recycleFixture(root));
	await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "pi-web", version: "1.0.0" }));
	// Mark it as a development checkout (test dev dependencies present) so the
	// launcher does not try to prepare an install-time production build.
	await fs.mkdir(path.join(root, "node_modules", "vitest"), { recursive: true });
	await fs.writeFile(path.join(root, "node_modules", "vitest", "package.json"), "{}");
	return root;
}

async function productionBuild(root: string, buildDir = ".next", buildId = "build-id") {
	const files = ["BUILD_ID", "routes-manifest.json", "build-manifest.json", "prerender-manifest.json", "server/app-paths-manifest.json"];
	for (const file of files) {
		const full = path.join(root, buildDir, file);
		await fs.mkdir(path.dirname(full), { recursive: true });
		await fs.writeFile(full, file === "BUILD_ID" ? buildId : "{}");
	}
	await fs.writeFile(path.join(root, buildDir, "required-server-files.json"), JSON.stringify({
		version: 1, config: { distDir: buildDir }, files: files.map((file) => `${buildDir}/${file}`),
	}));
}

async function fakeHttp(handler: (headers: IncomingHttpHeaders, response: ServerResponse) => void) {
	const server = http.createServer((request, response) => handler(request.headers, response));
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	cleanups.push(() => new Promise<void>((resolve, reject) => {
		server.close((error) => error ? reject(error) : resolve());
		server.closeAllConnections();
	}));
	const address = server.address() as { port: number };
	return { url: `http://127.0.0.1:${address.port}`, port: address.port };
}

const health = JSON.stringify({ success: true, data: { ok: true, service: "piweb" } });

describe("credential-free launcher health", () => {
	it("does not send a cookie or follow a forged PiWeb authentication challenge", async () => {
		const seen: IncomingHttpHeaders[] = [];
		const server = await fakeHttp((headers, response) => {
			seen.push(headers);
			response.writeHead(401, { "www-authenticate": 'Basic realm="PiWeb"' });
			response.end(health);
		});
		expect(await isPiWebRunning(server.url)).toBe(false);
		expect(seen).toHaveLength(1);
		expect(seen[0].authorization).toBeUndefined();
		expect(seen[0].cookie).toBeUndefined();
	});

	it("accepts only the minimal service signature and never upgrades it to authenticated probing", async () => {
		const seen: IncomingHttpHeaders[] = [];
		const server = await fakeHttp((headers, response) => { seen.push(headers); response.end(health); });
		expect(await isPiWebRunning(server.url)).toBe(true);
		expect(seen).toHaveLength(1);
		expect(seen[0].authorization).toBeUndefined();
		const old = await fakeHttp((_headers, response) => response.end(JSON.stringify({ success: true, data: { ok: true, piWeb: "anything" } })));
		expect(await isPiWebRunning(old.url)).toBe(false);
	});

	it("does not follow redirects and rejects oversized, malformed or slow responses", async () => {
		let targetHits = 0;
		const target = await fakeHttp((_headers, response) => { targetHits += 1; response.end(health); });
		const redirect = await fakeHttp((_headers, response) => { response.writeHead(302, { location: target.url }); response.end(); });
		expect(await isPiWebRunning(redirect.url)).toBe(false);
		expect(targetHits).toBe(0);
		const large = await fakeHttp((_headers, response) => response.end(`${" ".repeat(4096)}${health}`));
		expect(await isPiWebRunning(large.url)).toBe(false);
		const invalid = await fakeHttp((_headers, response) => response.end("not-json"));
		expect(await isPiWebRunning(invalid.url)).toBe(false);
		const slow = await fakeHttp(() => {});
		expect(await isPiWebRunning(slow.url, { timeoutMs: 30 })).toBe(false);
	});
});

describe("loopback-only development", () => {
	it.each(["0.0.0.0", "::", "192.168.1.5", "example.test", "::ffff:127.0.0.1"])("rejects dev on %s even with authentication on", async (hostname) => {
		const root = await installation();
		const options = parseLauncherArgs(["--dev", "--hostname", hostname], {});
		expect(() => createLaunchPlan(root, options, { PI_WEB_AUTH: "1" })).toThrow(/开发模式/);
		expect(() => createLaunchPlan(root, options, {})).toThrow(/开发模式/);
	});

	it("enables token auth for a public bind instead of refusing to start", async () => {
		const root = await installation();
		const options = parseLauncherArgs(["-H", "0.0.0.0"], {});
		// 仍然拒绝在没有生产构建时对外回退到 dev
		expect(() => createLaunchPlan(root, options, {})).toThrow(/build:release/);
		await productionBuild(root);
		const plan = createLaunchPlan(root, options, {});
		expect(plan.command).toBe("start");
		expect(plan.env.PI_WEB_AUTH).toBe("1");
		expect(plan.env.PI_WEB_LAUNCH_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(plan.env.PIWEB_BUILD_DIR).toBe(".next");
	});

	it("refuses to start when PI_WEB_PASSWORD is set instead of silently dropping authentication", async () => {
		// 静默忽略会让「本来有认证」的部署悄悄降级，所以这里必须拒绝启动
		const root = await installation();
		expect(() => createLaunchPlan(root, parseLauncherArgs([], {}), { PI_WEB_PASSWORD: "p" })).toThrow(/PI_WEB_PASSWORD 已被移除/);
		expect(() => createLaunchPlan(root, parseLauncherArgs(["-H", "0.0.0.0"], {}), { PI_WEB_PASSWORD: "p" })).toThrow(/启动令牌/);
	});

	it("derives the Host allowlist and the login link from --public-url", async () => {
		const root = await installation();
		await productionBuild(root);
		const options = parseLauncherArgs(["--public-url", "https://pi.example.com/ui/"], {});
		// 配了对外地址就等于暴露，即使绑的是回环也要开认证
		const plan = createLaunchPlan(root, options, { PI_WEB_TRUSTED_HOSTS: "other.example.com" });
		expect(plan.env.PI_WEB_AUTH).toBe("1");
		expect(plan.env.PI_WEB_TRUSTED_HOSTS).toBe("other.example.com,pi.example.com");
		expect(tokenLoginUrl(options.publicUrl, "tok")).toBe("https://pi.example.com/ui/?token=tok");
	});

	it("rejects malformed public URLs", () => {
		for (const value of ["ftp://x.test", "https://user:pw@x.test", "not a url"]) {
			expect(() => parseLauncherArgs(["--public-url", value], {}), value).toThrow();
		}
		expect(parseLauncherArgs([], {}).publicUrl).toBeNull();
		expect(parseLauncherArgs(["--public-url", "https://a.test/"], {}).publicUrl).toBe("https://a.test");
	});

	it("allows local fallback only without a failed release and creates isolated dev asset IDs", async () => {
		const root = await installation();
		const options = parseLauncherArgs([], {});
		const plan = createLaunchPlan(root, options, {});
		expect(plan.command).toBe("dev");
		expect(plan.env.PIWEB_DEV_ASSET_ID).toMatch(/^[a-z0-9]+-[a-z0-9]+$/);
		expect(plan.env.PIWEB_BUILD_DIR).toBeUndefined();
		for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "0:0:0:0:0:0:0:1"]) expect(isLoopback(host)).toBe(true);
		expect(isLoopback("127.500.1.2")).toBe(false);
		expect(localUrl("::", 30141)).toBe("http://[::1]:30141");
		expect(localUrl("0.0.0.0", 30141)).toBe("http://127.0.0.1:30141");
	});

	it("dev entry rejects environment and CLI overrides before any network or process action", async () => {
		const root = await installation();
		const start = vi.fn();
		const probe = vi.fn();
		const dependencies = { spawn: start, probePort: probe };
		await expect(runDev({ root, args: [], env: { PI_WEB_HOSTNAME: "0.0.0.0" }, dependencies })).rejects.toThrow(/开发模式/);
		await expect(runDev({ root, args: ["--hostname=0.0.0.0"], env: {}, dependencies })).rejects.toThrow(/开发模式/);
		expect(start).not.toHaveBeenCalled();
		expect(probe).not.toHaveBeenCalled();
		expect(() => parseLauncherArgs(["--hostname", "localhost@evil.test"], {})).toThrow();
		expect(() => parseLauncherArgs(["--hostname", "localhost&whoami"], {})).toThrow();
		expect(() => parseLauncherArgs(["--hostname"], {})).toThrow();
		expect(() => parseLauncherArgs(["--port", "0"], {})).toThrow();
		expect(() => parseLauncherArgs(["--unknown"], {})).toThrow();
	});
});

describe("first-paint warm-up", () => {
	/** 记录 (路径, 认证头) 后交给真实 fetch：既能断言顺序，也能断言凭据只发给确认过的服务。 */
	function recordingFetch(log: Array<{ path: string; authorization?: string }>): typeof fetch {
		return async (input, init) => {
			const headers = new Headers(init?.headers);
			const url = new URL(String(input));
			log.push({ path: url.pathname + url.search, authorization: headers.get("authorization") ?? undefined });
			return fetch(input, init);
		};
	}

	it("confirms the service without credentials, then warms sessions before the other first-paint routes", async () => {
		const server = await fakeHttp((_headers, response) => response.end(health));
		const log: Array<{ path: string; authorization?: string }> = [];
		expect(await warmFirstPaint(server.url, { fetchImpl: recordingFetch(log) })).toBe(true);
		expect(log[0]).toEqual({ path: "/api/health", authorization: undefined });
		expect(log[1].path).toBe("/api/sessions");
		expect(log.map((entry) => entry.path)).toContain("/api/models?view=picker");
		for (const route of FIRST_PAINT_ROUTES) expect(log.map((entry) => entry.path)).toContain(route);
		// 没有令牌就没有凭据可带：一条也不能凭空发出去
		expect(log.every((entry) => entry.authorization === undefined)).toBe(true);
	});

	it("never sends credentials to a port occupant that does not prove it is PiWeb", async () => {
		const seen: IncomingHttpHeaders[] = [];
		const server = await fakeHttp((headers, response) => {
			seen.push(headers);
			response.end(JSON.stringify({ success: true, data: { ok: true, service: "other" } }));
		});
		expect(await warmFirstPaint(server.url, { token: "launch-token", waitMs: 60, pollMs: 10 })).toBe(false);
		expect(seen.length).toBeGreaterThan(0);
		expect(seen.every((headers) => headers.authorization === undefined && headers.cookie === undefined)).toBe(true);
	});

	it("gives up silently when nothing ever answers", async () => {
		expect(await warmFirstPaint("http://127.0.0.1:1", { token: "launch-token", waitMs: 80, pollMs: 20 })).toBe(false);
	});

	it("exchanges the launch token for a cookie and never sends Basic", async () => {
		const log: Array<{ path: string; cookie?: string; authorization?: string }> = [];
		const server = await fakeHttp((headers, response) => {
			if (headers.cookie === "piweb_session_x=signed") {
				response.end(health);
				return;
			}
			response.writeHead(303, { "set-cookie": "piweb_session_x=signed; Path=/; HttpOnly", location: "/" });
			response.end();
		});
		const fetchImpl: typeof fetch = async (input, init) => {
			const headers = new Headers(init?.headers);
			log.push({
				path: new URL(String(input)).pathname,
				cookie: headers.get("cookie") ?? undefined,
				authorization: headers.get("authorization") ?? undefined,
			});
			return fetch(input, init);
		};
		expect(await warmFirstPaint(server.url, { fetchImpl, token: "launch-token", check: async () => true })).toBe(true);
		// 第一步是令牌换 Cookie，此时还没有凭据可带
		expect(log[0]).toMatchObject({ path: "/", cookie: undefined, authorization: undefined });
		expect(log.map((entry) => entry.path)).toContain("/api/version");
		// 之后每条路由都带换来的 Cookie，且绝不带 Basic
		expect(log.slice(1).every((entry) => entry.cookie === "piweb_session_x=signed" && entry.authorization === undefined)).toBe(true);
	});
});

describe("validated build output selection", () => {
	it("selects only a ready manifest build and rejects incomplete, failed, replaced and overridden output", async () => {
		const root = await installation();
		await productionBuild(root, ".next", "old");
		const buildDir = ".next-releases/test-release";
		await productionBuild(root, buildDir, "new");
		const manifest = path.join(root, ".next-releases", "active.json");
		const ready = { schema: 1, state: "ready", buildDir, buildId: "new" };
		await fs.writeFile(manifest, JSON.stringify(ready));
		expect(selectProductionBuild(root)).toEqual({ buildDir, buildId: "new" });
		expect(() => selectProductionBuild(root, ".next")).toThrow(/conflicts/);
		expect(createLaunchPlan(root, parseLauncherArgs([], {}), {}).env.PIWEB_BUILD_DIR).toBe(buildDir);
		await fs.writeFile(path.join(root, buildDir, "BUILD_ID"), "replaced");
		expect(() => selectProductionBuild(root)).toThrow(/BUILD_ID changed/);
		for (const state of ["building", "failed"]) {
			await fs.writeFile(manifest, JSON.stringify({ ...ready, state }));
			expect(selectProductionBuild(root)).toEqual({ buildDir: ".next", buildId: "old" });
			expect(selectProductionBuild(root, ".next")).toEqual({ buildDir: ".next", buildId: "old" });
		}
		await fs.writeFile(manifest, JSON.stringify({ ...ready, state: "unknown" }));
		expect(() => selectProductionBuild(root)).toThrow(/invalid release manifest/);
		await fs.writeFile(manifest, "{broken");
		expect(() => selectProductionBuild(root)).toThrow(/invalid release manifest/);
	});

	it("rejects build-ID-only stale output and unpromoted releases", async () => {
		const root = await installation();
		await fs.mkdir(path.join(root, ".next"));
		await fs.writeFile(path.join(root, ".next", "BUILD_ID"), "old");
		expect(() => selectProductionBuild(root)).toThrow();
		expect(() => selectProductionBuild(root, ".next-releases/unfinished")).toThrow(/not been promoted/);
	});

	it("rejects traversal, absolute paths, backslashes, empty values and linked output", async () => {
		const root = await installation();
		expect(resolveBuildOutput(root, undefined)).toBe(".next");
		expect(resolveBuildOutput(root, ".next-releases/abc_123-def")).toBe(".next-releases/abc_123-def");
		for (const bad of ["", "..", "../outside", "/tmp/out", "C:/out", ".next/../src", ".next-releases/../src", ".next-releases/a/b", ".next-releases\\id", ".next-releases/.hidden", ".next-releases/id "]) {
			expect(() => resolveBuildOutput(root, bad), bad).toThrow();
		}
		const outside = await installation();
		await fs.symlink(outside, path.join(root, ".next-releases"), process.platform === "win32" ? "junction" : "dir");
		expect(() => resolveBuildOutput(root, ".next-releases/id")).toThrow(/linked/);
	});
});

describe("launcher lifecycle without real child processes", () => {
	it("launches a scoped installation with its hoisted Next binary", async () => {
		const prefix = await installation();
		const root = path.join(prefix, "node_modules", "@rexvane", "piweb");
		const nextRoot = path.join(prefix, "node_modules", "next");
		const binary = path.join(nextRoot, "dist", "bin", "next");
		await fs.mkdir(path.join(root, "node_modules", "vitest"), { recursive: true });
		await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ name: "pi-web", version: "1.0.0" }));
		await fs.writeFile(path.join(root, "node_modules", "vitest", "package.json"), "{}");
		await fs.mkdir(path.dirname(binary), { recursive: true });
		await fs.writeFile(path.join(nextRoot, "package.json"), JSON.stringify({ name: "next", bin: { next: "./dist/bin/next" } }));
		await fs.writeFile(binary, "");
		await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn((_signal?: NodeJS.Signals | number) => true) });
		const start = vi.fn(() => { setImmediate(() => child.emit("exit", 0)); return child; });
		const result = await runLauncher({ root, args: ["--no-open"], env: {}, dependencies: { spawn: start, probePort: async () => "free", log: vi.fn() } });
		expect(result).toBe(0);
		expect(start.mock.calls[0]).toBeDefined();
		expect(start).toHaveBeenCalledWith(process.execPath, [binary, "start", "-p", "31415", "-H", "127.0.0.1"], expect.objectContaining({ cwd: root }));
	});

	it("skips unknown occupied ports and spawns the validated build on the next one", async () => {
		const root = await installation();
		await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn((_signal?: NodeJS.Signals | number) => true) });
		const start = vi.fn(() => { setImmediate(() => child.emit("exit", 0)); return child; });
		const checkHealth = vi.fn(async () => false);
		const checkPort = vi.fn().mockResolvedValueOnce("busy").mockResolvedValueOnce("free");
		const result = await runLauncher({ root, args: ["--no-open"], env: {}, dependencies: { spawn: start, probePort: checkPort, isPiWebRunning: checkHealth, log: vi.fn() } });
		expect(result).toBe(0);
		expect(start).toHaveBeenCalledWith(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", "31416", "-H", "127.0.0.1"], expect.objectContaining({ cwd: root, env: expect.objectContaining({ PIWEB_BUILD_DIR: ".next" }) }));
		expect(checkHealth.mock.calls[0]).toEqual(["http://127.0.0.1:31415"]);
		expect(child.kill).not.toHaveBeenCalled();
	});

	it("reuses only a public signature and treats permission errors as fatal, not another port", async () => {
		const root = await installation();
		const start = vi.fn();
		const dependencies = { spawn: start, probePort: vi.fn<typeof probePort>(async () => "busy"), isPiWebRunning: vi.fn(async () => true), log: vi.fn() };
		expect(await runLauncher({ root, args: ["--no-open"], env: {}, dependencies })).toBe(0);
		expect(start).not.toHaveBeenCalled();
		dependencies.probePort = vi.fn<typeof probePort>(async () => Object.assign(new Error("denied"), { code: "EACCES" }));
		await expect(runLauncher({ root, args: [], env: {}, dependencies })).rejects.toThrow(/EACCES/);
		expect(dependencies.probePort).toHaveBeenCalledTimes(1);
	});

	it("probes local fake HTTP as occupied without disturbing it", async () => {
		const server = await fakeHttp((_headers, response) => response.end(health));
		expect(await probePort(server.port, "127.0.0.1")).toBe("busy");
		expect(await isPiWebRunning(server.url)).toBe(true);
	});

	it("warms the first paint on the chosen port and still reports ready when the warm-up fails", async () => {
		const root = await installation();
		await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn((_signal?: NodeJS.Signals | number) => true) });
		const start = vi.fn(() => { setTimeout(() => child.emit("exit", 0), 40); return child; });
		const opened: string[] = [];
		const logs: string[] = [];
		let first = true;
		const warm = vi.fn(async (_url: string, _options?: Parameters<typeof warmFirstPaint>[1]) => { if (first) { first = false; throw new Error("warm-up exploded"); } return true; });
		const result = await runLauncher({
			root,
			args: [],
			env: {},
			dependencies: {
				spawn: start, probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true),
				openBrowser: async (url: string) => { opened.push(url); }, warmFirstPaint: warm, readCurrentLaunchToken: vi.fn(async () => "current_abcdefghijklmnop"), log: (message: string) => logs.push(message),
			},
		});
		expect(result).toBe(0);
		expect(warm).toHaveBeenCalledWith("http://127.0.0.1:31415", { signal: expect.any(AbortSignal), token: undefined });
		// 密码已移除：本机预热由代理自动签发会话 Cookie，不消耗一次性启动令牌
		expect(warm.mock.calls[0][1]).not.toHaveProperty("password");
		// 开了认证就直接开登录链接：用户手里还没有会话 Cookie，开裸地址只会撞上登录页
		expect(opened).toHaveLength(1);
		expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:31415\/\?token=[A-Za-z0-9_-]+$/);
		expect(logs.some((line) => line.includes("登录入口"))).toBe(true);
		expect(logs.some((line) => line.includes("?token="))).toBe(false);
		expect(logs.some((line) => line.includes("预热首屏"))).toBe(true);
		expect(logs.some((line) => line.includes("就绪"))).toBe(true);
	});

	it("warns and falls back to the unconsumed startup token when pipe lookup returns null", async () => {
		const root = await installation();
		await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
		const opened: string[] = [];
		const warnings: string[] = [];
		const result = await runLauncher({
			root,
			args: ["--public-url", "https://pi.example.com"],
			env: { PI_WEB_LAUNCH_TOKEN: "unconsumed_startup_token_123456" },
			dependencies: {
				spawn: vi.fn(() => { setTimeout(() => child.emit("exit", 0), 40); return child; }),
				probePort: vi.fn<typeof probePort>(async () => "free"),
				isPiWebRunning: vi.fn(async () => true),
				warmFirstPaint: vi.fn(async () => true),
				readCurrentLaunchToken: vi.fn(async () => null),
				openBrowser: async (url: string) => { opened.push(url); },
				warn: (message: string) => warnings.push(message),
				log: vi.fn(),
			},
		});
		expect(result).toBe(0);
		expect(opened).toEqual(["https://pi.example.com/?token=unconsumed_startup_token_123456"]);
		expect(warnings.some((line) => line.includes("未能从本地令牌管道读取最新启动令牌"))).toBe(true);
	});

	it("warns when attaching to an already running authenticated instance without a pipe token", async () => {
		const root = await installation();
		const opened: string[] = [];
		const warnings: string[] = [];
		await runLauncher({
			root,
			args: [],
			env: { PI_WEB_AUTH: "1" },
			dependencies: {
				spawn: vi.fn(),
				probePort: vi.fn<typeof probePort>(async () => "busy"),
				isPiWebRunning: vi.fn(async () => true),
				readCurrentLaunchToken: vi.fn(async () => null),
				openBrowser: async (url: string) => { opened.push(url); },
				warn: (message: string) => warnings.push(message),
				log: vi.fn(),
			},
		});
		expect(opened).toEqual(["http://127.0.0.1:31415"]);
		expect(warnings.some((line) => line.includes("未能从本地令牌管道读取当前启动令牌"))).toBe(true);
	});

	it("turns authentication on by default because the LAN entry is on by default", async () => {
		const root = await installation();
		await productionBuild(root);
		// 局域网入口默认开 → 同网段可达 → 认证必须默认开，否则等于白送
		expect(createLaunchPlan(root, parseLauncherArgs([], {}), {}).env.PI_WEB_AUTH).toBe("1");
		// 用户显式关掉就尊重它（此时局域网入口会自行跳过）
		expect(createLaunchPlan(root, parseLauncherArgs([], {}), { PI_WEB_AUTH: "0" }).env.PI_WEB_AUTH).toBe("0");
	});

	it("also enables authentication by default for local development", async () => {
		const root = await installation();
		const plan = createLaunchPlan(root, parseLauncherArgs(["--dev"], {}), {});
		expect(plan.command).toBe("dev");
		expect(plan.env.PI_WEB_AUTH).toBe("1");
		expect(plan.env.PI_WEB_LAUNCH_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(createLaunchPlan(root, parseLauncherArgs(["--dev", "--public-url", "https://a.test"], {}), {}).env.PI_WEB_AUTH).toBe("1");
	});

	it("opens the login link of an already running instance when it left its token behind", async () => {
		const root = await installation();
		const opened: string[] = [];
		const readCurrentLaunchToken = vi.fn(async () => "tok_abcdefghijklmnop");
		await runLauncher({
			root,
			args: [],
			env: {},
			dependencies: {
				spawn: vi.fn(), probePort: vi.fn<typeof probePort>(async () => "busy"), isPiWebRunning: vi.fn(async () => true),
				openBrowser: async (url: string) => { opened.push(url); }, readCurrentLaunchToken, log: vi.fn(),
			},
		});
		expect(readCurrentLaunchToken).toHaveBeenCalledWith(31415, {});
		expect(opened).toEqual(["http://127.0.0.1:31415/?token=tok_abcdefghijklmnop"]);
	});

	it("reads the running instance's token from <agentDir>/web-launch/<port>.token", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-agent-"));
		cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
		await fs.mkdir(path.join(dir, "web-launch"));
		await fs.writeFile(path.join(dir, "web-launch", "30141.token"), "tok_abcdefghijklmnop\n");
		await fs.writeFile(path.join(dir, "web-launch", "30142.token"), "not a token!\n");
		expect(readLaunchToken(30141, { PI_CODING_AGENT_DIR: dir })).toBe("tok_abcdefghijklmnop");
		expect(readLaunchToken(30142, { PI_CODING_AGENT_DIR: dir })).toBeNull();
		expect(readLaunchToken(30143, { PI_CODING_AGENT_DIR: dir })).toBeNull();
	});

	it("opens the plain URL when authentication is explicitly off", async () => {
		const root = await installation();
		await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
		const opened: string[] = [];
		const logs: string[] = [];
		await runLauncher({
			root,
			args: [],
			env: { PI_WEB_AUTH: "0", PIWEB_REMOTE_LAN: "0" },
			dependencies: {
				spawn: vi.fn(() => { setTimeout(() => child.emit("exit", 0), 40); return child; }),
				probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true),
				openBrowser: async (url: string) => { opened.push(url); }, warmFirstPaint: vi.fn(async () => true), log: (message: string) => logs.push(message),
			},
		});
		expect(opened).toEqual(["http://127.0.0.1:31415"]);
		expect(logs.some((line) => line.includes("登录链接"))).toBe(false);
	});
	it("opens the current rotated token after warmup consumes the startup token", async () => {
		const root = await installation(); await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
		const opened: string[] = []; const read = vi.fn(async () => "rotated_abcdefghijklmnop");
		await runLauncher({ root, args: [], env: { PI_WEB_LAUNCH_TOKEN: "original_abcdefghijklmnop" }, dependencies: {
			spawn: vi.fn(() => { setTimeout(() => child.emit("exit", 0), 40); return child; }), probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true), log: vi.fn(),
			warmFirstPaint: vi.fn(async () => true), readCurrentLaunchToken: read, openBrowser: async (url: string) => { opened.push(url); },
		} });
		expect(opened).toEqual(["http://127.0.0.1:31415/?token=rotated_abcdefghijklmnop"]);
	});
	it("uses the same explicit-zero authentication rule as the server for other flag spellings", async () => {
		const root = await installation(); await productionBuild(root);
		const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
		const opened: string[] = [];
		await runLauncher({ root, args: [], env: { PI_WEB_AUTH: "false" }, dependencies: {
			spawn: vi.fn(() => { setTimeout(() => child.emit("exit", 0), 40); return child; }), probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true), log: vi.fn(),
			warmFirstPaint: vi.fn(async () => true), readCurrentLaunchToken: vi.fn(async () => "verified_abcdefghijklmnop"), openBrowser: async (url: string) => { opened.push(url); },
		} });
		expect(opened).toEqual(["http://127.0.0.1:31415/?token=verified_abcdefghijklmnop"]);
	});

	it("never warms in development mode or when PIWEB_SKIP_WARMUP=1", async () => {
		const devRoot = await installation();
		const warm = vi.fn(async () => true);
		const spawn = vi.fn(() => { const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) }); setImmediate(() => child.emit("exit", 0)); return child; });
		const base = { spawn, probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true), warmFirstPaint: warm, log: vi.fn() };
		await runLauncher({ root: devRoot, args: ["--dev", "--no-open"], env: {}, dependencies: { ...base } });
		expect(warm).not.toHaveBeenCalled();
		const prodRoot = await installation();
		await productionBuild(prodRoot);
		await runLauncher({ root: prodRoot, args: ["--no-open"], env: { PIWEB_SKIP_WARMUP: "1" }, dependencies: { ...base } });
		expect(warm).not.toHaveBeenCalled();
	});
});

/**
 * pi 的 CLI 入口会把 httpProxy 设置写进环境并让 HTTP 客户端认代理；PiWeb 走 SDK，这一步得自己做，
 * 否则在 pi 终端里配好的代理到了网页端对模型请求完全不生效。
 */
describe("proxy environment for the server process", () => {
	it("fills in pi's httpProxy setting and turns on Node's env-proxy support", () => {
		const env: Record<string, string | undefined> = {};
		expect(applyProxyEnv(env, { proxySetting: "http://127.0.0.1:7890", nodeVersion: "24.12.0" })).toEqual({ proxy: "http://127.0.0.1:7890", source: "settings", supported: true });
		expect(env).toEqual({ HTTP_PROXY: "http://127.0.0.1:7890", HTTPS_PROXY: "http://127.0.0.1:7890", NODE_USE_ENV_PROXY: "1", NO_PROXY: "localhost,127.0.0.1,::1" });
	});

	it("leaves the environment alone when no proxy is configured anywhere", () => {
		const env: Record<string, string | undefined> = { PATH: "/usr/bin" };
		expect(applyProxyEnv(env, { proxySetting: null, nodeVersion: "24.12.0" })).toEqual({ proxy: null, source: null, supported: true });
		expect(env).toEqual({ PATH: "/usr/bin" });
	});

	it("lets the manual setting override automatic environment proxies, in either letter case", () => {
		const upper: Record<string, string | undefined> = { HTTPS_PROXY: "http://corp:3128" };
		expect(applyProxyEnv(upper, { proxySetting: "http://127.0.0.1:7890", nodeVersion: "24.12.0" })).toMatchObject({ proxy: "http://127.0.0.1:7890", source: "settings" });
		expect(upper).toMatchObject({ HTTPS_PROXY: "http://127.0.0.1:7890", HTTP_PROXY: "http://127.0.0.1:7890", NODE_USE_ENV_PROXY: "1" });
		// Windows 上变量名不分大小写：小写写法也算已设，不能再补一个只差大小写的重复键
		const lower: Record<string, string | undefined> = { http_proxy: "http://corp:3128", https_proxy: "http://corp:3128" };
		applyProxyEnv(lower, { proxySetting: "http://127.0.0.1:7890", nodeVersion: "24.12.0" });
		expect(Object.keys(lower).sort()).toEqual(["NODE_USE_ENV_PROXY", "NO_PROXY", "http_proxy", "https_proxy"]);
		expect(lower.https_proxy).toBe("http://127.0.0.1:7890");
	});

	it("inherits the system proxy only when the setting and environment are empty", () => {
		const systemProxy = { http: "http://system:8080", https: "http://system:8443", noProxy: "*.internal.example" };
		const env: Record<string, string | undefined> = {};
		expect(applyProxyEnv(env, { systemProxy, nodeVersion: "24.12.0" })).toMatchObject({ proxy: systemProxy.https, source: "system" });
		expect(env).toMatchObject({ HTTP_PROXY: systemProxy.http, HTTPS_PROXY: systemProxy.https, NO_PROXY: "localhost,127.0.0.1,::1,*.internal.example" });
		const explicit = { https_proxy: "http://env:3128", NO_PROXY: "custom.local" };
		expect(applyProxyEnv(explicit, { systemProxy, nodeVersion: "24.12.0" })).toMatchObject({ proxy: "http://env:3128", source: "env" });
		expect(explicit).toMatchObject({ https_proxy: "http://env:3128", NO_PROXY: "custom.local" });
		const all: Record<string, string | undefined> = {};
		applyProxyEnv(all, { systemProxy: { ...systemProxy, noProxy: "*" }, nodeVersion: "24.12.0" });
		expect(all.NO_PROXY).toBe("*");
	});

	it("respects the user's own NO_PROXY and NODE_USE_ENV_PROXY choices", () => {
		const env: Record<string, string | undefined> = { HTTP_PROXY: "http://corp:3128", no_proxy: "internal.example.com", NODE_USE_ENV_PROXY: "0" };
		applyProxyEnv(env, { nodeVersion: "24.12.0" });
		expect(env).toEqual({ HTTP_PROXY: "http://corp:3128", no_proxy: "internal.example.com", NODE_USE_ENV_PROXY: "0" });
	});

	it("reports an old Node instead of pretending the proxy is in effect", () => {
		expect(nodeSupportsEnvProxy("24.0.0")).toBe(true);
		expect(nodeSupportsEnvProxy("26.1.0")).toBe(true);
		expect(nodeSupportsEnvProxy("22.21.0")).toBe(true);
		expect(nodeSupportsEnvProxy("22.19.0")).toBe(false);
		expect(nodeSupportsEnvProxy("23.11.0")).toBe(false);
		const env: Record<string, string | undefined> = {};
		expect(applyProxyEnv(env, { proxySetting: "http://127.0.0.1:7890", nodeVersion: "22.19.0" })).toMatchObject({ supported: false, source: "settings" });
		// 变量照样给（bash 工具里的 curl / git 用得上），但不声称 Node 会走它
		expect(env).toEqual({ HTTP_PROXY: "http://127.0.0.1:7890", HTTPS_PROXY: "http://127.0.0.1:7890" });
	});

	it("reads httpProxy from the agent directory's settings.json and ignores a broken file", async () => {
		const agentDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-proxy-setting-")));
		cleanups.push(() => fs.rm(agentDir, { recursive: true, force: true }));
		const env = { PI_CODING_AGENT_DIR: agentDir };
		expect(readHttpProxySetting(env)).toBeNull();
		await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ httpProxy: "  http://127.0.0.1:7890 " }));
		expect(readHttpProxySetting(env)).toBe("http://127.0.0.1:7890");
		await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ httpProxy: "" }));
		expect(readHttpProxySetting(env)).toBeNull();
		await fs.writeFile(path.join(agentDir, "settings.json"), "{ not json");
		expect(readHttpProxySetting(env)).toBeNull();
	});

	it("starts the server with the proxy applied and says so without printing credentials", async () => {
		const root = await installation();
		const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
		const spawned: Array<Record<string, string | undefined>> = [];
		const logs: string[] = [];
		await runLauncher({
			root, args: ["--dev", "--no-open"], env: {},
			dependencies: {
				spawn: vi.fn((_command: string, _args: string[], options: { env?: Record<string, string | undefined> }) => { spawned.push(options.env ?? {}); setImmediate(() => child.emit("exit", 0)); return child; }),
				probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true),
				readHttpProxySetting: () => "http://alice:s3cret@proxy.example.com:8080",
				log: (message: string) => logs.push(message), warn: (message: string) => logs.push(message),
			},
		});
		expect(spawned[0]).toMatchObject({ HTTP_PROXY: "http://alice:s3cret@proxy.example.com:8080", HTTPS_PROXY: "http://alice:s3cret@proxy.example.com:8080" });
		const line = logs.find((message) => message.includes("代理"));
		expect(line).toBeTruthy();
		expect(line).not.toContain("s3cret");
		expect(line).not.toContain("alice");
	});

	it("detects the system proxy at launch and skips detection for a manual override", async () => {
		const root = await installation();
		const readSystemProxy = vi.fn(() => ({ http: "http://system:8080", https: "http://system:8080" }));
		const spawned: Array<Record<string, string | undefined>> = [];
		const launch = (proxySetting: string | null) => runLauncher({
			root, args: ["--dev", "--no-open"], env: {},
			dependencies: {
				spawn: vi.fn((_command: string, _args: string[], options: { env?: Record<string, string | undefined> }) => {
					const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
					spawned.push(options.env ?? {}); setImmediate(() => child.emit("exit", 0)); return child;
				}),
				probePort: vi.fn<typeof probePort>(async () => "free"), isPiWebRunning: vi.fn(async () => true),
				readHttpProxySetting: () => proxySetting, readSystemProxy, log: () => {},
			},
		});
		await launch(null);
		expect(spawned[0].HTTPS_PROXY).toBe("http://system:8080");
		await launch("http://manual:7890");
		expect(spawned[1].HTTPS_PROXY).toBe("http://manual:7890");
		await launch("direct");
		expect(spawned[2].HTTPS_PROXY).toBeUndefined();
		expect(spawned[2].PIWEB_PROXY_SOURCE).toBe("direct");
		expect(readSystemProxy).toHaveBeenCalledTimes(1);
	});

	it("automatically restarts a production server without reopening the browser when it exits with RESTART_EXIT_CODE", async () => {
		const root = await installation();
		await productionBuild(root);
		const spawned: Array<Record<string, string | undefined>> = [];
		const openBrowser = vi.fn(async () => {});
		const logs: string[] = [];
		let count = 0;
		const spawn = vi.fn((_command: string, _args: string[], options: { env?: Record<string, string | undefined> }) => {
			count += 1;
			spawned.push(options.env ?? {});
			const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
			const exitCode = count === 1 ? RESTART_EXIT_CODE : 0;
			setTimeout(() => child.emit("exit", exitCode), 30);
			return child;
		});
		const code = await runLauncher({
			root,
			args: [],
			env: {},
			dependencies: {
				spawn,
				probePort: vi.fn<typeof probePort>(async () => "free"),
				isPiWebRunning: vi.fn(async () => true),
				warmFirstPaint: vi.fn(async () => true),
				readCurrentLaunchToken: vi.fn(async () => "tok_abcdefghijklmnop"),
				openBrowser,
				log: (message: string) => logs.push(message),
			},
		});
		expect(code).toBe(0);
		expect(spawn).toHaveBeenCalledTimes(2);
		expect(spawned[0].PIWEB_RESTART_SUPPORTED).toBe("1");
		expect(spawned[1].PI_WEB_LAUNCH_TOKEN).toBe(spawned[0].PI_WEB_LAUNCH_TOKEN);
		expect(openBrowser).toHaveBeenCalledTimes(1);
		expect(logs.some((line) => line.includes("正在自动重启服务"))).toBe(true);
	});

	it("runs deferred npm global update outside package root on UPDATE_AND_RESTART_EXIT_CODE and restarts without reopening browser", async () => {
		const root = await installation();
		await productionBuild(root);
		const spawned: Array<Record<string, string | undefined>> = [];
		const openBrowser = vi.fn(async () => {});
		const logs: string[] = [];
		let count = 0;
		const spawn = vi.fn((_command: string, _args: string[], options: { env?: Record<string, string | undefined> }) => {
			count += 1;
			spawned.push(options.env ?? {});
			const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
			const exitCode = count === 1 ? UPDATE_AND_RESTART_EXIT_CODE : 0;
			setTimeout(() => child.emit("exit", exitCode), 30);
			return child;
		});
		const runCommand = vi.fn(async () => "");
		const code = await runLauncher({
			root,
			args: [],
			env: {},
			dependencies: {
				spawn,
				runCommand,
				probePort: vi.fn<typeof probePort>(async () => "free"),
				isPiWebRunning: vi.fn(async () => true),
				warmFirstPaint: vi.fn(async () => true),
				readCurrentLaunchToken: vi.fn(async () => "tok_abcdefghijklmnop"),
				openBrowser,
				log: (message: string) => logs.push(message),
			},
		});
		expect(code).toBe(0);
		expect(spawn).toHaveBeenCalledTimes(2);
		expect(runCommand).toHaveBeenCalledTimes(1);
		expect(runCommand).toHaveBeenCalledWith(
			"npm",
			expect.arrayContaining(["install", "-g", "@rexvane/piweb@latest", "--ignore-scripts"]),
			expect.objectContaining({ cwd: os.tmpdir() }),
		);
		expect(spawned[1].PIWEB_DEFERRED_UPDATE_ERROR).toBeUndefined();
		expect(openBrowser).toHaveBeenCalledTimes(1);
		expect(logs.some((line) => line.includes("新版安装完成，正在自动重启服务"))).toBe(true);
	});

	it("recovers existing service and passes sanitized PIWEB_DEFERRED_UPDATE_ERROR once when deferred update fails", async () => {
		const root = await installation();
		await productionBuild(root);
		const spawned: Array<Record<string, string | undefined>> = [];
		const warnings: string[] = [];
		let count = 0;
		const spawn = vi.fn((_command: string, _args: string[], options: { env?: Record<string, string | undefined> }) => {
			count += 1;
			spawned.push(options.env ?? {});
			const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
			const exitCode = count === 1 ? UPDATE_AND_RESTART_EXIT_CODE : count === 2 ? RESTART_EXIT_CODE : 0;
			setTimeout(() => child.emit("exit", exitCode), 30);
			return child;
		});
		const runCommand = vi.fn(async () => {
			throw Object.assign(new Error("EBUSY: resource busy or locked C:\\secret\\path"), { code: "EBUSY" });
		});
		const code = await runLauncher({
			root,
			args: ["--no-open"],
			env: {},
			dependencies: {
				spawn,
				runCommand,
				probePort: vi.fn<typeof probePort>(async () => "free"),
				isPiWebRunning: vi.fn(async () => true),
				warmFirstPaint: vi.fn(async () => true),
				readCurrentLaunchToken: vi.fn(async () => "tok_abcdefghijklmnop"),
				warn: (message: string) => warnings.push(message),
			},
		});
		expect(code).toBe(0);
		expect(spawn).toHaveBeenCalledTimes(3);
		expect(spawned[0].PIWEB_DEFERRED_UPDATE_ERROR).toBeUndefined();
		expect(spawned[1].PIWEB_DEFERRED_UPDATE_ERROR).toContain("安装目录正被其他程序占用");
		expect(spawned[1].PIWEB_DEFERRED_UPDATE_ERROR).not.toContain("C:\\secret\\path");
		expect(spawned[2].PIWEB_DEFERRED_UPDATE_ERROR).toBeUndefined();
		expect(warnings.some((line) => line.includes("后台安装新版失败"))).toBe(true);
	});
});
