"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CustomSelect } from "@/components/CustomSelect";
import { IconCloseOutline14, IconPlusOutline16, IconTerminalOutline16 } from "@/components/icons";
import { TerminalTab } from "@/components/TerminalTab";
import { useI18n } from "@/i18n";
import {
	closeTerminalTab,
	createTerminalTab,
	getTerminalClientState,
	refreshTerminalState,
	retainTerminalStream,
	setActiveTerminalId,
	terminalsForScope,
	useTerminalStore,
} from "@/lib/terminal-client";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";

function estimateDimensions(container: HTMLDivElement | null): { cols: number; rows: number } {
	if (!container) return { cols: 80, rows: 24 };
	const width = container.clientWidth;
	const height = container.clientHeight;
	if (!width || !height) return { cols: 80, rows: 24 };
	return {
		cols: Math.max(20, Math.min(240, Math.floor((width - 16) / 7.8))),
		rows: Math.max(6, Math.min(120, Math.floor((height - 16) / 18))),
	};
}

/**
 * Interactive PTY terminal workspace inside the right drawer.
 * Switching drawer sections keeps running shells alive; closing a terminal tab
 * explicitly kills its backing PTY shell on the host.
 */
export function TerminalPanel({
	cwd,
	sessionPath,
	onClose,
	onError,
}: {
	cwd: string;
	sessionPath: string;
	onClose: () => void;
	onError?: (message: string) => void;
}) {
	const { t } = useI18n();
	const state = useTerminalStore();
	const scopeKey = normalizeTerminalScopeKey(sessionPath, cwd);
	const terminals = terminalsForScope(state, scopeKey);
	const activeId = state.activeIdByScope[scopeKey];
	const activeTerminal = terminals.find((item) => item.id === activeId) ?? terminals[0] ?? null;

	const bodyRef = useRef<HTMLDivElement | null>(null);
	const onErrorRef = useRef(onError);
	onErrorRef.current = onError;
	const autoOpenedScopeRef = useRef<string | null>(null);

	const [loading, setLoading] = useState(true);
	const [creating, setCreating] = useState(false);
	const [selectedShellPath, setSelectedShellPath] = useState("");
	const [panelError, setPanelError] = useState<string | null>(null);

	useEffect(() => retainTerminalStream(), []);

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
				shellPath: shellOverride || selectedShellPath || state.defaultShell?.path || undefined,
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : t.terminalFailed;
			setPanelError(message);
			onErrorRef.current?.(message);
		} finally {
			setCreating(false);
		}
	}, [cwd, scopeKey, sessionPath, selectedShellPath, state.defaultShell?.path, t.terminalFailed]);

	useEffect(() => {
		if (!scopeKey) {
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setPanelError(null);
		void (async () => {
			try {
				const data = await refreshTerminalState({ sessionPath, cwd, scopeKey });
				if (cancelled) return;
				if (!selectedShellPath && data.defaultShell?.path) {
					setSelectedShellPath(data.defaultShell.path);
				}
				const suppressed = getTerminalClientState().suppressedAutoOpenByScope[scopeKey];
				if (
					data.terminals.length === 0
					&& data.support.available
					&& cwd
					&& !suppressed
					&& autoOpenedScopeRef.current !== scopeKey
				) {
					autoOpenedScopeRef.current = scopeKey;
					const { cols, rows } = estimateDimensions(bodyRef.current);
					await createTerminalTab({
						scopeKey,
						sessionPath,
						cwd,
						cols,
						rows,
						shellPath: data.defaultShell?.path || undefined,
					});
				}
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
	}, [scopeKey, sessionPath, cwd, selectedShellPath, t.terminalFailed]);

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

	const handleRestartTerminal = useCallback(async (oldId: string) => {
		try {
			await closeTerminalTab(scopeKey, oldId);
		} catch {
			// Best effort release of exited/stale handle before creating replacement.
		}
		await spawnTerminal();
	}, [scopeKey, spawnTerminal]);

	const unavailable = state.support !== null && !state.support.available;
	const shellOptions = state.shells;
	const displayCwd = activeTerminal?.cwd || cwd;
	const cwdParts = displayCwd ? displayCwd.split(/[\\/]/).filter(Boolean) : [];
	const shortCwd = cwdParts.length > 0 ? cwdParts.slice(-2).join("/") : displayCwd;

	return (
		<div className="flex h-full min-h-0 flex-col" data-testid="terminal-panel">
			<div className="hairline-b flex shrink-0 items-center gap-1.5 px-4 py-2.5">
				<div className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-hidden">
					<span className="flex-none" style={{ fontSize: 13.5, fontWeight: 600 }}>
						{t.terminalPanel}
					</span>
					{shortCwd && (
						<span
							data-testid="terminal-cwd"
							title={displayCwd}
							className="min-w-0 truncate font-mono"
							style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}
						>
							{shortCwd}
						</span>
					)}
				</div>
				{shellOptions.length > 1 && cwd && !unavailable && (
					<CustomSelect
						aria-label={t.terminalDefaultShell}
						data-testid="terminal-shell-select"
						size="xs"
						align="right"
						value={selectedShellPath || state.defaultShell?.path || shellOptions[0]!.path}
						onChange={setSelectedShellPath}
						options={shellOptions.map((sh) => ({ value: sh.path, label: sh.name }))}
						className="max-w-[96px] shrink-0"
					/>
				)}
				<button
					type="button"
					className="icon-btn flex-none"
					style={{ width: 26, height: 26 }}
					disabled={!cwd || unavailable || creating}
					title={t.terminalNew}
					aria-label={t.terminalNew}
					data-testid="terminal-new-btn"
					onClick={() => void spawnTerminal()}
				>
					<IconPlusOutline16 size={14} />
				</button>
				<button
					type="button"
					className="icon-btn flex-none"
					style={{ width: 26, height: 26 }}
					title={t.close}
					aria-label={t.close}
					data-testid="terminal-panel-close"
					onClick={onClose}
				>
					<IconCloseOutline14 size={14} />
				</button>
			</div>

			{terminals.length > 0 && (
				<div
					className="hairline-b flex shrink-0 items-center gap-1 overflow-x-auto px-2 py-1"
					role="tablist"
					aria-label={t.terminalPanel}
					data-testid="terminal-tabs"
				>
					{terminals.map((term, index) => {
						const active = activeTerminal?.id === term.id;
						const label = terminals.filter((item) => item.title === term.title).length > 1
							? `${term.title} · ${index + 1}`
							: term.title;
						return (
							<div
								key={term.id}
								className="group inline-flex max-w-[160px] shrink-0 items-center gap-1 rounded-md pl-2 pr-1 py-1 transition-colors"
								style={{
									background: active ? "var(--dsw-active)" : "transparent",
									color: active ? "var(--dsw-label-primary)" : "var(--dsw-label-secondary)",
									fontSize: 12,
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
									<span className="truncate font-medium">{label}</span>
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
									className="icon-btn flex-none opacity-70 hover:opacity-100"
									style={{ width: 18, height: 18 }}
								>
									<IconCloseOutline14 size={10} />
								</button>
							</div>
						);
					})}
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
				) : loading ? (
					<div className="flex flex-1 items-center justify-center gap-2" style={{ color: "var(--dsw-label-caption)", fontSize: "var(--dsh-ui-font-xs)" }}>
						<span>{t.terminalStarting}</span>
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
