"use client";

import { useMemo } from "react";
import { useI18n } from "@/i18n";
import type { Lang } from "@/lib/lang";

export interface ModuleDicts<M extends Record<string, string>> {
	zh: M;
	en: M;
	"zh-Hant"?: Partial<M>;
	ja?: Partial<M>;
	ru?: Partial<M>;
}

/**
 * 模块私有词典合并到全局词典上（互不覆盖，避免并行改动 i18n-base.ts 冲突）。
 * 未提供小语种的词条自动回落英文，再回落中文全局词条。
 */
export function useModuleT<M extends Record<string, string>>(dicts: ModuleDicts<M>) {
	const { t: base, lang, setLang } = useI18n();
	return useMemo(() => {
		const local: Record<string, string> = lang === "zh" ? dicts.zh : lang === "en" ? dicts.en : { ...dicts.en, ...(dicts[lang] ?? {}) };
		const t = { ...base, ...local } as typeof base & M;
		return { t, lang: lang as Lang, setLang };
	}, [base, lang, setLang, dicts]);
}
