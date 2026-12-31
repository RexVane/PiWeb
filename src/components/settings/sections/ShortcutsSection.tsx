"use client";

/** 快捷键：分门别类的只读快捷键对照表 + Esc 停止前确认开关。 */
import { useModuleT } from "@/lib/module-i18n";
import { updateUiPref, useUiPrefs } from "@/lib/ui-prefs";
import { Row } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

interface ShortcutRow {
	keys: string[];
	desc: string;
}

export function ShortcutsSection() {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();

	const groups: { id: string; title: string; rows: ShortcutRow[] }[] = [
		{
			id: "session",
			title: t.s2ShortcutsGroupSession,
			rows: [
				{ keys: ["Esc"], desc: t.s2ShortcutStop },
				{ keys: ["↑"], desc: t.s2ShortcutRestoreQueued },
			],
		},
		{
			id: "input",
			title: t.s2ShortcutsGroupInput,
			rows: [
				{ keys: ["Enter"], desc: t.s2ShortcutSend },
				{ keys: ["Shift", "Enter"], desc: t.s2ShortcutNewLine },
				{ keys: ["Ctrl / ⌘", "Enter"], desc: t.s2ShortcutSendOther },
				{ keys: ["Ctrl / ⌘", "Shift", "V"], desc: t.s2ShortcutLinkPlain },
			],
		},
		{
			id: "panels",
			title: t.s2ShortcutsGroupPanels,
			rows: [
				{ keys: ["Ctrl / ⌘", "Shift", "E"], desc: t.s2ShortcutToggleDrawer },
				{ keys: ["T"], desc: t.s2ShortcutDrawerTerminal },
				{ keys: ["G"], desc: t.s2ShortcutDrawerGit },
				{ keys: ["A"], desc: t.s2ShortcutDrawerArtifacts },
				{ keys: ["I"], desc: t.s2ShortcutDrawerImport },
			],
		},
	];

	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-shortcuts">
			{groups.map((group) => (
				<div key={group.id} role="group" aria-label={group.title} className="hairline-b flex min-w-0 flex-col gap-2 pb-5">
					<div style={{ fontSize: "var(--dsh-content-font-size)", fontWeight: 500 }}>{group.title}</div>
					<div className="flex flex-col">
						{group.rows.map((row, index) => (
							<div
								key={`${group.id}-${index}`}
								className="flex items-center justify-between gap-4 py-2"
								style={index === group.rows.length - 1 ? undefined : { borderBottom: "1px solid var(--dsw-border-l1)" }}
							>
								<span style={{ fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-secondary)" }}>{row.desc}</span>
								<span className="flex flex-none items-center gap-1">
									{row.keys.map((key) => (
										<kbd
											key={key}
											style={{
												fontFamily: "var(--font-mono)",
												fontSize: 11,
												padding: "2px 6px",
												borderRadius: 6,
												background: "var(--dsw-hover)",
												border: "1px solid var(--dsw-border-l2)",
												color: "var(--dsw-label-primary)",
												whiteSpace: "nowrap",
											}}
										>
											{key}
										</kbd>
									))}
								</span>
							</div>
						))}
					</div>
				</div>
			))}

			<Row title={t.s2EscConfirmStop} desc={t.s2EscConfirmStopDesc}>
				<button
					type="button"
					role="switch"
					aria-label={t.s2EscConfirmStop}
					aria-checked={prefs.escConfirmStop}
					data-on={prefs.escConfirmStop ? "true" : undefined}
					className="liq-sw flex-none"
					onClick={() => updateUiPref("escConfirmStop", !prefs.escConfirmStop)}
				>
					<span className="liq-thumb" />
				</button>
			</Row>
		</div>
	);
}
