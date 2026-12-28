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
		const sidebarRight = document.getElementById("piweb-session-sidebar")?.getBoundingClientRect().right;
		const left = (typeof sidebarRight === "number" && sidebarRight > 0 ? sidebarRight : anchor.right) + 8;
		const height = cardRef.current?.offsetHeight ?? 0;
		const viewportHeight = typeof window !== "undefined" ? window.innerHeight : anchor.top + height + 16;
		const maxTop = Math.max(8, viewportHeight - height - 8);
		const top = Math.max(8, Math.min(anchor.top, maxTop));
		setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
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
			onMouseEnter={onMouseEnter}
			onMouseLeave={onMouseLeave}
			style={{
				position: "fixed",
				left: pos.left,
				top: pos.top,
				zIndex: 120,
				width: 292,
				maxWidth: "calc(100vw - 24px)",
				padding: "12px 14px",
				borderRadius: 14,
				background: "var(--dsw-glass-popover)",
				backdropFilter: "blur(16px)",
				WebkitBackdropFilter: "blur(16px)",
				border: "0.5px solid var(--dsw-border-l2)",
				boxShadow: "var(--dsw-elevation-prominent)",
				color: "var(--dsw-label-primary)",
				pointerEvents: "auto",
			}}
		>
			<div style={{ fontSize: 11, color: "var(--dsw-label-caption)", marginBottom: 8 }}>{t.workspaceHoverLocalHost}</div>
			<div className="flex items-start gap-2">
				<span style={{ display: "inline-flex", marginTop: 1, color: "var(--dsw-label-tertiary)", flex: "none" }}>
					<IconFolderClose16 size={16} />
				</span>
				<div className="min-w-0 flex-1">
					<div className="truncate" style={{ fontSize: 14, fontWeight: 600 }} title={name}>{name}</div>
					<div
						className="truncate"
						style={{ fontSize: 12, color: "var(--dsw-label-caption)", fontFamily: "var(--font-mono)", marginTop: 2 }}
						title={cwd}
					>
						{cwd}
					</div>
				</div>
			</div>
			<dl className="mt-3 flex flex-col gap-1.5" style={{ fontSize: 12.5 }}>
				<div className="flex items-baseline gap-2">
					<dt style={{ width: 52, flex: "none", color: "var(--dsw-label-caption)" }}>{t.workspaceHoverSessions}</dt>
					<dd className="min-w-0 flex-1 truncate">{sessionLabel}</dd>
				</div>
				<div className="flex items-baseline gap-2">
					<dt style={{ width: 52, flex: "none", color: "var(--dsw-label-caption)" }}>{t.workspaceHoverRepo}</dt>
					<dd className="min-w-0 flex-1 truncate" title={repoLabel}>{repoLabel}</dd>
				</div>
			</dl>
		</div>,
		document.body,
	);
}
