"use client";

import { useEffect, useMemo, useState } from "react";
import { useTypographyT } from "@/i18n-typography";
import { clientFetch as fetch } from "@/lib/client-fetch";
import { loadTypographyPrefs, saveTypographyPrefs } from "@/lib/theme";
import {
	TYPOGRAPHY_BOUNDS,
	TYPOGRAPHY_CHANGED_EVENT,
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

/**
 * Kettu-style 4x3 typography control table:
 * 4 tiers (UI / Prose / Code / Terminal) x 3 columns (Font / CJK Font / Size),
 * plus a compact code-ligatures toggle row below.
 */
export function TypographyTable() {
	const { t } = useTypographyT();
	const [prefs, setPrefs] = useState<TypographyPrefs>(() => loadTypographyPrefs());
	const [catalog, setCatalog] = useState<SystemFontCatalog>(FALLBACK_FONT_CATALOG);

	useEffect(() => {
		const sync = () => setPrefs(loadTypographyPrefs());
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

	const uiSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.uiSize.min, TYPOGRAPHY_BOUNDS.uiSize.max), []);
	const proseSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.proseSize.min, TYPOGRAPHY_BOUNDS.proseSize.max), []);
	const codeSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.codeSize.min, TYPOGRAPHY_BOUNDS.codeSize.max), []);
	const terminalSizeOptions = useMemo(() => buildSizeOptions(TYPOGRAPHY_BOUNDS.terminalSize.min, TYPOGRAPHY_BOUNDS.terminalSize.max), []);

	type TableRow = {
		key: "ui" | "prose" | "code" | "terminal";
		label: string;
		fontValue: string;
		fontOptions: Array<{ value: string; label: string }>;
		onFontChange: (v: string) => void;
		cjk:
			| { kind: "select"; value: string; options: Array<{ value: string; label: string }>; onChange: (v: string) => void }
			| { kind: "static"; label: string };
		sizeValue: string;
		sizeOptions: Array<{ value: string; label: string }>;
		onSizeChange: (v: string) => void;
	};

	const rows: TableRow[] = [
		{
			key: "ui",
			label: t.rowUi,
			fontValue: prefs.uiFont ?? "",
			fontOptions: buildFontOptions(t.themeFont, catalog.sans, prefs.uiFont),
			onFontChange: (v) => updatePrefs({ uiFont: v || null }),
			cjk: {
				kind: "select",
				value: prefs.uiCjkFont ?? "",
				options: buildFontOptions(t.systemCjkFont, catalog.cjk, prefs.uiCjkFont),
				onChange: (v) => updatePrefs({ uiCjkFont: v || null }),
			},
			sizeValue: String(prefs.uiSize),
			sizeOptions: uiSizeOptions,
			onSizeChange: (v) => updatePrefs({ uiSize: Number(v) }),
		},
		{
			key: "prose",
			label: t.rowProse,
			fontValue: prefs.proseFont ?? "",
			fontOptions: buildFontOptions(t.themeFont, catalog.sans, prefs.proseFont),
			onFontChange: (v) => updatePrefs({ proseFont: v || null }),
			cjk: {
				kind: "select",
				value: prefs.proseCjkFont ?? "",
				options: buildFontOptions(t.systemCjkFont, catalog.cjk, prefs.proseCjkFont),
				onChange: (v) => updatePrefs({ proseCjkFont: v || null }),
			},
			sizeValue: String(prefs.proseSize),
			sizeOptions: proseSizeOptions,
			onSizeChange: (v) => updatePrefs({ proseSize: Number(v) }),
		},
		{
			key: "code",
			label: t.rowCode,
			fontValue: prefs.codeFont ?? "",
			fontOptions: buildFontOptions(t.themeFont, catalog.mono, prefs.codeFont),
			onFontChange: (v) => updatePrefs({ codeFont: v || null }),
			cjk: {
				kind: "select",
				value: prefs.codeCjkFont ?? "",
				options: buildFontOptions(t.systemCjkFont, catalog.cjk, prefs.codeCjkFont),
				onChange: (v) => updatePrefs({ codeCjkFont: v || null }),
			},
			sizeValue: String(prefs.codeSize),
			sizeOptions: codeSizeOptions,
			onSizeChange: (v) => updatePrefs({ codeSize: Number(v) }),
		},
		{
			key: "terminal",
			label: t.rowTerminal,
			fontValue: prefs.terminalFont ?? "",
			fontOptions: buildFontOptions(t.codeFontOption, catalog.mono, prefs.terminalFont),
			onFontChange: (v) => updatePrefs({ terminalFont: v || null }),
			cjk: { kind: "static", label: t.sameAsCode },
			sizeValue: String(prefs.terminalSize),
			sizeOptions: terminalSizeOptions,
			onSizeChange: (v) => updatePrefs({ terminalSize: Number(v) }),
		},
	];

	return (
		<div className={styles.root}>
			<div className={styles.card}>
				<div className={styles.tableScroll}>
					<table className={styles.table} aria-label={t.tableAriaLabel}>
						<colgroup>
							<col className={styles.colLabel} />
							<col className={styles.colFont} />
							<col className={styles.colCjk} />
							<col className={styles.colSize} />
						</colgroup>
						<thead>
							<tr className={styles.theadRow}>
								<th scope="col" />
								<th scope="col">{t.colFont}</th>
								<th scope="col">{t.colCjkFont}</th>
								<th scope="col">{t.colSize}</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((row) => (
								<tr key={row.key} className={styles.bodyRow}>
									<th scope="row" className={styles.rowLabel}>
										{row.label}
									</th>
									<td className={styles.cell}>
										<div className={styles.selectWrap}>
											<SelectOption
												variant="compact"
												label={`${row.label} ${t.colFont}`}
												value={row.fontValue}
												options={row.fontOptions}
												width={180}
												onChange={row.onFontChange}
											/>
										</div>
									</td>
									<td className={styles.cell}>
										{row.cjk.kind === "static" ? (
											<span className={styles.staticCjk}>{row.cjk.label}</span>
										) : (
											<div className={styles.selectWrap}>
												<SelectOption
													variant="compact"
													label={`${row.label} ${t.colCjkFont}`}
													value={row.cjk.value}
													options={row.cjk.options}
													width={180}
													onChange={row.cjk.onChange}
												/>
											</div>
										)}
									</td>
									<td className={styles.cellLast}>
										<div className={styles.selectWrap}>
											<SelectOption
												variant="compact"
												label={`${row.label} ${t.colSize}`}
												value={row.sizeValue}
												options={row.sizeOptions}
												width={88}
												onChange={row.onSizeChange}
											/>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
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
	);
}
