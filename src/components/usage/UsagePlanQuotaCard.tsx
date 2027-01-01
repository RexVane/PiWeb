"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { clientFetch } from "@/lib/client-fetch";
import { useExitTransition } from "@/hooks/useExitTransition";
import type { QuotaWindow } from "@/lib/provider-usage";
import { fill, type UsageDict } from "@/i18n-usage";
import { parseResetAt } from "@/lib/usage-stats-shared";
import {
	clampQuotaPercent,
	formatPlanResetCountdown,
	nearestUpcomingReset,
	quotaWindowHeading,
	runQuotaProbes,
	selectQuotaProviderTargets,
	summarizeQuotaWindows,
	type QuotaProviderLike,
	type QuotaProviderState,
	type QuotaProviderTarget,
} from "./usage-quota-probe";
import { ChevronRightIcon, GaugeIcon, RefreshIcon } from "./UsageIcons";
import styles from "./UsageWorkspaceView.module.css";

const RING_SIZE = 52;
const RING_RADIUS = 20;
const RING_STROKE = 5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/** 重置倒计时刷新间隔：30 秒一跳，文案按分钟显示。 */
const COUNTDOWN_TICK_MS = 30_000;

type Phase = "loading" | "ready" | "error";
type BadgeStatus = "quota" | "error" | "pending";

function badgeStatusOf(state: QuotaProviderState | undefined): BadgeStatus {
	if (state?.status === "quota") return "quota";
	if (state?.status === "error") return "error";
	return "pending";
}

function ringColorFor(remainingPercent: number): string {
	if (typeof remainingPercent !== "number" || !Number.isFinite(remainingPercent) || remainingPercent <= 0) return "var(--dsw-danger)";
	if (remainingPercent <= 20) return "var(--dsw-warn)";
	return "var(--dsw-success)";
}

/**
 * 探测失败的具体原因（见 usage-quota-probe 的 errorState）：
 * not-quota = 该提供方不返回额度、no-windows = 没有可用窗口、request-failed = 请求本身失败。
 * 三者含义不同，一律显示「读取失败」会让用户无法判断该换凭证还是该等服务端。
 */
function planErrorText(error: string | undefined, t: UsageDict): string {
	if (error === "not-quota") return t.uPlanErrorNotQuota;
	if (error === "no-windows") return t.uPlanErrorNoWindows;
	if (error === "request-failed") return t.uPlanErrorRequestFailed;
	return t.uPlanProviderError;
}

function QuotaWindowRing({
	providerId,
	providerName,
	window,
	index,
	nowMs,
	t,
}: {
	providerId: string;
	providerName: string;
	window: QuotaWindow;
	index: number;
	nowMs: number;
	t: UsageDict;
}) {
	const rawPercent = window.remainingPercent;
	const percent = clampQuotaPercent(rawPercent);
	const rounded = typeof rawPercent === "number" && Number.isFinite(rawPercent) ? Math.round(rawPercent) : 0;
	const dash = (percent / 100) * RING_CIRCUMFERENCE;
	const heading = quotaWindowHeading(window, t);
	const resetAt = parseResetAt(window.resetAt);
	const resetText = resetAt !== null ? formatPlanResetCountdown(resetAt, nowMs, t) : null;
	const ariaLabel = `${providerName} ${heading} ${fill(t.uPlanRemaining, { percent: rounded })}`;
	return (
		<div className={styles.planWindowItem} data-testid={`usage-plan-window-${providerId}-${index}`} data-window-index={index} title={ariaLabel}>
			<svg
				className={styles.planRingSvg}
				width={RING_SIZE}
				height={RING_SIZE}
				viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
				role="img"
				aria-label={ariaLabel}
			>
				<circle cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RING_RADIUS} fill="none" stroke="var(--dsw-border-l1)" strokeWidth={RING_STROKE} />
				<circle
					cx={RING_SIZE / 2}
					cy={RING_SIZE / 2}
					r={RING_RADIUS}
					fill="none"
					stroke={ringColorFor(rawPercent)}
					strokeWidth={RING_STROKE}
					strokeLinecap="round"
					strokeDasharray={`${dash} ${RING_CIRCUMFERENCE - dash}`}
					transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
				/>
				<text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" fontSize="11.5" fontWeight="600" fill="var(--dsw-label-primary)">
					{rounded}%
				</text>
			</svg>
			<span className={styles.planWindowLabel}>{heading}</span>
			{resetText ? (
				<span className={styles.planWindowReset} data-testid={`usage-plan-reset-${providerId}-${index}`}>
					{resetText}
				</span>
			) : null}
		</div>
	);
}

export interface UsagePlanQuotaCardProps {
	t: UsageDict;
	onOpenSettings?: () => void;
}

/**
 * 行 1 右侧「套餐额度」大卡：独立异步探测已登录订阅的 quota 窗口（失败绝不影响日志统计）。
 * - 只探测 quota 白名单里 authReady && !authCommand 的提供方（xai 与余额型 API 提供方永不调用）；
 * - 多提供方用徽章切换；单个提供方的全部窗口各画一个圆环并显示独立重置倒计时；
 * - 未配置与读取失败分开呈现，失败可手动重试；轮询带并发上限与卸载/重载取消。
 */
export function UsagePlanQuotaCard({ t, onOpenSettings }: UsagePlanQuotaCardProps) {
	const [phase, setPhase] = useState<Phase>("loading");
	const [targets, setTargets] = useState<QuotaProviderTarget[] | null>(null);
	const [states, setStates] = useState<Record<string, QuotaProviderState>>({});
	const [activeId, setActiveId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const [unconfiguredOpen, setUnconfiguredOpen] = useState(false);
	const showUnconfiguredPopover = useExitTransition(unconfiguredOpen);
	const seqRef = useRef(0);
	const abortRef = useRef<AbortController | null>(null);
	const unconfiguredAnchorRef = useRef<HTMLSpanElement | null>(null);
	const unconfiguredTriggerRef = useRef<HTMLButtonElement | null>(null);
	const unconfiguredPopoverId = useId();

	const load = useCallback(async (force: boolean) => {
		const seq = ++seqRef.current;
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setBusy(true);
		setPhase((current) => (current === "ready" ? current : "loading"));
		try {
			const response = await clientFetch("/api/models?view=usage", { timeoutMs: 30_000, signal: controller.signal });
			const json = (await response.json().catch(() => null)) as { success?: boolean; data?: { providers?: QuotaProviderLike[] } } | null;
			if (seq !== seqRef.current || controller.signal.aborted) return;
			if (!response.ok || !json || json.success === false) throw new Error("models request failed");
			const providers = Array.isArray(json.data?.providers) ? json.data!.providers! : [];
			const nextTargets = selectQuotaProviderTargets(providers);
			setTargets(nextTargets);
			setStates((prev) => {
				const next: Record<string, QuotaProviderState> = {};
				for (const target of nextTargets) {
					if (!target.eligible) {
						next[target.providerId] = {
							providerId: target.providerId,
							providerName: target.providerName,
							oauthStored: target.oauthStored,
							status: "unconfigured",
							usage: null,
							windows: [],
						};
						continue;
					}
					const previous = prev[target.providerId];
					// 刷新时保留上一次的额度结果直到新结果到达，避免闪烁；未配置/不存在则等待探测。
					if (previous && previous.status !== "unconfigured") {
						next[target.providerId] = { ...previous, providerName: target.providerName, oauthStored: target.oauthStored };
					}
				}
				return next;
			});
			setPhase("ready");
			if (nextTargets.some((target) => target.eligible)) {
				const run = await runQuotaProbes(nextTargets, {
					force,
					signal: controller.signal,
					onResult: (state) => {
						if (seq !== seqRef.current || controller.signal.aborted) return;
						setStates((prev) => ({ ...prev, [state.providerId]: state }));
					},
				});
				if (seq !== seqRef.current || controller.signal.aborted || run.aborted) return;
				setStates((prev) => {
					const next = { ...prev };
					for (const state of run.states) next[state.providerId] = state;
					return next;
				});
			}
			if (seq === seqRef.current) setNowMs(Date.now());
		} catch {
			if (seq !== seqRef.current || controller.signal.aborted) return;
			setPhase("error");
		} finally {
			if (seq === seqRef.current) setBusy(false);
		}
	}, []);

	useEffect(() => {
		void load(false);
		return () => {
			seqRef.current += 1;
			abortRef.current?.abort();
		};
	}, [load]);

	useEffect(() => {
		const timer = setInterval(() => {
			if (typeof document === "undefined" || document.visibilityState !== "hidden") setNowMs(Date.now());
		}, COUNTDOWN_TICK_MS);
		return () => clearInterval(timer);
	}, []);

	const openSettings = useCallback(() => {
		try {
			window.dispatchEvent(new CustomEvent("piweb:open-settings", { detail: { section: "models" } }));
		} catch {
			/* CustomEvent 不可用时忽略 */
		}
		onOpenSettings?.();
	}, [onOpenSettings]);

	const allTargets = targets ?? [];
	// 探测后服务端未返回额度（例如仅 API key 登录、没有订阅凭证）的提供方归入「未配置」，不再占徽章位。
	const resolvedUnconfigured = new Set(
		allTargets.filter((target) => target.eligible && states[target.providerId]?.status === "unconfigured").map((target) => target.providerId),
	);
	const badgeTargets = allTargets.filter((target) => target.eligible && !resolvedUnconfigured.has(target.providerId));
	const unconfiguredTargets = allTargets.filter((target) => !target.eligible || resolvedUnconfigured.has(target.providerId));
	const hasCompactUnconfigured = unconfiguredTargets.length >= 4;
	const unconfiguredFullNames = unconfiguredTargets.map((target) => target.providerName).join(" · ");
	const unconfiguredFullText = unconfiguredFullNames ? fill(t.uPlanUnconfigured, { names: unconfiguredFullNames }) : "";
	const unconfiguredPrefixText = hasCompactUnconfigured
		? fill(t.uPlanUnconfigured, { names: unconfiguredTargets.slice(0, 2).map((target) => target.providerName).join(" · ") })
		: unconfiguredFullText;
	const unconfiguredExtraCount = hasCompactUnconfigured ? unconfiguredTargets.length - 2 : 0;

	useEffect(() => {
		if (!hasCompactUnconfigured && unconfiguredOpen) setUnconfiguredOpen(false);
	}, [hasCompactUnconfigured, unconfiguredOpen]);

	useEffect(() => {
		if (!unconfiguredOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (unconfiguredAnchorRef.current && target instanceof Node && unconfiguredAnchorRef.current.contains(target)) return;
			setUnconfiguredOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing) return;
			event.preventDefault();
			setUnconfiguredOpen(false);
			unconfiguredTriggerRef.current?.focus({ preventScroll: true });
		};
		const onScroll = () => setUnconfiguredOpen(false);
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		document.addEventListener("scroll", onScroll, { capture: true, passive: true });
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
			document.removeEventListener("scroll", onScroll, true);
		};
	}, [unconfiguredOpen]);

	const activeTarget =
		badgeTargets.find((target) => target.providerId === activeId) ??
		badgeTargets.find((target) => states[target.providerId]?.status === "quota") ??
		badgeTargets[0] ??
		null;
	const activeState = activeTarget ? states[activeTarget.providerId] : undefined;
	const activeWindows = activeState?.status === "quota" ? activeState.windows : [];
	const summary = summarizeQuotaWindows(activeWindows);
	const nextReset = nearestUpcomingReset(activeWindows, nowMs);
	const footText =
		nextReset !== null
			? formatPlanResetCountdown(nextReset, nowMs, t)
			: fill(t.uPlanLowestRemaining, { percent: Math.round(summary.lowestRemaining) });

	const unconfiguredLine = unconfiguredFullText ? (
		hasCompactUnconfigured ? (
			<span className={styles.planFootUnconfiguredWrap} ref={unconfiguredAnchorRef}>
				<button
					type="button"
					ref={unconfiguredTriggerRef}
					className={styles.planFootTrigger}
					title={unconfiguredFullText}
					aria-label={unconfiguredFullText}
					aria-expanded={unconfiguredOpen}
					aria-controls={showUnconfiguredPopover ? unconfiguredPopoverId : undefined}
					data-testid="usage-plan-unconfigured"
					onClick={() => setUnconfiguredOpen((open) => !open)}
				>
					<span className={styles.planFootMuted}>{unconfiguredPrefixText}</span>
					<span className={styles.planFootMore}>{` +${unconfiguredExtraCount}`}</span>
				</button>
				{showUnconfiguredPopover ? (
					<div
						id={unconfiguredPopoverId}
						className={`${styles.planUnconfiguredPopover} pw-popup-motion`}
						role="region"
						aria-label={unconfiguredFullText}
						data-testid="usage-plan-unconfigured-popover"
						data-open={unconfiguredOpen}
						aria-hidden={!unconfiguredOpen || undefined}
						inert={!unconfiguredOpen || undefined}
					>
						{unconfiguredFullText}
					</div>
				) : null}
			</span>
		) : (
			<span className={styles.planFootMuted} title={unconfiguredFullText} data-testid="usage-plan-unconfigured">
				{unconfiguredFullText}
			</span>
		)
	) : null;

	const pendingBody = (
		<div className={styles.planBody}>
			<div className={styles.planMain}>
				<span className={styles.planFoot}>{t.uPlanLoading}</span>
				<div className={`${styles.skeleton} ${styles.skeletonLine}`} style={{ height: 26, width: 150 }} />
			</div>
		</div>
	);

	const retryButton = (label: string) => (
		<button type="button" className={styles.ghostButton} disabled={busy} onClick={() => void load(true)}>
			{label}
		</button>
	);

	let badges: ReactNode = null;
	let content: ReactNode;
	if (phase === "loading" && targets === null) {
		content = pendingBody;
	} else if (phase === "error") {
		content = (
			<div className={styles.planBody}>
				<div className={styles.planMain}>
					<span className={styles.planFoot} data-testid="usage-plan-error">
						{t.uPlanError}
					</span>
					<div className={styles.planHintActions}>{retryButton(t.uRetry)}</div>
				</div>
			</div>
		);
	} else if (allTargets.length === 0) {
		// 列表里没有任何 quota 白名单提供方
		content = (
			<div className={styles.planBody}>
				<div className={styles.planMain}>
					<div className={styles.planHint}>{t.uPlanEmptyHint}</div>
					<div className={styles.planHintActions}>
						<button type="button" className={styles.ghostButton} onClick={openSettings}>
							{t.uPlanConfigure}
						</button>
					</div>
				</div>
			</div>
		);
	} else if (badgeTargets.length === 0) {
		// 白名单提供方存在但都未登录 / 走命令凭证：不探测，明确提示未配置
		content = (
			<div className={styles.planBody}>
				<div className={styles.planMain}>
					<div className={styles.planHint}>{t.uPlanEmptyHint}</div>
					<div className={styles.planHintActions}>
						<button type="button" className={styles.ghostButton} onClick={openSettings}>
							{t.uPlanConfigure}
						</button>
						{unconfiguredLine}
					</div>
				</div>
			</div>
		);
	} else {
		badges = (
			<div className={styles.planBadges} role="tablist" aria-label={t.uPlanProvidersAria} data-testid="usage-plan-badges">
				{badgeTargets.map((target) => {
					const status = badgeStatusOf(states[target.providerId]);
					const selected = activeTarget?.providerId === target.providerId;
					return (
						<button
							key={target.providerId}
							type="button"
							role="tab"
							aria-selected={selected}
							data-active={selected ? "true" : undefined}
							data-status={status}
							className={styles.planBadge}
							data-testid={`usage-plan-badge-${target.providerId}`}
							title={target.oauthStored ? `${target.providerName} · OAuth` : target.providerName}
							onClick={() => setActiveId(target.providerId)}
						>
							<span className={styles.planBadgeDot} data-status={status} aria-hidden="true" />
							<span className={styles.planBadgeName}>{target.providerName}</span>
						</button>
					);
				})}
			</div>
		);

		let activeBody: ReactNode;
		if (!activeTarget || !activeState) {
			activeBody = pendingBody;
		} else if (activeState.status === "quota") {
			activeBody = (
				<div className={styles.planBody}>
					<div className={styles.planMain}>
						{summary.exhausted > 0 ? (
							<div className={styles.planBigRow}>
								<span className={styles.planValue} data-testid="usage-plan-exhausted">
									{summary.exhausted}
								</span>
								<span className={styles.planUnit}>{t.uPlanWindowsExhausted}</span>
							</div>
						) : (
							<div className={styles.planBigRow}>
								<span className={styles.planValueWord} data-testid="usage-plan-plenty">
									{t.uPlanPlenty}
								</span>
							</div>
						)}
						<div className={styles.planFootRow}>
							<span className={styles.planFoot} data-testid="usage-plan-foot">
								{footText}
							</span>
							{unconfiguredLine}
						</div>
					</div>
					<div className={styles.planWindowsWrap}>
						<div className={styles.planWindows} role="list" aria-label={t.uPlanWindowsAria} data-testid="usage-plan-windows">
							{activeState.windows.map((window, index) => (
								<QuotaWindowRing
									key={`${activeTarget.providerId}-${index}`}
									providerId={activeTarget.providerId}
									providerName={activeTarget.providerName}
									window={window}
									index={index}
									nowMs={nowMs}
									t={t}
								/>
							))}
						</div>
					</div>
				</div>
			);
		} else if (activeState.status === "error") {
			activeBody = (
				<div className={styles.planBody}>
					<div className={styles.planMain}>
						<span className={styles.planFoot} data-testid="usage-plan-provider-error">
							{planErrorText(activeState.error, t)}
						</span>
						<div className={styles.planHintActions}>{retryButton(t.uRetry)}</div>
						{unconfiguredLine ? <div className={styles.planFootRow}>{unconfiguredLine}</div> : null}
					</div>
				</div>
			);
		} else {
			// unconfigured 不会进入 badgeTargets；兜底按未配置展示
			activeBody = (
				<div className={styles.planBody}>
					<div className={styles.planMain}>
						<div className={styles.planHint}>{t.uPlanEmptyHint}</div>
					</div>
				</div>
			);
		}

		content = activeBody;
	}

	return (
		<section className={styles.planCard} aria-labelledby="usage-plan-card-title" data-testid="usage-plan-card">
			<div className={styles.cardTitleRow}>
				<h2 id="usage-plan-card-title" className={styles.cardTitle}>
					<GaugeIcon size={15} className={styles.cardTitleIcon} />
					{t.uPlanTitle}
				</h2>
				{badges}
				<div className={styles.planHeadRight}>
					<button
						type="button"
						className={styles.iconButton}
						aria-label={t.uPlanRefresh}
						title={t.uPlanReadOnlyNote}
						disabled={busy}
						onClick={() => void load(true)}
					>
						<RefreshIcon size={14} className={busy ? styles.spinning : undefined} />
					</button>
					<button type="button" className={styles.iconButton} aria-label={t.uPlanOpenSettings} title={t.uPlanOpenSettings} onClick={openSettings}>
						<ChevronRightIcon size={14} />
					</button>
				</div>
			</div>
			{content}
		</section>
	);
}
