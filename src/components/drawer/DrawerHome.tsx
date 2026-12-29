"use client";

import { memo, useCallback, useEffect, useState } from "react";
import { clientFetch as fetch } from "@/lib/client-fetch";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconDownloadOutline16,
	IconGitOutline16,
	IconTerminalOutline16,
} from "@/components/icons";
import { statusKindOf } from "@/components/git-workbench/changes";
import type { WorkbenchGitInfo } from "@/components/git-workbench/types";
import { useBoardT } from "@/i18n-board";
import { useGitWorkbenchT } from "@/i18n-git-workbench";
import { basenameOfPath } from "@/lib/kettu-board-client";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";
import type { DrawerHomeTool } from "./drawer-tabs";
import { IconArtifacts } from "./IconArtifacts";
import css from "./Drawer.module.css";

export interface DrawerHomeProps {
	cwd: string;
	workspaceName: string;
	/** 外部 Git 变更版本号：变化时重新读取首页 Git 卡片预览 */
	gitRefreshKey?: string | number;
	onSelect: (section: DrawerHomeTool) => void;
}

interface GitPreviewState {
	cwd: string;
	status: "idle" | "loading" | "ok" | "error";
	info: WorkbenchGitInfo | null;
}

const PREVIEW_FILE_LIMIT = 3;

/**
 * 右侧抽屉首页包含终端（T）、Git（G）、产物（A）和导入会话（I）。
 * - 终端：纯 CSS 微缩终端 + 真实项目名；
 * - Git：紫灰底深色小窗，分支胶囊与变更文件使用真实 /api/git 数据（无数据时只画示意线条，绝不编造分支名）；
 * - 导入会话：蓝紫底 + 错落纸页 + 导入箭头（纯装饰，不伪造任何会话数据）。
 * 卡片为原生 button，快捷键由 DrawerPanel 监听。
 * 进入首页不会挂载终端面板，因此不会自动启动终端。
 */
export const DrawerHome = memo(function DrawerHome({ cwd, workspaceName, gitRefreshKey, onSelect }: DrawerHomeProps) {
	const { t } = useBoardT();
	const { t: gt } = useGitWorkbenchT();
	const projectName = workspaceName.trim() || basenameOfPath(cwd) || "~";
	const selectTerminal = useCallback(() => onSelect("terminal"), [onSelect]);
	const selectGit = useCallback(() => onSelect("git"), [onSelect]);
	const selectImport = useCallback(() => onSelect("import"), [onSelect]);

	// ---------- Git 卡片预览：真实仓库数据，拒绝假数据 ----------
	const previewCwd = cwd.trim();
	const canFetch = Boolean(previewCwd) && !isNoWorkspaceSentinel(previewCwd);
	const [gitPreview, setGitPreview] = useState<GitPreviewState>({ cwd: "", status: "idle", info: null });

	useEffect(() => {
		if (!canFetch) {
			setGitPreview({ cwd: "", status: "idle", info: null });
			return;
		}
		const controller = new AbortController();
		let alive = true;
		setGitPreview({ cwd: previewCwd, status: "loading", info: null });
		void (async () => {
			try {
				const res = await fetch(`/api/git?cwd=${encodeURIComponent(previewCwd)}`, {
					signal: controller.signal,
					cache: "no-store",
				});
				const json = (await res.json().catch(() => null)) as { success?: boolean; data?: WorkbenchGitInfo | null } | null;
				if (!alive || controller.signal.aborted) return;
				if (res.ok && json?.success && json.data) setGitPreview({ cwd: previewCwd, status: "ok", info: json.data });
				else setGitPreview({ cwd: previewCwd, status: "error", info: null });
			} catch {
				if (alive && !controller.signal.aborted) setGitPreview({ cwd: previewCwd, status: "error", info: null });
			}
		})();
		return () => {
			alive = false;
			controller.abort();
		};
	}, [canFetch, previewCwd, gitRefreshKey]);

	const activePreview = gitPreview.cwd === previewCwd ? gitPreview : null;
	const loadingPreview = canFetch && (!activePreview || activePreview.status === "loading");
	const previewInfo = activePreview?.status === "ok" ? activePreview.info : null;
	const repoReady = Boolean(previewInfo?.available && previewInfo.isRepo);
	const previewFiles = repoReady ? (previewInfo?.files ?? []).slice(0, PREVIEW_FILE_LIMIT) : [];

	let branchLabel: string;
	if (!canFetch) branchLabel = gt("homeGitNoWorkspace");
	else if (loadingPreview) branchLabel = gt("homeGitLoading");
	else if (activePreview?.status === "error") branchLabel = gt("statusUnknown");
	else if (!previewInfo?.available) branchLabel = gt("homeGitUnavailable");
	else if (!previewInfo.isRepo) branchLabel = gt("homeGitNotRepo");
	else if (previewInfo.detached) branchLabel = gt("detachedHead");
	else if (previewInfo.branch) branchLabel = previewInfo.branch;
	else branchLabel = gt("homeGitEmptyRepo");

	const previewState = !canFetch
		? "no-workspace"
		: loadingPreview
			? "loading"
			: !previewInfo?.available
				? "unavailable"
				: !previewInfo.isRepo
					? "not-repo"
					: previewInfo.statusError
						? "status-error"
						: previewFiles.length > 0
							? "files"
							: "clean";

	return (
		<div className={css.homeWrap} data-testid="drawer-home">
			<div className={css.homeGrid}>
				<button
					type="button"
					className={css.card}
					data-testid="drawer-home-card-terminal"
					aria-keyshortcuts="T"
					title={`${t("drawerTabTerminal")} · T`}
					onClick={selectTerminal}
				>
					<span className={css.cardPreview} aria-hidden="true">
						<span className={css.previewTerminalBg} />
						<span className={css.previewTermWindow}>
							<span className={css.previewTermBar}>
								<i className={css.previewTermDot} />
								<i className={css.previewTermDot} />
								<i className={css.previewTermDot} />
								<span className={css.previewTermTitle} data-testid="drawer-home-terminal-project">
									{projectName}
								</span>
							</span>
							<span className={css.previewTermBody}>
								<span className={css.previewPrompt}>❯</span>
								<span className={css.previewCursor} />
							</span>
						</span>
					</span>
					<span className={css.cardFooter}>
						<span className={css.cardIcon} aria-hidden="true">
							<IconTerminalOutline16 size={15} />
						</span>
						<span className={css.cardTitle}>{t("drawerTabTerminal")}</span>
						<kbd className={css.keycap} aria-hidden="true">
							T
						</kbd>
					</span>
				</button>

				<button
					type="button"
					className={css.card}
					data-testid="drawer-home-card-git"
					aria-keyshortcuts="G"
					title={`${t("drawerTabGit")} · G`}
					onClick={selectGit}
				>
					<span className={`${css.cardPreview} ${css.cardPreviewGit}`} aria-hidden="true">
						<span className={css.previewGitBg} />
						<span className={css.previewGitWindow} data-testid="drawer-home-git-preview" data-state={previewState}>
							<span className={css.previewGitHead}>
								<span className={css.previewGitBranch} data-testid="drawer-home-git-branch">
									<IconBranchOutline16 size={9} />
									<span className={css.previewGitBranchText}>{branchLabel}</span>
								</span>
							</span>
							{previewFiles.length > 0 ? (
								<span className={css.previewGitFiles}>
									{previewFiles.map((file) => {
										const name = basenameOfPath(file.path) || file.path;
										const kind = statusKindOf(file);
										const hasAdd = typeof file.add === "number" && file.add > 0;
										const hasDel = typeof file.del === "number" && file.del > 0;
										return (
											<span className={css.previewGitFileRow} key={file.path} data-testid="drawer-home-git-file">
												<i className={css.previewGitFileDot} data-kind={kind} />
												<span className={css.previewGitFileText} title={file.path}>
													{name}
												</span>
												{!file.binary && hasAdd && (
													<span className={css.previewGitStat} data-tone="add">
														+{file.add}
													</span>
												)}
												{!file.binary && hasDel && (
													<span className={css.previewGitStat} data-tone="del">
														−{file.del}
													</span>
												)}
											</span>
										);
									})}
								</span>
							) : repoReady && !previewInfo?.statusError && previewState === "clean" ? (
								<span className={css.previewGitClean} data-testid="drawer-home-git-clean">
									<IconCheckOutline14 size={9} />
									<span>{gt("homeGitClean")}</span>
								</span>
							) : (
								<span className={css.previewGitSkeleton} data-testid="drawer-home-git-skeleton">
									<i className={css.previewGitSkeletonLine} data-w="74" />
									<i className={css.previewGitSkeletonLine} data-w="54" />
									<i className={css.previewGitSkeletonLine} data-w="64" />
								</span>
							)}
						</span>
					</span>
					<span className={css.cardFooter}>
						<span className={css.cardIcon} aria-hidden="true">
							<IconGitOutline16 size={15} />
						</span>
						<span className={css.cardTitle}>{t("drawerTabGit")}</span>
						<kbd className={css.keycap} aria-hidden="true">
							G
						</kbd>
					</span>
				</button>

				<button
					type="button"
					className={css.card}
					data-testid="drawer-home-card-artifacts"
					aria-keyshortcuts="A"
					title={`${t("sectionArtifacts")} · A`}
					onClick={() => onSelect("artifacts")}
				>
					<span className={`${css.cardPreview} ${css.artifactsPreview}`} aria-hidden="true">
						<span className={css.artifactsPaper}><IconArtifacts size={26} /></span>
					</span>
					<span className={css.cardFooter}>
						<span className={css.cardIcon}><IconArtifacts size={15} /></span>
						<span className={css.cardTitle}>{t("sectionArtifacts")}</span>
						<kbd className={css.keycap} aria-hidden="true">A</kbd>
					</span>
				</button>

				<button
					type="button"
					className={css.card}
					data-testid="drawer-home-card-import"
					aria-keyshortcuts="I"
					title={`${t("drawerTabImport")} · I`}
					onClick={selectImport}
				>
					<span className={css.cardPreview} aria-hidden="true">
						<span className={css.previewImportBg} />
						<span className={css.previewSheets}>
							<span className={css.previewSheet} data-pos="left">
								<i className={css.sheetDot} />
								<i className={css.sheetLine} data-w="80" />
								<i className={css.sheetLine} data-w="55" />
							</span>
							<span className={css.previewSheet} data-pos="mid">
								<i className={css.sheetDot} />
								<i className={css.sheetLine} data-w="85" />
								<i className={css.sheetLine} data-w="65" />
								<i className={css.sheetLine} data-w="40" />
							</span>
							<span className={css.previewSheet} data-pos="right">
								<i className={css.sheetDot} />
								<i className={css.sheetLine} data-w="75" />
								<i className={css.sheetLine} data-w="50" />
							</span>
						</span>
						<span className={css.previewImportArrow}>
							<IconDownloadOutline16 size={12} />
						</span>
					</span>
					<span className={css.cardFooter}>
						<span className={css.cardIcon} aria-hidden="true">
							<IconDownloadOutline16 size={15} />
						</span>
						<span className={css.cardTitle}>{t("drawerTabImport")}</span>
						<kbd className={css.keycap} aria-hidden="true">
							I
						</kbd>
					</span>
				</button>
			</div>
		</div>
	);
});
