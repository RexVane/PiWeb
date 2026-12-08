"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCloseOutline14 } from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useI18n } from "@/i18n";
import {
	MAX_PROMPT_TEMPLATE_NAME_LENGTH,
	normalizePromptTemplateName,
	validatePromptTemplateName,
} from "@/lib/prompt-template-markdown";
import type { PromptTemplateView } from "@/lib/prompt-template-view";

export type PromptTemplateEditorSubmitResult =
	| { ok: true }
	| { ok: false; error: string; conflict?: "exists" | "changed"; conflicts?: string[] };

interface PromptTemplateEditorModalProps {
	open: boolean;
	mode: "create" | "edit";
	initialScope: "user" | "project";
	projectTrusted: boolean;
	template?: PromptTemplateView;
	initialContent?: string;
	onClose: () => void;
	onSubmit: (payload: {
		mode: "create" | "edit";
		name: string;
		scope: "user" | "project";
		filePath?: string;
		content: string;
		expectedOriginal?: string;
		overwrite?: boolean;
	}) => Promise<PromptTemplateEditorSubmitResult>;
}

export function PromptTemplateEditorModal({
	open,
	mode,
	initialScope,
	projectTrusted,
	template,
	initialContent = "",
	onClose,
	onSubmit,
}: PromptTemplateEditorModalProps) {
	if (!open) return null;
	return (
		<PromptTemplateEditorModalInner
			mode={mode}
			initialScope={initialScope}
			projectTrusted={projectTrusted}
			template={template}
			initialContent={initialContent}
			onClose={onClose}
			onSubmit={onSubmit}
		/>
	);
}

function PromptTemplateEditorModalInner({
	mode,
	initialScope,
	projectTrusted,
	template,
	initialContent,
	onClose,
	onSubmit,
}: Omit<PromptTemplateEditorModalProps, "open">) {
	const { t } = useI18n();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);

	const [name, setName] = useState(() => (mode === "edit" ? template?.name ?? "" : ""));
	const [scope, setScope] = useState<"user" | "project">(() => (mode === "edit" && template?.scope === "project" ? "project" : initialScope));
	const [source, setSource] = useState(() => initialContent ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [conflictNames, setConflictNames] = useState<string[] | null>(null);

	useDialog({
		open: true,
		onClose: () => {
			if (!saving) onClose();
		},
		ref: dialogRef,
	});

	useEffect(() => {
		setConflictNames(null);
	}, [name, scope]);

	if (typeof document === "undefined") return null;

	const normalizedName = normalizePromptTemplateName(name, { stripExtension: true, stripLeadingSlash: true });
	const projectBlocked = mode === "create" && scope === "project" && !projectTrusted;

	const handleSubmit = async (overwrite = false) => {
		if (saving) return;
		setError(null);
		if (mode === "create") {
			const checked = validatePromptTemplateName(normalizedName);
			if (!checked.ok) {
				setError(t.promptTemplatesNameInvalid);
				return;
			}
			if (projectBlocked) {
				setError(t.promptTemplatesProjectUntrusted);
				return;
			}
		}
		if (!source.trim()) {
			setError(t.promptTemplatesBodyRequired);
			return;
		}
		setSaving(true);
		try {
			const result = await onSubmit({
				mode,
				name: mode === "create" ? normalizedName : (template?.name ?? normalizedName),
				scope,
				...(mode === "edit" && template ? { filePath: template.filePath, expectedOriginal: initialContent } : {}),
				content: source,
				overwrite,
			});
			if (result.ok) {
				onClose();
				return;
			}
			if (result.conflict === "exists") {
				setConflictNames(result.conflicts?.length ? result.conflicts : [normalizedName]);
				setError(t.promptTemplatesConflictExists.replace("{names}", (result.conflicts?.length ? result.conflicts : [normalizedName]).join(", ")));
			} else if (result.conflict === "changed") {
				setConflictNames(null);
				setError(t.promptTemplatesConflictChanged);
			} else {
				setConflictNames(null);
				setError(result.error);
			}
		} finally {
			setSaving(false);
		}
	};

	const fieldStyle = {
		fontSize: "var(--dsh-ui-font-sm)",
		background: "var(--dsw-bg-elevated, transparent)",
		border: "0.5px solid var(--dsw-border-l2)",
		color: "var(--dsw-label-primary)",
	} as const;
	const scopeTag = template?.scope === "project" ? t.skillScopeProject : t.skillScopeUser;

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[10000] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={() => { if (!saving) onClose(); }}
		>
			<div
				ref={dialogRef}
				className="glass-modal relative flex max-h-[88vh] w-full max-w-[600px] flex-col overflow-hidden"
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(event) => event.stopPropagation()}
				onKeyDown={(event) => {
					if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !saving) {
						event.preventDefault();
						void handleSubmit(false);
					}
				}}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
			>
				<div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
					<div className="flex min-w-0 items-center gap-2">
						<h3 id={titleId} className="truncate font-semibold" style={{ fontSize: "calc(16px + var(--dsh-content-font-delta))", fontFamily: mode === "edit" ? "var(--font-mono)" : undefined }}>
							{mode === "create" ? t.promptTemplatesCreateTitle : `/${template?.name ?? ""}`}
						</h3>
						{mode === "edit" && template && (
							<span className="rounded-full px-2 py-0.5" style={{ fontSize: "var(--dsh-ui-font-2xs)", background: "var(--dsw-hover)", color: "var(--dsw-label-secondary)" }}>
								{scopeTag}
							</span>
						)}
					</div>
					<button type="button" onClick={onClose} disabled={saving} className="icon-btn" style={{ width: 28, height: 28 }} aria-label={t.close}>
						<IconCloseOutline14 size={15} />
					</button>
				</div>

				<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-2">
					{error && (
						<div role="alert" className="rounded-lg px-3 py-2" style={{ fontSize: 12.5, background: "var(--dsw-hover)", color: "var(--dsw-danger)" }}>
							{error}
						</div>
					)}

					{mode === "create" && (
						<div className="flex flex-col gap-1.5">
							<div className="flex items-center gap-2">
								<div className="flex min-w-0 flex-1 items-center overflow-hidden rounded-lg" style={fieldStyle}>
									<span className="select-none pl-3 pr-0.5" style={{ fontFamily: "var(--font-mono)", color: "var(--dsw-label-caption)" }}>/</span>
									<input
										type="text"
										value={name}
										maxLength={MAX_PROMPT_TEMPLATE_NAME_LENGTH + 4}
										disabled={saving}
										onChange={(event) => setName(event.target.value)}
										placeholder={t.promptTemplatesNamePlaceholder}
										aria-label={t.promptTemplatesNameLabel}
										className="h-9 min-w-0 flex-1 bg-transparent pr-2 outline-none"
										style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-primary)" }}
									/>
								</div>
								<div className="inline-flex flex-none rounded-lg p-0.5" style={{ background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }}>
									{(["user", "project"] as const).map((option) => {
										const active = scope === option;
										return (
											<button
												key={option}
												type="button"
												disabled={saving}
												aria-pressed={active}
												onClick={() => setScope(option)}
												className="h-8 rounded-md px-3 transition-colors"
												style={{
													fontSize: "var(--dsh-ui-font-xs)",
													background: active ? "var(--dsw-bg-base)" : "transparent",
													color: active ? "var(--dsw-label-primary)" : "var(--dsw-label-secondary)",
													fontWeight: active ? 500 : 400,
												}}
											>
												{option === "user" ? t.skillScopeUser : t.skillScopeProject}
											</button>
										);
									})}
								</div>
							</div>
							{projectBlocked && (
								<span style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-danger)" }}>
									{t.promptTemplatesProjectUntrusted}
								</span>
							)}
						</div>
					)}

					<textarea
						value={source}
						disabled={saving}
						onChange={(event) => setSource(event.target.value)}
						placeholder={`---\ndescription: ${t.promptTemplatesDescPlaceholder}\nargument-hint: "${t.promptTemplatesArgHintPlaceholder}"\n---\n${t.promptTemplatesBodyPlaceholder}`}
						aria-label={t.promptTemplatesSourceLabel}
						rows={14}
						className="min-h-[260px] w-full flex-1 resize-y rounded-lg p-3 leading-relaxed outline-none"
						style={{ ...fieldStyle, fontFamily: "var(--font-mono)" }}
					/>
				</div>

				<div className="flex items-center justify-end gap-2 px-6 pb-5 pt-3">
					<button type="button" onClick={onClose} disabled={saving} className="btn-outline">
						{t.cancel}
					</button>
					{conflictNames && mode === "create" ? (
						<button type="button" onClick={() => void handleSubmit(true)} disabled={saving || projectBlocked} className="pw-btn-danger">
							{saving ? t.promptTemplatesSaving : t.promptTemplatesOverwrite}
						</button>
					) : (
						<button type="button" onClick={() => void handleSubmit(false)} disabled={saving || projectBlocked} className="btn-primary-white">
							{saving ? t.promptTemplatesSaving : t.promptTemplatesSave}
						</button>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
