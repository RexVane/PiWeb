"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { IconChevronDown14, IconRefreshOutline14 } from "@/components/icons";
import { useTypographyT } from "@/i18n-typography";
import { clientFetch as fetch } from "@/lib/client-fetch";
import { loadTypographyPrefs, saveTypographyPrefs } from "@/lib/theme";
import {
	TYPOGRAPHY_BOUNDS,
	TYPOGRAPHY_CHANGED_EVENT,
	TYPOGRAPHY_DEFAULTS,
	type SystemFontCatalog,
	type TypographyPrefs,
} from "@/lib/typography-contract";
import { SelectOption } from "./SharedControls";
import styles from "./TypographyTable.module.css";

const FALLBACK_FONT_CATALOG: SystemFontCatalog = {
	sans: ["Inter", "SF Pro Text", "Segoe UI", "Helvetica Neue", "Roboto", "Arial", "Georgia"],
	cjk: ["PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Source Han Sans SC", "Hiragino Sans GB", "LXGW WenKai", "Noto Serif SC"],
	mono: ["JetBrains Mono", "Fira Code", "Cascadia Code", "SF Mono", "Menlo", "Consolas", "Maple Mono", "Sarasa Mono SC", "Ubuntu Mono"],
	source: "fallback",
};

function buildFontOptions(defaultLabel: string, fonts: string[], activeValue: string | null) {
	const seen = new Set<string>();
	const options: Array<{ value: string; label: string }> = [{ value: "", label: defaultLabel }];
	if (activeValue && activeValue.trim()) {
		const trimmed = activeValue.trim();
		if (!fonts.includes(trimmed)) {
			seen.add(trimmed);
			options.push({ value: trimmed, label: trimmed });
		}
	}
	for (const font of fonts) {
		const trimmed = font.trim();
		if (!trimmed || seen.has(trimmed)) continue;
		seen.add(trimmed);
		options.push({ value: trimmed, label: trimmed });
	}
	return options;
}

function buildSizeOptions(min: number, max: number) {
	const options: Array<{ value: string; label: string }> = [];
	for (let size = min; size <= max; size += 1) {
		options.push({ value: String(size), label: `${size} px` });
	}
	return options;
}

function hasDistinctSans(prefs: TypographyPrefs): boolean {
	return prefs.uiFont !== prefs.proseFont || prefs.uiCjkFont !== prefs.proseCjkFont;
}

function isDefaultTypographyPrefs(prefs: TypographyPrefs): boolean {
	return (
		prefs.uiFont === null &&
		prefs.uiCjkFont === null &&
		prefs.uiSize === TYPOGRAPHY_DEFAULTS.uiSize &&
		prefs.proseFont === null &&
		prefs.proseCjkFont === null &&
		prefs.proseSize === TYPOGRAPHY_DEFAULTS.proseSize &&
		prefs.codeFont === null &&
		prefs.codeCjkFont === null &&
		prefs.codeSize === TYPOGRAPHY_DEFAULTS.codeSize &&
		prefs.terminalFont === null &&
		prefs.terminalSize === TYPOGRAPHY_DEFAULTS.terminalSize &&
		!prefs.codeLigatures
	);
}

function Field({
	label,
	hint,
	wide = false,
	children,
}: {
	label: string;
	hint?: string;
	wide?: boolean;
	children: ReactNode;
}) {
	return (
		<div className={wide ? `${styles.field} ${styles.fieldWide}` : styles.field}>
			<div className={styles.fieldHead}>
				<span className={styles.fieldLabel}>{label}</span>
				{hint ? <span className={styles.fieldHint}>{hint}</span> : null}
			</div>
			<div className={styles.selectWrap}>{children}</div>
		</div>
	);
}

/**
 * PiWeb 原生排版设置：
 * 1. 实时预览 + 恢复默认
 * 2. 界面与对话（无衬线体系，默认统一主字体/中文字体，可展开分别设置）
 * 3. 代码与终端（等宽体系 + 终端字体覆写 + 代码连字开关）
 */
export function TypographyTable() {
	const { t } = useTypographyT();
	const [prefs, setPrefs] = useState<TypographyPrefs>(() => loadTypographyPrefs());
	const [splitSans, setSplitSans] = useState<boolean>(() => hasDistinctSans(loadTypographyPrefs()));
	const [catalog, setCatalog] = useState<SystemFontCatalog>(FALLBACK_FONT_CATALOG);

	useEffect(() => {
		const sync = () => {
			const next = loadTypographyPrefs();
			setPrefs(next);
			// 外部写入（storage 事件等）让界面与对话字体产生差异时，自动展开分别设置。
			if (hasDistinctSans(next)) setSplitSans(true);
		};
		sync();
		window.addEventListener(TYPOGRAPHY_CHANGED_EVENT, sync);
		const onStorage = (event: StorageEvent) => {
			if (event.key === null || event.key === "piweb.typography" || event.key === "piweb.fontSize" || event.key === "piweb.chatFontSize") {
				sync();
			}
		};
		window.addEventListener("storage", onStorage);
		return () => {
			window.removeEventListener(TYPOGRAPHY_CHANGED_EVENT, sync);
			window.removeEventListener("storage", onStorage);
		};
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		let cancelled = false;
		void (async () => {
			try {
				const response = await fetch("/api/fonts", { signal: controller.signal });
				if (!response.ok) return;
				const json = await response.json();
				if (cancelled || !json?.success || !json.data || typeof json.data !== "object") return;
				const data = json.data as Partial<SystemFontCatalog>;
				setCatalog({
					sans: Array.isArray(data.sans) && data.sans.length > 0 ? data.sans : FALLBACK_FONT_CATALOG.sans,
					cjk: Array.isArray(data.cjk) && data.cjk.length > 0 ? data.cjk : FALLBACK_FONT_CATALOG.cjk,
					mono: Array.isArray(data.mono) && data.mono.length > 0 ? data.mono : FALLBACK_FONT_CATALOG.mono,
					source: data.source === "host" ? "host" : "fallback",
				});
			} catch {
				// Silent fallback to curated system presets when /api/fonts is unavailable.
			}
		})();
		return () => {
			cancelled = true;
			controller.abort();
		};
	}, []);

	const updatePrefs = (patch: Partial<TypographyPrefs>) => {
		const next = saveTypographyPrefs(patch);
		setPrefs(next);
	};

	const resetAll = () => {
		const next = saveTypographyPrefs({
			uiFont: null,
			uiCjkFont: null,
			uiSize: TYPOGRAPHY_DEFAULTS.uiSize,
			proseFont: null,
			proseCjkFont: null,
			proseSize: TYPOGRAPHY_DEFAULTS.proseSize,
			codeFont: null,
			codeCjkFont: null,
			codeSize: TYPOGRAPHY_DEFAULTS.codeSize,
			terminalFont: null,
			terminalSize: TYPOGRAPHY_DEFAULTS.terminalSize,
			codeLigatures: false,
		});
		setPrefs(next);
		setSplitSans(false);
	};

	const toggleSplitSans = () => {
		if (!splitSans) {
			setSplitSans(true);
			return;
		}
		// 收起分别设置时，让对话字体与界面字体对齐，统一选择器才能准确反映两者。
		const next = saveTypographyPrefs({ proseFont: prefs.uiFont, proseCjkFont: prefs.uiCjkFont });
		setPrefs(next);
		setSplitSans(false);
	};

	const isDefault = isDefaultTypographyPrefs(prefs);

	const uiSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.uiSize.min, TYPOGRAPHY_BOUNDS.uiSize.max), []);
	const proseSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.proseSize.min, TYPOGRAPHY_BOUNDS.proseSize.max), []);
	const codeSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.codeSize.min, TYPOGRAPHY_BOUNDS.codeSize.max), []);
	const terminalSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.terminalSize.min, TYPOGRAPHY_BOUNDS.terminalSize.max), []);

	const uiSansOptions = buildFontOptions(t.systemSansFont, catalog.sans, prefs.uiFont);
	const proseSansOptions = buildFontOptions(t.systemSansFont, catalog.sans, prefs.proseFont);
	const uiCjkOptions = buildFontOptions(t.systemCjkFont, catalog.cjk, prefs.uiCjkFont);
	const proseCjkOptions = buildFontOptions(t.systemCjkFont, catalog.cjk, prefs.proseCjkFont);
	const monoOptions = buildFontOptions(t.systemMonoFont, catalog.mono, prefs.codeFont);
	const monoCjkOptions = buildFontOptions(t.systemCjkFont, catalog.cjk, prefs.codeCjkFont);
	const terminalFontOptions = buildFontOptions(t.codeFontOption, catalog.mono, prefs.terminalFont);

	const previewUiStyle: CSSProperties = {
		fontFamily: "var(--piweb-font-ui)",
		fontSize: "var(--dsh-content-font-size)",
	};
	const previewProseStyle: CSSProperties = {
		fontFamily: "var(--piweb-font-prose)",
		fontSize: "var(--piweb-chat-font-size)",
		lineHeight: 1.5,
	};
	const previewCodeStyle = {
		fontFamily: "var(--piweb-font-code)",
		fontSize: "var(--piweb-code-font-size)",
		fontVariantLigatures: "var(--piweb-code-ligatures, none)",
	} as CSSProperties;
	const previewTerminalStyle: CSSProperties = {
		fontFamily: "var(--piweb-font-terminal)",
		fontSize: "var(--piweb-terminal-font-size)",
	};

	return (
		<div
			className={styles.root}
			data-testid="typography-settings"
			role="region"
			aria-label={t.tableAriaLabel}
		>
			{/* Card 1 — Live preview + Reset defaults */}
			<div className={styles.card} data-testid="typography-preview">
				<div className={styles.previewHead}>
					<span className={styles.previewTitle}>
						<span className={styles.previewDot} aria-hidden="true" />
						{t.previewTitle}
					</span>
					<button
						type="button"
						className={styles.resetBtn}
						data-testid="typography-reset"
						disabled={isDefault}
						onClick={resetAll}
					>
						<IconRefreshOutline14 size={13} aria-hidden="true" />
						<span>{t.resetDefaults}</span>
					</button>
				</div>
				<div className={styles.previewBody}>
					<div className={styles.previewUiRow}>
						<span className={styles.previewUiBadge} data-testid="preview-ui-badge">
							{`${t.previewUiBadge} ${prefs.uiSize}px`}
						</span>
						<span className={styles.previewUiSample} style={previewUiStyle} data-testid="preview-ui-sample">
							{t.previewUiSample}
						</span>
					</div>
					<p className={styles.previewProseSample} style={previewProseStyle} data-testid="preview-prose-sample">
						{t.previewProseSample}
					</p>
					<div className={styles.previewMonoStrip} data-testid="preview-mono-strip">
						<code className={styles.previewCodeSample} style={previewCodeStyle} data-testid="preview-code-sample">
							{t.previewCodeSample}
						</code>
						<code className={styles.previewTerminalSample} style={previewTerminalStyle} data-testid="preview-terminal-sample">
							{t.previewTerminalSample}
						</code>
					</div>
				</div>
			</div>

			{/* Card 2 — UI & chat prose (sans-serif system) */}
			<div className={styles.card}>
				<div className={styles.cardHead}>
					<span className={styles.cardTitle}>{t.groupSansTitle}</span>
					<span className={styles.cardDesc}>{t.groupSansDesc}</span>
				</div>
				<div className={styles.cardBody}>
					{splitSans ? (
						<div className={styles.splitGrid} data-testid="typography-split-sans-grid">
							<Field label={t.uiFontLabel}>
								<SelectOption
									variant="compact"
									label={t.uiFontLabel}
									value={prefs.uiFont ?? ""}
									options={uiSansOptions}
									width={180}
									onChange={(v) => updatePrefs({ uiFont: v || null })}
								/>
							</Field>
							<Field label={t.uiCjkFontLabel}>
								<SelectOption
									variant="compact"
									label={t.uiCjkFontLabel}
									value={prefs.uiCjkFont ?? ""}
									options={uiCjkOptions}
									width={180}
									onChange={(v) => updatePrefs({ uiCjkFont: v || null })}
								/>
							</Field>
							<Field label={t.proseFontLabel}>
								<SelectOption
									variant="compact"
									label={t.proseFontLabel}
									value={prefs.proseFont ?? ""}
									options={proseSansOptions}
									width={180}
									onChange={(v) => updatePrefs({ proseFont: v || null })}
								/>
							</Field>
							<Field label={t.proseCjkFontLabel}>
								<SelectOption
									variant="compact"
									label={t.proseCjkFontLabel}
									value={prefs.proseCjkFont ?? ""}
									options={proseCjkOptions}
									width={180}
									onChange={(v) => updatePrefs({ proseCjkFont: v || null })}
								/>
							</Field>
						</div>
					) : (
						<div className={styles.grid}>
							<Field label={t.sansMainFont}>
								<SelectOption
									variant="compact"
									label={t.sansMainFont}
									value={prefs.uiFont ?? ""}
									options={uiSansOptions}
									width={180}
									onChange={(v) => updatePrefs({ uiFont: v || null, proseFont: v || null })}
								/>
							</Field>
							<Field label={t.colCjkFont}>
								<SelectOption
									variant="compact"
									label={t.colCjkFont}
									value={prefs.uiCjkFont ?? ""}
									options={uiCjkOptions}
									width={180}
									onChange={(v) => updatePrefs({ uiCjkFont: v || null, proseCjkFont: v || null })}
								/>
							</Field>
						</div>
					)}

					<div className={styles.grid}>
						<Field label={t.uiSizeLabel} hint={t.uiSizeHint}>
							<SelectOption
								variant="compact"
								label={t.uiSizeLabel}
								value={String(prefs.uiSize)}
								options={uiSizeOptions}
								width={96}
								onChange={(v) => updatePrefs({ uiSize: Number(v) })}
							/>
						</Field>
						<Field label={t.proseSizeLabel} hint={t.proseSizeHint}>
							<SelectOption
								variant="compact"
								label={t.proseSizeLabel}
								value={String(prefs.proseSize)}
								options={proseSizeOptions}
								width={96}
								onChange={(v) => updatePrefs({ proseSize: Number(v) })}
							/>
						</Field>
					</div>

					<button
						type="button"
						className={styles.disclosure}
						aria-expanded={splitSans}
						data-testid="typography-split-sans"
						onClick={toggleSplitSans}
					>
						<span className={styles.disclosureChevron} data-open={splitSans ? "true" : undefined} aria-hidden="true">
							<IconChevronDown14 size={14} />
						</span>
						<span>{t.splitSansToggle}</span>
					</button>
				</div>
			</div>

			{/* Card 3 — Code & terminal (monospace system) */}
			<div className={styles.card}>
				<div className={styles.cardHead}>
					<span className={styles.cardTitle}>{t.groupMonoTitle}</span>
					<span className={styles.cardDesc}>{t.groupMonoDesc}</span>
				</div>
				<div className={styles.cardBody}>
					<div className={styles.grid}>
						<Field label={t.monoCodeFont}>
							<SelectOption
								variant="compact"
								label={t.monoCodeFont}
								value={prefs.codeFont ?? ""}
								options={monoOptions}
								width={180}
								onChange={(v) => updatePrefs({ codeFont: v || null })}
							/>
						</Field>
						<Field label={t.monoCjkFont}>
							<SelectOption
								variant="compact"
								label={t.monoCjkFont}
								value={prefs.codeCjkFont ?? ""}
								options={monoCjkOptions}
								width={180}
								onChange={(v) => updatePrefs({ codeCjkFont: v || null })}
							/>
						</Field>
					</div>

					<div className={styles.grid}>
						<Field label={t.codeSizeLabel} hint={t.codeSizeHint}>
							<SelectOption
								variant="compact"
								label={t.codeSizeLabel}
								value={String(prefs.codeSize)}
								options={codeSizeOptions}
								width={96}
								onChange={(v) => updatePrefs({ codeSize: Number(v) })}
							/>
						</Field>
						<Field label={t.terminalSizeLabel} hint={t.terminalSizeHint}>
							<SelectOption
								variant="compact"
								label={t.terminalSizeLabel}
								value={String(prefs.terminalSize)}
								options={terminalSizeOptions}
								width={96}
								onChange={(v) => updatePrefs({ terminalSize: Number(v) })}
							/>
						</Field>
					</div>

					<div className={styles.grid}>
						<Field label={t.terminalFontLabel} hint={t.terminalFontHint} wide>
							<SelectOption
								variant="compact"
								label={t.terminalFontLabel}
								value={prefs.terminalFont ?? ""}
								options={terminalFontOptions}
								width={200}
								onChange={(v) => updatePrefs({ terminalFont: v || null })}
							/>
						</Field>
					</div>

					<div className={styles.ligaturesRow}>
						<div className={styles.ligaturesMeta}>
							<div className={styles.ligaturesTitleLine}>
								<span className={styles.ligaturesLabel}>{t.codeLigatures}</span>
								<code className={styles.ligaturesSample} aria-hidden="true">=&gt; !=</code>
							</div>
							<span className={styles.ligaturesDesc}>{t.codeLigaturesDesc}</span>
						</div>
						<button
							type="button"
							role="switch"
							aria-label={t.codeLigatures}
							aria-checked={prefs.codeLigatures}
							data-on={prefs.codeLigatures ? "true" : undefined}
							className="liq-sw flex-none"
							onClick={() => updatePrefs({ codeLigatures: !prefs.codeLigatures })}
						>
							<span className="liq-thumb" />
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
