/**
 * 延迟 DNS 与 stalled 超时测试：模拟 Quick Tunnel 注册后域名发布延迟（cloudflare/cloudflared#1835）。
 * 用假时钟与 mock 的 probeTunnel 驱动 supervisor；真实 probeTunnel 的 DNS 分类用本地 https mock 验证，不联网。
 */
import { EventEmitter } from "node:events";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	probe: vi.fn(),
	actualProbe: null as null | typeof import("@/lib/remote/tunnel-health").probeTunnel,
	isDnsUnpublishedError: null as null | typeof import("@/lib/remote/tunnel-health").isDnsUnpublishedError,
}));
vi.mock("node:child_process", async (original) => ({ ...(await original<typeof import("node:child_process")>()), spawn: mocks.spawn }));
vi.mock("@/lib/remote/tunnel-health", async (original) => {
	const actual = await original<typeof import("@/lib/remote/tunnel-health")>();
	mocks.actualProbe = actual.probeTunnel;
	mocks.isDnsUnpublishedError = actual.isDnsUnpublishedError;
	return { ...actual, probeTunnel: mocks.probe };
});
// Native promise timers retain their real clock on Windows; route this boundary through Vitest's fake clock.
vi.mock("node:timers/promises", () => ({
	setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) => new Promise((resolve, reject) => {
		const signal = options?.signal;
		const abort = () => { clearTimeout(timer); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); };
		const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(value); }, ms);
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });
	}),
}));

import { ensureRemoteAccess, refreshPublicStatus, remoteStatus, resetRemoteSupervisor, startLan, startPublic, stopAll, stopPublic } from "@/lib/remote/supervisor";
import { DNS_UNAVAILABLE, deferredProbe, delayedDnsProbe, dnsUnpublished, tunnelFailed, tunnelReady } from "./fixtures/tunnel-dns";

const HOST = "https://delayed-dns-fixture.trycloudflare.com";

describe("probeTunnel DNS classification", () => {
	afterEach(() => { vi.restoreAllMocks(); });

	it("cleans up and reports an unhealthy tunnel on malformed URLs or synchronous request failures", async () => {
		const signal = new AbortController().signal;
		const request = vi.spyOn(https, "request").mockImplementation(() => { throw new Error("request setup failed"); });
		const destroy = vi.spyOn(https.Agent.prototype, "destroy");
		const expected = { ready: false, error: DNS_UNAVAILABLE };
		await expect(mocks.actualProbe!("invalid URL", signal)).resolves.toEqual(expected);
		expect(request).not.toHaveBeenCalled();
		await expect(mocks.actualProbe!(HOST, signal)).resolves.toEqual(expected);
		expect(request).toHaveBeenCalledOnce();
		expect(destroy).toHaveBeenCalledTimes(2);
	});

	it("marks only ENOTFOUND / EAI_AGAIN as dnsUnpublished, not other network, TLS or HTTP failures", async () => {
		const probe = mocks.actualProbe!;
		const signal = new AbortController().signal;
		const errorRequest = (code: string) => {
			const request = Object.assign(new EventEmitter(), { destroy: vi.fn(), end: () => queueMicrotask(() => request.emit("error", Object.assign(new Error(code), { code }))) });
			return request;
		};
		const spy = vi.spyOn(https, "request");
		for (const code of ["ENOTFOUND", "EAI_AGAIN"]) {
			spy.mockReturnValueOnce(errorRequest(code) as never);
			expect(await probe(HOST, signal), code).toEqual({ ready: false, error: DNS_UNAVAILABLE, dnsUnpublished: true });
		}
		for (const code of ["ECONNREFUSED", "ETIMEDOUT", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID"]) {
			spy.mockReturnValueOnce(errorRequest(code) as never);
			const health = await probe(HOST, signal);
			expect(health, code).toEqual({ ready: false, error: DNS_UNAVAILABLE });
			expect(health.dnsUnpublished, code).toBeUndefined();
		}
		// HTTP 响应失败（如 1033）不是 DNS 未发布
		spy.mockImplementationOnce(((_options: unknown, callback: (response: unknown) => void) => {
			const request = Object.assign(new EventEmitter(), {
				destroy: vi.fn(),
				end: () => queueMicrotask(() => {
					const response = Object.assign(new EventEmitter(), { statusCode: 530, headers: {}, destroy: vi.fn() });
					callback(response);
					response.emit("data", Buffer.from("<h1>Error 1033</h1>"));
					response.emit("end");
				}),
			});
			return request;
		}) as never);
		const httpHealth = await probe(HOST, signal);
		expect(httpHealth).toMatchObject({ ready: false, error: expect.stringContaining("1033") });
		expect(httpHealth.dnsUnpublished).toBeUndefined();
		expect(mocks.isDnsUnpublishedError!(Object.assign(new Error("x"), { cause: { code: "EAI_AGAIN" } }))).toBe(true);
		expect(mocks.isDnsUnpublishedError!(Object.assign(new Error("x"), { code: "ECONNRESET" }))).toBe(false);
	});
});

describe("delayed initial DNS readiness", () => {
	let children: Array<ReturnType<typeof fakeChild>>;

	function fakeChild() {
		const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null as number | null, killed: false, kill: vi.fn() });
		child.kill.mockImplementation(() => { child.killed = true; child.exitCode = 0; child.emit("exit", 0); return true; });
		return child;
	}

	beforeEach(() => {
		vi.useFakeTimers();
		resetRemoteSupervisor();
		children = [];
		vi.stubEnv("PI_WEB_AUTH", "1");
		vi.stubEnv("NODE_ENV", "test");
		vi.stubEnv("PIWEB_REMOTE_LAN", "1");
		vi.stubEnv("PIWEB_REMOTE_PUBLIC", "");
		vi.stubEnv("PI_WEB_TRUSTED_HOSTS", "");
		vi.stubEnv("PI_CODING_AGENT_DIR", path.join(os.tmpdir(), `piweb-remote-dns-fixture-${randomUUID()}`));
		mocks.spawn.mockReset().mockImplementation(() => { const child = fakeChild(); children.push(child); return child; });
		mocks.probe.mockReset().mockResolvedValue(tunnelReady());
	});
	afterEach(async () => {
		await stopAll();
		resetRemoteSupervisor();
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	async function loopbackFixture() {
		const socket = net.createServer();
		await new Promise<void>((resolve) => socket.listen(0, "127.0.0.1", resolve));
		const port = (socket.address() as net.AddressInfo).port;
		await new Promise<void>((resolve) => socket.close(() => resolve()));
		// The automatic supervisor reuses this test listener; no application or public tunnel is exposed.
		await startLan(port, "127.0.0.1", 1);
	}

	async function startTunnel(url = HOST) {
		await ensureRemoteAccess({ public: true });
		const starting = startPublic();
		children.at(-1)!.stdout.emit("data", Buffer.from(`${url}\n`));
		children.at(-1)!.stderr.emit("data", Buffer.from("Registered tunnel connection\n"));
		return { starting };
	}

	it("keeps the same tunnel through minutes of unpublished DNS, never reports ready, and recovers on the same URL", async () => {
		await loopbackFixture();
		const start = Date.now();
		mocks.probe.mockImplementation(delayedDnsProbe(start, 5 * 60_000));
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(75_000);
		expect(await starting).toMatchObject({ running: true, ready: false, url: HOST, error: DNS_UNAVAILABLE, dnsPending: true });
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		expect(children[0].kill).not.toHaveBeenCalled();
		expect(process.env.PI_WEB_TRUSTED_HOSTS).toContain(new URL(HOST).hostname);
		while (Date.now() - start < 5 * 60_000) {
			await vi.advanceTimersByTimeAsync(Math.min(30_000, 5 * 60_000 - (Date.now() - start)));
			await refreshPublicStatus(true);
			if (Date.now() - start < 5 * 60_000) {
				expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST, error: DNS_UNAVAILABLE, dnsPending: true });
				expect(children[0].kill).not.toHaveBeenCalled();
				expect(mocks.spawn).toHaveBeenCalledTimes(1);
			}
		}
		expect(remoteStatus().public).toMatchObject({ running: true, ready: true, url: HOST, error: null });
		expect(remoteStatus().public.dnsPending).toBeUndefined();
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		expect(children[0].kill).not.toHaveBeenCalled();
		expect(mocks.probe.mock.calls.length).toBeGreaterThan(10);
	});

	it("gives the first HTTP failure after a long DNS wait a fresh 120s window before replacing the tunnel", async () => {
		await loopbackFixture();
		const start = Date.now();
		const httpFailure = tunnelFailed("公网入口返回 HTTP 502，尚未连通 PiWeb。");
		mocks.probe.mockImplementation(delayedDnsProbe(start, 5 * 60_000, () => httpFailure));
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(75_000);
		expect(await starting).toMatchObject({ running: true, ready: false, dnsPending: true });
		await vi.advanceTimersByTimeAsync(5 * 60_000 - (Date.now() - start));
		await refreshPublicStatus(true);
		let pub = remoteStatus().public;
		expect(pub).toMatchObject({ running: true, ready: false, url: HOST, error: httpFailure.error });
		expect(pub.dnsPending).toBeUndefined();
		expect(children[0].kill).not.toHaveBeenCalled();
		// 不是按旧计时（从首次未就绪起算 2 分钟）立即杀掉：从首个 HTTP 失败起 60 秒仍在
		await vi.advanceTimersByTimeAsync(60_000);
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, url: HOST });
		expect(children[0].kill).not.toHaveBeenCalled();
		// 从首个 HTTP 失败起满 120 秒才替换，并在 30 秒后重试
		await vi.advanceTimersByTimeAsync(60_000);
		await refreshPublicStatus(true);
		pub = remoteStatus().public;
		expect(pub).toMatchObject({ running: false, ready: false, url: null });
		expect(children[0].kill).toHaveBeenCalledTimes(1);
		expect(process.env.PI_WEB_TRUSTED_HOSTS).not.toContain(new URL(HOST).hostname);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
	});

	it("replaces a tunnel whose initial DNS never publishes only at the 30 minute cap, without resetting on repeated probes", async () => {
		await loopbackFixture();
		const start = Date.now();
		mocks.probe.mockResolvedValue(dnsUnpublished());
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(75_000);
		expect(await starting).toMatchObject({ running: true, ready: false, dnsPending: true });
		// 首次探测发生在 15s grace 之后；30 分钟上限从那时起算，重复探测不重置
		const capAt = start + 15_000 + 30 * 60_000;
		await vi.advanceTimersByTimeAsync(capAt - 1_000 - Date.now());
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST, error: DNS_UNAVAILABLE, dnsPending: true });
		expect(children[0].kill).not.toHaveBeenCalled();
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1_000);
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: false, ready: false, url: null });
		expect(children[0].kill).toHaveBeenCalledTimes(1);
		expect(process.env.PI_WEB_TRUSTED_HOSTS).not.toContain(new URL(HOST).hostname);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
	});

	it("keeps the 120s stalled timeout for non-DNS failures before first readiness", async () => {
		await loopbackFixture();
		const start = Date.now();
		const httpFailure = tunnelFailed("公网入口返回 HTTP 502，尚未连通 PiWeb。");
		mocks.probe.mockResolvedValue(httpFailure);
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(75_000);
		expect(await starting).toMatchObject({ running: true, ready: false, url: HOST, error: httpFailure.error });
		expect(remoteStatus().public.dnsPending).toBeUndefined();
		await vi.advanceTimersByTimeAsync(start + 15_000 + 120_000 - 1_000 - Date.now());
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST });
		expect(children[0].kill).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1_000);
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: false, ready: false, url: null });
		expect(children[0].kill).toHaveBeenCalledTimes(1);
	});

	it("keeps the 120s stalled timeout for DNS failures after the tunnel was ready once", async () => {
		await loopbackFixture();
		mocks.probe.mockResolvedValue(tunnelReady());
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(await starting).toMatchObject({ running: true, ready: true, url: HOST, error: null });
		mocks.probe.mockResolvedValue(dnsUnpublished());
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST, error: DNS_UNAVAILABLE });
		expect(remoteStatus().public.dnsPending).toBeUndefined();
		await vi.advanceTimersByTimeAsync(119_000);
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST });
		expect(children[0].kill).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1_000);
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: false, ready: false, url: null });
		expect(children[0].kill).toHaveBeenCalledTimes(1);
	});

	it("bounds mixed DNS and non-DNS failures by the 120s timer once a real failure was seen", async () => {
		await loopbackFixture();
		const start = Date.now();
		mocks.probe.mockResolvedValue(tunnelFailed("公网入口返回 HTTP 502，尚未连通 PiWeb。"));
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(75_000);
		expect(await starting).toMatchObject({ running: true, ready: false });
		// 已见过真实 HTTP 失败（15s 起算 120s）；之后即使又变回 DNS 未发布，也不延长到 30 分钟
		mocks.probe.mockResolvedValue(dnsUnpublished());
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST, error: DNS_UNAVAILABLE });
		expect(remoteStatus().public.dnsPending).toBeUndefined();
		await vi.advanceTimersByTimeAsync(start + 15_000 + 120_000 - 1_000 - Date.now());
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: true, url: HOST });
		expect(children[0].kill).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1_000);
		await refreshPublicStatus(true);
		expect(remoteStatus().public).toMatchObject({ running: false, url: null });
		expect(children[0].kill).toHaveBeenCalledTimes(1);
	});

	it("cancels a pending DNS wait on manual disconnect and ignores late probe results", async () => {
		await loopbackFixture();
		const pending = deferredProbe();
		mocks.probe.mockImplementation(pending.probe);
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(pending.calls()).toBe(1);
		expect(remoteStatus().public).toMatchObject({ running: true, ready: false, url: HOST });
		await stopPublic();
		expect(remoteStatus().public).toMatchObject({ running: false, ready: false, url: null, error: null });
		expect(children[0].kill).toHaveBeenCalledTimes(1);
		expect(process.env.PI_WEB_TRUSTED_HOSTS).toBe("");
		pending.release(tunnelReady());
		await starting;
		await vi.advanceTimersByTimeAsync(31 * 60_000);
		expect(remoteStatus().public).toMatchObject({ running: false, ready: false, url: null });
		expect(mocks.spawn).toHaveBeenCalledTimes(1);
	});

	it("keeps engine exit immediate during an initial DNS wait and still retries normally", async () => {
		await loopbackFixture();
		const start = Date.now();
		mocks.probe.mockImplementation(delayedDnsProbe(start, 30 * 60_000));
		const { starting } = await startTunnel();
		await vi.advanceTimersByTimeAsync(75_000);
		expect(await starting).toMatchObject({ running: true, ready: false, dnsPending: true });
		children[0].exitCode = 7;
		children[0].emit("exit", 7);
		expect(remoteStatus().public).toMatchObject({ running: false, ready: false, url: null });
		expect(remoteStatus().public.error).toContain("code 7");
		expect(process.env.PI_WEB_TRUSTED_HOSTS).toBe("");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(mocks.spawn).toHaveBeenCalledTimes(2);
	});
});
