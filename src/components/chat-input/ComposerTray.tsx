"use client";

/**
 * 输入卡下方的外部托盘行（不属于卡片边框内）：
 * 左：项目文件夹图标 + 短名 + BranchSelector（compact，胶囊内合并分支名与 Git 改动/领先统计）；
 * 右：可点击的输出速率、独立可点击的缓存命中率与上下文进度条。
 * 缓存命中率取最后一次真实 Pi 用量（与上下文弹窗口径一致），点击打开独立详情浮窗；
 * 进度条与百分比是同一个按钮，点击都打开 PiWeb 原来的完整居中上下文弹窗（分布 / 消息明细 / 模型 / 刷新等原信息不变）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type SVGProps } from "react";
import { IconFolderClose16 } from "@/components/icons";
import { IconFolderDashed16, IconGauge16 } from "@/components/icons-kettu";
import { BranchSelector, type BranchDiffStat } from "@/components/composer/BranchSelector";
import { ContextMeter } from "@/components/ContextMeter";
import { useComposerT } from "@/i18n-composer-kettu";
import { useUsageT } from "@/i18n-usage";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import type { TrajEntry, WebStats } from "@/lib/types";
import { cacheTailSignature, computeCacheMetrics } from "./cache-metrics";
import { CachePopover } from "./CachePopover";
import { computeSpeedMetrics, formatSpeedDuration, formatSpeedRate } from "./speed-metrics";
import { SpeedPopover } from "./SpeedPopover";
import type { ComposerGitSummary } from "./useGitSummary";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

/** 双层缓存服务器图标：托盘缓存胶囊使用。 */
function IconCacheServer16({ size = 17, ...rest }: IconProps) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.4}
			strokeLinecap="round"
			strokeLinejoin="round"
			{...rest}
		>
			<rect x="2.2" y="2.5" width="11.6" height="4.7" rx="1.5" />
			<rect x="2.2" y="8.8" width="11.6" height="4.7" rx="1.5" />
			<circle cx="4.9" cy="4.85" r="0.7" fill="currentColor" stroke="none" />
			<circle cx="4.9" cy="11.15" r="0.7" fill="currentColor" stroke="none" />
			<path d="M7.4 4.85h3.9M7.4 11.15h3.9" />
		</svg>
	);
}

type ContextMeterProps = ComponentProps<typeof ContextMeter>;

export interface ComposerTrayProps {
	projectPicker?: ReactNode;
	cwd?: string;
	disabled?: boolean;
	branchOpen: boolean;
	onBranchOpenChange: (open: boolean) => void;
	onBranchChanged?: () => void;
	gitRefreshKey?: number;
	gitSummary?: ComposerGitSummary | null;
	stats?: WebStats | null;
	trajectory?: readonly TrajEntry[] | null;
	contextVisible: boolean;
	contextPercent: number | null;
	contextTokens: number | null;
	contextWindow: number | null;
	model?: { provider: string; id: string; name: string };
	contextSource?: ContextMeterProps["source"];
}

/** 项目短名：cwd 的 basename；空 / __no_workspace__ / 无法取名时返回 null（显示「无项目」） */
export function projectShortName(cwd?: string | null): string | null {
	if (!cwd || isNoWorkspaceSentinel(cwd)) return null;
	const trimmed = cwd.replace(/[\\/]+$/, "");
	if (!trimmed) return cwd;
	if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
	const parts = trimmed.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] ?? null;
}

function finiteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function ComposerTray({
	projectPicker,
	cwd,
	disabled,
	branchOpen,
	onBranchOpenChange,
	onBranchChanged,
	gitRefreshKey,
	gitSummary,
	stats,
	trajectory,
	contextVisible,
	contextPercent,
	contextTokens,
	contextWindow,
	model,
	contextSource,
}: ComposerTrayProps) {
	const { t } = useComposerT();
	const { t: usageT } = useUsageT();
	const projectName = projectShortName(cwd);
	const [speedOpen, setSpeedOpen] = useState(false);
	const [cacheOpen, setCacheOpen] = useState(false);
	const [cachePopoverMounted, setCachePopoverMounted] = useState(false);
	const speedTriggerRef = useRef<HTMLButtonElement>(null);
	const cacheTriggerRef = useRef<HTMLButtonElement>(null);

	// ---- Git 摘要（/api/git?summary=1）：只显示真实存在的字段，缺失不伪造 ----
	const isRepo = gitSummary?.isRepo === true;
	const ahead = isRepo ? Math.max(0, finiteNumber(gitSummary?.ahead) ?? 0) : 0;
	const insertions = isRepo ? finiteNumber(gitSummary?.insertions) : null;
	const deletions = isRepo ? finiteNumber(gitSummary?.deletions) : null;
	const changed = isRepo
		? finiteNumber(gitSummary?.changesCount) ?? finiteNumber(gitSummary?.counts?.total)
		: null;
	// 统计并入分支胶囊：0 / 缺失不渲染，避免干净工作区出现 +0 −0
	const diffStat = useMemo<BranchDiffStat | null>(() => {
		if (!isRepo) return null;
		const ins = insertions !== null && insertions > 0 ? insertions : null;
		const del = deletions !== null && deletions > 0 ? deletions : null;
		const aheadCount = ahead > 0 ? ahead : 0;
		const changedLabel =
			ins === null && del === null && changed !== null && changed > 0
				? t.trayChanges.replace("{n}", String(changed))
				: null;
		if (ins === null && del === null && aheadCount === 0 && changedLabel === null) return null;
		return { insertions: ins, deletions: del, ahead: aheadCount, changedLabel };
	}, [isRepo, insertions, deletions, ahead, changed, t.trayChanges]);

	// ---- 输出速率：严格区分含首字等待的总速率与只算生成速率，不混算 ----
	const speedMetrics = useMemo(
		() => computeSpeedMetrics({ stats, trajectory, contextVisible }),
		[stats, trajectory, contextVisible],
	);

	useEffect(() => {
		if (branchOpen && speedOpen) setSpeedOpen(false);
	}, [branchOpen, speedOpen]);

	useEffect(() => {
		if (branchOpen && cacheOpen) setCacheOpen(false);
	}, [branchOpen, cacheOpen]);

	useEffect(() => {
		if (speedOpen && cacheOpen) setCacheOpen(false);
	}, [speedOpen, cacheOpen]);

	useEffect(() => {
		if (!speedMetrics.visible && speedOpen) setSpeedOpen(false);
	}, [speedMetrics.visible, speedOpen]);

	const handleSpeedClose = useCallback((restoreFocus: boolean) => {
		setSpeedOpen(false);
		if (restoreFocus) speedTriggerRef.current?.focus({ preventScroll: true });
	}, []);

	const handleCacheClose = useCallback((restoreFocus: boolean) => {
		setCacheOpen(false);
		if (restoreFocus) cacheTriggerRef.current?.focus({ preventScroll: true });
	}, []);

	const pillRateText = formatSpeedRate(speedMetrics.pillRate);
	const pillValueLabel = `${pillRateText} tok/s`;
	const durTemplates = { ms: t.speedDurMs, sec: t.speedDurSec, min: t.speedDurMin };
	const speedTitleParts: string[] = [`${t.traySpeedLabel}: ${pillValueLabel}`];
	if (speedMetrics.turn.measuredRequests > 0) {
		speedTitleParts.push(
			`${speedMetrics.turn.tokens.toLocaleString("en-US")} tok / ${formatSpeedDuration(speedMetrics.turn.durationMs, durTemplates)}`,
		);
	} else if (speedMetrics.session.rate !== null && speedMetrics.session.tokens > 0 && speedMetrics.session.durationMs > 0) {
		speedTitleParts.push(
			`${speedMetrics.session.tokens.toLocaleString("en-US")} tok / ${formatSpeedDuration(speedMetrics.session.durationMs, durTemplates)}`,
		);
	} else if (speedMetrics.visible) {
		speedTitleParts.push(
			speedMetrics.session.reason === "partial_summary_only"
				? t.speedReasonPartialSummaryOnly
				: t.speedReasonNoSessionTiming,
		);
	}
	const speedTitle = speedTitleParts.join(" · ");

	// ---- 缓存命中率：最后一次真实 Pi 用量（与上下文弹窗口径一致），不读会话累计 stats ----
	// getMessages 只是取最新消息引用（O(1)）；仅读取尾部消息生成变化信号，流式 token 只改正文时信号不变，
	// 不会触发 computeCacheMetrics 遍历历史；消息结束 / 压缩 / 切会话后才会重新读取有效上下文。
	const getContextMessages = contextSource?.getMessages;
	const staticContextMessages = contextSource?.messages;
	const contextSessionId = contextSource?.sessionId ?? null;
	const hasContextSource = Boolean(getContextMessages || staticContextMessages);
	const contextMessages = getContextMessages ? getContextMessages() : staticContextMessages ?? null;
	const cacheTail = cacheTailSignature(contextMessages);
	const cacheMetrics = useMemo(
		() => computeCacheMetrics({ messages: contextMessages, visible: speedMetrics.visible }),
		// eslint-disable-next-line react-hooks/exhaustive-deps -- 仅按尾部变化信号重算，避免流式 token / 速率刷新时扫描整份历史
		[getContextMessages, staticContextMessages, contextSessionId, hasContextSource, cacheTail, speedMetrics.visible],
	);

	useEffect(() => {
		if (!cacheMetrics.visible && cacheOpen) setCacheOpen(false);
	}, [cacheMetrics.visible, cacheOpen]);

	const cachePercentText = cacheMetrics.hitPercent !== null ? `${cacheMetrics.hitPercent}%` : "—";
	const cacheAriaLabel = `${t.trayCacheHit}: ${cachePercentText}`;
	const cacheTitle = cacheMetrics.hasUsage
		? [
				`${t.trayCacheHit}: ${cachePercentText}`,
				`${usageT.uTypeCacheRead} ${cacheMetrics.cacheRead.toLocaleString("en-US")} tok`,
				`${usageT.uTypeCacheWrite} ${cacheMetrics.cacheWrite.toLocaleString("en-US")} tok`,
				`${usageT.uCacheInput} ${cacheMetrics.input.toLocaleString("en-US")} tok`,
			].join(" · ")
		: `${t.trayCacheHit}: — · ${t.contextCacheNone}`;

	return (
		<div className="pw-composer-tray" data-testid="composer-tray">
			<div className="pw-tray-left">
				{projectPicker ?? (
					<span className="pw-tray-project" data-testid="composer-tray-project" title={cwd || t.noProjectLabel}>
						{projectName ? (
							<IconFolderClose16 size={19} style={{ flex: "none" }} aria-hidden="true" />
						) : (
							<IconFolderDashed16 size={19} style={{ flex: "none" }} aria-hidden="true" />
						)}
						<span className="pw-tray-project-name">{projectName ?? t.noProjectLabel}</span>
					</span>
				)}
				<BranchSelector
					cwd={cwd}
					disabled={disabled}
					refreshKey={gitRefreshKey}
					open={branchOpen}
					onOpenChange={onBranchOpenChange}
					onBranchChanged={onBranchChanged}
					compact
					diffStat={diffStat}
				/>
			</div>
			<div className="pw-tray-right">
				{speedMetrics.visible ? (
					<>
						<button
							ref={speedTriggerRef}
							type="button"
							className="pw-tray-speed"
							data-testid="composer-tray-speed"
							data-open={speedOpen ? "true" : undefined}
							aria-haspopup="dialog"
							aria-expanded={speedOpen}
							aria-label={t.speedTriggerAria.replace("{value}", pillValueLabel)}
							title={speedTitle}
							onClick={() => {
								setSpeedOpen((prev) => {
									const next = !prev;
									if (next) {
										if (branchOpen) onBranchOpenChange(false);
										setCacheOpen(false);
									}
									return next;
								});
							}}
						>
							<IconGauge16 size={17} style={{ flex: "none" }} aria-hidden="true" />
							<span className="pw-tray-speed-value">{pillRateText}</span>{" "}
							<span className="pw-tray-speed-unit">tok/s</span>
						</button>
						<SpeedPopover
							open={speedOpen}
							metrics={speedMetrics}
							triggerRef={speedTriggerRef}
							onClose={handleSpeedClose}
						/>
					</>
				) : null}
				{cacheMetrics.visible ? (
					<>
						<button
							ref={cacheTriggerRef}
							type="button"
							className="pw-tray-cache"
							data-testid="composer-tray-cache"
							data-open={cacheOpen ? "true" : undefined}
							aria-haspopup="dialog"
							aria-expanded={cacheOpen}
							aria-label={cacheAriaLabel}
							title={cacheTitle}
							onClick={() => {
								setCacheOpen((prev) => {
									const next = !prev;
									if (next) {
										setCachePopoverMounted(true);
										if (branchOpen) onBranchOpenChange(false);
										setSpeedOpen(false);
									}
									return next;
								});
							}}
						>
							<IconCacheServer16 size={17} style={{ flex: "none" }} aria-hidden="true" />
							<span className="pw-tray-cache-value" data-testid="composer-tray-cache-value">
								{cachePercentText}
							</span>
						</button>
						{cachePopoverMounted ? (
							<CachePopover
								open={cacheOpen}
								metrics={cacheMetrics}
								triggerRef={cacheTriggerRef}
								onClose={handleCacheClose}
							/>
						) : null}
					</>
				) : null}
				{contextVisible ? (
					<span className="pw-tray-context" title={t.trayContextLabel}>
						<ContextMeter
							percent={contextPercent}
							tokens={contextTokens}
							contextWindow={contextWindow}
							model={model}
							source={contextSource}
							showPercent
						/>
					</span>
				) : null}
			</div>
		</div>
	);
}
