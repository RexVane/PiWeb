"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconCloseOutline14, IconFileOutline16 } from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useI18n } from "@/i18n";
import {
	derivePromptTemplateNameFromFilename,
	MAX_PROMPT_TEMPLATE_NAME_LENGTH,
	normalizePromptTemplateName,
	parsePromptTemplateMarkdown,
	validatePromptTemplateName,
} from "@/lib/prompt-template-markdown";

const MAX_CLIENT_TEMPLATE_BYTES = 1024 * 1024;
const MAX_CLIENT_IMPORT_COUNT = 50;

export type PromptTemplateImportSubmitResult =
	| { ok: true; imported: string[]; overwritten: string[] }
	| { ok: false; error: string; conflicts?: string[] };

interface QueuedImportItem {
	id: string;
	fileName: string;
	name: string;
	content: string;
	description: string;
	argumentHint: string;
}

interface PromptTemplateImportModalProps {
	open: boolean;
	initialScope: "user" | "project";
	projectTrusted: boolean;
	onClose: () => void;
	onImport: (payload: {
		scope: "user" | "project";
		items: Array<{ name: string; content: string }>;
		overwrite: boolean;
	}) => Promise<PromptTemplateImportSubmitResult>;
}

export function PromptTemplateImportModal({
	open,
	initialScope,
	projectTrusted,
	onClose,
	onImport,
}: PromptTemplateImportModalProps) {
	if (!open) return null;
	return (
		<PromptTemplateImportModalInner
			initialScope={initialScope}
			projectTrusted={projectTrusted}
			onClose={onClose}
			onImport={onImport}
		/>
	);
}

function PromptTemplateImportModalInner({
	initialScope,
	projectTrusted,
	onClose,
	onImport,
}: Omit<PromptTemplateImportModalProps, "open">) {
	const { t } = useI18n();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const nextItemId = useRef(0);

	const [tab, setTab] = useState<"files" | "paste">("files");
	const [scope, setScope] = useState<"user" | "project">(initialScope);
	const [items, setItems] = useState<QueuedImportItem[]>([]);
	const [pasteName, setPasteName] = useState("");
	const [pasteContent, setPasteContent] = useState("");
	const [dragging, setDragging] = useState(false);
	const [importing, setImporting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [conflicts, setConflicts] = useState<string[] | null>(null);

	useDialog({
		open: true,
		onClose: () => {
			if (!importing) onClose();
		},
		ref: dialogRef,
	});

	useEffect(() => {
		setConflicts(null);
	}, [scope, tab, pasteName, items]);

	const pastePreview = useMemo(() => parsePromptTemplateMarkdown(pasteContent), [pasteContent]);

	if (typeof document === "undefined") return null;

	const projectBlocked = scope === "project" && !projectTrusted;

	const readFiles = async (fileList: FileList | File[]) => {
		setError(null);
		setConflicts(null);
		const selected = Array.from(fileList);
		if (!selected.length) return;
		const added: QueuedImportItem[] = [];
		const warnings: string[] = [];
		for (const file of selected) {
			if (items.length + added.length >= MAX_CLIENT_IMPORT_COUNT) break;
			if (file.size > MAX_CLIENT_TEMPLATE_BYTES) {
				warnings.push(t.promptTemplatesImportFileTooLarge.replace("{name}", file.name));
				continue;
			}
			const text = await file.text();
			if (!text.trim()) {
				warnings.push(t.promptTemplatesImportFileEmpty.replace("{name}", file.name));
				continue;
			}
			if (new TextEncoder().encode(text).byteLength > MAX_CLIENT_TEMPLATE_BYTES) {
				warnings.push(t.promptTemplatesImportFileTooLarge.replace("{name}", file.name));
				continue;
			}
			const parsed = parsePromptTemplateMarkdown(text);
			const derived = derivePromptTemplateNameFromFilename(file.name);
			added.push({
				id: `import-${++nextItemId.current}`,
				fileName: file.name,
				name: derived,
				content: text,
				description: parsed.description || parsed.body.split("\n").find((line) => line.trim())?.slice(0, 80) || "",
				argumentHint: parsed.argumentHint,
			});
		}
		if (added.length) setItems((prev) => [...prev, ...added]);
		if (warnings.length) setError(warnings.join(" "));
	};

	const buildBatch = (): Array<{ name: string; content: string }> | null => {
		if (tab === "paste") {
			const cleanName = normalizePromptTemplateName(pasteName, { stripExtension: true, stripLeadingSlash: true });
			const checked = validatePromptTemplateName(cleanName);
			if (!checked.ok) {
				setError(t.promptTemplatesNameInvalid);
				return null;
			}
			if (!pasteContent.trim()) {
				setError(t.promptTemplatesBodyRequired);
				return null;
			}
			return [{ name: checked.name, content: pasteContent }];
		}
		if (!items.length) return null;
		const batch: Array<{ name: string; content: string }> = [];
		const seen = new Set<string>();
		for (const item of items) {
			const cleanName = normalizePromptTemplateName(item.name, { stripExtension: true, stripLeadingSlash: true });
			const checked = validatePromptTemplateName(cleanName);
			if (!checked.ok) {
				setError(`${t.promptTemplatesNameInvalid} (${item.fileName})`);
				return null;
			}
			const key = checked.name.toLowerCase();
			if (seen.has(key)) {
				setError(t.promptTemplatesImportDuplicate.replace("{name}", checked.name));
				return null;
			}
			seen.add(key);
			batch.push({ name: checked.name, content: item.content });
		}
		return batch;
	};

	const submitImport = async (overwrite: boolean) => {
		if (importing) return;
		setError(null);
		if (projectBlocked) {
			setError(t.promptTemplatesProjectUntrusted);
			return;
		}
		const batch = buildBatch();
		if (!batch || !batch.length) return;
		setImporting(true);
		try {
			const result = await onImport({ scope, items: batch, overwrite });
			if (result.ok) {
				onClose();
				return;
			}
			if (result.conflicts?.length) {
				setConflicts(result.conflicts);
				setError(t.promptTemplatesConflictExists.replace("{names}", result.conflicts.join(", ")));
			} else {
				setConflicts(null);
				setError(result.error);
			}
		} finally {
			setImporting(false);
		}
	};

	const fieldStyle = {
		fontSize: "var(--dsh-ui-font-sm)",
		background: "var(--dsw-bg-elevated, transparent)",
		border: "0.5px solid var(--dsw-border-l2)",
		color: "var(--dsw-label-primary)",
	} as const;

	const canSubmit = !importing && !projectBlocked && (tab === "files" ? items.length > 0 : Boolean(pasteName.trim() && pasteContent.trim()));

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[10000] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={() => { if (!importing) onClose(); }}
		>
			<div
				ref={dialogRef}
				className="glass-modal relative flex max-h-[90vh] w-full max-w-[640px] flex-col overflow-hidden"
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(event) => event.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
			>
				<div className="hairline-b flex items-center justify-between gap-3 px-6 py-4">
					<h3 id={titleId} className="truncate font-semibold" style={{ fontSize: "calc(16px + var(--dsh-content-font-delta))" }}>
						{t.promptTemplatesImportTitle}
					</h3>
					<button type="button" onClick={onClose} disabled={importing} className="icon-btn" style={{ width: 28, height: 28 }} aria-label={t.close}>
						<IconCloseOutline14 size={15} />
					</button>
				</div>

				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
					{error && (
						<div role="alert" className="rounded-lg px-3 py-2" style={{ fontSize: 12.5, background: "var(--dsw-hover)", color: "var(--dsw-danger)" }}>
							{error}
						</div>
					)}

					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="inline-flex rounded-lg p-0.5" style={{ background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }} role="tablist">
							{(["files", "paste"] as const).map((option) => {
								const active = tab === option;
								return (
									<button
										key={option}
										type="button"
										role="tab"
										aria-selected={active}
										disabled={importing}
										onClick={() => { setTab(option); setError(null); }}
										className="rounded-md px-3 py-1 transition-colors"
										style={{
											fontSize: "var(--dsh-ui-font-xs)",
											background: active ? "var(--dsw-bg-base)" : "transparent",
											color: active ? "var(--dsw-label-primary)" : "var(--dsw-label-secondary)",
											fontWeight: active ? 500 : 400,
										}}
									>
										{option === "files" ? t.promptTemplatesImportTabFiles : t.promptTemplatesImportTabPaste}
									</button>
								);
							})}
						</div>

						<div className="flex items-center gap-1.5">
							<span style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-secondary)" }}>{t.promptTemplatesScopeLabel}:</span>
							{(["user", "project"] as const).map((option) => {
								const active = scope === option;
								return (
									<button
										key={option}
										type="button"
										disabled={importing}
										aria-pressed={active}
										onClick={() => setScope(option)}
										className="rounded-lg px-2.5 py-1 transition-colors"
										style={{
											fontSize: "var(--dsh-ui-font-xs)",
											background: active ? "var(--dsw-module-platform)" : "var(--dsw-bg-elevated, transparent)",
											border: `0.5px solid ${active ? "var(--dsw-accent)" : "var(--dsw-border-l2)"}`,
											color: "var(--dsw-label-primary)",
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
						<p style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-danger)" }}>
							{t.promptTemplatesProjectUntrusted}
						</p>
					)}

					{tab === "files" ? (
						<div className="flex flex-col gap-3">
							<input
								ref={fileInputRef}
								type="file"
								accept=".md,.markdown,text/markdown,text/plain"
								multiple
								className="hidden"
								onChange={(event) => {
									if (event.target.files) void readFiles(event.target.files);
									event.target.value = "";
								}}
							/>
							<div
								onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
								onDragLeave={() => setDragging(false)}
								onDrop={(event) => {
									event.preventDefault();
									setDragging(false);
									if (event.dataTransfer.files?.length) void readFiles(event.dataTransfer.files);
								}}
								onClick={() => fileInputRef.current?.click()}
								role="button"
								tabIndex={0}
								onKeyDown={(event) => {
									if (event.key === "Enter" || event.key === " ") {
										event.preventDefault();
										fileInputRef.current?.click();
									}
								}}
								className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl px-4 py-7 text-center transition-colors"
								style={{
									border: `1px dashed ${dragging ? "var(--dsw-accent)" : "var(--dsw-border-l2)"}`,
									background: dragging ? "var(--dsw-hover)" : "var(--dsw-bg-elevated, transparent)",
								}}
							>
								<IconFileOutline16 size={22} style={{ color: "var(--dsw-label-caption)" }} />
								<p style={{ fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-secondary)" }}>
									{t.promptTemplatesImportDropHint}
								</p>
								<span className="btn-outline mt-1" style={{ height: 28, padding: "0 12px", fontSize: "var(--dsh-ui-font-xs)" }}>
									{t.promptTemplatesImportChooseFiles}
								</span>
							</div>

							{items.length > 0 && (
								<div className="flex flex-col gap-2">
									<div style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-secondary)" }}>
										{t.promptTemplatesImportQueueCount.replace("{count}", String(items.length))}
									</div>
									<div className="flex max-h-[260px] flex-col gap-2 overflow-y-auto pr-0.5">
										{items.map((item) => (
											<div key={item.id} className="flex items-start gap-2.5 rounded-lg px-3 py-2.5" style={{ border: "0.5px solid var(--dsw-border-l2)", background: "var(--dsw-bg-elevated, transparent)" }}>
												<div className="min-w-0 flex-1">
													<div className="flex items-center gap-2">
														<div className="flex max-w-[240px] flex-1 items-center overflow-hidden rounded-md" style={fieldStyle}>
															<span className="select-none pl-2 pr-0.5" style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>/</span>
															<input
																type="text"
																value={item.name}
																maxLength={MAX_PROMPT_TEMPLATE_NAME_LENGTH + 4}
																disabled={importing}
																aria-label={`${t.promptTemplatesNameLabel} ${item.fileName}`}
																onChange={(event) => {
																	const value = event.target.value;
																	setItems((prev) => prev.map((entry) => entry.id === item.id ? { ...entry, name: value } : entry));
																}}
																className="h-7 min-w-0 flex-1 bg-transparent pr-1 outline-none"
																style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-primary)" }}
															/>
															<span className="select-none pr-2" style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)" }}>.md</span>
														</div>
														<span className="truncate" style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-caption)" }} title={item.fileName}>
															{item.fileName}
														</span>
													</div>
													{(item.description || item.argumentHint) && (
														<p className="mt-1 truncate" style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-secondary)" }}>
															{item.argumentHint ? `${item.argumentHint} · ` : ""}{item.description}
														</p>
													)}
												</div>
												<button
													type="button"
													disabled={importing}
													onClick={() => setItems((prev) => prev.filter((entry) => entry.id !== item.id))}
													className="icon-btn flex-none"
													style={{ width: 24, height: 24 }}
													aria-label={t.delete}
												>
													<IconCloseOutline14 size={13} />
												</button>
											</div>
										))}
									</div>
								</div>
							)}
						</div>
					) : (
						<div className="flex flex-col gap-3">
							<label className="flex flex-col gap-1.5">
								<span style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-secondary)" }}>{t.promptTemplatesNameLabel}</span>
								<div className="flex items-center overflow-hidden rounded-lg" style={fieldStyle}>
									<span className="select-none pl-3 pr-0.5" style={{ fontFamily: "var(--font-mono)", color: "var(--dsw-label-caption)" }}>/</span>
									<input
										type="text"
										value={pasteName}
										maxLength={MAX_PROMPT_TEMPLATE_NAME_LENGTH + 4}
										disabled={importing}
										onChange={(event) => setPasteName(event.target.value)}
										placeholder={t.promptTemplatesNamePlaceholder}
										aria-label={t.promptTemplatesNameLabel}
										className="h-9 min-w-0 flex-1 bg-transparent pr-1 outline-none"
										style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-primary)" }}
									/>
									<span className="select-none pr-3" style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>.md</span>
								</div>
							</label>
							<label className="flex flex-col gap-1.5">
								<span style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-secondary)" }}>{t.promptTemplatesSourceLabel}</span>
								<textarea
									value={pasteContent}
									disabled={importing}
									onChange={(event) => setPasteContent(event.target.value)}
									placeholder={t.promptTemplatesImportPastePlaceholder}
									aria-label={t.promptTemplatesSourceLabel}
									rows={10}
									className="min-h-[200px] w-full resize-y rounded-lg p-3 leading-relaxed outline-none"
									style={{ ...fieldStyle, fontFamily: "var(--font-mono)" }}
								/>
							</label>
							{(pastePreview.description || pastePreview.argumentHint) && (
								<div className="rounded-lg px-3 py-2" style={{ fontSize: "var(--dsh-ui-font-xs)", background: "var(--dsw-hover)", color: "var(--dsw-label-secondary)" }}>
									{pastePreview.argumentHint && <code className="mr-2">{pastePreview.argumentHint}</code>}
									{pastePreview.description}
								</div>
							)}
						</div>
					)}
				</div>

				<div className="hairline-t flex items-center justify-end gap-2.5 px-6 py-3.5">
					<button type="button" onClick={onClose} disabled={importing} className="btn-outline">
						{t.cancel}
					</button>
					{conflicts?.length ? (
						<button type="button" onClick={() => void submitImport(true)} disabled={!canSubmit} className="pw-btn-danger">
							{importing ? t.promptTemplatesImportImporting : t.promptTemplatesImportOverwrite}
						</button>
					) : (
						<button type="button" onClick={() => void submitImport(false)} disabled={!canSubmit} className="btn-primary-white">
							{importing ? t.promptTemplatesImportImporting : t.promptTemplatesImportSubmit}
						</button>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
