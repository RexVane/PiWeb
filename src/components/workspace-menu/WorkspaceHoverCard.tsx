"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { clientFetch as fetch } from "@/lib/client-fetch";
import { fetchCoalescedJson } from "@/lib/git-client-cache";
import { IconFolderClose16 } from "@/components/icons";
import { useShellKettuT } from "@/i18n-shell-kettu";

export interface WorkspaceHoverAnchor {
	top: number;
	right: number;
}

export interface WorkspaceRepoInfo {
	isRepo: boolean;
	branch?: string | null;
	changes?: number;
}

const REPO_CACHE_TTL_MS = 60_000;
const repoCache = new Map<string, { at: number; value: WorkspaceRepoInfo }>();

async function fetchRepoInfo(cwd: string, signal: AbortSignal): Promise<WorkspaceRepoInfo> {
	const cached = repoCache.get(cwd);
	if (cached && Date.now() - cached.at < REPO_CACHE_TTL_MS) return cached.value;
	const json = await fetchCoalescedJson<{
		success?: boolean;
		data?: {
			isRepo?: boolean;
			branch?: string | null;
			counts?: { total?: number };
			files?: unknown[];
		} | null;
	}>(
		`workspace-hover-git:${cwd}`,
		(signal) => fetch(`/api/git?cwd=${encodeURIComponent(cwd)}&summary=1`, { signal, cache: "no-store" }).then((r) => r.json()),
		signal,
	);
	const data = json?.data;
	const value: WorkspaceRepoInfo = data && data.isRepo === true
		? {
			isRepo: true,
			branch: typeof data.branch === "string" && data.branch ? data.branch : null,
			changes: typeof data.counts?.total === "number" ? data.counts.total : Array.isArray(data.files) ? data.files.length : 0,
		}
		: { isRepo: false };
	repoCache.delete(cwd);
	repoCache.set(cwd, { at: Date.now(), value });
	while (repoCache.size > 500) repoCache.delete(repoCache.keys().next().value!);
	return value;
}

export function WorkspaceHoverCard({
	cwd,
	name,
	anchor,
	sessionCount,
	runningCount = 0,
	onMouseEnter,
	onMouseLeave,
}: {
	cwd: string;
	name: string;
	anchor: WorkspaceHoverAnchor;
	sessionCount: number;
	runningCount?: number;
	onMouseEnter?: () => void;
	onMouseLeave?: () => void;
}) {
	const { t } = useShellKettuT();
	const cardRef = useRef<HTMLDivElement>(null);
	const [pos, setPos] = useState<{ left: number; top: number }>({ left: anchor.right + 8, top: anchor.top });
	const [repo, setRepo] = useState<WorkspaceRepoInfo | null>(() => repoCache.get(cwd)?.value ?? null);

	useLayoutEffect(() => {
		const card = cardRef.current;
		if (!card) return;
		const place = () => {
			const sidebarRight = document.getElementById("piweb-session-sidebar")?.getBoundingClientRect().right;
			const desiredLeft = (sidebarRight || anchor.right) + 8;
			const left = Math.max(8, Math.min(desiredLeft, window.innerWidth - card.offsetWidth - 8));
			const top = Math.max(8, Math.min(anchor.top, window.innerHeight - card.offsetHeight - 8));
			setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
		};
		place();
		window.addEventListener("resize", place);
		return () => window.removeEventListener("resize", place);
	}, [anchor.right, anchor.top, repo]);

	useEffect(() => {
		const cached = repoCache.get(cwd);
		if (cached && Date.now() - cached.at < REPO_CACHE_TTL_MS) {
			setRepo(cached.value);
			return;
		}
		const controller = new AbortController();
		let alive = true;
		setRepo(cached?.value ?? null);
		void fetchRepoInfo(cwd, controller.signal)
			.then((value) => {
				if (alive) setRepo(value);
			})
			.catch(() => {
				if (alive) setRepo((current) => current ?? { isRepo: false });
			});
		return () => {
			alive = false;
			controller.abort();
		};
	}, [cwd]);

	if (typeof document === "undefined") return null;

	const sessionLabel = (sessionCount === 1 ? t.sessionCountOne : t.sessionCountMany).replace("{n}", String(sessionCount))
		+ (runningCount > 0 ? t.runningSuffix.replace("{n}", String(runningCount)) : "");
	let repoLabel: string;
	if (!repo) {
		repoLabel = t.gitLoading;
	} else if (!repo.isRepo) {
		repoLabel = t.notGitRepo;
	} else {
		const base = repo.branch || t.gitRepo;
		const changes = repo.changes ?? 0;
		repoLabel = base + (changes > 0 ? (changes === 1 ? t.changedFilesOne : t.changedFilesMany).replace("{n}", String(changes)) : "");
	}

	return createPortal(
		<div
			ref={cardRef}
			data-testid="workspace-hover-card"
			role="tooltip"
			className="pw-popup-motion"
			data-open="true"
			onMouseEnter={onMouseEnter}
			onMouseLeave={onMouseLeave}
			style={{
				position: "fixed",
				left: pos.left,
				top: pos.top,
				zIndex: 120,
				width: 262,
				maxWidth: "calc(100vw - 16px)",
				padding: "10px 12px",
				borderRadius: 12,
				lineHeight: 1.4,
				transformOrigin: "left top",
				background: "var(--dsw-glass-popover)",
				backdropFilter: "blur(16px)",
				WebkitBackdropFilter: "blur(16px)",
				border: "0.5px solid var(--dsw-border-l2)",
				boxShadow: "var(--dsw-elevation-prominent)",
				color: "var(--dsw-label-primary)",
				pointerEvents: "auto",
			}}
		>
			<div className="flex items-center gap-1.5">
				<IconFolderClose16 size={15} style={{ flex: "none", color: "var(--dsw-label-secondary)" }} />
				<strong className="min-w-0 flex-1 truncate" style={{ fontSize: 13.5, fontWeight: 600 }} title={name}>{name}</strong>
				<span className="max-w-[47%] truncate" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }} title={t.workspaceHoverLocalHost}>
					{t.workspaceHoverLocalHost}
				</span>
			</div>
			<div className="mt-0.5 truncate" style={{ fontSize: 11.5, color: "var(--dsw-label-tertiary)", fontFamily: "var(--font-mono)" }} title={cwd}>
				{cwd}
			</div>
			<dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pt-1.5" style={{ fontSize: 12, borderTop: "1px solid var(--dsw-border-l1)" }}>
				<dt style={{ color: "var(--dsw-label-caption)" }}>{t.workspaceHoverSessions}</dt>
				<dd className="truncate" title={sessionLabel}>{sessionLabel}</dd>
				<dt style={{ color: "var(--dsw-label-caption)" }}>{t.workspaceHoverRepo}</dt>
				<dd className="truncate" title={repoLabel}>{repoLabel}</dd>
			</dl>
		</div>,
		document.body,
	);
}
