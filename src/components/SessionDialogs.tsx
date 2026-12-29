"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCloseOutline14 } from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useI18n } from "@/i18n";
import { archivedSessionPathKey as normPath } from "@/lib/archived-sessions-sort";
import { basenameOfPath } from "@/lib/kettu-board-client";

export type RenameTarget = { type: "session"; path: string; name: string } | { type: "workspace"; cwd: string; name: string };

/** 重命名弹窗：输入状态留在子组件内部，打字不触发整棵侧栏重渲染 */
export function RenameDialog({
	target,
	addedWorkspaces = [],
	getWorkspaceName,
	onRename,
	onRenameWorkspace,
	onClose,
}: {
	target: RenameTarget;
	addedWorkspaces?: string[];
	getWorkspaceName?: (cwd: string) => string;
	onRename: (path: string, newName: string) => Promise<void>;
	onRenameWorkspace?: (cwd: string, newName: string) => Promise<void>;
	onClose: () => void;
}) {
	const { t } = useI18n();
	const [value, setValue] = useState(target.name);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const dialogRef = useRef<HTMLDivElement>(null);
	const composingRef = useRef(false);

	const workspaceConflict = target.type === "workspace"
		&& value.trim().length > 0
		&& addedWorkspaces.some((cwd) => (
			normPath(cwd) !== normPath(target.cwd)
			&& (getWorkspaceName ? getWorkspaceName(cwd) : basenameOfPath(cwd)) === value.trim()
		));

	useEffect(() => {
		const timer = setTimeout(() => {
			inputRef.current?.focus();
			inputRef.current?.select();
		}, 30);
		return () => clearTimeout(timer);
	}, []);

	const close = () => {
		if (pending) return;
		onClose();
	};
	useDialog({ open: true, onClose: close, ref: dialogRef });

	const confirm = async () => {
		if (pending) return;
		const val = value.trim();
		if (!val || (target.type === "workspace" && (val === target.name || workspaceConflict))) {
			if (workspaceConflict) {
				setError(t.workspaceNameConflict.replace("{name}", val));
			}
			return;
		}
		setPending(true);
		setError(null);
		try {
			if (target.type === "session") {
				await onRename(target.path, val);
			} else {
				await onRenameWorkspace?.(target.cwd, val);
			}
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setPending(false);
		}
	};

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={close}
		>
			<div
				ref={dialogRef}
				className="glass-modal relative w-full max-w-[420px] p-6"
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(e) => e.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby="rename-dialog-title"
			>
				{/* 关闭按钮 */}
				<button
					type="button"
					onClick={close}
					disabled={pending}
					className="icon-btn absolute right-5 top-5"
					style={{ width: 28, height: 28 }}
					aria-label={t.close}
				>
					<IconCloseOutline14 size={16} />
				</button>

				{/* 标题 */}
				<h3 id="rename-dialog-title" className="pr-8 text-lg font-medium" style={{ color: "var(--dsw-label-primary)" }}>
					{target.type === "session"
						? (t.renameSession || "重命名会话")
						: (t.renameWorkspace || "重命名工作区")}
				</h3>

				{/* 输入框 */}
				<div className="mt-5 mb-6">
					<input
						ref={inputRef}
						type="text"
						value={value}
						disabled={pending}
						onChange={(e) => {
							setValue(e.target.value);
							setError(null);
						}}
						onKeyDown={(e) => {
							if (composingRef.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
								e.stopPropagation();
								return;
							}
							if (e.key === "Enter") {
								e.preventDefault();
								void confirm();
							}
						}}
						onCompositionStart={() => { composingRef.current = true; }}
						onCompositionEnd={() => { composingRef.current = false; }}
						className="pw-modal-input w-full rounded-full px-4 py-2.5 text-[14.5px] outline-none transition"
						style={{
							background: "var(--dsw-bg-elevated)",
							border: "1px solid var(--dsw-border-l2)",
							color: "var(--dsw-label-primary)",
						}}
					/>
				</div>
				{error && (
					<p className="-mt-3 mb-5 text-sm" style={{ color: "var(--dsw-danger)" }} role="alert">{error}</p>
				)}

				{/* 按钮区 */}
				<div className="flex items-center justify-end gap-2.5">
					<button
						type="button"
						onClick={close}
						disabled={pending}
						className="btn-outline"
					>
						{t.cancel}
					</button>
					<button
						type="button"
						onClick={() => void confirm()}
						disabled={pending || !value.trim() || (target.type === "workspace" && (value.trim() === target.name || workspaceConflict))}
						className="btn-primary-white"
					>
						{t.rename}
					</button>
				</div>
			</div>
		</div>,
		document.body
	);
}

export function SessionDeleteDialog({
	target,
	onClose,
	onDelete,
}: {
	target: { path: string; name: string };
	onClose: () => void;
	onDelete: (path: string) => Promise<void>;
}) {
	const { t } = useI18n();
	const dialogRef = useRef<HTMLDivElement>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const close = () => { if (!pending) onClose(); };
	useDialog({ open: true, onClose: close, ref: dialogRef });

	const confirm = async () => {
		if (pending) return;
		setPending(true);
		setError(null);
		try {
			await onDelete(target.path);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setPending(false);
		}
	};

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={close}
		>
			<div
				ref={dialogRef}
				className="glass-modal relative w-full max-w-[420px] p-6"
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(e) => e.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby="delete-session-dialog-title"
			>
				<button
					type="button"
					onClick={close}
					disabled={pending}
					className="icon-btn absolute right-5 top-5"
					style={{ width: 28, height: 28 }}
					aria-label={t.close}
				>
					<IconCloseOutline14 size={16} />
				</button>
				<h3 id="delete-session-dialog-title" className="pr-8 text-lg font-medium" style={{ color: "var(--dsw-label-primary)" }}>
					{t.deleteSession}
				</h3>
				<p className="mt-3 text-[14.5px] leading-relaxed break-words" style={{ color: "var(--dsw-label-secondary)" }}>
					{t.deleteSessionConfirm.replace("{name}", target.name)}
				</p>
				{pending && (
					<p className="mt-4 text-sm" style={{ color: "var(--dsw-label-caption)" }} role="status">{t.deleteSessionPending}</p>
				)}
				{error && (
					<p className="mt-4 text-sm" style={{ color: "var(--dsw-danger)" }} role="alert">{error}</p>
				)}
				<div className="mt-6 flex items-center justify-end gap-2.5">
					<button
						type="button"
						onClick={close}
						disabled={pending}
						className="btn-outline"
					>
						{t.cancel}
					</button>
					<button
						type="button"
						onClick={() => void confirm()}
						disabled={pending}
						className="pw-btn-danger"
					>
						{t.deleteSession}
					</button>
				</div>
			</div>
		</div>,
		document.body
	);
}
