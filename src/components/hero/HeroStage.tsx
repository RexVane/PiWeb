"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { PiMark } from "@/components/PiMark";
import { useTypographyT } from "@/i18n-typography";
import {
	buildHeroSuggestions,
	getGreetingPeriod,
	resolveWorkspaceTitle,
	type HeroSuggestion,
	type HeroSuggestionCommand,
} from "./hero-suggestions";
import styles from "./HeroStage.module.css";

/** Recent session metadata displayed as an optional compact quick-resume strip. */
export interface HeroRecentSession {
	/** Absolute JSONL session path passed to `onOpenSession`. */
	path: string;
	/** Human-readable session title. */
	title: string;
	/** ISO timestamp or display string of last modification. */
	modified: string;
}

/** Props for the standalone Hero new-session stage. */
export interface HeroStageProps {
	/** Active workspace directory path, or the NO_WORKSPACE_CWD sentinel ("__no_workspace__"). */
	cwd: string;
	/** Optional display name for the active workspace; falls back to the folder basename. */
	workspaceName?: string;
	/** Slash commands/skills/templates available in the active context; templates and skills are prioritized as chips. */
	commands?: HeroSuggestionCommand[];
	/** Composer slot (e.g. DraftChatInput) wrapped with restrained ambient glow and focus elevation. */
	composer?: ReactNode;
	/** Called with the starter prompt text when a quick-start chip is clicked. */
	onPickSuggestion?: (prompt: string) => void;
	/** Optional recent sessions rendered as at most 3 compact links below the suggestion chips. */
	recentSessions?: HeroRecentSession[];
	/** Called with the session path when a recent session item is clicked. */
	onOpenSession?: (path: string) => void;
}

function SuggestionIcon({ kind }: { kind: HeroSuggestion["kind"] }) {
	if (kind === "template" || kind === "skill") {
		return (
			<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={styles.chipIcon}>
				{kind === "template" ? (
					<path d="M9.5 2.5 6.5 13.5M4.5 5.5 2 8l2.5 2.5M11.5 5.5 14 8l-2.5 2.5" />
				) : (
					<path d="M8 2.2 9.4 6l3.8 1.4L9.4 8.8 8 12.6 6.6 8.8 2.8 7.4 6.6 6Z" />
				)}
			</svg>
		);
	}
	return (
		<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={styles.chipIcon}>
			<path d="m6 4.5 4 3.5-4 3.5" />
		</svg>
	);
}

function RecentSessionIcon() {
	return (
		<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={styles.chipIcon}>
			<circle cx="8" cy="8" r="5.5" />
			<path d="M8 5v3.2l2.1 1.2" />
		</svg>
	);
}

/**
 * Redesigned Hero new-session stage with upward focal balance, restrained ambient glow,
 * workspace/time-of-day anchor, quick-start chips, and optional recent session links.
 */
export function HeroStage({
	cwd,
	workspaceName,
	commands,
	composer,
	onPickSuggestion,
	recentSessions,
	onOpenSession,
}: HeroStageProps) {
	const { t, lang } = useTypographyT();
	// Deterministic initial period avoids SSR hydration mismatch; effect syncs local clock on mount.
	const [period, setPeriod] = useState<"morning" | "afternoon" | "evening">("afternoon");
	useEffect(() => {
		setPeriod(getGreetingPeriod(new Date().getHours()));
	}, []);

	const activeWorkspace = resolveWorkspaceTitle(cwd, workspaceName);
	const greeting = period === "morning" ? t.greetingMorning : period === "evening" ? t.greetingEvening : t.greetingAfternoon;
	const heading = activeWorkspace ?? greeting;
	const subtitle = activeWorkspace ? t.subtitleWorkspace : t.subtitleNoWorkspace;

	const suggestions = useMemo(
		() => buildHeroSuggestions({ cwd, commands, lang, limit: 4 }),
		[cwd, commands, lang],
	);

	const visibleRecent = useMemo(
		() => (recentSessions ?? []).filter((item) => item.path && item.title).slice(0, 3),
		[recentSessions],
	);

	return (
		<div data-hero className={styles.stage}>
			<div className={styles.topSpacer} aria-hidden="true" />
			<div className={styles.center}>
				<header className={styles.brandAnchor}>
					<div className={styles.emblem}>
						<PiMark size={22} />
					</div>
					<div className={styles.titleRow}>
						<h1 className={styles.title}>{heading}</h1>
						{!activeWorkspace && <span className={styles.workspaceTag}>{t.noWorkspaceBadge}</span>}
					</div>
					<p className={styles.subtitle}>{subtitle}</p>
				</header>

				<div data-hero-composer className={styles.composerStage}>
					<div className={styles.ambientGlow} aria-hidden="true" />
					<div className={styles.composerFrame}>{composer}</div>
				</div>

				<div className={styles.chipsRow} role="group" aria-label={t.suggestionsAria}>
					{suggestions.map((chip) => (
						<button
							key={chip.id}
							type="button"
							className={styles.suggestionChip}
							data-kind={chip.kind}
							title={chip.description ?? chip.prompt.trim()}
							onClick={() => onPickSuggestion?.(chip.prompt)}
						>
							<SuggestionIcon kind={chip.kind} />
							<span className={styles.chipLabel}>{chip.label}</span>
						</button>
					))}
				</div>

				{visibleRecent.length > 0 && (
					<nav className={styles.recentStrip} aria-label={t.recentSessionsLabel}>
						<span className={styles.recentLabel}>{t.recentSessionsLabel}</span>
						{visibleRecent.map((session) => (
							<button
								key={session.path}
								type="button"
								className={styles.recentItem}
								title={session.title}
								onClick={() => onOpenSession?.(session.path)}
							>
								<RecentSessionIcon />
								<span className={styles.recentTitle}>{session.title}</span>
							</button>
						))}
					</nav>
				)}
			</div>
			<div className={styles.bottomSpacer} aria-hidden="true" />
		</div>
	);
}
