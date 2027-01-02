"use client";

/** 对话与输入：Enter 行为与投递方式、自动重试、自动压缩、跨会话记忆、缓存预热、思考默认展开。 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PiSettingsState } from "@/hooks/usePiSettingsState";
import { clientFetch } from "@/lib/client-fetch";
import {
	MEMORY_CHANGED_EVENT,
	MEMORY_CONFIG_DEFAULTS,
	type MemoryConfig,
	type MemoryListPayload,
	type MemoryWriteMode,
} from "@/lib/contracts/memory";
import type { MarketplaceTabId } from "@/lib/contracts/marketplace-settings";
import { type EnterBehavior, getEnterBehavior, setEnterBehavior as saveEnterBehavior } from "@/lib/enter-behavior";
import { useModuleT } from "@/lib/module-i18n";
import { updateUiPref, useUiPrefs } from "@/lib/ui-prefs";
import { Row, SelectOption } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

function mergeMemoryConfig(raw: unknown): MemoryConfig {
	const value = raw && typeof raw === "object" ? (raw as Partial<MemoryConfig>) : {};
	return {
		enabled: typeof value.enabled === "boolean" ? value.enabled : MEMORY_CONFIG_DEFAULTS.enabled,
		writeMode: value.writeMode === "confirm" || value.writeMode === "auto" ? value.writeMode : MEMORY_CONFIG_DEFAULTS.writeMode,
		maxEntriesPerLayer:
			typeof value.maxEntriesPerLayer === "number" && Number.isFinite(value.maxEntriesPerLayer)
				? value.maxEntriesPerLayer
				: MEMORY_CONFIG_DEFAULTS.maxEntriesPerLayer,
	};
}

interface MemoryConfigResult {
	success?: boolean;
	data?: { config?: unknown } | Partial<MemoryListPayload> | null;
	error?: string;
}

export function ChatBehaviorSection({
	pi,
	onOpenMarketplaceTab,
}: {
	pi: PiSettingsState;
	onOpenMarketplaceTab?: (tab: MarketplaceTabId) => void;
}) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const [enterBehavior, setEnterBehavior] = useState<EnterBehavior>("steer");
	const [memoryConfig, setMemoryConfig] = useState<MemoryConfig | null>(null);
	const [memoryLoaded, setMemoryLoaded] = useState(false);
	const [memorySaving, setMemorySaving] = useState(false);
	const [memoryError, setMemoryError] = useState<string | null>(null);
	const memoryRequestRef = useRef(0);
	const memorySavingRef = useRef(false);
	const memorySelfEventRef = useRef(false);
	const settings = pi.piSettings;

	useEffect(() => {
		setEnterBehavior(getEnterBehavior());
		const onStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === "piweb.enterBehavior") setEnterBehavior(getEnterBehavior());
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);

	const loadMemoryConfig = useCallback(async () => {
		const requestId = ++memoryRequestRef.current;
		try {
			const response = await clientFetch("/api/memories");
			const result = (await response.json().catch(() => null)) as MemoryConfigResult | null;
			if (requestId !== memoryRequestRef.current) return;
			if (result?.success && result.data && typeof result.data === "object") {
				setMemoryConfig(mergeMemoryConfig((result.data as { config?: unknown }).config));
			} else {
				setMemoryConfig((current) => current ?? MEMORY_CONFIG_DEFAULTS);
			}
		} catch {
			if (requestId !== memoryRequestRef.current) return;
			setMemoryConfig((current) => current ?? MEMORY_CONFIG_DEFAULTS);
		} finally {
			if (requestId === memoryRequestRef.current) setMemoryLoaded(true);
		}
	}, []);

	const emitMemoryChanged = useCallback(() => {
		memorySelfEventRef.current = true;
		window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
		memorySelfEventRef.current = false;
	}, []);

	useEffect(() => {
		void loadMemoryConfig();
		const onChanged = () => {
			if (memorySelfEventRef.current) return;
			void loadMemoryConfig();
		};
		window.addEventListener(MEMORY_CHANGED_EVENT, onChanged);
		return () => {
			memoryRequestRef.current += 1;
			window.removeEventListener(MEMORY_CHANGED_EVENT, onChanged);
		};
	}, [loadMemoryConfig]);

	const patchMemoryConfig = useCallback(
		async (patch: { enabled?: boolean; writeMode?: MemoryWriteMode }) => {
			if (!memoryConfig || memorySavingRef.current) return;
			const previous = memoryConfig;
			const next = { ...memoryConfig, ...patch };
			setMemoryConfig(next);
			setMemoryError(null);
			memorySavingRef.current = true;
			setMemorySaving(true);
			try {
				const response = await clientFetch("/api/memories", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ action: "config", ...patch }),
				});
				const result = (await response.json().catch(() => null)) as MemoryConfigResult | null;
				if (!response.ok || !result?.success) throw new Error(result?.error || t.s2MemorySaveFailed);
				const returned = (result.data as { config?: unknown } | undefined)?.config;
				setMemoryConfig(returned ? mergeMemoryConfig(returned) : next);
				emitMemoryChanged();
			} catch {
				setMemoryConfig(previous);
				setMemoryError(t.s2MemorySaveFailed);
			} finally {
				memorySavingRef.current = false;
				setMemorySaving(false);
			}
		},
		[memoryConfig, t.s2MemorySaveFailed, emitMemoryChanged],
	);

	const pickEnter = (value: EnterBehavior) => {
		setEnterBehavior(value);
		saveEnterBehavior(value);
	};

	const delivery = enterBehavior === "queue"
		? { key: "followUpMode" as const, title: t.followUpMode, desc: t.followUpModeDesc, value: settings?.followUpMode ?? "one-at-a-time" }
		: { key: "steeringMode" as const, title: t.steeringMode, desc: t.steeringModeDesc, value: settings?.steeringMode ?? "one-at-a-time" };

	const compactionItems = settings?.compaction?.enabled
		? ([
			{ key: "reserveTokens" as const, label: t.reserveTokens, desc: t.reserveTokensDesc },
			{ key: "keepRecentTokens" as const, label: t.keepRecentTokens, desc: t.keepRecentTokensDesc },
		])
		: [];

	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-chat">
			<div role="group" aria-label={t.s2MemoryGroup} data-testid="settings-memory-group" className="hairline-b flex min-w-0 flex-col gap-4 pb-5">
				<div style={{ fontSize: "var(--dsh-ui-font-xs)", fontWeight: 600, color: "var(--dsw-label-secondary)", letterSpacing: "0.01em" }}>
					{t.s2MemoryGroup}
				</div>
				<div className="flex items-center justify-between gap-6">
					<div className="min-w-0 flex-1">
						<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.s2MemoryEnabled}</div>
						<div className="mt-0.5" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{t.s2MemoryEnabledDesc}</div>
					</div>
					<button
						type="button"
						role="switch"
						aria-label={t.s2MemoryEnabled}
						data-testid="settings-memory-toggle"
						disabled={!memoryLoaded || memorySaving || !memoryConfig}
						className="liq-sw flex-none"
						data-on={memoryConfig?.enabled ? "true" : undefined}
						aria-checked={memoryConfig?.enabled ?? false}
						onClick={() => {
							if (!memoryConfig) return;
							void patchMemoryConfig({ enabled: !memoryConfig.enabled });
						}}
					>
						<span className="liq-thumb" />
					</button>
				</div>
				{memoryConfig?.enabled ? (
					<div
						className="flex flex-col gap-3 rounded-xl px-3.5 py-3"
						data-testid="settings-memory-card"
						style={{ background: "var(--dsw-bg-elevated)" }}
					>
						<div className="flex items-center justify-between gap-6">
							<div className="min-w-0 flex-1">
								<div style={{ fontSize: "var(--dsh-ui-font-sm)" }}>{t.s2MemoryWriteMode}</div>
								<div className="mt-0.5" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>
									{memoryConfig.writeMode === "confirm" ? t.s2MemoryWriteConfirmDesc : t.s2MemoryWriteAutoDesc}
								</div>
							</div>
							<div className="flex-none whitespace-nowrap">
								<SelectOption
									label={t.s2MemoryWriteMode}
									value={memoryConfig.writeMode}
									disabled={memorySaving}
									options={[
										{ value: "auto", label: t.s2MemoryWriteAuto },
										{ value: "confirm", label: t.s2MemoryWriteConfirm },
									]}
									onChange={(value) => void patchMemoryConfig({ writeMode: value as MemoryWriteMode })}
								/>
							</div>
						</div>
						{onOpenMarketplaceTab ? (
							<div className="flex items-center justify-between gap-6" style={{ borderTop: "0.5px solid var(--dsw-border-l1)", paddingTop: 12 }}>
								<div className="min-w-0 flex-1">
									<div style={{ fontSize: "var(--dsh-ui-font-sm)" }}>{t.s2MemoryManage}</div>
									<div className="mt-0.5" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{t.s2MemoryManageDesc}</div>
								</div>
								<button
									type="button"
									className="btn-outline flex-none"
									data-testid="settings-memory-manage"
									onClick={() => onOpenMarketplaceTab("memories")}
								>
									{t.s2MemoryManage}
								</button>
							</div>
						) : null}
					</div>
				) : null}
				{memoryError ? (
					<p role="alert" data-testid="settings-memory-error" className="m-0" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-danger)" }}>
						{memoryError}
					</p>
				) : null}
			</div>

			<div role="group" aria-label={t.enterBehavior} className="hairline-b flex min-w-0 flex-col gap-4 pb-5">
				<div className="flex items-center justify-between gap-6">
					<div className="min-w-0 flex-1">
						<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.enterBehavior}</div>
						<div className="mt-0.5" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{t.enterBehaviorDesc}</div>
					</div>
					<div className="flex-none whitespace-nowrap">
						<SelectOption
							label={t.enterBehavior}
							value={enterBehavior}
							options={[
								{ value: "steer", label: t.enterSteer },
								{ value: "queue", label: t.enterQueue },
							]}
							onChange={(value) => pickEnter(value as EnterBehavior)}
						/>
					</div>
				</div>
				<div className="flex flex-col gap-3 rounded-xl px-3.5 py-3" style={{ background: "var(--dsw-bg-elevated)" }}>
					<div className="flex items-center justify-between gap-6">
						<div className="min-w-0 flex-1">
							<div style={{ fontSize: "var(--dsh-ui-font-sm)" }}>{delivery.title}</div>
							<div className="mt-0.5" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{delivery.desc}</div>
						</div>
						<div className="flex-none whitespace-nowrap">
							<SelectOption
								label={delivery.title}
								value={delivery.value}
								disabled={!settings || pi.saving}
								options={[
									{ value: "one-at-a-time", label: t.queueModeOne },
									{ value: "all", label: t.queueModeAll },
								]}
								onChange={(value) => void pi.patch({ [delivery.key]: value })}
							/>
						</div>
					</div>
				</div>
			</div>

			<Row title={t.autoRetry} desc={t.s2ChatAutoRetryDesc}>
				<div className="flex items-center gap-2">
					<button
						type="button"
						role="switch"
						aria-label={t.autoRetry}
						disabled={!settings || pi.saving}
						className="liq-sw flex-none"
						data-on={settings?.retry?.enabled ? "true" : undefined}
						aria-checked={settings?.retry?.enabled ?? false}
						onClick={() => void pi.patch({ retry: { enabled: !settings?.retry?.enabled } })}
					>
						<span className="liq-thumb" />
					</button>
					<input
						type="number"
						min={0}
						aria-label={t.maxRetries}
						value={pi.drafts.maxRetries}
						disabled={!settings || pi.loading || pi.saving}
						onChange={(event) => pi.setDraft("maxRetries", event.target.value)}
						onBlur={() => void pi.commitInteger("retry", "maxRetries")}
						onKeyDown={(event) => {
							if (!event.nativeEvent.isComposing && event.keyCode !== 229 && event.key === "Enter") event.currentTarget.blur();
						}}
						className="rounded-lg px-2 py-1 tabular-nums"
						title={t.maxRetries}
						style={{ width: 90, textAlign: "right", background: "var(--dsw-hover)" }}
					/>
				</div>
			</Row>

			<div role="group" aria-label={t.autoCompact} className="hairline-b flex min-w-0 flex-col gap-4 pb-5">
				<div className="flex items-center justify-between gap-6">
					<div className="min-w-0">
						<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.autoCompact}</div>
					</div>
					<button
						type="button"
						role="switch"
						aria-label={t.autoCompact}
						disabled={!settings || pi.saving}
						className="liq-sw flex-none"
						data-on={settings?.compaction?.enabled ? "true" : undefined}
						aria-checked={settings?.compaction?.enabled ?? false}
						onClick={() => void pi.patch({ compaction: { enabled: !settings?.compaction?.enabled } })}
					>
						<span className="liq-thumb" />
					</button>
				</div>
				{compactionItems.length > 0 && (
					<div className="flex flex-col gap-3 rounded-xl px-3.5 py-3" style={{ background: "var(--dsw-bg-elevated)" }}>
						{compactionItems.map((item) => (
							<div key={item.key} className="flex items-center justify-between gap-6">
								<div className="min-w-0">
									<div style={{ fontSize: "var(--dsh-ui-font-sm)" }}>{item.label}</div>
									<div className="mt-0.5" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{item.desc}</div>
								</div>
								<input
									type="number"
									min={0}
									aria-label={item.label}
									value={pi.drafts[item.key]}
									disabled={!settings || pi.loading || pi.saving}
									onChange={(event) => pi.setDraft(item.key, event.target.value)}
									onBlur={() => void pi.commitInteger("compaction", item.key)}
									onKeyDown={(event) => {
										if (!event.nativeEvent.isComposing && event.keyCode !== 229 && event.key === "Enter") event.currentTarget.blur();
									}}
									className="flex-none rounded-lg px-2 py-1 tabular-nums"
									title={item.label}
									style={{ width: 110, textAlign: "right", background: "var(--dsw-hover)" }}
								/>
							</div>
						))}
					</div>
				)}
			</div>

			<Row title={t.s2CacheWarming} desc={t.s2CacheWarmingDesc}>
				<SelectOption
					label={t.s2CacheWarming}
					value={settings?.cacheWarming ?? "idle"}
					disabled={!settings || pi.saving}
					options={[
						{ value: "off", label: t.s2CacheWarmingOff },
						{ value: "streaming", label: t.s2CacheWarmingStreaming },
						{ value: "idle", label: t.s2CacheWarmingIdle },
					]}
					onChange={(value) => void pi.patch({ cacheWarming: value })}
				/>
			</Row>

			<Row title={t.s2ThinkingDefaultExpanded} desc={t.s2ThinkingDefaultExpandedDesc}>
				<button
					type="button"
					role="switch"
					aria-label={t.s2ThinkingDefaultExpanded}
					aria-checked={prefs.thinkingDefaultExpanded}
					data-on={prefs.thinkingDefaultExpanded ? "true" : undefined}
					className="liq-sw flex-none"
					onClick={() => updateUiPref("thinkingDefaultExpanded", !prefs.thinkingDefaultExpanded)}
				>
					<span className="liq-thumb" />
				</button>
			</Row>
		</div>
	);
}
