// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { HeroStage } from "@/components/hero/HeroStage";
import {
	buildHeroSuggestions,
	getGreetingPeriod,
	resolveWorkspaceTitle,
} from "@/components/hero/hero-suggestions";
import { I18nProvider } from "@/i18n";
import { TYPOGRAPHY_HERO_DICTS } from "@/i18n-typography";
import { NO_WORKSPACE_CWD } from "@/lib/no-workspace";

afterEach(() => {
	cleanup();
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("hero-suggestions pure helpers", () => {
	it("classifies morning, afternoon, and evening hours cleanly", () => {
		expect(getGreetingPeriod(6)).toBe("morning");
		expect(getGreetingPeriod(11)).toBe("morning");
		expect(getGreetingPeriod(12)).toBe("afternoon");
		expect(getGreetingPeriod(17)).toBe("afternoon");
		expect(getGreetingPeriod(18)).toBe("evening");
		expect(getGreetingPeriod(2)).toBe("evening");
	});

	it("resolves workspace display titles across Windows/POSIX paths and scratch sentinel", () => {
		expect(resolveWorkspaceTitle(NO_WORKSPACE_CWD)).toBeNull();
		expect(resolveWorkspaceTitle("")).toBeNull();
		expect(resolveWorkspaceTitle("D:\\AIApp\\PiWeb")).toBe("PiWeb");
		expect(resolveWorkspaceTitle("/Users/dev/my-repo")).toBe("my-repo");
		expect(resolveWorkspaceTitle("D:\\AIApp\\PiWeb", "Custom Workspace")).toBe("Custom Workspace");
	});

	it("prioritizes templates before skills, ignores builtin/extension, and backfills to 4 chips", () => {
		const chips = buildHeroSuggestions({
			cwd: "/repo/app",
			lang: "en",
			commands: [
				{ name: "compact", desc: "Compact", kind: "builtin" },
				{ name: "deploy", desc: "Deploy ext", kind: "extension" },
				{ name: "skill:brainstorming", desc: "Brainstorm ideas", kind: "skill" },
				{ name: "review-pr", desc: "Review PR", kind: "template" },
			],
		});

		expect(chips).toHaveLength(4);
		expect(chips[0]).toMatchObject({
			id: "template:review-pr",
			label: "/review-pr",
			prompt: "/template:review-pr ",
			kind: "template",
		});
		expect(chips[1]).toMatchObject({
			id: "skill:brainstorming",
			label: "/brainstorming",
			prompt: "/skill:brainstorming ",
			kind: "skill",
		});
		expect(chips[2].kind).toBe("starter");
		expect(chips[3].kind).toBe("starter");
		expect(chips.some((c) => c.label.includes("compact") || c.label.includes("deploy"))).toBe(false);
	});

	it("deduplicates duplicate command names and switches backfill starters for scratch mode", () => {
		const chips = buildHeroSuggestions({
			cwd: NO_WORKSPACE_CWD,
			lang: "zh",
			commands: [
				{ name: "audit", desc: "First", kind: "template" },
				{ name: "template:audit", desc: "Duplicate", kind: "template" },
			],
		});
		expect(chips).toHaveLength(4);
		expect(chips[0].id).toBe("template:audit");
		expect(chips[1].label).toBe(TYPOGRAPHY_HERO_DICTS.zh.starterDraftCodeLabel);
		expect(chips[2].label).toBe(TYPOGRAPHY_HERO_DICTS.zh.starterExplainCodeLabel);
	});
});

describe("HeroStage component", () => {
	it("renders workspace title, composer slot with data-hero hooks, and triggers suggestion picks without API calls", () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
		const onPickSuggestion = vi.fn();

		const { container } = render(
			<HeroStage
				cwd="D:\\AIApp\\PiWeb"
				workspaceName="PiWeb"
				commands={[{ name: "review-diff", desc: "Review diff", kind: "template" }]}
				composer={<textarea aria-label="Prompt composer" placeholder="Ask anything" />}
				onPickSuggestion={onPickSuggestion}
			/>,
		);

		expect(container.querySelector("[data-hero]")).not.toBeNull();
		const composerSlot = container.querySelector("[data-hero-composer]");
		expect(composerSlot).not.toBeNull();
		expect(within(composerSlot as HTMLElement).getByLabelText("Prompt composer")).toBeTruthy();

		expect(screen.getByRole("heading", { level: 1, name: "PiWeb" })).toBeTruthy();
		expect(screen.getByText(TYPOGRAPHY_HERO_DICTS.zh.subtitleWorkspace)).toBeTruthy();

		const chipsGroup = screen.getByRole("group", { name: TYPOGRAPHY_HERO_DICTS.zh.suggestionsAria });
		const buttons = within(chipsGroup).getAllByRole("button");
		expect(buttons).toHaveLength(4);
		expect(buttons[0].textContent).toContain("/review-diff");

		fireEvent.click(buttons[0]);
		expect(onPickSuggestion).toHaveBeenCalledWith("/template:review-diff ");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("shows time-of-day greeting and scratch badge when no workspace is selected", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-30T09:15:00"));

		render(
			<I18nProvider initialLang="en">
				<HeroStage
					cwd={NO_WORKSPACE_CWD}
					composer={<div>Composer</div>}
				/>
			</I18nProvider>,
		);

		expect(screen.getByRole("heading", { level: 1, name: TYPOGRAPHY_HERO_DICTS.en.greetingMorning })).toBeTruthy();
		expect(screen.getByText(TYPOGRAPHY_HERO_DICTS.en.noWorkspaceBadge)).toBeTruthy();
		expect(screen.getByText(TYPOGRAPHY_HERO_DICTS.en.subtitleNoWorkspace)).toBeTruthy();
	});

	it("caps recent sessions strip at 3 items and invokes onOpenSession", () => {
		const onOpenSession = vi.fn();
		const recentSessions = [
			{ path: "/s/1.jsonl", title: "Session One", modified: "2026-12-30T10:00:00Z" },
			{ path: "/s/2.jsonl", title: "Session Two", modified: "2026-12-30T09:00:00Z" },
			{ path: "/s/3.jsonl", title: "Session Three", modified: "2026-12-30T08:00:00Z" },
			{ path: "/s/4.jsonl", title: "Session Four", modified: "2026-12-30T07:00:00Z" },
		];

		render(
			<HeroStage
				cwd="/repo/app"
				composer={<div>Composer</div>}
				recentSessions={recentSessions}
				onOpenSession={onOpenSession}
			/>,
		);

		const nav = screen.getByRole("navigation", { name: TYPOGRAPHY_HERO_DICTS.zh.recentSessionsLabel });
		const links = within(nav).getAllByRole("button");
		expect(links).toHaveLength(3);
		expect(screen.queryByText("Session Four")).toBeNull();

		fireEvent.click(links[1]);
		expect(onOpenSession).toHaveBeenCalledWith("/s/2.jsonl");
	});

	it("maintains full 5-locale dictionary parity across zh/en/zh-Hant/ja/ru", () => {
		const zhKeys = Object.keys(TYPOGRAPHY_HERO_DICTS.zh).sort();
		for (const lang of ["zh", "en", "zh-Hant", "ja", "ru"] as const) {
			const dict = TYPOGRAPHY_HERO_DICTS[lang] as Record<string, string>;
			expect(Object.keys(dict).sort(), `${lang} key parity`).toEqual(zhKeys);
			for (const key of zhKeys) {
				expect(dict[key], `${lang}.${key}`).toBeTruthy();
			}
		}
	});
});
