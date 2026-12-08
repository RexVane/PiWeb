"use client";

import { clientFetch as fetch } from "@/lib/client-fetch";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronDown14,
	IconRefreshOutline14,
} from "@/components/icons";
import { useI18n } from "@/i18n";

export interface GitBranchEntry {
	name: string;
	kind: "local" | "remote";
	current: boolean;
	upstream?: string;
	remote?: string;
	shortName?: string;
}

export interface GitBranchesPayload {
	available: boolean;
	isRepo: boolean;
	root: string | null;
	current: string | null;
	detached: boolean;
	headCommit?: string;
	local: GitBranchEntry[];
	remote: GitBranchEntry[];
}

export const BranchSelector = memo(function BranchSelector({
	cwd,
	disabled = false,
	refreshKey = 0,
	open: openProp,
	onOpenChange,
	onBranchChanged,
}: {
	cwd?: string;
	disabled?: boolean;
	refreshKey?: number;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	onBranchChanged?: () => void;
}) {
	const { t } = useI18n();
	const [openState, setOpenState] = useState(false);
	const open = !disabled && (openProp ?? openState);
	const setOpen = useCallback((value: boolean) => {
		setOpenState(value);
		onOpenChange?.(value);
	}, [onOpenChange]);

	const [data, setData] = useState<GitBranchesPayload | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const wrapRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const loadSeqRef = useRef(0);

	const loadBranches = useCallback(async (signal?: AbortSignal) => {
		if (!cwd) {
			setData(null);
			return;
		}
		const seq = ++loadSeqRef.current;
		try {
			const res = await fetch(`/api/git?cwd=${encodeURIComponent(cwd)}&branches=1`, { signal });
			if (!res || typeof res.json !== "function") return;
			const json = await res.json();
			if (seq !== loadSeqRef.current || signal?.aborted) return;
			if (json?.success && json.data?.isRepo) {
				setData(json.data as GitBranchesPayload);
			} else {
				setData(null);
			}
		} catch (err: unknown) {
			if ((err as { name?: string })?.name === "AbortError" || seq !== loadSeqRef.current) return;
			setData(null);
		}
	}, [cwd]);

	useEffect(() => {
		setData(null);
		setError(null);
		if (!cwd) return;
		const controller = new AbortController();
		void loadBranches(controller.signal);
		return () => controller.abort();
	}, [cwd, refreshKey, loadBranches]);

	useEffect(() => {
		if (!open) {
			setError(null);
			return;
		}
		void loadBranches();
	}, [open, loadBranches]);

	useEffect(() => {
		if (!open) return;
		const outside = (event: MouseEvent) => {
			if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("mousedown", outside);
		return () => document.removeEventListener("mousedown", outside);
	}, [open, setOpen]);

	useLayoutEffect(() => {
		if (!open || !menuRef.current) return;
		const menu = menuRef.current;
		const align = () => {
			menu.style.setProperty("--branch-menu-offset", "0px");
			const rect = menu.getBoundingClientRect();
			const viewport = window.visualViewport;
			const left = (viewport?.offsetLeft ?? 0) + 12;
			const right = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth)) - 12;
			const offset = rect.left < left ? left - rect.left : rect.right > right ? right - rect.right : 0;
			menu.style.setProperty("--branch-menu-offset", `${offset}px`);
		};
		align();
		window.addEventListener("resize", align);
		window.visualViewport?.addEventListener("resize", align);
		return () => {
			window.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("resize", align);
		};
	}, [open, data?.local.length, data?.remote.length, error]);

	if (!cwd || !data?.isRepo) return null;

	const currentLabel = data.detached
		? (data.headCommit ? `${t.gitDetached} (${data.headCommit})` : t.gitDetached)
		: (data.current ?? "—");

	const closeMenu = () => {
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
	};

	const switchBranch = async (branch: GitBranchEntry) => {
		if (busy) return;
		if (branch.current) {
			closeMenu();
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/git", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "switchBranch", cwd, branch: branch.name, kind: branch.kind }),
			});
			const json = await res.json();
			if (!res.ok || !json?.success) {
				setError(json?.error || t.toastError);
				return;
			}
			if (json.data?.branches?.isRepo) setData(json.data.branches as GitBranchesPayload);
			onBranchChanged?.();
			closeMenu();
		} catch (err: unknown) {
			setError(err instanceof Error ? err.message : t.toastError);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div
			ref={wrapRef}
			className="relative flex min-w-0 items-center"
			onKeyDown={(event) => {
				if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
					event.preventDefault();
					event.stopPropagation();
					closeMenu();
				}
			}}
		>
			<button
				ref={triggerRef}
				type="button"
				data-testid="composer-branch-btn"
				data-open={open ? "true" : undefined}
				disabled={disabled}
				aria-haspopup="listbox"
				aria-expanded={open}
				title={`${t.gitBranch}: ${currentLabel}`}
				aria-label={`${t.gitBranch}: ${currentLabel}`}
				className="inline-flex h-7 min-w-0 max-w-[148px] items-center gap-1 rounded-full px-2 transition-colors sm:max-w-[200px] disabled:cursor-not-allowed disabled:opacity-40"
				style={{
					fontSize: "var(--dsh-ui-font-sm)",
					color: open ? "var(--dsw-label-primary)" : "var(--dsw-label-secondary)",
					background: open ? "var(--dsw-active)" : "transparent",
				}}
				onMouseEnter={(e) => {
					if (!disabled && !open) {
						e.currentTarget.style.background = "var(--dsw-hover)";
						e.currentTarget.style.color = "var(--dsw-label-primary)";
					}
				}}
				onMouseLeave={(e) => {
					if (!open) {
						e.currentTarget.style.background = "transparent";
						e.currentTarget.style.color = "var(--dsw-label-secondary)";
					}
				}}
				onClick={() => setOpen(!open)}
			>
				{busy ? (
					<IconRefreshOutline14 size={14} className="piweb-spin flex-none" aria-hidden="true" />
				) : (
					<IconBranchOutline16 size={14} className="flex-none" aria-hidden="true" />
				)}
				<span className="min-w-0 truncate">{currentLabel}</span>
				<IconChevronDown14 size={12} className="flex-none opacity-70" aria-hidden="true" />
			</button>

			{open && (
				<div
					ref={menuRef}
					role="dialog"
					aria-label={t.gitBranch}
					data-testid="composer-branch-menu"
					className="popover absolute bottom-full left-0 z-50 mb-2 flex w-[236px] max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5"
					style={{
						transform: "translateX(var(--branch-menu-offset, 0px))",
						transformOrigin: "bottom left",
					}}
				>
					{error && (
						<div
							role="alert"
							className="mx-1 mb-1.5 rounded-lg px-2 py-1.5"
							style={{
								fontSize: "var(--dsh-ui-font-xs)",
								color: "var(--dsw-danger)",
								background: "color-mix(in srgb, var(--dsw-danger) 10%, transparent)",
								lineHeight: 1.4,
							}}
						>
							{error}
						</div>
					)}

					<div className="max-h-[260px] overflow-y-auto overscroll-contain">
						{data.local.length > 0 && (
							<div className="pb-1">
								<div
									className="px-2.5 py-1"
									style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)", fontWeight: 500 }}
								>
									{t.gitLocalBranches}
								</div>
								{data.local.map((branch) => (
									<button
										key={`local:${branch.name}`}
										type="button"
										disabled={busy}
										onClick={() => void switchBranch(branch)}
										className="isx-menu-item flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left"
										style={{ fontSize: "var(--dsh-ui-font-sm)" }}
									>
										<IconBranchOutline16
											size={14}
											className="flex-none"
											style={{ color: branch.current ? "var(--dsw-accent)" : "var(--dsw-label-caption)" }}
											aria-hidden="true"
										/>
										<span className="min-w-0 flex-1 truncate" title={branch.name}>
											{branch.name}
										</span>
										{branch.current && (
											<IconCheckOutline14 size={14} className="flex-none" style={{ color: "var(--dsw-accent)" }} aria-hidden="true" />
										)}
									</button>
								))}
							</div>
						)}

						{data.remote.length > 0 && (
							<div className="pb-0.5">
								<div
									className="px-2.5 py-1"
									style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)", fontWeight: 500 }}
								>
									{t.gitRemoteBranches}
								</div>
								{data.remote.map((branch) => (
									<button
										key={`remote:${branch.name}`}
										type="button"
										disabled={busy}
										onClick={() => void switchBranch(branch)}
										className="isx-menu-item flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left"
										style={{ fontSize: "var(--dsh-ui-font-sm)" }}
									>
										<IconBranchOutline16
											size={14}
											className="flex-none"
											style={{ color: "var(--dsw-label-caption)" }}
											aria-hidden="true"
										/>
										<span className="min-w-0 flex-1 truncate" title={branch.name}>
											{branch.name}
										</span>
									</button>
								))}
							</div>
						)}

						{data.local.length === 0 && data.remote.length === 0 && (
							<div className="px-2.5 py-3 text-center" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>
								{t.gitBranchEmpty}
							</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
});
