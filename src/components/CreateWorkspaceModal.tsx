"use client";
import { clientFetch as fetch } from "@/lib/client-fetch";
import { useEffect, useId, useRef, useState } from "react";
import { DirectoryPicker } from "@/components/DirectoryPicker";
import {
	IconCloseOutline14,
	IconFolderClose16,
	IconFolderOpenOutline16,
	IconProjectAddOutline16,
} from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useI18n } from "@/i18n";

function folderBasename(p: string): string {
	return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
}

export interface CreateWorkspaceInput {
	name: string;
	path?: string;
}

/**
 * 创建工作区弹窗（参考 Codex「创建项目」布局）：
 * - 支持自定义工作区名称 + 可选绑定本机「源文件夹」；
 * - 留空源文件夹仅填名称时，自动创建独立受管目录（不绑定本地项目文件夹）。
 */
export function CreateWorkspaceModal({
	open,
	onClose,
	onCreate,
}: {
	open: boolean;
	onClose: () => void;
	onCreate: (input: CreateWorkspaceInput) => Promise<string | null>;
}) {
	const { t } = useI18n();
	const [name, setName] = useState("");
	const [folderPath, setFolderPath] = useState("");
	const [picking, setPicking] = useState(false);
	const [browseOpen, setBrowseOpen] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const dialogRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const titleId = useId();

	useDialog({ open: open && !browseOpen, onClose, ref: dialogRef });

	useEffect(() => {
		if (!open) return;
		setName("");
		setFolderPath("");
		setPicking(false);
		setBrowseOpen(false);
		setSubmitting(false);
		setError(null);
		requestAnimationFrame(() => inputRef.current?.focus());
	}, [open]);

	if (!open) return null;

	const applyPickedFolder = (picked: string) => {
		setFolderPath(picked);
		setName((current) => (current.trim() ? current : folderBasename(picked)));
		setError(null);
	};

	const pickSourceFolder = async () => {
		if (picking || submitting) return;
		setPicking(true);
		setError(null);
		try {
			const r = await fetch("/api/workspaces", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "pickDirectory" }),
			});
			const j = (await r.json()) as {
				success?: boolean;
				data?: { path?: string | null; canceled?: boolean; remote?: boolean; browse?: boolean };
				error?: string;
			};
			if (!r.ok || !j.success) throw new Error(j.error || `request failed (${r.status})`);
			if (j.data?.remote || j.data?.browse) {
				setBrowseOpen(true);
				return;
			}
			if (j.data?.path) {
				applyPickedFolder(j.data.path);
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to pick folder");
		} finally {
			setPicking(false);
		}
	};

	const canSubmit = !submitting && !picking && (Boolean(folderPath) || Boolean(name.trim()));

	const handleSubmit = async () => {
		if (!canSubmit) return;
		setSubmitting(true);
		setError(null);
		try {
			const created = await onCreate({
				name: name.trim(),
				...(folderPath ? { path: folderPath } : {}),
			});
			if (created) {
				onClose();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to create workspace");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<>
			<div
				className="modal-mask fixed inset-0 z-[100] flex items-center justify-center p-4"
				onMouseDown={(e) => {
					if (e.target === e.currentTarget && !submitting) onClose();
				}}
			>
				<div
					ref={dialogRef}
					role="dialog"
					aria-modal="true"
					aria-labelledby={titleId}
					data-testid="create-workspace-modal"
					className="glass-modal flex flex-col overflow-hidden"
					style={{
						width: 520,
						maxWidth: "calc(100vw - 32px)",
						borderRadius: 22,
						boxShadow: "var(--dsw-elevation-prominent)",
						padding: "22px 24px 20px",
					}}
				>
					<div className="mb-4 flex items-center justify-between gap-3">
						<h2
							id={titleId}
							style={{
								fontSize: 17,
								fontWeight: 650,
								color: "var(--dsw-label-primary)",
								letterSpacing: "-0.015em",
							}}
						>
							{t.createWorkspaceTitle}
						</h2>
						<button
							type="button"
							className="icon-btn"
							style={{ width: 28, height: 28 }}
							title={t.close}
							aria-label={t.close}
							disabled={submitting}
							onClick={onClose}
						>
							<IconCloseOutline14 size={14} />
						</button>
					</div>

					{/* 工作区名称输入框：[📁 | 名称] */}
					<div
						className="mb-4 flex items-center overflow-hidden transition-colors focus-within:border-[var(--dsw-accent)]"
						style={{
							height: 44,
							borderRadius: 13,
							border: "1.5px solid var(--dsw-border-l3)",
							background: "var(--dsw-bg-base)",
						}}
					>
						<span
							className="flex h-full flex-none items-center justify-center"
							style={{
								width: 44,
								borderRight: "1px solid var(--dsw-border-l2)",
								color: "var(--dsw-label-secondary)",
							}}
							aria-hidden="true"
						>
							<IconFolderClose16 size={16} />
						</span>
						<input
							ref={inputRef}
							type="text"
							value={name}
							onChange={(e) => setName(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									void handleSubmit();
								}
							}}
							placeholder={t.createWorkspaceNamePlaceholder}
							aria-label={t.createWorkspaceNamePlaceholder}
							className="min-w-0 flex-1 bg-transparent px-3.5 outline-none"
							style={{ fontSize: 14, color: "var(--dsw-label-primary)" }}
						/>
					</div>

					{/* 源文件夹卡片 */}
					<div className="mb-1.5 flex items-baseline gap-1.5">
						<span style={{ fontSize: 13, fontWeight: 550, color: "var(--dsw-label-primary)" }}>
							{t.createWorkspaceSourceFolder}
						</span>
						<span style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>
							{t.createWorkspaceOptional}
						</span>
					</div>

					<div
						className="mb-5 flex flex-col justify-center"
						style={{
							minHeight: 112,
							borderRadius: 14,
							border: "1px solid var(--dsw-border-l2)",
							background: "var(--dsw-bg-base)",
							padding: folderPath ? "14px 16px" : "18px 16px",
						}}
					>
						{folderPath ? (
							<div className="flex items-center gap-3">
								<span
									className="flex h-9 w-9 flex-none items-center justify-center rounded-xl"
									style={{ background: "var(--dsw-hover)", color: "var(--dsw-accent)" }}
									aria-hidden="true"
								>
									<IconFolderOpenOutline16 size={17} />
								</span>
								<div className="min-w-0 flex-1">
									<div className="truncate" style={{ fontSize: 13.5, fontWeight: 550, color: "var(--dsw-label-primary)" }}>
										{folderBasename(folderPath)}
									</div>
									<div
										className="truncate"
										style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--dsw-label-caption)" }}
										title={folderPath}
									>
										{folderPath}
									</div>
								</div>
								<button
									type="button"
									className="pw-chip flex-none"
									disabled={picking || submitting}
									onClick={() => void pickSourceFolder()}
								>
									{t.createWorkspaceChangeFolder}
								</button>
								<button
									type="button"
									className="icon-btn flex-none"
									style={{ width: 26, height: 26 }}
									title={t.createWorkspaceClearFolder}
									aria-label={t.createWorkspaceClearFolder}
									disabled={picking || submitting}
									onClick={() => setFolderPath("")}
								>
									<IconCloseOutline14 size={13} />
								</button>
							</div>
						) : (
							<div className="flex flex-col items-center gap-2.5 text-center">
								<span style={{ fontSize: 13.5, color: "var(--dsw-label-secondary)" }}>
									{t.createWorkspaceAddFolderHint}
								</span>
								<button
									type="button"
									data-testid="create-workspace-pick-folder"
									disabled={picking || submitting}
									onClick={() => void pickSourceFolder()}
									className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 transition-colors"
									style={{
										fontSize: 13,
										fontWeight: 500,
										color: "var(--dsw-label-primary)",
										background: "var(--dsw-hover)",
									}}
									onMouseEnter={(e) => { e.currentTarget.style.background = "var(--dsw-active)"; }}
									onMouseLeave={(e) => { e.currentTarget.style.background = "var(--dsw-hover)"; }}
								>
									<IconProjectAddOutline16 size={14} />
									{t.createWorkspaceAddFolderBtn}
								</button>
								<span style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>
									{t.createWorkspaceWithoutFolderHint}
								</span>
							</div>
						)}
					</div>

					{error && (
						<p className="mb-3" role="alert" style={{ fontSize: 12.5, color: "var(--dsw-danger)" }}>
							{error}
						</p>
					)}

					<div className="flex items-center justify-end gap-2.5">
						<button
							type="button"
							className="rounded-full px-4 py-1.5 transition-colors"
							style={{ fontSize: 13.5, color: "var(--dsw-label-secondary)" }}
							disabled={submitting}
							onClick={onClose}
							onMouseEnter={(e) => { e.currentTarget.style.background = "var(--dsw-hover)"; }}
							onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
						>
							{t.cancel}
						</button>
						<button
							type="button"
							data-testid="create-workspace-submit"
							disabled={!canSubmit}
							onClick={() => void handleSubmit()}
							className="rounded-full px-5 py-2 transition-opacity"
							style={{
								fontSize: 13.5,
								fontWeight: 550,
								background: "var(--dsw-label-primary)",
								color: "var(--dsw-bg-base)",
								opacity: canSubmit ? 1 : 0.45,
							}}
						>
							{t.createWorkspaceSubmit}
						</button>
					</div>
				</div>
			</div>

			<DirectoryPicker
				open={browseOpen}
				title={t.pickFolderTitle}
				onConfirm={(picked) => {
					setBrowseOpen(false);
					applyPickedFolder(picked);
				}}
				onCancel={() => setBrowseOpen(false)}
			/>
		</>
	);
}
