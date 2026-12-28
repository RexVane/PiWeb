/**
 * 延迟 DNS 测试夹具：模拟 Quick Tunnel 注册后域名尚未发布（cloudflare/cloudflared#1835）。
 * 只生成 probeTunnel 的模拟结果与可控延迟，不解析域名、不提供备用解析器。
 */
import type { TunnelHealth } from "../../src/lib/remote/tunnel-health";

/** 与 tunnel-health.ts 的 unavailable 文案一致 */
export const DNS_UNAVAILABLE = "连接暂时不可达，正在自动重试。";

export const dnsUnpublished = (): TunnelHealth => ({ ready: false, error: DNS_UNAVAILABLE, dnsUnpublished: true });
export const tunnelReady = (): TunnelHealth => ({ ready: true, error: null });
export const tunnelFailed = (error: string): TunnelHealth => ({ ready: false, error });

/** 从 start 起 dnsDelayMs 内返回 DNS 未发布；之后由 after 决定（默认就绪）。 */
export function delayedDnsProbe(start: number, dnsDelayMs: number, after: () => TunnelHealth = tunnelReady) {
	return async (_url: string, signal: AbortSignal): Promise<TunnelHealth> => {
		if (signal.aborted) return dnsUnpublished();
		return Date.now() - start < dnsDelayMs ? dnsUnpublished() : after();
	};
}

/** 在途探测：手动放行，或随 AbortSignal 结束；用于验证断开时忽略迟到结果。 */
export function deferredProbe() {
	let release!: (health: TunnelHealth) => void;
	let calls = 0;
	const result = new Promise<TunnelHealth>((resolve) => { release = resolve; });
	const probe = (_url: string, signal: AbortSignal): Promise<TunnelHealth> => {
		calls += 1;
		if (signal.aborted) return Promise.resolve(dnsUnpublished());
		signal.addEventListener("abort", () => release(dnsUnpublished()), { once: true });
		return result;
	};
	return { probe, release: (health: TunnelHealth = dnsUnpublished()) => release(health), calls: () => calls };
}
