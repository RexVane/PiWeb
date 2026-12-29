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
import type { GitDiffOpenTarget } from "@/lib/types";
import { normalizeSummaryInfo, type BranchSummaryInfo } from "./BranchSummaryModel";
import { BranchSummaryPopover, type BranchSummaryPosition } from "./BranchSummaryPopover";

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

function normalizeBranches(data: GitBranchesPayload): GitBranchesPayload {
	return {
		...data,
		local: Array.isArray(data.local) ? data.local : [],
		remote: Array.isArray(data.remote) ? data.remote : [],
	};
}

export interface BranchDiffStat {
	insertions?: number | null;
	deletions?: number | null;
	ahead?: number | null;
	/** 没有逐行增删数据但确有文件更改时的本地化文案（如「3 处改动」） */
	changedLabel?: string | null;
}

export const BranchSelector = memo(function BranchSelector({
	cwd,
	disabled = false,
	refreshKey = 0,
	placement = "up",
	portal = false,
	compact = false,
	summary,
	diffStat,
	triggerClassName = "max-w-[148px] gap-1 sm:max-w-[200px]",
	open: openProp,
	onOpenChange,
	onBranchChanged,
}: {
	cwd?: string;
	disabled?: boolean;
	refreshKey?: number;
	placement?: "up" | "down" | "bottom";
	portal?: boolean;
	/** 紧凑样式：外部托盘行里用的小字号无边框触发器（不改动点击/切换逻辑） */
	compact?: boolean;
	/**
	 * 分支摘要浮窗：默认在 compact && placement !== "bottom" 时启用（托盘下方弹出的分支卡片）；
	 * 显式传 false 可让紧凑触发器沿用原有分支菜单，显式传 true 可强制启用。
	 */
	summary?: boolean;
	/** 摘要胶囊内的 Git 增删统计；非摘要模式不渲染，完全保持原触发器 */
	diffStat?: BranchDiffStat | null;
	triggerClassName?: string;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	onBranchChanged?: () => void;
}) {
	const { t } = useI18n();
	const summaryMode = summary ?? (compact && placement !== "bottom");
	const placementPref: "up" | "down" = placement === "down" ? "down" : "up";
	const [openState, setOpenState] = useState(false);
	const open = !disabled && (openProp ?? openState);
	const setOpen = useCallback((value: boolean) => {
		setOpenState(value);
		onOpenChange?.(value);
	}, [onOpenChange]);

	const [data, setData] = useState<GitBranchesPayload | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [resolvedPlacement, setResolvedPlacement] = useState<"up" | "down">(placementPref);
	const [portalPos, setPortalPos] = useState<{ top: number; left: number } | null>(null);

	// 摘要浮窗（仅 summaryMode）：打开浮窗才读默认完整 GET，分支列表仍走原有 branches=1
	const [branchMenuOpen, setBranchMenuOpen] = useState(false);
	const [summaryInfo, setSummaryInfo] = useState<BranchSummaryInfo | null>(null);
	const [summaryLoading, setSummaryLoading] = useState(false);
	const [summaryError, setSummaryError] = useState<string | null>(null);
	const [summaryNotRepo, setSummaryNotRepo] = useState(false);
	const [summaryReloadNonce, setSummaryReloadNonce] = useState(0);
	const [summaryPos, setSummaryPos] = useState<BranchSummaryPosition | null>(null);

	const wrapRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const loadSeqRef = useRef(0);
	const prevCwdRef = useRef<string | undefined>(cwd);

	const summaryCardRef = useRef<HTMLDivElement>(null);
	const branchRowRef = useRef<HTMLButtonElement>(null);
	const summarySeqRef = useRef(0);
	const summaryEscapeRef = useRef<(() => boolean) | null>(null);
	const toastErrorRef = useRef(t.toastError);
	toastErrorRef.current = t.toastError;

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
				setData(normalizeBranches(json.data));
			} else {
				setData(null);
			}
		} catch (err: unknown) {
			if ((err as { name?: string })?.name === "AbortError" || seq !== loadSeqRef.current) return;
			setData(null);
		}
	}, [cwd]);

	const loadSummary = useCallback(async (signal?: AbortSignal) => {
		if (!cwd) {
			setSummaryInfo(null);
			setSummaryLoading(false);
			return;
		}
		const seq = ++summarySeqRef.current;
		setSummaryLoading(true);
		setSummaryError(null);
		const url = `/api/git?cwd=${encodeURIComponent(cwd)}`;
		try {
			const json = await fetchCoalescedJson<{ success?: boolean; data?: unknown; error?: string } | null>(
				url,
				async (sharedSignal) => {
					const res = await fetch(url, { signal: sharedSignal });
					if (!res || typeof res.json !== "function") return null;
					return (await res.json()) as { success?: boolean; data?: unknown; error?: string } | null;
				},
				signal,
			);
			if (seq !== summarySeqRef.current || signal?.aborted) return;
			if (!json || typeof json !== "object") {
				setSummaryError(toastErrorRef.current);
				return;
			}
			if (json.success && json.data && typeof json.data === "object") {
				const raw = json.data as { isRepo?: unknown; available?: unknown };
				if (raw.isRepo === true && raw.available !== false) {
					const normalized = normalizeSummaryInfo(json.data);
					if (normalized) {
						setSummaryInfo(normalized);
						setSummaryError(null);
						setSummaryNotRepo(false);
					} else {
						setSummaryError(toastErrorRef.current);
					}
					return;
				}
				if (raw.isRepo === false || raw.available === false) {
					// 非仓库 / 无 git：隐藏入口，不把空 files 当干净工作区
					setSummaryInfo(null);
					setSummaryError(null);
					setSummaryNotRepo(true);
					return;
				}
				setSummaryError(toastErrorRef.current);
				return;
			}
			if (json.success) {
				setSummaryError(toastErrorRef.current);
				return;
			}
			setSummaryError(typeof json.error === "string" && json.error.trim() ? json.error.trim() : toastErrorRef.current);
		} catch (err: unknown) {
			if ((err as { name?: string })?.name === "AbortError" || seq !== summarySeqRef.current) return;
			setSummaryError(err instanceof Error ? err.message : toastErrorRef.current);
		} finally {
			if (seq === summarySeqRef.current) setSummaryLoading(false);
		}
	}, [cwd]);

	useEffect(() => {
		if (prevCwdRef.current !== cwd) {
			prevCwdRef.current = cwd;
			setData(null);
			summarySeqRef.current += 1;
			setSummaryInfo(null);
			setSummaryError(null);
			setSummaryNotRepo(false);
			setSummaryLoading(false);
			setBranchMenuOpen(false);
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
	const visible = Boolean(cwd && data?.isRepo && (data.detached || currentBranch)) && !(summaryMode && summaryNotRepo);

	useEffect(() => {
		if (!visible && open) {
			setOpen(false);
		}
	}, [visible, open, setOpen]);

	useEffect(() => {
		if (!open || !visible) {
			setError(null);
			setResolvedPlacement(placementPref);
			setPortalPos(null);
			return;
		}
		setResolvedPlacement(placementPref);
		const controller = new AbortController();
		void loadBranches(controller.signal);
		return () => controller.abort();
	}, [open, visible, placementPref, loadBranches]);

	// 摘要浮窗打开（或刷新 / refreshKey 变化）时读取默认完整 GET；关闭即中止，避免无关请求与旧数据
	useEffect(() => {
		if (!summaryMode) return;
		if (!open || !visible) {
			setSummaryLoading(false);
			return;
		}
		const controller = new AbortController();
		void loadSummary(controller.signal);
		return () => controller.abort();
	}, [summaryMode, open, visible, cwd, refreshKey, summaryReloadNonce, loadSummary]);

	useEffect(() => {
		if (summaryMode && !open) setBranchMenuOpen(false);
	}, [summaryMode, open]);

	const closeMenu = useCallback(() => {
		if (summaryMode) {
			setBranchMenuOpen(false);
			branchRowRef.current?.focus({ preventScroll: true });
			return;
		}
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
	}, [summaryMode, setOpen]);

	useEffect(() => {
		if (!open || !visible) return;
		const outside = (event: Event) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return;
			if (summaryMode) {
				if (target instanceof Element && target.closest("[data-branch-summary-root], [data-branch-menu-root]")) return;
				setBranchMenuOpen(false);
				setOpen(false);
				return;
			}
			setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
			if (summaryMode) {
				event.preventDefault();
				event.stopPropagation();
				if (branchMenuOpen) {
					setBranchMenuOpen(false);
					branchRowRef.current?.focus({ preventScroll: true });
					return;
				}
				const handled = summaryEscapeRef.current?.();
				if (handled) return;
				setOpen(false);
				triggerRef.current?.focus({ preventScroll: true });
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			closeMenu();
		};
		document.addEventListener("pointerdown", outside);
		document.addEventListener("mousedown", outside);
		document.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", outside);
			document.removeEventListener("mousedown", outside);
			document.removeEventListener("keydown", onKeyDown, true);
		};
	}, [open, visible, summaryMode, branchMenuOpen, setOpen, closeMenu]);

	const menuOpen = summaryMode ? branchMenuOpen : open;
	const usePortalMenu = portal || summaryMode;

	useLayoutEffect(() => {
		if (!menuOpen || !menuRef.current) return;
		const menu = menuRef.current;
		const align = () => {
			const triggerRect = (summaryMode ? branchRowRef.current : triggerRef.current)?.getBoundingClientRect();
			const viewport = window.visualViewport;
			const vpLeft = viewport?.offsetLeft ?? 0;
			const vpTop = viewport?.offsetTop ?? 0;
			const vpWidth = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
			const vpHeight = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight);

			if (usePortalMenu) {
				const menuW = menu.offsetWidth || 236;
				const menuH = menu.offsetHeight || 200;
				const spaceBelow = vpTop + vpHeight - (triggerRect?.bottom ?? 0);
				const spaceAbove = (triggerRect?.top ?? 0) - vpTop;
				let next: "up" | "down" = placementPref;
				if (triggerRect && triggerRect.height > 0) {
					if (placementPref === "down") {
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

			if (triggerRect && triggerRect.height > 0 && placementPref === "down") {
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
			if (!usePortalMenu) return;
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
	}, [menuOpen, usePortalMenu, summaryMode, placementPref, resolvedPlacement, data?.local?.length, data?.remote?.length, error]);

	// 摘要浮窗定位：优先向上弹出，空间不足回退向下，左右与上下都钳制在可视区内
	useLayoutEffect(() => {
		if (!summaryMode || !open || !visible) {
			setSummaryPos(null);
			return;
		}
		const align = () => {
			const triggerRect = triggerRef.current?.getBoundingClientRect();
			const viewport = window.visualViewport;
			const vpLeft = viewport?.offsetLeft ?? 0;
			const vpTop = viewport?.offsetTop ?? 0;
			const vpWidth = viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
			const vpHeight = viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight);
			const width = Math.max(200, Math.min(450, vpWidth - 24));
			const maxHeight = Math.max(160, vpHeight - 24);
			const card = summaryCardRef.current;
			const cardH = card?.offsetHeight || 320;
			const renderedH = Math.min(cardH, maxHeight);
			const hasTrigger = Boolean(triggerRect && triggerRect.height > 0);
			const spaceAbove = hasTrigger ? triggerRect!.top - vpTop : 0;
			const spaceBelow = hasTrigger ? vpTop + vpHeight - triggerRect!.bottom : 0;
			let next: "up" | "down" = placementPref === "down" ? "down" : "up";
			if (hasTrigger) {
				if (next === "up") {
					if (spaceAbove < Math.min(260, renderedH + 12) && spaceBelow > spaceAbove) next = "down";
				} else if (spaceBelow < Math.min(260, renderedH + 12) && spaceAbove > spaceBelow) {
					next = "up";
				}
			}
			const minLeft = vpLeft + 12;
			const maxLeft = Math.max(minLeft, vpLeft + vpWidth - width - 12);
			const left = hasTrigger ? Math.max(minLeft, Math.min(triggerRect!.left, maxLeft)) : minLeft;
			const minTop = vpTop + 12;
			const maxTop = Math.max(minTop, vpTop + vpHeight - renderedH - 12);
			const rawTop = hasTrigger ? (next === "up" ? triggerRect!.top - renderedH - 8 : triggerRect!.bottom + 8) : vpTop + 12;
			const top = Math.max(minTop, Math.min(rawTop, maxTop));
			setSummaryPos((prev) =>
				prev && prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight && prev.placement === next
					? prev
					: { top, left, width, maxHeight, placement: next },
			);
		};
		align();
		const card = summaryCardRef.current;
		const ro = typeof ResizeObserver !== "undefined" && card ? new ResizeObserver(align) : null;
		if (ro && card) ro.observe(card);
		const onScroll = (event: Event) => {
			if (event.target instanceof Node && summaryCardRef.current?.contains(event.target)) return;
			align();
		};
		window.addEventListener("resize", align);
		window.addEventListener("scroll", onScroll, true);
		window.visualViewport?.addEventListener("resize", align);
		window.visualViewport?.addEventListener("scroll", onScroll);
		return () => {
			ro?.disconnect();
			window.removeEventListener("resize", align);
			window.removeEventListener("scroll", onScroll, true);
			window.visualViewport?.removeEventListener("resize", align);
			window.visualViewport?.removeEventListener("scroll", onScroll);
		};
	}, [summaryMode, open, visible, placementPref, summaryInfo, summaryLoading, summaryError]);

	const closePopover = useCallback((focusTrigger = false) => {
		setBranchMenuOpen(false);
		setOpen(false);
		if (focusTrigger) triggerRef.current?.focus({ preventScroll: true });
	}, [setOpen]);

	const handleSummaryRefresh = useCallback(() => {
		setSummaryReloadNonce((value) => value + 1);
	}, []);

	const handleSummaryOpenDrawer = useCallback(
		(tab: "changes" | "history" | "pr", extra?: { focusCommit?: boolean; hash?: string }) => {
			closePopover();
			window.dispatchEvent(
				new CustomEvent("piweb:open-drawer-section", {
					detail: { section: "git", tab, ...(extra ?? {}) },
				}),
			);
		},
		[closePopover],
	);

	const handleSummaryOpenDiff = useCallback(
		(target: GitDiffOpenTarget) => {
			closePopover();
			window.dispatchEvent(new CustomEvent("piweb:open-git-diff", { detail: target }));
		},
		[closePopover],
	);

	const handleSummaryInfoUpdate = useCallback((next: BranchSummaryInfo) => {
		setSummaryInfo(next);
		setSummaryError(null);
		setSummaryNotRepo(false);
	}, []);

	const toggleBranchMenu = useCallback(() => {
		if (branchMenuOpen) {
			setBranchMenuOpen(false);
			return;
		}
		setBranchMenuOpen(true);
		void loadBranches();
	}, [branchMenuOpen, loadBranches]);

	if (!visible || !data) return null;

	const currentLabel = data.detached
		? (data.headCommit ? `${t.gitDetached} (${data.headCommit})` : t.gitDetached)
		: currentBranch;

	// 仅摘要模式把统计并入胶囊；0 / 缺失都不渲染，避免在干净工作区伪造 +0 −0
	const rawInsertions = summaryMode ? diffStat?.insertions : null;
	const statInsertions =
		typeof rawInsertions === "number" && Number.isFinite(rawInsertions) && rawInsertions > 0 ? rawInsertions : null;
	const rawDeletions = summaryMode ? diffStat?.deletions : null;
	const statDeletions =
		typeof rawDeletions === "number" && Number.isFinite(rawDeletions) && rawDeletions > 0 ? rawDeletions : null;
	const rawAhead = summaryMode ? diffStat?.ahead : null;
	const statAhead = typeof rawAhead === "number" && Number.isFinite(rawAhead) && rawAhead > 0 ? rawAhead : null;
	const rawChangedLabel = summaryMode && statInsertions === null && statDeletions === null ? diffStat?.changedLabel : null;
	const statChangedLabel =
		typeof rawChangedLabel === "string" && rawChangedLabel.trim() ? rawChangedLabel.trim() : null;
	const hasDiffStats = statInsertions !== null || statDeletions !== null || statAhead !== null || statChangedLabel !== null;
	const diffStatsText = hasDiffStats
		? [
				statInsertions !== null ? `+${statInsertions}` : null,
				statDeletions !== null ? `−${statDeletions}` : null,
				statAhead !== null ? `↑${statAhead}` : null,
				statChangedLabel,
			]
				.filter((part): part is string => Boolean(part))
				.join(" ")
		: "";
	const triggerLabel = diffStatsText ? `${t.gitBranch}: ${currentLabel} · ${diffStatsText}` : `${t.gitBranch}: ${currentLabel}`;

	const summaryDetached = Boolean(summaryInfo?.detached ?? data.detached);
	// 分支名优先取 branches=1 的最新值（切换分支后立即更新），其次用完整 GET 的 branch
	const summaryBranchName = (currentBranch || summaryInfo?.branch?.trim() || "").trim();
	const summaryBranchLabel = summaryDetached
		? (data.detached ? currentLabel : t.gitDetached)
		: (summaryBranchName || currentLabel);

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
			if (json.data?.branches?.isRepo) setData(normalizeBranches(json.data.branches));
			onBranchChanged?.();
			closeMenu();
			if (summaryMode) setSummaryReloadNonce((value) => value + 1);
		} catch (err: unknown) {
			if (prevCwdRef.current !== targetCwd) return;
			setError(err instanceof Error ? err.message : t.toastError);
		} finally {
			if (prevCwdRef.current === targetCwd) setBusy(false);
		}
	};

	const menuNode = menuOpen ? (
		<div
			ref={menuRef}
			role="dialog"
			aria-label={t.gitBranch}
			data-testid="composer-branch-menu"
			data-placement={resolvedPlacement}
			data-overview-branch-menu={portal ? "true" : undefined}
			data-branch-menu-root={usePortalMenu ? "true" : undefined}
			className={
				usePortalMenu
					? `popover fixed ${summaryMode ? "z-[100]" : "z-[98]"} flex w-[236px] max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5`
					: `popover absolute left-0 z-50 flex w-[236px] max-w-[calc(100vw-24px)] flex-col overflow-hidden p-1.5 ${resolvedPlacement === "down" ? "top-full mt-2" : "bottom-full mb-2"}`
			}
			style={
				usePortalMenu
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

	const summaryNode =
		summaryMode && open && typeof document !== "undefined" ? (
			<BranchSummaryPopover
				cwd={cwd ?? ""}
				info={summaryInfo}
				loading={summaryLoading}
				error={summaryError}
				branchLabel={summaryBranchLabel}
				branchName={summaryBranchName}
				detached={summaryDetached}
				placement={placementPref}
				position={summaryPos}
				cardRef={summaryCardRef}
				branchRowRef={branchRowRef}
				branchMenuOpen={branchMenuOpen}
				onToggleBranchMenu={toggleBranchMenu}
				onRefresh={handleSummaryRefresh}
				onOpenDrawer={handleSummaryOpenDrawer}
				onOpenDiff={handleSummaryOpenDiff}
				onInfoUpdate={handleSummaryInfoUpdate}
				onBranchChanged={onBranchChanged}
				escapeHandlerRef={summaryEscapeRef}
			/>
		) : null;

	return (
		<div
			ref={wrapRef}
			className="relative flex min-w-0 items-center"
			onKeyDown={(event) => {
				if (!summaryMode && open && event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
					event.preventDefault();
					event.stopPropagation();
					closeMenu();
				}
			}}
		>
			{summaryMode ? (
				<button
					ref={triggerRef}
					type="button"
					data-testid="composer-branch-btn"
					data-open={open ? "true" : undefined}
					data-summary="true"
					disabled={disabled}
					aria-haspopup="dialog"
					aria-expanded={open}
					title={triggerLabel}
					aria-label={triggerLabel}
					data-compact={compact ? "true" : undefined}
					className={`pw-branch-pill inline-flex min-w-0 items-center ${triggerClassName}`}
					onClick={() => setOpen(!open)}
				>
					{busy ? (
						<IconRefreshOutline14 size={14} className="piweb-spin flex-none" aria-hidden="true" />
					) : (
						<IconBranchOutline16 size={14} className="flex-none" aria-hidden="true" />
					)}
					<span className="pw-branch-pill-name">{currentLabel}</span>
					{hasDiffStats ? (
						<span className="pw-branch-pill-diff" data-testid="composer-tray-diff">
							{statInsertions !== null ? <span className="pw-tray-ins">+{statInsertions}</span> : null}
							{statDeletions !== null ? <span className="pw-tray-del">−{statDeletions}</span> : null}
							{statAhead !== null ? <span className="pw-tray-ahead">↑{statAhead}</span> : null}
							{statChangedLabel ? <span className="pw-tray-changes">{statChangedLabel}</span> : null}
						</span>
					) : null}
				</button>
			) : (
				<button
					ref={triggerRef}
					type="button"
					data-testid="composer-branch-btn"
					data-open={open ? "true" : undefined}
					data-summary={summaryMode ? "true" : undefined}
					disabled={disabled}
					aria-haspopup="dialog"
					aria-expanded={open}
					title={triggerLabel}
					aria-label={triggerLabel}
					data-compact={compact ? "true" : undefined}
					className={`inline-flex min-w-0 items-center transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${compact ? "h-6 gap-1 rounded-md px-1.5" : "h-7 rounded-full px-2"} ${triggerClassName}`}
					style={{
						fontSize: compact ? 12 : "var(--dsh-ui-font-sm)",
						color: open ? "var(--dsw-label-primary)" : compact ? "var(--dsw-label-caption)" : "var(--dsw-label-secondary)",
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
							e.currentTarget.style.color = compact ? "var(--dsw-label-caption)" : "var(--dsw-label-secondary)";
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
			)}

			{summaryNode && typeof document !== "undefined" ? createPortal(summaryNode, document.body) : null}
			{usePortalMenu && typeof document !== "undefined" ? (menuNode ? createPortal(menuNode, document.body) : null) : menuNode}
		</div>
	);
});
