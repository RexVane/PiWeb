"use client";

import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { clientFetch } from "@/lib/client-fetch";
import { useConfirmDialog } from "@/components/ConfirmDialog";
import {
	IconAlertCircle14,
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
	McpListPayload,
	McpScope,
	McpServerView,
	McpTestResult,
	McpUpsertInput,
} from "@/lib/contracts/marketplace-settings";
import styles from "./Marketplace.module.css";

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

interface McpServerDetailModalProps {
	server: McpServerView;
	cwd: string;
	globalConfigPath?: string;
	projectConfigPath?: string;
	testResult?: McpTestResult;
	testing: boolean;
	onTest: () => void;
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
	onTest,
	onClose,
	onSave,
	onDelete,
	onToggleOverride,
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
	const busy = saving || deleting || overriding;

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
								<span
									className={`${styles.iconTile} ${server.transport === "http" ? styles.toneTeal : styles.toneBlue}`}
									aria-hidden="true"
								>
									{server.transport === "http" ? <IconGlobeOutline14 size={17} /> : <IconTerminalOutline16 size={17} />}
								</span>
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

	const workspaceSeqRef = useRef(0);
	const loadSeqRef = useRef(0);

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
		};
	}, [cwd]);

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
		const workspaceSeq = workspaceSeqRef.current;
		setTestingKeys((prev) => ({ ...prev, [key]: true }));
		try {
			const data = (await postMcp({
				action: "test",
				name: server.name,
				scope: server.scope,
				cwd,
			})) as McpTestResult;
			if (workspaceSeq !== workspaceSeqRef.current) return;
			if (!data || typeof data.status !== "string") throw new Error(t.mMcpTestErrorFallback);
			setTestResults((prev) => ({ ...prev, [key]: { ...data, tools: Array.isArray(data.tools) ? data.tools : [] } }));
		} catch (failure) {
			if (workspaceSeq !== workspaceSeqRef.current) return;
			setTestResults((prev) => ({
				...prev,
				[key]: {
					name: server.name,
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
						visible: true,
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

			{!loading && servers.length === 0 && !error ? (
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
			) : null}

			{!loading && servers.length > 0 && filteredServers.length === 0 ? (
				<div className={styles.noMatch} role="status">
					{t.mMcpNoMatch}
				</div>
			) : null}

			{filteredServers.length > 0 ? (
				<div className={styles.cardGrid}>
					{filteredServers.map((server) => {
						const key = keyOf(server);
						const result = testResults[key];
						const testing = Boolean(testingKeys[key]);
						const preview = commandPreview(server);
						const scopeLabel = server.scope === "user" ? t.mScopeUserShort : t.mScopeProjectShort;
						return (
							<article
								key={key}
								className={styles.mcpCard}
								data-disabled={!server.effectiveEnabled ? "true" : undefined}
								data-testid={`mcp-card-${server.scope}-${server.name}`}
								onClick={() => setDetailKey(key)}
							>
								<div className={styles.cardTop}>
									<span
										className={`${styles.iconTile} ${server.transport === "http" ? styles.toneTeal : styles.toneBlue}`}
										aria-hidden="true"
									>
										{server.transport === "http" ? <IconGlobeOutline14 size={17} /> : <IconTerminalOutline16 size={17} />}
									</span>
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
					onTest={() => void handleTest(detailServer)}
					onClose={() => setDetailKey(null)}
					onSave={handleSaveServer}
					onDelete={() => handleDeleteServer(detailServer)}
					onToggleOverride={(enabled) => handleToggleOverride(detailServer, enabled)}
				/>
			) : null}
		</div>
	);
}
