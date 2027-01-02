import { NextResponse } from "next/server";
import { readSystemProxy } from "../../../../scripts/system-proxy.mjs";
import { automaticProxy, detectedProxies, publicProxy, testProxyConnection, type ProxyChoice, type ProxyTestCode, type ProxyTestResult } from "@/lib/proxy-status";
import { getStoredHttpProxyRaw } from "@/lib/pi-settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PROXY_TEST_CODES: readonly ProxyTestCode[] = ["no_proxy", "invalid", "unsupported", "timeout", "unreachable", "http", "failed"];

function automaticPayload() {
	const system = readSystemProxy();
	const automatic = automaticProxy(process.env, system);
	const detected = detectedProxies(process.env, system);
	return { automatic, payload: { ...publicProxy(automatic), detected } };
}

/** 回显脱敏后的密码字面量 `***`（含百分号编码形式）才需要回填服务端保存的真实凭据。 */
function hasRedactedPassword(raw: string): boolean {
	try {
		const password = new URL(raw.trim()).password;
		if (password === "***") return true;
		try { return decodeURIComponent(password) === "***"; } catch { return false; }
	} catch {
		return false;
	}
}

/**
 * 前端从 /api/pi-settings 拿到的 httpProxy 密码是 `***`；直接测试必然认证失败。
 * 仅当协议、主机、端口、用户名与已保存的原始代理完全一致时，才用服务端原值替换。
 */
function resolveProxyForTest(raw: string): string {
	if (!hasRedactedPassword(raw)) return raw;
	const stored = getStoredHttpProxyRaw();
	if (!stored) return raw;
	try {
		const requested = new URL(raw.trim());
		const saved = new URL(stored);
		if (
			requested.protocol === saved.protocol
			&& requested.hostname === saved.hostname
			&& requested.port === saved.port
			&& requested.username === saved.username
		) return stored;
	} catch { /* 非法 URL 原样交给 testProxyConnection 报 invalid */ }
	return raw;
}

/** 只放行已知安全字段，并再次对代理地址做 origin 脱敏，确保明文密码不进入响应。 */
function sanitizeTestResult(value: unknown): ProxyTestResult {
	const raw = (value && typeof value === "object" ? value : {}) as Partial<ProxyTestResult>;
	const result: Partial<ProxyTestResult> = {
		ok: raw.ok === true,
		latencyMs: typeof raw.latencyMs === "number" && Number.isFinite(raw.latencyMs) ? raw.latencyMs : 0,
	};
	if (typeof raw.code === "string" && (PROXY_TEST_CODES as readonly string[]).includes(raw.code)) result.code = raw.code as ProxyTestCode;
	if (typeof raw.status === "number" && Number.isFinite(raw.status)) result.status = raw.status;
	if (raw.proxy && typeof raw.proxy === "object") result.proxy = publicProxy(raw.proxy as ProxyChoice);
	return result as ProxyTestResult;
}

export async function GET() {
	const { payload } = automaticPayload();
	return NextResponse.json({ success: true, data: payload }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
	let body: unknown;
	try { body = await req.json(); } catch {
		return NextResponse.json({ success: false, error: "invalid" }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body) || !("proxy" in body) || typeof body.proxy !== "string" || body.proxy.length > 2048 || Object.keys(body).some((key) => key !== "proxy")) {
		return NextResponse.json({ success: false, error: "invalid" }, { status: 400 });
	}
	const { automatic, payload } = automaticPayload();
	const target = resolveProxyForTest(body.proxy);
	const test = sanitizeTestResult(await testProxyConnection(target, { automatic }));
	return NextResponse.json({ success: true, data: { automatic: payload, test } }, { headers: { "Cache-Control": "no-store" } });
}
