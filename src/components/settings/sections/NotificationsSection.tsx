"use client";

/** 通知：系统通知总开关、浏览器权限诊断，以及本地细项（完成 / 需确认 / 提示音）。 */
import { useEffect, useState } from "react";
import { type AttentionNotifySupport, attentionNotifySupport, setAttentionNotify, useAttentionNotifyPreferred } from "@/lib/attention-notify";
import { useModuleT } from "@/lib/module-i18n";
import { updateUiPref, useUiPrefs } from "@/lib/ui-prefs";
import { Row } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (next: boolean) => void; disabled?: boolean }) {
	return (
		<button
			type="button"
			role="switch"
			aria-label={label}
			aria-checked={checked}
			data-on={checked ? "true" : undefined}
			className="liq-sw flex-none"
			disabled={disabled}
			onClick={() => onChange(!checked)}
		>
			<span className="liq-thumb" />
		</button>
	);
}

export function NotificationsSection() {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const preferred = useAttentionNotifyPreferred();
	const [support, setSupport] = useState<AttentionNotifySupport>(() => attentionNotifySupport());

	useEffect(() => {
		setSupport(attentionNotifySupport());
	}, []);

	const enabled = preferred && support !== "unsupported";
	const desc = support === "unsupported"
		? t.notifyAttentionUnsupported
		: support === "blocked"
			? t.notifyAttentionBlocked
			: enabled && support !== "ok"
				? t.notifyAttentionPending
				: undefined;
	const permissionText = support === "ok"
		? t.s2NotifySupportOk
		: support === "blocked"
			? t.s2NotifySupportBlocked
			: support === "unsupported"
				? t.s2NotifySupportUnsupported
				: t.s2NotifySupportPending;
	const tone = support === "ok"
		? "var(--dsw-success)"
		: support === "blocked"
			? "var(--dsw-danger)"
			: support === "pending"
				? "var(--dsw-warn)"
				: "var(--dsw-label-caption)";

	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-notifications">
			<Row title={t.notifyAttention} desc={desc}>
				<Toggle
					label={t.notifyAttention}
					checked={enabled}
					disabled={support === "unsupported"}
					onChange={() => void setAttentionNotify(!enabled).then(setSupport)}
				/>
			</Row>

			<div className="hairline-b flex items-center justify-between gap-6 pb-5" data-testid="notify-permission" data-status={support}>
				<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.s2NotifyPermissionLabel}</div>
				<div className="flex items-center gap-2" style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-secondary)", textAlign: "right" }}>
					<span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: tone, display: "inline-block", flex: "none" }} />
					<span>{permissionText}</span>
				</div>
			</div>

			<Row title={t.s2NotifyOnComplete} desc={t.s2NotifyOnCompleteDesc}>
				<Toggle label={t.s2NotifyOnComplete} checked={prefs.notifyOnComplete} onChange={(next) => updateUiPref("notifyOnComplete", next)} />
			</Row>
			<Row title={t.s2NotifyOnNeedsInput} desc={t.s2NotifyOnNeedsInputDesc}>
				<Toggle label={t.s2NotifyOnNeedsInput} checked={prefs.notifyOnNeedsInput} onChange={(next) => updateUiPref("notifyOnNeedsInput", next)} />
			</Row>
			<Row title={t.s2NotifySound} desc={t.s2NotifySoundDesc}>
				<Toggle label={t.s2NotifySound} checked={prefs.notifySound} onChange={(next) => updateUiPref("notifySound", next)} />
			</Row>
		</div>
	);
}
