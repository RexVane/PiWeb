/**
 * 归档管理的分组视图：把已归档会话按项目归组、筛选、排序（纯函数，前后端共用，不依赖 Node）。
 */
import { archivedSessionPathKey } from "./archived-sessions-sort";
import type { SessionSummary } from "./types";

export type ArchiveSort = "updated" | "created";

/** 「未归类」分组：会话头里没有工作目录的会话都归到这里。 */
export const UNGROUPED_ARCHIVE_KEY = "__ungrouped__";

export interface ArchiveSessionRow {
	path: string;
	/** 界面上显示的标题：会话名，没有就取首条消息。 */
	title: string;
	cwd: string;
	created: string;
	modified: string;
}

export interface ArchiveGroup {
	/** 项目筛选下拉的取值：规范化后的工作目录；未归类为 UNGROUPED_ARCHIVE_KEY。 */
	key: string;
	cwd: string;
	/** 别名，没有就取目录名；未归类分组为空串，由界面按语言显示。 */
	name: string;
	/** 工作区已从侧栏移除（文件夹与会话记录都还在）。 */
	removed: boolean;
	sessions: ArchiveSessionRow[];
	/** 组内按当前排序方式最新的时间，用于组间排序。 */
	latest: string;
}

export interface ArchiveGroupOptions {
	/** 按标题搜索，不分大小写。 */
	query?: string;
	sort?: ArchiveSort;
	/** 只看某个分组（key）；空串或未传 = 所有项目。 */
	project?: string;
	aliases?: Record<string, string>;
	removedWorkspaces?: readonly string[];
}

export function archiveSessionTitle(session: Pick<SessionSummary, "name" | "firstMessage">): string {
	return session.name?.trim() || session.firstMessage || "";
}

export function archiveSortTime(session: Pick<ArchiveSessionRow, "created" | "modified">, sort: ArchiveSort): string {
	return sort === "created" ? session.created : session.modified;
}

/** 别名优先；没有别名取目录名（Windows 与 POSIX 分隔符都认）。 */
export function archiveWorkspaceName(cwd: string, aliases: Record<string, string> = {}): string {
	const key = archivedSessionPathKey(cwd);
	for (const [aliasOf, alias] of Object.entries(aliases)) {
		if (archivedSessionPathKey(aliasOf) === key && alias.trim()) return alias.trim();
	}
	return cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;
}

export function buildArchiveGroups(sessions: readonly SessionSummary[], options: ArchiveGroupOptions = {}): ArchiveGroup[] {
	const sort = options.sort ?? "updated";
	const removed = new Set((options.removedWorkspaces ?? []).map(archivedSessionPathKey));
	const groups = new Map<string, ArchiveGroup>();
	for (const session of sessions) {
		const key = session.cwd ? archivedSessionPathKey(session.cwd) : UNGROUPED_ARCHIVE_KEY;
		let group = groups.get(key);
		if (!group) {
			group = {
				key,
				cwd: session.cwd,
				name: session.cwd ? archiveWorkspaceName(session.cwd, options.aliases) : "",
				removed: session.cwd ? removed.has(key) : false,
				sessions: [],
				latest: "",
			};
			groups.set(key, group);
		}
		group.sessions.push({
			path: session.path,
			title: archiveSessionTitle(session),
			cwd: session.cwd,
			created: session.created,
			modified: session.modified,
		});
	}
	const byTime = (a: ArchiveSessionRow, b: ArchiveSessionRow) =>
		archiveSortTime(b, sort).localeCompare(archiveSortTime(a, sort)) || a.path.localeCompare(b.path);
	const query = options.query?.trim().toLowerCase() ?? "";
	const list = [...groups.values()]
		.map((group) => {
			const matched = query ? group.sessions.filter((session) => session.title.toLowerCase().includes(query)) : group.sessions;
			return {
				...group,
				sessions: [...matched].sort(byTime),
				latest: matched.reduce((latest, session) => {
					const time = archiveSortTime(session, sort);
					return time > latest ? time : latest;
				}, ""),
			};
		})
		// 没有匹配会话的分组不显示；项目筛选只留选中的那一组。
		.filter((group) => group.sessions.length > 0 && (!options.project || group.key === options.project));
	list.sort((a, b) => b.latest.localeCompare(a.latest) || a.name.localeCompare(b.name));
	return list;
}
