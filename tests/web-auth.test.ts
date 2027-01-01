import { describe, expect, it } from "vitest";
import { SESSION_MAX_AGE_SECONDS, authEnabled, cookieNameForAuthority, createSessionCookie, decodeSessionCookie, isLocalBypassAllowed, readCookieHeader, requestAuthority, safeNextPath, validSessionCookie } from "../src/lib/web-auth";

const AUTHORITY = "127.0.0.1:30141";
const SECRET = Buffer.alloc(32, 7);
const OTHER_SECRET = Buffer.alloc(32, 9);

function request(path: string, headers: Record<string, string> = {}) {
	return new Request(`http://${AUTHORITY}${path}`, { headers });
}

function cookieHeader(name: string, value: string) {
	return `${name}=${value}`;
}

/** 改动最后一个字符，保证与原值不同 */
function flipLastChar(value: string): string {
	const last = value.slice(-1);
	return value.slice(0, -1) + (last === "A" ? "B" : "A");
}

describe("local authentication policy", () => {
	it("disables local bypass when PI_WEB_REQUIRE_LOCAL_AUTH=1, PI_WEB_PUBLIC_URL, or non-loopback listen host is set, while preserving dynamic tunnel/Tailscale trusted hosts", () => {
		expect(isLocalBypassAllowed({ PI_WEB_LISTEN_HOST: "127.0.0.1", PI_WEB_TRUSTED_HOSTS: "windows.tail31253f.ts.net" })).toBe(true);
		expect(isLocalBypassAllowed({ PI_WEB_LISTEN_HOST: "127.0.0.1", PI_WEB_REQUIRE_LOCAL_AUTH: "1" })).toBe(false);
		expect(isLocalBypassAllowed({ PI_WEB_LISTEN_HOST: "127.0.0.1", PI_WEB_PUBLIC_URL: "https://pi.example.com" })).toBe(false);
		expect(isLocalBypassAllowed({ PI_WEB_LISTEN_HOST: "0.0.0.0" })).toBe(false);
	});
});

describe("session cookies", () => {
	it("binds an in-flight exchange to its revocation generation across concurrent all-device logout", () => {
		const before = createSessionCookie(AUTHORITY, SECRET, 2000, "browser", 0);
		const after = createSessionCookie(AUTHORITY, SECRET, 2000, "browser", 1500);
		const revocations = { notBefore: 1500, revoked: new Map<string, number>() };
		expect(validSessionCookie(request("/", { cookie: cookieHeader(before.name, before.value) }), SECRET, 2001, revocations)).toBe(false);
		expect(validSessionCookie(request("/", { cookie: cookieHeader(after.name, after.value) }), SECRET, 2001, revocations)).toBe(true);
	});
	it("round-trips a cookie for the same authority and secret", () => {
		const cookie = createSessionCookie(AUTHORITY, SECRET);
		expect(validSessionCookie(request("/", { cookie: cookieHeader(cookie.name, cookie.value) }), SECRET)).toBe(true);
	});

	it("rejects a cookie signed with another secret", () => {
		const cookie = createSessionCookie(AUTHORITY, SECRET);
		expect(validSessionCookie(request("/", { cookie: cookieHeader(cookie.name, cookie.value) }), OTHER_SECRET)).toBe(false);
	});

	it("binds the cookie to the authority", () => {
		const cookie = createSessionCookie(AUTHORITY, SECRET);
		// 换主机后 Cookie 名对不上，连取都取不到
		const otherHost = new Request("http://evil.test:30141/", { headers: { host: "evil.test:30141", cookie: cookieHeader(cookie.name, cookie.value) } });
		expect(validSessionCookie(otherHost, SECRET)).toBe(false);
		// 就算把 Cookie 改成新主机对应的名字，载荷里的权威对不上也拒
		const renamed = new Request("http://evil.test:30141/", {
			headers: { host: "evil.test:30141", cookie: cookieHeader(cookieNameForAuthority("evil.test:30141"), cookie.value) },
		});
		expect(validSessionCookie(renamed, SECRET)).toBe(false);
	});

	it("keeps a session for 30 days, matching the login copy", () => {
		// 登录页写「打开一次后浏览器会记住 30 天」，远程连接页写「登录后 30 天内有效」：
		// 常量必须与这两处文案一致，否则用户会莫名其妙被要求重新登录。
		const thirtyDays = 30 * 24 * 60 * 60;
		expect(SESSION_MAX_AGE_SECONDS).toBe(thirtyDays);
		const issued = 1_000_000;
		const cookie = createSessionCookie(AUTHORITY, SECRET, issued);
		const header = cookieHeader(cookie.name, cookie.value);
		expect(cookie.maxAgeSeconds).toBe(thirtyDays);
		expect(validSessionCookie(request("/", { cookie: header }), SECRET, issued + 29 * 24 * 60 * 60 * 1000)).toBe(true);
		expect(validSessionCookie(request("/", { cookie: header }), SECRET, issued + 31 * 24 * 60 * 60 * 1000)).toBe(false);
	});

	it("rejects expired cookies and accepts them right up to expiry", () => {
		const issued = 1_000_000;
		const cookie = createSessionCookie(AUTHORITY, SECRET, issued);
		const header = cookieHeader(cookie.name, cookie.value);
		const expiry = issued + SESSION_MAX_AGE_SECONDS * 1000;
		expect(validSessionCookie(request("/", { cookie: header }), SECRET, expiry - 1)).toBe(true);
		expect(validSessionCookie(request("/", { cookie: header }), SECRET, expiry)).toBe(false);
	});

	it("rejects tampered payloads and malformed values", () => {
		const cookie = createSessionCookie(AUTHORITY, SECRET);
		const [version, body, signature] = cookie.value.split(".");
		expect(decodeSessionCookie(cookie.value, SECRET)).toBeDefined();
		expect(decodeSessionCookie(`${version}.${body}.${flipLastChar(signature)}`, SECRET)).toBeUndefined();
		expect(decodeSessionCookie(`${version}.${body}`, SECRET)).toBeUndefined();
		expect(decodeSessionCookie(`${version}.${body}.${signature}.extra`, SECRET)).toBeUndefined();
		expect(decodeSessionCookie("v2.x.y", SECRET)).toBeUndefined();
		expect(decodeSessionCookie("", SECRET)).toBeUndefined();
		expect(decodeSessionCookie("not-a-cookie", SECRET)).toBeUndefined();
		// 伪造一个远期载荷但沿用旧签名
		const forged = Buffer.from(JSON.stringify({ version: 1, authority: AUTHORITY, issuedAt: 0, expiresAt: 9e15 }), "utf8").toString("base64url");
		expect(decodeSessionCookie(`${version}.${forged}.${signature}`, SECRET)).toBeUndefined();
	});

	it("derives a stable, authority-specific cookie name", () => {
		expect(cookieNameForAuthority("a.test")).toBe(cookieNameForAuthority("a.test"));
		expect(cookieNameForAuthority("a.test")).not.toBe(cookieNameForAuthority("b.test"));
		expect(cookieNameForAuthority("a.test").startsWith("piweb_session_")).toBe(true);
	});

	it("ignores cookies that are absent or malformed", () => {
		expect(validSessionCookie(request("/"), SECRET)).toBe(false);
		expect(validSessionCookie(request("/", { cookie: "piweb_session_zzz=%" }), SECRET)).toBe(false);
	});
});

describe("request authority", () => {
	it("normalizes the Host header and rejects credentials", () => {
		expect(requestAuthority(request("/", { host: "127.0.0.1:30141" }))).toBe("127.0.0.1:30141");
		expect(requestAuthority(request("/", { host: "EXAMPLE.test:8443" }))).toBe("example.test:8443");
		expect(requestAuthority(request("/", { host: "user:pw@evil.test" }))).toBeUndefined();
		expect(requestAuthority(request("/", { host: "bad host" }))).toBeUndefined();
	});
});

describe("authEnabled", () => {
	it("is enabled by default with an explicit zero opt-out", () => {
		expect(authEnabled({})).toBe(true);
		expect(authEnabled({ PI_WEB_AUTH: "1" })).toBe(true);
		expect(authEnabled({ PI_WEB_AUTH: "TRUE" })).toBe(true);
		expect(authEnabled({ PI_WEB_AUTH: "on" })).toBe(true);
		expect(authEnabled({ PI_WEB_AUTH: "0" })).toBe(false);
		expect(authEnabled({ PI_WEB_AUTH: "" })).toBe(true);
	});

	it("no longer turns on with PI_WEB_PASSWORD", () => {
		// 密码登录已移除：这个变量不再是认证开关（启动器会直接拒绝启动）
		expect(authEnabled({ PI_WEB_PASSWORD: "x" })).toBe(true);
		expect(authEnabled({ PI_WEB_PASSWORD: "x", PI_WEB_AUTH: "0" })).toBe(false);
	});
});

describe("safeNextPath", () => {
	it("keeps same-origin relative paths", () => {
		expect(safeNextPath("/")).toBe("/");
		expect(safeNextPath("/settings?tab=models")).toBe("/settings?tab=models");
		expect(safeNextPath("/a/b#frag")).toBe("/a/b");
	});

	it("rejects absolute, protocol-relative and backslash paths", () => {
		expect(safeNextPath("https://evil.test/")).toBe("/");
		expect(safeNextPath("//evil.test/")).toBe("/");
		expect(safeNextPath("\\\\evil.test\\share")).toBe("/");
		expect(safeNextPath("relative")).toBe("/");
		expect(safeNextPath(null)).toBe("/");
	});
});

describe("cookie parsing", () => {
	it("reads named cookies and ignores malformed pairs", () => {
		const header = "other=1; piweb_session_abc=abc.def; malformed; spaced = x";
		expect(readCookieHeader(header, "piweb_session_abc")).toBe("abc.def");
		expect(readCookieHeader(header, "other")).toBe("1");
		expect(readCookieHeader(header, "missing")).toBeUndefined();
		expect(readCookieHeader(null, "piweb_session_abc")).toBeUndefined();
	});

	it("treats malformed percent encoding as an invalid cookie", () => {
		expect(readCookieHeader("piweb_session_abc=%E0%A4%A", "piweb_session_abc")).toBeUndefined();
		expect(readCookieHeader("piweb_session_abc=%", "piweb_session_abc")).toBeUndefined();
	});

	it("decodes percent-encoded values", () => {
		expect(readCookieHeader("piweb_session_abc=a%2Eb", "piweb_session_abc")).toBe("a.b");
	});
});
