"use client";

import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import type { ITheme, Terminal as XTermType } from "@xterm/xterm";
import { useI18n } from "@/i18n";
import {
	attachTerminal,
	detachTerminal,
	fetchTerminalSnapshot,
	heartbeatTerminal,
	resizeTerminal,
	subscribeTerminalOutput,
	subscribeTerminalResync,
	TerminalApiError,
	terminalsForScope,
	useTerminalStore,
	writeTerminalInput,
} from "@/lib/terminal-client";
import type { TerminalInfo } from "@/lib/terminal-types";
import { TYPOGRAPHY_BOUNDS, TYPOGRAPHY_CHANGED_EVENT, TYPOGRAPHY_DEFAULTS } from "@/lib/typography-contract";
import styles from "@/components/TerminalTab.module.css";

const HEARTBEAT_MS = 30_000;
const RESIZE_DEBOUNCE_MS = 90;
const FALLBACK_MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

const ANSI_LIGHT = {
	black: "#24292f",
	red: "#cf222e",
	green: "#116329",
	yellow: "#7d4e00",
	blue: "#0969da",
	magenta: "#8250df",
	cyan: "#1b7c83",
	white: "#57606a",
	brightBlack: "#6e7781",
	brightRed: "#a40e26",
	brightGreen: "#1a7f37",
	brightYellow: "#633c01",
	brightBlue: "#218bff",
	brightMagenta: "#a475f9",
	brightCyan: "#3192aa",
	brightWhite: "#8c959f",
} as const;

const ANSI_DARK = {
	black: "#484f58",
	red: "#ff7b72",
	green: "#3fb950",
	yellow: "#d29922",
	blue: "#58a6ff",
	magenta: "#bc8cff",
	cyan: "#39c5cf",
	white: "#b1bac4",
	brightBlack: "#6e7681",
	brightRed: "#ffa198",
	brightGreen: "#56d364",
	brightYellow: "#e3b341",
	brightBlue: "#79c0ff",
	brightMagenta: "#d2a8ff",
	brightCyan: "#56d4dd",
	brightWhite: "#f0f6fc",
} as const;

function readCssToken(style: CSSStyleDeclaration, name: string, fallback: string): string {
	const value = style.getPropertyValue(name).trim();
	return value || fallback;
}

function isDarkModeActive(): boolean {
	const root = document.documentElement;
	if (root.hasAttribute("data-ds-dark-theme")) return true;
	if (root.hasAttribute("data-ds-light-theme")) return false;
	return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function buildXtermTheme(): ITheme {
	const dark = isDarkModeActive();
	const style = getComputedStyle(document.body);
	return {
		background: readCssToken(style, "--dsw-bg-base", dark ? "#09090c" : "#ffffff"),
		foreground: readCssToken(style, "--dsw-label-primary", dark ? "#e3e4e8" : "#09090b"),
		cursor: readCssToken(style, "--dsw-label-primary", dark ? "#e3e4e8" : "#09090b"),
		selectionBackground: readCssToken(style, "--dsw-accent-soft", "rgba(65, 118, 230, 0.22)"),
		...(dark ? ANSI_DARK : ANSI_LIGHT),
	};
}

function readMonoFontFamily(): string {
	if (typeof document === "undefined") return FALLBACK_MONO_FONT;
	const rootStyle = getComputedStyle(document.documentElement);
	const rootValue = readCssToken(rootStyle, "--font-mono", "");
	if (rootValue) return rootValue;
	const bodyStyle = document.body ? getComputedStyle(document.body) : rootStyle;
	return readCssToken(bodyStyle, "--font-mono", FALLBACK_MONO_FONT);
}

/**
 * Reads the terminal font from `--piweb-font-terminal` (written by applyTypography /
 * saveTypographyPrefs), falling back to legacy `--piweb-terminal-font-family` and
 * finally `--font-mono` / FALLBACK_MONO_FONT.
 */
function readTerminalFontFamily(): string {
	if (typeof document === "undefined") return FALLBACK_MONO_FONT;
	const rootStyle = getComputedStyle(document.documentElement);
	for (const name of ["--piweb-font-terminal", "--piweb-terminal-font-family"]) {
		const rootFamily = readCssToken(rootStyle, name, "");
		if (rootFamily) return rootFamily;
		if (document.body) {
			const bodyFamily = readCssToken(getComputedStyle(document.body), name, "");
			if (bodyFamily) return bodyFamily;
		}
	}
	return readMonoFontFamily();
}

/** `--piweb-terminal-font-size` in px, clamped to the shared typography contract bounds (9..24). */
function readTerminalFontSize(): number {
	const { min, max } = TYPOGRAPHY_BOUNDS.terminalSize;
	const fallback = TYPOGRAPHY_DEFAULTS.terminalSize;
	if (typeof document === "undefined") return fallback;
	let raw = "";
	try {
		raw = getComputedStyle(document.documentElement).getPropertyValue("--piweb-terminal-font-size").trim();
	} catch {
		raw = "";
	}
	let parsed = Number.NaN;
	if (raw) {
		const pxMatch = /^(-?\d+(?:\.\d+)?)px$/i.exec(raw);
		if (pxMatch) parsed = Number.parseFloat(pxMatch[1]!);
		else if (/^-?\d+(?:\.\d+)?$/.test(raw)) parsed = Number.parseFloat(raw);
		// Custom properties may hold calc()/var() tokens: let the browser resolve the length via a probe.
		if (!Number.isFinite(parsed) && document.body) {
			try {
				const probe = document.createElement("span");
				probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;height:var(--piweb-terminal-font-size)";
				document.body.appendChild(probe);
				parsed = Number.parseFloat(getComputedStyle(probe).height);
				probe.remove();
			} catch {
				parsed = Number.NaN;
			}
		}
	}
	if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
	return Math.min(max, Math.max(min, parsed));
}

type AttachPhase =
	| { kind: "attaching" }
	| { kind: "ready"; info: TerminalInfo }
	| { kind: "failed"; message: string; gone?: boolean };

/**
 * Interactive xterm.js viewport attached to one backend PTY shell.
 * Unmounting detaches (`sendBeacon`) so switching tabs keeps the shell running;
 * explicit tab close kills the backend shell via `DELETE /api/terminal/[id]`.
 */
export function TerminalTab({
	terminalId,
	scopeKey,
	onRestart,
}: {
	terminalId: string;
	scopeKey: string;
	onRestart: (oldId: string) => void;
}) {
	const { t } = useI18n();
	const state = useTerminalStore();
	const containerRef = useRef<HTMLDivElement | null>(null);
	const termRef = useRef<XTermType | null>(null);
	const attachmentRef = useRef<string>("");
	const syncSizeRef = useRef<(() => void) | null>(null);
	const controlSnapshotRef = useRef<((snapshot: { screen: string; sequence: number; info: TerminalInfo }) => Promise<void>) | null>(null);
	const [phase, setPhase] = useState<AttachPhase>({ kind: "attaching" });
	const [retryToken, setRetryToken] = useState(0);

	const liveInfo = terminalsForScope(state, scopeKey).find((item) => item.id === terminalId)
		?? (phase.kind === "ready" ? phase.info : null);
	const initialWindowsPtyRef = useRef(liveInfo?.windowsPty);
	initialWindowsPtyRef.current = liveInfo?.windowsPty;
	const isWritable = Boolean(liveInfo && liveInfo.state === "running" && liveInfo.controllerId === attachmentRef.current);
	const isReadOnly = Boolean(liveInfo && liveInfo.state === "running" && !isWritable);

	const isWritableRef = useRef(isWritable);
	isWritableRef.current = isWritable;
	const failedTextRef = useRef(t.terminalFailed);
	failedTextRef.current = t.terminalFailed;

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const attachmentId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
			? crypto.randomUUID()
			: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
		attachmentRef.current = attachmentId;

		let cancelled = false;
		let expectedSeq: number | null = null;
		let buffered: Array<{ sequence: number; data: string }> = [];
		let resyncing = false;
		let resyncRetries = 0;
		const MAX_BUFFERED_FRAMES = 2000;
		const MAX_RESYNC_RETRIES = 3;
		let term: XTermType | null = null;
		let unsubscribeOutput: (() => void) | null = null;
		let unsubscribeResync: (() => void) | null = null;
		let disposeInput: { dispose(): void } | null = null;
		let disposeTextareaEvents: (() => void) | null = null;
		let resizeObserver: ResizeObserver | null = null;
		let themeObserver: MutationObserver | null = null;
		let typographyObserver: MutationObserver | null = null;
		let onTypographyChange: (() => void) | null = null;
		let mediaQuery: MediaQueryList | null = null;
		let mediaHandler: (() => void) | null = null;
		// 解绑始终使用本次 attach 返回的作用域，切换会话后迟到的响应也一样。
		let attachedScope: string | undefined;
		let attachedWritable = false;
		let lastCols = 0;
		let lastRows = 0;
		let resizeTimer: ReturnType<typeof setTimeout> | null = null;
		let queuedResize: { cols: number; rows: number } | null = null;
		let resizePump: Promise<void> | null = null;
		let scheduleSync = () => {};

		const canControl = () => isWritableRef.current || attachedWritable;

		const writeTermAsync = (data: string): Promise<void> => new Promise((resolve) => {
			if (!term || data.length === 0) {
				resolve();
				return;
			}
			let settled = false;
			let fallback: ReturnType<typeof setTimeout> | null = null;
			const done = () => {
				if (settled) return;
				settled = true;
				if (fallback !== null) clearTimeout(fallback);
				resolve();
			};
			if (term.write.length < 2) {
				term.write(data);
				done();
				return;
			}
			fallback = setTimeout(done, 150);
			term.write(data, done);
		});

		const paintSnapshot = async (screen: string, info: TerminalInfo) => {
			if (!term) return;
			if (info.windowsPty) term.options.windowsPty = info.windowsPty;
			term.reset();
			try {
				term.resize(info.cols, info.rows);
			} catch {
				// Keep readable even if container dimensions are still settling.
			}
			lastCols = info.cols;
			lastRows = info.rows;
			await writeTermAsync(screen);
		};

		const pushBuffered = (frame: { sequence: number; data: string }) => {
			if (buffered.length >= MAX_BUFFERED_FRAMES) buffered.shift();
			buffered.push(frame);
		};

		const drainBufferedContiguous = (): boolean => {
			if (expectedSeq === null || buffered.length === 0) return false;
			const pending = buffered;
			buffered = [];
			pending.sort((a, b) => a.sequence - b.sequence);
			let gapDetected = false;
			for (const frame of pending) {
				if (frame.sequence <= expectedSeq) continue;
				if (frame.sequence !== expectedSeq + 1) {
					pushBuffered(frame);
					gapDetected = true;
					continue;
				}
				expectedSeq = frame.sequence;
				term?.write(frame.data);
			}
			return gapDetected;
		};

		const repairFromSnapshot = async () => {
			if (resyncing || cancelled || expectedSeq === null) return;
			resyncing = true;
			let needsAnotherResync = false;
			try {
				const snapshot = await fetchTerminalSnapshot(terminalId);
				if (cancelled) return;
				// 绝不用更旧的 HTTP 快照覆写已经连续渲染到更新序号的终端屏幕
				if (expectedSeq === null || snapshot.sequence >= expectedSeq) {
					await paintSnapshot(snapshot.screen, snapshot.info);
					if (cancelled) return;
					expectedSeq = snapshot.sequence;
				}
				needsAnotherResync = drainBufferedContiguous();
				if (!needsAnotherResync) resyncRetries = 0;
				if (!cancelled) scheduleSync();
			} catch {
				// Leave active stream intact if a transient snapshot check fails; replay any contiguous buffered frames.
				drainBufferedContiguous();
			} finally {
				resyncing = false;
				if (!cancelled && needsAnotherResync && resyncRetries < MAX_RESYNC_RETRIES) {
					resyncRetries += 1;
					void repairFromSnapshot();
				}
			}
		};

		const applyFrame = (frame: { sequence: number; data: string }) => {
			if (expectedSeq === null || resyncing) {
				pushBuffered(frame);
				return;
			}
			if (frame.sequence <= expectedSeq) return;
			if (frame.sequence !== expectedSeq + 1) {
				pushBuffered(frame);
				void repairFromSnapshot();
				return;
			}
			resyncRetries = 0;
			expectedSeq = frame.sequence;
			term?.write(frame.data);
		};

		const detach = () => {
			if (attachedScope !== undefined) detachTerminal(terminalId, attachmentId, attachedScope);
		};
		window.addEventListener("pagehide", detach);

		void (async () => {
			try {
				const [{ Terminal }, { FitAddon }] = await Promise.all([
					import("@xterm/xterm"),
					import("@xterm/addon-fit"),
				]);
				if (cancelled) return;

				term = new Terminal({
					cursorBlink: true,
					fontFamily: readTerminalFontFamily(),
					fontSize: readTerminalFontSize(),
					lineHeight: 1.25,
					scrollback: 5000,
					minimumContrastRatio: 4.5,
					rescaleOverlappingGlyphs: true,
					theme: buildXtermTheme(),
					allowProposedApi: true,
					...(initialWindowsPtyRef.current ? { windowsPty: initialWindowsPtyRef.current } : {}),
				});
				termRef.current = term;

				const fit = new FitAddon();
				term.loadAddon(fit);
				term.open(container);
				try {
					fit.fit();
				} catch {
					// Deferred until ResizeObserver observes non-zero layout bounds.
				}

				const updateTheme = () => {
					if (term) term.options.theme = buildXtermTheme();
				};
				themeObserver = new MutationObserver(updateTheme);
				themeObserver.observe(document.documentElement, {
					attributes: true,
					attributeFilter: ["data-ds-dark-theme", "data-ds-light-theme", "data-pebrel-theme"],
				});
				if (typeof window.matchMedia === "function") {
					mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
					mediaHandler = updateTheme;
					mediaQuery.addEventListener?.("change", mediaHandler);
				}

				unsubscribeOutput = subscribeTerminalOutput(terminalId, applyFrame);
				unsubscribeResync = subscribeTerminalResync(() => {
					void repairFromSnapshot();
				});

				const snapshot = await attachTerminal(terminalId, attachmentId);
				attachedScope = snapshot.info.sessionPath;
				if (cancelled) {
					detach();
					return;
				}
				attachedWritable = snapshot.info.state === "running" && snapshot.info.controllerId === attachmentId;
				setPhase({ kind: "ready", info: snapshot.info });
				term.options.disableStdin = !attachedWritable;

				await paintSnapshot(snapshot.screen, snapshot.info);
				if (cancelled) return;
				expectedSeq = snapshot.sequence;
				if (drainBufferedContiguous()) void repairFromSnapshot();

				// Serialize resize HTTP calls so rapid drawer drags never arrive out-of-order at ConPTY.
				const pumpResizes = () => {
					if (resizePump) return;
					resizePump = (async () => {
						while (!cancelled && queuedResize) {
							const next = queuedResize;
							queuedResize = null;
							await resizeTerminal(terminalId, attachmentId, next.cols, next.rows).catch(() => {});
						}
					})().finally(() => {
						resizePump = null;
						if (!cancelled && queuedResize) pumpResizes();
					});
				};
				const enqueueResize = (cols: number, rows: number) => {
					queuedResize = { cols, rows };
					pumpResizes();
				};

				const syncSizeNow = (refit = true) => {
					if (!term || cancelled || !canControl()) return;
					if (refit) {
						try {
							fit.fit();
						} catch {
							return;
						}
					}
					if (term.cols === lastCols && term.rows === lastRows) return;
					lastCols = term.cols;
					lastRows = term.rows;
					enqueueResize(term.cols, term.rows);
				};
				scheduleSync = () => {
					if (resizeTimer !== null) clearTimeout(resizeTimer);
					resizeTimer = setTimeout(() => {
						resizeTimer = null;
						syncSizeNow();
					}, RESIZE_DEBOUNCE_MS);
				};
				syncSizeRef.current = () => syncSizeNow();

				// Live typography sync: settings write CSS variables on the root element
				// and fire TYPOGRAPHY_CHANGED_EVENT (or mutate the style attribute directly).
				const applyTypography = () => {
					if (!term || cancelled) return;
					const nextSize = readTerminalFontSize();
					const nextFamily = readTerminalFontFamily();
					if (term.options.fontSize !== nextSize) term.options.fontSize = nextSize;
					if (term.options.fontFamily !== nextFamily) term.options.fontFamily = nextFamily;
					try {
						fit.fit();
					} catch {
						// Layout settling; ResizeObserver will retry.
					}
					syncSizeNow(false);
				};
				onTypographyChange = applyTypography;
				typographyObserver = new MutationObserver(applyTypography);
				typographyObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
				window.addEventListener(TYPOGRAPHY_CHANGED_EVENT, applyTypography);
				document.addEventListener(TYPOGRAPHY_CHANGED_EVENT, applyTypography);

				syncSizeNow();
				// 接管控制复用序号同步路径：重置 resyncing 并排空旧帧，写权限状态更新后再同步尺寸
				controlSnapshotRef.current = async (nextSnapshot) => {
					if (cancelled || !term) return;
					attachedScope = nextSnapshot.info.sessionPath;
					attachedWritable = nextSnapshot.info.state === "running" && nextSnapshot.info.controllerId === attachmentId;
					setPhase({ kind: "ready", info: nextSnapshot.info });
					term.options.disableStdin = !attachedWritable;
					resyncing = true;
					try {
						await paintSnapshot(nextSnapshot.screen, nextSnapshot.info);
					} finally {
						if (!cancelled) expectedSeq = nextSnapshot.sequence;
						resyncing = false;
					}
					if (cancelled) return;
					resyncRetries = 0;
					if (drainBufferedContiguous()) void repairFromSnapshot();
					// attachTerminal 已同步更新 store 中的 controllerId，确保 canControl() 通过后再同步尺寸
					syncSizeNow();
				};
				if (snapshot.info.controllerId === attachmentId) term.focus();
				if (typeof document !== "undefined" && document.fonts?.ready) {
					void document.fonts.ready.then(() => {
						if (!cancelled) scheduleSync();
					});
				}

				// Guard against @xterm/xterm CompositionHelper emitting the committed string twice
				// (once on keydown finalize and again in compositionend's setTimeout / trailing insertText),
				// and support macOS Cmd+K viewport clear just like Terminal.app / iTerm2.
				let composing = false;
				let composingText = "";
				let recentCommit: { data: string; emitted: boolean; at: number } | null = null;
				let recentPaste: { data: string; emitted: boolean; at: number } | null = null;
				const COMMIT_DEDUPE_MS = 160;
				const PASTE_DEDUPE_MS = 60;

				const helperTextarea = term.textarea;
				if (helperTextarea) {
					const onCompStart = () => {
						composing = true;
						composingText = "";
						recentCommit = null;
					};
					const onCompUpdate = (event: CompositionEvent) => {
						if (typeof event.data === "string") composingText = event.data;
					};
					const onCompEnd = (event: CompositionEvent) => {
						composing = false;
						const committed = (typeof event.data === "string" && event.data.length > 0)
							? event.data
							: composingText;
						composingText = "";
						if (!committed) return;
						const now = performance.now();
						if (recentCommit && recentCommit.data === committed && now - recentCommit.at <= COMMIT_DEDUPE_MS) {
							recentCommit = { data: committed, emitted: recentCommit.emitted, at: now };
						} else {
							recentCommit = { data: committed, emitted: false, at: now };
						}
					};
					const onPasteCapture = (event: ClipboardEvent) => {
						const pasted = event.clipboardData?.getData("text/plain");
						if (pasted) {
							recentPaste = { data: pasted.replace(/\r?\n/g, "\r"), emitted: false, at: performance.now() };
						}
					};
					helperTextarea.addEventListener("compositionstart", onCompStart, true);
					helperTextarea.addEventListener("compositionupdate", onCompUpdate, true);
					helperTextarea.addEventListener("compositionend", onCompEnd, true);
					helperTextarea.addEventListener("paste", onPasteCapture, true);
					disposeTextareaEvents = () => {
						helperTextarea.removeEventListener("compositionstart", onCompStart, true);
						helperTextarea.removeEventListener("compositionupdate", onCompUpdate, true);
						helperTextarea.removeEventListener("compositionend", onCompEnd, true);
						helperTextarea.removeEventListener("paste", onPasteCapture, true);
					};
				}

				if (typeof term.attachCustomKeyEventHandler === "function") {
					term.attachCustomKeyEventHandler((event) => {
						if (event.type !== "keydown") return true;
						if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
							term?.clear();
							return false;
						}
						return true;
					});
				}

				disposeInput = term.onData((data) => {
					if (!isWritableRef.current) return;
					const now = performance.now();
					const isControlOnly = /^[\r\n\x00-\x1f\x7f]+$/.test(data);
					if (composing && !isControlOnly && (data === composingText || data.length > 1)) {
						if (recentCommit && recentCommit.emitted && recentCommit.data === data && now - recentCommit.at <= COMMIT_DEDUPE_MS) {
							return;
						}
						recentCommit = { data, emitted: true, at: now };
					} else if (!isControlOnly && recentCommit && now - recentCommit.at <= COMMIT_DEDUPE_MS && recentCommit.data === data) {
						if (recentCommit.emitted) {
							return;
						}
						recentCommit.emitted = true;
					} else if (recentPaste && now - recentPaste.at <= PASTE_DEDUPE_MS) {
						const matchesPaste = data === recentPaste.data || data === `\x1b[200~${recentPaste.data}\x1b[201~`;
						if (matchesPaste) {
							if (recentPaste.emitted) return;
							recentPaste.emitted = true;
						}
					}
					void writeTerminalInput(terminalId, attachmentId, data).catch(() => {});
				});

				if (typeof ResizeObserver !== "undefined") {
					resizeObserver = new ResizeObserver(scheduleSync);
					resizeObserver.observe(container);
				}
				window.addEventListener("resize", scheduleSync);
			} catch (err) {
				if (!cancelled) {
					const message = err instanceof Error ? err.message : failedTextRef.current;
					const gone = err instanceof TerminalApiError && err.status === 404;
					setPhase({ kind: "failed", message, gone });
				}
			}
		})();

		return () => {
			cancelled = true;
			syncSizeRef.current = null;
			controlSnapshotRef.current = null;
			if (resizeTimer !== null) clearTimeout(resizeTimer);
			window.removeEventListener("pagehide", detach);
			window.removeEventListener("resize", scheduleSync);
			unsubscribeOutput?.();
			unsubscribeResync?.();
			disposeInput?.dispose();
			disposeTextareaEvents?.();
			resizeObserver?.disconnect();
			themeObserver?.disconnect();
			typographyObserver?.disconnect();
			if (onTypographyChange) {
				window.removeEventListener(TYPOGRAPHY_CHANGED_EVENT, onTypographyChange);
				document.removeEventListener(TYPOGRAPHY_CHANGED_EVENT, onTypographyChange);
			}
			if (mediaQuery && mediaHandler) mediaQuery.removeEventListener?.("change", mediaHandler);
			detach();
			termRef.current = null;
			try {
				term?.dispose();
			} catch {
				// Already disposed.
			}
		};
	}, [terminalId, retryToken]);

	useEffect(() => {
		if (termRef.current) {
			termRef.current.options.disableStdin = !isWritable;
		}
		// 写权限就绪后再同步尺寸（只读期间 syncSizeNow 会被 canControl() 拦截）
		if (isWritable) syncSizeRef.current?.();
	}, [isWritable]);

	useEffect(() => {
		if (!isWritable) return;
		const timer = setInterval(() => {
			void heartbeatTerminal(terminalId, attachmentRef.current).catch(() => {});
		}, HEARTBEAT_MS);
		return () => clearInterval(timer);
	}, [isWritable, terminalId]);

	const takeControl = async () => {
		try {
			const snapshot = await attachTerminal(terminalId, attachmentRef.current);
			await controlSnapshotRef.current?.(snapshot);
			termRef.current?.focus();
		} catch {
			// Terminal closed concurrently; bus state frame will update store.
		}
	};

	return (
		<div className={styles.host} data-testid={`terminal-viewport-${terminalId}`}>
			<div className={styles.screenFrame}>
				<div
					ref={containerRef}
					className={styles.screen}
					aria-label={t.terminalScreen}
					onClick={() => termRef.current?.focus()}
				/>
			</div>
			{phase.kind === "attaching" && (
				<div className={styles.overlay} data-testid="terminal-loading">
					<span className={styles.spinner} aria-hidden="true" />
					<span>{t.terminalStarting}</span>
				</div>
			)}
			{phase.kind === "failed" && (
				<div className={styles.overlay} data-testid="terminal-error">
					<span className={styles.errorText}>{phase.message}</span>
					{phase.gone ? (
						<button type="button" className={styles.action} onClick={() => onRestart(terminalId)}>
							{t.terminalNew}
						</button>
					) : (
						<button type="button" className={styles.action} onClick={() => setRetryToken((c) => c + 1)}>
							{t.terminalRetry}
						</button>
					)}
				</div>
			)}
			{isReadOnly && (
				<div className={styles.notice} data-testid="terminal-readonly-notice">
					<span>{t.terminalReadOnly}</span>
					<button type="button" className={styles.action} onClick={() => void takeControl()}>
						{t.terminalTakeControl}
					</button>
				</div>
			)}
			{liveInfo?.state === "exited" && (
				<div className={styles.notice} data-testid="terminal-exited-notice">
					<span>{t.terminalExited.replace("{code}", String(liveInfo.exitCode ?? 0))}</span>
					<button type="button" className={styles.action} onClick={() => onRestart(terminalId)}>
						{t.terminalNew}
					</button>
				</div>
			)}
		</div>
	);
}
