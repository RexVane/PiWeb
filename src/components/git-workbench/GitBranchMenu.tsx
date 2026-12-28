"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	IconBranchOutline16,
	IconCheckOutline14,
	IconChevronDown14,
	IconRefreshOutline14,
} from "@/components/icons";
import { useI18n } from "@/i18n";
import type { GitWorkbenchTranslate } from "@/i18n-git-workbench";
import { runSwitchBranch } from "./api";
import type { SwitchBranchResult, WorkbenchBranchItem, WorkbenchBranches, WorkbenchGitInfo } from "./types";
import css from "./GitWorkbench.module.css";

export interface GitBranchMenuProps {
	cwd: string;
	info: WorkbenchGitInfo;
	branches: WorkbenchBranches | null;
	t: GitWorkbenchTranslate;
	/** 其它写操作占锁时禁用切换 */
	disabled: boolean;
	acquireWrite: () => number;
	releaseWrite: (token: number) => void;
	onSwitched: (result: SwitchBranchResult) => void;
}

/**
 * Git 标签页顶栏左侧的分支下拉（自有实现，不改动 composer/BranchSelector）：
 * 原分支菜单向下展开，列出真实本地 / 远端分支，点击后走既有 switchBranch 写接口。
 */
export function GitBranchMenu({ cwd, info, branches, t, disabled, acquireWrite, releaseWrite, onSwitched }: GitBranchMenuProps) {
	const { t: baseT } = useI18n();
	const [open, setOpen] = useState(false);
	const [switching, setSwitching] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const switchingRef = useRef(false);
	const aliveRef = useRef(true);
	const seqRef = useRef(0);
	const wrapRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
			seqRef.current += 1;
			switchingRef.current = false;
		};
	}, []);

	useEffect(() => {
		seqRef.current += 1;
		switchingRef.current = false;
		setSwitching(null);
		setOpen(false);
		setError(null);
	}, [cwd]);

	const closeMenu = useCallback(() => {
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
	}, []);

	useEffect(() => {
		if (!open) return;
		const outside = (event: Event) => {
			const target = event.target as Node | null;
			if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return;
			setOpen(false);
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
	}, [open, closeMenu]);

	const hasBranch = Boolean(info.branch) || info.detached;
	if (!hasBranch) {
		return (
			<span className={css.branchStatic} data-testid="git-workbench-branch-static" title={t("emptyRepo")}>
				<IconBranchOutline16 size={14} aria-hidden="true" />
				<span className={css.branchBtnText}>{t("emptyRepo")}</span>
			</span>
		);
	}

	const currentLabel = info.detached ? baseT.gitDetached : (info.branch ?? baseT.gitDetached);
	const local = branches?.local ?? [];
	const remote = branches?.remote ?? [];

	const switchTo = async (branch: WorkbenchBranchItem) => {
		if (switchingRef.current) return;
		if (branch.current) {
			closeMenu();
			return;
		}
		const lock = acquireWrite();
		if (!lock) return;
		switchingRef.current = true;
		const seq = ++seqRef.current;
		setSwitching(branch.name);
		setError(null);
		const result = await runSwitchBranch(cwd, branch.name, branch.kind);
		if (!aliveRef.current) return;
		const fresh = seq === seqRef.current;
		switchingRef.current = false;
		setSwitching(null);
		if (!fresh) return;
		releaseWrite(lock);
		if (!result.ok || !result.data) {
			if (!result.aborted) setError(result.error || t("actionFailed"));
			return;
		}
		setOpen(false);
		triggerRef.current?.focus({ preventScroll: true });
		onSwitched(result.data);
	};

	return (
		<div className={css.branchMenuWrap} ref={wrapRef}>
			<button
				ref={triggerRef}
				type="button"
				className={css.branchBtn}
				data-testid="git-workbench-branch-btn"
				aria-haspopup="dialog"
				aria-expanded={open}
				aria-label={`${baseT.gitBranch}: ${currentLabel}`}
				title={`${baseT.gitBranch}: ${currentLabel}`}
				disabled={disabled || switching !== null}
				onClick={() => {
					if (!open) setError(null);
					setOpen((value) => !value);
				}}
			>
				{switching !== null ? (
					<IconRefreshOutline14 size={13} className="piweb-spin" aria-hidden="true" />
				) : (
					<IconBranchOutline16 size={14} aria-hidden="true" />
				)}
				<span className={css.branchBtnText} data-testid="git-workbench-branch-label">
					{currentLabel}
				</span>
				<IconChevronDown14 size={11} className={css.branchChevron} aria-hidden="true" />
			</button>
			{open && (
				<div
					ref={menuRef}
					role="dialog"
					aria-label={baseT.gitBranch}
					className={css.branchMenu}
					data-testid="git-workbench-branch-menu"
					data-placement="bottom"
				>
					{error && (
						<div className={css.branchMenuError} role="alert" data-testid="git-workbench-branch-error">
							{error}
						</div>
					)}
					<div className={css.branchMenuScroll}>
						{local.length > 0 && (
							<div className={css.branchSection}>
								<div className={css.branchSectionTitle}>{baseT.gitLocalBranches}</div>
								{local.map((branch) => (
									<button
										key={`local:${branch.name}`}
										type="button"
										className={css.branchItem}
										data-testid={`git-workbench-branch-item-${branch.name}`}
										data-current={branch.current ? "true" : undefined}
										disabled={switching !== null}
										aria-current={branch.current ? "true" : undefined}
										title={branch.name}
										onClick={() => void switchTo(branch)}
									>
										<IconBranchOutline16
											size={13}
											className={css.branchItemIcon}
											data-current={branch.current ? "true" : undefined}
											aria-hidden="true"
										/>
										<span className={css.branchItemName}>{branch.name}</span>
										{branch.current && <IconCheckOutline14 size={13} className={css.branchItemCheck} aria-hidden="true" />}
									</button>
								))}
							</div>
						)}
						{remote.length > 0 && (
							<div className={css.branchSection}>
								<div className={css.branchSectionTitle}>{baseT.gitRemoteBranches}</div>
								{remote.map((branch) => (
									<button
										key={`remote:${branch.name}`}
										type="button"
										className={css.branchItem}
										data-testid={`git-workbench-branch-item-${branch.name}`}
										disabled={switching !== null}
										title={branch.name}
										onClick={() => void switchTo(branch)}
									>
										<IconBranchOutline16 size={13} className={css.branchItemIcon} aria-hidden="true" />
										<span className={css.branchItemName}>{branch.name}</span>
									</button>
								))}
							</div>
						)}
						{local.length === 0 && remote.length === 0 && (
							<div className={css.branchMenuEmpty} data-testid="git-workbench-branch-empty">
								{baseT.gitBranchEmpty}
							</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
}
