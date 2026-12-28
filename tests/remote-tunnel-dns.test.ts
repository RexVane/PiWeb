/** tunnel-dns.ts 纯单元测试：全部本地 mock（假 lookup / 假 fetch），不访问外部网络。 */
import dns from "node:dns";
import { describe, expect, it, vi } from "vitest";
import { CLOUDFLARE_DOH_URL, createTunnelDnsLookup, currentQuickTunnelHostname, installTunnelDnsFallback, isPublicIPv4, isQuickTunnelHost, parseDohARecords, queryCloudflareDohA, safeErrorCode, shouldUseTunnelDnsFallback, type DohLookupResult, type LookupFn } from "./fixtures/tunnel-dns";

const HOST = "abc-def-123.trycloudflare.com";
const ENV = { GITHUB_ACTIONS: "true", PIWEB_TEST_TUNNEL: "1" };
type Callback = (error: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void;
type Outcome = { error: NodeJS.ErrnoException | null; address?: unknown; family?: number };
type FallbackOptions = Parameters<typeof createTunnelDnsLookup>[0];
const errno = (code: string) => Object.assign(new Error(code), { code });
const jsonResponse = (answer: unknown[], status = 0) => new Response(JSON.stringify({ Status: status, Answer: answer }));
function fakeLookup(behavior: (callback: Callback) => void) {
	const calls: Array<{ hostname: string; options: unknown }> = [];
	const lookup = ((hostname: string, a?: unknown, b?: Callback) => {
		calls.push({ hostname, options: typeof a === "function" ? undefined : a });
		behavior((typeof a === "function" ? a : b) as Callback);
	}) as unknown as LookupFn;
	return { lookup, calls };
}
function invoke(lookup: LookupFn, hostname: string, options?: unknown): Promise<Outcome> {
	return new Promise((resolve) => {
		const callback: Callback = (error, address, family) => resolve({ error, address, family });
		if (options === undefined) lookup(hostname, callback as never); else lookup(hostname, options, callback as never);
	});
}
function makeLookup(overrides: Partial<FallbackOptions> = {}) {
	const original = fakeLookup((callback) => callback(errno("ENOTFOUND")));
	const queryDoh = vi.fn(async (): Promise<DohLookupResult> => ({ ok: true, records: ["104.21.1.2", "172.67.3.4"] }));
	const logs: string[] = [];
	const lookup = createTunnelDnsLookup({ env: ENV, currentHost: () => HOST, lookup: original.lookup, queryDoh, log: (line) => logs.push(line), ...overrides });
	return { lookup, queryDoh, logs, original };
}

describe("tunnel-dns", () => {
	it("validates quick tunnel hosts, public IPv4 records and safe error codes", () => {
		for (const good of [HOST, "a.trycloudflare.com"]) expect(isQuickTunnelHost(good), good).toBe(true);
		for (const bad of ["cloudflare-dns.com", "abc.trycloudflare.com.evil.test", "sub.abc.trycloudflare.com", "-abc.trycloudflare.com", "ABC.trycloudflare.com", "abc.trycloudflare.com:443", ""]) expect(isQuickTunnelHost(bad), bad).toBe(false);
		for (const url of [`https://${HOST}`, `https://${HOST}/`]) expect(currentQuickTunnelHostname(url), url).toBe(HOST);
		for (const url of [`http://${HOST}`, `https://${HOST}:8443`, `https://${HOST}/api/health`, `https://${HOST}?x=1`, `https://user:pass@${HOST}`, "https://example.com", "not a url", "", null, undefined]) expect(currentQuickTunnelHostname(url), String(url)).toBeNull();
		for (const address of ["1.1.1.1", "104.21.1.2", "172.67.3.4", "172.32.0.1", "100.128.0.1"]) expect(isPublicIPv4(address), address).toBe(true);
		for (const address of ["0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.2.1", "192.168.1.1", "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255", "::1", "2001:4860:4860::8888", "not-an-ip", ""]) expect(isPublicIPv4(address), address).toBe(false);
		expect(parseDohARecords({ Status: 0, Answer: [{ type: 5, data: "cdn.example" }, { type: 1, data: "104.21.1.2" }, { type: 1, data: "172.67.3.4" }, { type: 1, data: "104.21.1.2" }, { type: 1, data: "127.0.0.1" }, { type: 1, data: "10.0.0.5" }, { type: 1, data: "169.254.169.254" }, { type: 1, data: "192.168.1.10" }, { type: 1, data: "::1" }, { type: 1, data: "not-an-ip" }] })).toEqual(["104.21.1.2", "172.67.3.4"]);
		for (const empty of [{ Status: 3, Answer: [{ type: 1, data: "104.21.1.2" }] }, { Status: 0, Answer: [{ type: 1, data: "192.168.1.1" }] }, { Status: 0 }, null]) expect(parseDohARecords(empty)).toEqual([]);
		for (const [input, fallback, expected] of [[Object.assign(new Error("x"), { name: "TimeoutError" }), undefined, "TIMEOUT"], [Object.assign(new Error("x"), { cause: errno("EAI_AGAIN") }), undefined, "EAI_AGAIN"], [new Error(`host ${HOST} failed`), undefined, "DOH_ERROR"], [errno("ENOTFOUND"), "NETWORK_ERROR", "ENOTFOUND"]] as const) expect(safeErrorCode(input, fallback), expected).toBe(expected);
	});

	it("queries the fixed Cloudflare DoH endpoint with mocked fetch and maps failures to safe codes", async () => {
		const refused = vi.fn();
		for (const host of ["example.com", "cloudflare-dns.com", "sub.abc.trycloudflare.com", "abc.trycloudflare.com.evil.test"]) expect(await queryCloudflareDohA(host, { fetch: refused as unknown as typeof fetch })).toEqual({ ok: false, records: [], code: "INVALID_HOST" });
		expect(refused).not.toHaveBeenCalled();
		const okFetch = vi.fn(async () => jsonResponse([{ type: 1, data: "104.21.1.2" }, { type: 1, data: "10.0.0.1" }, { type: 1, data: "172.67.3.4" }]));
		expect(await queryCloudflareDohA(HOST, { fetch: okFetch as unknown as typeof fetch })).toEqual({ ok: true, records: ["104.21.1.2", "172.67.3.4"] });
		const [url, init] = okFetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(`${CLOUDFLARE_DOH_URL}?name=${encodeURIComponent(HOST)}&type=A`);
		expect(init).toMatchObject({ redirect: "error", headers: { accept: "application/dns-json" } });
		expect(init.signal).toBeInstanceOf(AbortSignal);
		const cases: Array<[() => Promise<Response>, string]> = [
			[async () => new Response("", { status: 503 }), "HTTP_503"], [async () => new Response("not json"), "INVALID_JSON"],
			[async () => new Response(JSON.stringify({ Status: 3 })), "DOH_STATUS_3"], [async () => jsonResponse([{ type: 1, data: "192.168.0.1" }]), "NO_RECORDS"],
			[async () => new Response("x".repeat(70_000)), "SIZE_LIMIT"], [async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); }, "TIMEOUT"],
			[async () => { throw Object.assign(new TypeError("fetch failed"), { cause: errno("ENOTFOUND") }); }, "ENOTFOUND"], [async () => { throw new Error(`connect failed for ${HOST}`); }, "DOH_ERROR"],
		];
		for (const [respond, expected] of cases) expect(await queryCloudflareDohA(HOST, { fetch: (async () => respond()) as unknown as typeof fetch }), expected).toEqual({ ok: false, records: [], code: expected });
	});

	it("returns system DNS results and delegates immediately for non-applicable hosts, flags, IPv6 and other errors", async () => {
		const success = fakeLookup((callback) => callback(null, "104.21.1.2", 4));
		const ok = makeLookup({ lookup: success.lookup });
		expect(await invoke(ok.lookup, HOST)).toEqual({ error: null, address: "104.21.1.2", family: 4 });
		expect(ok.queryDoh).not.toHaveBeenCalled();
		expect(ok.logs).toEqual([]);
		const cases: Array<{ name: string; host: string; options?: unknown; overrides?: Partial<FallbackOptions>; code?: string }> = [
			{ name: "other tunnel host", host: "other-tunnel.trycloudflare.com" }, { name: "DoH host", host: "cloudflare-dns.com" },
			{ name: "missing GITHUB_ACTIONS", host: HOST, overrides: { env: { PIWEB_TEST_TUNNEL: "1" } } }, { name: "missing PIWEB_TEST_TUNNEL", host: HOST, overrides: { env: { GITHUB_ACTIONS: "true" } } },
			{ name: "different current host", host: HOST, overrides: { currentHost: () => "other.trycloudflare.com" } }, { name: "no current host", host: HOST, overrides: { currentHost: () => null } },
			{ name: "non-tunnel current host", host: "example.com", overrides: { currentHost: () => "example.com" } }, { name: "explicit IPv6", host: HOST, options: { family: 6 } },
			{ name: "ECONNREFUSED", host: HOST, code: "ECONNREFUSED" }, { name: "ETIMEDOUT", host: HOST, code: "ETIMEDOUT" }, { name: "ECONNRESET", host: HOST, code: "ECONNRESET" },
		];
		for (const { name, host, options, overrides, code } of cases) {
			const original = fakeLookup((callback) => callback(errno(code ?? "ENOTFOUND")));
			const { lookup, queryDoh } = makeLookup({ lookup: original.lookup, ...overrides });
			expect((await invoke(lookup, host, options)).error?.code, name).toBe(code ?? "ENOTFOUND");
			expect(original.calls, name).toEqual([{ hostname: host, options }]);
			expect(queryDoh, name).not.toHaveBeenCalled();
		}
	});

	it("falls back to DoH public A records on ENOTFOUND / EAI_AGAIN for the exact host", async () => {
		for (const code of ["ENOTFOUND", "EAI_AGAIN"]) {
			const original = fakeLookup((callback) => callback(errno(code)));
			const { lookup, queryDoh, logs } = makeLookup({ lookup: original.lookup });
			expect(await invoke(lookup, HOST), code).toEqual({ error: null, address: "104.21.1.2", family: 4 });
			expect(await invoke(lookup, HOST, { all: true }), code).toEqual({ error: null, address: [{ address: "104.21.1.2", family: 4 }, { address: "172.67.3.4", family: 4 }], family: undefined });
			expect(queryDoh).toHaveBeenCalledWith(HOST);
			expect(logs).toEqual(["tunnel dns fallback: outcome=resolved count=2", "tunnel dns fallback: outcome=resolved count=2"]);
			for (const line of logs) for (const secret of [HOST, "104.21.1.2", "172.67.3.4"]) expect(line).not.toContain(secret);
		}
	});

	it("keeps the original DNS error and logs only safe codes when DoH fails or the host changes", async () => {
		const failures: Array<{ query: () => Promise<DohLookupResult>; expected: string }> = [
			{ query: async () => ({ ok: false, records: [], code: "NO_RECORDS" }), expected: "NO_RECORDS" }, { query: async () => ({ ok: false, records: [], code: "DOH_STATUS_3" }), expected: "DOH_STATUS_3" },
			{ query: async () => ({ ok: true, records: [] }), expected: "NO_RECORDS" }, { query: async () => { throw new Error(`doh failed for ${HOST}`); }, expected: "DOH_ERROR" }, { query: async () => { throw errno("ETIMEDOUT"); }, expected: "ETIMEDOUT" },
		];
		for (const { query, expected } of failures) {
			const originalError = errno("ENOTFOUND");
			const logs: string[] = [];
			const lookup = createTunnelDnsLookup({ env: ENV, currentHost: () => HOST, lookup: fakeLookup((callback) => callback(originalError)).lookup, queryDoh: () => query(), log: (line) => logs.push(line) });
			const result = await invoke(lookup, HOST);
			expect(result.error, expected).toBe(originalError);
			expect(result.address, expected).toBeUndefined();
			expect(logs, expected).toEqual([`tunnel dns fallback: outcome=failed errorCode=${expected}`]);
			for (const line of logs) for (const secret of [HOST, "doh failed"]) expect(line).not.toContain(secret);
		}
		// 触发前主机已变：不再查询 DoH
		let current: string | null = HOST;
		const beforeDoh = vi.fn(async (): Promise<DohLookupResult> => ({ ok: true, records: ["104.21.1.2"] }));
		const before = createTunnelDnsLookup({ env: ENV, currentHost: () => current, lookup: fakeLookup((callback) => { current = "other-try.trycloudflare.com"; callback(errno("ENOTFOUND")); }).lookup, queryDoh: beforeDoh });
		expect((await invoke(before, HOST)).error?.code).toBe("ENOTFOUND");
		expect(beforeDoh).not.toHaveBeenCalled();
		// 查询期间主机变化：结果丢弃，保留原错误
		let currentAfter: string | null = HOST;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => { release = resolve; });
		const logs: string[] = [];
		const lookup = createTunnelDnsLookup({ env: ENV, currentHost: () => currentAfter, lookup: fakeLookup((callback) => callback(errno("ENOTFOUND"))).lookup, queryDoh: async () => { await gate; return { ok: true, records: ["104.21.1.2"] }; }, log: (line) => logs.push(line) });
		const pending = invoke(lookup, HOST);
		currentAfter = "other-try.trycloudflare.com";
		release();
		expect(await pending).toEqual({ error: expect.objectContaining({ code: "ENOTFOUND" }), address: undefined, family: undefined });
		expect(logs).toEqual(["tunnel dns fallback: outcome=failed errorCode=HOST_CHANGED"]);
	});

	it("gates on both Actions flags and exact host match, and restores dns.lookup", () => {
		expect(shouldUseTunnelDnsFallback(HOST, HOST, ENV)).toBe(true);
		expect(shouldUseTunnelDnsFallback(HOST, "other.trycloudflare.com", ENV)).toBe(false);
		expect(shouldUseTunnelDnsFallback(HOST, null, ENV)).toBe(false);
		expect(shouldUseTunnelDnsFallback(HOST, HOST, { GITHUB_ACTIONS: "true" })).toBe(false);
		expect(shouldUseTunnelDnsFallback("example.com", "example.com", ENV)).toBe(false);
		const before = dns.lookup;
		const restore = installTunnelDnsFallback({ env: ENV, currentHost: () => HOST, queryDoh: async () => ({ ok: true, records: ["104.21.1.2"] }), log: () => undefined });
		expect(dns.lookup).not.toBe(before);
		restore();
		expect(dns.lookup).toBe(before);
	});
});
