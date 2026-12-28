"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DirectoryPicker } from "@/components/DirectoryPicker";
import { IconCloseOutline14 } from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useShellKettuT, type ShellKettuText } from "@/i18n-shell-kettu";
import { useI18n } from "@/i18n";
import { notifySessionsChanged } from "@/lib/session-change-events";
import type {
	WorkspaceFolderChangeCheck,
	WorkspaceFolderChangeResult,
} from "@/lib/contracts/kettu-refresh";
import {
	fetchFolderChangeCheck,
	pickDirectoryForChange,
	runArchiveProject,
	runFolderChange,
} from "@/components/workspace-menu/folder-change-client";

export type WorkspaceProjectDialogRequest =
	| { kind: "change-folder"; cwd: string; name: string }
	| { kind: "archive"; cwd: string; name: string; sessionCount: number; runningCount: number };

export interface WorkspaceProjectDialogsProps {
	request: WorkspaceProjectDialogRequest;
	onClose: () => void;
	onCheck?: (from: string, to: string) => Promise<WorkspaceFolderChangeCheck>;
	onChangeFolder?: (from: string, to: string) => Promise<WorkspaceFolderChangeResult>;
	onArchive?: (cwd: string) => Promise<unknown>;
	onNotice?: (message: string) => void;
}

function refusalText(t: ShellKettuText, refusal: NonNullable<WorkspaceFolderChangeCheck["refusal"]>, counts: WorkspaceFolderChangeCheck["counts"]): string {
	switch (refusal.reason) {
		case "missing":
			return t.refusalMissing;
		case "same":
			return t.refusalSame;
		case "inside":
			return t.refusalInside;
		case "contains":
			return t.refusalContains;
		case "project":
			return t.refusalProject.replace("{name}", refusal.conflictName || "");
		case "not_project":
			return t.refusalNotProject;
		case "session_running": {
			const template = counts.runningSessions === 1 ? t.refusalSessionRunningOne : t.refusalSessionRunningMany;
			return template.replace("{n}", String(counts.runningSessions || 1));
		}
		default:
			return t.refusalMissing;
	}
}

type FolderPhase = "picking" | "checking" | "ready" | "submitting" | "error";

export function WorkspaceProjectDialogs({
	request,
	onClose,
	onCheck,
	onChangeFolder,
	onArchive,
	onNotice,
}: WorkspaceProjectDialogsProps) {
	const { t: i18nT } = useI18n();
	const { t } = useShellKettuT();
	const dialogRef = useRef<HTMLDivElement>(null);
	const titleId = useId();
	const seqRef = useRef(0);
	const mountedRef = useRef(true);
	const [phase, setPhase] = useState<FolderPhase>(request.kind === "archive" ? "ready" : "picking");
	const [check, setCheck] = useState<WorkspaceFolderChangeCheck | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [browseOpen, setBrowseOpen] = useState(false);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			seqRef.current += 1;
		};
	}, []);

	const busy = phase === "submitting";

	useDialog({
		open: !browseOpen,
		onClose: () => {
			if (!busy) onClose();
		},
		ref: dialogRef,
	});

	const runCheckFor = useCallback(async (to: string, seq: number) => {
		if (!mountedRef.current || seq !== seqRef.current || request.kind !== "change-folder") return;
		setPhase("checking");
		setError(null);
		try {
			const next = await (onCheck ?? fetchFolderChangeCheck)(request.cwd, to);
			if (!mountedRef.current || seq !== seqRef.current) return;
			setCheck(next);
			setPhase("ready");
		} catch (err) {
			if (!mountedRef.current || seq !== seqRef.current) return;
			setError(err instanceof Error ? err.message : String(err));
			setPhase("error");
		}
	}, [onCheck, request]);

	const startPick = useCallback(async () => {
		if (request.kind !== "change-folder") return;
		const seq = ++seqRef.current;
		setError(null);
		setCheck(null);
		setPhase("picking");
		try {
			const picked = await pickDirectoryForChange();
			if (!mountedRef.current || seq !== seqRef.current) return;
			if (picked.remote || picked.browse) {
				setBrowseOpen(true);
				return;
			}
			if (!picked.path) {
				onClose();
				return;
			}
			await runCheckFor(picked.path, seq);
		} catch (err) {
			if (!mountedRef.current || seq !== seqRef.current) return;
			setError(err instanceof Error ? err.message : t.changeFolderPickFailed);
			setPhase("error");
		}
	}, [onClose, request, runCheckFor, t.changeFolderPickFailed]);

	useEffect(() => {
		if (request.kind !== "change-folder") return;
		void startPick();
		// 只在打开时启动一次挑选流程
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const confirmChange = useCallback(async () => {
		if (request.kind !== "change-folder" || !check || check.refusal) return;
		setPhase("submitting");
		setError(null);
		try {
			await (onChangeFolder ?? runFolderChange)(request.cwd, check.to);
			onNotice?.(t.changeFolderSuccess.replace("{name}", request.name));
			onClose();
		} catch (err) {
			if (!mountedRef.current) return;
			setError(err instanceof Error ? err.message : t.changeFolderFailed);
			setPhase("ready");
		}
	}, [check, onChangeFolder, onClose, onNotice, request, t.changeFolderFailed, t.changeFolderSuccess]);

	const confirmArchive = useCallback(async () => {
		if (request.kind !== "archive") return;
		setPhase("submitting");
		setError(null);
		try {
			await (onArchive ?? (async (cwd: string) => {
				const result = await runArchiveProject(cwd);
				notifySessionsChanged();
				return result;
			}))(request.cwd);
			onNotice?.(t.archiveProjectSuccess.replace("{name}", request.name));
			onClose();
		} catch (err) {
			if (!mountedRef.current) return;
			setError(err instanceof Error ? err.message : t.archiveProjectFailed);
			setPhase("ready");
		}
	}, [onArchive, onClose, onNotice, request, t.archiveProjectFailed, t.archiveProjectSuccess]);

	if (browseOpen && request.kind === "change-folder") {
		return (
			<DirectoryPicker
				open
				title={t.pickFolderTitle}
				onConfirm={(path) => {
					setBrowseOpen(false);
					const seq = ++seqRef.current;
					void runCheckFor(path, seq);
				}}
				onCancel={() => {
					setBrowseOpen(false);
					onClose();
				}}
			/>
		);
	}

	const closeButton = (
		<button
			type="button"
			onClick={onClose}
			disabled={busy}
			className="icon-btn absolute right-5 top-5"
			style={{ width: 28, height: 28 }}
			aria-label={i18nT.close}
		>
			<IconCloseOutline14 size={16} />
		</button>
	);

	if (request.kind === "archive") {
		return createPortal(
			<div
				className="modal-mask fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-150"
				onClick={() => !busy && onClose()}
			>
				<div
					ref={dialogRef}
					data-testid="archive-project-dialog"
					className="glass-modal relative w-full max-w-[440px] p-6"
					style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
					onClick={(e) => e.stopPropagation()}
					role="dialog"
					aria-modal="true"
					aria-labelledby={titleId}
				>
					{closeButton}
					<h3 id={titleId} className="pr-8 text-lg font-medium" style={{ color: "var(--dsw-label-primary)" }}>
						{t.archiveProjectTitle.replace("{name}", request.name)}
					</h3>
					<p className="mt-3 text-[14px] leading-relaxed break-words" style={{ color: "var(--dsw-label-secondary)" }}>
						{t.archiveProjectBody.replace("{n}", String(request.sessionCount))}
					</p>
					{request.runningCount > 0 && (
						<p className="mt-2 text-[13px] leading-relaxed" style={{ color: "var(--dsw-warn-text)" }}>
							{t.archiveProjectRunning.replace("{n}", String(request.runningCount))}
						</p>
					)}
					{phase === "submitting" && (
						<p className="mt-4 text-sm" style={{ color: "var(--dsw-label-caption)" }} role="status">{t.archiveProjectPending}</p>
					)}
					{error && (
						<p className="mt-4 text-sm" style={{ color: "var(--dsw-danger)" }} role="alert">{error}</p>
					)}
					<div className="mt-6 flex items-center justify-end gap-2.5">
						<button type="button" onClick={onClose} disabled={busy} className="btn-outline">
							{i18nT.cancel}
						</button>
						<button type="button" onClick={() => void confirmArchive()} disabled={busy} className="pw-btn-danger" data-testid="archive-project-confirm">
							{phase === "submitting" ? t.archiveProjectPending : t.confirmArchiveProject}
						</button>
					</div>
				</div>
			</div>,
			document.body,
		);
	}

	const refusal = check?.refusal ?? null;
	const title = refusal
		? t.changeFolderRefusedTitle
		: t.changeFolderTitle.replace("{name}", request.name);
	const counts = check?.counts ?? { sessions: 0, archivedSessions: 0, runningSessions: 0 };
	const archivedSuffix = counts.archivedSessions > 0 ? t.changeFolderArchivedSuffix.replace("{m}", String(counts.archivedSessions)) : "";

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={() => !busy && onClose()}
		>
			<div
				ref={dialogRef}
				data-testid="change-folder-dialog"
				className="glass-modal relative w-full max-w-[500px] p-6"
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)", maxHeight: "calc(100vh - 32px)", overflowY: "auto" }}
				onClick={(e) => e.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
			>
				{closeButton}
				<h3 id={titleId} className="pr-8 text-lg font-medium" style={{ color: "var(--dsw-label-primary)" }}>
					{title}
				</h3>

				{(phase === "picking" || phase === "checking") && !check && (
					<p className="mt-4 flex items-center gap-2 text-sm" style={{ color: "var(--dsw-label-caption)" }} role="status">
						<span
							className="piweb-spin"
							style={{ width: 14, height: 14, borderRadius: "50%", border: "2px solid var(--dsw-border-l3)", borderTopColor: "var(--dsw-accent)", display: "inline-block" }}
							aria-hidden="true"
						/>
						{t.changeFolderChecking}
					</p>
				)}

				{phase === "error" && (
					<>
						{error && (
							<p className="mt-4 text-sm" style={{ color: "var(--dsw-danger)" }} role="alert">{error}</p>
						)}
						<div className="mt-6 flex items-center justify-end gap-2.5">
							<button type="button" onClick={onClose} className="btn-outline">{i18nT.cancel}</button>
							<button type="button" onClick={() => void startPick()} className="btn-primary-white">{t.pickOtherFolder}</button>
						</div>
					</>
				)}

				{refusal && (
					<>
						<p className="mt-4 text-[14px] leading-relaxed break-words" style={{ color: "var(--dsw-label-secondary)" }} data-testid="change-folder-refusal">
							{refusalText(t, refusal, counts)}
						</p>
						<div className="mt-6 flex items-center justify-end gap-2.5">
							<button type="button" onClick={onClose} className="btn-outline">{i18nT.cancel}</button>
							<button type="button" onClick={() => void startPick()} className="btn-primary-white" data-testid="change-folder-repick">
								{t.pickOtherFolder}
							</button>
						</div>
					</>
				)}

				{phase !== "error" && check && !refusal && (
					<>
						<p className="mt-4 text-[14px] leading-relaxed break-words" style={{ color: "var(--dsw-label-secondary)" }}>
							{t.changeFolderBody}
						</p>
						<div className="mt-4 grid gap-2" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
							<div className="rounded-xl px-3 py-2" style={{ background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }}>
								<div style={{ fontSize: 11, color: "var(--dsw-label-caption)", marginBottom: 4 }}>{t.changeFolderNow}</div>
								<div className="break-all" style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>{check.from}</div>
							</div>
							<div className="rounded-xl px-3 py-2" style={{ background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }}>
								<div style={{ fontSize: 11, color: "var(--dsw-label-caption)", marginBottom: 4 }}>{t.changeFolderTo}</div>
								<div className="break-all" style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>{check.to}</div>
							</div>
						</div>
						<div className="mt-4">
							<div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t.changeFolderTogether}</div>
							<ul className="flex flex-col gap-1.5" style={{ fontSize: 13, color: "var(--dsw-label-secondary)" }}>
								<li>
									<span style={{ color: "var(--dsw-label-primary)" }}>
										{(counts.sessions === 1 ? t.sessionCountOne : t.sessionCountMany).replace("{n}", String(counts.sessions))}
									</span>
									{archivedSuffix}
									<span className="mt-1 block" style={{ fontSize: 12, color: "var(--dsw-label-caption)" }}>
										{t.changeFolderSessionsNote}
									</span>
								</li>
							</ul>
						</div>
						<div className="mt-3">
							<div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>{t.changeFolderUntouched}</div>
							<ul className="flex list-disc flex-col gap-1 pl-4" style={{ fontSize: 13, color: "var(--dsw-label-secondary)" }}>
								<li>{t.unmovedFiles}</li>
								<li>{t.unmovedOldPaths}</li>
							</ul>
						</div>
						{error && (
							<p className="mt-4 text-sm" style={{ color: "var(--dsw-danger)" }} role="alert">{error}</p>
						)}
						{phase === "submitting" && (
							<p className="mt-4 text-sm" style={{ color: "var(--dsw-label-caption)" }} role="status">{t.changeFolderPending}</p>
						)}
						<div className="mt-6 flex items-center justify-end gap-2.5">
							<button type="button" onClick={onClose} disabled={busy} className="btn-outline">
								{i18nT.cancel}
							</button>
							<button type="button" onClick={() => void confirmChange()} disabled={busy} className="btn-primary-white" data-testid="change-folder-confirm">
								{busy ? t.changeFolderPending : t.confirmChangeFolder}
							</button>
						</div>
					</>
				)}
			</div>
		</div>,
		document.body,
	);
}
