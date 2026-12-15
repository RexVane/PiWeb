import { buildSnapshot, getManaged, holdViewer, maxSessionSubscribers, parseLastEventId, sseEventId, subscribe, unsubscribe } from "@/lib/agent-manager";
import { BoundaryError, resolveSessionPath } from "@/lib/path-security";

export const dynamic = "force-dynamic";

/** 轮询模式：第一条事件写出后再等这么久把同一批凑齐，然后结束响应 */
const POLL_BATCH_MS = 50;
/** 轮询模式：一直没有事件就在这么久后空着结束，浏览器马上再来 */
const POLL_HOLD_MS = 25_000;
/** 轮询模式：两次请求之间仍算有人在看（扩展弹窗不被当成无人值守、会话不被回收） */
const POLL_VIEWER_GRACE_MS = 30_000;
/** SSE 慢客户端背压上限：单条连接排队未读字节超过该值就断开（默认 4MiB，env 可调）。 */
const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
function maxBufferedBytes(): number {
	const raw = Number(process.env.PIWEB_SSE_MAX_BUFFERED_BYTES);
	return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_BUFFERED_BYTES;
}

/**
 * SSE：先推完整快照，再推增量；心跳保活；断线由浏览器 EventSource 自动重连（带 Last-Event-ID）。
 * `?poll=1` 是给 Cloudflare 快速隧道用的长轮询（隧道不支持 SSE，见 lib/chat/event-stream）：
 * 同样的帧格式，但发完一批就结束响应，由浏览器带着 Last-Event-ID 再来取下一批。
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const poll = new URL(req.url).searchParams.get("poll") === "1";
	let sessionPath: string;
	try {
		// allowPending：Hero 发首条消息时订阅先于 JSONL 落盘；此时拒绝会让
		// EventSource 收到 400 并永久放弃重连，实时视图永远拿不到快照。
		sessionPath = await resolveSessionPath(id, { allowPending: true });
	} catch (error) {
		return new Response(error instanceof BoundaryError ? error.message : "invalid session", { status: 400 });
	}
	let m: ReturnType<typeof getManaged>;
	try {
		m = getManaged(sessionPath);
	} catch (error) {
		// 待落盘的会话在服务重启后就不存在了：给明确的 404，而不是未捕获异常的 500
		return new Response(error instanceof BoundaryError ? error.message : "session unavailable", { status: error instanceof BoundaryError ? 404 : 500 });
	}
	// id 带着这份会话的 epoch：服务重启或会话被回收重开后，旧的 Last-Event-ID 不会被误续到新一轮事件上
	const lastEventId = parseLastEventId(m, req.headers.get("last-event-id"));

	const encoder = new TextEncoder();
	let closed = false;
	let subscriber: ((seq: number, json: string) => void) | null = null;
	let ping: ReturnType<typeof setInterval> | null = null;
	let pollTimer: ReturnType<typeof setTimeout> | null = null;
	let batchTimer: ReturnType<typeof setTimeout> | null = null;
	/** 这条连接的队列上限（按字节）：慢客户端积压超过它就断开。 */
	const bufferedLimit = maxBufferedBytes();

	const stop = () => {
		closed = true;
		if (ping) clearInterval(ping);
		if (pollTimer) clearTimeout(pollTimer);
		if (batchTimer) clearTimeout(batchTimer);
		if (subscriber) unsubscribe(m, subscriber);
		if (poll) holdViewer(m, POLL_VIEWER_GRACE_MS);
	};

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const write = (chunk: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					// 流已经被对端关掉 / 出错：收尾退订，别让异常顺着 publish 抛回会话
					close();
					return;
				}
				// L7 背压：队列按字节计量，desiredSize <= 0 表示慢客户端未读积压已达到上限。
				// 继续 enqueue 只会把内存撑大，这里主动断开；浏览器按 Last-Event-ID 重连续放。
				const desired = controller.desiredSize;
				if (desired !== null && desired <= 0) {
					console.warn(`[piweb] SSE 客户端积压超过 ${bufferedLimit} 字节，已断开慢连接`);
					close();
				}
			};
			const close = () => {
				if (closed) return;
				stop();
				try {
					controller.close();
				} catch {
					/* already closed */
				}
			};
			subscriber = (seq: number, json: string) => {
				write(`id: ${sseEventId(m, seq)}\ndata: ${json}\n\n`);
				if (json.startsWith('{"type":"status",') && json.includes('"state":"disposed"')) close();
				else if (!closed && poll && !batchTimer) batchTimer = setTimeout(close, POLL_BATCH_MS);
			};
			const send = subscriber;

			if (req.signal.aborted) {
				close();
				return;
			}
			req.signal.addEventListener("abort", close, { once: true });

			if (poll) pollTimer = setTimeout(close, POLL_HOLD_MS);
			else {
				ping = setInterval(() => write(`event: ping\ndata: {"ts":${Date.now()}}\n\n`), 15_000);
				ping.unref?.();
				write(`retry: 2000\n\n`);
			}

			// 自动重连优先从环形缓冲续放；缓冲断档时才回退到完整快照。
			if (lastEventId !== undefined && subscribe(m, send, lastEventId)) return;
			try {
				const snap = await buildSnapshot(m);
				if (closed) return;
				send(snap.seq, JSON.stringify({ type: "snapshot", snapshot: snap, ts: Date.now() }));
				// send 里可能已经关了流：这时再订阅就是一个永远不退订的死订阅者，会话也永远回收不掉
				if (closed) return;
				if (!subscribe(m, send, snap.seq)) {
					const limit = maxSessionSubscribers();
					if (limit !== null && m.subscribers.size >= limit) {
						// 订阅者已达配置上限：已送出最新快照，主动结束连接并停掉心跳，
						// 避免新增页面静默挂着心跳却收不到增量事件；客户端会按 retry 间隔重连刷新并等待空位。
						close();
						return;
					}
					const latest = await buildSnapshot(m);
					if (closed) return;
					send(latest.seq, JSON.stringify({ type: "snapshot", snapshot: latest, ts: Date.now() }));
					if (closed) return;
					if (!subscribe(m, send, latest.seq)) close();
				}
			} catch (error) {
				// 快照建不出来：定时器、订阅都要收掉，流也要关；浏览器按断线重连
				console.warn("[piweb] Session snapshot failed", error instanceof Error ? error.message : String(error));
				close();
			}
		},
		cancel() {
			if (!closed) stop();
		},
	}, {
		// 队列按字节计量：desiredSize 直接反映这条连接还有多少未读积压额度（L7）。
		highWaterMark: bufferedLimit,
		size: (chunk: Uint8Array) => chunk.byteLength,
	});

	return new Response(stream, {
		headers: {
			// 轮询的响应不标成 SSE：隧道对 text/event-stream 另有处理，普通文本响应结束时一定整份送达
			"Content-Type": poll ? "text/plain; charset=utf-8" : "text/event-stream; charset=utf-8",
			// no-transform 让中间代理（Cloudflare 隧道边缘）不再压缩：SSE 必须带（压缩会把流攒住）；
			// 轮询的响应很快就结束，放开让隧道压（实测快照 41 KB → 8.5 KB，流式批次约少九成）。
			// Next 自己不压缩路由处理器的响应，所以本机、局域网不受影响
			"Cache-Control": poll ? "no-cache" : "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		},
	});
}
