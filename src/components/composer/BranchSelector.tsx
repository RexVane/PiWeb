"use client";

import { clientFetch as fetch } from "@/lib/client-fetch";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronDown14,
	IconRefreshOutline14,
} from "@/components/icons";
import { useI18n } from "@/i18n";
import { fetchCoalescedJson } from "@/lib/git-client-cache";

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
	placement = "up",
	portal = false,
	triggerClassName = "max-w-[148px] gap-1 sm:max-w-[200px]",
	open: openProp,
	onOpenChange,
	onBranchChanged,
}: {
	cwd?: string;
	disabled?: boolean;
	refreshKey?: number;
	placement?: "up" | "down";
	portal?: boolean;
	triggerClassName?: string;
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
	const [resolvedPlacement, setResolvedPlacement] = useState<"up" | "down">(placement);
	const [portalPos, setPortalPos] = useState<{ top: number; left: number } | null>(null);

	const wrapRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const loadSeqRef = useRef(0);
	const prevCwdRef = useRef<string | undefined>(cwd);

	const loadBranches = useCallback(async (signal?: AbortSignal) => {
		if (!cwd) {
			setData(null);
			return;
		}
		const seq = ++loadSeqRef.current;
		try {
			const url = `/api/git?cwd=${encodeURIComponent(cwd)}&branches=1`;
			const json = await fetchCoalescedJson<{ success?: boolean; data?: GitBranchesPayload } | null>(
				url,
				async (sharedSignal) => {
					const res = await fetch(url, { signal: sharedSignal });
					if (!res || typeof res.json !== "function") return null;
					return await res.json();
				},
				signal,
			);
			if (!json || seq !== loadSeqRef.current || signal?.aborted) return;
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
		if (prevCwdRef.current !== cwd) {
			prevCwdRef.current = cwd;
			setData(null);
		}
		setError(null);
		if (!cwd) {
			setData(null);
			return;
		}
		const controller = new AbortController();
		void loadBranches(controller.signal);
		return () => controller.abort();
	}, [cwd, refreshKey, loadBranches]);

	const currentBranch = data?.current?.trim() || "";
	const visible = Boolean(cwd && data?.isRepo && (data.detached || currentBranch));

	useEffect(() => {
		if (!visible && open) {
			setOpen(false);
		}
	}, [visible, open, setOpen]);

	useEffect(() => {
		if (!open || !visible) {
			setError(null);
			setResolvedPlacement(placement);
			setPortalPos(null);
			return;
		}
		setResolvedPlacement(placement);
		const controller = new AbortController();
		void loadBranches(controller.signal);
		return () => controller.abort();
	}, [open, visible, placement, loadBranches]);

	const closeMenu = useCallback(() => {
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
	}, [setOpen]);

	useEffect(() => {
		if (!open || !visible) return;
		const outside = (event: Event) => {
			const target = event.target as Node | null;
			if (!wrapRef.current?.contains(target) && !menuRef.current?.contains(target)) {
				setOpen(false);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) {
				event.preventDefault();
				event.stopPropagation();
				closeMenu();
			}
		};
		document.addEventListener("pointerdown", outside);
		document.addEventListener("mousedown", outside);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("mousedown", outside);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open, visible, setOpen, closeMenu]);

	useLayoutEffect(() => {
		if (!open || !menuRef.current) return;
		const menu = menuRef.current;
		const align = () => {
			const triggerRect = triggerRef.current?.getBoundingClientRect();
			const viewport = window.visualViewport;
			const vpLeft = viewport?.offsetLeft ?? 0;
			const vpTop = viewport?.offsetTop ?? 0;
			const vpWidth = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
			const vpHeight = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight);

			if (portal) {
				const menuW = menu.offsetWidth || 236;
				const menuH = menu.offsetHeight || 200;
				const spaceBelow = vpTop + vpHeight - (triggerRect?.bottom ?? 0);
				const spaceAbove = (triggerRect?.top ?? 0) - vpTop;
				let next: "up" | "down" = placement;
				if (triggerRect && triggerRect.height > 0) {
					if (placement === "down") {
						next = spaceBelow < Math.min(220, menuH + 16) && spaceAbove > spaceBelow ? "up" : "down";
					} else {
						next = spaceAbove < Math.min(220, menuH + 16) && spaceBelow > spaceAbove ? "down" : "up";
					}
				}
				setResolvedPlacement((prev) => (prev === next ? prev : next));
				const minLeft = vpLeft + 12;
				const maxLeft = Math.max(minLeft, vpLeft + vpWidth - menuW - 12);
				const left = Math.max(minLeft, Math.min(triggerRect?.left ?? minLeft, maxLeft));
				const rawTop = triggerRect && triggerRect.height > 0
					? (next === "down" ? triggerRect.bottom + 8 : triggerRect.top - menuH - 8)
					: vpTop + 8;
				const minTop = vpTop + 8;
				const maxTop = Math.max(minTop, vpTop + vpHeight - menuH - 8);
				const top = Math.max(minTop, Math.min(rawTop, maxTop));
				setPortalPos((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
				return;
			}

			if (triggerRect && triggerRect.height > 0 && placement === "down") {
				const viewportBottom = vpTop + vpHeight;
				const spaceBelow = viewportBottom - triggerRect.bottom;
				const spaceAbove = triggerRect.top - vpTop;
				const next = spaceBelow < 220 && spaceAbove > spaceBelow ? "up" : "down";
				setResolvedPlacement((prev) => (prev === next ? prev : next));
			}
			menu.style.setProperty("--branch-menu-offset", "0px");
			const rect = menu.getBoundingClientRect();
			const left = vpLeft + 12;
			const right = vpLeft + vpWidth - 12;
			const offset = rect.left < left ? left - rect.left : rect.right > right ? right - rect.right : 0;
			menu.style.setProperty("--branch-menu-offset", `${offset}px`);
		};
		const onScroll = (event: Event) => {
			if (!portal) return;
			if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
			align();
		};
		align();
		window.addEventListener("resize", align);
		window.addEventListener("scroll", onScroll, true);
		window.visualViewport?.addEventListener("resize", align);
		window.visualViewport?.addEventListener("scroll", onScroll);
		return () => {
			window.removeEventListener("resize", align);
			window.removeEventListener("scroll", onScroll, true);
			window.visualViewport?.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("scroll", onScroll);
		};
	}, [open, portal, placement, resolvedPlacement, data?.local.length, data?.remote.length, error]);

	if (!visible || !data) return null;

	const currentLabel = data.detached
		? (data.headCommit ? `${t.gitDetached} (${data.headCommit})` : t.gitDetached)
		: currentBranch;

	const switchBranch = async (branch: GitBranchEntry) => {
		if (busy) return;
		if (branch.current) {
			closeMenu();
			return;
		}
		const targetCwd = cwd;
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/git", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "switchBranch", cwd: targetCwd, branch: branch.name, kind: branch.kind }),
			});
			const json = await res.json();
			if (prevCwdRef.current !== targetCwd) return;
			if (!res.ok || !json?.success) {
				setError(json?.error || t.toastError);
				return;
			}
			if (json.data?.branches?.isRepo) setData(json.data.branches as GitBranchesPayload);
			onBranchChanged?.();
			closeMenu();
		} catch (err: unknown) {
			if (prevCwdRef.current !== targetCwd) return;
			setError(err instanceof Error ? err.message : t.toastError);
		} finally {
			if (prevCwdRef.current === targetCwd) setBusy(false);
		}
	};

	const menuNode = open ? (
		<div
			ref={menuRef}
			role="dialog"
			aria-label={t.gitBranch}
			data-testid="composer-branch-menu"
			data-placement={resolvedPlacement}
			data-overview-branch-menu={portal ? "true" : undefined}
			className={
				portal
					? "popover fixed z-[98] flex w-[236px] max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5"
					: `popover absolute left-0 z-50 flex w-[236px] max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5 ${resolvedPlacement === "down" ? "top-full mt-2" : "bottom-full mb-2"}`
			}
			style={
				portal
					? {
							...(portalPos ? { top: portalPos.top, left: portalPos.left } : { top: -9999, left: -9999, opacity: 0 }),
							transformOrigin: resolvedPlacement === "down" ? "top left" : "bottom left",
						}
					: {
							transform: "translateX(var(--branch-menu-offset, 0px))",
							transformOrigin: resolvedPlacement === "down" ? "top left" : "bottom left",
						}
			}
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
	) : null;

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
				aria-haspopup="dialog"
				aria-expanded={open}
				title={`${t.gitBranch}: ${currentLabel}`}
				aria-label={`${t.gitBranch}: ${currentLabel}`}
				className={`inline-flex h-7 min-w-0 items-center rounded-full px-2 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${triggerClassName}`}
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

			{portal && typeof document !== "undefined" ? (menuNode ? createPortal(menuNode, document.body) : null) : menuNode}
		</div>
	);
});
