"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconAlertCircle14, IconCheckOutline14, IconCloseOutline14, IconRefreshOutline14, IconStopFill16, IconTerminalOutline14 } from "@/components/icons";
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
import { closeTerminalTab, fetchTerminalSnapshot } from "@/lib/terminal-client";
import type { TerminalInfo } from "@/lib/terminal-types";
import { IconHistoryClock14 } from "./BoardIcons";
import { BoardSection, type BoardSectionShellProps } from "./BoardSection";
import { StatusRow } from "./StatusRow";
import css from "./BoardPanel.module.css";

const STOP_ARM_MS = 4000;
const STOP_FAILED_MS = 4000;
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

/**
 * 卡片 3 — 终端卡片（无活跃/错误项默认收起约 50px 高）：
 * - 左「终端 ›」，右 小圆点 + 真实历史摘要；存在终端记录时显示「运行记录」按钮以展开查看已有记录；
 * - 展开查看活跃终端实时输出、两击确认停止、单层或次级「已结束 · N」抽屉，点击具体条目才用 onOpenTerminal(id) 打开。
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
	const [stopPhase, setStopPhase] = useState<{ id: string; state: "armed" | "failed" } | null>(null);
	const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());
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
		setStopPhase(null);
		setStoppingIds(new Set());
		setOutputLines({});
		setInlineHistoryOpen(false);
	}, [scopeKey]);

	useEffect(() => {
		if (!shell.open || activeTerminals.length === 0 || endedTerminals.length > 0) {
			setInlineHistoryOpen(false);
		}
	}, [shell.open, activeTerminals.length, endedTerminals.length]);

	useEffect(() => {
		if (!stopPhase) return;
		const delay = stopPhase.state === "armed" ? STOP_ARM_MS : STOP_FAILED_MS;
		const timer = setTimeout(() => {
			setStopPhase((cur) => (cur?.id === stopPhase.id && cur.state === stopPhase.state ? null : cur));
		}, delay);
		return () => clearTimeout(timer);
	}, [stopPhase]);

	useEffect(() => {
		if (stopPhase && stopPhase.state === "armed" && !activeTerminals.some((item) => item.id === stopPhase.id)) {
			setStopPhase(null);
		}
		if (stoppingIds.size > 0) {
			const alive = new Set(activeTerminals.map((item) => item.id));
			let changed = false;
			const next = new Set<string>();
			for (const id of stoppingIds) {
				if (alive.has(id)) next.add(id);
				else changed = true;
			}
			if (changed) setStoppingIds(next);
		}
	}, [activeTerminals, stopPhase, stoppingIds]);

	const executeStop = useCallback(
		(termId: string) => {
			setStopPhase(null);
			setStoppingIds((prev) => {
				const next = new Set(prev);
				next.add(termId);
				return next;
			});
			void closeTerminalTab(scopeKey, termId, { optimistic: false })
				.then(() => {
					if (!aliveRef.current) return;
					setStoppingIds((prev) => {
						if (!prev.has(termId)) return prev;
						const next = new Set(prev);
						next.delete(termId);
						return next;
					});
				})
				.catch(() => {
					if (!aliveRef.current) return;
					setStoppingIds((prev) => {
						const next = new Set(prev);
						next.delete(termId);
						return next;
					});
					setStopPhase({ id: termId, state: "failed" });
				});
		},
		[scopeKey],
	);

	const handleStopClick = useCallback(
		(term: TerminalInfo) => {
			if (stopPhase?.id === term.id && stopPhase.state === "armed") {
				executeStop(term.id);
				return;
			}
			setStopPhase({ id: term.id, state: "armed" });
		},
		[executeStop, stopPhase],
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

	const renderActiveRow = (term: TerminalInfo) => {
		const activeCmd = hasActiveCommand(term);
		const isStopping = stoppingIds.has(term.id);
		const isArmed = !isStopping && stopPhase?.id === term.id && stopPhase.state === "armed";
		const isFailedStop = !isStopping && stopPhase?.id === term.id && stopPhase.state === "failed";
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
					isStopping ? (
						<span className={css.stopNote} data-testid={`board-term-stopping-${term.id}`}>
							{t("termStopping")}
						</span>
					) : isFailedStop ? (
						<span className={`${css.stopNote} ${css.stopNoteError}`} data-testid={`board-term-stop-failed-${term.id}`}>
							{t("termStopFailed")}
						</span>
					) : (
						<button
							type="button"
							className={css.stopBtn}
							data-testid={`board-term-stop-${term.id}`}
							data-stop-state={isArmed ? "armed" : "idle"}
							aria-label={isArmed ? t("termStopConfirmTip") : `${t("termStop")} ${title}`}
							title={isArmed ? t("termStopConfirmTip") : t("termStop")}
							onClick={(event) => {
								event.stopPropagation();
								handleStopClick(term);
							}}
						>
							<IconStopFill16 size={10} aria-hidden="true" />
							<span>{isArmed ? t("termStopConfirm") : t("termStop")}</span>
						</button>
					)
				}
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
