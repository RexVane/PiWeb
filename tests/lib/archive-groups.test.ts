/**
 * 归档管理的分组视图：按项目归组、已移除标记、未归类、搜索、排序与项目筛选。
 */
import { describe, expect, it } from "vitest";
import {
	UNGROUPED_ARCHIVE_KEY,
	archiveSessionTitle,
	archiveSortTime,
	archiveWorkspaceName,
	buildArchiveGroups,
} from "@/lib/archive-groups";
import type { SessionSummary } from "@/lib/types";

const session = (path: string, title: string, cwd: string, modified: string, created = "2026-01-01T00:00:00.000Z"): SessionSummary => ({
	path, name: title, cwd, created, modified, messageCount: 2, firstMessage: title,
});

const PIWEB = "D:\\proj\\PiWeb";
const GONE = "/srv/gone";
const sessions = [
	session("/s/b.jsonl", "Beta", PIWEB, "2026-12-05T10:00:00.000Z", "2026-10-01T10:00:00.000Z"),
	session("/s/a.jsonl", "Alpha", PIWEB, "2026-12-01T10:00:00.000Z", "2026-11-01T10:00:00.000Z"),
	session("/s/g.jsonl", "Gamma", GONE, "2026-11-20T10:00:00.000Z", "2026-02-01T00:00:00.000Z"),
	session("/s/l.jsonl", "Loose end", "", "2026-09-20T10:00:00.000Z", "2026-03-01T00:00:00.000Z"),
];
const options = { aliases: { [PIWEB]: "PiWeb Dev" }, removedWorkspaces: [GONE] };

describe("buildArchiveGroups", () => {
	it("groups sessions by project, preferring aliases and marking removed workspaces", () => {
		const groups = buildArchiveGroups(sessions, options);
		expect(groups.map((group) => [group.name, group.removed, group.sessions.length])).toEqual([
			["PiWeb Dev", false, 2],
			["gone", true, 1],
			["", false, 1],
		]);
		expect(groups[2].key).toBe(UNGROUPED_ARCHIVE_KEY);
		expect(groups[2].cwd).toBe("");
	});

	it("sorts groups by their newest session and sessions by the chosen time", () => {
		const byUpdated = buildArchiveGroups(sessions, { ...options, sort: "updated" });
		expect(byUpdated[0].sessions.map((row) => row.title)).toEqual(["Beta", "Alpha"]);
		expect(archiveSortTime(byUpdated[0].sessions[0], "updated")).toBe("2026-12-05T10:00:00.000Z");

		const byCreated = buildArchiveGroups(sessions, { ...options, sort: "created" });
		expect(byCreated[0].sessions.map((row) => row.title)).toEqual(["Alpha", "Beta"]);
		// 组间也按同一种时间排：按创建时间看，最早创建的 Gamma 所在的 gone 组排到最后。
		expect(byCreated.map((group) => group.name)).toEqual(["PiWeb Dev", "", "gone"]);
	});

	it("matches titles case-insensitively and hides groups without a match", () => {
		const groups = buildArchiveGroups(sessions, { ...options, query: "  ALPHA " });
		expect(groups.map((group) => group.name)).toEqual(["PiWeb Dev"]);
		expect(groups[0].sessions.map((row) => row.title)).toEqual(["Alpha"]);
		expect(buildArchiveGroups(sessions, { ...options, query: "nothing" })).toEqual([]);
	});

	it("falls back to the first message when a session has no name", () => {
		const untitled = { ...session("/s/u.jsonl", "", PIWEB, "2026-12-02T10:00:00.000Z"), name: undefined };
		expect(archiveSessionTitle(untitled)).toBe("");
		const named = { ...untitled, firstMessage: "help me refactor" };
		expect(archiveSessionTitle(named)).toBe("help me refactor");
		expect(archiveSessionTitle({ ...named, name: "  Renamed  " })).toBe("Renamed");
	});

	it("limits the view to the selected project and keeps the count of that project", () => {
		const groups = buildArchiveGroups(sessions, { ...options, project: UNGROUPED_ARCHIVE_KEY });
		expect(groups).toHaveLength(1);
		expect(groups[0].sessions.map((row) => row.title)).toEqual(["Loose end"]);
		// 选中的项目已经没有已归档会话时什么都不显示。
		expect(buildArchiveGroups(sessions, { ...options, project: "/srv/vanished" })).toEqual([]);
	});

	it("treats Windows paths case-insensitively when matching aliases and removed workspaces", () => {
		expect(archiveWorkspaceName("d:\\PROJ\\piweb", options.aliases)).toBe("PiWeb Dev");
		const [group] = buildArchiveGroups([session("/s/x.jsonl", "X", "D:\\proj\\PiWeb", "2026-12-01T00:00:00.000Z")], {
			aliases: { [PIWEB]: "PiWeb Dev" }, removedWorkspaces: ["D:\\PROJ\\PIWEB"],
		});
		expect(group.name).toBe("PiWeb Dev");
		expect(group.removed).toBe(true);
	});

	it("breaks ties on identical times by path so the list does not jump between renders", () => {
		const same = [
			session("/s/b.jsonl", "B", PIWEB, "2026-12-01T00:00:00.000Z"),
			session("/s/a.jsonl", "A", PIWEB, "2026-12-01T00:00:00.000Z"),
		];
		for (let round = 0; round < 3; round++) {
			expect(buildArchiveGroups(same)[0].sessions.map((row) => row.title)).toEqual(["A", "B"]);
		}
	});
});
