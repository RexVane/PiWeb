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

interface ThemeSwatch {
	accent: string;
	surface: string;
	side: string;
	ink: string;
}

/**
 * 4 套主题色卡预览色，与 globals.css / ink-fox-theme.css 的真实令牌一一对应：
 * accent = --dsw-accent，surface = --dsw-bg-base，side = 侧栏/层 2 表面，ink = --dsw-label-primary。
 */
const THEME_SWATCHES: Record<PebrelTheme, { light: ThemeSwatch; dark: ThemeSwatch }> = {
	"frost-sky": {
		light: { accent: "#2C67C5", surface: "#FFFFFF", side: "#F2F7F9", ink: "#1A1C1F" },
		dark: { accent: "#5B9BFF", surface: "#0F1115", side: "#14171C", ink: "#EEF1F6" },
	},
	"nord-paper": {
		light: { accent: "#2B5A38", surface: "#FCFBF9", side: "#F5F4F0", ink: "#1A1A1A" },
		dark: { accent: "#88C0D0", surface: "#2E3440", side: "#3B4252", ink: "#E5E9F0" },
	},
	"dusk-mist": {
		light: { accent: "#2B5A38", surface: "#FCFBF9", side: "#E6EDF5", ink: "#1A1A1A" },
		dark: { accent: "#88C0D0", surface: "#141A2E", side: "#1F263A", ink: "#EEF2FA" },
	},
	"ink-fox": {
		light: { accent: "#F2581B", surface: "#FFFFFF", side: "#F8F8F8", ink: "#262626" },
		dark: { accent: "#F2581B", surface: "#141416", side: "#0E0E10", ink: "#D0D0D0" },
	},
};

/** 当前页面实际生效的亮暗：显式 light/dark 直接取之，system 跟随 documentElement 上的暗色标记。 */
function isDarkPreviewActive(mode: ThemeMode): boolean {
	if (mode === "dark") return true;
	if (mode === "light") return false;
	if (typeof document !== "undefined") {
		if (document.documentElement.hasAttribute("data-ds-dark-theme")) return true;
		if (document.documentElement.hasAttribute("data-ds-light-theme")) return false;
	}
	if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
		return window.matchMedia("(prefers-color-scheme: dark)").matches;
	}
	return false;
}

export function AppearanceSection() {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const prefs = useUiPrefs();
	const [theme, setTheme] = useState<PebrelTheme>(DEFAULT_PEBREL_THEME);
	const [themeMode, setThemeMode] = useState<ThemeMode>(DEFAULT_THEME_MODE);
	const [, refreshPreviewMode] = useState(0);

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
		// 跟随系统时，系统亮暗切换由 AppShell 重放主题属性；这里只负责触发预览重绘。
		if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		const onChange = () => refreshPreviewMode((n) => n + 1);
		if (typeof mq.addEventListener === "function") {
			mq.addEventListener("change", onChange);
			return () => mq.removeEventListener("change", onChange);
		}
		if (typeof mq.addListener === "function") {
			mq.addListener(onChange);
			return () => mq.removeListener(onChange);
		}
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

	const isDarkPreview = isDarkPreviewActive(themeMode);
	const themes: { id: PebrelTheme; label: string; swatch: { light: ThemeSwatch; dark: ThemeSwatch } }[] = [
		{ id: "frost-sky", label: t.themeFrostSky, swatch: THEME_SWATCHES["frost-sky"] },
		{ id: "nord-paper", label: t.themeNordPaper, swatch: THEME_SWATCHES["nord-paper"] },
		{ id: "dusk-mist", label: t.themeDuskMist, swatch: THEME_SWATCHES["dusk-mist"] },
		{ id: "ink-fox", label: t.s2ThemeInkFox, swatch: THEME_SWATCHES["ink-fox"] },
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
						const swatch = isDarkPreview ? item.swatch.dark : item.swatch.light;
						return (
							<button
								key={item.id}
								type="button"
								data-testid={`theme-card-${item.id}`}
								data-preview-mode={isDarkPreview ? "dark" : "light"}
								aria-pressed={active}
								data-active={active ? "true" : undefined}
								className={styles.themeCard}
								onClick={() => pickTheme(item.id)}
							>
								<span className={styles.themeSwatch} data-swatch="surface" aria-hidden="true" style={{ background: swatch.surface }}>
									<span className={styles.themeSwatchSide} data-swatch="side" style={{ background: swatch.side }} />
									<span className={styles.themeSwatchBody}>
										<span className={styles.themeSwatchLine} data-swatch="ink" style={{ background: swatch.ink, opacity: 0.55 }} />
										<span className={styles.themeSwatchLine} style={{ background: swatch.ink, opacity: 0.3, width: "64%" }} />
										<span className={styles.themeSwatchAccent} data-swatch="accent" style={{ background: swatch.accent }} />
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
