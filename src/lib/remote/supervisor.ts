/**
 * 「远程连接」内置插件的控制面。它管两个监听：
 *
 *   1. 局域网入口 —— 手机排版注入代理，默认绑 0.0.0.0（可用 PIWEB_REMOTE_LAN_BIND 覆盖）。默认就该有，手机连同一个 WiFi 就能用。
 *   2. 公网入口 —— cloudflared 快速隧道，指向局域网入口。显式连接后准备，失败后后台重试。
 *
 * 引擎（隧道实现）刻意做成可替换的：`startPublic` 只依赖「起一个进程 + 从输出里抓到
 * https 地址」这两件事，换 ngrok / frp 时改这一个函数即可。
 *
 * 状态挂 globalThis：Next 的热重载会重新求值模块，不能把监听弄丢或重复起。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { authEnabled } from "../web-auth";
import { agentDir } from "../web-secret";
import { createMobileProxy, MOBILE_FIT_CSS, MOBILE_FIT_JS } from "./mobile-proxy";
import { probeTunnel } from "./tunnel-health";
import { terminateProcessTree } from "../../../scripts/process-runner.mjs";
import { isolatedCommandEnv } from "../../../scripts/update-environment.mjs";
import { createRequestGuard } from "../../../scripts/http-request-guard.mjs";
import { APP_ROOT } from "../app-root";
import { registerShutdownHook } from "../graceful-shutdown";
import { redactSecrets } from "../secret-redaction";

export const PLUGIN_ID = "builtin-remote";
export const DEFAULT_LAN_PORT = 31416;
/** cloudflared 快速隧道给的地址长这样 */
const PUBLIC_URL_PATTERN = /https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com/;
const TUNNEL_TIMEOUT_MS = 45_000;
/** 新域名注册后先等解析传播，避免本机代理把过早得到的不存在结果缓存住。 */
const TUNNEL_DNS_GRACE_MS = 15_000;
/** 拿到地址后等它就绪的上限：快速隧道的域名要十几秒才在全球 DNS 生效 */
const TUNNEL_READY_TIMEOUT_MS = 60_000;
const TUNNEL_READY_POLL_MS = 2_500;
const TUNNEL_HEALTH_INTERVAL_MS = 5_000;
const REMOTE_RETRY_MS = 30_000;
/** 持续不可达时重建隧道，避免进程还活着却永远无法出码。短暂掉线仍复用原地址。 */
const TUNNEL_STALLED_TIMEOUT_MS = 120_000;
/**
 * Quick Tunnel 注册后 DNS 发布可能延迟 2–22 分钟（cloudflare/cloudflared#1835）。
 * 首次成功前若只有初始 ENOTFOUND / EAI_AGAIN，保留同一域名等待 DNS 发布，整体上限 30 分钟；
 * 首次就绪后的掉线，以及 HTTP、证书、超时等其它故障仍按 120 秒 stalled 超时处理。
 */
const TUNNEL_INITIAL_DNS_TIMEOUT_MS = 30 * 60_000;

/**
 * 从 cloudflared 的输出里抓公网地址，**只认第一个**。
 *
 * 为什么必须只认第一个：隧道域名是绑在隧道上的，一次运行期内不该变。
 * cloudflared 在重连等情况下的输出里可能再出现一个地址，若跟着换，
 * 用户手里那条链接会当场失效，旧域名还会留在 Host 白名单里没人摘。
 */
export function createUrlCatcher(pattern: RegExp = PUBLIC_URL_PATTERN) {
	let captured: string | null = null;
	let buffer = "";
	return {
		/** 返回新捕获到的地址；已经捕获过、或这次还没匹配到，都返回 null */
		feed(chunk: string): string | null {
			if (captured) return null;
			// 累积再匹配：子进程的 chunk 边界不保证落在行边界上，
			// 逐块匹配会把一个被切断的地址整条漏掉。
			buffer += chunk;
			const match = pattern.exec(buffer);
			if (!match) {
				// 只留尾巴，够覆盖一个被切断的地址即可，避免缓冲无限增长
				if (buffer.length > 4096) buffer = buffer.slice(-4096);
				return null;
			}
			captured = match[0];
			buffer = "";
			return captured;
		},
		get url(): string | null {
			return captured;
		},
	};
}

/** 状态页持续探测；同一次探测复用，避免多个页面同时打开时重复请求公网。 */
export async function refreshPublicStatus(force = false): Promise<void> {
	const current = state();
	const tunnel = current.tunnel;
	if (!tunnel?.url) return;
	if (tunnel.probeAllowed === false) return;
	if (tunnel.checking) return tunnel.checking;
	if (!force && tunnel.checkedAt !== undefined && Date.now() - tunnel.checkedAt < TUNNEL_HEALTH_INTERVAL_MS) return;
	const controller = tunnel.controller ??= new AbortController();
	const checking = probeTunnel(tunnel.url, controller.signal).then((health) => {
		if (current.tunnel !== tunnel || controller.signal.aborted) return;
		tunnel.ready = health.ready;
		tunnel.checkedAt = Date.now();
		current.publicError = health.error;
		if (health.ready) {
			tunnel.everReady = true;
			tunnel.unhealthySince = undefined;
			tunnel.dnsWaitSince = undefined;
			return;
		}
		// 已注册、尚未首次成功且只是 DNS 未发布（ENOTFOUND / EAI_AGAIN）：保留同一域名等待发布。
		// 纯 DNS 等待有独立的 30 分钟整体上限，重复探测不重置起点，也不启动 120 秒 stalled 计时；
		// 一旦出现真实 HTTP/证书/其它失败，或已经就绪过后掉线，仍按 120 秒 stalled 超时处理。
		const initialDnsPending = health.dnsUnpublished === true && !tunnel.everReady;
		if (initialDnsPending) {
			tunnel.dnsWaitSince ??= tunnel.checkedAt;
			const stalled = tunnel.unhealthySince !== undefined && tunnel.checkedAt - tunnel.unhealthySince >= TUNNEL_STALLED_TIMEOUT_MS;
			const dnsExpired = tunnel.unhealthySince === undefined && tunnel.checkedAt - tunnel.dnsWaitSince >= TUNNEL_INITIAL_DNS_TIMEOUT_MS;
			if (current.automaticRetry && (stalled || dnsExpired)) {
				current.publicRetryAt = Date.now() + REMOTE_RETRY_MS;
				dropTunnel(tunnel.child);
			}
			return;
		}
		// 非 DNS 故障：从本次失败起算 120 秒；之前纯 DNS 等待的时间不计入，
		// 避免累计等待 DNS 后刚收到首个 HTTP 响应就按旧计时立即杀掉隧道。
		tunnel.unhealthySince ??= tunnel.checkedAt;
		if (current.automaticRetry && tunnel.checkedAt - tunnel.unhealthySince >= TUNNEL_STALLED_TIMEOUT_MS) {
			current.publicRetryAt = Date.now() + REMOTE_RETRY_MS;
			dropTunnel(tunnel.child);
		}
	}).finally(() => { if (tunnel.checking === checking) tunnel.checking = undefined; });
	tunnel.checking = checking;
	return checking;
}

/** 启动时等一次；超时后继续检测，短暂故障恢复后复用原地址，持续不可达则自动重建。 */
async function waitForTunnelReady(tunnel: ManagedTunnel): Promise<void> {
	const deadline = Date.now() + TUNNEL_READY_TIMEOUT_MS;
	for (;;) {
		if (state().tunnel !== tunnel) return;
		await refreshPublicStatus(true);
		if (state().tunnel !== tunnel || tunnel.ready || Date.now() >= deadline) return;
		await delay(TUNNEL_READY_POLL_MS, undefined, { signal: tunnel.controller?.signal }).catch(() => {});
	}
}

export type TunnelEngine = "cloudflared";

export interface LanState {
	running: boolean;
	port: number | null;
	urls: string[];
	/** 这一个监听是否在注入手机排版。插件关掉时为 false（纯转发），端口与可达性不变 */
	styled: boolean;
	error: string | null;
}

export interface PublicState {
	running: boolean;
	url: string | null;
	/** 地址已可访问。快速隧道拿到地址后还要十几秒域名才在全球 DNS 生效 */
	ready: boolean;
	engine: TunnelEngine | null;
	/** 引擎二进制是否可用；不可用时 UI 应给出安装提示而不是「启动失败」 */
	engineAvailable: boolean;
	error: string | null;
	/** 已注册、尚未首次成功，当前只因初始 DNS 尚未发布（ENOTFOUND / EAI_AGAIN）在等待 */
	dnsPending?: boolean;
}

/** 不允许开入口的原因：没开认证 / 开发模式（Next 开发工具端点不能暴露出去） */
export type RemoteBlocked = "auth" | "dev";

export interface RemoteStatus {
	plugin: typeof PLUGIN_ID;
	/** 兼容旧配置的手机排版开关；不影响统一连接入口。 */
	pluginEnabled: boolean;
	/** PiWeb 自己的端口（局域网入口的转发目标） */
	targetPort: number;
	/** 非空时两个入口都不许开，UI 应置灰按钮并说明原因 */
	blocked: RemoteBlocked | null;
	lan: LanState;
	public: PublicState;
}

interface ManagedTunnel {
	child: ChildProcess;
	url: string | null;
	ready: boolean;
	/** 注册及解析传播完成前，状态轮询也不能提前触发域名查询。 */
	probeAllowed?: boolean;
	/** 可选以兼容 Next 热重载之前创建的状态。 */
	controller?: AbortController;
	checkedAt?: number;
	unhealthySince?: number;
	/** 是否曾成功就绪；就绪后的 DNS 故障也按 120 秒 stalled 超时处理 */
	everReady?: boolean;
	/** 首次就绪前纯 DNS 未发布的起点；只设一次，重复探测不重置 */
	dnsWaitSince?: number;
	checking?: Promise<void>;
}

interface SupervisorState {
	lan: { server: http.Server; port: number; styled: boolean } | null;
	lanWanted: boolean;
	tunnel: ManagedTunnel | null;
	generation?: number;
	lanGeneration?: number;
	lanStopping?: Promise<void>;
	tunnelStopping?: Set<Promise<void>>;
	/** 正在启动中的那一次：并发调用复用它，不能起两个监听 / 两个 cloudflared */
	lanStarting?: Promise<LanState> | null;
	publicStarting?: Promise<PublicState> | null;
	lanError: string | null;
	publicError: string | null;
	enginePath: string | null;
	engineChecked: boolean;
	automaticRetry?: ReturnType<typeof setInterval>;
	publicRetryAt?: number;
	publicEnabled?: boolean;
}

/**
 * 入口能不能开。两个入口都会把 PiWeb 交给本机以外的设备，所以：
 *  - 没开认证绝不能开（直接 `next start`、或显式 PI_WEB_AUTH=0 时，开出去就是一个免密 shell）；
 *  - 开发模式不能开（认证保护不了 Next 开发工具端点，启动器也拒绝非本机开发模式）。
 */
export function remoteBlocked(env: Record<string, string | undefined> = process.env): RemoteBlocked | null {
	if (!authEnabled(env)) return "auth";
	if (env.NODE_ENV === "development") return "dev";
	return null;
}

const STATE_KEY = "piweb:remote-supervisor";

/**
 * 把隧道域名并进 Host 白名单。
 *
 * 必须是动态的：快速隧道的域名每次启动都变，没法在启动前写进环境变量。
 * isSafeHost 每次请求现读 process.env，所以同进程内改了立刻生效，不用重启。
 */
export function allowTunnelHost(url: string): void {
	let hostname: string;
	try {
		hostname = new URL(url).hostname.toLowerCase();
	} catch {
		return;
	}
	const current = (process.env.PI_WEB_TRUSTED_HOSTS ?? "")
		.split(",")
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);
	if (!current.includes(hostname)) current.push(hostname);
	process.env.PI_WEB_TRUSTED_HOSTS = current.join(",");
}

/** 隧道停了就把域名从白名单摘掉：不要给一个已经没人管的域名留后门 */
export function disallowTunnelHost(url: string | null): void {
	if (!url) return;
	let hostname: string;
	try {
		hostname = new URL(url).hostname.toLowerCase();
	} catch {
		return;
	}
	const remaining = (process.env.PI_WEB_TRUSTED_HOSTS ?? "")
		.split(",")
		.map((part) => part.trim().toLowerCase())
		.filter((part) => part && part !== hostname);
	process.env.PI_WEB_TRUSTED_HOSTS = remaining.join(",");
}

function state(): SupervisorState {
	const store = globalThis as Record<PropertyKey, unknown>;
	const key = Symbol.for(STATE_KEY);
	const existing = store[key] as SupervisorState | undefined;
	if (existing) {
		existing.lanWanted ??= true;
		return existing;
	}
	const created: SupervisorState = { lan: null, lanWanted: true, tunnel: null, lanError: null, publicError: null, enginePath: null, engineChecked: false };
	store[key] = created;
	return created;
}

/** PiWeb 自己的监听端口：启动器显式给的优先 */
export function piwebPort(env: Record<string, string | undefined> = process.env): number {
	for (const raw of [env.PIWEB_PORT, env.PORT]) {
		const value = Number(raw);
		if (Number.isInteger(value) && value >= 1 && value <= 65535) return value;
	}
	return 31415;
}

function isOff(value: string | undefined): boolean {
	const flag = (value ?? "").trim().toLowerCase();
	return flag === "0" || flag === "false" || flag === "off" || flag === "no";
}

/**
 * 局域网入口是否随服务启动。默认开 —— 「不开启也默认局域网可用」就是这个开关。
 * 设 PIWEB_REMOTE_LAN=0 关掉。
 */
export function remoteLanEnabled(env: Record<string, string | undefined> = process.env): boolean {
	return !isOff(env.PIWEB_REMOTE_LAN);
}

export function remoteLanPort(env: Record<string, string | undefined> = process.env): number {
	const value = Number(env.PIWEB_REMOTE_LAN_PORT);
	return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : DEFAULT_LAN_PORT;
}

/** 局域网入口监听地址：默认 0.0.0.0（现有行为），可用 PIWEB_REMOTE_LAN_BIND 覆盖（例如只绑某块网卡）。 */
export function remoteLanBind(env: Record<string, string | undefined> = process.env): string {
	return (env.PIWEB_REMOTE_LAN_BIND ?? "").trim() || "0.0.0.0";
}

/** 虚拟机、WSL、容器的虚拟网卡：地址也是私网段，但同一 WiFi 的手机连不到，排到最后 */
const VIRTUAL_ADAPTER = /vmware|virtualbox|vboxnet|vethernet|hyper-v|wsl|docker|^br-|^veth/i;

/**
 * 所有非回环 IPv4 —— 手机该用哪个地址，UI 直接列出来，真实网卡排在前面。
 * 198.18.0.0/15 是测试保留段，Clash / Mihomo 等代理的 TUN 网卡用它，手机永远连不上，直接不列。
 */
export function lanAddresses(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string[] {
	const real: string[] = [];
	const virtual: string[] = [];
	for (const [name, entries] of Object.entries(interfaces)) {
		for (const entry of entries ?? []) {
			if (entry.family !== "IPv4" || entry.internal || entry.address.startsWith("169.254.")) continue;
			if (/^198\.1[89]\./.test(entry.address)) continue;
			(VIRTUAL_ADAPTER.test(name) ? virtual : real).push(entry.address);
		}
	}
	return [...real, ...virtual];
}

export function remoteStatus(): RemoteStatus {
	const current = state();
	const lanPort = current.lan?.port ?? null;
	const tunnel = current.tunnel;
	// 尚未首次成功、当前仅因初始 DNS 未发布在等待（没有真实失败混入）
	const dnsPending = Boolean(tunnel && !tunnel.ready && !tunnel.everReady && tunnel.dnsWaitSince !== undefined && tunnel.unhealthySince === undefined);
	return {
		plugin: PLUGIN_ID,
		pluginEnabled: remotePluginEnabled(),
		targetPort: piwebPort(),
		blocked: remoteBlocked(),
		lan: {
			running: Boolean(current.lan),
			port: lanPort,
			urls: lanPort ? lanAddresses().map((address) => `http://${address}:${lanPort}`) : [],
			styled: Boolean(current.lan?.styled),
			error: current.lanError,
		},
		public: {
			running: Boolean(tunnel),
			url: tunnel?.url ?? null,
			ready: Boolean(tunnel?.ready),
			engine: tunnel ? "cloudflared" : null,
			engineAvailable: current.engineChecked ? current.enginePath !== null : true,
			error: current.publicError,
			...(dnsPending ? { dnsPending: true } : {}),
		},
	};
}

/** PiWeb 自己管的引擎位置（与 web-secret 同一批状态文件放在 agent 目录下） */
export function managedEnginePath(): string {
	return path.join(agentDir(), "web-bin", process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
}

/**
 * 引擎查找顺序：
 *   1. PIWEB_CLOUDFLARED（显式指定绝对路径）
 *   2. PiWeb 自己管的位置（「一键安装」就放这儿）
 *   3. PATH 上的 cloudflared
 * 都没找到时返回 PATH 上的名字，让 spawn 报 ENOENT —— startPublic 会翻译成安装提示。
 */
function resolveTunnelEngine(): string {
	const explicit = process.env.PIWEB_CLOUDFLARED?.trim();
	if (explicit) return explicit;
	const managed = managedEnginePath();
	try {
		if (fs.existsSync(managed)) return managed;
	} catch {
		/* 读不了就当没有 */
	}
	return "cloudflared";
}

/** 探测隧道引擎是否可用（结果缓存） */
export function tunnelEngine(): string | null {
	const current = state();
	if (current.engineChecked) return current.enginePath;
	current.engineChecked = true;
	current.enginePath = resolveTunnelEngine();
	return current.enginePath;
}

export function markEngineMissing(): void {
	const current = state();
	current.engineChecked = true;
	current.enginePath = null;
}

/**
 * 内置手机排版是否启用。关闭后两个入口照旧可用，只是不再注入手机排版——
 * 这样用户可以用自己写的插件或自建反代接手远程访问，而手机在同一个 WiFi 下仍然连得上。
 *
 * 存 `<agentDir>/remote-plugin.json`，与 web-secret 同一目录。读不到就按启用处理（默认开）。
 */
function pluginFile(): string {
	return path.join(agentDir(), "remote-plugin.json");
}

export function remotePluginEnabled(): boolean {
	try {
		const raw = JSON.parse(fs.readFileSync(pluginFile(), "utf8")) as { enabled?: unknown };
		return raw?.enabled !== false;
	} catch {
		// 没写过、或文件坏了：按默认（启用）处理，不让一次读盘失败把功能关掉
		return true;
	}
}

export function setRemotePluginEnabled(enabled: boolean): void {
	const file = pluginFile();
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, `${JSON.stringify({ enabled }, null, 2)}\n`, "utf8");
	} catch (error) {
		throw new Error(`无法保存远程连接插件开关：${error instanceof Error ? error.message : error}`);
	}
}

/**
 * 起局域网入口；已经在跑（或正在起）就复用。targetPort 默认转发回 PiWeb 自己，测试可改成别的上游。
 *
 * 插件启用时是「手机排版注入代理」；关闭时同一个端口退化成**纯转发**（不注入任何东西），
 * 这样自建反代指向 31416 的部署不会因为关掉插件而失效——用户要的是「插件可关、局域网照旧」。
 */
export function startLan(port = remoteLanPort(), host = remoteLanBind(), targetPort = piwebPort()): Promise<LanState> {
	const current = state();
	current.lanWanted = true;
	if (current.lanStopping) return current.lanStopping.then(() => current.lanWanted ? startLan(port, host, targetPort) : remoteStatus().lan);
	if (current.lan) return Promise.resolve(remoteStatus().lan);
	if (current.lanStarting) return current.lanStarting;
	const starting = listenLan(port, host, targetPort).finally(() => {
		if (current.lanStarting === starting) current.lanStarting = null;
	});
	current.lanStarting = starting;
	return starting;
}

/** 准备局域网入口；公网仅在显式连接或 PIWEB_REMOTE_PUBLIC=1 时后台建连。 */
export async function ensureRemoteAccess(options: { public?: boolean } = {}): Promise<RemoteStatus> {
	if (remoteBlocked() !== null || !remoteLanEnabled()) return remoteStatus();
	const current = state();
	if (!current.lanWanted) return remoteStatus();
	if (options.public === true) current.publicEnabled = true;
	current.publicEnabled ??= /^(1|true|yes)$/i.test(process.env.PIWEB_REMOTE_PUBLIC ?? "");
	enableAutomaticRetry();
	const generation = current.generation;
	if (!current.lan) await startLan();
	if (generation !== current.generation || !current.lanWanted || !current.lan || !current.publicEnabled) return remoteStatus();
	if (!current.tunnel && !current.publicStarting && Date.now() >= (current.publicRetryAt ?? 0)) {
		current.publicRetryAt = Date.now() + REMOTE_RETRY_MS;
		// 安装好引擎后无需重启 PiWeb；下一次重试重新查找。
		if (!current.enginePath) current.engineChecked = false;
		void startPublic().catch((error) => { current.publicError = String(error?.message ?? error); });
	} else if (current.tunnel?.url) {
		void refreshPublicStatus().catch((error) => { current.publicError = String(error?.message ?? error); });
	}
	return remoteStatus();
}

function enableAutomaticRetry(): void {
	const current = state();
	if (current.automaticRetry) return;
	current.automaticRetry = setInterval(() => {
		void ensureRemoteAccess().catch((error) => { current.publicError = String(error?.message ?? error); });
	}, REMOTE_RETRY_MS);
	current.automaticRetry.unref?.();
}

async function listenLan(port: number, host: string, targetPort: number): Promise<LanState> {
	const current = state();
	const generation = current.lanGeneration ?? 0;
	current.lanError = null;
	const styled = remotePluginEnabled();
	const server = createMobileProxy({
		targetPort,
		admitRequest: createRequestGuard({ env: process.env, allowLocalDirect: false }),
		// 关掉插件就不注入：仍是同一个端口、同一套转发，只是页面上不再有手机排版补丁
		css: styled ? MOBILE_FIT_CSS : null,
		js: styled ? MOBILE_FIT_JS : null,
		log: (message) => console.warn(message),
	});
	try {
		await new Promise<void>((resolve, reject) => {
			const failed = (error: Error) => { server.off("listening", ready); reject(error); };
			const ready = () => { server.off("error", failed); resolve(); };
			server.once("error", failed);
			server.once("listening", ready);
			server.listen(port, host);
		});
	} catch (error) {
		current.lanError = error instanceof Error ? error.message : String(error);
		server.close();
		return remoteStatus().lan;
	}
	if ((current.lanGeneration ?? 0) !== generation) {
		server.closeAllConnections?.();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		return remoteStatus().lan;
	}
	current.lan = { server, port, styled };
	server.on("error", (error) => {
		if (current.lan?.server !== server) return;
		current.lanError = error.message;
		current.lan = null;
		server.closeAllConnections?.();
		server.close();
		if (current.tunnel) { current.publicError = "本地连接入口中断，正在自动重试。"; void dropTunnel(current.tunnel.child); }
	});
	return remoteStatus().lan;
}

export async function stopLan(): Promise<void> {
	const current = state();
	current.lanWanted = false;
	current.publicRetryAt = undefined;
	await Promise.all([stopPublic(), closeLanListener()]);
}

export async function applyLanStyle(enabled: boolean): Promise<void> {
	const current = state();
	if (current.lan && current.lan.styled !== enabled) await closeLanListener();
	if (current.lanWanted && remoteBlocked() === null && remoteLanEnabled()) await startLan();
}

async function closeLanListener(): Promise<void> {
	const current = state();
	if (current.lanStopping) return current.lanStopping;
	current.lanGeneration = (current.lanGeneration ?? 0) + 1;
	const pending = current.lanStarting;
	const stopping = (async () => {
		await pending?.catch(() => {});
		const lan = current.lan;
		current.lan = null;
		if (!lan) return;
		lan.server.closeAllConnections?.();
		await new Promise<void>((resolve) => lan.server.close(() => resolve()));
	})();
	current.lanStopping = stopping;
	try { await stopping; } finally { if (current.lanStopping === stopping) current.lanStopping = undefined; }
}

/**
 * 起公网隧道；已在跑（或正在起）就复用。
 * 「正在起」必须算进来：起局域网入口、等 cloudflared 吐地址都要 await，连点两下若各自 spawn，
 * 先起的那个会变成没人管的孤儿进程，它的域名还留在 Host 白名单里。
 */
export function startPublic(): Promise<PublicState> {
	const current = state();
	if (remoteBlocked() !== null) return Promise.resolve(remoteStatus().public);
	current.publicEnabled = true;
	if (remoteBlocked() === null && remoteLanEnabled()) enableAutomaticRetry();
	if (current.publicStarting) return current.publicStarting;
	if (current.tunnel) return Promise.resolve(remoteStatus().public);
	const starting = spawnTunnel().finally(() => {
		if (current.publicStarting === starting) current.publicStarting = null;
	});
	current.publicStarting = starting;
	return starting;
}

/** 把一条隧道彻底收掉：摘白名单、清状态、杀进程（只动传进来的这一条） */
function dropTunnel(child: ChildProcess): Promise<void> {
	const current = state();
	const active = current.tunnel;
	if (active?.child === child) {
		active.controller?.abort();
		disallowTunnelHost(active.url);
		current.tunnel = null;
	}
	if (child.exitCode !== null || child.killed) return Promise.resolve();
	// 清理可能在后台触发（超时/退出/重启）：失败只记录，不能留下未处理的拒绝。
	const stopping = terminateProcessTree(child)
		.catch((error) => {
			console.warn("[远程连接] 停止隧道进程失败：", error instanceof Error ? error.message : String(error));
		})
		.finally(() => current.tunnelStopping?.delete(stopping));
	(current.tunnelStopping ??= new Set()).add(stopping);
	return stopping;
}

async function spawnTunnel(): Promise<PublicState> {
	const current = state();
	const generation = current.generation;
	current.publicError = null;

	// 公网入口转发到局域网入口，所以局域网入口必须在跑
	if (!current.lan) await startLan();
	if (current.generation !== generation) return remoteStatus().public;
	const lan = remoteStatus().lan;
	if (!lan.running || lan.port === null) {
		current.publicError = lan.error ?? "局域网入口没能启动，公网入口无从转发";
		return remoteStatus().public;
	}

		const binary = tunnelEngine();
	if (!binary) {
		current.publicError = "找不到 cloudflared";
		return remoteStatus().public;
	}

	// TCP/HTTP2 在限制 UDP 的本机代理和网络下也可用，避免默认 QUIC 长时间卡在未连接。
	const child = spawn(process.execPath, [path.join(APP_ROOT, "scripts", "remote-engine.mjs"), binary, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${lan.port}`], {
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		windowsHide: true,
		detached: process.platform !== "win32",
		env: { ...isolatedCommandEnv(process.env), NODE_ENV: "production", PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR },
	});
	const tunnel: ManagedTunnel = { child, url: null, ready: false, probeAllowed: false, controller: new AbortController() };
	current.tunnel = tunnel;

	await new Promise<void>((resolve) => {
		let settled = false;
		let logTail = "";
		const failureMessage = (message: string) => {
			const diagnostic = redactSecrets(logTail.trim()).slice(-2048);
			return diagnostic ? `${message}\n${diagnostic}` : message;
		};
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			tunnel.controller?.signal.removeEventListener("abort", canceled);
			resolve();
		};
		const canceled = () => finish();
		tunnel.controller!.signal.addEventListener("abort", canceled, { once: true });
		const timer = setTimeout(() => {
			// 不收掉的话进程还活着、状态一直是「运行中」却永远没有地址
			current.publicError = failureMessage("连接准备超时：隧道没有在 45 秒内完成注册，正在自动重试。");
			dropTunnel(child);
			finish();
		}, TUNNEL_TIMEOUT_MS);
		const catcher = createUrlCatcher();
		let registered = false;
		const scan = (chunk: Buffer) => {
			if (current.tunnel !== tunnel) return;
			const text = chunk.toString("utf8");
			logTail = (logTail + text).slice(-8192);
			registered ||= logTail.includes("Registered tunnel connection");
			const url = catcher.feed(text);
			if (url) {
				tunnel.url = url;
				// 域名先放行，之后的健康检查才能通过 Host 校验。
				allowTunnelHost(url);
			}
			if (!tunnel.url || !registered) return;
			// 地址创建和隧道注册都完成后再进入探测阶段。
			finish();
		};
		child.stdout?.on("data", scan);
		child.stderr?.on("data", scan);
		child.once("error", (error: NodeJS.ErrnoException) => {
			// spawn 失败时不一定还有 exit 事件：这里不清状态，界面会永远显示「运行中」
			if (current.tunnel !== tunnel) { finish(); return; }
			if (error.code === "ENOENT") {
				markEngineMissing();
				current.publicError = "找不到 cloudflared：请先安装它（https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/）";
			} else {
				current.publicError = failureMessage(redactSecrets(error.message));
			}
			dropTunnel(child);
			finish();
		});
		child.on("message", (message) => {
			if (current.tunnel !== tunnel || !message || typeof message !== "object" || !("type" in message) || message.type !== "engine-error") return;
			const failure = message as { code?: string; message?: string };
			child.emit("error", Object.assign(new Error(failure.message || "隧道引擎启动失败"), { code: failure.code }));
		});
		child.once("exit", (code, signal) => {
			const active = current.tunnel;
			if (active?.child === child) {
				current.publicError = failureMessage(`公网连接中断（code ${code ?? "?"}${signal ? `, signal ${signal}` : ""}），正在等待自动重连。`);
				dropTunnel(child);
				finish();
			} else {
				finish();
			}
		});
	});

	if (current.tunnel === tunnel && tunnel.url) {
		await delay(TUNNEL_DNS_GRACE_MS, undefined, { signal: tunnel.controller!.signal }).catch(() => {});
		if (current.tunnel === tunnel && !tunnel.controller!.signal.aborted) {
			tunnel.probeAllowed = true;
			await waitForTunnelReady(tunnel);
		}
	}
	return remoteStatus().public;
}

export async function stopPublic(): Promise<void> {
	const current = state();
	current.publicEnabled = false;
	if (current.automaticRetry) clearInterval(current.automaticRetry);
	current.automaticRetry = undefined;
	current.generation = (current.generation ?? 0) + 1;
	const starting = current.publicStarting;
	const tunnel = current.tunnel;
	current.tunnel = null;
	current.publicError = null;
	if (!tunnel) { await starting; await Promise.all(current.tunnelStopping ?? []); return; }
	tunnel.controller?.abort();
	// 先摘域名再杀进程：别给一个已经没人管的域名留后门
	disallowTunnelHost(tunnel.url);
	await dropTunnel(tunnel.child);
	await Promise.all(current.tunnelStopping ?? []);
	await starting;
}

export const stopAll = stopLan;

/**
 * 统一的远程入口停机收尾：停止自动重试定时器、公网隧道与局域网入口。
 * 供优雅停机（L5，见 graceful-shutdown）调用；重复调用安全，失败只记录不抛出。
 */
export async function shutdownRemote(): Promise<void> {
	try {
		await stopAll();
	} catch (error) {
		console.warn("[远程连接] 停机收尾失败：", error instanceof Error ? error.message : String(error));
	}
}

// L5：把远程入口注册进进程级优雅停机。instrumentation 的启动链总会 import 本模块，
// 所以这里就是安装点；graceful-shutdown 在第一个钩子注册时自动挂 SIGINT/SIGTERM/SIGHUP。
registerShutdownHook(shutdownRemote, { name: "remote" });

/** 仅供测试 */
export function resetRemoteSupervisor(): void {
	const previous = state();
	if (previous.automaticRetry) clearInterval(previous.automaticRetry);
	const store = globalThis as Record<PropertyKey, unknown>;
	store[Symbol.for(STATE_KEY)] = {
		lan: null, lanWanted: true, tunnel: null, lanError: null, publicError: null, enginePath: null, engineChecked: false,
	} satisfies SupervisorState;
}
