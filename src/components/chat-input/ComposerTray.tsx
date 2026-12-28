"use client";

/**
 * 输入卡下方的外部托盘行（不属于卡片边框内）：
 * 左：项目文件夹图标 + 短名 + BranchSelector（compact）+ Git 改动/领先统计；
 * 右：仅保留 深浅跟随的紧凑圆角速度胶囊（速度表图标 + 数字 + 低对比 tok/s）、
 *     小数据库图标 + 缓存命中率百分比、以及圆环 + 上下文占用百分比（ContextMeter showPercent）。
 * 圆环与百分比是同一个按钮，点击都打开 PiWeb 原来的完整居中上下文弹窗（分布 / 消息明细 / 模型 / 刷新等原信息不变）。
 * 旧布局里托盘最左的网格图标、最右的工具箱图标、权限胶囊与轮数/LLM/耗时长行一律不渲染。
 */
import type { ComponentProps } from "react";
import { IconDatabaseOutline16, IconFolderClose16 } from "@/components/icons";
import { IconFolderDashed16, IconGauge16 } from "@/components/icons-kettu";
import { BranchSelector } from "@/components/composer/BranchSelector";
import { ContextMeter } from "@/components/ContextMeter";
import { useComposerT } from "@/i18n-composer-kettu";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import type { WebStats } from "@/lib/types";
import type { ComposerGitSummary } from "./useGitSummary";

type ContextMeterProps = ComponentProps<typeof ContextMeter>;

export interface ComposerTrayProps {
	cwd?: string;
	disabled?: boolean;
	branchOpen: boolean;
	onBranchOpenChange: (open: boolean) => void;
	onBranchChanged?: () => void;
	gitRefreshKey?: number;
	gitSummary?: ComposerGitSummary | null;
	stats?: WebStats | null;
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
	cwd,
	disabled,
	branchOpen,
	onBranchOpenChange,
	onBranchChanged,
	gitRefreshKey,
	gitSummary,
	stats,
	contextVisible,
	contextPercent,
	contextTokens,
	contextWindow,
	model,
	contextSource,
}: ComposerTrayProps) {
	const { t } = useComposerT();
	const projectName = projectShortName(cwd);

	// ---- Git 摘要（/api/git?summary=1）：只显示真实存在的字段，缺失不伪造 ----
	const isRepo = gitSummary?.isRepo === true;
	const ahead = isRepo ? Math.max(0, finiteNumber(gitSummary?.ahead) ?? 0) : 0;
	const insertions = isRepo ? finiteNumber(gitSummary?.insertions) : null;
	const deletions = isRepo ? finiteNumber(gitSummary?.deletions) : null;
	const changed = isRepo
		? finiteNumber(gitSummary?.changesCount) ?? finiteNumber(gitSummary?.counts?.total)
		: null;
	const hasDiffStat = insertions !== null || deletions !== null || ahead > 0 || (changed !== null && changed > 0);

	// ---- 输出速率：decodeTokens / (decodeMs / 1000) ----
	const rate =
		stats && stats.decodeMs > 0 && stats.decodeTokens > 0
			? Math.round(stats.decodeTokens / (stats.decodeMs / 1000))
			: null;
	const speedTitle = stats && rate !== null
		? `${t.traySpeedLabel}: ${rate} tok/s · ${stats.decodeTokens.toLocaleString("en-US")} tok / ${(stats.decodeMs / 1000).toFixed(1)} s · LLM ${(stats.llmMs / 1000).toFixed(1)} s · tools ${(stats.toolMs / 1000).toFixed(1)} s · ${stats.totalMessages} msg · $${stats.cost.toFixed(4)}`
		: undefined;

	// ---- 缓存命中率：cacheRead / (input + cacheRead + cacheWrite)；无缓存数据不显示 ----
	const cacheRead = stats?.tokens.cacheRead ?? 0;
	const cacheWrite = stats?.tokens.cacheWrite ?? 0;
	const cacheInput = stats?.tokens.input ?? 0;
	const cacheDenom = cacheInput + cacheRead + cacheWrite;
	const cacheRate =
		stats && cacheDenom > 0 && (cacheRead > 0 || cacheWrite > 0)
			? cacheRead / cacheDenom
			: null;
	const cachePercent = cacheRate !== null ? Math.round(cacheRate * 100) : null;
	const cacheTitle = stats && cacheRate !== null
		? `${t.trayCacheHit}: ${cachePercent}% · cache read ${cacheRead.toLocaleString("en-US")} tok · cache write ${cacheWrite.toLocaleString("en-US")} tok · input ${cacheInput.toLocaleString("en-US")} tok`
		: undefined;

	return (
		<div className="pw-composer-tray" data-testid="composer-tray">
			<div className="pw-tray-left">
				<span className="pw-tray-project" data-testid="composer-tray-project" title={cwd || t.noProjectLabel}>
					{projectName ? (
						<IconFolderClose16 size={13} style={{ flex: "none" }} aria-hidden="true" />
					) : (
						<IconFolderDashed16 size={13} style={{ flex: "none" }} aria-hidden="true" />
					)}
					<span className="pw-tray-project-name">{projectName ?? t.noProjectLabel}</span>
				</span>
				<BranchSelector
					cwd={cwd}
					disabled={disabled}
					refreshKey={gitRefreshKey}
					open={branchOpen}
					onOpenChange={onBranchOpenChange}
					onBranchChanged={onBranchChanged}
					compact
				/>
				{hasDiffStat ? (
					<span
						className="pw-tray-diff"
						data-testid="composer-tray-diff"
						title={isRepo ? `${t.trayBranchLabel}${gitSummary?.branch ? `: ${gitSummary.branch}` : ""}` : undefined}
					>
						{insertions !== null ? <span className="pw-tray-ins">+{insertions}</span> : null}
						{deletions !== null ? <span className="pw-tray-del">−{deletions}</span> : null}
						{ahead > 0 ? <span className="pw-tray-ahead">↑{ahead}</span> : null}
						{insertions === null && deletions === null && changed !== null && changed > 0 ? (
							<span className="pw-tray-changes">{t.trayChanges.replace("{n}", String(changed))}</span>
						) : null}
					</span>
				) : null}
			</div>
			<div className="pw-tray-right">
				{rate !== null ? (
					<span className="pw-tray-speed" data-testid="composer-tray-speed" title={speedTitle}>
						<IconGauge16 size={13} style={{ flex: "none" }} aria-hidden="true" />
						<span className="pw-tray-speed-value">{rate}</span>{" "}
						<span className="pw-tray-speed-unit">tok/s</span>
					</span>
				) : null}
				{cachePercent !== null ? (
					<span className="pw-tray-cache" data-testid="composer-tray-cache" title={cacheTitle}>
						<IconDatabaseOutline16 size={13} style={{ flex: "none" }} aria-hidden="true" />
						<span>{cachePercent}%</span>
					</span>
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
