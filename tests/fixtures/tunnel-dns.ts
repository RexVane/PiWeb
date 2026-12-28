/**
 * 隔离的 GitHub Actions 公网隧道测试专用 DNS 回退：仅当 GITHUB_ACTIONS=true 且 PIWEB_TEST_TUNNEL=1、
 * 主机名等于 supervisor 当前 *.trycloudflare.com 隧道地址、且系统解析返回 ENOTFOUND/EAI_AGAIN 时，
 * 测试 worker 的 dns.lookup 才通过 Cloudflare 官方公开 DoH（JSON，type=A）取真实公网 A 记录。
 * 只改变解析地址；HTTPS 目标主机名、SNI 与证书校验保持原样。
 */
import dns from "node:dns";
import { isIPv4 } from "node:net";
import { isPublicModelDiscoveryAddress } from "../../src/lib/models-service";
export const CLOUDFLARE_DOH_URL = "https://cloudflare-dns.com/dns-query";
const QUICK_TUNNEL_HOST = /^[a-z0-9][a-z0-9-]*\.trycloudflare\.com$/;
const FALLBACK_CODES = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const DOH_TIMEOUT_MS = 4_000, MAX_DOH_BYTES = 64 * 1024;
export const isQuickTunnelHost = (hostname: string): boolean => typeof hostname === "string" && hostname.length <= 253 && QUICK_TUNNEL_HOST.test(hostname);
/** 只接受真实公网 IPv4（复用模型发现的地址判定）；私网/回环/链路本地/文档/保留/组播段拒绝。 */
export const isPublicIPv4 = (address: string): boolean => isIPv4(address) && isPublicModelDiscoveryAddress(address);
/** supervisor 当前公网 URL 的精确主机名；不是裸 https quick tunnel 地址则 null。 */
export function currentQuickTunnelHostname(url: string | null | undefined): string | null {
	if (typeof url !== "string" || !url) return null;
	try {
		const parsed = new URL(url);
		const bare = parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port && !parsed.search && !parsed.hash && (parsed.pathname === "/" || parsed.pathname === "");
		return bare && isQuickTunnelHost(parsed.hostname) ? parsed.hostname : null;
	} catch { return null; }
}
/** 合并的网络错误码：TimeoutError → TIMEOUT；只保留稳定 code，绝不保留 message。 */
export function safeErrorCode(error: unknown, fallback = "DOH_ERROR"): string {
	const err = error as { code?: unknown; name?: unknown; cause?: { code?: unknown } } | null | undefined;
	if (err?.name === "TimeoutError") return "TIMEOUT";
	for (const code of [err?.code, err?.cause?.code]) if (typeof code === "string" && /^[A-Z0-9_-]{2,64}$/.test(code)) return code;
	return fallback;
}
/** 解析 Cloudflare DoH JSON（type=A）：Status=0，仅 type=1 的公网 IPv4，去重。 */
export function parseDohARecords(payload: unknown): string[] {
	const body = payload as { Status?: unknown; Answer?: unknown } | null;
	if (!body || typeof body !== "object" || body.Status !== 0 || !Array.isArray(body.Answer)) return [];
	const records: string[] = [];
	for (const raw of body.Answer) {
		const answer = raw as { type?: unknown; data?: unknown } | null;
		const address = typeof answer?.data === "string" ? answer.data.trim() : "";
		if (answer?.type === 1 && isPublicIPv4(address) && !records.includes(address)) records.push(address);
	}
	return records;
}
export type DohLookupResult = { ok: true; records: string[] } | { ok: false; records: []; code: string };
/** 流式读取响应体，超过上限立即取消。 */
async function readBoundedBody(response: Response, maxBytes = MAX_DOH_BYTES): Promise<string | null> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Buffer[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) { await reader.cancel().catch(() => undefined); return null; }
		chunks.push(Buffer.from(value));
	}
	return Buffer.concat(chunks).toString("utf8");
}
/** 通过 Cloudflare 官方公开 DoH 查询 quick tunnel 主机名的公网 A 记录；仅接受 *.trycloudflare.com。 */
export async function queryCloudflareDohA(hostname: string, options: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<DohLookupResult> {
	if (!isQuickTunnelHost(hostname)) return { ok: false, records: [], code: "INVALID_HOST" };
	const url = `${CLOUDFLARE_DOH_URL}?name=${encodeURIComponent(hostname)}&type=A`;
	try {
		const response = await (options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(options.timeoutMs ?? DOH_TIMEOUT_MS), redirect: "error", headers: { accept: "application/dns-json" } });
		if (response.status !== 200) return { ok: false, records: [], code: `HTTP_${response.status}` };
		const body = await readBoundedBody(response);
		if (body === null) return { ok: false, records: [], code: "SIZE_LIMIT" };
		let payload: unknown;
		try { payload = JSON.parse(body); } catch { return { ok: false, records: [], code: "INVALID_JSON" }; }
		const records = parseDohARecords(payload);
		const status = (payload as { Status?: unknown } | null)?.Status;
		if (records.length > 0) return { ok: true, records };
		return { ok: false, records: [], code: typeof status === "number" && status !== 0 ? `DOH_STATUS_${status}` : "NO_RECORDS" };
	} catch (error) { return { ok: false, records: [], code: safeErrorCode(error) }; }
}
/** 回退前置条件：Actions 隧道测试环境 + supervisor 当前精确 quick tunnel 主机名。 */
export function shouldUseTunnelDnsFallback(hostname: string, currentHost: string | null, env: Record<string, string | undefined> = process.env): boolean {
	return env.GITHUB_ACTIONS === "true" && env.PIWEB_TEST_TUNNEL === "1" && currentHost !== null && hostname === currentHost && isQuickTunnelHost(hostname);
}
type LookupAddress = { address: string; family: number };
type LookupCallback = (error: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void;
type LookupOptions = { all?: unknown; family?: unknown } | undefined;
export type LookupFn = (hostname: string, options?: unknown, callback?: LookupCallback) => void;
export interface TunnelDnsFallbackOptions {
	env?: Record<string, string | undefined>;
	/** 本次测试由 supervisor 创建的当前精确 quick tunnel 主机名（无则 null） */
	currentHost: () => string | null;
	lookup?: LookupFn;
	queryDoh?: (hostname: string) => Promise<DohLookupResult>;
	log?: (message: string) => void;
}
function delegate(original: LookupFn, hostname: string, optionsArg: unknown, callbackArg: unknown): void {
	if (typeof optionsArg === "function") original(hostname, optionsArg as LookupCallback);
	else original(hostname, optionsArg, callbackArg as LookupCallback);
}
/** 构造带 DoH 回退的 dns.lookup 实现（纯工厂，便于单测注入）。 */
export function createTunnelDnsLookup(options: TunnelDnsFallbackOptions): LookupFn {
	const env = options.env ?? process.env;
	const original = (options.lookup ?? dns.lookup) as unknown as LookupFn;
	const queryDoh = options.queryDoh ?? ((hostname: string) => queryCloudflareDohA(hostname));
	const log = options.log ?? ((message: string) => console.log(message));
	return (hostname, optionsArg, callbackArg) => {
		const lookupOptions: LookupOptions = typeof optionsArg === "function" ? undefined : (optionsArg as LookupOptions);
		const family = lookupOptions?.family;
		// 非本测试主机、缺开关或显式 IPv6 查找：立刻原样委派给系统 lookup。
		if (family === 6 || family === "IPv6" || !shouldUseTunnelDnsFallback(hostname, options.currentHost(), env)) {
			delegate(original, hostname, optionsArg, callbackArg);
			return;
		}
		const callback = (typeof optionsArg === "function" ? optionsArg : callbackArg) as LookupCallback | undefined;
		if (typeof callback !== "function") return;
		const all = Boolean(lookupOptions?.all);
		const unchanged = () => options.currentHost() === hostname && isQuickTunnelHost(hostname);
		const onSystemResult: LookupCallback = (error, address, family) => {
			if (!error || !FALLBACK_CODES.has(String(error.code)) || !unchanged()) { callback(error, address, family); return; }
			void queryDoh(hostname).then((result) => {
				// 回退前后复核主机未变，避免把结果交给已经换掉的隧道目标。
				if (!unchanged()) { log("tunnel dns fallback: outcome=failed errorCode=HOST_CHANGED"); callback(error, address, family); return; }
				if (!result.ok || result.records.length === 0) { log(`tunnel dns fallback: outcome=failed errorCode=${result.ok ? "NO_RECORDS" : result.code}`); callback(error, address, family); return; }
				const entries: LookupAddress[] = result.records.map((record) => ({ address: record, family: 4 }));
				log(`tunnel dns fallback: outcome=resolved count=${entries.length}`);
				if (all) callback(null, entries);
				else callback(null, entries[0].address, 4);
			}, (queryError: unknown) => { log(`tunnel dns fallback: outcome=failed errorCode=${safeErrorCode(queryError)}`); callback(error, address, family); });
		};
		if (lookupOptions === undefined) original(hostname, onSystemResult);
		else original(hostname, lookupOptions, onSystemResult);
	};
}
/** 在当前 Vitest worker 安装回退；返回还原函数（afterAll 调用）。 */
export function installTunnelDnsFallback(options: TunnelDnsFallbackOptions): () => void {
	const original = dns.lookup;
	const patched = createTunnelDnsLookup({ ...options, lookup: original as unknown as LookupFn });
	dns.lookup = patched as unknown as typeof dns.lookup;
	return () => { if (dns.lookup === (patched as unknown as typeof dns.lookup)) dns.lookup = original; };
}
