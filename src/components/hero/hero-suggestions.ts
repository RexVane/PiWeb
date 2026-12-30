import { getTypographyDict } from "@/i18n-typography";
import type { Lang } from "@/lib/lang";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";

export interface HeroSuggestionCommand {
	name: string;
	desc: string;
	kind: "builtin" | "skill" | "template" | "extension";
	argumentHint?: string;
}

export interface HeroSuggestion {
	id: string;
	label: string;
	prompt: string;
	kind: "template" | "skill" | "starter";
	description?: string;
}

export interface BuildHeroSuggestionsOptions {
	cwd: string;
	commands?: HeroSuggestionCommand[];
	lang?: Lang;
	limit?: number;
}

/** Determine greeting bucket from a 24-hour clock value. */
export function getGreetingPeriod(hour: number): "morning" | "afternoon" | "evening" {
	if (hour >= 5 && hour < 12) return "morning";
	if (hour >= 12 && hour < 18) return "afternoon";
	return "evening";
}

/** Resolve display title for the active workspace, or null when in scratch/no-workspace mode. */
export function resolveWorkspaceTitle(cwd: string, workspaceName?: string): string | null {
	if (!cwd || !cwd.trim() || isNoWorkspaceSentinel(cwd)) return null;
	const explicit = workspaceName?.trim();
	if (explicit) return explicit;
	const segments = cwd.split(/[\\/]/).filter(Boolean);
	return segments.at(-1) ?? cwd.trim();
}

function normalizeCommandSuggestion(cmd: HeroSuggestionCommand): HeroSuggestion | null {
	const rawName = cmd.name.trim();
	if (!rawName) return null;
	if (cmd.kind === "template") {
		const shortName = rawName.replace(/^template:/, "");
		const qualified = rawName.startsWith("template:") ? rawName : `template:${rawName}`;
		return {
			id: `template:${shortName.toLowerCase()}`,
			label: `/${shortName}`,
			prompt: `/${qualified} `,
			kind: "template",
			description: cmd.desc?.trim() || undefined,
		};
	}
	if (cmd.kind === "skill") {
		const shortName = rawName.replace(/^skill:/, "");
		const qualified = rawName.startsWith("skill:") ? rawName : `skill:${rawName}`;
		return {
			id: `skill:${shortName.toLowerCase()}`,
			label: `/${shortName}`,
			prompt: `/${qualified} `,
			kind: "skill",
			description: cmd.desc?.trim() || undefined,
		};
	}
	return null;
}

/**
 * Generate 3–4 compact quick-start chips for HeroStage without network calls.
 * Prioritizes user templates, then skills, and smoothly backfills with coding starters.
 */
export function buildHeroSuggestions({
	cwd,
	commands = [],
	lang = "zh",
	limit = 4,
}: BuildHeroSuggestionsOptions): HeroSuggestion[] {
	const cap = Math.max(1, Math.min(4, Math.floor(limit)));
	const dict = getTypographyDict(lang);
	const out: HeroSuggestion[] = [];
	const seen = new Set<string>();

	const templates = commands.filter((c) => c.kind === "template");
	const skills = commands.filter((c) => c.kind === "skill");

	for (const cmd of [...templates, ...skills]) {
		if (out.length >= cap) break;
		const item = normalizeCommandSuggestion(cmd);
		if (!item || seen.has(item.id)) continue;
		seen.add(item.id);
		out.push(item);
	}

	const inWorkspace = Boolean(cwd && cwd.trim() && !isNoWorkspaceSentinel(cwd));
	const starters: HeroSuggestion[] = inWorkspace
		? [
				{ id: "starter:review", label: dict.starterReviewLabel, prompt: dict.starterReviewPrompt, kind: "starter" },
				{ id: "starter:arch", label: dict.starterArchLabel, prompt: dict.starterArchPrompt, kind: "starter" },
				{ id: "starter:debug", label: dict.starterDebugLabel, prompt: dict.starterDebugPrompt, kind: "starter" },
				{ id: "starter:plan", label: dict.starterPlanLabel, prompt: dict.starterPlanPrompt, kind: "starter" },
			]
		: [
				{ id: "starter:draft", label: dict.starterDraftCodeLabel, prompt: dict.starterDraftCodePrompt, kind: "starter" },
				{ id: "starter:explain", label: dict.starterExplainCodeLabel, prompt: dict.starterExplainCodePrompt, kind: "starter" },
				{ id: "starter:debug", label: dict.starterDebugLabel, prompt: dict.starterDebugPrompt, kind: "starter" },
				{ id: "starter:plan", label: dict.starterPlanLabel, prompt: dict.starterPlanPrompt, kind: "starter" },
			];

	for (const starter of starters) {
		if (out.length >= cap) break;
		if (seen.has(starter.id)) continue;
		seen.add(starter.id);
		out.push(starter);
	}

	return out;
}
