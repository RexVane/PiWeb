/**
 * Interactive PTY shell host for the right drawer.
 *
 * Uses optional `node-pty` for a real PTY plus a server-side `@xterm/headless` +
 * `@xterm/addon-serialize` mirror so re-mounting tabs or reconnecting clients
 * recover exact rendered screens without raw byte replay gaps.
 */
import { accessSync, chmodSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { release as osRelease } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import type { SerializeAddon as SerializeAddonType } from "@xterm/addon-serialize";
import type { Terminal as HeadlessTerminalType } from "@xterm/headless";
import { registerShutdownHook } from "@/lib/graceful-shutdown";
import { redactSecrets } from "@/lib/secret-redaction";
import { checkLocalUrlReachable, decodeTerminalChunk, detectLocalUrls, detectWaitingForInput, isPasswordPrompt, stripAnsi } from "@/lib/terminal-url-detector";
import type {
	TerminalBusEvent,
	TerminalCleanupFailure,
	TerminalDetectedUrl,
	TerminalEnvironment,
	TerminalInfo,
	TerminalLauncher,
	TerminalLifecycle,
	TerminalShell,
	TerminalSnapshot,
	TerminalSupport,
	TerminalWindowsPty,
} from "@/lib/terminal-types";

export const MAX_TERMINALS = 8;
export const MAX_COLS = 500;
export const MAX_ROWS = 200;
export const MAX_INPUT_BYTES = 64 * 1024;
export const MAX_INPUT_BYTES_PER_SECOND = 1024 * 1024;
export const SCROLLBACK_ROWS = 1000;
export const IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
export const ATTACHMENT_TIMEOUT_MS = 90 * 1000;
export const CLEANUP_RETRY_MS = 60 * 1000;
export const FLUSH_MS = 16;
export const TITLE_LIMIT = 120;
const EVENT_BUFFER_CAP = 512;
const EVENT_BUFFER_MAX_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_CHARS = 512 * 1024;
const MAX_QUEUED_OUTPUT_BYTES = 2 * 1024 * 1024;
const CLOSED_ID_CAP = 1000;
const OUTPUT_TAIL_CHARS = 8192;
const USER_INPUT_GRACE_MS = 5000;
const URL_RECHECK_MS = 400;

export class TerminalError extends Error {
	readonly status: number;
	readonly errorCode: string;

	constructor(status: number, message: string, errorCode = "VALIDATION_ERROR") {
		super(message);
		this.name = "TerminalError";
		this.status = status;
		this.errorCode = errorCode;
	}
}

export interface PtyDisposable {
	dispose(): void;
}

export interface PtyProcess {
	readonly pid: number;
	readonly cols: number;
	readonly rows: number;
	readonly process?: string;
	onData(listener: (data: string) => void): PtyDisposable;
	onExit(listener: (event: { exitCode: number; signal?: number }) => void): PtyDisposable;
	write(data: string): void;
	resize(cols: number, rows: number): void;
	kill(signal?: string): void;
}

export interface PtyModule {
	spawn(
		file: string,
		args: string[],
		options: {
			name: string;
			cols: number;
			rows: number;
			cwd: string;
			env: Record<string, string>;
		},
	): PtyProcess;
}

export interface CreateTerminalInput {
	id?: string;
	sessionPath: string;
	cwd: string;
	cols: number;
	rows: number;
	shellPath?: string;
	title?: string;
	launchedBy?: TerminalLauncher;
	initialCommand?: string;
}

interface TerminalWaitOptions {
	quietMs?: number;
	timeoutMs?: number;
	signal?: AbortSignal;
	lines?: number;
}

type TerminalWaitReason = "quiet" | "exited" | "waiting_input" | "timeout" | "aborted";

interface ScreenHandle {
	screen: HeadlessTerminalType;
	serialize: SerializeAddonType;
}

export interface TerminalManagerDeps {
	loadModule?: () => PtyModule | null;
	createScreen?: (cols: number, rows: number) => ScreenHandle;
	shells?: () => TerminalShell[];
	idleTimeoutMs?: number;
	reapIntervalMs?: number;
	now?: () => number;
	checkLocalUrlReachable?: typeof checkLocalUrlReachable;
}

interface TerminalRecord {
	readonly id: string;
	readonly sessionPath: string;
	readonly proc: PtyProcess;
	readonly shell: TerminalShell;
	readonly cwd: string;
	readonly windowsPty?: TerminalWindowsPty;
	readonly screen: HeadlessTerminalType;
	readonly serialize: SerializeAddonType;
	readonly attachments: Map<string, number>;
	readonly disposers: PtyDisposable[];
	exitDisposer?: PtyDisposable;
	title: string;
	readonly launchedBy: TerminalLauncher;
	urls: TerminalDetectedUrl[];
	lastCommand?: string;
	waitingForInput: boolean;
	plainTail: string;
	ansiCarry: string;
	pruneTimer?: ReturnType<typeof setTimeout>;
	lastUserInputAt?: number;
	lastIoAt: number;
	cols: number;
	rows: number;
	state: TerminalLifecycle;
	exitCode: number | null;
	error: string | undefined;
	controllerId: string | undefined;
	sequence: number;
	pending: string;
	flush: ReturnType<typeof setTimeout> | null;
	outputChain: Promise<void>;
	queuedOutputBytes: number;
	inputWindowStartedAt: number;
	inputWindowBytes: number;
	readonly startedAt: number;
	lastActivity: number;
	closed: boolean;
	exited: boolean;
}

interface CleanupFailure {
	record: TerminalRecord;
	id: string;
	sessionPath: string;
	message: string;
	timer: ReturnType<typeof setTimeout> | null;
}

export type TerminalSubscriber = (seq: number, event: TerminalBusEvent) => void;

export class TerminalManager {
	private readonly deps: TerminalManagerDeps;
	private readonly terminals = new Map<string, TerminalRecord>();
	private readonly closedIds = new Set<string>();
	private readonly reserved = new Set<string>();
	private readonly failures = new Map<string, CleanupFailure>();
	private readonly subscribers = new Map<TerminalSubscriber, string | undefined>();
	private readonly eventBuffer: Array<{ seq: number; bytes: number; event: TerminalBusEvent }> = [];
	private eventBufferBytes = 0;
	private readonly reaper: ReturnType<typeof setInterval> | null;
	private readonly idleTimeoutMs: number;
	readonly epoch = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
	private busSeq = 0;

	get currentSeq(): number {
		return this.busSeq;
	}
	private module: PtyModule | null | undefined = undefined;
	private failure: string | null = null;

	constructor(deps: TerminalManagerDeps = {}) {
		this.deps = deps;
		this.idleTimeoutMs = deps.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
		const interval = deps.reapIntervalMs ?? 30_000;
		this.reaper = interval > 0 ? setInterval(() => this.reap(), interval) : null;
		this.reaper?.unref?.();
	}

	support(): TerminalSupport {
		if (this.load() === null) {
			return { available: false, reason: this.failure ?? "node-pty unavailable" };
		}
		return { available: true };
	}

	shells(): TerminalShell[] {
		return this.deps.shells ? this.deps.shells() : discoverShells();
	}

	environment(cwd = ""): TerminalEnvironment {
		return {
			cwd,
			maxCols: MAX_COLS,
			maxRows: MAX_ROWS,
			maxInputBytes: MAX_INPUT_BYTES,
			scrollback: SCROLLBACK_ROWS,
		};
	}

	list(sessionPath?: string): TerminalInfo[] {
		const all = [...this.terminals.values()];
		const wanted = sessionPath === undefined ? all : all.filter((record) => record.sessionPath === sessionPath);
		return wanted.map(infoOf);
	}

	subscribe(listener: TerminalSubscriber, afterSeq?: number, sessionPath?: string): { ok: boolean; unsubscribe: () => void } {
		let replayed = afterSeq === undefined;
		if (afterSeq !== undefined) {
			if (afterSeq >= this.busSeq) {
				replayed = true;
			} else if (this.eventBuffer.length > 0 && afterSeq >= this.eventBuffer[0]!.seq - 1) {
				for (const item of this.eventBuffer) {
					if (item.seq > afterSeq && (sessionPath === undefined || item.event.sessionPath === sessionPath)) listener(item.seq, item.event);
				}
				replayed = true;
			}
		}
		this.subscribers.set(listener, sessionPath);
		return {
			ok: replayed,
			unsubscribe: () => {
				this.subscribers.delete(listener);
			},
		};
	}

	assertScope(id: string, sessionPath: string): void {
		const record = this.terminals.get(id) ?? this.failures.get(id);
		if (record && record.sessionPath !== sessionPath) {
			throw new TerminalError(403, "终端不属于当前会话或工作区", "FORBIDDEN");
		}
	}

	parseLastEventId(header: string | null): number | undefined {
		if (!header) return undefined;
		const dot = header.indexOf(".");
		if (dot <= 0) return undefined;
		const epoch = header.slice(0, dot);
		const seq = Number(header.slice(dot + 1));
		if (epoch !== this.epoch || !Number.isSafeInteger(seq) || seq < 0) return undefined;
		return seq;
	}

	create(input: CreateTerminalInput): TerminalInfo {
		const pty = this.load();
		if (pty === null) {
			throw new TerminalError(503, `终端不可用：${this.failure ?? "node-pty 未安装"}`, "TERMINAL_UNAVAILABLE");
		}
		const id = input.id ?? mintId();
		if (!/^[A-Za-z0-9._:-]{1,80}$/.test(id)) {
			throw new TerminalError(400, `终端 id 不合法：${id}`, "VALIDATION_ERROR");
		}
		const existing = this.terminals.get(id);
		if (existing !== undefined) {
			if (existing.sessionPath === input.sessionPath) return infoOf(existing);
			throw new TerminalError(409, `终端 id 已被其他会话占用：${id}`, "CONFLICT");
		}
		if (this.closedIds.has(id)) throw new TerminalError(409, `终端已关闭，不能复用 id：${id}`, "CONFLICT");
		if (this.reserved.has(id)) throw new TerminalError(409, `终端正在创建：${id}`, "CONFLICT");
		if (this.terminals.size + this.reserved.size >= MAX_TERMINALS) {
			throw new TerminalError(409, `终端数量已达上限（${String(MAX_TERMINALS)}），请先关闭一个`, "CONFLICT");
		}

		const shell = this.pickShell(input.shellPath);
		const cols = clampDimension(input.cols, MAX_COLS, 80);
		const rows = clampDimension(input.rows, MAX_ROWS, 24);

		this.reserved.add(id);
		let handle: ReturnType<typeof createScreen> | null = null;
		let proc: PtyProcess | null = null;
		const disposers: Array<{ dispose(): void }> = [];
		let exited = false;
		let registered = false;
		try {
			const windowsPty = detectWindowsPty();
			handle = (this.deps.createScreen ?? createScreen)(cols, rows, windowsPty);

			try {
				proc = pty.spawn(shell.path, shell.args, {
					name: "xterm-256color",
					cols,
					rows,
					cwd: input.cwd,
					env: buildShellEnv(shell.path),
				});
			} catch (err) {
				const reason = err instanceof Error ? err.message : String(err);
				throw new TerminalError(503, `终端无法启动：${reason}`, "TERMINAL_SPAWN_FAILED");
			}

			const now = this.now();
			const record: TerminalRecord = {
				id,
				sessionPath: input.sessionPath,
				proc,
				shell,
				cwd: input.cwd,
				...(windowsPty ? { windowsPty } : {}),
				screen: handle.screen,
				serialize: handle.serialize,
				attachments: new Map(),
				disposers,
				title: input.title?.trim().slice(0, TITLE_LIMIT) || shell.name,
				launchedBy: input.launchedBy ?? { kind: "user" },
				urls: [],
				waitingForInput: false,
				plainTail: "",
				ansiCarry: "",
				lastIoAt: now,
				cols,
				rows,
				state: "running",
				exitCode: null,
				error: undefined,
				controllerId: undefined,
				sequence: 0,
				pending: "",
				flush: null,
				outputChain: Promise.resolve(),
				queuedOutputBytes: 0,
				inputWindowStartedAt: now,
				inputWindowBytes: 0,
				startedAt: now,
				lastActivity: now,
				closed: false,
				exited: false,
			};

			record.disposers.push(
				proc.onData((data) => {
					if (record.closed) return;
					this.touch(record);
					record.lastIoAt = record.lastActivity;
					record.pending += data;
					if (record.pending.length > MAX_PENDING_CHARS) {
						record.pending = record.pending.slice(-MAX_PENDING_CHARS);
					}
					if (record.flush === null) {
						record.flush = setTimeout(() => {
							record.flush = null;
							void this.flushOutput(record);
						}, FLUSH_MS);
						record.flush.unref?.();
					}
				}),
			);

			record.exitDisposer = proc.onExit(({ exitCode }) => {
				exited = true;
				record.exited = true;
				try {
					record.exitDisposer?.dispose();
				} catch {
					// Already disposed.
				}
				record.exitDisposer = undefined;
				if (record.closed) return;
				if (record.flush !== null) {
					clearTimeout(record.flush);
					record.flush = null;
				}
				record.state = "exited";
				record.exitCode = exitCode;
				record.waitingForInput = false;
				record.plainTail = "";
				record.ansiCarry = "";
				record.urls = [];
				clearTimeout(record.pruneTimer);
				record.controllerId = undefined;
				record.attachments.clear();
				void (async () => {
					await this.flushOutput(record);
					await record.outputChain;
					this.publishState(record);
				})();
			});

			if (input.initialCommand?.trim()) {
				try {
					this.writeInput(record, withTerminalEnter(input.initialCommand), "command");
				} catch (error) {
					// Startup cleanup can trigger a late PTY exit for a tab that never opened.
					record.closed = true;
					if (record.flush !== null) clearTimeout(record.flush);
					throw error;
				}
			}
			this.terminals.set(id, record);
			registered = true;
			this.publishState(record);
			return infoOf(record);
		} finally {
			if (!registered) {
				for (const disposer of disposers) {
					try {
						disposer.dispose();
					} catch {
						// Ignore listener cleanup errors during failed startup.
					}
				}
				if (proc !== null && !exited) {
					try {
						terminatePtyHandle(proc, () => exited);
					} catch {
						// Best-effort cleanup of partially initialized PTY process.
					}
				}
				if (handle !== null) {
					try {
						handle.screen.dispose();
					} catch {
						// Screen already disposed.
					}
				}
			}
			this.reserved.delete(id);
		}
	}

	async attach(id: string, attachmentId: string): Promise<TerminalSnapshot> {
		const record = this.require(id);
		requireAttachmentId(attachmentId);
		record.attachments.set(attachmentId, this.now());
		record.controllerId = attachmentId;
		this.touch(record);
		await this.flushPending(record);
		const snapshot: TerminalSnapshot = {
			info: infoOf(record),
			screen: record.serialize.serialize(),
			sequence: record.sequence,
		};
		this.publishState(record);
		return snapshot;
	}

	detach(id: string, attachmentId: string): void {
		const record = this.terminals.get(id);
		if (record === undefined) return;
		if (record.attachments.delete(attachmentId) && record.controllerId === attachmentId) {
			record.controllerId = undefined;
			this.publishState(record);
		}
	}

	async snapshot(id: string): Promise<TerminalSnapshot> {
		const record = this.require(id);
		await this.flushPending(record);
		return { info: infoOf(record), screen: record.serialize.serialize(), sequence: record.sequence };
	}

	async readPlainOutput(id: string, maxLines = 200): Promise<{ info: TerminalInfo; output: string }> {
		const { info, screen } = await this.snapshot(id);
		return { info, output: plainOutput(screen, maxLines) };
	}

	async waitForTerminal(id: string, options: TerminalWaitOptions = {}): Promise<{ reason: TerminalWaitReason; info: TerminalInfo; output: string }> {
		const record = this.require(id);
		const { quietMs = 3000, timeoutMs = 20_000, signal, lines = 200 } = options;
		void this.flushPending(record);
		const reason = await new Promise<TerminalWaitReason>((resolve) => {
			let quietTimer: ReturnType<typeof setTimeout>;
			let flushing = false;
			let settled = false;
			const { unsubscribe } = this.subscribe((_seq, event) => {
				if (event.terminalId === id && event.type !== "terminal_output") check();
			}, undefined, record.sessionPath);
			const finish = (result: TerminalWaitReason) => {
				settled = true;
				clearTimeout(timeout);
				clearTimeout(quietTimer);
				unsubscribe();
				signal?.removeEventListener("abort", check);
				resolve(result);
			};
			const timeout = setTimeout(() => finish("timeout"), timeoutMs);
			const check = () => {
				if (settled) return;
				if (signal?.aborted) return finish("aborted");
				if (record.closed) return finish("exited");
				if (flushing) return;
				clearTimeout(quietTimer);
				// Heartbeats and resizes do not count as output.
				const remaining = record.lastIoAt + quietMs - this.now();
				if (!record.exited && !record.waitingForInput && remaining > 0) {
					quietTimer = setTimeout(check, remaining);
					return;
				}
				// Keep the deadline and abort listener active while the mirror drains.
				flushing = true;
				void this.flushPending(record).then(() => {
					flushing = false;
					if (settled) return;
					if (record.closed || record.exited) return finish("exited");
					if (record.waitingForInput) return finish("waiting_input");
					if (record.lastIoAt + quietMs <= this.now()) return finish("quiet");
					check();
				});
			};
			signal?.addEventListener("abort", check, { once: true });
			check();
		});
		if (record.closed) return { reason: "exited", info: { ...infoOf(record), state: "exited" }, output: "" };
		return { reason, info: infoOf(record), output: plainOutput(record.serialize.serialize(), lines) };
	}

	write(id: string, attachmentId: string, data: string): void {
		const record = this.require(id);
		if (record.state !== "running") return;
		if (record.controllerId !== attachmentId) {
			throw new TerminalError(409, "终端正由另一个标签或窗口控制，请先接管输入", "CONFLICT");
		}
		this.writeInput(record, data, "user");
	}

	writeFromAgent(id: string, data: string, options?: { command?: boolean }): { ok: true } | { ok: false; reason: "user_active" | "not_running" } {
		const record = this.terminals.get(id);
		if (!record || record.state !== "running") return { ok: false, reason: "not_running" };
		if (record.controllerId && record.lastUserInputAt !== undefined && this.now() - record.lastUserInputAt < USER_INPUT_GRACE_MS) {
			return { ok: false, reason: "user_active" };
		}
		if (options?.command) this.writeInput(record, withTerminalEnter(data), "command");
		else this.writeInput(record, data, "agent");
		return { ok: true };
	}

	interrupt(id: string): TerminalInfo {
		const record = this.require(id);
		if (record.state !== "running") return infoOf(record);
		void this.flushPending(record);
		record.proc.write("\x03");
		this.touch(record);
		record.lastIoAt = record.lastActivity;
		record.waitingForInput = false;
		record.plainTail = "";
		record.ansiCarry = "";
		this.scheduleUrlCheck(record);
		this.publishState(record);
		return infoOf(record);
	}

	private writeInput(record: TerminalRecord, data: string, source: "user" | "agent" | "command"): void {
		const bytes = Buffer.byteLength(data, "utf8");
		if (bytes > MAX_INPUT_BYTES) {
			throw new TerminalError(413, `单次输入超过上限（${String(MAX_INPUT_BYTES)} 字节）`, "PAYLOAD_TOO_LARGE");
		}
		const now = this.now();
		if (now - record.inputWindowStartedAt >= 1000) {
			record.inputWindowStartedAt = now;
			record.inputWindowBytes = 0;
		}
		if (record.inputWindowBytes + bytes > MAX_INPUT_BYTES_PER_SECOND) {
			throw new TerminalError(429, "终端输入过快，请稍后重试", "RATE_LIMITED");
		}
		const submitted = /[\r\n\x03]/.test(data);
		if (submitted || source !== "user") void this.flushPending(record);
		if (source !== "user" && record.waitingForInput && isPasswordPrompt(record.plainTail)) {
			throw new TerminalError(409, "请由用户在终端中直接输入凭据。", "CONFLICT");
		}
		record.proc.write(data);
		record.inputWindowBytes += bytes;
		record.lastActivity = now;
		record.lastIoAt = now;
		if (source === "user" && data) record.lastUserInputAt = now;
		if (source === "command") record.lastCommand = commandSummary(data);
		const clearPrompt = submitted && record.waitingForInput;
		if (submitted) {
			record.plainTail = "";
			record.ansiCarry = "";
			record.waitingForInput = false;
		}
		if (data === "\x03") this.scheduleUrlCheck(record);
		if (source === "command" || clearPrompt) this.publishState(record);
	}

	resize(id: string, attachmentId: string, cols: number, rows: number): void {
		const record = this.require(id);
		if (record.state !== "running") return;
		if (record.controllerId !== attachmentId) {
			throw new TerminalError(409, "终端正由另一个标签或窗口控制，请先接管输入", "CONFLICT");
		}
		const nextCols = clampDimension(cols, MAX_COLS, record.cols);
		const nextRows = clampDimension(rows, MAX_ROWS, record.rows);
		if (nextCols === record.cols && nextRows === record.rows) return;
		record.cols = nextCols;
		record.rows = nextRows;
		this.touch(record);
		// Flush pre-resize PTY output and resize the headless mirror in outputChain order before
		// post-resize ConPTY frames flush, while resizing the PTY synchronously for follow-up reads.
		void this.flushPending(record);
		record.outputChain = record.outputChain.then(() => {
			if (record.closed) return;
			try {
				record.screen.resize(nextCols, nextRows);
			} catch {
				// Screen already disposed.
			}
		});
		try {
			record.proc.resize(nextCols, nextRows);
		} catch {
			// Process may have just exited.
		}
		this.publishState(record);
	}

	rename(id: string, title: string): TerminalInfo {
		const record = this.require(id);
		const next = title.trim().slice(0, TITLE_LIMIT);
		if (next.length === 0 || next === record.title) return infoOf(record);
		record.title = next;
		this.touch(record);
		this.publishState(record);
		return infoOf(record);
	}

	heartbeat(id: string, attachmentId: string): void {
		const record = this.terminals.get(id);
		if (record === undefined) return;
		if (record.attachments.has(attachmentId)) {
			record.attachments.set(attachmentId, this.now());
			this.touch(record);
		}
	}

	close(id: string, options?: { immediate?: boolean }): boolean {
		const record = this.terminals.get(id);
		if (record === undefined) return false;
		this.terminals.delete(id);
		if (this.closedIds.size >= CLOSED_ID_CAP) {
			const oldest = this.closedIds.values().next().value;
			if (oldest !== undefined) this.closedIds.delete(oldest);
		}
		this.closedIds.add(id);
		record.closed = true;
		record.pending = "";
		record.urls = [];
		record.waitingForInput = false;
		record.controllerId = undefined;
		record.attachments.clear();
		clearTimeout(record.pruneTimer);
		if (record.flush !== null) {
			clearTimeout(record.flush);
			record.flush = null;
		}
		// 回收已关终端占用的大块输出缓存，避免环形缓冲滞留已结束终端的高水位内存。
		for (let i = this.eventBuffer.length - 1; i >= 0; i -= 1) {
			const entry = this.eventBuffer[i]!;
			if (entry.event.type === "terminal_output" && entry.event.terminalId === id) {
				this.eventBufferBytes = Math.max(0, this.eventBufferBytes - entry.bytes);
				this.eventBuffer.splice(i, 1);
			}
		}
		this.emit({
			type: "terminal_closed",
			terminalId: id,
			sessionPath: record.sessionPath,
		});
		if (options?.immediate) this.disposeRecordNow(record);
		else this.disposeLater(record);
		return true;
	}

	closeForSession(sessionPath: string): void {
		if (!sessionPath) return;
		for (const record of [...this.terminals.values()]) {
			if (record.sessionPath === sessionPath) this.close(record.id);
		}
	}

	cleanupFailures(): TerminalCleanupFailure[] {
		return [...this.failures.values()].map(({ id, sessionPath, message }) => ({
			id,
			sessionPath,
			message,
		}));
	}

	retryCleanup(id: string): boolean {
		const failure = this.failures.get(id);
		if (failure === undefined) return false;
		if (failure.timer !== null) {
			clearTimeout(failure.timer);
			failure.timer = null;
		}
		this.attemptCleanup(failure);
		return true;
	}

	stop(): void {
		if (this.reaper !== null) clearInterval(this.reaper);
		for (const failure of this.failures.values()) {
			if (failure.timer !== null) clearTimeout(failure.timer);
		}
		for (const id of [...this.terminals.keys()]) this.close(id, { immediate: true });
	}

	reap(now = this.now()): void {
		for (const record of [...this.terminals.values()]) {
			let changed = false;
			for (const [attachmentId, seen] of [...record.attachments]) {
				if (now - seen > ATTACHMENT_TIMEOUT_MS) {
					record.attachments.delete(attachmentId);
					changed = true;
					if (record.controllerId === attachmentId) record.controllerId = undefined;
				}
			}
			if (record.attachments.size === 0 && now - record.lastActivity >= this.idleTimeoutMs) {
				this.close(record.id);
				continue;
			}
			if (changed) this.publishState(record);
		}
	}

	private require(id: string): TerminalRecord {
		const record = this.terminals.get(id);
		if (record === undefined) throw new TerminalError(404, `终端不存在：${id}`, "NOT_FOUND");
		return record;
	}

	private pickShell(shellPath: string | undefined): TerminalShell {
		const available = this.shells();
		if (available.length === 0) throw new TerminalError(503, "当前主机没有可用的交互式 shell", "TERMINAL_UNAVAILABLE");
		if (!shellPath) return available[0]!;
		const found = available.find((shell) => shell.path === shellPath);
		if (!found) throw new TerminalError(400, `不是可用的 shell：${shellPath}`, "VALIDATION_ERROR");
		return found;
	}

	private touch(record: TerminalRecord): void {
		record.lastActivity = this.now();
	}

	private now(): number {
		return this.deps.now?.() ?? Date.now();
	}

	private flushPending(record: TerminalRecord): Promise<void> {
		if (record.flush !== null) {
			clearTimeout(record.flush);
			record.flush = null;
		}
		return this.flushOutput(record);
	}

	private flushOutput(record: TerminalRecord): Promise<void> {
		if (record.pending.length === 0) return record.outputChain;
		const bytes = Buffer.byteLength(record.pending, "utf8");
		if (record.queuedOutputBytes > 0 && record.queuedOutputBytes + bytes > MAX_QUEUED_OUTPUT_BYTES) {
			return record.outputChain.then(() => this.flushOutput(record));
		}
		const data = record.pending;
		record.pending = "";
		record.queuedOutputBytes += bytes;
		record.outputChain = record.outputChain.then(async () => {
			if (record.closed) return;
			await writeScreen(record.screen, data);
			record.sequence += 1;
			this.emit({
				type: "terminal_output",
				terminalId: record.id,
				sessionPath: record.sessionPath,
				sequence: record.sequence,
				data,
			});
		}).finally(() => { record.queuedOutputBytes = Math.max(0, record.queuedOutputBytes - bytes); });
		// Observe the frame synchronously so a following input or Ctrl+C cannot
		// race the headless mirror's asynchronous write callback.
		if (record.state === "running" && !record.closed) this.detectOutput(record, data);
		return record.outputChain;
	}

	private detectOutput(record: TerminalRecord, data: string): void {
		const { plain, carry } = decodeTerminalChunk(record.ansiCarry + data);
		record.ansiCarry = carry;
		if (!plain) return;
		record.plainTail = (record.plainTail + plain).slice(-OUTPUT_TAIL_CHARS);
		const boundary = Math.max(0, record.plainTail.length - plain.length);
		const urls = detectLocalUrls(record.plainTail, this.now(), record.urls, boundary);
		const waiting = detectWaitingForInput(record.plainTail);
		if (waiting === record.waitingForInput && urls.length === record.urls.length && urls.every((url, i) => url === record.urls[i])) return;
		record.urls = urls;
		record.waitingForInput = waiting;
		this.publishState(record);
	}

	private scheduleUrlCheck(record: TerminalRecord): void {
		clearTimeout(record.pruneTimer);
		if (!record.urls.length) return;
		const candidates = record.urls;
		const check = this.deps.checkLocalUrlReachable ?? checkLocalUrlReachable;
		record.pruneTimer = setTimeout(async () => {
			const reachable = await Promise.all(candidates.map(({ url }) => check(url).catch(() => false)));
			if (record.closed || record.exited) return;
			// Match by identity so a restarted server at the same URL survives an old check.
			const dead = candidates.filter((_, i) => !reachable[i]);
			const urls = record.urls.filter((item) => !dead.includes(item));
			if (urls.length !== record.urls.length) {
				record.urls = urls;
				this.publishState(record);
			}
		}, URL_RECHECK_MS);
		record.pruneTimer.unref?.();
	}

	private publishState(record: TerminalRecord): void {
		if (record.closed || this.terminals.get(record.id) !== record) return;
		this.emit({
			type: "terminal_state",
			terminalId: record.id,
			sessionPath: record.sessionPath,
			info: infoOf(record),
		});
	}

	private emit(event: TerminalBusEvent): void {
		const seq = ++this.busSeq;
		const stamped = { ...event, busSeq: seq };
		const bytes = event.type === "terminal_output" ? Buffer.byteLength(event.data, "utf8") : 256;
		this.eventBuffer.push({ seq, bytes, event: stamped });
		this.eventBufferBytes += bytes;
		while (
			this.eventBuffer.length > EVENT_BUFFER_CAP
			|| (this.eventBuffer.length > 1 && this.eventBufferBytes > EVENT_BUFFER_MAX_BYTES)
		) {
			const dropped = this.eventBuffer.shift();
			if (dropped) this.eventBufferBytes = Math.max(0, this.eventBufferBytes - dropped.bytes);
		}
		for (const [subscriber, sessionPath] of [...this.subscribers]) {
			if (sessionPath !== undefined && event.sessionPath !== sessionPath) continue;
			try {
				subscriber(seq, stamped);
			} catch {
				this.subscribers.delete(subscriber);
			}
		}
	}

	private disposeRecordNow(record: TerminalRecord): void {
		for (const disposer of record.disposers) {
			try {
				disposer.dispose();
			} catch {
				// Already disposed on process exit.
			}
		}
		// 保留 exitDisposer 直到进程退出或强杀超时，确保 record.exited 能准确更新，避免向已复用 PID 误发 SIGKILL。
		if (record.state === "running" && !record.exited) {
			try {
				terminatePtyProcess(record);
			} catch (err) {
				this.recordCleanupFailure(record, err);
			}
		} else {
			try {
				record.exitDisposer?.dispose();
			} catch {
				// Already disposed.
			}
			record.exitDisposer = undefined;
		}
		try {
			record.screen.dispose();
		} catch {
			// Already disposed.
		}
	}

	private disposeLater(record: TerminalRecord): void {
		void (async () => {
			await record.outputChain.catch(() => undefined);
			this.disposeRecordNow(record);
		})();
	}

	private recordCleanupFailure(record: TerminalRecord, err: unknown): void {
		const message = err instanceof Error ? err.message : String(err);
		const existing = this.failures.get(record.id);
		const failure: CleanupFailure = {
			record,
			id: record.id,
			sessionPath: record.sessionPath,
			message,
			timer: null,
		};
		if (existing?.timer != null) clearTimeout(existing.timer);
		this.failures.set(record.id, failure);
		this.emit({
			type: "terminal_cleanup_failed",
			terminalId: record.id,
			sessionPath: record.sessionPath,
			message,
		});
		failure.timer = setTimeout(() => {
			failure.timer = null;
			this.attemptCleanup(failure);
		}, CLEANUP_RETRY_MS);
		failure.timer.unref?.();
	}

	private attemptCleanup(failure: CleanupFailure): void {
		if (failure.record.exited) {
			this.failures.delete(failure.id);
			return;
		}
		try {
			terminatePtyProcess(failure.record);
		} catch (err) {
			this.recordCleanupFailure(failure.record, err);
			return;
		}
		this.failures.delete(failure.id);
	}

	private load(): PtyModule | null {
		if (this.module !== undefined) return this.module;
		try {
			this.module = (this.deps.loadModule ?? loadNodePty)();
		} catch (err) {
			this.module = null;
			this.failure = err instanceof Error ? err.message : String(err);
		}
		if (this.module === null) this.failure ??= "node-pty 未安装";
		return this.module;
	}
}

function terminatePtyHandle(proc: PtyProcess, isExited: () => boolean, onEscalationDone?: () => void): void {
	const pid = proc.pid;
	proc.kill();
	if (process.platform !== "win32" && typeof pid === "number" && pid > 0) {
		try {
			process.kill(-pid, "SIGHUP");
		} catch {
			// Process group already gone or same leader already signaled.
		}
		const escalate = setTimeout(() => {
			if (!isExited()) {
				try {
					process.kill(-pid, "SIGKILL");
				} catch {
					// Group gone.
				}
				try {
					proc.kill("SIGKILL");
				} catch {
					// Process gone.
				}
			}
			onEscalationDone?.();
		}, 1500);
		escalate.unref?.();
	}
}

function terminatePtyProcess(record: TerminalRecord): void {
	terminatePtyHandle(record.proc, () => record.exited, () => {
		try {
			record.exitDisposer?.dispose();
		} catch {
			// Already disposed.
		}
		record.exitDisposer = undefined;
	});
}

function readForegroundProcess(record: TerminalRecord): string | undefined {
	if (record.state !== "running" || record.exited || record.closed) return undefined;
	try {
		const raw = record.proc.process;
		if (typeof raw !== "string") return undefined;
		const trimmed = raw.trim();
		// Windows ConPTY often reports the terminal type instead of the foreground command.
		if (/^xterm(?:-256color)?$/i.test(trimmed)) return undefined;
		return trimmed.length > 0 ? trimmed.slice(0, 120) : undefined;
	} catch {
		return undefined;
	}
}

function infoOf(record: TerminalRecord): TerminalInfo {
	const info: TerminalInfo = {
		id: record.id,
		sessionPath: record.sessionPath,
		title: record.title,
		shell: record.shell,
		cwd: record.cwd,
		cols: record.cols,
		rows: record.rows,
		state: record.state,
		exitCode: record.exitCode,
		startedAt: record.startedAt,
		launchedBy: record.launchedBy,
		urls: record.urls,
		lastCommand: record.lastCommand,
		waitingForInput: record.waitingForInput,
	};
	if (Number.isFinite(record.proc.pid) && record.proc.pid > 0) info.pid = record.proc.pid;
	const processName = readForegroundProcess(record);
	if (processName !== undefined) info.processName = processName;
	if (record.error !== undefined) info.error = record.error;
	if (record.controllerId !== undefined) info.controllerId = record.controllerId;
	if (record.windowsPty !== undefined) info.windowsPty = record.windowsPty;
	return info;
}

export function withTerminalEnter(data: string): string {
	return /[\r\n]$/.test(data) ? data : data + "\r";
}

function commandSummary(command: string): string {
	const clean = redactSecrets(stripAnsi(command).trim().replace(/\s+/g, " "));
	return clean.length <= TITLE_LIMIT ? clean : clean.slice(0, TITLE_LIMIT - 1).replace(/[\ud800-\udbff]$/, "").trimEnd() + "…";
}

function plainOutput(screen: string, lines: number): string {
	const count = Number.isFinite(lines) ? Math.max(1, Math.floor(lines)) : 200;
	return stripAnsi(screen).replace(/\r\n?/g, "\n").trimEnd().split("\n").slice(-count).join("\n");
}

function mintId(): string {
	return `term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function requireAttachmentId(value: unknown): asserts value is string {
	if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,100}$/.test(value)) {
		throw new TerminalError(400, "attachmentId 不合法", "VALIDATION_ERROR");
	}
}

export function discoverShells(): TerminalShell[] {
	const seen = new Set<string>();
	const shells: TerminalShell[] = [];
	const add = (shellPath: string): void => {
		if (!isExecutable(shellPath)) return;
		const name = basename(shellPath).replace(/\.exe$/i, "");
		const key = name.toLowerCase();
		if (!key || seen.has(key)) return;
		seen.add(key);
		shells.push({ path: shellPath, name, args: shellArgs(name) });
	};

	add(defaultShellPath());
	if (process.platform === "win32") {
		for (const candidate of ["pwsh", "powershell", "cmd"]) {
			const resolved = resolveOnPath(candidate);
			if (resolved !== null) add(resolved);
		}
		return shells;
	}

	for (const shellPath of loginShells()) add(shellPath);
	for (const candidate of ["zsh", "bash", "fish", "pwsh"]) {
		const resolved = resolveOnPath(candidate);
		if (resolved !== null) add(resolved);
	}
	return shells;
}

function defaultShellPath(): string {
	if (process.platform === "win32") {
		const comspec = process.env.ComSpec;
		if (comspec !== undefined && isExecutable(comspec)) return comspec;
		return resolveOnPath("powershell") ?? "cmd.exe";
	}
	const fromEnv = process.env.SHELL;
	if (fromEnv && isExecutable(fromEnv)) return fromEnv;
	for (const candidate of ["/bin/zsh", "/bin/bash", "/bin/sh"]) {
		if (isExecutable(candidate)) return candidate;
	}
	return "/bin/sh";
}

function loginShells(): string[] {
	try {
		return readFileSync("/etc/shells", "utf8")
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line.length > 0 && !line.startsWith("#"));
	} catch {
		return [];
	}
}

function shellArgs(name: string): string[] {
	const key = name.toLowerCase();
	if (key === "cmd") return [];
	if (key === "pwsh" || key === "powershell") return ["-NoLogo"];
	if (key === "zsh" || key === "bash" || key === "fish" || key === "sh" || key === "dash" || key === "ksh" || key === "mksh") {
		return ["-l", "-i"];
	}
	return ["-i"];
}

function isExecutable(filePath: string): boolean {
	if (!isAbsolute(filePath)) return false;
	try {
		if (!statSync(filePath).isFile()) return false;
		accessSync(filePath, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function resolveOnPath(name: string): string | null {
	if (isAbsolute(name)) return isExecutable(name) ? name : null;
	const envPath = process.env.PATH;
	if (envPath === undefined) return null;
	const extensions = process.platform === "win32"
		? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
		: [""];
	for (const dir of envPath.split(delimiter)) {
		if (!dir) continue;
		for (const ext of extensions) {
			const candidate = join(dir, `${name}${ext}`);
			if (isExecutable(candidate)) return candidate;
		}
	}
	return null;
}

function loadNodePty(): PtyModule {
	const req = createRequire(import.meta.url);
	const loaded = req("node-pty") as PtyModule;
	restoreSpawnHelper(req);
	return loaded;
}

/** Restore +x on node-pty's spawn-helper when installed with `--ignore-scripts`. */
export function restoreSpawnHelper(req: NodeRequire): void {
	if (process.platform === "win32") return;
	let root: string;
	try {
		root = dirname(dirname(req.resolve("node-pty")));
	} catch {
		return;
	}
	for (const helper of [
		join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
		join(root, "build", "Release", "spawn-helper"),
	]) {
		try {
			if (!existsSync(helper)) continue;
			const mode = statSync(helper).mode;
			if ((mode & 0o111) === 0o111) continue;
			chmodSync(helper, mode | 0o755);
		} catch {
			// Read-only install path; spawn will fail with an explicit error if unusable.
		}
	}
}

const STRIPPED_SHELL_ENV_KEYS = new Set([
	"ELECTRON_RUN_AS_NODE",
	"NODE_ENV",
	"PORT",
	"INIT_CWD",
	"NODE",
	"COLOR",
]);

const STRIPPED_SHELL_ENV_PREFIXES = ["npm_", "PIWEB_", "PI_WEB_", "NEXT_", "__NEXT_"];

function sanitizePathForShell(rawPath: string | undefined, fromNpm: boolean, pathDelimiter = delimiter): string | undefined {
	if (rawPath === undefined || !fromNpm) return rawPath;
	const parts = rawPath.split(pathDelimiter).filter((entry) => {
		if (!entry) return false;
		const norm = entry.replace(/\\/g, "/");
		return !norm.endsWith("/node_modules/.bin") && !norm.includes("/node-gyp-bin");
	});
	return parts.join(pathDelimiter);
}

/** Build a clean user-shell environment free of PiWeb/Next/npm server overrides. */
export function buildShellEnv(
	shellPath?: string,
	sourceEnv: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	const env: Record<string, string> = {};
	const fromNpm = Boolean(sourceEnv.npm_execpath || sourceEnv.npm_lifecycle_event);
	for (const [key, value] of Object.entries(sourceEnv)) {
		if (value === undefined) continue;
		if (STRIPPED_SHELL_ENV_KEYS.has(key)) continue;
		if (STRIPPED_SHELL_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
		env[key] = value;
	}
	const pathDelimiter = platform === "win32" ? ";" : ":";
	const pathKey = Object.keys(env).find((key) => key === "PATH" || (platform === "win32" && key.toUpperCase() === "PATH"));
	if (pathKey) {
		const cleanedPath = sanitizePathForShell(env[pathKey], fromNpm, pathDelimiter);
		if (cleanedPath !== undefined) env[pathKey] = cleanedPath;
	}
	if (platform !== "win32" && shellPath) {
		env.SHELL = shellPath;
	}
	if (!env.LANG || env.LANG === "C" || env.LANG === "POSIX") {
		env.LANG = "en_US.UTF-8";
	}
	env.TERM = "xterm-256color";
	env.COLORTERM = "truecolor";
	env.TERM_PROGRAM = "PiWeb";
	return env;
}

function clampDimension(value: number, max: number, fallback: number): number {
	if (!Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(2, Math.round(value)));
}

export function detectWindowsPty(platform: NodeJS.Platform = process.platform, release = osRelease()): TerminalWindowsPty | undefined {
	if (platform !== "win32") return undefined;
	const build = Number(release.split(".")[2]);
	return Number.isSafeInteger(build) && build > 0
		? { backend: "conpty", buildNumber: build }
		: { backend: "conpty" };
}

function createScreen(cols: number, rows: number, windowsPty?: TerminalWindowsPty): ScreenHandle {
	const req = createRequire(import.meta.url);
	const { Terminal } = req("@xterm/headless") as typeof import("@xterm/headless");
	const { SerializeAddon } = req("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");
	const screen = new Terminal({
		cols,
		rows,
		scrollback: SCROLLBACK_ROWS,
		allowProposedApi: true,
		...(windowsPty ? { windowsPty } : {}),
	});
	const serialize = new SerializeAddon();
	screen.loadAddon(serialize);
	return { screen, serialize };
}

function writeScreen(screen: HeadlessTerminalType, data: string): Promise<void> {
	return new Promise((resolve) => {
		try {
			screen.write(data, () => resolve());
		} catch {
			resolve();
		}
	});
}

const MANAGER_KEY = Symbol.for("piweb.terminalManager");

/** Singleton server terminal host, preserved across dev HMR and shut down cleanly on exit. */
export function getTerminalManager(): TerminalManager {
	const store = globalThis as Record<PropertyKey, unknown>;
	let manager = store[MANAGER_KEY] as TerminalManager | undefined;
	if (!manager) {
		manager = new TerminalManager();
		store[MANAGER_KEY] = manager;
		registerShutdownHook(() => manager?.stop(), { name: "terminal" });
	}
	return manager;
}
