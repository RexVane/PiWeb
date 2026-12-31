import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { acquireFileLock } from "./file-lock.mjs";
import { runCommand, terminateProcessTreeGracefully } from "./process-runner.mjs";
import { assertInstallation, readProductionBuild, selectProductionBuild } from "./build-output.mjs";
import { ensureInstallBuild, isProductionOnlyInstall, resolveNextBin } from "./install-build.mjs";
import { readSystemProxy } from "./system-proxy.mjs";
import { launchTokenIpcPath, launchIpcProof, validLaunchIpcProof } from "./web-auth-protocol.mjs";
import { lockChildEnvironment } from "./lock-child-env.mjs";
import { isolatedCommandEnv, OFFICIAL_REGISTRY_ARGS, readHttpProxySetting } from "./update-environment.mjs";
import { applyProxyEnv } from "./proxy-env.mjs";
export { readHttpProxySetting } from "./update-environment.mjs";
export { applyProxyEnv, nodeSupportsEnvProxy } from "./proxy-env.mjs";
export { isMainModule } from "./entrypoint.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** 服务更新后请求启动器自动重启的约定退出码（与 src/app/api/update/route.ts 保持一致） */
export const RESTART_EXIT_CODE = 75;
/** Windows npm 全局安装：子进程先退出释放目录占用，再由启动器在包目录外安装并重启 */
export const UPDATE_AND_RESTART_EXIT_CODE = 76;

/** @typedef {Record<string, string | undefined>} Environment */
/** @typedef {{port: number, hostname: string, publicUrl: string | null, noOpen: boolean, isDev: boolean, help: boolean}} ParsedOptions */
/** @typedef {import('node:events').EventEmitter & {kill(signal?: NodeJS.Signals | number): boolean}} LauncherChild */
/**
 * @typedef {Object} LauncherOptions
 * @property {string[]} [args]
 * @property {Environment} [env]
 * @property {string} [root]
 * @property {{log?: (message: string) => void, probePort?: typeof probePort,
 * isPiWebRunning?: typeof isPiWebRunning, openBrowser?: (url: string) => Promise<void>,
 * warmFirstPaint?: typeof warmFirstPaint, readCurrentLaunchToken?: typeof readCurrentLaunchToken,
 * readHttpProxySetting?: typeof readHttpProxySetting, readSystemProxy?: typeof readSystemProxy, warn?: (message: string) => void,
 * runCommand?: typeof runCommand,
 * spawn?: (command: string, args: string[], options: import('node:child_process').SpawnOptions) => LauncherChild}} [dependencies]
 */

function isPathInsideOrEqual(targetPath, rootPath) {
	try {
		const target = fs.realpathSync(targetPath);
		const base = fs.realpathSync(rootPath);
		const relative = path.relative(base, target);
		return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
	} catch {
		return false;
	}
}

function deferredUpdateCommandEnv(env, readProxy) {
	const commandEnv = isolatedCommandEnv(env);
	const proxy = readProxy(env);
	if (proxy === "direct") {
		delete commandEnv.http_proxy;
		delete commandEnv.HTTP_PROXY;
		delete commandEnv.https_proxy;
		delete commandEnv.HTTPS_PROXY;
	} else if (proxy) {
		const parsed = new URL(proxy);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("更新所用的代理地址必须是 HTTP 或 HTTPS。");
		commandEnv.http_proxy = commandEnv.HTTP_PROXY = commandEnv.https_proxy = commandEnv.HTTPS_PROXY = proxy;
	}
	return commandEnv;
}

function safeDeferredUpdateErrorMessage(error) {
	const text = error instanceof Error ? `${error.message} ${"code" in error ? String(error.code ?? "") : ""}` : String(error);
	if (/EBUSY|ENOTEMPTY/i.test(text)) {
		return "安装目录正被其他程序占用，已恢复原服务；请关闭占用目录的终端或文件管理器后重试，或手动运行 npm install -g @rexvane/piweb@latest。";
	}
	if (/EACCES|EPERM/i.test(text)) {
		return "没有写入全局 npm 目录的权限，已恢复原服务；请手动运行 npm install -g @rexvane/piweb@latest。";
	}
	return "后台自动安装新版失败，已恢复原服务；请检查网络后重试，或手动运行 npm install -g @rexvane/piweb@latest。";
}

export function isLoopback(hostname) {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (host === "localhost") return true;
	if (net.isIP(host) === 4) return host.startsWith("127.");
	return net.isIP(host) === 6 && new URL(`http://[${host}]`).hostname === "[::1]";
}

function normalizeHostname(value) {
	if (typeof value !== "string" || !value) throw new Error("无效监听地址");
	const host = value.toLowerCase().replace(/^\[([^\]]+)\]$/, "$1");
	if (net.isIP(host)) return host;
	if (host.length > 253 || !host.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
		throw new Error(`无效监听地址：${value}`);
	}
	return host;
}

/**
 * 对外地址（反代/隧道给用户看的那个 URL）。只用于拼登录链接和补 Host 白名单。
 * 去掉查询串与结尾斜杠，拼接时统一补。
 * @param {string | null | undefined} value
 * @returns {string | null}
 */
export function normalizePublicUrl(value) {
	if (value === null || value === undefined) return null;
	const trimmed = String(value).trim();
	if (!trimmed) return null;
	let url;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error(`无效的对外地址：${value}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`对外地址必须是 http/https：${value}`);
	if (url.username || url.password) throw new Error(`对外地址不能带凭据：${value}`);
	url.search = "";
	url.hash = "";
	return url.href.replace(/\/+$/, "");
}

/** 把令牌拼成可直接打开的登录链接 */
export function tokenLoginUrl(base, token) {
	return `${String(base).replace(/\/+$/, "")}/?token=${encodeURIComponent(token)}`;
}

/** agent 目录：`PI_CODING_AGENT_DIR`（支持 `~`），否则 `~/.pi/agent`；规则与 src/lib/web-secret.ts 一致 */
function agentDirOf(env) {
	const raw = env.PI_CODING_AGENT_DIR;
	const home = os.homedir();
	return !raw ? path.join(home, ".pi", "agent")
		: raw === "~" ? home
		: raw.startsWith("~/") || raw.startsWith("~\\") ? path.join(home, raw.slice(2))
		: raw;
}

/**
 * 读某个端口上正在运行的实例留下的启动令牌（服务端 publishLaunchToken 写的，
 * 位置是 `<agentDir>/web-launch/<端口>.token`）。
 * 没有、读不了、内容不像令牌都返回 null —— 调用方退回打开裸地址。
 * @param {number} port
 * @param {Environment} [env]
 * @returns {string | null}
 */
export function readLaunchToken(port, env = process.env) {
	try {
		const token = fs.readFileSync(path.join(agentDirOf(env), "web-launch", `${port}.token`), "utf8").trim();
		return /^[A-Za-z0-9_-]{16,}$/.test(token) ? token : null;
	} catch {
		return null;
	}
}

/**
 * Confirm or renew a local launch credential through the private IPC endpoint.
 * @param {number} port
 * @param {Environment} [env]
 * @returns {Promise<string | null>}
 */
export async function readCurrentLaunchToken(port, env = process.env, { timeoutMs = 2000 } = {}) {
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const token = readLaunchToken(port, env);
		if (!token) return null;
		const result = await new Promise((resolve) => {
			const socket = net.connect(launchTokenIpcPath(agentDirOf(env), String(port)));
			const clientNonce = randomBytes(32).toString("base64url");
			let serverNonce;
			let response = "";
			let finished = false;
			const finish = (value) => { if (!finished) { finished = true; clearTimeout(timer); socket.destroy(); resolve(value); } };
			const timer = setTimeout(() => finish({ error: "unavailable" }), timeoutMs);
			socket.once("connect", () => socket.write(`${JSON.stringify({ clientNonce })}\n`));
			socket.on("data", (chunk) => {
				response += chunk.toString("utf8");
				if (Buffer.byteLength(response, "utf8") > 1024) { finish({ error: "unavailable" }); return; }
				while (response.includes("\n") && !finished) try {
					const boundary = response.indexOf("\n");
					const message = JSON.parse(response.slice(0, boundary));
					response = response.slice(boundary + 1);
					if (!serverNonce) {
						if (typeof message.serverNonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(message.serverNonce)
							|| !validLaunchIpcProof(message.proof, token, "server", clientNonce, message.serverNonce)) { finish({ error: "invalid_token" }); return; }
						serverNonce = message.serverNonce;
						socket.write(`${JSON.stringify({ proof: launchIpcProof(token, "client", clientNonce, serverNonce) })}\n`);
					} else {
						finish(validLaunchIpcProof(message.proof, token, "ready", clientNonce, serverNonce) ? { ready: true } : { error: "invalid_token" });
					}
				} catch { finish({ error: "unavailable" }); }
			});
			socket.once("error", () => finish({ error: "unavailable" }));
			socket.once("close", () => finish({ error: "unavailable" }));
		});
		if (result?.ready) return readLaunchToken(port, env);
		if (result?.error !== "invalid_token") return null;
	}
	return null;
}

/**
 * pi 的 `httpProxy` 设置（agent 目录的 settings.json）。读不到、写坏了、没设都返回 null。
 * 按标准 JSON 读：这份文件由 pi 和 PiWeb 的设置面板写，两边写出来的都是标准 JSON。
 * @param {Environment} [env]
 * @returns {string | null}
 */
/** Node 自带的环境变量代理（NODE_USE_ENV_PROXY）：24.0 起支持，22.x 从 22.21 起 */

/** 日志里的代理地址：去掉账号密码 */
function redactProxy(proxy) {
	try {
		const url = new URL(proxy);
		if (url.username || url.password) {
			url.username = "";
			url.password = "";
			return `${url.href.replace(/\/$/, "")}（已隐去账号）`;
		}
		return url.href.replace(/\/$/, "");
	} catch {
		return "（格式无法解析）";
	}
}


function mergeHostnames(current, hostname) {
	const list = (current ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
	if (hostname && !list.includes(hostname)) list.push(hostname);
	return list.join(",");
}

function authenticationEnabled(value) {
	return String(value ?? "1").trim() !== "0";
}

/** @param {string[]} [args] @param {Environment} [env] @returns {ParsedOptions} */
export function parseLauncherArgs(args = [], env = process.env) {
	let port = Number(env.PORT || 31415);
	let hostname = env.PI_WEB_HOSTNAME || "127.0.0.1";
	let publicUrl = env.PI_WEB_PUBLIC_URL ?? null;
	let noOpen = env.PI_WEB_NO_OPEN === "1";
	let isDev = env.PI_WEB_DEV === "1";
	let help = false;
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i];
		if (arg === "-p" || arg === "--port") port = Number(args[++i]);
		else if (arg.startsWith("--port=")) port = Number(arg.slice(7));
		else if (arg === "-H" || arg === "--hostname") hostname = args[++i];
		else if (arg.startsWith("--hostname=")) hostname = arg.slice(11);
		else if (arg === "--public-url") publicUrl = args[++i];
		else if (arg.startsWith("--public-url=")) publicUrl = arg.slice(13);
		else if (arg === "--no-open") noOpen = true;
		else if (arg === "--dev") isDev = true;
		else if (arg === "-h" || arg === "--help") help = true;
		else throw new Error(`未知参数：${arg}`);
	}
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`无效端口：${port}`);
	return { port, hostname: normalizeHostname(hostname), publicUrl: normalizePublicUrl(publicUrl), noOpen, isDev, help };
}

/**
 * @param {string} root
 * @param {ParsedOptions} options
 * @param {Environment} [env]
 * @returns {{root: string, command: 'dev' | 'start', env: Environment}}
 */
export function createLaunchPlan(root, options, env = process.env) {
	// 拒绝启动而不是静默忽略：设了 PI_WEB_PASSWORD 的部署本来是有认证的，
	// 悄悄放过就会让它在没有任何登录要求的情况下继续对外服务。
	if (env.PI_WEB_PASSWORD) {
		throw new Error("PI_WEB_PASSWORD 已被移除：密码登录不再存在，认证现在只用启动令牌（PI_WEB_AUTH=1，启动器默认已开）。请删掉这个环境变量再重试。");
	}
	const loopback = isLoopback(options.hostname);
	if (!loopback && options.isDev) {
		throw new Error("拒绝非本机开发模式：启动令牌认证保护不了 Next 开发工具端点。请绑定 127.0.0.1，或先运行 npm run build:release 后用生产模式启动。");
	}
	const publicUrl = options.publicUrl ?? null;
	if (String(env.PI_WEB_AUTH ?? "").trim() === "0" && (!loopback || publicUrl)) {
		throw new Error("对外连接必须启用认证：请移除 PI_WEB_AUTH=0，或仅绑定本机地址且不配置公开地址。");
	}
	const installation = assertInstallation(root);
	const build = options.isDev ? null : selectProductionBuild(installation, env.PIWEB_BUILD_DIR);
	if (!build && !loopback) {
		throw new Error("找不到可用生产构建，拒绝对外自动回退到开发模式。请先运行 npm run build:release，再以相同启动参数重试。");
	}
	const command = options.isDev || !build ? "dev" : "start";
	const childEnv = {
		...env,
		PI_WEB_ROOT: installation,
		PI_WEB_LISTEN_HOST: options.hostname,
		PYTHONUTF8: env.PYTHONUTF8 ?? "1",
		PYTHONIOENCODING: env.PYTHONIOENCODING ?? "utf-8",
	};
	// 每次启动换一个启动令牌；调用方已经给出就沿用（便于测试与外部编排）。
	if (!childEnv.PI_WEB_LAUNCH_TOKEN) childEnv.PI_WEB_LAUNCH_TOKEN = randomBytes(32).toString("base64url");
	// 每种启动方式都默认启用认证，并由下面的登录链接自动进入；不再需要手动常设环境变量。
	// 显式关闭仍留给已有部署，远程入口会继续拒绝无认证运行。
	if (!String(childEnv.PI_WEB_AUTH ?? "").trim()) childEnv.PI_WEB_AUTH = "1";
	// 反代会把外部主机名原样转给后端，不进白名单会被判 untrusted host。
	if (publicUrl) {
		childEnv.PI_WEB_PUBLIC_URL = publicUrl;
		childEnv.PI_WEB_TRUSTED_HOSTS = mergeHostnames(childEnv.PI_WEB_TRUSTED_HOSTS, new URL(publicUrl).hostname.toLowerCase());
	} else {
		delete childEnv.PI_WEB_PUBLIC_URL;
	}
	if (command === "start") childEnv.PIWEB_BUILD_DIR = build.buildDir;
	else {
		delete childEnv.PIWEB_BUILD_DIR;
		childEnv.PIWEB_DEV_ASSET_ID = `${Date.now().toString(36)}-${process.pid.toString(36)}`;
		childEnv.NODE_OPTIONS = [env.NODE_OPTIONS, "--max-old-space-size=3072"].filter(Boolean).join(" ");
	}
	return { root: installation, command, env: childEnv };
}

export function localUrl(hostname, port) {
	const host = hostname === "0.0.0.0" ? "127.0.0.1" : hostname === "::" ? "::1" : hostname;
	return `http://${net.isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}

/**
 * Never send credentials to a port occupant, even if it forges PiWeb JSON/401.
 * @param {string} base
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number, signal?: AbortSignal}} [options]
 * @returns {Promise<boolean>}
 */
export async function isPiWebRunning(base, { fetchImpl = fetch, timeoutMs = 1500, signal } = {}) {
	try {
		const url = new URL("/api/health", base);
		if (url.username || url.password || url.protocol !== "http:") return false;
		const timeout = AbortSignal.timeout(timeoutMs);
		const response = await fetchImpl(url, {
			credentials: "omit",
			redirect: "error",
			headers: { accept: "application/json" },
			signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		});
		if (response.status !== 200 || !response.body) return false;
		const reader = response.body.getReader();
		let text = "";
		let bytes = 0;
		const decoder = new TextDecoder();
		try {
			for (;;) {
				const chunk = await reader.read();
				if (chunk.done) break;
				bytes += chunk.value.byteLength;
				if (bytes > 4096) return false;
				text += decoder.decode(chunk.value, { stream: true });
			}
			text += decoder.decode();
		} finally {
			await reader.cancel().catch(() => {});
			reader.releaseLock();
		}
		const body = JSON.parse(text);
		return body?.success === true && body?.data?.ok === true && body?.data?.service === "piweb";
	} catch {
		return false;
	}
}

/** 预热要打的四个首屏路由（会话列表 / 工作区 / 模型目录 / pi 设置） */
export const FIRST_PAINT_ROUTES = ["/api/sessions", "/api/workspaces", "/api/models?view=picker", "/api/pi-settings"];

/** @param {number} ms @param {AbortSignal} [signal] */
function delay(ms, signal) {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref?.();
		signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
	});
}

/**
 * 先准备首屏会话列表，避免首次索引与模型目录等初始化争用同一进程。
 * 身份确认与 Cookie 交换后，启动器只等一次有超时的列表预热尝试；版本、
 * 工作区、模型与设置随后并发准备，不延长就绪等待。预热失败不阻止启动。
 *
 * @param {string} base
 * @param {{fetchImpl?: typeof fetch, token?: string, timeoutMs?: number, waitMs?: number,
 * pollMs?: number, check?: typeof isPiWebRunning, signal?: AbortSignal}} [options]
 * @returns {Promise<boolean>} 是否成功读完首个会话列表响应
 */
export async function warmFirstPaint(base, { fetchImpl = fetch, token, timeoutMs = 20_000, waitMs = 60_000, pollMs = 25, check = isPiWebRunning, signal } = {}) {
	const timeoutFor = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs));
	// 身份确认不带凭据（与 isPiWebRunning 的既有约定一致）：端口可能被别的进程抢走。
	const deadline = Date.now() + waitMs;
	for (;;) {
		if (signal?.aborted) return false;
		if (await check(base, { fetchImpl, timeoutMs: Math.min(1500, timeoutMs), signal })) break;
		if (Date.now() >= deadline) return false;
		await delay(pollMs, signal);
	}
	// 令牌只认根路径的 GET：先换到 Cookie，后面几条路由才有资格预热。
	let cookie;
	if (token) {
		try {
			const response = await fetchImpl(new URL(tokenLoginUrl("/", token), base), { credentials: "omit", redirect: "manual", signal: timeoutFor() });
			const match = /^([^;]+)/.exec(response.headers.get("set-cookie") ?? "");
			if (match) cookie = match[1];
			await response.arrayBuffer().catch(() => undefined);
		} catch {
			/* 换不到就退化成只预热公开路由 */
		}
	}
	const headers = {};
	if (cookie) headers.cookie = cookie;
	const headerInit = Object.keys(headers).length > 0 ? headers : undefined;
	const get = async (route, extraHeaders) => {
		if (signal?.aborted) return { ok: false, status: 0 };
		try {
			const mergedHeaders = extraHeaders ? { ...(headerInit ?? {}), ...extraHeaders } : headerInit;
			const response = await fetchImpl(new URL(route, base), { credentials: "omit", redirect: "error", headers: mergedHeaders, signal: timeoutFor() });
			// 只需让服务端把这条路由跑完；响应体要么丢弃，要么读干净以释放连接。
			await response.arrayBuffer();
			return { ok: response.ok, status: response.status };
		} catch {
			/* 预热失败不影响启动 */
			return { ok: false, status: 0 };
		}
	};
	let sessions = await get("/api/sessions");
	if (signal?.aborted) return false;
	// F1：本机直连自动签发 Cookie 的分支已删除（proxy 侧死代码），预热不再伪造
	// `x-piweb-warmup` 去换会话 Cookie；没有令牌就只预热公开路由。
	const backgroundHeaders = cookie ? { cookie } : undefined;
	for (const route of ["/api/version", ...FIRST_PAINT_ROUTES.filter((route) => route !== "/api/sessions")]) void get(route, backgroundHeaders);
	return sessions.ok;
}

/** @param {number} port @param {string} hostname @returns {Promise<'busy' | 'free' | NodeJS.ErrnoException>} */
export function probePort(port, hostname) {
	return new Promise((resolve) => {
		const server = net.createServer();
		server.once("error", (error) => resolve(error.code === "EADDRINUSE" ? "busy" : error));
		server.once("listening", () => server.close(() => resolve("free")));
		server.listen({ port, host: hostname, exclusive: true });
	});
}

export function browserLaunchSpec(url, platform = process.platform) {
	if (platform === "win32") {
		// The URL is data in the child environment, never command text interpreted
		// by cmd or PowerShell. Ampersands/quotes cannot create another command.
		return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath $env:PIWEB_BROWSER_URL"], env: { ...process.env, PIWEB_BROWSER_URL: url } };
	}
	return { command: platform === "darwin" ? "open" : "xdg-open", args: [url], env: process.env };
}
export async function openBrowser(url, platform = process.platform) {
	const { command, args, env } = browserLaunchSpec(url, platform);
	const win32 = platform === "win32";
	const child = spawn(command, args, { env, detached: !win32, stdio: "ignore", windowsHide: true });
	if (!win32) {
		child.once("error", () => {});
		child.unref();
		return;
	}
	// Windows 的 powershell.exe 在 detached: true（DETACHED_PROCESS）下会跳过 -Command；
	// 用 detached: false 并等 Start-Process 触发完浏览器再返回，避免复用实例先退出带走子进程。
	await new Promise((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			child.unref?.();
			finish();
		}, 5_000);
		timer.unref?.();
		child.once("error", finish);
		child.once("close", finish);
	});
}

async function resolveExistingInstanceUrl(port, url, env, dependencies, warn, authOn = authenticationEnabled(env.PI_WEB_AUTH)) {
	const token = await (dependencies.readCurrentLaunchToken ?? readCurrentLaunchToken)(port, env);
	if (!token && authOn) {
		warn?.("[piweb] 未能从本地令牌管道读取当前启动令牌，已直接打开页面地址。");
	}
	return token ? tokenLoginUrl(url, token) : url;
}

/**
 * Import-safe entrypoint; injectable I/O keeps launcher tests off real services.
 * @param {LauncherOptions} [options]
 * @returns {Promise<number>}
 */
async function runLauncherInner({ args = process.argv.slice(2), env = process.env, root = DEFAULT_ROOT, dependencies = {} } = {}, instanceLock) {
	const options = parseLauncherArgs(args, env);
	const log = dependencies.log ?? console.log;
	if (options.help) {
		log("Usage: pi web [-p, --port <port>] [-H, --hostname <host>] [--public-url <url>] [--dev] [--no-open]");
		log("默认绑定 127.0.0.1:31415；端口被占自动 +1。开发模式仅允许本机监听。");
		log("非本机监听、或配了 --public-url，都会自动启用启动令牌认证（PI_WEB_AUTH=1）。");
		log("对外监听必须使用生产构建。构建/恢复发布：npm run build:release。");
		return 0;
	}
	// A finished build is selected, fully verified and consumed by the plan in one
	// synchronous call. Do not first verify it in ensureInstallBuild and then hash
	// the same files again here. No validation result survives this invocation.
	let plan;
	try { plan = createLaunchPlan(root, options, env); }
	catch (error) {
		if (options.isDev) throw error;
		// An incomplete production-only installation may still be repaired below.
	}
	// Keep first-install preparation and repair before probing/reusing a service.
	// A checkout without a production build retains its local development fallback.
	if (!plan || (!options.isDev && plan.command !== "start")) {
		const prepared = ensureInstallBuild(root, { log, warn: dependencies.warn ?? console.warn });
		if (prepared === "failed" && isProductionOnlyInstall(root)) {
			// 常见根因：包目录属主不是当前用户（sudo 安装残留），构建产物写不进去
			let owner = "";
			try {
				const stat = fs.statSync(root);
				if (typeof stat.uid === "number" && stat.uid !== process.getuid?.()) {
					owner = `\n此安装目录属主不是当前用户（uid ${stat.uid}）——之前可能用 sudo 安装过。修复：sudo chown -R $(whoami) "${root}"，然后重试 piweb。`;
				}
			} catch { /* diagnostics only */ }
			throw new Error(`无法准备生产构建，且该安装没有开发依赖。请用 \`npm rebuild -g @rexvane/piweb\` 重试，或改用仓库中的 npm run dev。${owner}`);
		}
		plan = createLaunchPlan(root, options, env);
	}
	const checkPort = dependencies.probePort ?? probePort;
	const checkHealth = dependencies.isPiWebRunning ?? isPiWebRunning;
	const browse = dependencies.openBrowser ?? openBrowser;
	const start = dependencies.spawn ?? spawn;
	let port = options.port;
	for (let attempts = 0; ; attempts += 1) {
		const state = await checkPort(port, options.hostname);
		if (state === "free") break;
		if (state !== "busy") throw new Error(`无法监听 ${options.hostname}:${port}：${state.code ?? state.message ?? state}`);
		const url = localUrl(options.hostname, port);
		if (await checkHealth(url)) {
			log(`[piweb] 检测到已有 PiWeb：${url}（未发送凭据）`);
			if (!options.noOpen) {
				await browse(await resolveExistingInstanceUrl(port, url, env, dependencies, dependencies.warn ?? console.warn, authenticationEnabled(plan.env.PI_WEB_AUTH)));
			}
			return 0;
		}
		if (attempts >= 50 || port >= 65535) throw new Error(`连续 ${attempts + 1} 个端口都被占用，请用 -p 指定端口`);
		log(`[piweb] 端口 ${port} 被占用，尝试 ${port + 1}`);
		port += 1;
	}
	const url = localUrl(options.hostname, port);
	const loginBase = options.publicUrl ?? url;
	const authOn = authenticationEnabled(plan.env.PI_WEB_AUTH);
	const warn = dependencies.warn ?? console.warn;
	const next = resolveNextBin(plan.root) ?? path.join(plan.root, "node_modules", "next", "dist", "bin", "next");

	function prepareChildEnv(currentPlan, isRestart) {
		currentPlan.env.PIWEB_PORT = String(port);
		currentPlan.env.PORT = String(port);
		currentPlan.env.PIWEB_HTTP_GUARD = "1";
		if (currentPlan.command === "start") currentPlan.env.PIWEB_RESTART_SUPPORTED = "1";
		else delete currentPlan.env.PIWEB_RESTART_SUPPORTED;
		currentPlan.env.NODE_OPTIONS = [currentPlan.env.NODE_OPTIONS, `--import=${JSON.stringify(pathToFileURL(path.join(DEFAULT_ROOT, "scripts", "http-request-guard.mjs")).href)}`].filter(Boolean).join(" ");
		const proxySetting = (dependencies.readHttpProxySetting ?? readHttpProxySetting)(env);
		const hasProxyEnv = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some((key) => currentPlan.env[key]?.trim());
		const systemProxy = !proxySetting && !hasProxyEnv ? (dependencies.readSystemProxy ?? readSystemProxy)() : null;
		currentPlan.env.PIWEB_INHERITED_HTTP_PROXY = (env.http_proxy || env.HTTP_PROXY || "").trim();
		currentPlan.env.PIWEB_INHERITED_HTTPS_PROXY = (env.https_proxy || env.HTTPS_PROXY || "").trim();
		const proxy = applyProxyEnv(currentPlan.env, { proxySetting, systemProxy });
		currentPlan.env.PIWEB_PROXY_SOURCE = proxy.source ?? "none";
		if (!isRestart) {
			log(`[piweb] 启动 ${url} (${currentPlan.command} 模式)`);
			if (proxy.source === "direct") {
				log("[piweb] 模型请求使用直连（已禁用代理）");
			} else if (proxy.proxy) {
				const from = proxy.source === "settings" ? "手动设置" : proxy.source === "system" ? "系统代理" : "环境变量";
				if (proxy.supported) log(`[piweb] 模型请求走代理 ${redactProxy(proxy.proxy)}（来自${from}）`);
				else warn(`[piweb] 配了代理（来自${from}），但 Node ${process.versions.node} 不支持按环境变量走代理，模型请求仍是直连。请升级到 Node 24 或 22.21 以上。`);
			}
			if (authOn) log(isLoopback(options.hostname) && !options.publicUrl ? "[piweb] 本地直连免认证；局域网与远程访问已启用启动令牌认证" : "[piweb] 已启用启动令牌认证");
			if (!isLoopback(options.hostname)) {
				for (const addresses of Object.values(os.networkInterfaces())) {
					for (const address of addresses ?? []) {
						if (address.family === "IPv4" && !address.internal && !address.address.startsWith("169.254.")) {
							log(`[piweb] 局域网/手机访问地址（需同一网络）：http://${address.address}:${port}`);
						}
					}
				}
			}
			// Only the browser receives a launch credential; redirected terminal logs do not.
			if (authOn) {
				if (options.publicUrl) log(`[piweb] 对外地址：${options.publicUrl}`);
				log("[piweb] 登录入口会自动在本机浏览器打开；需要重新登录时再次运行 piweb。");
			}
		}
	}

	instanceLock?.updateMetadata({ port, hostname: options.hostname, root: plan.root });
	let stopping = false;
	let activeChild = null;
	let rapidRestarts = 0;
	let lastRestartAt = 0;
	let pendingDeferredUpdateError = "";
	const shutdown = () => {
		if (stopping) return;
		stopping = true;
		if (activeChild) void terminateProcessTreeGracefully(activeChild).catch(() => {});
	};
	process.once("SIGINT", shutdown);
	process.once("SIGTERM", shutdown);

	try {
		for (let isRestart = false; ; isRestart = true) {
			if (isRestart) {
				const now = Date.now();
				rapidRestarts = lastRestartAt && now - lastRestartAt < 5_000 ? rapidRestarts + 1 : 0;
				lastRestartAt = now;
				if (rapidRestarts > 2) {
					warn("[piweb] 重启过于频繁，已停止自动重启。");
					return 1;
				}
				const token = plan.env.PI_WEB_LAUNCH_TOKEN;
				plan = createLaunchPlan(root, options, env);
				if (token) plan.env.PI_WEB_LAUNCH_TOKEN = token;
				instanceLock?.updateMetadata({ port, hostname: options.hostname, root: plan.root });
			}
			if (pendingDeferredUpdateError) {
				plan.env.PIWEB_DEFERRED_UPDATE_ERROR = pendingDeferredUpdateError;
				pendingDeferredUpdateError = "";
			} else {
				delete plan.env.PIWEB_DEFERRED_UPDATE_ERROR;
			}
			prepareChildEnv(plan, isRestart);
			const currentPlan = plan;
			/**
			 * 服务进程的工作目录**必须是项目根目录**，不能用 `next [directory]` 传参代替。
			 *
			 * 曾试过把工作目录移到安装目录之外、改由 `next [directory]` 传入项目目录，
			 * 目的是让 Windows 上 npm 能替换正在运行的包（进程 cwd 落在包目录内时改名为 EBUSY）。
			 * 这条路在 Next 16.4.0 上不成立，原因在 Next 内部：
			 *
			 *   1. `build/define-env.js` 把 `path.relative(process.cwd(), projectPath)` 作为
			 *      `__NEXT_RELATIVE_PROJECT_DIR` 烘焙进产物；
			 *   2. 处理请求时 `server/route-modules/route-module.js` 用
			 *      `join(process.cwd(), relativeProjectDir)` 还原项目目录。
			 *
			 * 于是 cwd 一旦不等于项目目录，还原结果就是错的：
			 *   - 生产构建烘焙的是空串（构建时 cwd 就是项目根），`join(cwd, "")` 直接等于 cwd；
			 *   - 跨盘符（cwd 在 C:、项目在 D:）时 `path.relative` 直接返回绝对路径，
			 *     `join(cwd, "D:\\...")` 拼成 `C:\\...\\run\\D:\\...\\PiWeb` 这种双份路径，
			 *     表现为 `ENOENT ... routes-manifest.json`。
			 *
			 * 所以 cwd 保持项目根；Windows 上「服务运行时就地自我更新」改为让用户先停服务再装
			 * （update-service 会据此退回复制命令，见 canSelfUpdateNpmInstall）。
			 */
			const child = start(process.execPath, [next, currentPlan.command, ...(currentPlan.command === "dev" ? ["--webpack"] : []), "-p", String(port), "-H", options.hostname], {
				cwd: currentPlan.root, stdio: "inherit", env: instanceLock ? lockChildEnvironment(currentPlan.env, instanceLock.file, instanceLock.token) : currentPlan.env, windowsHide: true, detached: process.platform !== "win32",
			});
			activeChild = child;
			if (child.pid) instanceLock?.childStarted(child.pid);
			const controller = new AbortController();
			let timer;
			// 首屏预热：开发模式每次请求都要现场编译，预热只会白占 CPU，因此只在生产模式下做。
			// 本机地址通过代理自动签发会话 Cookie 预热，避免消耗一次性的启动令牌。
			const canRunWarmup = currentPlan.command !== "dev" && env.PIWEB_SKIP_WARMUP !== "1";
			const warmToken = canRunWarmup && authOn && !isLoopback(new URL(url).hostname) ? currentPlan.env.PI_WEB_LAUNCH_TOKEN : undefined;
			const ready = async (attempt = 0) => {
				if (controller.signal.aborted || attempt > 350) return;
				if (await checkHealth(url, { signal: controller.signal })) {
					if (controller.signal.aborted) return;
					if (canRunWarmup) {
						log("[piweb] 预热首屏…");
						const warm = dependencies.warmFirstPaint ?? warmFirstPaint;
						const warmPromise = Promise.resolve(warm(url, { token: warmToken, signal: controller.signal })).then(() => true, () => false);
						// 本机免认证预热不消耗启动令牌，不让超多会话把就绪和拉起浏览器无限拖慢；带令牌预热则等令牌轮换完成再开页。
						if (warmToken) await warmPromise;
						else await Promise.race([warmPromise, delay(250, controller.signal)]);
						if (controller.signal.aborted) return;
					}
					log(`[piweb] 就绪：${url}`);
					// 开了认证就直接开登录链接：否则用户打开的是登录页，而他手里还没有会话 Cookie。
					// 自动重启时不重开浏览器标签页，原页面会自动刷新重连。
					if (!options.noOpen && !isRestart) {
						const latestToken = authOn ? await (dependencies.readCurrentLaunchToken ?? readCurrentLaunchToken)(port, env) : null;
						if (authOn && !latestToken) {
							warn("[piweb] 未能从本地令牌管道读取最新启动令牌；若打开后仍停在登录页，请重新运行 piweb 或手动输入令牌/配对码。");
						}
						const browserToken = latestToken ?? (authOn && !warmToken ? currentPlan.env.PI_WEB_LAUNCH_TOKEN : null);
						await browse(browserToken ? tokenLoginUrl(loginBase, browserToken) : loginBase);
					}
				} else if (!controller.signal.aborted) {
					const retryMs = attempt < 20 ? 25 : attempt < 60 ? 75 : 200;
					timer = setTimeout(() => void ready(attempt + 1), retryMs);
					timer.unref();
				}
			};

			const outcome = await new Promise((resolve, reject) => {
				const cleanup = () => {
					controller.abort();
					clearTimeout(timer);
				};
				child.once("error", (error) => { cleanup(); reject(error); });
				child.once("exit", (code) => { cleanup(); resolve(code ?? 1); });
				void ready().catch(() => {});
			});

			if (outcome === RESTART_EXIT_CODE && !stopping && currentPlan.command === "start") {
				log("[piweb] 更新已完成，正在自动重启服务…");
				continue;
			}
			if (outcome === UPDATE_AND_RESTART_EXIT_CODE && !stopping && currentPlan.command === "start") {
				log("[piweb] 服务已停止，正在后台安装新版 PiWeb…");
				try {
					if (isPathInsideOrEqual(process.cwd(), currentPlan.root)) {
						process.chdir(os.tmpdir());
					}
					const commandEnv = deferredUpdateCommandEnv(env, dependencies.readHttpProxySetting ?? readHttpProxySetting);
					const runUpdateCommand = dependencies.runCommand ?? runCommand;
					await runUpdateCommand(
						"npm",
						["install", "-g", "@rexvane/piweb@latest", "--no-audit", "--no-fund", "--ignore-scripts", ...OFFICIAL_REGISTRY_ARGS],
						{ cwd: os.tmpdir(), env: commandEnv, timeoutMs: 600_000 },
					);
					assertInstallation(currentPlan.root);
					readProductionBuild(currentPlan.root, ".next");
					pendingDeferredUpdateError = "";
					log("[piweb] 新版安装完成，正在自动重启服务…");
				} catch (error) {
					pendingDeferredUpdateError = safeDeferredUpdateErrorMessage(error);
					warn(`[piweb] 后台安装新版失败，正在恢复原有服务：${error instanceof Error ? error.message : String(error)}`);
				}
				continue;
			}
			return stopping ? 1 : outcome;
		}
	} finally {
		process.off("SIGINT", shutdown);
		process.off("SIGTERM", shutdown);
	}
}

/** One launcher per agent directory, including the period before health is ready. */
export async function runLauncher(options = {}) {
	const env = options.env ?? process.env;
	const parsed = parseLauncherArgs(options.args ?? process.argv.slice(2), env);
	if (!parsed.help) {
		assertInstallation(options.root ?? DEFAULT_ROOT);
		if (env.PI_WEB_PASSWORD) throw new Error("PI_WEB_PASSWORD 已被移除，请删掉该环境变量后重试。");
		if (parsed.isDev && !isLoopback(parsed.hostname)) throw new Error("拒绝非本机开发模式，请使用生产构建。");
	}
	// Injected process I/O remains isolated in launcher unit tests.
	if (parsed.help || options.dependencies?.spawn) return runLauncherInner(options);
	const lockFile = path.join(agentDirOf(env), "web-launch", "piweb-instance.lock");
	let lock;
	try { lock = acquireFileLock(lockFile, { port: parsed.port, hostname: parsed.hostname, root: path.resolve(options.root ?? DEFAULT_ROOT) }); }
	catch (error) {
		const owner = error.owner;
		if (!owner || !Number.isInteger(owner.port)) throw error;
		if (owner.root && fs.realpathSync(owner.root) !== fs.realpathSync(options.root ?? DEFAULT_ROOT)) throw new Error("已有 PiWeb 实例来自另一安装目录；停止该实例后再启动当前版本。");
		const url = localUrl(owner.hostname || "127.0.0.1", owner.port);
		const log = options.dependencies?.log ?? console.log;
		log("[piweb] 已有实例正在启动，等待它就绪…");
		const deadline = Date.now() + 60_000;
		while (Date.now() < deadline) {
			if (await (options.dependencies?.isPiWebRunning ?? isPiWebRunning)(url)) {
				if (!parsed.noOpen) {
					const authOnExisting = authenticationEnabled(env.PI_WEB_AUTH) || Boolean(parsed.publicUrl) || !isLoopback(owner.hostname || parsed.hostname);
					await (options.dependencies?.openBrowser ?? openBrowser)(await resolveExistingInstanceUrl(owner.port, url, env, options.dependencies ?? {}, options.dependencies?.warn ?? console.warn, authOnExisting));
				}
				return 0;
			}
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
		throw new Error("已有 PiWeb 实例仍在启动或没有响应；请等待或停止该实例后重试。");
	}
	try { return await runLauncherInner(options, lock); }
	finally { lock(); }
}
