"use client";

import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { clientFetch } from "@/lib/client-fetch";
import {
	IconChevronDown14,
	IconCloseOutline14,
	IconExternalLink12,
	IconPlusOutline16,
	IconSparkOutline14,
	IconTrashOutline16,
} from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useMarketplaceT, type MarketplaceDict } from "@/i18n-marketplace";
import { normalizePromptTemplateName, validatePromptTemplateName } from "@/lib/prompt-template-markdown";
import type {
	MarketplaceTabId,
	McpExposure,
	McpParsedCandidate,
	McpProtocol,
	McpScope,
	McpTransportKind,
	McpUpsertInput,
} from "@/lib/contracts/marketplace-settings";
import styles from "./Marketplace.module.css";

export type MarketplaceAddKind = "mcp" | "package" | "skill" | "template";

export interface MarketplaceAddModalProps {
	open: boolean;
	cwd: string;
	initialKind?: MarketplaceAddKind;
	onClose: () => void;
	onAdded: (tab: MarketplaceTabId) => void;
}

interface DraftRow {
	id: number;
	key: string;
	value: string;
}

let draftSeq = 0;
function createDraftRow(key = "", value = ""): DraftRow {
	draftSeq += 1;
	return { id: draftSeq, key, value };
}

function updateDraftRow(
	setter: Dispatch<SetStateAction<DraftRow[]>>,
	id: number,
	patch: Partial<DraftRow>,
) {
	setter((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
}

function Segmented<T extends string>({
	value,
	options,
	onChange,
	ariaLabel,
	disabled,
}: {
	value: T;
	options: readonly { value: T; label: string }[];
	onChange: (value: T) => void;
	ariaLabel: string;
	disabled?: boolean;
}) {
	return (
		<div className={styles.segmented} role="group" aria-label={ariaLabel}>
			{options.map((option) => {
				const active = option.value === value;
				return (
					<button
						key={option.value}
						type="button"
						className={styles.segBtn}
						data-active={active ? "true" : undefined}
						aria-pressed={active}
						disabled={disabled}
						onClick={() => onChange(option.value)}
					>
						{option.label}
					</button>
				);
			})}
		</div>
	);
}

function DraftRowsEditor({
	rows,
	setRows,
	addLabel,
	keyPlaceholder,
	valuePlaceholder,
	removeLabel,
	disabled,
}: {
	rows: DraftRow[];
	setRows: Dispatch<SetStateAction<DraftRow[]>>;
	addLabel: string;
	keyPlaceholder: string;
	valuePlaceholder: string;
	removeLabel: string;
	disabled?: boolean;
}) {
	return (
		<div className={styles.keyList}>
			{rows.map((row) => (
				<div key={row.id} className={styles.keyRow}>
					<input
						className={`${styles.input} ${styles.mono}`}
						value={row.key}
						placeholder={keyPlaceholder}
						aria-label={keyPlaceholder}
						disabled={disabled}
						onChange={(event) => updateDraftRow(setRows, row.id, { key: event.target.value })}
					/>
					<input
						className={`${styles.input} ${styles.mono}`}
						value={row.value}
						placeholder={valuePlaceholder}
						aria-label={valuePlaceholder}
						disabled={disabled}
						onChange={(event) => updateDraftRow(setRows, row.id, { value: event.target.value })}
					/>
					<button
						type="button"
						className={`${styles.rowActionBtn} ${styles.rowActionClear}`}
						aria-label={removeLabel}
						title={removeLabel}
						disabled={disabled}
						onClick={() => setRows((prev) => prev.filter((item) => item.id !== row.id))}
					>
						<IconTrashOutline16 size={13} />
					</button>
				</div>
			))}
			<div>
				<button
					type="button"
					className={styles.linkBtn}
					disabled={disabled}
					onClick={() => setRows((prev) => [...prev, createDraftRow()])}
				>
					<IconPlusOutline16 size={12} />
					{addLabel}
				</button>
			</div>
		</div>
	);
}

function ExposureOptionGrid({
	value,
	onChange,
	disabled,
	t,
}: {
	value: McpExposure;
	onChange: (value: McpExposure) => void;
	disabled?: boolean;
	t: MarketplaceDict;
}) {
	const options = [
		{ value: "codemode" as const, title: t.mMcpExposureCodemode, desc: t.mMcpExposureCodemodeDesc },
		{ value: "deferred" as const, title: t.mMcpExposureDeferred, desc: t.mMcpExposureDeferredDesc },
		{ value: "direct" as const, title: t.mMcpExposureDirect, desc: t.mMcpExposureDirectDesc },
		{ value: "hidden" as const, title: t.mMcpExposureHidden, desc: t.mMcpExposureHiddenDesc },
	];
	return (
		<div className={styles.exposureGrid} role="radiogroup" aria-label={t.mMcpExposureLabel}>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					role="radio"
					aria-checked={value === option.value}
					data-active={value === option.value ? "true" : undefined}
					className={styles.exposureOption}
					disabled={disabled}
					onClick={() => onChange(option.value)}
				>
					<span className={styles.exposureOptionTitle}>{option.title}</span>
					<span className={styles.exposureOptionDesc}>{option.desc}</span>
				</button>
			))}
		</div>
	);
}

function AdvancedSettings({
	id,
	open,
	onOpenChange,
	exposure,
	onExposureChange,
	timeout,
	onTimeoutChange,
	protocol,
	onProtocolChange,
	invalid,
	disabled,
	t,
}: {
	id: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	exposure: McpExposure;
	onExposureChange: (value: McpExposure) => void;
	timeout: string;
	onTimeoutChange: (value: string) => void;
	protocol: McpProtocol;
	onProtocolChange: (value: McpProtocol) => void;
	invalid?: boolean;
	disabled?: boolean;
	t: MarketplaceDict;
}) {
	return (
		<section className={styles.advancedDisclosure} data-open={open ? "true" : undefined}>
			<button
				type="button"
				className={styles.advancedToggle}
				aria-expanded={open}
				aria-controls={id}
				onClick={() => onOpenChange(!open)}
			>
				<span className={styles.advancedToggleText}>
					<strong>{t.mMcpAdvancedSection}</strong>
					<span>{t.mMcpAdvancedSummary}</span>
				</span>
				<IconChevronDown14 className={styles.advancedChevron} size={15} />
			</button>
			{open ? (
				<div id={id} className={styles.advancedBody}>
					<div className={styles.field}>
						<span className={styles.fieldLabel}>{t.mMcpExposureLabel}</span>
						<p className={styles.fieldHint}>{t.mMcpExposureHint}</p>
						<ExposureOptionGrid value={exposure} onChange={onExposureChange} disabled={disabled} t={t} />
					</div>
					<div className={styles.advancedMetaGrid}>
						<label className={styles.field}>
							<span className={styles.fieldLabel}>{t.mMcpTimeoutLabel}</span>
							<input
								className={styles.input}
								type="text"
								inputMode="decimal"
								value={timeout}
								placeholder={t.mMcpTimeoutPlaceholder}
								aria-label={t.mMcpTimeoutLabel}
								aria-invalid={invalid || undefined}
								disabled={disabled}
								onChange={(event) => onTimeoutChange(event.target.value)}
							/>
						</label>
						<div className={styles.field}>
							<span className={styles.fieldLabel}>{t.mMcpProtocolLabel}</span>
							<Segmented
								value={protocol}
								options={[
									{ value: "auto" as const, label: t.mMcpProtocolAuto },
									{ value: "2026-07-28" as const, label: t.mMcpProtocolStateless },
								]}
								onChange={onProtocolChange}
								ariaLabel={t.mMcpProtocolLabel}
								disabled={disabled}
							/>
						</div>
					</div>
				</div>
			) : null}
		</section>
	);
}

function parseJson(response: Response): Promise<{ success?: boolean; error?: string; errorCode?: string; data?: Record<string, unknown> } | null> {
	return response.json().catch(() => null);
}

export function MarketplaceAddModal({ open, ...props }: MarketplaceAddModalProps) {
	if (!open) return null;
	return <MarketplaceAddModalInner {...props} />;
}

function MarketplaceAddModalInner({
	cwd,
	initialKind,
	onClose,
	onAdded,
}: Omit<MarketplaceAddModalProps, "open">) {
	const { t } = useMarketplaceT();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);

	const [kind, setKind] = useState<MarketplaceAddKind>(initialKind ?? "mcp");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// MCP 表单
	const [pasteInput, setPasteInput] = useState("");
	const [parsing, setParsing] = useState(false);
	const [parseError, setParseError] = useState<string | null>(null);
	const [candidates, setCandidates] = useState<McpParsedCandidate[]>([]);
	const [selectedCandidate, setSelectedCandidate] = useState(0);
	const [mcpName, setMcpName] = useState("");
	const [mcpTransport, setMcpTransport] = useState<McpTransportKind>("stdio");
	const [mcpScope, setMcpScope] = useState<McpScope>("user");
	const [mcpDescription, setMcpDescription] = useState("");
	const [mcpCommand, setMcpCommand] = useState("");
	const [mcpArgs, setMcpArgs] = useState("");
	const [mcpServerCwd, setMcpServerCwd] = useState("");
	const [mcpUrl, setMcpUrl] = useState("");
	const [mcpEnvRows, setMcpEnvRows] = useState<DraftRow[]>([]);
	const [mcpHeaderRows, setMcpHeaderRows] = useState<DraftRow[]>([]);
	const [mcpExposure, setMcpExposure] = useState<McpExposure>("codemode");
	const [mcpTimeout, setMcpTimeout] = useState("");
	const [mcpProtocol, setMcpProtocol] = useState<McpProtocol>("auto");
	const [mcpAdvancedOpen, setMcpAdvancedOpen] = useState(false);
	const [mcpTimeoutInvalid, setMcpTimeoutInvalid] = useState(false);

	// 扩展包表单
	const [pkgSource, setPkgSource] = useState("");
	const [pkgScope, setPkgScope] = useState<"user" | "project">("user");

	// 技能表单
	const [skillName, setSkillName] = useState("");
	const [skillDescription, setSkillDescription] = useState("");
	const [skillScope, setSkillScope] = useState<"user" | "project">("user");
	const [skillBody, setSkillBody] = useState("");

	// 提示词模板表单
	const [templateName, setTemplateName] = useState("");
	const [templateScope, setTemplateScope] = useState<"user" | "project">("user");
	const [templateContent, setTemplateContent] = useState("");

	useEffect(() => {
		if (initialKind) setKind(initialKind);
	}, [initialKind]);

	useEffect(() => {
		setError(null);
		setParseError(null);
		setMcpTimeoutInvalid(false);
	}, [kind]);

	const locked = busy || parsing;

	useDialog({
		open: true,
		onClose: () => {
			if (!locked) onClose();
		},
		ref: dialogRef,
	});

	if (typeof document === "undefined") return null;

	const kindTabs: { id: MarketplaceAddKind; label: string }[] = [
		{ id: "mcp", label: t.mAddTabMcp },
		{ id: "package", label: t.mAddTabPackage },
		{ id: "skill", label: t.mAddTabSkill },
		{ id: "template", label: t.mAddTabTemplate },
	];

	const submitLabel =
		kind === "package"
			? t.mAddInstallButton
			: kind === "skill"
				? t.mAddSkillSubmit
				: kind === "template"
					? t.mAddTemplateSubmit
					: t.mAddSaveMcp;
	const busyLabel =
		kind === "package"
			? t.mAddInstalling
			: kind === "skill"
				? t.mAddSkillCreating
				: kind === "template"
					? t.mAddTemplateCreating
					: t.mMcpSaving;

	function applyCandidate(candidate: McpParsedCandidate, index: number) {
		setSelectedCandidate(index);
		setParseError(null);
		setMcpName(candidate.name || "");
		setMcpTransport(candidate.transport === "http" ? "http" : "stdio");
		setMcpScope(candidate.scope ?? "user");
		setMcpServerCwd(candidate.cwd ?? "");
		setMcpExposure(candidate.exposure ?? "codemode");
		setMcpProtocol(candidate.protocol ?? "auto");
		setMcpTimeout(candidate.timeout !== undefined ? String(candidate.timeout) : "");
		setMcpTimeoutInvalid(false);
		setMcpAdvancedOpen(
			(candidate.exposure ?? "codemode") !== "codemode" ||
				candidate.timeout !== undefined ||
				(candidate.protocol ?? "auto") !== "auto",
		);
		setMcpDescription(candidate.description ?? "");
		setMcpCommand(candidate.command ?? "");
		setMcpArgs((candidate.args ?? []).join("\n"));
		setMcpUrl(candidate.url ?? "");
		setMcpEnvRows(Object.entries(candidate.env ?? {}).map(([key, value]) => createDraftRow(key, String(value))));
		setMcpHeaderRows(Object.entries(candidate.headers ?? {}).map(([key, value]) => createDraftRow(key, String(value))));
	}

	async function handleParse() {
		if (locked) return;
		const input = pasteInput.trim();
		setParseError(null);
		if (!input) {
			setParseError(t.mAddParseEmpty);
			return;
		}
		setParsing(true);
		try {
			const response = await clientFetch("/api/mcp", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "parse", input }),
			});
			const result = await parseJson(response);
			if (!result?.success) throw new Error(result?.error || t.mAddParseFailed);
			const list = Array.isArray(result.data?.candidates)
				? (result.data?.candidates as McpParsedCandidate[])
				: [];
			if (list.length === 0) {
				setCandidates([]);
				setParseError(t.mAddParseNoCandidates);
				return;
			}
			setCandidates(list);
			applyCandidate(list[0], 0);
		} catch (failure) {
			setCandidates([]);
			setParseError(failure instanceof Error ? failure.message : t.mAddParseFailed);
		} finally {
			setParsing(false);
		}
	}

	async function submitMcp() {
		setError(null);
		setMcpTimeoutInvalid(false);
		const name = mcpName.trim();
		if (!name) {
			setError(t.mAddNameRequired);
			return;
		}
		if (mcpTransport === "stdio" && !mcpCommand.trim()) {
			setError(t.mAddCommandRequired);
			return;
		}
		if (mcpTransport === "http" && !mcpUrl.trim()) {
			setError(t.mAddUrlRequired);
			return;
		}
		const timeout = mcpTimeout.trim() ? Number(mcpTimeout) : undefined;
		if (mcpTimeout.trim() && (timeout === undefined || !Number.isFinite(timeout) || timeout <= 0)) {
			setMcpTimeoutInvalid(true);
			setMcpAdvancedOpen(true);
			return;
		}
		const env: Record<string, string> = {};
		for (const row of mcpEnvRows) {
			const key = row.key.trim();
			if (key) env[key] = row.value;
		}
		const headers: Record<string, string> = {};
		for (const row of mcpHeaderRows) {
			const key = row.key.trim();
			if (key) headers[key] = row.value;
		}
		const args = mcpArgs
			.split(/\r?\n/)
			.map((value) => value.trim())
			.filter(Boolean);
		const server: McpUpsertInput = {
			name,
			scope: mcpScope,
			transport: mcpTransport,
			...(mcpExposure !== "codemode" ? { exposure: mcpExposure } : {}),
			...(mcpProtocol !== "auto" ? { protocol: mcpProtocol } : {}),
			...(timeout !== undefined ? { timeout } : {}),
			...(mcpDescription.trim() ? { description: mcpDescription.trim() } : {}),
			...(mcpTransport === "stdio"
				? {
						command: mcpCommand.trim(),
						...(args.length ? { args } : {}),
						...(mcpServerCwd.trim() ? { cwd: mcpServerCwd.trim() } : {}),
						...(Object.keys(env).length ? { env } : {}),
					}
				: {
						url: mcpUrl.trim(),
						...(Object.keys(headers).length ? { headers } : {}),
					}),
		};
		setBusy(true);
		try {
			const response = await clientFetch("/api/mcp", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "upsert", server, cwd }),
			});
			const result = await parseJson(response);
			if (!result?.success) throw new Error(result?.error || t.mErrorGeneric);
			onAdded("mcp");
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			setBusy(false);
		}
	}

	async function submitPackage() {
		setError(null);
		const source = pkgSource.trim();
		if (!source) {
			setError(t.mAddPackageRequired);
			return;
		}
		setBusy(true);
		try {
			const response = await clientFetch("/api/plugins", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "install",
					source,
					local: pkgScope === "project",
					cwd,
				}),
			});
			const result = await parseJson(response);
			if (!result?.success) throw new Error(result?.error || t.mErrorGeneric);
			onAdded("plugins");
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			setBusy(false);
		}
	}

	async function submitSkill() {
		setError(null);
		const name = skillName.trim();
		if (!name) {
			setError(t.mAddSkillNameRequired);
			return;
		}
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
			setError(t.mAddSkillNameInvalid);
			return;
		}
		if (!skillBody.trim()) {
			setError(t.mAddSkillBodyRequired);
			return;
		}
		setBusy(true);
		try {
			const response = await clientFetch("/api/skills", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "create",
					name,
					description: skillDescription.trim(),
					content: skillBody,
					scope: skillScope,
					cwd,
				}),
			});
			const result = await parseJson(response);
			if (!result?.success) throw new Error(result?.error || t.mErrorGeneric);
			onAdded("skills");
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			setBusy(false);
		}
	}

	async function submitTemplate() {
		setError(null);
		const normalized = normalizePromptTemplateName(templateName, { stripExtension: true, stripLeadingSlash: true });
		const checked = validatePromptTemplateName(normalized);
		if (!checked.ok) {
			setError(t.mAddTemplateNameInvalid);
			return;
		}
		if (!templateContent.trim()) {
			setError(t.mAddTemplateBodyRequired);
			return;
		}
		setBusy(true);
		try {
			const response = await clientFetch("/api/prompt-templates", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "create",
					cwd,
					name: checked.name,
					scope: templateScope,
					content: templateContent,
					overwrite: false,
				}),
			});
			const result = await parseJson(response);
			if (!result?.success) {
				if (result?.errorCode === "TEMPLATE_EXISTS") throw new Error(t.mAddTemplateExists);
				if (result?.errorCode === "PROJECT_UNTRUSTED") throw new Error(t.mAddTemplateProjectUntrusted);
				throw new Error(result?.error || t.mErrorGeneric);
			}
			onAdded("prompts");
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			setBusy(false);
		}
	}

	const submit = async () => {
		if (locked) return;
		if (kind === "mcp") await submitMcp();
		else if (kind === "package") await submitPackage();
		else if (kind === "skill") await submitSkill();
		else await submitTemplate();
	};

	const scopeOptions = [
		{ value: "user" as const, label: t.mScopeUser },
		{ value: "project" as const, label: t.mScopeProject },
	];
	const transportOptions = [
		{ value: "stdio" as const, label: t.mMcpTransportStdio },
		{ value: "http" as const, label: t.mMcpTransportHttp },
	];

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[10000] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={() => {
				if (!locked) onClose();
			}}
		>
			<div
				ref={dialogRef}
				className={`glass-modal ${styles.palette} ${styles.addDialog}`}
				style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(event) => event.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
			>
				<div className={styles.modalHeader}>
					<h2 id={titleId} className={styles.modalTitle}>
						{t.mAddDialogTitle}
					</h2>
					<button
						type="button"
						className="icon-btn"
						style={{ width: 28, height: 28 }}
						aria-label={t.mClose}
						disabled={locked}
						onClick={onClose}
					>
						<IconCloseOutline14 size={15} />
					</button>
				</div>

				<div className={styles.modalBody}>
					<div className={styles.subTabs} role="tablist" aria-label={t.mAddTabsAria}>
						{kindTabs.map((tab) => (
							<button
								key={tab.id}
								type="button"
								role="tab"
								aria-selected={kind === tab.id}
								data-active={kind === tab.id ? "true" : undefined}
								className={styles.subTab}
								disabled={locked}
								onClick={() => setKind(tab.id)}
							>
								{tab.label}
							</button>
						))}
					</div>

					{error ? (
						<div role="alert" className={styles.inlineError}>
							{error}
						</div>
					) : null}

					{kind === "mcp" ? (
						<div className={styles.formStack}>
							<div className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddPasteLabel}</span>
								<textarea
									className={`${styles.textarea} ${styles.mono}`}
									rows={4}
									value={pasteInput}
									onChange={(event) => setPasteInput(event.target.value)}
									placeholder={t.mAddPastePlaceholder}
									aria-label={t.mAddPasteLabel}
									disabled={locked}
								/>
								<div className={styles.pasteActions}>
									<span className={styles.fieldHint}>{t.mAddParseHint}</span>
									<button
										type="button"
										className={styles.outlineBtn}
										disabled={locked}
										aria-busy={parsing || undefined}
										onClick={() => void handleParse()}
									>
										{parsing ? (
											<span className={styles.spinner} aria-hidden="true" />
										) : (
											<IconSparkOutline14 size={13} />
										)}
										{parsing ? t.mAddParsing : t.mAddParseButton}
									</button>
								</div>
								{parseError ? (
									<div role="alert" className={styles.inlineError}>
										{parseError}
									</div>
								) : null}
								{candidates.length > 0 ? (
									<div className={styles.candidates}>
										<span className={styles.fieldHint}>{t.mAddCandidatesLabel}</span>
										<div className={styles.candidateList}>
											{candidates.map((candidate, index) => (
												<button
													key={`${candidate.name}-${index}`}
													type="button"
													className={styles.candidateChip}
													data-active={selectedCandidate === index ? "true" : undefined}
													aria-pressed={selectedCandidate === index}
													disabled={locked}
													onClick={() => applyCandidate(candidate, index)}
												>
													<span className={styles.mono}>{candidate.name}</span>
													<span className={styles.candidateTransport}>
														{candidate.transport === "http" ? t.mMcpTransportHttp : t.mMcpTransportStdio}
													</span>
												</button>
											))}
										</div>
									</div>
								) : null}
							</div>

							<div className={styles.row2}>
								<label className={styles.field}>
									<span className={styles.fieldLabel}>{t.mAddFieldName}</span>
									<input
										className={`${styles.input} ${styles.mono}`}
										value={mcpName}
										onChange={(event) => setMcpName(event.target.value)}
										placeholder={t.mAddNamePlaceholder}
										aria-label={t.mAddFieldName}
										disabled={locked}
									/>
								</label>
								<div className={styles.field}>
									<span className={styles.fieldLabel}>{t.mAddFieldScope}</span>
									<Segmented
										value={mcpScope}
										options={scopeOptions}
										onChange={setMcpScope}
										ariaLabel={t.mAddFieldScope}
										disabled={locked}
									/>
								</div>
							</div>

							<div className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddFieldTransport}</span>
								<Segmented
									value={mcpTransport}
									options={transportOptions}
									onChange={setMcpTransport}
									ariaLabel={t.mAddFieldTransport}
									disabled={locked}
								/>
							</div>

							{mcpTransport === "stdio" ? (
								<>
									<div className={styles.row2}>
										<label className={styles.field}>
											<span className={styles.fieldLabel}>{t.mAddFieldCommand}</span>
											<input
												className={`${styles.input} ${styles.mono}`}
												value={mcpCommand}
												onChange={(event) => setMcpCommand(event.target.value)}
												placeholder={t.mAddCommandPlaceholder}
												aria-label={t.mAddFieldCommand}
												disabled={locked}
											/>
										</label>
										<label className={styles.field}>
											<span className={styles.fieldLabel}>{t.mAddFieldServerCwd}</span>
											<input
												className={`${styles.input} ${styles.mono}`}
												value={mcpServerCwd}
												onChange={(event) => setMcpServerCwd(event.target.value)}
												placeholder={t.mAddServerCwdPlaceholder}
												aria-label={t.mAddFieldServerCwd}
												disabled={locked}
											/>
										</label>
									</div>
									<label className={styles.field}>
										<span className={styles.fieldLabel}>{t.mAddFieldArgs}</span>
										<textarea
											className={`${styles.textarea} ${styles.mono}`}
											rows={3}
											value={mcpArgs}
											onChange={(event) => setMcpArgs(event.target.value)}
											placeholder={t.mAddArgsPlaceholder}
											aria-label={t.mAddFieldArgs}
											disabled={locked}
										/>
									</label>
									<div className={styles.field}>
										<span className={styles.fieldLabel}>{t.mAddFieldEnv}</span>
										<DraftRowsEditor
											rows={mcpEnvRows}
											setRows={setMcpEnvRows}
											addLabel={t.mAddAddEnv}
											keyPlaceholder={t.mMcpKeyPlaceholder}
											valuePlaceholder={t.mAddValuePlaceholder}
											removeLabel={t.mAddRemove}
											disabled={locked}
										/>
									</div>
								</>
							) : (
								<>
									<label className={styles.field}>
										<span className={styles.fieldLabel}>{t.mAddFieldUrl}</span>
										<input
											className={`${styles.input} ${styles.mono}`}
											value={mcpUrl}
											onChange={(event) => setMcpUrl(event.target.value)}
											placeholder={t.mAddUrlPlaceholder}
											aria-label={t.mAddFieldUrl}
											disabled={locked}
										/>
									</label>
									<div className={styles.field}>
										<span className={styles.fieldLabel}>{t.mAddFieldHeaders}</span>
										<DraftRowsEditor
											rows={mcpHeaderRows}
											setRows={setMcpHeaderRows}
											addLabel={t.mAddAddHeader}
											keyPlaceholder={t.mAddHeaderKeyPlaceholder}
											valuePlaceholder={t.mAddValuePlaceholder}
											removeLabel={t.mAddRemove}
											disabled={locked}
										/>
									</div>
								</>
							)}

							<label className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddFieldDescription}</span>
								<input
									className={styles.input}
									value={mcpDescription}
									onChange={(event) => setMcpDescription(event.target.value)}
									placeholder={t.mAddDescriptionPlaceholder}
									aria-label={t.mAddFieldDescription}
									disabled={locked}
								/>
							</label>

							<AdvancedSettings
								id={`${titleId}-mcp-advanced`}
								open={mcpAdvancedOpen}
								onOpenChange={setMcpAdvancedOpen}
								exposure={mcpExposure}
								onExposureChange={setMcpExposure}
								timeout={mcpTimeout}
								onTimeoutChange={(value) => {
									setMcpTimeout(value);
									setMcpTimeoutInvalid(false);
									setError(null);
								}}
								protocol={mcpProtocol}
								onProtocolChange={setMcpProtocol}
								invalid={mcpTimeoutInvalid}
								disabled={locked}
								t={t}
							/>
							{mcpTimeoutInvalid ? (
								<p className={styles.inlineError} role="alert">
									{t.mMcpTimeoutInvalid}
								</p>
							) : null}
						</div>
					) : null}

					{kind === "package" ? (
						<div className={styles.formStack}>
							<div className={styles.formIntro}>
								<span className={styles.fieldHint}>{t.mAddPackageHint}</span>
								<a
									className={styles.inlineLink}
									href="https://pi.dev/packages"
									target="_blank"
									rel="noreferrer"
								>
									{t.mAddPackageCatalog}
									<IconExternalLink12 size={12} />
								</a>
							</div>
							<label className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddPackageSourceLabel}</span>
								<input
									className={`${styles.input} ${styles.mono}`}
									value={pkgSource}
									onChange={(event) => setPkgSource(event.target.value)}
									placeholder={t.mAddPackageSourcePlaceholder}
									aria-label={t.mAddPackageSourceLabel}
									disabled={locked}
								/>
							</label>
							<div className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddFieldScope}</span>
								<Segmented
									value={pkgScope}
									options={scopeOptions}
									onChange={setPkgScope}
									ariaLabel={t.mAddFieldScope}
									disabled={locked}
								/>
							</div>
						</div>
					) : null}

					{kind === "skill" ? (
						<div className={styles.formStack}>
							<div className={styles.row2}>
								<label className={styles.field}>
									<span className={styles.fieldLabel}>{t.mAddSkillNameLabel}</span>
									<input
										className={`${styles.input} ${styles.mono}`}
										value={skillName}
										onChange={(event) => setSkillName(event.target.value)}
										placeholder={t.mAddSkillNamePlaceholder}
										aria-label={t.mAddSkillNameLabel}
										disabled={locked}
									/>
								</label>
								<div className={styles.field}>
									<span className={styles.fieldLabel}>{t.mAddFieldScope}</span>
									<Segmented
										value={skillScope}
										options={scopeOptions}
										onChange={setSkillScope}
										ariaLabel={t.mAddFieldScope}
										disabled={locked}
									/>
								</div>
							</div>
							<label className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddSkillDescLabel}</span>
								<input
									className={styles.input}
									value={skillDescription}
									onChange={(event) => setSkillDescription(event.target.value)}
									placeholder={t.mAddSkillDescPlaceholder}
									aria-label={t.mAddSkillDescLabel}
									disabled={locked}
								/>
							</label>
							<label className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddSkillBodyLabel}</span>
								<textarea
									className={`${styles.textarea} ${styles.mono}`}
									rows={9}
									value={skillBody}
									onChange={(event) => setSkillBody(event.target.value)}
									placeholder={t.mAddSkillBodyPlaceholder}
									aria-label={t.mAddSkillBodyLabel}
									disabled={locked}
								/>
							</label>
						</div>
					) : null}

					{kind === "template" ? (
						<div className={styles.formStack}>
							<div className={styles.row2}>
								<label className={styles.field}>
									<span className={styles.fieldLabel}>{t.mAddTemplateNameLabel}</span>
									<div className={styles.inputPrefix}>
										<span className={styles.prefix}>/</span>
										<input
											className={styles.prefixField}
											value={templateName}
											onChange={(event) => setTemplateName(event.target.value)}
											placeholder={t.mAddTemplateNamePlaceholder}
											aria-label={t.mAddTemplateNameLabel}
											disabled={locked}
										/>
									</div>
								</label>
								<div className={styles.field}>
									<span className={styles.fieldLabel}>{t.mAddFieldScope}</span>
									<Segmented
										value={templateScope}
										options={scopeOptions}
										onChange={setTemplateScope}
										ariaLabel={t.mAddFieldScope}
										disabled={locked}
									/>
								</div>
							</div>
							<label className={styles.field}>
								<span className={styles.fieldLabel}>{t.mAddTemplateBodyLabel}</span>
								<textarea
									className={`${styles.textarea} ${styles.mono}`}
									rows={10}
									value={templateContent}
									onChange={(event) => setTemplateContent(event.target.value)}
									placeholder={t.mAddTemplateBodyPlaceholder}
									aria-label={t.mAddTemplateBodyLabel}
									disabled={locked}
								/>
							</label>
						</div>
					) : null}
				</div>

				<div className={styles.modalFooter}>
					<div className={styles.modalFooterRight}>
						<button type="button" className="btn-outline" disabled={locked} onClick={onClose}>
							{t.mCancel}
						</button>
						<button
							type="button"
							className="btn-primary-white"
							disabled={locked}
							aria-busy={busy || undefined}
							onClick={() => void submit()}
						>
							{busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
							{busy ? busyLabel : submitLabel}
						</button>
					</div>
				</div>
			</div>
		</div>,
		document.body,
	);
}
