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
import styles from "@/components/TerminalTab.module.css";

const HEARTBEAT_MS = 30_000;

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
	const style = getComputedStyle(document.body);
	return readCssToken(style, "--font-mono", 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace');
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
	const [phase, setPhase] = useState<AttachPhase>({ kind: "attaching" });
	const [retryToken, setRetryToken] = useState(0);

	const liveInfo = terminalsForScope(state, scopeKey).find((item) => item.id === terminalId)
		?? (phase.kind === "ready" ? phase.info : null);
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
		let term: XTermType | null = null;
		let unsubscribeOutput: (() => void) | null = null;
		let unsubscribeResync: (() => void) | null = null;
		let disposeInput: { dispose(): void } | null = null;
		let disposeTextareaEvents: (() => void) | null = null;
		let resizeObserver: ResizeObserver | null = null;
		let themeObserver: MutationObserver | null = null;
		let mediaQuery: MediaQueryList | null = null;
		let mediaHandler: (() => void) | null = null;
		let attachedServer = false;

		const paintSnapshot = (screen: string, info: TerminalInfo) => {
			if (!term) return;
			term.reset();
			try {
				term.resize(info.cols, info.rows);
			} catch {
				// Keep readable even if container dimensions are still settling.
			}
			if (screen.length > 0) term.write(screen);
		};

		const repairFromSnapshot = async () => {
			if (resyncing || cancelled) return;
			resyncing = true;
			try {
				const snapshot = await fetchTerminalSnapshot(terminalId);
				if (cancelled) return;
				expectedSeq = Math.max(expectedSeq ?? 0, snapshot.sequence);
				paintSnapshot(snapshot.screen, snapshot.info);
			} catch {
				// Leave active stream intact if a transient snapshot check fails.
			} finally {
				resyncing = false;
			}
		};

		const applyFrame = (frame: { sequence: number; data: string }) => {
			if (expectedSeq === null) {
				buffered.push(frame);
				return;
			}
			if (frame.sequence <= expectedSeq) return;
			if (frame.sequence !== expectedSeq + 1) {
				void repairFromSnapshot();
				return;
			}
			expectedSeq = frame.sequence;
			term?.write(frame.data);
		};

		const onPageHide = () => {
			if (attachedServer) detachTerminal(terminalId, attachmentId);
		};
		window.addEventListener("pagehide", onPageHide);

		void (async () => {
			try {
				const [{ Terminal }, { FitAddon }] = await Promise.all([
					import("@xterm/xterm"),
					import("@xterm/addon-fit"),
				]);
				if (cancelled) return;

				term = new Terminal({
					cursorBlink: true,
					fontFamily: readMonoFontFamily(),
					fontSize: 13,
					lineHeight: 1.25,
					scrollback: 5000,
					minimumContrastRatio: 4.5,
					theme: buildXtermTheme(),
					allowProposedApi: true,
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
				if (cancelled) {
					detachTerminal(terminalId, attachmentId);
					return;
				}
				attachedServer = true;
				setPhase({ kind: "ready", info: snapshot.info });
				term.options.disableStdin = snapshot.info.state !== "running" || snapshot.info.controllerId !== attachmentId;

				expectedSeq = snapshot.sequence;
				paintSnapshot(snapshot.screen, snapshot.info);
				const pending = buffered;
				buffered = [];
				for (const frame of pending) applyFrame(frame);

				let lastCols = snapshot.info.cols;
				let lastRows = snapshot.info.rows;
				const syncSize = () => {
					if (!term || cancelled || !isWritableRef.current) return;
					try {
						fit.fit();
					} catch {
						return;
					}
					if (term.cols === lastCols && term.rows === lastRows) return;
					lastCols = term.cols;
					lastRows = term.rows;
					void resizeTerminal(terminalId, attachmentId, term.cols, term.rows).catch(() => {});
				};

				try {
					fit.fit();
				} catch {
					// Safe ignore before layout.
				}
				if (term.cols !== lastCols || term.rows !== lastRows) {
					lastCols = term.cols;
					lastRows = term.rows;
					void resizeTerminal(terminalId, attachmentId, term.cols, term.rows).catch(() => {});
				}
				if (snapshot.info.controllerId === attachmentId) term.focus();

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
					resizeObserver = new ResizeObserver(syncSize);
					resizeObserver.observe(container);
				}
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
			window.removeEventListener("pagehide", onPageHide);
			unsubscribeOutput?.();
			unsubscribeResync?.();
			disposeInput?.dispose();
			disposeTextareaEvents?.();
			resizeObserver?.disconnect();
			themeObserver?.disconnect();
			if (mediaQuery && mediaHandler) mediaQuery.removeEventListener?.("change", mediaHandler);
			if (attachedServer) detachTerminal(terminalId, attachmentId);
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
			const term = termRef.current;
			if (term) {
				term.reset();
				try {
					term.resize(snapshot.info.cols, snapshot.info.rows);
				} catch {
					// Readable fallback.
				}
				if (snapshot.screen) term.write(snapshot.screen);
				term.focus();
			}
		} catch {
			// Terminal closed concurrently; bus state frame will update store.
		}
	};

	return (
		<div className={styles.host} data-testid={`terminal-viewport-${terminalId}`}>
			<div
				ref={containerRef}
				className={styles.screen}
				aria-label={t.terminalScreen}
				onClick={() => termRef.current?.focus()}
			/>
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
