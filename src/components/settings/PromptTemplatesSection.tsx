"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { clientFetch } from "@/lib/client-fetch";
import { copyText } from "@/lib/clipboard";
import { promptTemplateExportFilename } from "@/lib/prompt-template-markdown";
import type { PromptTemplateView } from "@/lib/prompt-template-view";
import { useI18n } from "@/i18n";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import {
	IconCheckOutline14,
	IconCopyOutline16,
	IconDownloadOutline16,
	IconFileOutline16,
	IconPlusOutline16,
	IconSearchOutline16,
} from "@/components/icons";
import { PromptTemplateEditorModal, type PromptTemplateEditorSubmitResult } from "./PromptTemplateEditorModal";
import { PromptTemplateImportModal, type PromptTemplateImportSubmitResult } from "./PromptTemplateImportModal";
import { ScopeWorkspaceFilterBar } from "./SharedControls";

type ScopeFilter = "all" | PromptTemplateView["scope"];
const SCOPE_STYLE = {
	user: { color: "#3b82f6", bg: "rgba(59, 130, 246, 0.12)" },
	project: { color: "#10b981", bg: "rgba(16, 185, 129, 0.12)" },
	temporary: { color: "#f59e0b", bg: "rgba(245, 158, 11, 0.12)" },
};

function downloadMarkdownFile(filename: string, content: string): void {
	const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

export function PromptTemplatesSection({ cwd, onOpenFileContent, reloadSeq = 0, workspaceOptions, onCwdChange }: {
	cwd: string;
	onOpenFileContent?: (path: string, content: string, sourceCwd: string, editable?: boolean) => void;
	reloadSeq?: number;
	workspaceOptions?: { value: string; label: string }[];
	onCwdChange?: (cwd: string) => void;
}) {
	const { t } = useI18n();
	const { confirm, confirmDialog } = useConfirmDialog();
	const [templates, setTemplates] = useState<PromptTemplateView[]>([]);
	const [projectTrusted, setProjectTrusted] = useState(true);
	const [scope, setScope] = useState<ScopeFilter>("all");
	const [query, setQuery] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [copiedPath, setCopiedPath] = useState<string | null>(null);
	const [createOpen, setCreateOpen] = useState(false);
	const [importOpen, setImportOpen] = useState(false);
	const workspaceSeq = useRef(0);
	const loadSeq = useRef(0);
	const busyRef = useRef(false);
	const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		workspaceSeq.current += 1;
		busyRef.current = false;
		setTemplates([]); setProjectTrusted(true); setError(null); setNotice(null); setBusy(false); setLoading(true);
		setCopiedPath(null); setCreateOpen(false); setImportOpen(false);
		return () => {
			workspaceSeq.current += 1;
			loadSeq.current += 1;
			if (copyTimer.current) { clearTimeout(copyTimer.current); copyTimer.current = null; }
		};
	}, [cwd]);

	const load = useCallback(async () => {
		const workspace = workspaceSeq.current;
		const request = ++loadSeq.current;
		setLoading(true);
		try {
			const response = await clientFetch(`/api/prompt-templates?cwd=${encodeURIComponent(cwd)}`);
			// 服务端偶尔会返回 HTML 错误页：解析失败时回落到通用文案，别把 JSON 解析异常抛给用户。
			const result = await response.json().catch(() => null);
			if (workspace !== workspaceSeq.current || request !== loadSeq.current) return;
			if (!result?.success || !Array.isArray(result.data?.templates)) throw new Error(result?.errorCode === "TRASH_UNAVAILABLE" ? t.apiErrorTrashUnavailable : result?.error || t.toastError);
			setTemplates(result.data.templates);
			setProjectTrusted(typeof result.data.projectTrusted === "boolean" ? result.data.projectTrusted : true);
			setError(null);
		} catch (failure) {
			if (workspace === workspaceSeq.current && request === loadSeq.current) setError(failure instanceof Error ? failure.message : t.toastError);
		} finally {
			if (workspace === workspaceSeq.current && request === loadSeq.current) setLoading(false);
		}
	}, [cwd, t.toastError, t.apiErrorTrashUnavailable]);
	useEffect(() => { void load(); }, [load, reloadSeq]);

	const perform = async (template: PromptTemplateView, action: "read" | "copy" | "export" | "toggle" | "delete") => {
		if (busyRef.current) return;
		const workspace = workspaceSeq.current;
		busyRef.current = true; setBusy(true); setError(null); setNotice(null);
		const post = async (payload: Record<string, unknown>) => {
			const response = await clientFetch("/api/prompt-templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, cwd, filePath: template.filePath }) });
			const result = await response.json().catch(() => null);
			if (!result?.success) throw new Error(result?.errorCode === "TRASH_UNAVAILABLE" ? t.apiErrorTrashUnavailable : result?.error || t.toastError);
			return result.data;
		};
		try {
			if (action === "read" || action === "copy" || action === "export") {
				const data = await post({ action: "read" });
				if (workspace !== workspaceSeq.current) return;
				if (typeof data?.content !== "string") throw new Error(t.toastError);
				if (action === "read") {
					onOpenFileContent?.(template.filePath, data.content, cwd, Boolean(template.canEdit ?? template.canDelete));
				} else if (action === "copy") {
					const ok = await copyText(data.content);
					if (workspace !== workspaceSeq.current) return;
					if (!ok) throw new Error(t.toastError);
					setCopiedPath(template.filePath);
					if (copyTimer.current) clearTimeout(copyTimer.current);
					copyTimer.current = setTimeout(() => setCopiedPath((current) => (current === template.filePath ? null : current)), 1800);
				} else {
					downloadMarkdownFile(promptTemplateExportFilename(template.name), data.content);
				}
				return;
			}
			let expectedPath: string | undefined;
			if (action === "delete") {
				const preview = await post({ action: "previewDelete" });
				if (workspace !== workspaceSeq.current) return;
				if (typeof preview?.removed !== "string") throw new Error(t.toastError);
				expectedPath = preview.removed;
				if (!await confirm({ title: t.delete, message: `${t.promptTemplatesConfirmDelete.replace("{name}", template.name)}\n\n${expectedPath}`, confirmLabel: t.delete })) return;
				if (workspace !== workspaceSeq.current) return;
			}
			loadSeq.current += 1;
			const data = await post({ action, ...(expectedPath ? { expectedPath } : {}), ...(action === "toggle" ? { disabled: !template.disabled } : {}) });
			if (workspace !== workspaceSeq.current) return;
			await load();
			if (workspace === workspaceSeq.current && data?.warning) setError(t.promptTemplatesRefreshWarning);
		} catch (failure) {
			if (workspace === workspaceSeq.current) setError(failure instanceof Error ? failure.message : t.toastError);
		} finally {
			if (workspace === workspaceSeq.current) { busyRef.current = false; setBusy(false); }
		}
	};

	const handleEditorSubmit = async (payload: {
		mode: "create" | "edit";
		name: string;
		scope: "user" | "project";
		filePath?: string;
		content: string;
		expectedOriginal?: string;
		overwrite?: boolean;
	}): Promise<PromptTemplateEditorSubmitResult> => {
		const workspace = workspaceSeq.current;
		setNotice(null);
		try {
			const body = payload.mode === "create"
				? { action: "create", cwd, name: payload.name, scope: payload.scope, content: payload.content, overwrite: payload.overwrite === true }
				: { action: "update", cwd, filePath: payload.filePath, content: payload.content, expectedOriginal: payload.expectedOriginal };
			const response = await clientFetch("/api/prompt-templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const result = await response.json().catch(() => null);
			if (workspace !== workspaceSeq.current) return { ok: true };
			if (!result?.success) {
				if (result?.errorCode === "TEMPLATE_EXISTS") {
					return { ok: false, error: result?.error || t.toastError, conflict: "exists", conflicts: Array.isArray(result.conflicts) ? result.conflicts : undefined };
				}
				if (result?.errorCode === "TEMPLATE_CHANGED") {
					return { ok: false, error: result?.error || t.toastError, conflict: "changed" };
				}
				if (result?.errorCode === "PROJECT_UNTRUSTED") {
					setProjectTrusted(false);
					return { ok: false, error: t.promptTemplatesProjectUntrusted };
				}
				return { ok: false, error: result?.error || t.toastError };
			}
			loadSeq.current += 1;
			await load();
			if (workspace === workspaceSeq.current && result.data?.warning) setError(t.promptTemplatesRefreshWarning);
			return { ok: true };
		} catch (failure) {
			return { ok: false, error: failure instanceof Error ? failure.message : t.toastError };
		}
	};

	const handleImportSubmit = async (payload: {
		scope: "user" | "project";
		items: Array<{ name: string; content: string }>;
		overwrite: boolean;
	}): Promise<PromptTemplateImportSubmitResult> => {
		const workspace = workspaceSeq.current;
		setNotice(null);
		try {
			const response = await clientFetch("/api/prompt-templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "import", cwd, scope: payload.scope, items: payload.items, overwrite: payload.overwrite }),
			});
			const result = await response.json().catch(() => null);
			if (workspace !== workspaceSeq.current) return { ok: true, imported: [], overwritten: [] };
			if (!result?.success) {
				if (result?.errorCode === "TEMPLATE_EXISTS") {
					return { ok: false, error: result?.error || t.toastError, conflicts: Array.isArray(result.conflicts) ? result.conflicts : undefined };
				}
				if (result?.errorCode === "PROJECT_UNTRUSTED") {
					setProjectTrusted(false);
					return { ok: false, error: t.promptTemplatesProjectUntrusted };
				}
				return { ok: false, error: result?.error || t.toastError };
			}
			const imported = Array.isArray(result.data?.imported) ? result.data.imported as string[] : [];
			const overwritten = Array.isArray(result.data?.overwritten) ? result.data.overwritten as string[] : [];
			loadSeq.current += 1;
			await load();
			if (workspace === workspaceSeq.current) {
				if (imported.length) setNotice(t.promptTemplatesImportSuccess.replace("{count}", String(imported.length)));
				if (result.data?.warning) setError(t.promptTemplatesRefreshWarning);
			}
			return { ok: true, imported, overwritten };
		} catch (failure) {
			return { ok: false, error: failure instanceof Error ? failure.message : t.toastError };
		}
	};

	const counts = useMemo(() => {
		const counts = { all: templates.length, user: 0, project: 0, temporary: 0 };
		for (const template of templates) counts[template.scope] += 1;
		return counts;
	}, [templates]);
	const deferredQuery = useDeferredValue(query);
	const filtered = useMemo(() => {
		const q = deferredQuery.trim().toLowerCase();
		return templates.filter((template) => (scope === "all" || template.scope === scope) && (!q
			|| `${template.name} /${template.name} ${template.description} ${template.filePath} ${template.sourceLabel}`.toLowerCase().includes(q)));
	}, [templates, scope, deferredQuery]);
	const tabs: { id: ScopeFilter; label: string; count: number }[] = [
		{ id: "all", label: t.skillFilterAll, count: counts.all },
		{ id: "user", label: t.skillScopeUser, count: counts.user },
		{ id: "project", label: t.skillScopeProject, count: counts.project },
		...(counts.temporary ? [{ id: "temporary" as const, label: t.skillScopeTemporary, count: counts.temporary }] : []),
	];
	const preferredScope: "user" | "project" = scope === "project" ? "project" : "user";
	const actionBtnStyle = { height: 26, minHeight: 26, fontSize: "var(--dsh-ui-font-xs)", padding: "0 10px" } as const;

	return <div className="flex flex-col gap-4" aria-busy={busy || loading}>
		{error && <div role="alert" className="rounded-lg px-3 py-2" style={{ fontSize: 12.5, background: "var(--dsw-hover)", color: "var(--dsw-danger)" }}>{error}</div>}
		{notice && <div role="status" className="rounded-lg px-3 py-2" style={{ fontSize: 12.5, background: "var(--dsw-hover)", color: "var(--dsw-success)" }}>{notice}</div>}
		<div className="flex flex-wrap items-center justify-between gap-2.5">
			<div className="min-w-0 flex-1">
				<ScopeWorkspaceFilterBar tabs={tabs} activeTab={scope} onTabChange={setScope} ariaLabel={t.skillScopeFilterLabel}
					workspace={{ visible: scope === "project", cwd, label: t.workspaceScope, options: workspaceOptions, onChange: onCwdChange }} />
			</div>
			<div className="flex flex-none items-center gap-2">
				<button type="button" className="btn-outline" style={{ height: 32, padding: "0 12px", fontSize: "var(--dsh-ui-font-xs)" }} disabled={busy} onClick={() => { setError(null); setNotice(null); setImportOpen(true); }}>
					<IconFileOutline16 size={13} />{t.promptTemplatesImport}
				</button>
				<button type="button" className="btn-primary-white" style={{ height: 32, padding: "0 12px", fontSize: "var(--dsh-ui-font-xs)" }} disabled={busy} onClick={() => { setError(null); setNotice(null); setCreateOpen(true); }}>
					<IconPlusOutline16 size={13} />{t.promptTemplatesCreate}
				</button>
			</div>
		</div>
		{templates.length > 0 && <div className="isx-search relative">
			<IconSearchOutline16 size={15} className="isx-search-icon pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2" style={{ color: "var(--dsw-label-caption)" }} />
			<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t.promptTemplatesSearch} aria-label={t.promptTemplatesSearch}
				className="w-full rounded-lg outline-none" style={{ height: 38, paddingLeft: 36, paddingRight: 12, fontSize: "var(--dsh-ui-font-sm)", background: "var(--dsw-bg-elevated, transparent)", border: "0.5px solid var(--dsw-border-l2)", color: "var(--dsw-label-primary)" }} />
		</div>}
		{!templates.length && <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
			<IconFileOutline16 size={24} style={{ color: "var(--dsw-label-caption)" }} />
			<div style={{ fontSize: "var(--dsh-ui-font-135)", color: "var(--dsw-label-tertiary)" }}>{loading ? t.promptLoading : t.promptTemplatesEmpty}</div>
			{!loading && <p className="max-w-lg" style={{ fontSize: 12, color: "var(--dsw-label-caption)", lineHeight: 1.6 }}>{t.promptTemplatesDirectoryHint}</p>}
		</div>}
		{templates.length > 0 && !filtered.length && <p className="py-12 text-center" style={{ fontSize: "var(--dsh-ui-font-135)", color: "var(--dsw-label-tertiary)" }}>{t.promptTemplatesNoMatches}</p>}
		<div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
			{filtered.map((template) => {
				const accent = SCOPE_STYLE[template.scope];
				const scopeLabel = template.scope === "user" ? t.skillScopeUser : template.scope === "project" ? t.skillScopeProject : t.skillScopeTemporary;
				const copied = copiedPath === template.filePath;
				return <div key={template.filePath} className="flex flex-col justify-between rounded-lg px-3.5 py-2.5" style={{ border: "0.5px solid var(--dsw-border-l2)", opacity: template.disabled ? 0.68 : 1 }}>
					<div className="flex items-start gap-2.5">
						<span className="flex flex-none items-center justify-center rounded-lg" style={{ width: 30, height: 30, background: accent.bg, color: accent.color }}><IconFileOutline16 size={15} /></span>
						<div className="min-w-0 flex-1">
							<div className="flex items-center justify-between gap-2">
								<div className="flex min-w-0 flex-wrap items-center gap-1.5">
									<span className="truncate font-semibold" style={{ fontSize: "var(--dsh-ui-font-sm)" }}>{template.name}</span>
									<span className="rounded-full px-1.5 py-0.5" style={{ fontSize: "var(--dsh-ui-font-2xs)", background: accent.bg, color: accent.color }}>{scopeLabel}</span>
									{template.origin === "package" && <span className="rounded-full px-1.5 py-0.5" style={{ fontSize: "var(--dsh-ui-font-2xs)", background: "rgba(139, 92, 246, 0.12)", color: "#8b5cf6" }}>{t.skillOriginPackage}</span>}
									{template.disabled && <span className="rounded-full bg-[var(--dsw-hover)] px-1.5 py-0.5" style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)" }}>{t.skillDisabledBadge}</span>}
								</div>
								<button type="button" className="liq-sw flex-none" data-on={!template.disabled ? "true" : undefined} role="switch" aria-checked={!template.disabled} aria-label={template.name}
									disabled={busy || !template.canToggle} onClick={() => void perform(template, "toggle")}><span className="liq-thumb" /></button>
							</div>
							<p className="mt-1 line-clamp-2" title={template.description} style={{ fontSize: "var(--dsh-ui-font-xs)", lineHeight: 1.45, color: "var(--dsw-label-secondary)" }}>{template.readError ? t.promptTemplatesUnreadable : template.description}</p>
						</div>
					</div>
					<div className="mt-2 flex flex-col gap-1" style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)" }}>
						{template.origin === "package" && Boolean(template.sourceLabel) && (
							<span className="truncate" title={template.sourceLabel}>{t.skillSourceLabel}: {template.sourceLabel}</span>
						)}
						<span className="truncate" title={template.filePath}>{template.filePath}</span>
					</div>
					<div className="hairline-t mt-2 flex items-center justify-between gap-2 pt-2">
						<div className="flex items-center gap-1">
							<button type="button" className="btn-outline" style={actionBtnStyle} disabled={busy} onClick={() => void perform(template, "read")}><IconFileOutline16 size={12} />{t.promptTemplatesView}</button>
							<button type="button" className="icon-btn" style={{ width: 26, height: 26, color: copied ? "var(--dsw-success)" : "var(--dsw-label-secondary)" }} title={copied ? t.promptTemplatesCopied : t.promptTemplatesCopy} aria-label={copied ? t.promptTemplatesCopied : t.promptTemplatesCopy} disabled={busy} onClick={() => void perform(template, "copy")}>
								{copied ? <IconCheckOutline14 size={13} /> : <IconCopyOutline16 size={13} />}
							</button>
							<button type="button" className="icon-btn" style={{ width: 26, height: 26, color: "var(--dsw-label-secondary)" }} title={t.promptTemplatesExport} aria-label={t.promptTemplatesExport} disabled={busy} onClick={() => void perform(template, "export")}>
								<IconDownloadOutline16 size={13} />
							</button>
						</div>
						{template.canDelete ? <button type="button" className="rounded-lg px-2 py-0.5 hover:bg-[var(--dsw-hover)]" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-danger)" }} title={template.canEdit === false ? `${t.promptTemplatesDeleteHint} · ${t.promptTemplatesReadOnlyLinked}` : t.promptTemplatesDeleteHint} disabled={busy} onClick={() => void perform(template, "delete")}>{t.delete}</button>
							: <span className="truncate" style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)" }} title={template.origin === "package" ? t.promptTemplatesPackageHint : t.promptTemplatesExternalHint}>{template.origin === "package" ? t.promptTemplatesPackageHint : t.promptTemplatesExternalHint}</span>}
					</div>
				</div>;
			})}
		</div>
		<PromptTemplateEditorModal
			open={createOpen}
			mode="create"
			initialScope={preferredScope}
			projectTrusted={projectTrusted}
			onClose={() => setCreateOpen(false)}
			onSubmit={handleEditorSubmit}
		/>
		<PromptTemplateImportModal
			open={importOpen}
			initialScope={preferredScope}
			projectTrusted={projectTrusted}
			onClose={() => setImportOpen(false)}
			onImport={handleImportSubmit}
		/>
		{confirmDialog}
	</div>;
}
