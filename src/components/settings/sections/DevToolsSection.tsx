"use client";

/** 终端与开发：默认终端 Shell（/api/terminal）与 Git 差异布局（本地偏好）。 */
import { clientFetch as fetch } from "@/lib/client-fetch";
import styles from "@/components/SettingsPanel.module.css";
import { useEffect, useState } from "react";
import { useModuleT } from "@/lib/module-i18n";
import { loadPreferredTerminalShell, resolvePreferredTerminalShell, savePreferredTerminalShell } from "@/lib/terminal-client";
import { TERMINAL_DEFAULT_SHELL_STORAGE_KEY, type TerminalShell } from "@/lib/terminal-types";
import { updateUiPref, useUiPrefs, type GitDiffLayout } from "@/lib/ui-prefs";
import { Row, SelectOption } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

export function DevToolsSection() {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const [shells, setShells] = useState<TerminalShell[]>([]);
	const [defaultShell, setDefaultShell] = useState<TerminalShell | null>(null);
	const [preferredShell, setPreferredShell] = useState("");
	const [loaded, setLoaded] = useState(false);

	useEffect(() => {
		setPreferredShell(loadPreferredTerminalShell());
		let cancelled = false;
		void fetch("/api/terminal")
			.then((response) => (response.ok ? response.json() : null))
			.then((json: { success?: boolean; data?: { shells?: TerminalShell[]; defaultShell?: TerminalShell | null } } | null) => {
				if (cancelled || !json?.success || !Array.isArray(json.data?.shells)) return;
				setShells(json.data.shells);
				setDefaultShell(json.data.defaultShell ?? null);
			})
			.catch(() => null)
			.finally(() => {
				if (!cancelled) setLoaded(true);
			});
		const onStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === TERMINAL_DEFAULT_SHELL_STORAGE_KEY) {
				setPreferredShell(loadPreferredTerminalShell());
			}
		};
		window.addEventListener("storage", onStorage);
		return () => {
			cancelled = true;
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	const selectedShell = shells.some((sh) => sh.path === preferredShell)
		? preferredShell
		: resolvePreferredTerminalShell(shells, defaultShell) ?? shells[0]?.path ?? "";

	const diffOptions: { id: GitDiffLayout; label: string }[] = [
		{ id: "unified", label: t.s2GitDiffUnified },
		{ id: "split", label: t.s2GitDiffSplit },
	];

	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-dev">
			<Row
				title={t.terminalDefaultShell}
				desc={shells.length > 0 ? t.s2DevDesc : loaded ? t.s2TerminalNone : t.s2TerminalLoading}
			>
				{shells.length > 0 ? (
					<SelectOption
						label={t.terminalDefaultShell}
						value={selectedShell}
						options={shells.map((sh) => ({ value: sh.path, label: sh.name }))}
						onChange={(value) => {
							setPreferredShell(value);
							savePreferredTerminalShell(value);
						}}
					/>
				) : (
					<span style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{loaded ? "—" : "…"}</span>
				)}
			</Row>

			<div role="group" aria-label={t.s2GitDiffLayout} className="hairline-b flex min-w-0 flex-col gap-3 pb-5">
				<div className="flex flex-col gap-0.5">
					<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.s2GitDiffLayout}</div>
					<div style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{t.s2GitDiffLayoutDesc}</div>
				</div>
				<div className={styles.segmented}>
					{diffOptions.map((item) => (
						<button
							key={item.id}
							type="button"
							aria-pressed={prefs.gitDiffLayout === item.id}
							data-active={prefs.gitDiffLayout === item.id ? "true" : undefined}
							className={styles.segBtn}
							onClick={() => updateUiPref("gitDiffLayout", item.id)}
						>
							{item.label}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
