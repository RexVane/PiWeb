"use client";

/** 对话与输入：Enter 行为与投递方式、自动重试、自动压缩、缓存预热、思考默认展开。 */
import { useEffect, useState } from "react";
import type { PiSettingsState } from "@/hooks/usePiSettingsState";
import { type EnterBehavior, getEnterBehavior, setEnterBehavior as saveEnterBehavior } from "@/lib/enter-behavior";
import { useModuleT } from "@/lib/module-i18n";
import { updateUiPref, useUiPrefs } from "@/lib/ui-prefs";
import { Row, SelectOption } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

export function ChatBehaviorSection({ pi }: { pi: PiSettingsState }) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const [enterBehavior, setEnterBehavior] = useState<EnterBehavior>("steer");
	const settings = pi.piSettings;

	useEffect(() => {
		setEnterBehavior(getEnterBehavior());
		const onStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === "piweb.enterBehavior") setEnterBehavior(getEnterBehavior());
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);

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
