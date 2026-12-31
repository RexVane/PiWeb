"use client";

/** 网络与代理：挂载既有 ProxySettings，共用面板级 usePiSettingsState。 */
import { ProxySettings } from "@/components/ProxySettings";
import type { PiSettingsState } from "@/hooks/usePiSettingsState";
import { useModuleT } from "@/lib/module-i18n";
import { Row } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

export function NetworkProxySection({ pi }: { pi: PiSettingsState }) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-proxy">
			<Row title={t.httpProxy} desc={t.s2ProxyDesc}>
				<ProxySettings
					value={pi.drafts.httpProxy}
					disabled={!pi.piSettings || pi.loading || pi.saving}
					onChange={(httpProxy) => pi.setDraft("httpProxy", httpProxy)}
					onCommit={(next) => void pi.commitProxy(next)}
				/>
			</Row>
		</div>
	);
}
