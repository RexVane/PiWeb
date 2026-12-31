"use client";

/** 常规：界面语言、新建会话默认工作区、草稿保留；另附常用的自动压缩快捷开关。 */
import type { PiSettingsState } from "@/hooks/usePiSettingsState";
import { LANGUAGES, type Lang } from "@/lib/lang";
import { useModuleT } from "@/lib/module-i18n";
import { updateUiPref, useUiPrefs, type DefaultNewSessionWorkspace } from "@/lib/ui-prefs";
import { Row, SelectOption } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

export function GeneralBasicSection({ pi }: { pi: PiSettingsState }) {
	const { t, lang, setLang } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const autoCompact = pi.piSettings?.compaction?.enabled ?? false;
	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-general">
			<Row title={t.language}>
				<SelectOption value={lang} options={LANGUAGES} onChange={(value) => setLang(value as Lang)} />
			</Row>
			<Row title={t.s2DefaultWorkspace} desc={t.s2DefaultWorkspaceDesc}>
				<SelectOption
					label={t.s2DefaultWorkspace}
					value={prefs.defaultNewSessionWorkspace}
					options={[
						{ value: "last", label: t.s2DefaultWorkspaceLast },
						{ value: "no-workspace", label: t.s2DefaultWorkspaceNone },
					]}
					onChange={(value) => updateUiPref("defaultNewSessionWorkspace", value as DefaultNewSessionWorkspace)}
				/>
			</Row>
			<Row title={t.s2DraftPersist} desc={t.s2DraftPersistDesc}>
				<button
					type="button"
					role="switch"
					aria-label={t.s2DraftPersist}
					aria-checked={prefs.draftPersist}
					data-on={prefs.draftPersist ? "true" : undefined}
					className="liq-sw flex-none"
					onClick={() => updateUiPref("draftPersist", !prefs.draftPersist)}
				>
					<span className="liq-thumb" />
				</button>
			</Row>
			<Row title={t.autoCompact} desc={t.s2GeneralAutoCompactDesc}>
				<button
					type="button"
					role="switch"
					aria-label={t.autoCompact}
					aria-checked={autoCompact}
					data-on={autoCompact ? "true" : undefined}
					className="liq-sw flex-none"
					disabled={!pi.piSettings || pi.saving}
					onClick={() => void pi.patch({ compaction: { enabled: !autoCompact } })}
				>
					<span className="liq-thumb" />
				</button>
			</Row>
		</div>
	);
}
