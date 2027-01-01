"use client";

import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { clientFetch } from "@/lib/client-fetch";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import {
	IconAlertCircle14,
	IconChevronDown14,
	IconCloseOutline14,
	IconGlobeOutline14,
	IconPlusOutline16,
	IconRefreshOutline14,
	IconTerminalOutline16,
	IconTrashOutline16,
	IconWarningOutline16,
} from "@/components/icons";
import { ScopeWorkspaceFilterBar } from "@/components/settings/SharedControls";
import { useDialog } from "@/hooks/useDialog";
import { useMarketplaceT, type MarketplaceDict } from "@/i18n-marketplace";
import type {
	McpExposure,
	McpListPayload,
	McpOAuthStartResult,
	McpOAuthStatusResult,
	McpProtocol,
	McpScope,
	McpServerView,
	McpTestResult,
	McpTransportKind,
	McpUpsertInput,
} from "@/lib/contracts/marketplace-settings";
import styles from "./Marketplace.module.css";
const OAUTH_POLL_INTERVAL_MS = 1_500;

export interface McpServersPanelProps {
	cwd: string;
	workspaceOptions?: { value: string; label: string }[];
	onCwdChange?: (cwd: string) => void;
	/** 顶部搜索框传入的实时关键词 */
	query?: string;
	reloadSeq?: number;
	onAdd?: () => void;
}

interface KeyValueRow {
	id: number;
	key: string;
	value: string;
	existing: boolean;
	cleared: boolean;
}

let rowSeq = 0;
function nextRowId(): number {
	rowSeq += 1;
	return rowSeq;
}

function createRow(key = "", value = "", existing = false): KeyValueRow {
	return { id: nextRowId(), key, value, existing, cleared: false };
}

function buildExistingRows(keys: string[], refs: Record<string, string>): KeyValueRow[] {
	return keys.map((key) => createRow(key, refs?.[key] ?? "", true));
}

function keyOf(server: { scope: McpScope; name: string }): string {
	return `${server.scope}:${server.name}`;
}

function commandPreview(server: McpServerView): string {
	if (server.transport === "http") return server.url ?? "";
	return [server.command, ...(server.args ?? [])].filter(Boolean).join(" ");
}

function IconMcpPlug16({ size = 16 }: { size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M12 22v-5" />
			<path d="M9 8V2" />
			<path d="M15 8V2" />
			<path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
		</svg>
	);
}

function TestResultBadge({ result, t }: { result: McpTestResult; t: MarketplaceDict }) {
	if (result.status === "connected") {
		return (
			<span className={`${styles.badge} ${styles.badgeSuccess}`} title={result.error || undefined}>
				{t.mMcpTestConnected.replace("{count}", String(result.tools.length))}
			</span>
		);
	}
	if (result.status === "auth_required") {
		return (
			<span className={`${styles.badge} ${styles.badgeWarn}`} title={result.error || t.mMcpAuthHint}>
				{t.mMcpTestAuthRequired}
			</span>
		);
	}
	return (
		<span className={`${styles.badge} ${styles.badgeDanger}`} title={result.error || t.mMcpTestErrorFallback}>
			{t.mMcpTestError}
		</span>
	);
}

function updateRow(
	setter: Dispatch<SetStateAction<KeyValueRow[]>>,
	id: number,
	patch: Partial<KeyValueRow>,
) {
	setter((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
}

function KeyValueEditor({
	rows,
	setRows,
	addLabel,
	keyPlaceholder,
	valuePlaceholder,
	disabled,
	t,
}: {
	rows: KeyValueRow[];
	setRows: Dispatch<SetStateAction<KeyValueRow[]>>;
	addLabel: string;
	keyPlaceholder: string;
	valuePlaceholder: string;
	disabled?: boolean;
	t: MarketplaceDict;
}) {
	return (
		<div className={styles.keyList}>
			{rows.map((row) => (
				<div key={row.id} className={`${styles.keyRow} ${row.cleared ? styles.keyRowCleared : ""}`}>
					{row.existing ? (
						<span className={`${styles.keyName} ${styles.mono}`} title={row.key}>
							{row.key}
						</span>
					) : (
						<input
							className={`${styles.input} ${styles.mono}`}
							value={row.key}
							placeholder={keyPlaceholder}
							aria-label={keyPlaceholder}
							disabled={disabled || row.cleared}
							onChange={(event) => updateRow(setRows, row.id, { key: event.target.value })}
						/>
					)}
					<input
						className={`${styles.input} ${styles.mono}`}
						value={row.value}
						placeholder={row.existing ? t.mMcpSavedPlaceholder : valuePlaceholder}
						aria-label={row.existing ? row.key : valuePlaceholder}
						disabled={disabled || row.cleared}
						onChange={(event) => updateRow(setRows, row.id, { value: event.target.value })}
					/>
					{row.existing ? (
						<button
							type="button"
							className={`${styles.rowActionBtn} ${row.cleared ? styles.rowActionRestore : styles.rowActionClear}`}
							aria-label={(row.cleared ? t.mMcpRestoreKeyAria : t.mMcpClearKeyAria).replace("{key}", row.key)}
							disabled={disabled}
							onClick={() => updateRow(setRows, row.id, { cleared: !row.cleared })}
						>
							{row.cleared ? t.mMcpRestoreKey : t.mMcpClearKey}
						</button>
					) : (
						<button
							type="button"
							className={`${styles.rowActionBtn} ${styles.rowActionClear}`}
							aria-label={t.mMcpRemoveRow}
							title={t.mMcpRemoveRow}
							disabled={disabled}
							onClick={() => setRows((prev) => prev.filter((item) => item.id !== row.id))}
						>
							<IconTrashOutline16 size={13} />
						</button>
					)}
				</div>
			))}
			<div>
				<button
					type="button"
					className={styles.linkBtn}
					disabled={disabled}
					onClick={() => setRows((prev) => [...prev, createRow()])}
				>
					<IconPlusOutline16 size={12} />
					{addLabel}
				</button>
			</div>
		</div>
	);
}

function McpTransportIcon({ transport }: { transport: McpTransportKind }) {
	return (
		<span className={`${styles.iconTile} ${transport === "http" ? styles.toneTeal : styles.toneBlue}`} aria-hidden="true">
			{transport === "http" ? <IconGlobeOutline14 size={17} /> : <IconTerminalOutline16 size={17} />}
		</span>
	);
}

const EXPOSURE_OPTIONS: {
	value: McpExposure;
	titleKey: "mMcpExposureCodemode" | "mMcpExposureDeferred" | "mMcpExposureDirect" | "mMcpExposureHidden";
}[] = [
	{ value: "codemode", titleKey: "mMcpExposureCodemode" },
	{ value: "deferred", titleKey: "mMcpExposureDeferred" },
	{ value: "direct", titleKey: "mMcpExposureDirect" },
	{ value: "hidden", titleKey: "mMcpExposureHidden" },
];

function exposureTitle(exposure: McpExposure, t: MarketplaceDict): string {
	return t[EXPOSURE_OPTIONS.find((option) => option.value === exposure)?.titleKey ?? "mMcpExposureCodemode"];
}

function exposureDescription(exposure: McpExposure, t: MarketplaceDict): string {
	const key = `${EXPOSURE_OPTIONS.find((option) => option.value === exposure)?.titleKey ?? "mMcpExposureCodemode"}Desc` as keyof MarketplaceDict;
	return t[key];
}

function positiveTimeout(value: string): number | null {
	if (!value.trim()) return null;
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function ExposureOptionGrid({
	value,
	onChange,
	disabled,
	t,
	ariaLabel,
}: {
	value: McpExposure;
	onChange: (value: McpExposure) => void;
	disabled?: boolean;
	t: MarketplaceDict;
	ariaLabel: string;
}) {
	return (
		<div className={styles.exposureGrid} role="radiogroup" aria-label={ariaLabel}>
			{EXPOSURE_OPTIONS.map((option) => {
				const active = value === option.value;
				return (
					<button
						key={option.value}
						type="button"
						role="radio"
						aria-checked={active}
						data-active={active ? "true" : undefined}
						className={styles.exposureOption}
						disabled={disabled}
						onClick={() => onChange(option.value)}
					>
						<span className={styles.exposureOptionTitle}>{t[option.titleKey]}</span>
						<span className={styles.exposureOptionDesc}>{exposureDescription(option.value, t)}</span>
					</button>
				);
			})}
		</div>
	);
}

function ProtocolSegmented({
	value,
	onChange,
	disabled,
	t,
}: {
	value: McpProtocol;
	onChange: (value: McpProtocol) => void;
	disabled?: boolean;
	t: MarketplaceDict;
}) {
	return (
		<div className={`${styles.segmented} ${styles.protocolSegmented}`} role="group" aria-label={t.mMcpProtocolLabel}>
			{([
				{ value: "auto" as const, label: t.mMcpProtocolAuto },
				{ value: "2026-07-28" as const, label: t.mMcpProtocolStateless },
			]).map((option) => (
				<button
					key={option.value}
					type="button"
					className={styles.segBtn}
					data-active={option.value === value ? "true" : undefined}
					aria-pressed={option.value === value}
					disabled={disabled}
					onClick={() => onChange(option.value)}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

function AdvancedSettings({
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
	id,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	exposure: McpExposure;
	onExposureChange: (value: McpExposure) => void;
	timeout: string;
	onTimeoutChange: (value: string) => void;
	protocol: McpProtocol;
	onProtocolChange: (value: McpProtocol) => void;
	invalid: boolean;
	disabled?: boolean;
	t: MarketplaceDict;
	id: string;
}) {
	const bodyId = `${id}-advanced-body`;
	return (
		<section className={styles.advancedDisclosure} data-open={open ? "true" : undefined}>
			<button
				type="button"
				className={styles.advancedToggle}
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => onOpenChange(!open)}
			>
				<span className={styles.advancedToggleText}>
					<strong>{t.mMcpAdvancedSection}</strong>
					<span>{t.mMcpAdvancedSummary}</span>
				</span>
				<IconChevronDown14 className={styles.advancedChevron} size={15} />
			</button>
			{open ? (
				<div id={bodyId} className={styles.advancedBody}>
					<div className={styles.field}>
						<span id={`${id}-exposure-label`} className={styles.fieldLabel}>{t.mMcpExposureLabel}</span>
						<p className={styles.fieldHint}>{t.mMcpExposureHint}</p>
						<div aria-labelledby={`${id}-exposure-label`}>
							<ExposureOptionGrid
								value={exposure}
								onChange={onExposureChange}
								disabled={disabled}
								t={t}
								ariaLabel={t.mMcpExposureLabel}
							/>
						</div>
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
							<ProtocolSegmented value={protocol} onChange={onProtocolChange} disabled={disabled} t={t} />
						</div>
					</div>
				</div>
			) : null}
		</section>
	);
}

interface McpServerDetailModalProps {
	server: McpServerView;
	cwd: string;
	globalConfigPath?: string;
	projectConfigPath?: string;
	testResult?: McpTestResult;
	testing: boolean;
	oauthBusy: boolean;
	projectUntrusted: boolean;
	onTest: () => void;
	onOAuthSignIn: () => void;
	onOAuthSignOut: () => void;
	onClose: () => void;
	onSave: (input: McpUpsertInput) => Promise<void>;
	onDelete: () => Promise<void>;
	onToggleOverride: (enabled: boolean) => Promise<void>;
	onExposureOverride: (exposure: McpExposure | null) => Promise<void>;
}

function McpServerDetailModal({
	server,
	cwd,
	globalConfigPath,
	projectConfigPath,
	testResult,
	testing,
	oauthBusy,
	projectUntrusted,
	onTest,
	onOAuthSignIn,
	onOAuthSignOut,
	onClose,
	onSave,
	onDelete,
	onToggleOverride,
	onExposureOverride,
}: McpServerDetailModalProps) {
	const { t } = useMarketplaceT();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const { confirm, confirmDialog } = useConfirmDialog();

	const [envRows, setEnvRows] = useState<KeyValueRow[]>(() => buildExistingRows(server.envKeys, server.envRefs));
	const [headerRows, setHeaderRows] = useState<KeyValueRow[]>(() => buildExistingRows(server.headerKeys, server.headerRefs));
	const [saving, setSaving] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [overriding, setOverriding] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [description, setDescription] = useState(server.description ?? "");
	const [command, setCommand] = useState(server.command ?? "");
	const [args, setArgs] = useState((server.args ?? []).join("\n"));
	const [serverCwd, setServerCwd] = useState(server.cwd ?? "");
	const [url, setUrl] = useState(server.url ?? "");
	const [exposure, setExposure] = useState<McpExposure>(server.exposure ?? "codemode");
	const [protocol, setProtocol] = useState<McpProtocol>(server.protocol ?? "auto");
	const [timeout, setTimeout] = useState(server.timeout !== undefined ? String(server.timeout) : "");
	const [advancedOpen, setAdvancedOpen] = useState(
		(server.exposure ?? "codemode") !== "codemode" ||
			(server.protocol ?? "auto") !== "auto" ||
			server.timeout !== undefined,
	);
	const [timeoutInvalid, setTimeoutInvalid] = useState(false);

	useDialog({
		open: true,
		onClose: () => {
			if (!saving && !deleting) onClose();
		},
		ref: dialogRef,
	});

	if (typeof document === "undefined") return null;

	const overrideDefined = server.projectOverrideEnabled !== undefined;
	const overrideChecked = server.projectOverrideEnabled ?? server.effectiveEnabled;
	const busy = saving || deleting || overriding || oauthBusy;
	const supportsOAuth = server.transport === "http" && !server.hasAuthHeader && Boolean(server.url);

	const handleOverrideToggle = async (next: boolean) => {
		if (busy) return;
		setError(null);
		setOverriding(true);
		try {
			await onToggleOverride(next);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			setOverriding(false);
		}
	};

	const handleSave = async () => {
		if (busy) return;
		setError(null);
		if (server.transport === "stdio" && !command.trim()) {
			setError(t.mAddCommandRequired);
			return;
		}
		if (server.transport === "http" && !url.trim()) {
			setError(t.mAddUrlRequired);
			return;
		}
		const parsedTimeout = positiveTimeout(timeout);
		if (timeout.trim() && parsedTimeout === null) {
			setTimeoutInvalid(true);
			return;
		}
		setTimeoutInvalid(false);
		const env: Record<string, string> = {};
		const clearEnvKeys: string[] = [];
		for (const row of envRows) {
			if (row.existing) {
				if (row.cleared) clearEnvKeys.push(row.key);
				else env[row.key] = row.value;
			} else {
				const name = row.key.trim();
				if (name) env[name] = row.value;
			}
		}
		const headers: Record<string, string> = {};
		const clearHeaderKeys: string[] = [];
		for (const row of headerRows) {
			if (row.existing) {
				if (row.cleared) clearHeaderKeys.push(row.key);
				else headers[row.key] = row.value;
			} else {
				const name = row.key.trim();
				if (name) headers[name] = row.value;
			}
		}
		const input: McpUpsertInput = {
			name: server.name,
			scope: server.scope,
			transport: server.transport,
			enabled: server.enabled,
			...(description.trim() || server.description !== undefined ? { description: description.trim() } : {}),
			...(server.transport === "stdio"
				? {
						command: command.trim(),
						args: args.split(/\r?\n/).map((value) => value.trim()).filter(Boolean),
						...(serverCwd.trim() || server.cwd !== undefined ? { cwd: serverCwd.trim() } : {}),
						...(Object.keys(env).length || clearEnvKeys.length
							? { env, ...(clearEnvKeys.length ? { clearEnvKeys } : {}) }
							: {}),
					}
				: {
						url: url.trim(),
						...(Object.keys(headers).length || clearHeaderKeys.length
							? { headers, ...(clearHeaderKeys.length ? { clearHeaderKeys } : {}) }
							: {}),
					}),
		...(exposure !== "codemode" || server.exposure !== undefined ? { exposure } : {}),
		...(protocol !== "auto" || server.protocol !== undefined ? { protocol } : {}),
		...(parsedTimeout !== null || server.timeout !== undefined ? { timeout: parsedTimeout } : {}),
		};
		setSaving(true);
		try {
			await onSave(input);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			setSaving(false);
		}
	};

	const handleExposureOverride = async (next: McpExposure | null) => {
		if (busy) return;
		setError(null);
		setOverriding(true);
		try {
			await onExposureOverride(next);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
		} finally {
			setOverriding(false);
		}
	};

	const handleDelete = async () => {
		if (busy) return;
		const confirmed = await confirm({
			title: t.mDelete,
			message: t.mMcpRemoveConfirm.replace("{name}", server.name),
			confirmLabel: t.mDelete,
			danger: true,
		});
		if (!confirmed) return;
		setError(null);
		setDeleting(true);
		try {
			await onDelete();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			setDeleting(false);
		}
	};

	return (
		<>
			{createPortal(
				<div
					className="modal-mask fixed inset-0 z-[10000] flex items-center justify-center p-4 animate-in fade-in duration-150"
					onClick={() => {
						if (!saving && !deleting) onClose();
					}}
				>
					<div
						ref={dialogRef}
						className={`glass-modal ${styles.palette} ${styles.detailDialog}`}
						style={{ boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
						onClick={(event) => event.stopPropagation()}
						role="dialog"
						aria-modal="true"
						aria-labelledby={titleId}
					>
						<div className={styles.modalHeader}>
							<div className={styles.detailTitleWrap}>
								<McpTransportIcon transport={server.transport} />
								<div className={styles.detailTitleText}>
									<h2 id={titleId} className={styles.modalTitle} title={server.name}>
										{server.name}
									</h2>
									<div className={styles.detailBadges}>
										<span className={`${styles.badge} ${styles.badgeMono}`}>
											{server.transport === "http" ? t.mMcpTransportHttp : t.mMcpTransportStdio}
										</span>
										<span className={`${styles.badge} ${server.scope === "user" ? styles.badgeUser : styles.badgeProject}`}>
											{server.scope === "user" ? t.mScopeUserShort : t.mScopeProjectShort}
										</span>
										{overrideDefined ? (
											<span className={`${styles.badge} ${styles.badgeAccent}`}>{t.mMcpProjectOverrideBadge}</span>
										) : null}
									</div>
								</div>
							</div>
							<button
								type="button"
								className="icon-btn"
								style={{ width: 28, height: 28 }}
								aria-label={t.mClose}
								disabled={saving || deleting}
								onClick={onClose}
							>
								<IconCloseOutline14 size={15} />
							</button>
						</div>

						<div className={styles.modalBody}>
							{projectUntrusted ? (
								<div role="note" className={styles.inlineWarn}>
									{t.mMcpProjectUntrustedHint}
								</div>
							) : null}
							{server.invalidError ? (
								<div role="alert" className={styles.inlineError}>
									<strong>{t.mMcpInvalidTitle}：</strong>
									{server.invalidError}
								</div>
							) : null}
							{error ? (
								<div role="alert" className={styles.inlineError}>
									{error}
								</div>
							) : null}

							<section className={styles.detailSection}>
								<h3 className={styles.sectionTitle}>{t.mMcpConfigSection}</h3>
								<div className={styles.detailEditForm}>
									<label className={styles.field}>
										<span className={styles.fieldLabel}>{t.mMcpDescriptionLabel}</span>
										<input
											className={styles.input}
											value={description}
											aria-label={t.mMcpDescriptionLabel}
											disabled={saving || deleting}
											onChange={(event) => setDescription(event.target.value)}
										/>
									</label>
									{server.transport === "stdio" ? (
										<>
											<label className={styles.field}>
												<span className={styles.fieldLabel}>{t.mMcpCommandLabel}</span>
												<input
													className={`${styles.input} ${styles.mono}`}
													value={command}
													aria-label={t.mMcpCommandLabel}
													disabled={saving || deleting}
													onChange={(event) => setCommand(event.target.value)}
												/>
											</label>
											<label className={styles.field}>
												<span className={styles.fieldLabel}>{t.mMcpArgsLabel}</span>
												<textarea
													className={`${styles.textarea} ${styles.mono}`}
													rows={3}
													value={args}
													aria-label={t.mMcpArgsLabel}
													disabled={saving || deleting}
													onChange={(event) => setArgs(event.target.value)}
												/>
											</label>
											<label className={styles.field}>
												<span className={styles.fieldLabel}>{t.mMcpCwdLabel}</span>
												<input
													className={`${styles.input} ${styles.mono}`}
													value={serverCwd}
													aria-label={t.mMcpCwdLabel}
													disabled={saving || deleting}
													onChange={(event) => setServerCwd(event.target.value)}
												/>
											</label>
										</>
									) : (
										<label className={styles.field}>
											<span className={styles.fieldLabel}>{t.mMcpUrlLabel}</span>
											<input
												className={`${styles.input} ${styles.mono}`}
												value={url}
												aria-label={t.mMcpUrlLabel}
												disabled={saving || deleting}
												onChange={(event) => setUrl(event.target.value)}
											/>
										</label>
									)}
								</div>
								{globalConfigPath || projectConfigPath ? (
									<div className={styles.configPathMeta}>
										<span className={styles.kvLabel}>{t.mMcpConfigPaths}</span>
										{globalConfigPath ? (
											<div><span>{t.mMcpGlobalConfig}：</span><code>{globalConfigPath}</code></div>
										) : null}
										{projectConfigPath ? (
											<div><span>{t.mMcpProjectConfig}：</span><code>{projectConfigPath}</code></div>
										) : null}
									</div>
								) : null}
								<AdvancedSettings
									id={titleId}
									open={advancedOpen}
									onOpenChange={setAdvancedOpen}
									exposure={exposure}
									onExposureChange={setExposure}
									timeout={timeout}
									onTimeoutChange={(value) => { setTimeout(value); setTimeoutInvalid(false); setError(null); }}
									protocol={protocol}
									onProtocolChange={setProtocol}
									invalid={timeoutInvalid}
									disabled={saving || deleting}
									t={t}
								/>
								{timeoutInvalid ? <p className={styles.inlineError} role="alert">{t.mMcpTimeoutInvalid}</p> : null}
							</section>

							{supportsOAuth ? (
								<section className={styles.detailSection}>
									<div className={styles.oauthBox}>
										<span className={styles.oauthStatusText}>
											{server.oauthAuthorized ? t.mMcpOAuthAuthorized : t.mMcpOAuthNotAuthorized}
										</span>
										<div className={styles.detailTestControls}>
											{server.oauthAuthorized ? (
												<button
													type="button"
													className={styles.testBtn}
													disabled={busy}
													onClick={onOAuthSignOut}
												>
													{t.mMcpOAuthSignOut}
												</button>
											) : null}
											<button
												type="button"
												className={styles.outlineBtn}
												disabled={busy}
												onClick={onOAuthSignIn}
											>
												{oauthBusy ? <span className={styles.spinner} aria-hidden="true" /> : null}
												{t.mMcpOAuthSignIn}
											</button>
										</div>
									</div>
								</section>
							) : null}

							<section className={styles.detailSection}>
								<div className={styles.detailSectionHead}>
									<h3 className={styles.sectionTitle}>{t.mMcpToolsSection}</h3>
									<div className={styles.detailTestControls}>
										{testResult ? <TestResultBadge result={testResult} t={t} /> : null}
										<button
											type="button"
											className={styles.testBtn}
											disabled={testing || saving || deleting || projectUntrusted}
											title={projectUntrusted ? t.mMcpProjectUntrustedHint : undefined}
											aria-busy={testing || undefined}
											onClick={onTest}
										>
											{testing ? <span className={styles.spinner} aria-hidden="true" /> : null}
											{testing ? t.mMcpTesting : t.mMcpTest}
										</button>
									</div>
								</div>
								{!testResult ? <p className={styles.mutedText}>{t.mMcpToolsEmpty}</p> : null}
								{testResult?.status === "error" ? (
									<p className={styles.inlineError}>{testResult.error || t.mMcpTestErrorFallback}</p>
								) : null}
								{testResult?.status === "auth_required" ? (
									<p className={styles.inlineWarn}>{testResult.error || t.mMcpAuthHint}</p>
								) : null}
								{testResult?.status === "connected" ? (
									testResult.tools.length > 0 ? (
										<div className={styles.toolList}>
											{testResult.tools.map((tool) => (
												<div key={tool.name} className={styles.toolItem}>
													<span className={styles.toolName}>{tool.name}</span>
													{tool.description ? <span className={styles.toolDesc}>{tool.description}</span> : null}
												</div>
											))}
										</div>
									) : (
										<p className={styles.mutedText}>{t.mMcpNoTools}</p>
									)
								) : null}
							</section>

							{server.scope === "user" && cwd ? (
								<section className={styles.detailSection}>
									<div className={styles.switchRow}>
										<div className={styles.switchText}>
											<h3 className={styles.sectionTitle}>{t.mMcpProjectOverrideLabel}</h3>
											<p className={styles.fieldHint}>{t.mMcpProjectOverrideDesc}</p>
											<span className={styles.overrideState}>
												{!overrideDefined
													? t.mMcpProjectOverrideFollowGlobal
													: overrideChecked
														? t.mMcpProjectOverrideOn
														: t.mMcpProjectOverrideOff}
											</span>
										</div>
										<button
											type="button"
											className="liq-sw flex-none"
											role="switch"
											aria-checked={overrideChecked}
											aria-label={t.mMcpProjectOverrideToggleAria.replace("{name}", server.name)}
											disabled={busy}
											data-on={overrideChecked ? "true" : undefined}
											onClick={() => void handleOverrideToggle(!overrideChecked)}
										>
											<span className="liq-thumb" />
										</button>
									</div>
									<div className={styles.projectExposureRow}>
										<label className={styles.fieldLabel} htmlFor={`${titleId}-project-exposure`}>
											{t.mMcpProjectOverrideExposureLabel}
										</label>
										<select
											id={`${titleId}-project-exposure`}
											className={`${styles.input} ${styles.projectExposureSelect}`}
											value={server.projectOverrideExposure ?? ""}
											disabled={busy}
											onChange={(event) => {
												const value = event.target.value;
												void handleExposureOverride(value ? value as McpExposure : null);
											}}
										>
											<option value="">{t.mMcpExposureFollowGlobal.replace("{mode}", exposureTitle(server.exposure ?? "codemode", t))}</option>
											{EXPOSURE_OPTIONS.map((option) => (
												<option key={option.value} value={option.value}>{t[option.titleKey]}</option>
											))}
										</select>
										<p className={styles.fieldHint}>
											{exposureDescription(server.projectOverrideExposure ?? server.exposure ?? "codemode", t)}
										</p>
									</div>
								</section>
							) : null}

							{server.transport === "stdio" ? (
								<section className={styles.detailSection}>
									<div className={styles.detailSectionHead}>
										<h3 className={styles.sectionTitle}>{t.mMcpEnvSection}</h3>
									</div>
									{envRows.length === 0 ? <p className={styles.mutedText}>{t.mMcpNoEnv}</p> : null}
									<KeyValueEditor
										rows={envRows}
										setRows={setEnvRows}
										addLabel={t.mMcpAddEnv}
										keyPlaceholder={t.mMcpKeyPlaceholder}
										valuePlaceholder={t.mMcpValuePlaceholder}
										disabled={saving || deleting}
										t={t}
									/>
								</section>
							) : (
								<section className={styles.detailSection}>
									<div className={styles.detailSectionHead}>
										<h3 className={styles.sectionTitle}>{t.mMcpHeadersSection}</h3>
									</div>
									{headerRows.length === 0 ? <p className={styles.mutedText}>{t.mMcpNoHeaders}</p> : null}
									<KeyValueEditor
										rows={headerRows}
										setRows={setHeaderRows}
										addLabel={t.mMcpAddHeader}
										keyPlaceholder={t.mMcpHeaderKeyPlaceholder}
										valuePlaceholder={t.mMcpValuePlaceholder}
										disabled={saving || deleting}
										t={t}
									/>
								</section>
							)}
						</div>

						<div className={styles.modalFooter}>
							<button
								type="button"
								className={styles.dangerTextBtn}
								disabled={busy}
								onClick={() => void handleDelete()}
							>
								{deleting ? <span className={styles.spinner} aria-hidden="true" /> : <IconTrashOutline16 size={14} />}
								{t.mMcpDelete}
							</button>
							<div className={styles.modalFooterRight}>
								<button
									type="button"
									className="btn-outline"
									disabled={saving || deleting}
									onClick={onClose}
								>
									{t.mClose}
								</button>
								<button
									type="button"
									className="btn-primary-white"
									disabled={busy}
									onClick={() => void handleSave()}
								>
									{saving ? <span className={styles.spinner} aria-hidden="true" /> : null}
									{saving ? t.mMcpSaving : t.mMcpSaveServer}
								</button>
							</div>
						</div>
					</div>
				</div>,
				document.body,
			)}
			{confirmDialog}
		</>
	);
}

export function McpServersPanel({
	cwd,
	workspaceOptions,
	onCwdChange,
	query = "",
	reloadSeq = 0,
	onAdd,
}: McpServersPanelProps) {
	const { t } = useMarketplaceT();
	const [servers, setServers] = useState<McpServerView[]>([]);
	const [payload, setPayload] = useState<McpListPayload | null>(null);
	const [builtinEnabled, setBuiltinEnabled] = useState(true);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [scopeFilter, setScopeFilter] = useState<"all" | McpScope>("all");
	const [toggleBusyKey, setToggleBusyKey] = useState<string | null>(null);
	const [testingKeys, setTestingKeys] = useState<Record<string, boolean>>({});
	const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});
	const [detailKey, setDetailKey] = useState<string | null>(null);
	const [enablingBuiltin, setEnablingBuiltin] = useState(false);
	const [oauthWaitingName, setOauthWaitingName] = useState<string | null>(null);

	const workspaceSeqRef = useRef(0);
	const loadSeqRef = useRef(0);
	const oauthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const stopOAuthPolling = useCallback(() => {
		if (oauthTimerRef.current) {
			clearTimeout(oauthTimerRef.current);
			oauthTimerRef.current = null;
		}
		setOauthWaitingName(null);
	}, []);

	const load = useCallback(async () => {
		const workspaceSeq = workspaceSeqRef.current;
		const loadSeq = ++loadSeqRef.current;
		try {
			const response = await clientFetch(`/api/mcp${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`);
			// 服务端偶尔会返回 HTML 错误页：解析失败时回落到通用文案，别把 JSON 解析异常抛给用户。
			const result = await response.json().catch(() => null);
			if (workspaceSeq !== workspaceSeqRef.current || loadSeq !== loadSeqRef.current) return;
			if (result?.success && result.data && Array.isArray(result.data.servers)) {
				const next = result.data as McpListPayload;
				setPayload(next);
				setServers(next.servers);
				setBuiltinEnabled(next.builtinMcpEnabled !== false);
				setError(null);
			} else {
				setError(result?.error || t.mReadError);
			}
		} catch (failure) {
			if (workspaceSeq === workspaceSeqRef.current && loadSeq === loadSeqRef.current) {
				setError(failure instanceof Error ? failure.message : t.mReadError);
			}
		} finally {
			if (workspaceSeq === workspaceSeqRef.current && loadSeq === loadSeqRef.current) {
				setLoading(false);
			}
		}
	}, [cwd, t.mReadError]);

	useEffect(() => {
		workspaceSeqRef.current += 1;
		stopOAuthPolling();
		setServers([]);
		setPayload(null);
		setBuiltinEnabled(true);
		setError(null);
		setNotice(null);
		setScopeFilter("all");
		setTestingKeys({});
		setTestResults({});
		setDetailKey(null);
		setToggleBusyKey(null);
		setEnablingBuiltin(false);
		setLoading(true);
		return () => {
			workspaceSeqRef.current += 1;
			loadSeqRef.current += 1;
			if (oauthTimerRef.current) {
				clearTimeout(oauthTimerRef.current);
				oauthTimerRef.current = null;
			}
		};
	}, [cwd, stopOAuthPolling]);

	useEffect(() => {
		void load();
	}, [load, reloadSeq]);

	const postMcp = useCallback(
		async (body: Record<string, unknown>): Promise<unknown> => {
			const response = await clientFetch("/api/mcp", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const result = await response.json().catch(() => null);
			if (!result?.success) throw new Error(result?.error || t.mErrorGeneric);
			return result.data;
		},
		[t.mErrorGeneric],
	);

	const runTestByRef = useCallback(
		async (name: string, scope: McpScope) => {
			const key = `${scope}:${name}`;
			const workspaceSeq = workspaceSeqRef.current;
			setTestingKeys((prev) => ({ ...prev, [key]: true }));
			try {
				const data = (await postMcp({ action: "test", name, scope, cwd })) as McpTestResult;
				if (workspaceSeq !== workspaceSeqRef.current) return;
				if (!data || typeof data.status !== "string") throw new Error(t.mMcpTestErrorFallback);
				setTestResults((prev) => ({ ...prev, [key]: { ...data, tools: Array.isArray(data.tools) ? data.tools : [] } }));
			} catch (failure) {
				if (workspaceSeq !== workspaceSeqRef.current) return;
				setTestResults((prev) => ({
					...prev,
					[key]: {
						name,
						status: "error",
						latencyMs: 0,
						tools: [],
						error: failure instanceof Error ? failure.message : t.mMcpTestErrorFallback,
					},
				}));
			} finally {
				if (workspaceSeq === workspaceSeqRef.current) {
					setTestingKeys((prev) => {
						const next = { ...prev };
						delete next[key];
						return next;
					});
				}
			}
		},
		[cwd, postMcp, t.mMcpTestErrorFallback],
	);

	const startOAuthForServer = useCallback(
		async (name: string, scope: McpScope) => {
			stopOAuthPolling();
			setError(null);
			setNotice(null);
			const workspaceSeq = workspaceSeqRef.current;
			const start = (await postMcp({ action: "oauthStart", name, scope, cwd })) as McpOAuthStartResult;
			if (workspaceSeq !== workspaceSeqRef.current) return;
			if (start.status === "authorized") {
				setNotice(t.mMcpOAuthSuccess);
				await load();
				await runTestByRef(name, scope);
				return;
			}
			if (start.authorizationUrl) {
				window.open(start.authorizationUrl, "_blank", "noopener,noreferrer");
			}
			if (!start.loginId) return;
			const loginId = start.loginId;
			setOauthWaitingName(name);
			const poll = async () => {
				if (workspaceSeq !== workspaceSeqRef.current) return;
				try {
					const status = (await postMcp({ action: "oauthStatus", loginId, cwd })) as McpOAuthStatusResult;
					if (workspaceSeq !== workspaceSeqRef.current) return;
					if (status.status === "authorized") {
						stopOAuthPolling();
						setNotice(t.mMcpOAuthSuccess);
						await load();
						await runTestByRef(name, scope);
						return;
					}
					if (status.status === "error") {
						stopOAuthPolling();
						setError(status.error || t.mErrorGeneric);
						return;
					}
					oauthTimerRef.current = setTimeout(() => void poll(), OAUTH_POLL_INTERVAL_MS);
				} catch (failure) {
					stopOAuthPolling();
					setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
				}
			};
			oauthTimerRef.current = setTimeout(() => void poll(), OAUTH_POLL_INTERVAL_MS);
		},
		[cwd, load, postMcp, runTestByRef, stopOAuthPolling, t.mErrorGeneric, t.mMcpOAuthSuccess],
	);

	const handleLogoutOAuth = async (server: McpServerView) => {
		setError(null);
		await postMcp({ action: "oauthLogout", name: server.name, scope: server.scope, cwd });
		await load();
	};

	const handleEnableBuiltin = async () => {
		if (enablingBuiltin) return;
		const workspaceSeq = workspaceSeqRef.current;
		setEnablingBuiltin(true);
		setError(null);
		try {
			await postMcp({ action: "enableBuiltin", cwd });
			if (workspaceSeq !== workspaceSeqRef.current) return;
			setNotice(t.mMcpBuiltinEnabledToast);
			await load();
		} catch (failure) {
			if (workspaceSeq === workspaceSeqRef.current) {
				setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			}
		} finally {
			if (workspaceSeq === workspaceSeqRef.current) setEnablingBuiltin(false);
		}
	};

	const handleToggle = async (server: McpServerView, nextEnabled: boolean) => {
		const key = keyOf(server);
		if (toggleBusyKey) return;
		const workspaceSeq = workspaceSeqRef.current;
		setToggleBusyKey(key);
		setError(null);
		try {
			const useOverride = server.scope === "user" && server.projectOverrideEnabled !== undefined;
			await postMcp({
				action: "toggle",
				name: server.name,
				scope: server.scope,
				enabled: nextEnabled,
				cwd,
				...(useOverride ? { projectOverride: true } : {}),
			});
			if (workspaceSeq !== workspaceSeqRef.current) return;
			await load();
		} catch (failure) {
			if (workspaceSeq === workspaceSeqRef.current) {
				setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			}
		} finally {
			if (workspaceSeq === workspaceSeqRef.current) setToggleBusyKey(null);
		}
	};

	const handleTest = async (server: McpServerView) => {
		const key = keyOf(server);
		if (testingKeys[key]) return;
		await runTestByRef(server.name, server.scope);
	};

	const handleSaveServer = async (input: McpUpsertInput) => {
		await postMcp({ action: "upsert", server: input, cwd });
		setDetailKey(null);
		setNotice(t.mMcpSaveSuccess);
		await load();
	};

	const handleDeleteServer = async (server: McpServerView) => {
		await postMcp({ action: "remove", name: server.name, scope: server.scope, cwd });
		setDetailKey((current) => (current === keyOf(server) ? null : current));
		setNotice(t.mMcpRemoved);
		await load();
	};

	const handleToggleOverride = async (server: McpServerView, enabled: boolean) => {
		await postMcp({
			action: "toggle",
			name: server.name,
			scope: "user",
			enabled,
			projectOverride: true,
			cwd,
		});
		await load();
	};

	const handleExposureOverride = async (server: McpServerView, nextExposure: McpExposure | null) => {
		await postMcp({ action: "override", name: server.name, scope: "user", cwd, exposure: nextExposure });
		await load();
	};

	const counts = useMemo(() => {
		let user = 0;
		let project = 0;
		for (const server of servers) {
			if (server.scope === "user") user += 1;
			else project += 1;
		}
		return { all: servers.length, user, project };
	}, [servers]);

	const deferredQuery = useDeferredValue(query);
	const normalizedQuery = deferredQuery.trim().toLowerCase();
	const filteredServers = useMemo(
		() =>
			servers.filter((server) => {
				if (scopeFilter !== "all" && server.scope !== scopeFilter) return false;
				if (!normalizedQuery) return true;
				const haystack = `${server.name} ${server.description ?? ""} ${server.command ?? ""} ${(server.args ?? []).join(" ")} ${server.url ?? ""} ${server.transport}`.toLowerCase();
				return haystack.includes(normalizedQuery);
			}),
		[servers, scopeFilter, normalizedQuery],
	);

	const detailServer = detailKey ? servers.find((server) => keyOf(server) === detailKey) ?? null : null;
	const projectTrusted = payload?.projectTrusted !== false;

	return (
		<div className={`${styles.palette} ${styles.mcpPanel}`} data-testid="mcp-servers-panel">
			{!loading && !builtinEnabled ? (
				<div className={styles.bannerWarn} role="status" data-testid="mcp-builtin-banner">
					<span className={styles.bannerIcon} aria-hidden="true">
						<IconWarningOutline16 size={16} />
					</span>
					<div className={styles.bannerText}>
						<div className={styles.bannerTitle}>{t.mMcpBuiltinDisabledTitle}</div>
						<div className={styles.bannerDesc}>{t.mMcpBuiltinDisabledDesc}</div>
					</div>
					<button
						type="button"
						className={styles.primaryBtn}
						disabled={enablingBuiltin}
						aria-busy={enablingBuiltin || undefined}
						onClick={() => void handleEnableBuiltin()}
					>
						{enablingBuiltin ? <span className={styles.spinner} aria-hidden="true" /> : null}
						{enablingBuiltin ? t.mMcpEnablingBuiltin : t.mMcpEnableBuiltin}
					</button>
				</div>
			) : null}

			{oauthWaitingName ? (
				<div className={styles.pendingBanner} role="status">
					<span className={styles.spinner} aria-hidden="true" />
					<span className={styles.errorBannerText}>
						{t.mMcpOAuthPending} ({oauthWaitingName})
					</span>
					<button type="button" className={styles.retryBtn} onClick={stopOAuthPolling}>
						{t.mCancel}
					</button>
				</div>
			) : null}

			{error ? (
				<div role="alert" className={styles.errorBanner}>
					<IconAlertCircle14 size={15} />
					<span className={styles.errorBannerText}>{error}</span>
					<button
						type="button"
						className={styles.retryBtn}
						onClick={() => {
							setError(null);
							setLoading(true);
							void load();
						}}
					>
						{t.mRetry}
					</button>
				</div>
			) : null}

			{notice ? (
				<div role="status" className={styles.successBanner}>
					{notice}
				</div>
			) : null}

			<div className={styles.panelToolbar}>
				<ScopeWorkspaceFilterBar
					tabs={[
						{ id: "all", label: t.mScopeAll, count: counts.all },
						{ id: "user", label: t.mScopeUser, count: counts.user },
						{ id: "project", label: t.mScopeProject, count: counts.project },
					]}
					activeTab={scopeFilter}
					onTabChange={setScopeFilter}
					ariaLabel={t.mMcpScopeFilterAria}
					workspace={{
						visible: scopeFilter === "project",
						cwd,
						label: t.mWorkspaceLabel,
						options: workspaceOptions,
						onChange: onCwdChange,
					}}
				/>
				<div className={styles.panelToolbarActions}>
					<button
						type="button"
						className={styles.outlineBtn}
						disabled={loading}
						aria-label={t.mRefresh}
						title={t.mRefresh}
						onClick={() => void load()}
					>
						<IconRefreshOutline14 size={13} />
						<span>{t.mRefresh}</span>
					</button>
				</div>
			</div>

			{loading && servers.length === 0 ? (
				<div className={styles.cardGrid} aria-busy="true" aria-label={t.mLoading}>
					{[0, 1, 2].map((index) => (
						<div key={index} className={styles.skeletonCard} />
					))}
				</div>
			) : null}

			{!loading && !error && filteredServers.length === 0 ? (
				normalizedQuery ? (
					<div className={styles.noMatch} role="status">{t.mMcpNoMatch}</div>
				) : (
					<div className={styles.empty} data-testid="mcp-empty">
						<span className={`${styles.emptyIcon} ${styles.toneTeal}`} aria-hidden="true">
							<IconMcpPlug16 size={22} />
						</span>
						<div className={styles.emptyTitle}>{t.mMcpEmptyTitle}</div>
						<p className={styles.emptyDesc}>{t.mMcpEmptyDesc}</p>
						{onAdd ? (
							<button type="button" className={styles.primaryBtn} onClick={onAdd}>
								<IconPlusOutline16 size={14} />
								<span>{t.mMcpAdd}</span>
							</button>
						) : null}
					</div>
				)
			) : null}

			{filteredServers.length > 0 ? (
				<section className={styles.mcpSectionBlock}>
					<div className={styles.cardGrid}>
						{filteredServers.map((server) => {
							const key = keyOf(server);
							const result = testResults[key];
							const testing = Boolean(testingKeys[key]);
							const preview = commandPreview(server);
							const scopeLabel = server.scope === "user" ? t.mScopeUserShort : t.mScopeProjectShort;
							const effectiveExposure = server.effectiveExposure ?? server.exposure ?? "codemode";
							const projectUntrusted = server.scope === "project" && !projectTrusted;
							return (
								<article
									key={key}
									className={styles.mcpCard}
									data-disabled={!server.effectiveEnabled ? "true" : undefined}
									data-testid={`mcp-card-${server.scope}-${server.name}`}
									onClick={() => setDetailKey(key)}
								>
									<div className={styles.cardTop}>
										<McpTransportIcon transport={server.transport} />
										<div className={styles.cardMain}>
											<div className={styles.cardTitleRow}>
												<button
													type="button"
													className={styles.cardName}
													title={server.name}
													onClick={(event) => {
														event.stopPropagation();
														setDetailKey(key);
													}}
												>
													{server.name}
												</button>
												<span className={`${styles.badge} ${styles.badgeMono}`}>
													{server.transport === "http" ? t.mMcpTransportHttp : t.mMcpTransportStdio}
												</span>
												<span className={`${styles.badge} ${server.scope === "user" ? styles.badgeUser : styles.badgeProject}`}>
													{scopeLabel}
												</span>
												{projectUntrusted ? (
													<span className={`${styles.badge} ${styles.badgeWarn}`} title={t.mMcpProjectUntrustedHint}>
														{t.mMcpProjectUntrustedBadge}
													</span>
												) : null}
												{effectiveExposure !== "codemode" ? (
													<span className={`${styles.badge} ${styles.badgeMuted}`} title={exposureDescription(effectiveExposure, t)}>
														{effectiveExposure === "direct"
															? t.mMcpExposureBadgeDirect
															: effectiveExposure === "deferred"
																? t.mMcpExposureBadgeDeferred
																: t.mMcpExposureBadgeHidden}
													</span>
												) : null}
												{server.projectOverrideEnabled !== undefined ? (
													<span
														className={`${styles.badge} ${styles.badgeAccent}`}
														title={t.mMcpProjectOverrideDesc}
													>
														{t.mMcpProjectOverrideBadge}
													</span>
												) : null}
											</div>
											{projectUntrusted ? (
												<div role="note" className={styles.inlineWarn}>
													{t.mMcpProjectUntrustedHint}
												</div>
											) : null}
											{server.invalidError ? (
												<div className={styles.cardInvalid} title={server.invalidError}>
													<IconWarningOutline16 size={12} />
													<span>{server.invalidError}</span>
												</div>
											) : null}
											{server.description ? (
												<p className={styles.cardDesc} title={server.description}>
													{server.description}
												</p>
											) : null}
										</div>
										<button
											type="button"
											className="liq-sw flex-none"
											role="switch"
											aria-checked={server.effectiveEnabled}
											aria-label={server.name}
											disabled={toggleBusyKey === key}
											data-on={server.effectiveEnabled ? "true" : undefined}
											onClick={(event) => {
												event.stopPropagation();
												void handleToggle(server, !server.effectiveEnabled);
											}}
										>
											<span className="liq-thumb" />
										</button>
									</div>
									<code className={styles.cardCommand} title={preview}>
										{preview || "—"}
									</code>
									<div className={styles.cardFooter}>
										<div className={styles.cardTestRow}>
											<button
												type="button"
												className={styles.testBtn}
												disabled={testing || projectUntrusted}
												title={projectUntrusted ? t.mMcpProjectUntrustedHint : undefined}
												aria-busy={testing || undefined}
												onClick={(event) => {
													event.stopPropagation();
													void handleTest(server);
												}}
											>
												{testing ? <span className={styles.spinner} aria-hidden="true" /> : null}
												{testing ? t.mMcpTesting : t.mMcpTest}
											</button>
											{result ? <TestResultBadge result={result} t={t} /> : null}
										</div>
										{result?.status === "connected" && result.latencyMs > 0 ? (
											<span className={styles.latency}>
												{t.mMcpTestLatency.replace("{ms}", String(Math.round(result.latencyMs)))}
											</span>
										) : null}
									</div>
								</article>
							);
						})}
					</div>
				</section>
			) : null}

			{detailServer ? (
				<McpServerDetailModal
					key={keyOf(detailServer)}
					server={detailServer}
					cwd={cwd}
					globalConfigPath={payload?.globalConfigPath}
					projectConfigPath={payload?.projectConfigPath}
					testResult={testResults[keyOf(detailServer)]}
					testing={Boolean(testingKeys[keyOf(detailServer)])}
					oauthBusy={oauthWaitingName === detailServer.name}
					projectUntrusted={detailServer.scope === "project" && !projectTrusted}
					onTest={() => void handleTest(detailServer)}
					onOAuthSignIn={() => {
						void startOAuthForServer(detailServer.name, detailServer.scope).catch((failure) =>
							setError(failure instanceof Error ? failure.message : t.mErrorGeneric),
						);
					}}
					onOAuthSignOut={() => {
						void handleLogoutOAuth(detailServer).catch((failure) =>
							setError(failure instanceof Error ? failure.message : t.mErrorGeneric),
						);
					}}
					onClose={() => setDetailKey(null)}
					onSave={handleSaveServer}
					onDelete={() => handleDeleteServer(detailServer)}
					onToggleOverride={(enabled) => handleToggleOverride(detailServer, enabled)}
					onExposureOverride={(nextExposure) => handleExposureOverride(detailServer, nextExposure)}
				/>
			) : null}
		</div>
	);
}
