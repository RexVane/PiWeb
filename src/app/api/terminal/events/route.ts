import { getTerminalManager } from "@/lib/terminal-manager";
import type { TerminalBusEvent } from "@/lib/terminal-types";

export const dynamic = "force-dynamic";

const POLL_BATCH_MS = 50;
const POLL_HOLD_MS = 25_000;

export async function GET(req: Request) {
	const manager = getTerminalManager();
	const poll = new URL(req.url).searchParams.get("poll") === "1";
	const afterSeq = manager.parseLastEventId(req.headers.get("last-event-id"));

	const encoder = new TextEncoder();
	let closed = false;
	let unsubscribe: (() => void) | null = null;
	let ping: ReturnType<typeof setInterval> | null = null;
	let pollTimer: ReturnType<typeof setTimeout> | null = null;
	let batchTimer: ReturnType<typeof setTimeout> | null = null;

	const stop = () => {
		closed = true;
		if (ping) clearInterval(ping);
		if (pollTimer) clearTimeout(pollTimer);
		if (batchTimer) clearTimeout(batchTimer);
		unsubscribe?.();
		unsubscribe = null;
	};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const close = () => {
				if (closed) return;
				stop();
				try {
					controller.close();
				} catch {
					// Stream already closed.
				}
			};
			const write = (chunk: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					close();
					return;
				}
				const desired = controller.desiredSize;
				if (desired !== null && desired <= 0) close();
			};
			const sendEvent = (seq: number, event: TerminalBusEvent) => {
				write(`id: ${manager.epoch}.${seq}\ndata: ${JSON.stringify(event)}\n\n`);
				if (poll && !batchTimer) batchTimer = setTimeout(close, POLL_BATCH_MS);
			};

			if (poll) pollTimer = setTimeout(close, POLL_HOLD_MS);
			else {
				ping = setInterval(() => write(`event: ping\ndata: {"ts":${Date.now()}}\n\n`), 15_000);
				write(`retry: 2000\n\n`);
			}

			req.signal.addEventListener("abort", close, { once: true });

			const sub = manager.subscribe(sendEvent, afterSeq);
			unsubscribe = sub.unsubscribe;
			if (!sub.ok) {
				write(`event: resync\ndata: {"ts":${Date.now()}}\n\n`);
				if (poll && !batchTimer) batchTimer = setTimeout(close, POLL_BATCH_MS);
			}
		},
		cancel() {
			stop();
		},
	}, new ByteLengthQueuingStrategy({ highWaterMark: 4 * 1024 * 1024 }));

	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		},
	});
}
