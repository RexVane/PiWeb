"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
	IconBranchOutline16,
	IconChevronDown14,
	IconExternalLink12,
	IconRefreshOutline14,
	IconWarningOutline16,
} from "@/components/icons";
import { IconPRGit16 } from "@/components/icons-kettu";
import type { GitWorkbenchTranslate } from "@/i18n-git-workbench";
import { fetchBoardPulls, runCreatePr } from "./api";
import { NoticeBanner } from "./parts";
import { buildBaseOptions, buildPrDraft, pickDefaultBase, selectLinkedPrs } from "./pr";
import type { LinkedPr, WorkbenchBranches, WorkbenchGitInfo } from "./types";
import css from "./GitWorkbench.module.css";

export interface GitPrTabProps {
	active: boolean;
	cwd: string;
	info: WorkbenchGitInfo;
	branches: WorkbenchBranches | null;
	refreshKey: string | number;
	t: GitWorkbenchTranslate;
	onMutated: () => void;
	writeLocked: boolean;
	acquireWrite: () => number;
	releaseWrite: (token: number) => void;
}

/**
 * PR 页：真实基分支下拉 + 用真实未推送提交草拟的标题/自适应正文 + 草稿勾选 + 推送并创建 PR。
 * 成功显示跳转关联 PR 链接；失败保持表单草稿原样并提示错误。
 */
export function GitPrTab({
	active,
	cwd,
	info,
	branches,
	refreshKey,
	t,
	onMutated,
	writeLocked,
	acquireWrite,
	releaseWrite,
}: GitPrTabProps) {
	// 仅在挂载时（外层按 cwd / 分支重置 key）用真实未推送提交草拟一次；后续刷新不覆盖用户编辑
	const [initialDraft] = useState(() => buildPrDraft(info.unpublishedCommits));
	const [title, setTitle] = useState(initialDraft.title);
	const [body, setBody] = useState(initialDraft.body);
	const [draft, setDraft] = useState(false);
	const [base, setBase] = useState(() => pickDefaultBase(buildBaseOptions(branches, info.branch, info.defaultBranch), info.defaultBranch));
	const [pulls, setPulls] = useState<LinkedPr[]>([]);
	const [createdUrl, setCreatedUrl] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);

	const bodyRef = useRef<HTMLTextAreaElement>(null);
	const busyRef = useRef(false);
	const lockRef = useRef(0);
	const aliveRef = useRef(true);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	const baseOptions = useMemo(
		() => buildBaseOptions(branches, info.branch, info.defaultBranch),
		[branches, info.branch, info.defaultBranch],
	);
	const optionsKey = baseOptions.join("\u0000");
	useEffect(() => {
		setBase((prev) => (baseOptions.includes(prev) ? prev : pickDefaultBase(baseOptions, info.defaultBranch)));
	}, [baseOptions, optionsKey, info.defaultBranch]);

	// 复用 /api/board 的 PR 列表，找出当前分支关联的 PR（失败静默忽略）
	useEffect(() => {
		if (!active) return;
		const controller = new AbortController();
		void fetchBoardPulls(cwd, controller.signal).then((result) => {
			if (controller.signal.aborted) return;
			if (result.ok && result.data) setPulls(result.data);
		});
		return () => controller.abort();
	}, [active, cwd, refreshKey]);

	// 正文自适应高度
	useEffect(() => {
		const element = bodyRef.current;
		if (!element) return;
		element.style.height = "auto";
		const next = element.scrollHeight;
		if (next > 0) element.style.height = `${Math.min(Math.max(next + 2, 104), 420)}px`;
	}, [body, active]);

	const branch = info.branch?.trim() ?? "";
	const detached = Boolean(info.detached) || !branch;
	const hasCommits =
		(info.commits?.length ?? 0) > 0 || (info.unpublishedCommits?.length ?? 0) > 0 || (info.unpublished ?? 0) > 0;
	const noGithub = info.githubRepo === null;
	const noBase = baseOptions.length === 0 || !base;
	const noTitle = title.trim().length === 0;

	let structuralReason = "";
	if (detached) structuralReason = t("prDisabledDetached");
	else if (!hasCommits) structuralReason = t("prDisabledNoCommits");
	else if (noGithub) structuralReason = t("prDisabledNoGithub");
	else if (noBase) structuralReason = baseOptions.length === 0 ? t("prBaseEmpty") : t("prDisabledNoBase");

	const canSubmit = !busy && !writeLocked && !structuralReason && !noTitle && Boolean(base) && Boolean(branch);
	const submitTitle = structuralReason || (busy ? t("prSubmitting") : noTitle ? t("prDisabledNoTitle") : t("prSubmit"));

	const linkedPrs = useMemo(() => selectLinkedPrs(pulls, info.branch), [pulls, info.branch]);
	const associatedPrs = useMemo(
		() => (createdUrl ? linkedPrs.filter((pr) => pr.url !== createdUrl) : linkedPrs),
		[createdUrl, linkedPrs],
	);

	const submit = async () => {
		if (busyRef.current || !canSubmit) return;
		const lock = acquireWrite();
		if (!lock) return;
		busyRef.current = true;
		lockRef.current = lock;
		setBusy(true);
		setError("");
		const result = await runCreatePr({
			cwd,
			branch,
			base,
			title: title.trim(),
			body,
			draft,
		});
		if (!aliveRef.current) return;
		busyRef.current = false;
		const fresh = lockRef.current === lock;
		lockRef.current = 0;
		setBusy(false);
		if (!fresh) return;
		releaseWrite(lock);
		if (!result.ok || !result.data || typeof result.data.url !== "string" || !result.data.url) {
			if (!result.aborted) setError(result.error || t("actionFailed"));
			return;
		}
		setCreatedUrl(result.data.url);
		onMutated();
	};

	return (
		<div className={css.prPane} data-testid="git-workbench-pr">
			<div className={css.prScroll} data-testid="git-workbench-pr-scroll">
				{associatedPrs.length > 0 && (
					<div className={css.prCard} data-testid="git-workbench-pr-associated">
						<div className={css.prCardTitle}>{t("prAssociated")}</div>
						<div className={css.prLinkedList}>
							{associatedPrs.map((pr) => (
								<a
									key={pr.url}
									className={css.prLink}
									data-testid="git-workbench-pr-associated-link"
									href={pr.url}
									target="_blank"
									rel="noopener noreferrer"
								>
									<span className={css.prLinkNumber}>#{pr.number}</span>
									<span className={css.prLinkTitle}>{pr.title}</span>
									{(pr.tone === "draft" || pr.stateLabel) && (
										<span className={css.prLinkBadge}>
											{pr.tone === "draft" ? t("prDraftBadge") : pr.stateLabel}
										</span>
									)}
									<span className={css.prLinkAction}>
										<span>{t("prOpenLink")}</span>
										<IconExternalLink12 size={11} aria-hidden="true" />
									</span>
								</a>
							))}
						</div>
					</div>
				)}

				{createdUrl && (
					<NoticeBanner notice={{ tone: "ok", text: t("prSuccess") }} testId="git-workbench-pr-success">
						<a
							className={css.prSuccessLink}
							data-testid="git-workbench-pr-link"
							href={createdUrl}
							target="_blank"
							rel="noopener noreferrer"
							title={createdUrl}
						>
							<span>{t("prOpenLink")}</span>
							<IconExternalLink12 size={11} aria-hidden="true" />
						</a>
					</NoticeBanner>
				)}

				{error && (
					<div className={css.prErrorCard} role="alert" data-testid="git-workbench-pr-error">
						<IconWarningOutline16 size={14} aria-hidden="true" />
						<span>{t("prFailed", { error })}</span>
					</div>
				)}

				{structuralReason && (
					<div className={css.prHint} role="status" data-testid="git-workbench-pr-hint">
						<span>{structuralReason}</span>
						{noGithub && !detached && hasCommits && <span className={css.prHintExtra}>{t("prNoGithubHint")}</span>}
					</div>
				)}

				<div className={css.prFormCard}>
					<div className={css.baseRow}>
						<span className={css.baseLabel}>{t("prBaseLabel")}</span>
						<span className={css.baseSelectWrap}>
							<IconBranchOutline16 size={13} className={css.baseSelectIcon} aria-hidden="true" />
							<select
								className={css.baseSelect}
								data-testid="git-workbench-pr-base"
								aria-label={t("prBaseAria")}
								value={base}
								disabled={busy || baseOptions.length === 0}
								onChange={(event) => setBase(event.target.value)}
							>
								{baseOptions.length === 0 ? (
									<option value="">{t("prBaseEmpty")}</option>
								) : (
									baseOptions.map((option) => (
										<option key={option} value={option}>
											{option}
										</option>
									))
								)}
							</select>
							<IconChevronDown14 size={11} className={css.baseSelectChevron} aria-hidden="true" />
						</span>
					</div>
					<input
						type="text"
						className={css.prTitle}
						data-testid="git-workbench-pr-title"
						aria-label={t("prTitleAria")}
						placeholder={t("prTitlePlaceholder")}
						value={title}
						disabled={busy}
						onChange={(event) => setTitle(event.target.value)}
					/>
					<textarea
						ref={bodyRef}
						className={css.prBody}
						data-testid="git-workbench-pr-body"
						aria-label={t("prBodyAria")}
						placeholder={t("prBodyPlaceholder")}
						value={body}
						rows={5}
						disabled={busy}
						onChange={(event) => setBody(event.target.value)}
					/>
				</div>
			</div>

			<div className={css.prFooter}>
				<span className={css.checkWrap}>
					<input
						type="checkbox"
						className={css.checkbox}
						data-testid="git-workbench-pr-draft"
						aria-label={t("prDraft")}
						checked={draft}
						disabled={busy}
						onChange={(event) => setDraft(event.target.checked)}
					/>
					<span
						className={css.checkText}
						onClick={() => {
							if (!busy) setDraft((value) => !value);
						}}
					>
						{t("prDraft")}
					</span>
				</span>
				<button
					type="button"
					className={css.prSubmit}
					data-testid="git-workbench-pr-submit"
					disabled={!canSubmit}
					title={submitTitle}
					onClick={() => void submit()}
				>
					{busy ? (
						<IconRefreshOutline14 size={13} className="piweb-spin" aria-hidden="true" />
					) : (
						<IconPRGit16 size={14} aria-hidden="true" />
					)}
					<span>{busy ? t("prSubmitting") : t("prSubmit")}</span>
				</button>
			</div>
		</div>
	);
}
