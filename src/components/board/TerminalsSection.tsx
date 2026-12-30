"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	IconAlertCircle14,
	IconCheckOutline14,
	IconCloseOutline14,
	IconGlobeOutline14,
	IconRefreshOutline14,
	IconStopFill16,
	IconTerminalOutline14,
} from "@/components/icons";
import { useI18n } from "@/i18n";
import { useBoardT } from "@/i18n-board";
import type { BoardPanelProps } from "@/lib/contracts/kettu-refresh";
import {
	buildTerminalsRollup,
	hasActiveCommand,
	isTerminalFailed,
	lastMeaningfulLine,
	type TerminalPartitionResult,
} from "@/lib/kettu-board-client";
import { formatElapsedDuration, type DurationFormatLabels } from "@/lib/session-island";
import { closeTerminalTab, fetchTerminalSnapshot, interruptTerminal } from "@/lib/terminal-client";
import type { TerminalInfo } from "@/lib/terminal-types";
import { IconHistoryClock14 } from "./BoardIcons";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import { StatusRow } from "./StatusRow";
import css from "./BoardPanel.module.css";

/** 关闭标签并结束进程的二次确认窗口。 */
const CLOSE_ARM_MS = 4000;
const CLOSE_FAILED_MS = 4000;
const INTERRUPT_FAILED_MS = 4000;
/** 有前台活跃命令的终端快照轮询间隔。 */
const SNAPSHOT_ACTIVE_MS = 5000;
/** 空闲 shell 的终端快照轮询间隔。 */
const SNAPSHOT_IDLE_MS = 12000;

export interface TerminalsSectionProps {
	shell: BoardSectionShellProps;
	partition: TerminalPartitionResult;
	scopeKey: string;
	active: boolean;
	now: number;
	durationLabels: DurationFormatLabels;
	onOpenTerminal?: BoardPanelProps["onOpenTerminal"];
	onOpenDrawerSection?: BoardPanelProps["onOpenDrawerSection"];
}

function withoutId(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
	if (!set.has(id)) return set;
	const next = new Set(set);
	next.delete(id);
	return next;
}

/**
 * 卡片 3 — 终端卡片（无活跃/错误项默认收起约 50px 高）：
 * - 左「终端 ›」，右 小圆点 + 真实历史摘要；存在终端记录时显示「运行记录」按钮以展开查看已有记录；
 * - 展开查看活跃终端实时输出；「停止」只发送 Ctrl+C（interruptTerminal），不关闭标签；
 *   「关闭」走两击确认后调用 closeTerminalTab 结束进程并移除标签；
 * - 行内展示检测到的本地 URL 与智能体启动徽标，点击具体条目用 onOpenTerminal(id) 打开。
 */
export const TerminalsSection = memo(function TerminalsSection({
	shell,
	partition,
	scopeKey,
	active,
	now,
	durationLabels,
	onOpenTerminal,
}: TerminalsSectionProps) {
	const { t } = useBoardT();
	const { t: baseT } = useI18n();
	const [closePhase, setClosePhase] = useState<{ id: string; state: "armed" | "failed" } | null>(null);
	const [closingIds, setClosingIds] = useState<ReadonlySet<string>>(() => new Set());
	const [interruptingIds, setInterruptingIds] = useState<ReadonlySet<string>>(() => new Set());
	const [interruptFailedIds, setInterruptFailedIds] = useState<ReadonlySet<string>>(() => new Set());
	const [outputLines, setOutputLines] = useState<Record<string, string>>({});
	const [inlineHistoryOpen, setInlineHistoryOpen] = useState(false);
	const aliveRef = useRef(true);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	const { active: activeTerminals, folded: endedTerminals, singleLayer, hasMore, failedCount } = partition;

	useEffect(() => {
		setClosePhase(null);
		setClosingIds(new Set());
		setInterruptingIds(new Set());
		setInterruptFailedIds(new Set());
		setOutputLines({});
		setInlineHistoryOpen(false);
	}, [scopeKey]);

	useEffect(() => {
		if (!shell.open || activeTerminals.length === 0 || endedTerminals.length > 0) {
			setInlineHistoryOpen(false);
		}
	}, [shell.open, activeTerminals.length, endedTerminals.length]);

	useEffect(() => {
		if (!closePhase) return;
		const delay = closePhase.state === "armed" ? CLOSE_ARM_MS : CLOSE_FAILED_MS;
		const timer = setTimeout(() => {
			setClosePhase((cur) => (cur?.id === closePhase.id && cur.state === closePhase.state ? null : cur));
		}, delay);
		return () => clearTimeout(timer);
	}, [closePhase]);

	useEffect(() => {
		if (interruptFailedIds.size === 0) return;
		const timer = setTimeout(() => {
			setInterruptFailedIds(new Set());
		}, INTERRUPT_FAILED_MS);
		return () => clearTimeout(timer);
	}, [interruptFailedIds]);

	useEffect(() => {
		if (closePhase && closePhase.state === "armed" && !activeTerminals.some((item) => item.id === closePhase.id)) {
			setClosePhase(null);
		}
		if (closingIds.size > 0) {
			const alive = new Set(activeTerminals.map((item) => item.id));
			let changed = false;
			const next = new Set<string>();
			for (const id of closingIds) {
				if (alive.has(id)) next.add(id);
				else changed = true;
			}
			if (changed) setClosingIds(next);
		}
		if (interruptingIds.size > 0 || interruptFailedIds.size > 0) {
			const alive = new Set(activeTerminals.map((item) => item.id));
			const nextBusy = new Set<string>();
			for (const id of interruptingIds) if (alive.has(id)) nextBusy.add(id);
			if (nextBusy.size !== interruptingIds.size) setInterruptingIds(nextBusy);
			const nextFailed = new Set<string>();
			for (const id of interruptFailedIds) if (alive.has(id)) nextFailed.add(id);
			if (nextFailed.size !== interruptFailedIds.size) setInterruptFailedIds(nextFailed);
		}
	}, [activeTerminals, closePhase, closingIds, interruptingIds, interruptFailedIds]);

	/** 破坏性关闭：结束底层的 shell 进程并移除标签，必须二次确认。 */
	const executeClose = useCallback(
		(termId: string) => {
			setClosePhase(null);
			setClosingIds((prev) => {
				const next = new Set(prev);
				next.add(termId);
				return next;
			});
			void closeTerminalTab(scopeKey, termId, { optimistic: false })
				.then(() => {
					if (!aliveRef.current) return;
					setClosingIds((prev) => withoutId(prev, termId));
				})
				.catch(() => {
					if (!aliveRef.current) return;
					setClosingIds((prev) => withoutId(prev, termId));
					setClosePhase({ id: termId, state: "failed" });
				});
		},
		[scopeKey],
	);

	const handleCloseClick = useCallback(
		(term: TerminalInfo) => {
			if (closePhase?.id === term.id && closePhase.state === "armed") {
				executeClose(term.id);
				return;
			}
			setClosePhase({ id: term.id, state: "armed" });
		},
		[executeClose, closePhase],
	);

	/** 停止：发送 Ctrl+C 中断当前命令，终端标签与 shell 保持存活。 */
	const handleInterruptClick = useCallback(
		(term: TerminalInfo) => {
			if (term.state !== "running") return;
			setInterruptFailedIds((prev) => withoutId(prev, term.id));
			setInterruptingIds((prev) => {
				if (prev.has(term.id)) return prev;
				const next = new Set(prev);
				next.add(term.id);
				return next;
			});
			void interruptTerminal(scopeKey, term.id)
				.then(() => {
					if (!aliveRef.current) return;
					setInterruptingIds((prev) => withoutId(prev, term.id));
				})
				.catch(() => {
					if (!aliveRef.current) return;
					setInterruptingIds((prev) => withoutId(prev, term.id));
					setInterruptFailedIds((prev) => {
						const next = new Set(prev);
						next.add(term.id);
						return next;
					});
				});
		},
		[scopeKey],
	);

	const ongoingKey = useMemo(
		() => activeTerminals.map((term) => `${term.id}:${hasActiveCommand(term) ? "a" : "i"}`).join("|"),
		[activeTerminals],
	);
	const sectionOpen = shell.open;
	useEffect(() => {
		if (!sectionOpen || !active || !ongoingKey) return;
		let cancelled = false;
		const timers: ReturnType<typeof setInterval>[] = [];
		const entries = ongoingKey.split("|").map((item) => {
			const [id, kind] = item.split(":");
			return { id: id ?? "", activeCmd: kind === "a" };
		});
		const fetchOne = async (id: string) => {
			if (!id) return;
			try {
				const snapshot = await fetchTerminalSnapshot(id);
				if (cancelled) return;
				const line = lastMeaningfulLine(snapshot?.screen ?? "");
				setOutputLines((prev) => (prev[id] === line ? prev : { ...prev, [id]: line }));
			} catch {
				/* 快照拉取失败时保留上一行输出 */
			}
		};
		for (const entry of entries) {
			void fetchOne(entry.id);
			timers.push(
				setInterval(() => {
					if (typeof document !== "undefined" && document.hidden) return;
					void fetchOne(entry.id);
				}, entry.activeCmd ? SNAPSHOT_ACTIVE_MS : SNAPSHOT_IDLE_MS),
			);
		}
		return () => {
			cancelled = true;
			for (const timer of timers) clearInterval(timer);
		};
	}, [sectionOpen, active, ongoingKey]);

	const { open: shellOpen, drawerOpen: shellDrawerOpen, onToggleOpen, onToggleDrawer } = shell;
	const hasRecords = activeTerminals.length > 0 || endedTerminals.length > 0;
	const historyExpanded = hasMore
		? shellOpen && shellDrawerOpen
		: singleLayer
			? shellOpen
			: shellOpen && inlineHistoryOpen;

	const toggleTerminalHistory = useCallback(() => {
		if (!hasRecords) return;
		if (hasMore) {
			if (!shellOpen) {
				onToggleOpen();
				if (!shellDrawerOpen) onToggleDrawer();
				return;
			}
			onToggleDrawer();
			return;
		}
		if (singleLayer) {
			onToggleOpen();
			return;
		}
		if (!shellOpen) {
			onToggleOpen();
			return;
		}
		setInlineHistoryOpen((prev) => !prev);
	}, [hasMore, hasRecords, onToggleDrawer, onToggleOpen, shellDrawerOpen, shellOpen, singleLayer]);

	const rollup = buildTerminalsRollup(
		{ activeCount: activeTerminals.length, endedCount: endedTerminals.length },
		{ idle: t("rollupTerminalsIdle"), running: t("rollupRunning"), ended: t("rollupEnded") },
	);
	const rollupDot = activeTerminals.length > 0 ? "live" : failedCount > 0 ? "danger" : endedTerminals.length > 0 ? "green" : "muted";

	const historyButton = hasRecords ? (
		<button
			type="button"
			className={css.headerIconBtn}
			data-testid="board-term-history"
			aria-expanded={historyExpanded}
			title={t("terminalHistoryAction")}
			aria-label={t("terminalHistoryAction")}
			onClick={toggleTerminalHistory}
		>
			<IconHistoryClock14 size={13} aria-hidden="true" />
		</button>
	) : undefined;

	/** 检测到的本地 URL 与智能体启动徽标（仅真实存在时渲染）。 */
	const renderMeta = (term: TerminalInfo) => {
		const urls = term.urls ?? [];
		const launcher = term.launchedBy;
		const agentLabel = launcher?.kind === "agent"
			? (launcher.label || launcher.provider || launcher.modelId || "").trim()
			: "";
		const isAgent = launcher?.kind === "agent";
		if (urls.length === 0 && !isAgent) return undefined;
		return (
			<div
				data-testid={`board-term-meta-${term.id}`}
				style={{
					position: "relative",
					zIndex: 2,
					display: "flex",
					alignItems: "center",
					gap: 5,
					minWidth: 0,
					pointerEvents: "auto",
				}}
			>
				{isAgent && (
					<span
						data-testid={`board-term-agent-${term.id}`}
						title={baseT.terminalLaunchedByAgent.replace("{label}", agentLabel || baseT.terminalAgentFallback)}
						style={{
							flex: "none",
							display: "inline-flex",
							alignItems: "center",
							height: 16,
							padding: "0 6px",
							borderRadius: 999,
							background: "color-mix(in srgb, var(--dsw-accent) 12%, transparent)",
							color: "var(--dsw-accent)",
							fontSize: 10,
							fontWeight: 600,
							whiteSpace: "nowrap",
						}}
					>
						{agentLabel ? `${baseT.terminalAgentBadge} · ${agentLabel}` : baseT.terminalAgentBadge}
					</span>
				)}
				{urls.map((url, index) => (
					<a
						key={`${url.url}-${index}`}
						href={url.url}
						target="_blank"
						rel="noopener noreferrer"
						data-testid={index === 0 ? `board-term-url-${term.id}` : `board-term-url-${term.id}-${index}`}
						title={url.url}
						onClick={(event) => event.stopPropagation()}
						style={{
							flex: "0 1 auto",
							display: "inline-flex",
							alignItems: "center",
							gap: 3,
							minWidth: 0,
							maxWidth: "100%",
							height: 16,
							padding: "0 6px",
							borderRadius: 999,
							background: "var(--dsw-hover)",
							color: "var(--dsw-accent)",
							fontSize: 10.5,
							textDecoration: "none",
							whiteSpace: "nowrap",
						}}
					>
						<IconGlobeOutline14 size={10} aria-hidden="true" style={{ flex: "none" }} />
						<span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{url.display}</span>
					</a>
				))}
			</div>
		);
	};

	const renderActiveRow = (term: TerminalInfo) => {
		const activeCmd = hasActiveCommand(term);
		const isClosing = closingIds.has(term.id);
		const isCloseArmed = !isClosing && closePhase?.id === term.id && closePhase.state === "armed";
		const isCloseFailed = !isClosing && closePhase?.id === term.id && closePhase.state === "failed";
		const isInterrupting = interruptingIds.has(term.id);
		const isInterruptFailed = interruptFailedIds.has(term.id);
		const elapsed = typeof term.startedAt === "number" ? formatElapsedDuration(now - term.startedAt, durationLabels) : undefined;
		const output = outputLines[term.id] ?? "";
		const title = activeCmd && term.processName ? term.processName : term.title || term.shell.name;
		const subtitleText = output || term.shell.name;
		return (
			<StatusRow
				key={term.id}
				testId="board-term-active"
				icon={activeCmd ? <IconRefreshOutline14 size={13} /> : <IconTerminalOutline14 size={13} />}
				iconTone={activeCmd ? "info" : "neutral"}
				spin={activeCmd}
				title={title}
				subinfo={term.pid ? `PID ${term.pid}` : undefined}
				metric={elapsed}
				label={activeCmd ? t("termRunning") : t("termIdle")}
				labelTone={activeCmd ? "info" : "neutral"}
				subtitle={
					<span
						className={`${css.subtitleText} ${css.subtitleMono}`}
						title={output || term.cwd}
						data-testid={`board-term-output-${term.id}`}
					>
						{subtitleText}
					</span>
				}
				trailing={
					isClosing ? (
						<span className={css.stopNote} data-testid={`board-term-closing-${term.id}`}>
							{baseT.terminalClosing}
						</span>
					) : (
						<>
							{isInterruptFailed ? (
								<span
									className={`${css.stopNote} ${css.stopNoteError}`}
									data-testid={`board-term-stop-failed-${term.id}`}
								>
									{baseT.terminalStopFailed}
								</span>
							) : (
								<button
									type="button"
									className={css.stopBtn}
									data-testid={`board-term-stop-${term.id}`}
									data-stop-state={isInterrupting ? "stopping" : "idle"}
									disabled={term.state !== "running" || isInterrupting}
									aria-label={isInterrupting ? baseT.terminalInterrupting : `${baseT.terminalStop} ${title}`}
									title={baseT.terminalStopHint}
									onClick={(event) => {
										event.stopPropagation();
										handleInterruptClick(term);
									}}
								>
									<IconStopFill16 size={9} aria-hidden="true" />
									<span>{isInterrupting ? baseT.terminalInterrupting : baseT.terminalStop}</span>
								</button>
							)}
							{isCloseFailed ? (
								<span
									className={`${css.stopNote} ${css.stopNoteError}`}
									data-testid={`board-term-close-failed-${term.id}`}
								>
									{baseT.terminalCloseFailed}
								</span>
							) : (
								<button
									type="button"
									className={css.stopBtn}
									data-testid={`board-term-close-${term.id}`}
									data-stop-state={isCloseArmed ? "armed" : "idle"}
									data-close-state={isCloseArmed ? "armed" : "idle"}
									aria-label={isCloseArmed ? baseT.terminalCloseConfirmTip : `${baseT.terminalCloseTab} ${title}`}
									title={isCloseArmed ? baseT.terminalCloseConfirmTip : baseT.terminalCloseTab}
									onClick={(event) => {
										event.stopPropagation();
										handleCloseClick(term);
									}}
								>
									<IconCloseOutline14 size={9} aria-hidden="true" />
									<span>{isCloseArmed ? baseT.terminalCloseConfirm : baseT.terminalCloseAction}</span>
								</button>
							)}
						</>
					)
				}
				subother={renderMeta(term)}
				onClick={onOpenTerminal ? () => onOpenTerminal(term.id) : undefined}
				clickLabel={`${t("openTerminal")}: ${title}`}
			/>
		);
	};

	const renderEndedRow = (term: TerminalInfo) => {
		const failed = isTerminalFailed(term);
		const label =
			term.state === "exited"
				? failed
					? t("termExitedCode", { code: term.exitCode ?? 0 })
					: t("statusDone")
				: t("statusFailed");
		const title = term.title || term.shell.name;
		return (
			<StatusRow
				key={term.id}
				testId="board-term-ended"
				icon={failed ? <IconAlertCircle14 size={12} /> : <IconCheckOutline14 size={12} />}
				iconTone={failed ? "danger" : "neutral"}
				title={title}
				subinfo={term.pid ? `PID ${term.pid}` : undefined}
				label={label}
				labelTone={failed ? "danger" : "neutral"}
				subtitle={
					<span className={`${css.subtitleText} ${css.subtitleMono}`} title={term.error || term.cwd || title}>
						{term.error || term.cwd || term.shell.name}
					</span>
				}
				subother={renderMeta(term)}
				onClick={onOpenTerminal ? () => onOpenTerminal(term.id) : undefined}
				clickLabel={`${t("openTerminal")}: ${title}`}
			/>
		);
	};

	const emptyState = (
		<div className={css.empty} data-testid="board-terminals-empty">
			{t("terminalsEmpty")}
		</div>
	);

	return (
		<BoardSection
			id="terminals"
			index={shell.index}
			title={t("sectionTerminals")}
			open={shell.open}
			onToggleOpen={shell.onToggleOpen}
			rollup={rollup}
			rollupDot={rollupDot}
			headerAction={historyButton}
			remainingCount={hasMore ? endedTerminals.length : 0}
			remainingHasFailure={failedCount > 0}
			moreLabel={t("moreEnded")}
			moreTitle={t("sectionHasFailed")}
			drawerOpen={shell.drawerOpen}
			onToggleDrawer={shell.onToggleDrawer}
			drawerContent={hasMore ? endedTerminals.map(renderEndedRow) : undefined}
			dragging={shell.dragging}
			dropPosition={shell.dropPosition}
			onDragStart={shell.onDragStart}
			onDragEnd={shell.onDragEnd}
			onDragOver={shell.onDragOver}
			onDragLeave={shell.onDragLeave}
			onDrop={shell.onDrop}
			gripRef={shell.gripRef}
			onGripKeyDown={shell.onGripKeyDown}
			gripLabel={t("sectionDragHint")}
			toggleLabel={t("sectionToggle", { section: t("sectionTerminals") })}
			hasFailedLabel={t("sectionHasFailed")}
		>
			{singleLayer ? (
				endedTerminals.map(renderEndedRow)
			) : activeTerminals.length > 0 ? (
				<>
					{activeTerminals.map(renderActiveRow)}
					{endedTerminals.length === 0 && inlineHistoryOpen && (
						<div className={css.moreBlock} data-testid="board-term-history-empty">
							<div className={css.termHistoryNote}>
								<span className={css.empty}>{t("terminalHistoryEmpty")}</span>
								<button
									type="button"
									className={css.termHistoryClose}
									data-testid="board-term-history-close"
									title={t("terminalHistoryClose")}
									aria-label={t("terminalHistoryClose")}
									onClick={() => setInlineHistoryOpen(false)}
								>
									<IconCloseOutline14 size={11} aria-hidden="true" />
								</button>
							</div>
						</div>
					)}
				</>
			) : (
				emptyState
			)}
		</BoardSection>
	);
});
