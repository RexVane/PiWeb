"use client";

/** 终端与开发：默认终端 Shell（/api/terminal）与 Git 差异布局（本地偏好）。 */
import { clientFetch as fetch } from "@/lib/client-fetch";
import { IconCheckOutline14 } from "@/components/icons";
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

	const diffOptions: { id: GitDiffLayout; label: string; desc: string }[] = [
		{ id: "unified", label: t.s2GitDiffUnified, desc: t.s2GitDiffUnifiedDesc },
		{ id: "split", label: t.s2GitDiffSplit, desc: t.s2GitDiffSplitDesc },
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
				<div className={styles.diffLayoutGrid}>
					{diffOptions.map((item) => {
						const active = prefs.gitDiffLayout === item.id;
						return (
							<button
								key={item.id}
								type="button"
								data-testid={`git-diff-card-${item.id}`}
								aria-pressed={active}
								data-active={active ? "true" : undefined}
								className={styles.diffLayoutCard}
								onClick={() => updateUiPref("gitDiffLayout", item.id)}
							>
								<span className={styles.diffPreview} aria-hidden="true">
									<span className={styles.diffPreviewBar}>
										<span className={styles.diffPreviewDot} />
										<span className={styles.diffPreviewDot} />
										<span className={styles.diffPreviewDot} />
										<span className={styles.diffPreviewTitle}>server.ts</span>
										<span className={styles.diffPreviewStats}>
											<span className={styles.diffStatDel}>-1</span>
											<span className={styles.diffStatAdd}>+2</span>
										</span>
									</span>
									{item.id === "unified" ? (
										<span className={styles.diffPreviewUnified}>
											<span className={styles.diffLineRow}>
												<span className={styles.diffGutterDual}>
													<span>12</span>
													<span>12</span>
												</span>
												<span className={styles.diffMarker}>{"\u00A0"}</span>
												<span className={styles.diffCodeText}>const port = 3000;</span>
											</span>
											<span className={`${styles.diffLineRow} ${styles.diffLineDel}`}>
												<span className={styles.diffGutterDual}>
													<span>13</span>
													<span>{"\u00A0"}</span>
												</span>
												<span className={styles.diffMarker}>-</span>
												<span className={styles.diffCodeText}>
													host = <span className={styles.diffWordDel}>&quot;0.0.0.0&quot;</span>;
												</span>
											</span>
											<span className={`${styles.diffLineRow} ${styles.diffLineAdd}`}>
												<span className={styles.diffGutterDual}>
													<span>{"\u00A0"}</span>
													<span>13</span>
												</span>
												<span className={styles.diffMarker}>+</span>
												<span className={styles.diffCodeText}>
													host = <span className={styles.diffWordAdd}>&quot;127.0.0.1&quot;</span>;
												</span>
											</span>
											<span className={`${styles.diffLineRow} ${styles.diffLineAdd}`}>
												<span className={styles.diffGutterDual}>
													<span>{"\u00A0"}</span>
													<span>14</span>
												</span>
												<span className={styles.diffMarker}>+</span>
												<span className={styles.diffCodeText}>const tls = true;</span>
											</span>
											<span className={styles.diffLineRow}>
												<span className={styles.diffGutterDual}>
													<span>14</span>
													<span>15</span>
												</span>
												<span className={styles.diffMarker}>{"\u00A0"}</span>
												<span className={styles.diffCodeText}>serve(host, port);</span>
											</span>
										</span>
									) : (
										<span className={styles.diffPreviewSplit}>
											<span className={styles.diffSplitCol}>
												<span className={styles.diffLineRow}>
													<span className={styles.diffGutter}>12</span>
													<span className={styles.diffMarker}>{"\u00A0"}</span>
													<span className={styles.diffCodeText}>const port = 3000;</span>
												</span>
												<span className={`${styles.diffLineRow} ${styles.diffLineDel}`}>
													<span className={styles.diffGutter}>13</span>
													<span className={styles.diffMarker}>-</span>
													<span className={styles.diffCodeText}>
														host = <span className={styles.diffWordDel}>&quot;0.0.0.0&quot;</span>;
													</span>
												</span>
												<span className={`${styles.diffLineRow} ${styles.diffLineEmpty}`}>
													<span className={styles.diffGutter}>{"\u00A0"}</span>
													<span className={styles.diffMarker}>{"\u00A0"}</span>
													<span className={styles.diffCodeText}>{"\u00A0"}</span>
												</span>
												<span className={styles.diffLineRow}>
													<span className={styles.diffGutter}>14</span>
													<span className={styles.diffMarker}>{"\u00A0"}</span>
													<span className={styles.diffCodeText}>serve(host, port);</span>
												</span>
											</span>
											<span className={styles.diffSplitBridge} />
											<span className={styles.diffSplitCol}>
												<span className={styles.diffLineRow}>
													<span className={styles.diffGutter}>12</span>
													<span className={styles.diffMarker}>{"\u00A0"}</span>
													<span className={styles.diffCodeText}>const port = 3000;</span>
												</span>
												<span className={`${styles.diffLineRow} ${styles.diffLineAdd}`}>
													<span className={styles.diffGutter}>13</span>
													<span className={styles.diffMarker}>+</span>
													<span className={styles.diffCodeText}>
														host = <span className={styles.diffWordAdd}>&quot;127.0.0.1&quot;</span>;
													</span>
												</span>
												<span className={`${styles.diffLineRow} ${styles.diffLineAdd}`}>
													<span className={styles.diffGutter}>14</span>
													<span className={styles.diffMarker}>+</span>
													<span className={styles.diffCodeText}>const tls = true;</span>
												</span>
												<span className={styles.diffLineRow}>
													<span className={styles.diffGutter}>15</span>
													<span className={styles.diffMarker}>{"\u00A0"}</span>
													<span className={styles.diffCodeText}>serve(host, port);</span>
												</span>
											</span>
										</span>
									)}
								</span>
								<span className={styles.diffCardMeta}>
									<span className={styles.diffCardHead}>
										<span className={styles.diffCardLabel}>{item.label}</span>
										{active && (
											<span className={styles.diffCardCheck} aria-hidden="true">
												<IconCheckOutline14 size={12} />
											</span>
										)}
									</span>
									<span className={styles.diffCardDesc}>{item.desc}</span>
								</span>
							</button>
						);
					})}
				</div>
			</div>
		</div>
	);
}
