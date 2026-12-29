"use client";

import { memo, useEffect, useState } from "react";
import { FloatingToast, type FloatingToastState } from "@/components/FloatingToast";
import { ProviderBrand } from "@/components/ProviderBrand";
import { RenameDialog, SessionDeleteDialog } from "@/components/SessionDialogs";
import { ToolbarMenu, type ToolbarGroup } from "@/components/ToolbarMenu";
import {
	IconArchiveOutline20, IconBranchOutline16, IconCloseOutline14, IconCopyOutline16,
	IconDownloadOutline16, IconEditOutline16, IconPinFill16, IconPinOutline16,
	IconStopFill16, IconTerminalOutline16, IconTrashOutline16,
} from "@/components/icons";
import { useI18n } from "@/i18n";
import { useShellKettuT } from "@/i18n-shell-kettu";
import { copyText } from "@/lib/clipboard";
import type { WebModelReference } from "@/lib/types";
import css from "./AppShell.module.css";

interface Props {
	title: string;
	path: string;
	cwd: string;
	project: string;
	model?: WebModelReference;
	providerName?: string;
	pinned: boolean;
	archived: boolean;
	running: boolean;
	onRename: (path: string, value: string) => Promise<void>;
	onDelete: (path: string) => Promise<void>;
	onTogglePin: (path: string) => Promise<void>;
	onToggleArchive: (path: string) => Promise<void>;
	onFork: (path: string, cwd: string) => Promise<void>;
	onTerminal: () => void;
	onExport: (path: string) => void;
	onLeave: () => void;
	onStop: () => Promise<unknown>;
}

export const SessionTitleMenu = memo(function SessionTitleMenu({
	title, path, cwd, project, model, providerName, pinned, archived, running,
	onRename, onDelete, onTogglePin, onToggleArchive, onFork, onTerminal, onExport, onLeave, onStop,
}: Props) {
	const { t } = useI18n();
	const { t: shell } = useShellKettuT();
	const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
	const [pending, setPending] = useState(false);
	const [toast, setToast] = useState<FloatingToastState | null>(null);
	useEffect(() => {
		if (!toast) return;
		const timer = window.setTimeout(() => setToast(null), 2200);
		return () => window.clearTimeout(timer);
	}, [toast]);

	async function run(action: () => Promise<unknown>) {
		setPending(true);
		try {
			await action();
		} catch (error) {
			setToast({ ok: false, msg: error instanceof Error ? error.message : t.toastError });
		} finally {
			setPending(false);
		}
	}

	const manage: ToolbarGroup = { items: [
		{ id: "rename", label: t.rename, icon: <IconEditOutline16 />, onSelect: () => setDialog("rename") },
	] };
	if (!archived) manage.items.push({
		id: "pin", label: pinned ? t.unpinSession : t.pinSession,
		icon: pinned ? <IconPinOutline16 /> : <IconPinFill16 />,
		onSelect: () => void run(() => onTogglePin(path)),
	});
	manage.items.push({ id: "fork", label: t.forkSession, icon: <IconBranchOutline16 />, onSelect: () => void run(() => onFork(path, cwd)) });
	if (cwd) manage.items.push({ id: "terminal", label: t.overviewOpenTerminal, icon: <IconTerminalOutline16 />, onSelect: onTerminal });

	const share: ToolbarGroup = { items: [
		{
			id: "copy", label: shell.copySessionPath, icon: <IconCopyOutline16 />,
			onSelect: () => void run(async () => {
				const ok = await copyText(path);
				setToast({ ok, msg: ok ? shell.sessionPathCopied : t.copyFailed });
			}),
		},
		{ id: "export", label: t.cmdExport, hint: "JSONL", icon: <IconDownloadOutline16 />, onSelect: () => onExport(path) },
	] };

	const end: ToolbarGroup = { items: [
		{ id: "leave", label: shell.leaveSession, icon: <IconCloseOutline14 />, onSelect: onLeave },
	] };
	if (running) end.items.push({ id: "stop", label: t.stop, icon: <IconStopFill16 />, onSelect: () => void run(onStop) });
	end.items.push(
		{ id: "archive", label: archived ? t.unarchiveSession : t.archiveSession, icon: <IconArchiveOutline20 />, onSelect: () => void run(() => onToggleArchive(path)) },
		{ id: "delete", label: t.deleteSession, icon: <IconTrashOutline16 />, danger: true, onSelect: () => setDialog("delete") },
	);

	const workspace = project || shell.noProjectLabel;
	const provider = providerName || model?.provider;
	return (
		<>
			<ToolbarMenu
				testId="session-title-menu"
				className={css.titleButton}
				trigger={<span className={css.chatTitle}>{title}</span>}
				title={title}
				label={`${shell.sessionActions} · ${title}`}
				disabled={!path || pending}
				groups={[manage, share, end]}
				heading={
					<div className={css.titleSummary}>
						{model && <ProviderBrand id={model.provider} name={provider || model.provider} size={30} />}
						<div>
							<strong title={model?.id || cwd}>{model ? model.name || model.id : workspace}</strong>
							{model && <span title={cwd}>{provider} · {workspace}</span>}
						</div>
					</div>
				}
			/>
			{dialog === "rename" && (
				<RenameDialog target={{ type: "session", path, name: title }} onRename={onRename} onClose={() => setDialog(null)} />
			)}
			{dialog === "delete" && (
				<SessionDeleteDialog target={{ path, name: title }} onDelete={onDelete} onClose={() => setDialog(null)} />
			)}
			<FloatingToast toast={toast} />
		</>
	);
});
