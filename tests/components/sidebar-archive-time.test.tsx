// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SessionSidebar } from "@/components/SessionSidebar";
import { I18nProvider } from "@/i18n";
import type { SessionListItem } from "@/hooks/usePiWeb";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-15T06:30:00.000Z");
const item = (path: string, name: string, modified = NOW - 3 * DAY): SessionListItem => ({
	path, name, cwd: "/work", firstMessage: "", messageCount: 1, streaming: false,
	created: new Date(NOW - 90 * DAY).toISOString(), modified: new Date(modified).toISOString(),
});
const shared = () => ({
	addedWorkspaces: ["/work"], currentPath: null, groupBy: "flat" as const, orderBy: "updated" as const,
	setGroupBy: vi.fn(), setOrderBy: vi.fn(), collapsed: false, onToggleCollapse: vi.fn(), onOpen: vi.fn(),
	onNew: vi.fn(), onNewInWorkspace: vi.fn(), onRename: vi.fn(async () => {}), onOpenSettings: vi.fn(), onAddWorkspace: vi.fn(),
});

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	localStorage.clear();
	sessionStorage.clear();
});

describe("sidebar archive display", () => {
	it("omits the sidebar archived drawer in favor of Settings while keeping update age on regular sessions", () => {
		const archived = item("/sessions/archive.jsonl", "archived history", NOW - 45 * DAY);
		const ordinary = item("/sessions/ordinary.jsonl", "ordinary history");
		const props = { ...shared(), sessions: [ordinary], archivedSessions: [archived], archivedPaths: [archived.path], archivedAt: { [archived.path]: NOW - 3 * DAY } };
		const view = render(<SessionSidebar {...props} />);
		expect(screen.queryByRole("button", { name: /^已归档/ })).toBeNull();
		expect(screen.queryByText("archived history")).toBeNull();
		expect(screen.getByText("3天前更新")).toBeTruthy();

		view.rerender(<I18nProvider initialLang="en"><SessionSidebar {...props} /></I18nProvider>);
		expect(screen.queryByRole("button", { name: /^Archived/ })).toBeNull();
		expect(screen.getByText("Updated 3d ago")).toBeTruthy();
	});

	it("shows plain archived label without duration on search results and current archived rows", () => {
		const archived = item("/sessions/search.jsonl", "archived body match");
		const view = render(
			<SessionSidebar
				{...shared()}
				sessions={[archived]}
				archivedPaths={[archived.path]}
				archivedAt={{ [archived.path]: NOW - 4 * DAY }}
				onSearchQuery={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByTitle("搜索"));
		fireEvent.change(screen.getByPlaceholderText("搜索会话..."), { target: { value: "body match" } });
		expect(screen.getByText("archived body match")).toBeTruthy();
		expect(screen.getByText("已归档")).toBeTruthy();
		expect(screen.queryByText("已归档 4天")).toBeNull();
		expect(screen.queryByText("3天前更新")).toBeNull();

		view.rerender(
			<I18nProvider initialLang="en">
				<SessionSidebar
					{...shared()}
					sessions={[archived]}
					currentPath={archived.path}
					archivedPaths={[archived.path]}
					archivedAt={{ [archived.path]: NOW - 2 * DAY }}
				/>
			</I18nProvider>,
		);
		expect(screen.getByText("Archived")).toBeTruthy();
		expect(screen.queryByText("Archived 2d ago")).toBeNull();
		expect(screen.getByRole("button", { name: "Unarchive" })).toBeTruthy();
	});
});
