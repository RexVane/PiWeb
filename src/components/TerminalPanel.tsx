"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	IconCloseOutline14,
	IconGlobeOutline14,
	IconPanelRightOutline16,
	IconPlusOutline16,
	IconTerminalOutline16,
} from "@/components/icons";
import { TerminalTab } from "@/components/TerminalTab";
import { useI18n } from "@/i18n";
import { formatRelativeAgo, type RelativeTimeLabels } from "@/lib/kettu-board-client";
import {
	closeTerminalTab,
	createTerminalTab,
	interruptTerminal,
	refreshTerminalState,
	resolvePreferredTerminalShell,
	retainTerminalStream,
	setActiveTerminalId,
	terminalsForScope,
	useTerminalStore,
} from "@/lib/terminal-client";
import { normalizeTerminalScopeKey, terminalTabLabel, type TerminalPlacement } from "@/lib/terminal-types";

const PLACEMENT_OPTIONS: ReadonlyArray<TerminalPlacement> = ["bottom", "floating", "side"];

function estimateDimensions(container: HTMLDivElement | null): { cols: number; rows: number } {
	if (!container) return { cols: 80, rows: 24 };
	const width = container.clientWidth;
	const height = container.clientHeight;
	if (!width || !height) return { cols: 80, rows: 24 };
	return {
		cols: Math.max(20, Math.min(240, Math.floor((width - 28) / 8))),
		rows: Math.max(6, Math.min(120, Math.floor((height - 14) / 17))),
	};
}

function PlacementIcon({ placement }: { placement: TerminalPlacement }) {
	if (placement === "side") return <IconPanelRightOutline16 size={14} aria-hidden="true" />;
	if (placement === "bottom") {
		return (
			<svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<rect x="2.1" y="2.85" width="11.8" height="10.3" rx="2.6" />
				<path d="M3.1 10.2h9.8" />
			</svg>
		);
	}
	return (
		<svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<rect x="2.6" y="3.4" width="8.6" height="6.6" rx="1.8" />
			<path d="M7.2 13h4.2a2 2 0 0 0 2-2V6.1" />
		</svg>
	);
}

export interface TerminalPanelProps {
	cwd: string;
	sessionPath: string;
	onClose: () => void;
	onError?: (message: string) => void;
	placement?: TerminalPlacement;
	onPlacementChange?: (next: TerminalPlacement) => void;
	/** Embedded inside the right drawer: hide the inner tab strip unless 2+ terminals are open. */
	embedded?: boolean;
}

/**
 * Interactive PTY terminal workspace inside the right drawer (or a docked/floating host).
 * Switching drawer sections keeps running shells alive; closing a terminal tab
 * explicitly kills its backing PTY shell on the host, while the Stop button only
 * sends Ctrl+C so the tab and login shell stay alive.
 */
export function TerminalPanel({
	cwd,
	sessionPath,
	onClose,
	onError,
	placement = "side",
	onPlacementChange,
	embedded = false,
}: TerminalPanelProps) {
	const { t } = useI18n();
	const state = useTerminalStore();
	const scopeKey = normalizeTerminalScopeKey(sessionPath, cwd);
	const terminals = terminalsForScope(state, scopeKey);
	const activeId = state.activeIdByScope[scopeKey];
	const activeTerminal = terminals.find((item) => item.id === activeId) ?? terminals[0] ?? null;

	const bodyRef = useRef<HTMLDivElement | null>(null);
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;

	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState(false);
	const [panelError, setPanelError] = useState<string | null>(null);
	const [interruptingId, setInterruptingId] = useState<string | null>(null);
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => retainTerminalStream(scopeKey), [scopeKey]);

	const activeTerminalId = activeTerminal?.id;
	const activeStartedAt = activeTerminal?.startedAt;
	// Keep the relative "started X ago" label fresh while a terminal is visible.
	useEffect(() => {
		if (!activeTerminalId) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, [activeTerminalId, activeStartedAt]);

	const spawnTerminal = useCallback(async (shellOverride?: string) => {
		if (!cwd) return;
		setCreating(true);
		setPanelError(null);
		try {
			const { cols, rows } = estimateDimensions(bodyRef.current);
			await createTerminalTab({
				scopeKey,
				sessionPath,
				cwd,
				cols,
				rows,
				shellPath: shellOverride || resolvePreferredTerminalShell(state.shells, state.defaultShell),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : t.terminalFailed;
			setPanelError(message);
			onErrorRef.current?.(message);
		} finally {
			setCreating(false);
		}
	}, [cwd, scopeKey, sessionPath, state.defaultShell, state.shells, t.terminalFailed]);

	useEffect(() => {
		setInterruptingId(null);
		if (!scopeKey) {
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setPanelError(null);
		void (async () => {
			try {
				await refreshTerminalState({ sessionPath, cwd, scopeKey });
				if (cancelled) return;
			} catch (error) {
				if (!cancelled) {
					const message = error instanceof Error ? error.message : t.terminalFailed;
					setPanelError(message);
				}
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [scopeKey, sessionPath, cwd, t.terminalFailed]);

	const handleCloseTab = useCallback(async (id: string) => {
		setPanelError(null);
		try {
			await closeTerminalTab(scopeKey, id);
		} catch (error) {
			const message = error instanceof Error ? error.message : t.terminalFailed;
			setPanelError(message);
			onErrorRef.current?.(message);
		}
	}, [scopeKey, t.terminalFailed]);

	/** Stop = send Ctrl+C to the foreground command; the tab and shell stay alive. */
	const handleInterrupt = useCallback(async (id: string) => {
		setPanelError(null);
		setInterruptingId(id);
		try {
			await interruptTerminal(scopeKey, id);
		} catch (error) {
			const message = error instanceof Error ? error.message : t.terminalStopFailed;
			setPanelError(message);
			onErrorRef.current?.(message);
		} finally {
			setInterruptingId((current) => (current === id ? null : current));
		}
	}, [scopeKey, t.terminalStopFailed]);

	const handleRestartTerminal = useCallback(async (oldId: string) => {
		try {
			await closeTerminalTab(scopeKey, oldId);
		} catch {
			// Best effort release of exited/stale handle before creating replacement.
		}
		await spawnTerminal();
	}, [scopeKey, spawnTerminal]);

	const unavailable = state.support !== null && !state.support.available;
	const showInnerHeader = !embedded || terminals.length > 1;
	const displayCwd = activeTerminal?.cwd || cwd;
	const cwdParts = displayCwd ? displayCwd.split(/[\\/]/).filter(Boolean) : [];
	const shortCwd = cwdParts.length > 0 ? cwdParts.slice(-2).join("/") : displayCwd;

	const relativeLabels: RelativeTimeLabels = {
		justNow: t.terminalJustNow,
		minutesAgo: t.terminalMinutesAgo,
		hoursAgo: t.terminalHoursAgo,
		daysAgo: t.terminalDaysAgo,
	};
	const relativeTime = typeof activeStartedAt === "number" && Number.isFinite(activeStartedAt)
		? formatRelativeAgo(activeStartedAt, now, relativeLabels)
		: "";
	const launchedBy = activeTerminal?.launchedBy;
	const launchedByAgent = launchedBy?.kind === "agent";
	const agentLabel = (launchedBy?.label || launchedBy?.provider || launchedBy?.modelId || t.terminalAgentFallback).trim();
	const launcherText = launchedByAgent
		? t.terminalLaunchedByAgent.replace("{label}", agentLabel)
		: t.terminalLaunchedManual;
	const attribution = relativeTime ? `${launcherText} · ${relativeTime}` : launcherText;
	const detectedUrls = activeTerminal?.urls ?? [];
	const placementLabels: Record<TerminalPlacement, string> = {
		bottom: t.terminalPlacementBottom,
		floating: t.terminalPlacementFloating,
		side: t.terminalPlacementSide,
	};

	return (
		<div className="flex h-full min-h-0 flex-col" data-testid="terminal-panel" data-placement={placement}>
			{showInnerHeader && (
				<div className="hairline-b flex min-h-[36px] shrink-0 items-center gap-1.5 px-2.5 py-1.5" data-testid="terminal-inner-header">
					<div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
						{terminals.length > 0 ? (
							<div
								className="flex min-w-0 items-center gap-1"
								role="tablist"
								aria-label={t.terminalPanel}
								data-testid="terminal-tabs"
							>
								{terminals.map((term, index) => {
									const active = activeTerminal?.id === term.id;
									const label = terminalTabLabel(terminals, index, t.terminalPanel);
									return (
										<div
											key={term.id}
											className="group inline-flex max-w-[180px] shrink-0 items-center gap-1.5 rounded-lg pl-2 pr-1 py-1 transition-colors"
											style={{
												background: active ? "var(--dsw-active)" : "transparent",
												color: active ? "var(--dsw-label-primary)" : "var(--dsw-label-secondary)",
												fontSize: "var(--dsh-ui-font-125)",
											}}
										>
											<button
												type="button"
												role="tab"
												aria-selected={active}
												data-testid={`terminal-tab-${term.id}`}
												title={`${term.shell.path} · ${term.cwd}`}
												onClick={() => setActiveTerminalId(scopeKey, term.id)}
												className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
											>
												<IconTerminalOutline16 size={15} aria-hidden="true" className="shrink-0 opacity-75" />
												<span className="truncate font-medium">{label}</span>
												<span
													className="h-1.5 w-1.5 flex-none rounded-full"
													style={{
														background: term.state === "running"
															? "var(--dsw-success)"
															: term.state === "failed"
																? "var(--dsw-danger)"
																: "var(--dsw-label-caption)",
													}}
												/>
											</button>
											<button
												type="button"
												data-testid={`terminal-tab-close-${term.id}`}
												aria-label={t.terminalCloseTab}
												title={t.terminalCloseTab}
												onClick={(e) => {
													e.stopPropagation();
													void handleCloseTab(term.id);
												}}
												className="icon-btn flex-none opacity-65 hover:opacity-100"
												style={{ width: 18, height: 18 }}
											>
												<IconCloseOutline14 size={10} />
											</button>
										</div>
									);
								})}
							</div>
						) : (
							<span className="flex-none pl-1" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--dsw-label-secondary)" }}>
								{t.terminalPanel}
							</span>
						)}
						<button
							type="button"
							className="icon-btn flex-none"
							style={{ width: 24, height: 24 }}
							disabled={!cwd || unavailable || creating}
							title={t.terminalNew}
							aria-label={t.terminalNew}
							data-testid="terminal-new-btn"
							onClick={() => void spawnTerminal()}
						>
							<IconPlusOutline16 size={14} />
						</button>
					</div>
					{(onPlacementChange || placement !== "side") && (
						<div className="flex flex-none items-center gap-1">
							{onPlacementChange && (
								<div
									className="flex flex-none items-center gap-0.5 rounded-lg p-0.5"
									role="group"
									aria-label={t.terminalPlacementGroup}
									data-testid="terminal-placement-switcher"
									style={{ background: "var(--dsw-hover)" }}
								>
									{PLACEMENT_OPTIONS.map((option) => {
										const active = placement === option;
										const label = placementLabels[option];
										return (
											<button
												key={option}
												type="button"
												className="icon-btn flex-none"
												data-testid={`terminal-placement-${option}`}
												data-active={active ? "true" : "false"}
												aria-pressed={active}
												aria-label={label}
												title={label}
												style={{
													width: 24,
													height: 24,
													background: active ? "var(--dsw-active)" : "transparent",
													color: active ? "var(--dsw-label-primary)" : "var(--dsw-label-tertiary)",
												}}
												onClick={() => onPlacementChange(option)}
											>
												<PlacementIcon placement={option} />
											</button>
										);
									})}
								</div>
							)}
							{placement !== "side" && (
								<button
									type="button"
									className="icon-btn flex-none"
									style={{ width: 24, height: 24 }}
									title={t.close}
									aria-label={t.close}
									data-testid="terminal-panel-close"
									onClick={onClose}
								>
									<IconCloseOutline14 size={13} />
								</button>
							)}
						</div>
					)}
				</div>
			)}

			{activeTerminal && (
				<div
					className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5"
					data-testid="terminal-meta-bar"
					style={{ fontSize: "var(--dsh-ui-font-125)", color: "var(--dsw-label-caption)" }}
				>
					<div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
						<span
							data-testid="terminal-launcher"
							title={attribution}
							className="min-w-0 truncate whitespace-nowrap"
							style={{
								flex: "0 1 auto",
								color: launchedByAgent ? "var(--dsw-label-secondary)" : "var(--dsw-label-caption)",
								fontWeight: launchedByAgent ? 500 : 400,
							}}
						>
							{launchedByAgent && (
								<span
									aria-hidden="true"
									className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle"
									style={{ background: "var(--dsw-accent)" }}
								/>
							)}
							{attribution}
						</span>
						{shortCwd && (
							<span
								data-testid="terminal-cwd"
								title={displayCwd}
								className="min-w-0 truncate font-mono"
								style={{ flex: "0 10 auto", fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)", opacity: 0.78 }}
							>
								{shortCwd}
							</span>
						)}
						{activeTerminal.waitingForInput && (
							<span
								data-testid="terminal-waiting-hint"
								className="inline-flex flex-none items-center gap-1 rounded-full px-2 py-0.5"
								style={{
									background: "color-mix(in srgb, var(--dsw-warning, #eb9346) 16%, transparent)",
									color: "var(--dsw-warning-text, var(--dsw-warning, #b45309))",
									fontSize: "var(--dsh-ui-font-2xs)",
									fontWeight: 600,
								}}
							>
								<span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: "currentColor" }} />
								{t.terminalWaitingForInput}
							</span>
						)}
					</div>
					<div className="flex flex-none items-center gap-2">
						{detectedUrls.length > 0 && (
							<div className="flex flex-none items-center gap-2" data-testid="terminal-urls">
								{detectedUrls.map((url, index) => (
									<a
										key={`${url.url}-${index}`}
										href={url.url}
										target="_blank"
										rel="noopener noreferrer"
										data-testid="terminal-url-pill"
										title={url.url}
										className="inline-flex max-w-[160px] items-center gap-1 no-underline transition-colors hover:text-[var(--dsw-label-primary)]"
										style={{ color: "var(--dsw-label-secondary)", fontSize: "var(--dsh-ui-font-xs)" }}
									>
										<IconGlobeOutline14 size={12} aria-hidden="true" className="shrink-0" />
										<span className="truncate">{url.display}</span>
									</a>
								))}
							</div>
						)}
						<button
							type="button"
							data-testid="terminal-stop-btn"
							disabled={activeTerminal.state !== "running" || interruptingId === activeTerminal.id}
							title={t.terminalStopHint}
							className="inline-flex h-6 cursor-pointer items-center rounded-md px-2.5 transition-colors hover:bg-[var(--dsw-hover)] disabled:cursor-default disabled:opacity-45"
							style={{
								border: "1px solid var(--dsw-border-l2)",
								background: "transparent",
								color: "var(--dsw-label-secondary)",
								fontSize: "var(--dsh-ui-font-xs)",
								fontWeight: 500,
							}}
							onClick={() => void handleInterrupt(activeTerminal.id)}
						>
							{interruptingId === activeTerminal.id ? t.terminalInterrupting : t.terminalStop}
						</button>
					</div>
				</div>
			)}

			{panelError && activeTerminal && (
				<div
					className="hairline-b flex shrink-0 items-center justify-between gap-2 px-3 py-1.5"
					data-testid="terminal-panel-error"
					role="alert"
					style={{ color: "var(--dsw-danger)", fontSize: "var(--dsh-ui-font-xs)" }}
				>
					<span className="min-w-0 truncate">{panelError}</span>
					<button
						type="button"
						className="icon-btn flex-none"
						style={{ width: 20, height: 20 }}
						title={t.close}
						aria-label={t.close}
						onClick={() => setPanelError(null)}
					>
						<IconCloseOutline14 size={10} />
					</button>
				</div>
			)}

			<div ref={bodyRef} className="relative flex min-h-0 flex-1 flex-col">
				{!cwd ? (
					<div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center" style={{ color: "var(--dsw-label-caption)", fontSize: "var(--dsh-ui-font-xs)" }}>
						<IconTerminalOutline16 size={22} />
						<span>{t.terminalNoWorkspace}</span>
					</div>
				) : unavailable ? (
					<div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 text-center" data-testid="terminal-unavailable" style={{ color: "var(--dsw-label-caption)", fontSize: "var(--dsh-ui-font-xs)" }}>
						<IconTerminalOutline16 size={22} />
						<span style={{ color: "var(--dsw-label-primary)" }}>{t.terminalUnavailable}</span>
						{state.support?.reason && <span className="break-all opacity-80">{state.support.reason}</span>}
					</div>
				) : activeTerminal ? (
					<TerminalTab
						key={activeTerminal.id}
						terminalId={activeTerminal.id}
						scopeKey={scopeKey}
						onRestart={handleRestartTerminal}
					/>
				) : loading || creating ? (
					<div className="flex flex-1 items-center justify-center gap-2" style={{ color: "var(--dsw-label-caption)", fontSize: "var(--dsh-ui-font-xs)" }}>
						<span>{creating ? t.terminalStarting : t.panelLoading}</span>
					</div>
				) : (
					<div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 text-center" data-testid="terminal-empty">
						<IconTerminalOutline16 size={22} style={{ color: "var(--dsw-label-caption)" }} />
						<span style={{ color: "var(--dsw-label-caption)", fontSize: "var(--dsh-ui-font-xs)" }}>
							{panelError || t.terminalEmptyHint}
						</span>
						<button
							type="button"
							data-testid="terminal-empty-new-btn"
							disabled={creating}
							onClick={() => void spawnTerminal()}
							className="pw-chip cursor-pointer px-3 py-1.5"
							style={{ fontSize: 12 }}
						>
							{t.terminalNew}
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
