"use client";

import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { clientFetch } from "@/lib/client-fetch";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import {
	IconAlertCircle14,
	IconCheckOutline14,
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
	McpCatalogCategory,
	McpGhAuthStatus,
	McpListPayload,
	McpOAuthStartResult,
	McpOAuthStatusResult,
	McpScope,
	McpServerView,
	McpTestResult,
	McpUpsertInput,
} from "@/lib/contracts/marketplace-settings";
import { MCP_CATALOG, MCP_CATALOG_BY_ID, MCP_CATALOG_CATEGORIES, type McpCatalogItem } from "@/lib/mcp-catalog";
import { McpBrandIcon } from "./McpBrandIcon";
import styles from "./Marketplace.module.css";

const GH_TOKEN_HEADER_CMD = "!echo Bearer $(gh auth token)";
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

function normalizeServerName(name: string): string {
	return name.toLowerCase().replace(/-/g, "_");
}

function commandPreview(server: McpServerView): string {
	if (server.transport === "http") return server.url ?? "";
	return [server.command, ...(server.args ?? [])].filter(Boolean).join(" ");
}

function categoryLabel(category: "all" | McpCatalogCategory, t: MarketplaceDict): string {
	switch (category) {
		case "dev":
			return t.mCatDev;
		case "cloud":
			return t.mCatCloud;
		case "design":
			return t.mCatDesign;
		case "docs":
			return t.mCatDocs;
		case "web":
			return t.mCatWeb;
		case "productivity":
			return t.mCatProductivity;
		default:
			return t.mCatAll;
	}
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

function IconVerifiedCheck12() {
	return (
		<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
			<circle cx="8" cy="8" r="7" fill="currentColor" fillOpacity="0.18" />
			<circle cx="8" cy="8" r="5.5" fill="currentColor" />
			<path d="m5.5 8.1 1.7 1.7 3.5-3.6" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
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

interface McpServerDetailModalProps {
	server: McpServerView;
	cwd: string;
	globalConfigPath?: string;
	projectConfigPath?: string;
	testResult?: McpTestResult;
	testing: boolean;
	oauthBusy: boolean;
	onTest: () => void;
	onOAuthSignIn: () => void;
	onOAuthSignOut: () => void;
	onClose: () => void;
	onSave: (input: McpUpsertInput) => Promise<void>;
	onDelete: () => Promise<void>;
	onToggleOverride: (enabled: boolean) => Promise<void>;
}

function McpServerDetailModal({
	server,
	cwd,
	globalConfigPath,
	projectConfigPath,
	testResult,
	testing,
	oauthBusy,
	onTest,
	onOAuthSignIn,
	onOAuthSignOut,
	onClose,
	onSave,
	onDelete,
	onToggleOverride,
}: McpServerDetailModalProps) {
	const { t } = useMarketplaceT();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const { confirm, confirmDialog } = useConfirmDialog();
	const catalogItem = MCP_CATALOG_BY_ID.get(server.name);

	const [envRows, setEnvRows] = useState<KeyValueRow[]>(() => buildExistingRows(server.envKeys, server.envRefs));
	const [headerRows, setHeaderRows] = useState<KeyValueRow[]>(() => buildExistingRows(server.headerKeys, server.headerRefs));
	const [saving, setSaving] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [overriding, setOverriding] = useState(false);
	const [error, setError] = useState<string | null>(null);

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
			...(server.description !== undefined ? { description: server.description } : {}),
			...(server.transport === "stdio"
				? {
						command: server.command,
						args: server.args ?? [],
						...(server.cwd ? { cwd: server.cwd } : {}),
						...(Object.keys(env).length || clearEnvKeys.length
							? { env, ...(clearEnvKeys.length ? { clearEnvKeys } : {}) }
							: {}),
					}
				: {
						url: server.url,
						...(Object.keys(headers).length || clearHeaderKeys.length
							? { headers, ...(clearHeaderKeys.length ? { clearHeaderKeys } : {}) }
							: {}),
					}),
			...(server.timeout !== undefined ? { timeout: server.timeout } : {}),
		};
		setSaving(true);
		try {
			await onSave(input);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			setSaving(false);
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
								{catalogItem ? (
									<span
										className={styles.brandTile}
										style={{ background: catalogItem.iconBg, color: catalogItem.iconColor }}
										aria-hidden="true"
									>
										<McpBrandIcon id={catalogItem.id} size={20} />
									</span>
								) : (
									<span
										className={`${styles.iconTile} ${server.transport === "http" ? styles.toneTeal : styles.toneBlue}`}
										aria-hidden="true"
									>
										{server.transport === "http" ? <IconGlobeOutline14 size={17} /> : <IconTerminalOutline16 size={17} />}
									</span>
								)}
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
								<dl className={styles.kvGrid}>
									{server.description ? (
										<>
											<dt className={styles.kvLabel}>{t.mMcpDescriptionLabel}</dt>
											<dd className={styles.kvValue}>{server.description}</dd>
										</>
									) : null}
									{server.transport === "stdio" ? (
										<>
											<dt className={styles.kvLabel}>{t.mMcpCommandLabel}</dt>
											<dd className={`${styles.kvValue} ${styles.mono}`}>{server.command || "—"}</dd>
											<dt className={styles.kvLabel}>{t.mMcpArgsLabel}</dt>
											<dd className={`${styles.kvValue} ${styles.mono}`}>
												{server.args && server.args.length ? server.args.join(" ") : "—"}
											</dd>
											{server.cwd ? (
												<>
													<dt className={styles.kvLabel}>{t.mMcpCwdLabel}</dt>
													<dd className={`${styles.kvValue} ${styles.mono}`}>{server.cwd}</dd>
												</>
											) : null}
										</>
									) : (
										<>
											<dt className={styles.kvLabel}>{t.mMcpUrlLabel}</dt>
											<dd className={`${styles.kvValue} ${styles.mono}`}>{server.url || "—"}</dd>
										</>
									)}
									{globalConfigPath || projectConfigPath ? (
										<>
											<dt className={styles.kvLabel}>{t.mMcpConfigPaths}</dt>
											<dd className={styles.kvValue}>
												{globalConfigPath ? (
													<div>
														<span className={styles.mutedText}>{t.mMcpGlobalConfig}：</span>
														<span className={styles.mono}>{globalConfigPath}</span>
													</div>
												) : null}
												{projectConfigPath ? (
													<div>
														<span className={styles.mutedText}>{t.mMcpProjectConfig}：</span>
														<span className={styles.mono}>{projectConfigPath}</span>
													</div>
												) : null}
											</dd>
										</>
									) : null}
								</dl>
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
												className={`${styles.catalogActionBtn} ${styles.catalogActionConnect}`}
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
											disabled={testing || saving || deleting}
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

function GitHubConnectModal({
	item,
	ghAuth,
	onClose,
	onConnect,
}: {
	item: McpCatalogItem;
	ghAuth?: McpGhAuthStatus;
	onClose: () => void;
	onConnect: (authHeader: string) => Promise<void>;
}) {
	const { t } = useMarketplaceT();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const ghAvailable = Boolean(ghAuth?.available);
	const [mode, setMode] = useState<"gh" | "pat">(ghAvailable ? "gh" : "pat");
	const [pat, setPat] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useDialog({ open: true, onClose: () => { if (!submitting) onClose(); }, ref: dialogRef });
	if (typeof document === "undefined") return null;

	const handleSubmit = async () => {
		if (submitting) return;
		setError(null);
		let headerValue = GH_TOKEN_HEADER_CMD;
		if (mode === "pat") {
			const trimmed = pat.trim();
			if (!trimmed) {
				setError(t.mGithubPatPlaceholder);
				return;
			}
			headerValue = /^(?:Bearer|Basic)\s+/i.test(trimmed) || trimmed.startsWith("!") ? trimmed : `Bearer ${trimmed}`;
		}
		setSubmitting(true);
		try {
			await onConnect(headerValue);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			setSubmitting(false);
		}
	};

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[10000] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={() => { if (!submitting) onClose(); }}
		>
			<div
				ref={dialogRef}
				className={`glass-modal ${styles.palette} ${styles.detailDialog}`}
				style={{ maxWidth: 500, boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(event) => event.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				data-testid="mcp-github-modal"
			>
				<div className={styles.modalHeader}>
					<div className={styles.detailTitleWrap}>
						<span className={styles.brandTile} style={{ background: item.iconBg, color: item.iconColor }} aria-hidden="true">
							<McpBrandIcon id={item.id} size={20} />
						</span>
						<div className={styles.detailTitleText}>
							<h2 id={titleId} className={styles.modalTitle}>{t.mGithubConnectTitle}</h2>
							<p className={styles.fieldHint}>{t.mGithubConnectDesc}</p>
						</div>
					</div>
					<button
						type="button"
						className="icon-btn"
						style={{ width: 28, height: 28 }}
						aria-label={t.mClose}
						disabled={submitting}
						onClick={onClose}
					>
						<IconCloseOutline14 size={15} />
					</button>
				</div>
				<div className={styles.modalBody}>
					{error ? <div role="alert" className={styles.inlineError}>{error}</div> : null}
					<div className="flex flex-col gap-3">
						<button
							type="button"
							className={styles.modeOptionCard}
							data-active={mode === "gh" ? "true" : undefined}
							aria-pressed={mode === "gh"}
							disabled={submitting}
							onClick={() => setMode("gh")}
						>
							<span className={styles.modeOptionHead}>
								<span className={styles.modeOptionTitle}>
									{t.mGithubModeGh}
									{ghAuth?.login ? ` · ${ghAuth.login}` : ""}
								</span>
								<span className={`${styles.badge} ${ghAvailable ? styles.badgeSuccess : styles.badgeWarn}`}>
									{t.mGithubModeGhRecommended}
								</span>
							</span>
							<span className={styles.fieldHint}>
								{ghAvailable ? t.mGithubModeGhHint : t.mGithubModeGhMissing}
							</span>
						</button>

						<button
							type="button"
							className={styles.modeOptionCard}
							data-active={mode === "pat" ? "true" : undefined}
							aria-pressed={mode === "pat"}
							disabled={submitting}
							onClick={() => setMode("pat")}
						>
							<span className={styles.modeOptionTitle}>{t.mGithubModePat}</span>
							<span className={styles.fieldHint}>{t.mGithubPatHint}</span>
						</button>

						{mode === "pat" ? (
							<div className="flex flex-col gap-1.5">
								<label className={styles.kvLabel} htmlFor="github-pat-input">Authorization Token</label>
								<input
									id="github-pat-input"
									type="password"
									autoComplete="off"
									className={`${styles.input} ${styles.mono}`}
									value={pat}
									placeholder={t.mGithubPatPlaceholder}
									disabled={submitting}
									onChange={(event) => setPat(event.target.value)}
								/>
							</div>
						) : null}
					</div>
				</div>
				<div className={styles.modalFooter}>
					<span />
					<div className={styles.modalFooterRight}>
						<button type="button" className="btn-outline" disabled={submitting} onClick={onClose}>
							{t.mCancel}
						</button>
						<button type="button" className="btn-primary-white" disabled={submitting} onClick={() => void handleSubmit()}>
							{submitting ? <span className={styles.spinner} aria-hidden="true" /> : null}
							{t.mMcpConnect}
						</button>
					</div>
				</div>
			</div>
		</div>,
		document.body,
	);
}

function KeyConnectModal({
	item,
	onClose,
	onConnect,
}: {
	item: McpCatalogItem;
	onClose: () => void;
	onConnect: (value: string) => Promise<void>;
}) {
	const { t } = useMarketplaceT();
	const titleId = useId();
	const dialogRef = useRef<HTMLDivElement>(null);
	const keyName = item.keyName ?? "API_KEY";
	const [value, setValue] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useDialog({ open: true, onClose: () => { if (!submitting) onClose(); }, ref: dialogRef });
	if (typeof document === "undefined") return null;

	const handleSubmit = async () => {
		if (submitting) return;
		const trimmed = value.trim();
		if (!trimmed) {
			setError(`${keyName}`);
			return;
		}
		setSubmitting(true);
		setError(null);
		try {
			await onConnect(trimmed);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			setSubmitting(false);
		}
	};

	return createPortal(
		<div
			className="modal-mask fixed inset-0 z-[10000] flex items-center justify-center p-4 animate-in fade-in duration-150"
			onClick={() => { if (!submitting) onClose(); }}
		>
			<div
				ref={dialogRef}
				className={`glass-modal ${styles.palette} ${styles.detailDialog}`}
				style={{ maxWidth: 460, boxShadow: "var(--pw-shadow-modal)", color: "var(--dsw-label-primary)" }}
				onClick={(event) => event.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				data-testid="mcp-key-modal"
			>
				<div className={styles.modalHeader}>
					<div className={styles.detailTitleWrap}>
						<span className={styles.brandTile} style={{ background: item.iconBg, color: item.iconColor }} aria-hidden="true">
							<McpBrandIcon id={item.id} size={20} />
						</span>
						<div className={styles.detailTitleText}>
							<h2 id={titleId} className={styles.modalTitle}>
								{t.mMcpKeyConnectTitle.replace("{name}", item.title)}
							</h2>
							<p className={styles.fieldHint}>{t.mMcpKeyOptionalHint.replace("{KEY}", keyName)}</p>
						</div>
					</div>
					<button
						type="button"
						className="icon-btn"
						style={{ width: 28, height: 28 }}
						aria-label={t.mClose}
						disabled={submitting}
						onClick={onClose}
					>
						<IconCloseOutline14 size={15} />
					</button>
				</div>
				<div className={styles.modalBody}>
					{error ? <div role="alert" className={styles.inlineError}>{error}</div> : null}
					<div className="flex flex-col gap-1.5">
						<label className={styles.kvLabel} htmlFor="mcp-key-input">{keyName}</label>
						<input
							id="mcp-key-input"
							type="password"
							autoComplete="off"
							className={`${styles.input} ${styles.mono}`}
							value={value}
							placeholder={`\${${keyName}}`}
							disabled={submitting}
							onChange={(event) => setValue(event.target.value)}
						/>
					</div>
				</div>
				<div className={styles.modalFooter}>
					<span />
					<div className={styles.modalFooterRight}>
						<button type="button" className="btn-outline" disabled={submitting} onClick={onClose}>
							{t.mCancel}
						</button>
						<button type="button" className="btn-primary-white" disabled={submitting} onClick={() => void handleSubmit()}>
							{submitting ? <span className={styles.spinner} aria-hidden="true" /> : null}
							{item.transport === "http" ? t.mMcpConnect : t.mMcpInstall}
						</button>
					</div>
				</div>
			</div>
		</div>,
		document.body,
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
	const { t, lang } = useMarketplaceT();
	const [servers, setServers] = useState<McpServerView[]>([]);
	const [payload, setPayload] = useState<McpListPayload | null>(null);
	const [builtinEnabled, setBuiltinEnabled] = useState(true);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [scopeFilter, setScopeFilter] = useState<"all" | McpScope>("all");
	const [categoryFilter, setCategoryFilter] = useState<"all" | McpCatalogCategory>("all");
	const [toggleBusyKey, setToggleBusyKey] = useState<string | null>(null);
	const [testingKeys, setTestingKeys] = useState<Record<string, boolean>>({});
	const [testResults, setTestResults] = useState<Record<string, McpTestResult>>({});
	const [detailKey, setDetailKey] = useState<string | null>(null);
	const [enablingBuiltin, setEnablingBuiltin] = useState(false);
	const [catalogBusyId, setCatalogBusyId] = useState<string | null>(null);
	const [githubModalOpen, setGithubModalOpen] = useState(false);
	const [keyModalItem, setKeyModalItem] = useState<McpCatalogItem | null>(null);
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
			const result = await response.json();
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
		setCatalogBusyId(null);
		setGithubModalOpen(false);
		setKeyModalItem(null);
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
			const result = await response.json();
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

	const upsertCatalogServer = async (
		item: McpCatalogItem,
		extra: Partial<McpUpsertInput> = {},
		runOAuth = false,
	) => {
		const description = lang.startsWith("zh") ? item.description.zh : item.description.en;
		const input: McpUpsertInput = {
			name: item.id,
			scope: "user",
			transport: item.transport,
			enabled: true,
			description,
			...(item.transport === "http"
				? {
						url: item.url,
						...(item.oauth ? { oauth: item.oauth } : {}),
					}
				: {
						command: item.command,
						args: item.args ?? [],
					}),
			...extra,
		};
		setCatalogBusyId(item.id);
		setError(null);
		try {
			await postMcp({ action: "upsert", server: input, cwd });
			await load();
			if (runOAuth) {
				await startOAuthForServer(item.id, "user");
			} else {
				await runTestByRef(item.id, "user");
			}
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : t.mErrorGeneric);
			throw failure;
		} finally {
			setCatalogBusyId((current) => (current === item.id ? null : current));
		}
	};

	const handleCatalogAction = (item: McpCatalogItem, existing?: McpServerView) => {
		if (existing) {
			if (
				item.authMode === "oauth" &&
				existing.effectiveEnabled &&
				!existing.hasAuthHeader &&
				!existing.oauthAuthorized
			) {
				setCatalogBusyId(item.id);
				void startOAuthForServer(existing.name, existing.scope)
					.catch((failure) => setError(failure instanceof Error ? failure.message : t.mErrorGeneric))
					.finally(() => setCatalogBusyId((current) => (current === item.id ? null : current)));
				return;
			}
			setDetailKey(keyOf(existing));
			return;
		}
		if (item.authMode === "github") {
			setGithubModalOpen(true);
			return;
		}
		if (item.authMode === "env_key") {
			setKeyModalItem(item);
			return;
		}
		if (item.authMode === "oauth") {
			void upsertCatalogServer(item, {}, true).catch(() => undefined);
			return;
		}
		void upsertCatalogServer(item, {}, false).catch(() => undefined);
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

	const serverByNormalizedName = useMemo(() => {
		const map = new Map<string, McpServerView>();
		for (const server of servers) {
			const norm = normalizeServerName(server.name);
			if (!map.has(norm) || server.scope === "project") map.set(norm, server);
		}
		return map;
	}, [servers]);

	const showCatalog = scopeFilter !== "project";
	const filteredCatalog = useMemo(() => {
		if (!showCatalog) return [];
		return MCP_CATALOG.filter((item) => {
			if (categoryFilter !== "all" && item.category !== categoryFilter) return false;
			if (!normalizedQuery) return true;
			const haystack = `${item.id} ${item.title} ${item.publisher} ${item.description.zh} ${item.description.en} ${item.transport} ${item.url ?? ""} ${item.command ?? ""}`.toLowerCase();
			return haystack.includes(normalizedQuery);
		});
	}, [showCatalog, categoryFilter, normalizedQuery]);

	const detailServer = detailKey ? servers.find((server) => keyOf(server) === detailKey) ?? null : null;
	const githubCatalogItem = MCP_CATALOG_BY_ID.get("github");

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
					{onAdd ? (
						<button type="button" className={styles.primaryBtn} onClick={onAdd}>
							<IconPlusOutline16 size={14} />
							<span>{t.mMcpAdd}</span>
						</button>
					) : null}
				</div>
			</div>

			{loading && servers.length === 0 ? (
				<div className={styles.cardGrid} aria-busy="true" aria-label={t.mLoading}>
					{[0, 1, 2].map((index) => (
						<div key={index} className={styles.skeletonCard} />
					))}
				</div>
			) : null}

			{!loading && scopeFilter === "project" && filteredServers.length === 0 && !error ? (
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

			{!loading && normalizedQuery && filteredServers.length === 0 && filteredCatalog.length === 0 && scopeFilter !== "project" ? (
				<div className={styles.noMatch} role="status">
					{t.mMcpNoMatch}
				</div>
			) : null}

			{filteredServers.length > 0 ? (
				<section className={styles.mcpSectionBlock}>
					<div className={styles.mcpSectionHead}>
						<h2 className={styles.mcpSectionHeading}>{t.mMcpConfiguredHeading}</h2>
					</div>
					<div className={styles.cardGrid}>
						{filteredServers.map((server) => {
							const key = keyOf(server);
							const result = testResults[key];
							const testing = Boolean(testingKeys[key]);
							const preview = commandPreview(server);
							const scopeLabel = server.scope === "user" ? t.mScopeUserShort : t.mScopeProjectShort;
							const catalogItem = MCP_CATALOG_BY_ID.get(server.name);
							return (
								<article
									key={key}
									className={styles.mcpCard}
									data-disabled={!server.effectiveEnabled ? "true" : undefined}
									data-testid={`mcp-card-${server.scope}-${server.name}`}
									onClick={() => setDetailKey(key)}
								>
									<div className={styles.cardTop}>
										{catalogItem ? (
											<span
												className={styles.brandTile}
												style={{ background: catalogItem.iconBg, color: catalogItem.iconColor }}
												aria-hidden="true"
											>
												<McpBrandIcon id={catalogItem.id} size={19} />
											</span>
										) : (
											<span
												className={`${styles.iconTile} ${server.transport === "http" ? styles.toneTeal : styles.toneBlue}`}
												aria-hidden="true"
											>
												{server.transport === "http" ? <IconGlobeOutline14 size={17} /> : <IconTerminalOutline16 size={17} />}
											</span>
										)}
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
												{server.projectOverrideEnabled !== undefined ? (
													<span
														className={`${styles.badge} ${styles.badgeAccent}`}
														title={t.mMcpProjectOverrideDesc}
													>
														{t.mMcpProjectOverrideBadge}
													</span>
												) : null}
											</div>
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
												disabled={testing}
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

			{showCatalog && (!normalizedQuery || filteredCatalog.length > 0) ? (
				<section className={styles.mcpSectionBlock} data-testid="mcp-catalog-section">
					<div className={styles.mcpSectionHead}>
						<h2 className={styles.mcpSectionHeading}>{t.mMcpCatalogHeading}</h2>
						<p className={styles.mcpSectionSub}>{t.mMcpCatalogSub}</p>
					</div>
					<div className={styles.catalogFilterRow} role="group" aria-label={t.mMcpCatalogHeading}>
						{(["all", ...MCP_CATALOG_CATEGORIES] as const).map((cat) => (
							<button
								key={cat}
								type="button"
								className={styles.catPill}
								aria-pressed={categoryFilter === cat}
								data-active={categoryFilter === cat ? "true" : undefined}
								onClick={() => setCategoryFilter(cat)}
							>
								{categoryLabel(cat, t)}
							</button>
						))}
					</div>
					<div className={styles.cardGrid}>
						{filteredCatalog.map((item) => {
							const existing = serverByNormalizedName.get(normalizeServerName(item.id));
							const existingResult = existing ? testResults[keyOf(existing)] : undefined;
							const busy = catalogBusyId === item.id;
							const desc = lang.startsWith("zh") ? item.description.zh : item.description.en;
							const needsOAuth = Boolean(
								existing &&
								existing.effectiveEnabled &&
								item.authMode === "oauth" &&
								!existing.hasAuthHeader &&
								!existing.oauthAuthorized &&
								existingResult?.status !== "connected",
							);
							const transportTag = item.authMode === "oauth" ? "OAuth" : item.transport === "http" ? "HTTP" : "npx";

							return (
								<article
									key={item.id}
									className={styles.catalogCard}
									data-testid={`mcp-catalog-card-${item.id}`}
									onClick={() => handleCatalogAction(item, existing)}
								>
									<div className={styles.catalogCardTop}>
										<span
											className={styles.brandTile}
											style={{ background: item.iconBg, color: item.iconColor }}
											aria-hidden="true"
										>
											<McpBrandIcon id={item.id} size={20} />
										</span>
										<h3 className={styles.catalogTitle}>{item.title}</h3>
										{existing ? (
											!existing.effectiveEnabled ? (
												<span className={styles.catalogMutedText}>{t.mMcpDisabledBadge}</span>
											) : needsOAuth ? (
												<button
													type="button"
													className={`${styles.catalogActionBtn} ${styles.catalogActionWarn}`}
													disabled={busy}
													data-testid={`mcp-catalog-action-${item.id}`}
													onClick={(event) => {
														event.stopPropagation();
														handleCatalogAction(item, existing);
													}}
												>
													{busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
													{t.mMcpNeedsAuthBadge}
												</button>
											) : (
												<span className={styles.catalogConnectedText} data-testid={`mcp-catalog-status-${item.id}`}>
													<IconCheckOutline14 size={13} />
													{existingResult?.status === "connected" || existing.oauthAuthorized || existing.hasAuthHeader
														? t.mMcpConnectedBadge.replace(/^✓\s*/, "")
														: t.mMcpConfiguredBadge.replace(/^✓\s*/, "")}
												</span>
											)
										) : (
											<button
												type="button"
												className={`${styles.catalogActionBtn} ${item.transport === "http" ? styles.catalogActionConnect : styles.catalogActionInstall}`}
												disabled={busy}
												data-testid={`mcp-catalog-action-${item.id}`}
												onClick={(event) => {
													event.stopPropagation();
													handleCatalogAction(item);
												}}
											>
												{busy ? <span className={styles.spinner} aria-hidden="true" /> : null}
												{item.transport === "http" ? t.mMcpConnect : t.mMcpInstall}
											</button>
										)}
									</div>
									<p className={styles.catalogDesc} title={desc}>{desc}</p>
									<div className={styles.catalogFooter}>
										<span className={styles.catalogPublisher}>
											<span>{item.publisher}</span>
											<span className={styles.verifiedDot} title={t.mMcpOfficialVerified}>
												<IconVerifiedCheck12 />
											</span>
										</span>
										<span className={styles.catalogTransportTag}>{transportTag}</span>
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
				/>
			) : null}

			{githubModalOpen && githubCatalogItem ? (
				<GitHubConnectModal
					item={githubCatalogItem}
					ghAuth={payload?.ghAuth}
					onClose={() => setGithubModalOpen(false)}
					onConnect={async (authHeader) => {
						await upsertCatalogServer(
							githubCatalogItem,
							{ headers: { Authorization: authHeader } },
							false,
						);
						setGithubModalOpen(false);
					}}
				/>
			) : null}

			{keyModalItem ? (
				<KeyConnectModal
					item={keyModalItem}
					onClose={() => setKeyModalItem(null)}
					onConnect={async (secretValue) => {
						const keyName = keyModalItem.keyName ?? "API_KEY";
						if (keyModalItem.keyTarget === "header") {
							const prefix = keyModalItem.headerPrefix ?? "";
							await upsertCatalogServer(
								keyModalItem,
								{ headers: { Authorization: `${prefix}${secretValue}` } },
								false,
							);
						} else {
							await upsertCatalogServer(
								keyModalItem,
								{ env: { [keyName]: secretValue } },
								false,
							);
						}
						setKeyModalItem(null);
					}}
				/>
			) : null}
		</div>
	);
}
