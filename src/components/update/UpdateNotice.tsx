"use client";

import { safeLocalStorage } from "@/lib/browser-storage";

/**
 * 左下角的轻量更新提示卡片：贴在侧栏底部「设置」上方，不遮挡对话与输入区；
 * 每次服务启动提醒一次（按启动标识记在 safeLocalStorage，刷新、多开标签页不重复）。
 *
 * 只列启动检查时就有新版本的那几项：
 * - 能直接更新的点「更新」，只更新 PiWeb；内置 Pi 随发行版升级；
 * - Windows 上的 npm 安装 PiWeb 不能替换运行中的自己，给命令和复制按钮；
 * - 装好后提示手动重启，进程不自己重启。
 * 状态和设置里的版本行共用（update-store），在哪边点都一样。
 */
import { useEffect, useState } from "react";
import { CopyCommand } from "@/components/update/CopyCommand";
import { loadUpdates, runUpdate, useUpdates, type TargetUpdate, type UpdateTarget } from "@/components/update/update-store";
import { useI18n } from "@/i18n";

/** 已经关掉过的那次启动的标识 */
export const UPDATE_NOTICE_KEY = "piweb.updateNotice";

const LABEL: Record<UpdateTarget, string> = { piweb: "PiWeb", pi: "Pi" };

export function UpdateNotice() {
	const { t } = useI18n();
	const updates = useUpdates();
	/** 读过 safeLocalStorage 之后才知道这次启动是否已经关掉过（服务端渲染没有 safeLocalStorage） */
	const [dismissed, setDismissed] = useState<string | null | undefined>(undefined);
	/** 启动检查时就有新版本的项：提示条只管这些，之后它们变成更新中 / 已更新 / 失败也留在条里 */
	const [offered, setOffered] = useState<UpdateTarget[] | null>(null);

	useEffect(() => {
		try {
			setDismissed(safeLocalStorage.getItem(UPDATE_NOTICE_KEY));
		} catch {
			setDismissed(null);
		}
		void loadUpdates();
	}, []);

	useEffect(() => {
		if (offered === null && updates.loaded) {
			const { phase, error } = updates.targets.piweb;
			setOffered(phase === "available" || (phase === "error" && Boolean(error)) ? ["piweb"] : []);
		}
	}, [offered, updates]);

	if (dismissed === undefined || !offered?.length || !updates.startId || dismissed === updates.startId) return null;
	const startId = updates.startId;
	const items = offered.map((target) => ({ target, ...updates.targets[target] }));
	const updatable = items.filter((item) => !item.command && (item.phase === "available" || item.phase === "error"));
	const restarting = items.some((item) => item.phase === "restarting");
	const updating = restarting || items.some((item) => item.phase === "updating");
	const anyUpdated = items.some((item) => item.phase === "updated");
	const dismiss = () => {
		try {
			safeLocalStorage.setItem(UPDATE_NOTICE_KEY, startId);
		} catch {
			/* 存不下就只关这一页 */
		}
		setDismissed(startId);
	};
	const updateAll = async () => {
		// 一个一个来：服务端同一时间只允许一个更新；前一个失败（比如有会话在跑）就停下
		for (const item of updatable) {
			if (!(await runUpdate(item.target))) break;
		}
	};
	const title = restarting ? t.updateNoticeRestartingTitle : updating ? t.updateNoticeUpdatingTitle : anyUpdated && !updatable.length ? t.updateNoticeDoneTitle : t.updateNoticeTitle;

	const hasError = items.some((item) => item.phase === "error");

	return (
		<div
			role="status"
			className="pointer-events-auto fixed left-3 top-14 z-[110] flex w-[min(calc(100vw-24px),240px)] flex-col gap-1.5 rounded-xl px-2.5 py-2 sm:top-auto sm:bottom-14"
			style={{
				fontSize: 11.5,
				lineHeight: 1.4,
				background: "var(--dsw-glass-popover)",
				backdropFilter: "blur(16px)",
				WebkitBackdropFilter: "blur(16px)",
				border: "0.5px solid var(--dsw-border-l2)",
				boxShadow: "var(--dsw-elevation-soft)",
			}}
			data-testid="update-notice"
		>
			<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
				<span className="flex items-center gap-1.5" style={{ fontWeight: 600, color: "var(--dsw-label-primary)" }}>
					<span
						className="inline-block h-1.5 w-1.5 flex-none rounded-full"
						aria-hidden="true"
						style={{ background: hasError ? "var(--dsw-danger)" : anyUpdated && !updatable.length ? "var(--dsw-success)" : "var(--dsw-accent)" }}
					/>
					<span>{title}</span>
				</span>
				{!updating ? (
					<div className="ml-auto flex items-center gap-1">
						<button
							type="button"
							className="rounded-full transition-colors hover:bg-[var(--dsw-hover)]"
							style={{ height: 22, padding: "0 7px", fontSize: 11, color: "var(--dsw-label-tertiary)" }}
							onClick={dismiss}
						>
							{anyUpdated || !updatable.length ? t.updateNoticeOk : t.updateNoticeLater}
						</button>
						{updatable.length ? (
							<button
								type="button"
								className="btn-primary-white"
								style={{ minHeight: 0, height: 22, padding: "0 9px", fontSize: 11 }}
								onClick={() => void updateAll()}
							>
								{t.updateNoticeUpdate}
							</button>
						) : null}
					</div>
				) : null}
			</div>
			{items.map((item) => (
				<div key={item.target} className="flex flex-col gap-1">
					<span className="flex items-center gap-1.5" style={{ fontSize: 11, color: "var(--dsw-label-secondary)", fontVariantNumeric: "tabular-nums" }}>
						<span style={{ color: "var(--dsw-label-primary)" }}>{LABEL[item.target]}</span>
						<ItemStatus item={item} />
					</span>
					{item.command && item.phase === "available" ? (
						<span className="flex flex-col gap-1">
							<span style={{ fontSize: 11, color: "var(--dsw-label-tertiary)" }}>{t.updateRunCommandHint}</span>
							<CopyCommand command={item.command} />
						</span>
					) : null}
				</div>
			))}
			{anyUpdated && !updating ? <span style={{ fontSize: 11, color: "var(--dsw-label-tertiary)" }}>{t.updateRestartHint}</span> : null}
		</div>
	);
}

function ItemStatus({ item }: { item: TargetUpdate }) {
	const { t } = useI18n();
	if (item.phase === "updating" || item.phase === "restarting") {
		return (
			<span className="flex items-center gap-1.5" style={{ color: "var(--dsw-label-tertiary)" }}>
				<span className="h-3 w-3 flex-none animate-spin rounded-full border-2 border-current border-t-transparent" />
				{item.phase === "restarting" ? t.restartingNow : t.updatingNow}
			</span>
		);
	}
	if (item.phase === "updated") return <span style={{ color: "var(--dsw-success)" }}>{t.updateNoticeUpdated.replace("{v}", item.latest)}</span>;
	if (item.phase === "error") {
		// npm / 构建的报错可能很长：只露三行，完整内容放在悬停提示里
		return (
			<span className="line-clamp-3 min-w-0 break-all" style={{ color: "var(--dsw-danger)" }} title={item.error}>
				{item.busy ? t.updateBusy : `${t.updateFailed}: ${item.error}`}
			</span>
		);
	}
	return <span>{`${item.current} → ${item.latest}`}</span>;
}
