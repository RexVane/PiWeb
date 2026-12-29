"use client";

import { forwardRef, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
	IconAlertCircle14,
	IconSparkOutline14,
	IconTerminalOutline14,
} from "@/components/icons";
import { IconBoardGrid16 } from "@/components/workspace-menu/shell-header-icons";
import { useI18n } from "@/i18n";
import { useShellKettuT } from "@/i18n-shell-kettu";
import { createBorderGlowController, type BorderGlowController } from "@/lib/border-glow";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import {
	buildSessionIslandParts,
	extractRunningTools,
	isTerminalOngoing,
	type SessionIslandActivityId,
} from "@/lib/session-island";
import {
	refreshTerminalState,
	retainTerminalStream,
	subscribeTerminalResync,
	terminalsForScope,
	useTerminalStore,
} from "@/lib/terminal-client";
import { normalizeTerminalScopeKey } from "@/lib/terminal-types";
import css from "./SessionIslandToggle.module.css";

function Collapse({
	shown,
	className,
	partId,
	children,
}: {
	shown: boolean;
	className: string | undefined;
	partId?: SessionIslandActivityId;
	children: ReactNode;
}): ReactNode {
	return (
		<span
			className={`${css.collapse} ${className ?? ""}`}
			data-collapsed={shown ? undefined : ""}
			data-part-id={partId}
			aria-hidden="true"
		>
			<span>{children}</span>
		</span>
	);
}

function usePrefersReducedMotion(): boolean {
	const [reduced, setReduced] = useState(false);
	useEffect(() => {
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
		setReduced(mq.matches);
		const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
		if (typeof mq.addEventListener === "function") {
			mq.addEventListener("change", onChange);
			return () => mq.removeEventListener("change", onChange);
		}
		mq.addListener(onChange);
		return () => mq.removeListener(onChange);
	}, []);
	return reduced;
}

function renderPartIcon(id: SessionIslandActivityId): ReactNode {
	switch (id) {
		case "attention":
			return <IconAlertCircle14 size={14} />;
		case "background":
			return <IconTerminalOutline14 size={14} />;
		case "tools":
			return <IconSparkOutline14 size={14} />;
	}
}

export interface SessionIslandToggleProps {
	open: boolean;
	controlsId?: string;
	sessionKey: string;
	cwd: string;
	tools: Record<string, OverviewToolSnapshot>;
	attentionCount: number;
	onToggle: () => void;
	onPreload?: () => void;
}

export const SessionIslandToggle = forwardRef<HTMLButtonElement, SessionIslandToggleProps>(function SessionIslandToggle(
	{ open, controlsId, sessionKey, cwd, tools, attentionCount, onToggle, onPreload },
	ref,
) {
	const { t } = useI18n();
	const terminalState = useTerminalStore();
	const terminalScopeKey = normalizeTerminalScopeKey(sessionKey, cwd);
	const reducedMotion = usePrefersReducedMotion();

	// 维持终端事件流并拉取当前作用域终端，确保摘要收起、右侧抽屉关闭时会话岛仍能实时感知后台任务。
	useEffect(() => {
		if (typeof EventSource === "undefined") return;
		return retainTerminalStream(terminalScopeKey);
	}, [terminalScopeKey]);

	useEffect(() => {
		if (!terminalScopeKey) return;
		const sync = () => {
			void refreshTerminalState({ sessionPath: sessionKey, cwd, scopeKey: terminalScopeKey }).catch(() => {});
		};
		sync();
		return subscribeTerminalResync(sync);
	}, [terminalScopeKey, sessionKey, cwd]);

	const backgroundCount = useMemo(() => {
		if (!terminalScopeKey) return 0;
		return terminalsForScope(terminalState, terminalScopeKey).filter(isTerminalOngoing).length;
	}, [terminalState, terminalScopeKey]);

	const runningToolsCount = useMemo(() => extractRunningTools(tools).length, [tools]);

	const parts = useMemo(
		() =>
			buildSessionIslandParts({
				attentionCount,
				backgroundCount,
				runningToolsCount,
				labels: {
					attention: t.overviewIslandAttention,
					background: t.overviewBackgroundTasks,
					tools: t.overviewIslandRunningTools,
				},
			}),
		[attentionCount, backgroundCount, runningToolsCount, t.overviewIslandAttention, t.overviewBackgroundTasks, t.overviewIslandRunningTools],
	);

	const runningParts = useMemo(() => parts.filter((part) => part.count > 0), [parts]);
	const hasRunning = runningParts.length > 0;
	const summarized = hasRunning && !open;

	const glowRef = useRef<HTMLSpanElement>(null);
	const trackRef = useRef<HTMLSpanElement>(null);
	const glowControllerRef = useRef<BorderGlowController | null>(null);

	useEffect(() => {
		const glow = glowRef.current;
		const track = trackRef.current;
		if (!glow || !track) return;
		const controller = createBorderGlowController(glow, track, {
			head: css.beadHead,
			tail: css.beadTail,
		});
		glowControllerRef.current = controller;
		return () => {
			controller.dispose();
			glowControllerRef.current = null;
		};
	}, []);

	useEffect(() => {
		glowControllerRef.current?.setActive(hasRunning && !reducedMotion, reducedMotion);
	}, [hasRunning, reducedMotion]);

	const { t: shellT } = useShellKettuT();
	const runningSummary = runningParts.map((part) => `${part.title} ${part.count}`).join(t.overviewIslandSeparator);
	const ariaLabel = summarized ? `${shellT.boardLabel} ${runningSummary}` : shellT.boardLabel;
	const tooltip = summarized
		? `${shellT.boardToggleShow} · ${runningSummary}`
		: open
			? shellT.boardToggleHide
			: shellT.boardToggleShow;

	return (
		<button
			ref={ref}
			type="button"
			className={css.trigger}
			id="piweb-board-toggle"
			style={{ background: open ? "var(--dsw-active)" : undefined }}
			title={tooltip}
			aria-label={ariaLabel}
			aria-haspopup="dialog"
			aria-expanded={open}
			aria-controls={open ? controlsId : undefined}
			data-testid="overview-toggle"
			data-running={hasRunning ? "" : undefined}
			data-summarized={summarized ? "" : undefined}
			onMouseEnter={onPreload}
			onFocus={onPreload}
			onClick={onToggle}
		>
			<Collapse shown={!summarized} className={css.glyph}>
				<IconBoardGrid16 size={17} />
			</Collapse>
			{parts.map((part) => {
				const partShown = summarized && part.count > 0;
				const shownCount = part.count > 0 ? part.count : undefined;
				// 仅在存在其他并发活动时才收起标题，单独退出时整体平滑收拢避免标题先塌陷。
				const showTitle = runningParts.every((active) => active.id === part.id);
				return (
					<Collapse key={part.id} shown={partShown} className={css.part} partId={part.id}>
						<span className={css.icon}>{renderPartIcon(part.id)}</span>
						<Collapse shown={showTitle} className={css.title}>
							{part.title}
						</Collapse>
						<span
							className={css.count}
							style={{ "--digits": shownCount === undefined ? 0 : String(shownCount).length } as CSSProperties}
						>
							{shownCount !== undefined && <span key={shownCount}>{shownCount}</span>}
						</span>
					</Collapse>
				);
			})}
			<span ref={glowRef} className={css.glow} aria-hidden="true" data-testid="overview-island-glow">
				<span ref={trackRef} className={css.track} data-testid="overview-island-track" />
			</span>
		</button>
	);
});
