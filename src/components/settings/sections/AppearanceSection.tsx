"use client";

/** 外观：4 套主题色卡、亮暗模式、面板分隔线强度与 4×3 排版表。 */
import { useEffect, useState } from "react";
import styles from "@/components/SettingsPanel.module.css";
import { IconCheckOutline14 } from "@/components/icons";
import type { PaneBorderStyle } from "@/lib/contracts/marketplace-settings";
import { useModuleT } from "@/lib/module-i18n";
import {
	DEFAULT_PEBREL_THEME,
	DEFAULT_THEME_MODE,
	isPebrelTheme,
	isThemeMode,
	loadPebrelTheme,
	loadThemeMode,
	selectPebrelTheme,
	selectThemeMode,
	type PebrelTheme,
	type ThemeMode,
} from "@/lib/theme";
import { applyPaneBorderStyle, updateUiPref, useUiPrefs } from "@/lib/ui-prefs";
import { TypographyTable } from "../TypographyTable";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

function readTheme(): PebrelTheme {
	const value: string = loadPebrelTheme();
	return isPebrelTheme(value) ? value : DEFAULT_PEBREL_THEME;
}

function readMode(theme: PebrelTheme): ThemeMode {
	const value: string = loadThemeMode(theme);
	return isThemeMode(value) ? value : DEFAULT_THEME_MODE;
}

export function AppearanceSection() {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const [theme, setTheme] = useState<PebrelTheme>(DEFAULT_PEBREL_THEME);
	const [themeMode, setThemeMode] = useState<ThemeMode>(DEFAULT_THEME_MODE);

	useEffect(() => {
		const sync = () => {
			const nextTheme = readTheme();
			setTheme(nextTheme);
			setThemeMode(readMode(nextTheme));
		};
		sync();
		const onStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === "piweb.pebrelTheme" || event.key === "piweb.theme" || event.key === "piweb.pebrelThemeModes") {
				sync();
			}
		};
		window.addEventListener("storage", onStorage);
		return () => window.removeEventListener("storage", onStorage);
	}, []);

	useEffect(() => {
		applyPaneBorderStyle(prefs.paneBorderStyle);
	}, [prefs.paneBorderStyle]);

	const pickTheme = (id: PebrelTheme) => {
		const next = selectPebrelTheme(id, theme, themeMode);
		setTheme(next.theme);
		setThemeMode(next.mode);
	};

	/** 亮暗三选一（light / dark / system），记忆在当前外观下不被后续切换覆盖 */
	const pickThemeMode = (mode: ThemeMode) => {
		setThemeMode(selectThemeMode(theme, mode));
	};

	const themes: { id: PebrelTheme; label: string; accent: string; surface: string; side: string; ink: string }[] = [
		{ id: "frost-sky", label: t.themeFrostSky, accent: "#2C67C5", surface: "#FFFFFF", side: "#EAF1FC", ink: "#1F2937" },
		{ id: "nord-paper", label: t.themeNordPaper, accent: "#88C0D0", surface: "#2E3440", side: "#3B4252", ink: "#ECEFF4" },
		{ id: "dusk-mist", label: t.themeDuskMist, accent: "#8090B8", surface: "#272B3B", side: "#1D2130", ink: "#E6E9F2" },
		{ id: "ink-fox", label: t.s2ThemeInkFox, accent: "#f2581b", surface: "#161618", side: "#101012", ink: "#F4F4F5" },
	];

	const modes: { id: ThemeMode; label: string }[] = [
		{ id: "light", label: t.themeLight },
		{ id: "dark", label: t.themeDark },
		{ id: "system", label: t.themeSystem },
	];

	const borders: { id: PaneBorderStyle; label: string }[] = [
		{ id: "soft", label: t.s2PaneBorderSoft },
		{ id: "standard", label: t.s2PaneBorderStandard },
		{ id: "sharp", label: t.s2PaneBorderSharp },
	];

	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-appearance">
			<div role="group" aria-label={t.s2ThemeSection} className="hairline-b flex min-w-0 flex-col gap-3 pb-5">
				<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.s2ThemeSection}</div>
				<div className={styles.themeGrid}>
					{themes.map((item) => {
						const active = theme === item.id;
						return (
							<button
								key={item.id}
								type="button"
								data-testid={`theme-card-${item.id}`}
								aria-pressed={active}
								data-active={active ? "true" : undefined}
								className={styles.themeCard}
								onClick={() => pickTheme(item.id)}
							>
								<span className={styles.themeSwatch} aria-hidden="true" style={{ background: item.surface }}>
									<span className={styles.themeSwatchSide} style={{ background: item.side }} />
									<span className={styles.themeSwatchBody}>
										<span className={styles.themeSwatchLine} style={{ background: item.ink, opacity: 0.55 }} />
										<span className={styles.themeSwatchLine} style={{ background: item.ink, opacity: 0.3, width: "64%" }} />
										<span className={styles.themeSwatchAccent} style={{ background: item.accent }} />
									</span>
								</span>
								<span className={styles.themeCardLabel}>{item.label}</span>
								{active && (
									<span className={styles.themeCheck} aria-hidden="true">
										<IconCheckOutline14 size={12} />
									</span>
								)}
							</button>
						);
					})}
				</div>
			</div>

			<div role="group" aria-label={t.s2ThemeModeSection} className="hairline-b flex min-w-0 flex-col gap-3 pb-5">
				<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.s2ThemeModeSection}</div>
				<div className={styles.segmented}>
					{modes.map((mode) => (
						<button
							key={mode.id}
							type="button"
							aria-pressed={themeMode === mode.id}
							data-active={themeMode === mode.id ? "true" : undefined}
							className={styles.segBtn}
							onClick={() => pickThemeMode(mode.id)}
						>
							{mode.label}
						</button>
					))}
				</div>
			</div>

			<div role="group" aria-label={t.s2PaneBorderSection} className="hairline-b flex min-w-0 flex-col gap-3 pb-5">
				<div className="flex flex-col gap-0.5">
					<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.s2PaneBorderSection}</div>
					<div style={{ fontSize: "var(--dsh-ui-font-xs)", color: "var(--dsw-label-caption)" }}>{t.s2PaneBorderDesc}</div>
				</div>
				<div className={styles.segmented}>
					{borders.map((item) => (
						<button
							key={item.id}
							type="button"
							aria-pressed={prefs.paneBorderStyle === item.id}
							data-active={prefs.paneBorderStyle === item.id ? "true" : undefined}
							className={styles.segBtn}
							onClick={() => updateUiPref("paneBorderStyle", item.id)}
						>
							{item.label}
						</button>
					))}
				</div>
			</div>

			<div role="group" aria-label={t.fontGroup} className="flex min-w-0 flex-col gap-3">
				<div style={{ fontSize: "var(--dsh-content-font-size)" }}>{t.fontGroup}</div>
				<TypographyTable />
			</div>
		</div>
	);
}
