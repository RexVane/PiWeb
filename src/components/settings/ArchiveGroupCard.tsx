"use client";

/**
 * 归档管理里的一个项目分组：标题行（名称 / 已移除 / 会话数 / 「…」菜单）+ 可展开的会话列表。
 * 默认折叠；每组先显示 50 条，点「显示更多」再追加。确认框与批量执行都由 ArchiveSection 负责。
 */
import { useEffect, useRef, useState } from "react";
import { AnchoredRowMenu, MenuItem } from "@/components/RowMenu";
import { IconArchiveOutline20, IconEllipsisOutline16, IconTrashOutline16, IconTriangleRightFill14 } from "@/components/icons";
import { archiveSortTime, type ArchiveGroup, type ArchiveSessionRow, type ArchiveSort } from "@/lib/archive-groups";
import type { Dict } from "@/i18n";
import styles from "./ArchiveSection.module.css";

/** 每组先显示这么多条，「显示更多」按同样步长追加。 */
export const ARCHIVE_GROUP_PAGE = 50;

function formatTime(iso: string, locale: string): string {
	const time = Date.parse(iso);
	if (!Number.isFinite(time)) return "";
	return new Date(time).toLocaleString(locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function ArchiveGroupCard({
	group,
	name,
	countLabel,
	sort,
	locale,
	busy,
	t,
	onOpenSession,
	onUnarchive,
	onDelete,
}: {
	group: ArchiveGroup;
	/** 按界面语言给出的分组名（未归类分组没有项目名）。 */
	name: string;
	/** 按界面语言给出的会话数（单复数由上级决定）。 */
	countLabel: string;
	sort: ArchiveSort;
	locale: string;
	busy: boolean;
	t: Dict;
	onOpenSession?: (path: string) => void;
	onUnarchive: (rows: ArchiveSessionRow[]) => void;
	onDelete: (rows: ArchiveSessionRow[]) => void;
}) {
	const [open, setOpen] = useState(false);
	const [limit, setLimit] = useState(ARCHIVE_GROUP_PAGE);
	const [menu, setMenu] = useState(false);
	const moreRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!menu) return;
		const onDown = (event: MouseEvent) => {
			const target = event.target as Node;
			if (!menuRef.current?.contains(target) && !moreRef.current?.contains(target)) setMenu(false);
		};
		document.addEventListener("mousedown", onDown);
		return () => document.removeEventListener("mousedown", onDown);
	}, [menu]);

	const toggle = () => setOpen((current) => !current);
	const visible = group.sessions.slice(0, limit);

	return (
		<div className={styles.group} data-group={group.key} data-removed={group.removed ? "true" : undefined}>
			<div className={styles.groupHead}>
				<button type="button" className={styles.groupToggle} aria-expanded={open} title={group.cwd || undefined} onClick={toggle}>
					<span className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`} aria-hidden="true">
						<IconTriangleRightFill14 size={11} />
					</span>
					<span className={styles.groupName}>{name}</span>
					{group.removed && <span className={styles.groupMeta}>· {t.archiveRemoved}</span>}
					<span className={styles.groupMeta}>{countLabel}</span>
				</button>
				<button
					ref={moreRef}
					type="button"
					className={`icon-btn ${styles.groupMore}`}
					aria-label={t.archiveMoreActions}
					title={t.archiveMoreActions}
					aria-haspopup="menu"
					aria-expanded={menu}
					disabled={busy}
					onClick={(event) => {
						event.stopPropagation();
						setMenu((current) => !current);
					}}
				>
					<IconEllipsisOutline16 size={14} />
				</button>
			</div>
			{open && (
				<div className={styles.rows}>
					{visible.map((session) => (
						<div key={session.path} className={styles.row} data-session-path={session.path}>
							{onOpenSession ? (
								<button
									type="button"
									className={`${styles.rowTitle} ${styles.rowTitleBtn}`}
									title={session.title}
									disabled={busy}
									onClick={() => onOpenSession(session.path)}
								>
									{session.title}
								</button>
							) : (
								<span className={styles.rowTitle} title={session.title}>{session.title}</span>
							)}
							<span className={styles.rowTime}>{formatTime(archiveSortTime(session, sort), locale)}</span>
							<button type="button" className={styles.action} disabled={busy} onClick={() => onUnarchive([session])}>
								{t.unarchiveSession}
							</button>
							<button type="button" className={`${styles.action} ${styles.actionDanger}`} disabled={busy} onClick={() => onDelete([session])}>
								{t.archiveRowDelete}
							</button>
						</div>
					))}
					{group.sessions.length > visible.length && (
						<button type="button" className={`pw-chip ${styles.showMore}`} onClick={() => setLimit((current) => current + ARCHIVE_GROUP_PAGE)}>
							{t.archiveShowMore}
						</button>
					)}
				</div>
			)}
			{menu && (
				<AnchoredRowMenu anchor={moreRef.current} menuRef={menuRef} onClose={() => setMenu(false)}>
					<MenuItem
						icon={<IconArchiveOutline20 size={14} />}
						label={t.archiveUnarchiveAll}
						onClick={() => {
							setMenu(false);
							onUnarchive(group.sessions);
						}}
					/>
					<MenuItem
						icon={<IconTrashOutline16 size={14} />}
						label={t.archiveDeleteGroup}
						danger
						onClick={() => {
							setMenu(false);
							onDelete(group.sessions);
						}}
					/>
				</AnchoredRowMenu>
			)}
		</div>
	);
}
