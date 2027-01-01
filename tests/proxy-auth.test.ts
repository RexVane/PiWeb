import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "../src/proxy";
import { DELETE, GET, POST } from "../src/app/api/web-auth/route";
import { GET as health } from "../src/app/api/health/route";
import { AUTH_THROTTLE_RESET_AFTER_MS, backoffDelayMs, createAuthThrottleState, getAuthRetryAfterMs, recordAuthFailure, recordAuthSuccess, resetAuthThrottle } from "../src/lib/auth-throttle";
import { cookieNameForAuthority } from "../src/lib/web-auth";
import { currentLaunchToken, resetLaunchTokenState } from "../src/lib/web-launch-token";
import { flushWebDevices } from "../src/lib/web-devices";
import { issuePairCode, resetPairingState } from "../src/lib/remote/pairing";
import { GET as pair } from "../src/app/pair/route";
import { recycleFixture } from "./fixtures/recycle";

// NextRequest 会把 127.0.0.1 归一成 localhost，权威必须按归一后的值断言
const HOST = "localhost:30141";
const LAN_HOST = "192.168.1.5:30142";
const SECRET = Buffer.alloc(32, 7).toString("base64url");
const LAUNCH_TOKEN = "launch-token-for-tests";
// PI_CODING_AGENT_DIR：登出会写吊销清单，绝不能落进真实的 ~/.pi/agent
const ENV_NAMES = [
	"PI_WEB_AUTH",
	"PI_WEB_SECRET",
	"PI_WEB_LAUNCH_TOKEN",
	"PI_WEB_TRUSTED_HOSTS",
	"PI_WEB_ALLOWED_HOSTS",
	"PI_WEB_LISTEN_HOST",
	"PI_WEB_HOSTNAME",
	"PI_WEB_PUBLIC_URL",
	"PI_WEB_REQUIRE_LOCAL_AUTH",
	"PI_CODING_AGENT_DIR",
] as const;
const saved = new Map<string, string | undefined>(ENV_NAMES.map((name) => [name, process.env[name]]));
let agentDir = "";

beforeEach(() => {
	agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-proxy-auth-"));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_WEB_AUTH = "1";
	process.env.PI_WEB_SECRET = SECRET;
	process.env.PI_WEB_LAUNCH_TOKEN = LAUNCH_TOKEN;
	process.env.PI_WEB_LISTEN_HOST = "127.0.0.1";
	delete process.env.PI_WEB_TRUSTED_HOSTS;
	delete process.env.PI_WEB_ALLOWED_HOSTS;
	delete process.env.PI_WEB_PUBLIC_URL;
	delete process.env.PI_WEB_REQUIRE_LOCAL_AUTH;
	resetAuthThrottle();
	resetLaunchTokenState();
	resetPairingState();
});

afterEach(async () => {
	await flushWebDevices();
	for (const name of ENV_NAMES) {
		const value = saved.get(name);
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	resetAuthThrottle();
	await recycleFixture(agentDir);
});

function pageRequest(path: string, headers: Record<string, string> = {}) {
	return new NextRequest(new URL(`http://${HOST}${path}`), { headers });
}

function remotePageRequest(path: string, headers: Record<string, string> = {}) {
	return new NextRequest(new URL(`http://${HOST}${path}`), { headers: { "x-piweb-remote": "1", ...headers } });
}

function apiRequest(path: string, init: RequestInit = {}) {
	const headers = new Headers(init.headers);
	if (!headers.has("host")) headers.set("host", HOST);
	if (!headers.has("x-piweb-remote")) headers.set("x-piweb-remote", "1");
	return new Request(`http://${HOST}${path}`, { ...init, headers });
}

function localApiRequest(path: string, init: RequestInit = {}) {
	const headers = new Headers(init.headers);
	if (!headers.has("host")) headers.set("host", HOST);
	return new Request(`http://${HOST}${path}`, { ...init, headers });
}

/** 远程/局域网唯一的登录路径：带启动令牌换一张会话 Cookie */
function sessionCookie(): string {
	const token = currentLaunchToken() ?? LAUNCH_TOKEN;
	const response = proxy(remotePageRequest(`/?token=${token}`));
	expect(response.status).toBe(303);
	const match = /^(piweb_session_[A-Za-z0-9_-]+=[^;]+)/.exec(response.headers.get("set-cookie") ?? "");
	expect(match).not.toBeNull();
	return match![1];
}

describe("proxy authentication gate", () => {
	it("passes everything through when authentication is disabled", () => {
		process.env.PI_WEB_AUTH = "0";
		const response = proxy(pageRequest("/"));
		expect(response.status).toBe(200);
		expect(response.headers.get("x-middleware-next")).toBe("1");
	});

	it("enforces the Host allowlist even when authentication is disabled", () => {
		process.env.PI_WEB_AUTH = "0";
		expect(proxy(pageRequest("/", { host: "attacker.test" })).status).toBe(403);
		expect(proxy(pageRequest("/", { host: "pi.example.com" })).status).toBe(403);
		process.env.PI_WEB_TRUSTED_HOSTS = "pi.example.com";
		expect(proxy(pageRequest("/", { host: "pi.example.com" })).headers.get("x-middleware-next")).toBe("1");
	});

	it("accepts PI_WEB_ALLOWED_HOSTS too (upstream name)", () => {
		expect(proxy(pageRequest("/", { host: "pi.example.com" })).status).toBe(403);
		process.env.PI_WEB_ALLOWED_HOSTS = "pi.example.com";
		// 放行指的是不再判 untrusted host（改成跳登录页），而不是直接给内容
		expect(proxy(pageRequest("/", { host: "pi.example.com" })).status).toBe(307);
	});

	it("enables authentication for remote and LAN requests from PI_WEB_AUTH alone", () => {
		expect(proxy(remotePageRequest("/api/version")).status).toBe(401);
		const page = proxy(remotePageRequest("/"));
		expect(page.status).toBe(307);
		expect(page.headers.get("set-cookie")).toBeNull();
		expect(proxy(pageRequest("/", { host: LAN_HOST })).status).toBe(307);
		expect(proxy(pageRequest("/api/version", { host: LAN_HOST })).status).toBe(401);
	});

	it("allows direct local loopback requests without a cookie, without consuming launch tokens", () => {
		expect(proxy(pageRequest("/")).headers.get("x-middleware-next")).toBe("1");
		expect(proxy(pageRequest("/api/version")).headers.get("x-middleware-next")).toBe("1");
		// 多余的 ?token= 在本机被清理跳转，但不签发 Cookie 也不消耗令牌
		const cleaned = proxy(pageRequest(`/?token=${LAUNCH_TOKEN}`));
		expect(cleaned.status).toBe(303);
		expect(cleaned.headers.get("set-cookie")).toBeNull();
		expect(proxy(remotePageRequest(`/?token=${LAUNCH_TOKEN}`)).status).toBe(303);
		expect(proxy(pageRequest("/", {
			host: "127.0.0.1:30141",
			"x-forwarded-port": "30141",
			"x-forwarded-proto": "http",
			"x-forwarded-for": "::ffff:127.0.0.1",
		})).headers.get("x-middleware-next")).toBe("1");
		expect(proxy(pageRequest("/api/version", { "x-forwarded-for": "127.0.0.1, 192.168.1.25" })).status).toBe(401);
		expect(proxy(pageRequest("/api/version", { host: "127.0.0.1:30141", "x-forwarded-port": "8080" })).status).toBe(401);
		// Host / 同源校验在本地免认证时依然强制执行
		expect(proxy(pageRequest("/", { host: "attacker.test" })).status).toBe(403);
		const crossOrigin = new NextRequest(new URL(`http://${HOST}/api/agent/a`), {
			method: "POST",
			headers: { origin: "https://evil.test", host: HOST },
		});
		expect(proxy(crossOrigin).status).toBe(403);
	});

	it("strictly authenticates proxied, forwarded, LAN, public-URL, or non-loopback-bound requests even when Host is localhost", () => {
		for (const headers of [
			{ "x-piweb-remote": "1" },
			{ "x-forwarded-for": "203.0.113.10" },
			{ "x-forwarded-host": HOST },
			{ host: "127.0.0.1:30141", "x-forwarded-host": "127.0.0.1:30141", "x-forwarded-port": "30141", "x-forwarded-proto": "http", "x-forwarded-for": "::ffff:127.0.0.1" },
			{ "x-forwarded-host": "tunnel.example.com" },
			{ "x-forwarded-proto": "https" },
			{ "x-forwarded-port": "443" },
			{ "x-real-ip": "192.168.1.50" },
			{ forwarded: "for=192.0.2.43;proto=https" },
			{ "cf-connecting-ip": "203.0.113.11" },
			{ "cf-ray": "ray-123" },
			{ "true-client-ip": "203.0.113.12" },
			{ via: "1.1 proxy" },
		] as Record<string, string>[]) {
			const response = proxy(pageRequest("/", headers));
			expect(response.status, JSON.stringify(headers)).toBe(307);
			expect(response.headers.get("set-cookie")).toBeNull();
			expect(proxy(pageRequest("/api/version", headers)).status).toBe(401);
		}
		process.env.PI_WEB_LISTEN_HOST = "0.0.0.0";
		expect(proxy(pageRequest("/")).status).toBe(307);
		expect(proxy(pageRequest("/api/version")).status).toBe(401);
		process.env.PI_WEB_LISTEN_HOST = "127.0.0.1";
		process.env.PI_WEB_PUBLIC_URL = "https://pi.example.com";
		expect(proxy(pageRequest("/")).status).toBe(307);
		expect(proxy(pageRequest("/api/version")).status).toBe(401);
	});

	it.each(["PI_WEB_TRUSTED_HOSTS", "PI_WEB_ALLOWED_HOSTS"])("requires credentials on loopback when %s includes an external name", async (name) => {
		const headers = { host: "127.0.0.1:30141" };
		process.env[name] = " Localhost, 127.0.0.1, ::1, [::1], ";
		expect(proxy(pageRequest("/api/version", headers)).headers.get("x-middleware-next")).toBe("1");
		process.env[name] += ", pi.example.com";
		expect(proxy(pageRequest("/", headers)).status).toBe(307);
		expect(proxy(pageRequest("/api/version", headers)).status).toBe(401);
		const response = await GET(localApiRequest("/api/web-auth", { headers }));
		expect(await response.json()).toMatchObject({ data: { authenticated: false, localBypass: false } });
	});

	it("redirects anonymous remote page requests to the login page with a next target", () => {
		const response = proxy(remotePageRequest("/settings?tab=models"));
		expect(response.status).toBe(307);
		const location = new URL(response.headers.get("location")!);
		expect(location.pathname).toBe("/login");
		expect(location.searchParams.get("next")).toBe("/settings?tab=models");
	});

	it("answers anonymous remote API requests with 401 and no Basic challenge", async () => {
		const response = proxy(remotePageRequest("/api/version"));
		expect(response.status).toBe(401);
		// 没有 Basic 了，再发挑战头只会骗脚本去试一条不存在的路
		expect(response.headers.get("www-authenticate")).toBeNull();
	});

	it("exposes only a minimal health signature without credentials", async () => {
		for (const method of ["GET", "HEAD"]) {
			const request = new NextRequest(`http://${HOST}/api/health`, { method, headers: { "x-piweb-remote": "1" } });
			expect(proxy(request).headers.get("x-middleware-next")).toBe("1");
		}
		expect(await health().json()).toEqual({ success: true, data: { ok: true, service: "piweb" } });
		const mutation = new NextRequest(`http://${HOST}/api/health`, { method: "POST", headers: { "x-piweb-remote": "1" } });
		expect(proxy(mutation).status).toBe(401);
		expect(proxy(pageRequest("/api/health", { host: "untrusted.example" })).status).toBe(403);
	});

	it("keeps the login page and auth API reachable without credentials", () => {
		for (const path of ["/login", "/api/web-auth"]) {
			const response = proxy(remotePageRequest(path));
			expect(response.headers.get("x-middleware-next"), path).toBe("1");
		}
	});

	it("lets static assets load without credentials (dev assetPrefix and production _next)", () => {
		// 回归：dev 的资源前缀是 /_piweb-dev/<id>，被拦会导致登录页 JS 不加载、提示不水合
		for (const path of ["/_piweb-dev/abc123/_next/static/chunks/main-app.js", "/_next/static/chunks/main-app.js", "/icon.svg"]) {
			const response = proxy(remotePageRequest(path));
			expect(response.headers.get("x-middleware-next"), path).toBe("1");
		}
	});

	it("does not accept an Authorization header as a credential", () => {
		expect(proxy(remotePageRequest("/api/version", { authorization: `Bearer ${LAUNCH_TOKEN}`, host: HOST })).status).toBe(401);
		expect(proxy(remotePageRequest("/api/version", { authorization: "Basic cGk6c2VjcmV0", host: HOST })).status).toBe(401);
	});

	it("accepts a valid session cookie for page and API requests", () => {
		const cookie = sessionCookie();
		for (const path of ["/", "/api/version"]) {
			const response = proxy(remotePageRequest(path, { cookie, host: HOST }));
			expect(response.headers.get("x-middleware-next"), path).toBe("1");
		}
	});

	it("rejects a tampered session cookie and clears it", () => {
		const cookie = sessionCookie();
		const tampered = cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
		const response = proxy(remotePageRequest("/", { cookie: tampered, host: HOST }));
		expect(response.status).toBe(307);
		expect((response.headers.get("set-cookie") ?? "").toLowerCase()).toContain("max-age=0");
	});

	it("rejects a cookie that was issued for another host", () => {
		const cookie = sessionCookie();
		const value = cookie.slice(cookie.indexOf("=") + 1);
		process.env.PI_WEB_TRUSTED_HOSTS = "evil.test";
		const renamed = `${cookieNameForAuthority("evil.test:30141")}=${value}`;
		expect(proxy(remotePageRequest("/", { cookie: renamed, host: "evil.test:30141" })).status).toBe(307);
	});

	it("rejects malformed cookies without throwing", () => {
		expect(proxy(remotePageRequest("/api/version", { cookie: "piweb_session_zzz=%" })).status).toBe(401);
	});

	it("still rejects cross-origin mutations", () => {
		const request = new NextRequest(new URL(`http://${HOST}/api/web-auth`), {
			method: "POST",
			headers: { origin: "https://evil.test", host: HOST },
		});
		expect(proxy(request).status).toBe(403);
	});

	it("rejects a mutation the browser reports as cross-site even when the Origin matches", () => {
		const request = new NextRequest(new URL(`http://${HOST}/api/web-auth`), {
			method: "POST",
			headers: { origin: `http://${HOST}`, host: HOST, "sec-fetch-site": "cross-site" },
		});
		expect(proxy(request).status).toBe(403);
	});
});

describe("launch token exchange", () => {
	it("mints a cookie and redirects to a clean root", () => {
		const response = proxy(remotePageRequest(`/?token=${LAUNCH_TOKEN}`));
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(`http://${HOST}/`);
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(response.headers.get("cache-control")).toBe("no-store");
		const setCookie = (response.headers.get("set-cookie") ?? "").toLowerCase();
		expect(setCookie).toContain("piweb_session_");
		expect(setCookie).toContain("httponly");
		expect(setCookie).toContain("samesite=lax");
	});

	it("mints a cookie that then authenticates", () => {
		const cookie = sessionCookie();
		expect(proxy(remotePageRequest("/api/version", { cookie, host: HOST })).headers.get("x-middleware-next")).toBe("1");
	});

	it("rejects a wrong token", () => {
		expect(proxy(remotePageRequest("/?token=wrong")).status).toBe(307);
	});

	it("rejects a repeated token parameter", () => {
		expect(proxy(remotePageRequest(`/?token=${LAUNCH_TOKEN}&token=${LAUNCH_TOKEN}`)).status).toBe(307);
	});

	it("does not accept the token on API paths", () => {
		expect(proxy(remotePageRequest(`/api/version?token=${LAUNCH_TOKEN}`)).status).toBe(401);
	});

	it("does not accept the token in the Authorization header", () => {
		expect(proxy(remotePageRequest("/api/version", { authorization: `Bearer ${LAUNCH_TOKEN}` })).status).toBe(401);
	});

	it("does not exchange tokens when authentication is disabled", () => {
		process.env.PI_WEB_AUTH = "0";
		const response = proxy(remotePageRequest(`/?token=${LAUNCH_TOKEN}`));
		expect(response.headers.get("x-middleware-next")).toBe("1");
	});

	it("clears a leftover token from the URL when the cookie is still valid", () => {
		const cookie = sessionCookie();
		const response = proxy(remotePageRequest("/?token=stale", { cookie, host: HOST }));
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(`http://${HOST}/`);
	});
});

describe("web-auth route", () => {
	it("returns a non-cacheable error when the device registry cannot be read", async () => {
		fs.writeFileSync(path.join(agentDir, "web-devices.json"), "{}");
		const response = await GET(localApiRequest("/api/web-auth?devices=1"));
		expect(response.status).toBe(500);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ success: false, error: "设备列表读取失败。", errorCode: "REQUEST_FAILED" });
	});

	it("reports enabled + authenticated + localBypass state", async () => {
		const local = await GET(localApiRequest("/api/web-auth"));
		expect(await local.json()).toEqual({ success: true, data: { enabled: true, authenticated: true, localBypass: true } });

		const anonymous = await GET(apiRequest("/api/web-auth"));
		expect(await anonymous.json()).toEqual({ success: true, data: { enabled: true, authenticated: false, localBypass: false } });

		const cookie = sessionCookie();
		const signed = await GET(apiRequest("/api/web-auth", { headers: { cookie } }));
		expect(await signed.json()).toEqual({ success: true, data: { enabled: true, authenticated: true, localBypass: false } });
	});

	it("reports enabled:false when authentication is off", async () => {
		process.env.PI_WEB_AUTH = "0";
		const response = await GET(apiRequest("/api/web-auth"));
		expect(await response.json()).toEqual({ success: true, data: { enabled: false, authenticated: true, localBypass: false } });
	});

	it("answers password login attempts with 410 Gone", async () => {
		const response = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ password: "x" }),
		}));
		expect(response.status).toBe(410);
		expect(await response.json()).toEqual({
			success: false,
			error: "password login has been removed; run the PiWeb launcher on its host to open the login page",
		});
	});

	it("still refuses a cross-origin password attempt (the 410 is a write method)", async () => {
		const response = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { origin: "https://evil.test", "Content-Type": "application/json" },
			body: JSON.stringify({ password: "x" }),
		}));
		expect(response.status).toBe(403);
	});

	it("accepts launch tokens, login URLs, and pairing codes via POST and mints a session cookie", async () => {
		const byToken = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ credential: LAUNCH_TOKEN }),
		}));
		expect(byToken.status).toBe(200);
		const cookieMatch = /^(piweb_session_[A-Za-z0-9_-]+=[^;]+)/.exec(byToken.headers.get("set-cookie") ?? "");
		expect(cookieMatch).not.toBeNull();
		expect(proxy(remotePageRequest("/api/version", { cookie: cookieMatch![1] })).headers.get("x-middleware-next")).toBe("1");

		const current = currentLaunchToken() ?? LAUNCH_TOKEN;
		const byUrl = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ credential: `http://${HOST}/?token=${current}` }),
		}));
		expect(byUrl.status).toBe(200);
		expect(byUrl.headers.get("set-cookie") ?? "").toContain("piweb_session_");

		const pending = issuePairCode();
		const byPair = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ pairCode: pending.code }),
		}));
		expect(byPair.status).toBe(200);
		expect(byPair.headers.get("set-cookie") ?? "").toContain("piweb_session_");
	});

	it("returns 401 for wrong credentials and throttles immediate retries with 429", async () => {
		const first = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ credential: "wrong-credential" }),
		}));
		expect(first.status).toBe(401);

		const second = await POST(apiRequest("/api/web-auth", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ credential: "wrong-credential-2" }),
		}));
		expect(second.status).toBe(429);
		expect(Number(second.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
	});

	it("accepts valid launch and pairing credentials during anonymous login backoff", async () => {
		for (const credential of [LAUNCH_TOKEN, issuePairCode().code]) {
			recordAuthFailure();
			expect(getAuthRetryAfterMs()).toBeGreaterThan(0);
			const response = await POST(apiRequest("/api/web-auth", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ credential }),
			}));
			expect(response.status).toBe(200);
			expect(response.headers.get("set-cookie")).toContain("piweb_session_");
			expect(getAuthRetryAfterMs()).toBe(0);
		}
	});

	it("clears the session cookie on logout", async () => {
		const response = await DELETE(apiRequest("/api/web-auth", { method: "DELETE" }));
		const setCookie = response.headers.get("set-cookie") ?? "";
		expect(setCookie).toMatch(/^piweb_session_[A-Za-z0-9_-]+=;/);
		expect(setCookie.toLowerCase()).toContain("max-age=0");
	});

	it("revokes the logged-out cookie on the server, so a copied cookie stops working", async () => {
		// 回归：登出只清浏览器里的 Cookie，被拷走的那份照样能用 30 天
		const cookie = sessionCookie();
		// 同一毫秒签的两张 Cookie 一模一样，隔开一点才是两台设备
		await new Promise((resolve) => setTimeout(resolve, 5));
		const other = sessionCookie();
		expect(other).not.toBe(cookie);
		expect(proxy(remotePageRequest("/", { cookie })).status).toBe(200);
		const response = await DELETE(apiRequest("/api/web-auth", { method: "DELETE", headers: { cookie } }));
		expect(response.status).toBe(200);
		expect(proxy(remotePageRequest("/", { cookie })).status).toBe(307);
		expect(await (await GET(apiRequest("/api/web-auth", { headers: { cookie } }))).json()).toMatchObject({ data: { authenticated: false } });
		// 别的设备不受影响
		expect(proxy(remotePageRequest("/", { cookie: other })).status).toBe(200);
	});

	it("signs out every device on request from a live remote session or direct local session, and rejects unauthenticated remote calls", async () => {
		const mine = sessionCookie();
		const phone = sessionCookie();
		const pending = issuePairCode();
		const anonymous = await DELETE(apiRequest("/api/web-auth?scope=all", { method: "DELETE" }));
		expect(anonymous.status).toBe(401);
		expect(proxy(remotePageRequest("/", { cookie: phone })).status).toBe(200);

		await new Promise((resolve) => setTimeout(resolve, 5));
		const response = await DELETE(apiRequest("/api/web-auth?scope=all", { method: "DELETE", headers: { cookie: mine } }));
		expect(response.status).toBe(200);
		expect(proxy(remotePageRequest("/", { cookie: mine })).status).toBe(307);
		expect(proxy(remotePageRequest("/", { cookie: phone })).status).toBe(307);
		const paired = await pair(apiRequest(`/pair?code=${pending.code}`));
		expect(paired.headers.get("set-cookie")).toBeNull();
		expect(paired.headers.get("location")).toMatch(/^\/login\?pair=/);
		// 启动令牌仍然能换一张新的；本机直连可直接调用全端下线
		await new Promise((resolve) => setTimeout(resolve, 5));
		const freshRemote = sessionCookie();
		expect(proxy(remotePageRequest("/", { cookie: freshRemote })).status).toBe(200);
		const localSignOutAll = await DELETE(localApiRequest("/api/web-auth?scope=all", { method: "DELETE" }));
		expect(localSignOutAll.status).toBe(200);
		expect(await localSignOutAll.json()).toEqual({ success: true, data: { localBypass: true } });
		expect(proxy(remotePageRequest("/", { cookie: freshRemote })).status).toBe(307);
	});
});

describe("login throttle", () => {
	it("backs off exponentially and caps at 60 seconds", () => {
		expect(backoffDelayMs(0)).toBe(0);
		expect(backoffDelayMs(1)).toBe(1_000);
		expect(backoffDelayMs(2)).toBe(2_000);
		expect(backoffDelayMs(3)).toBe(4_000);
		expect(backoffDelayMs(20)).toBe(60_000);
	});

	it("forgets the counter after the idle window", () => {
		const state = createAuthThrottleState();
		const now = 1_000_000;
		recordAuthFailure(now, state);
		expect(getAuthRetryAfterMs(now, state)).toBe(1_000);
		expect(getAuthRetryAfterMs(now + AUTH_THROTTLE_RESET_AFTER_MS + 1, state)).toBe(0);
	});

	it("clears the counter after a successful login", () => {
		const state = createAuthThrottleState();
		const now = 1_000_000;
		recordAuthFailure(now, state);
		recordAuthSuccess(state);
		expect(getAuthRetryAfterMs(now, state)).toBe(0);
	});
});
