"use client";

import { safeLocalStorage } from "@/lib/browser-storage";

/**
 * 界面语言：简体中文、繁體中文、English、日本語、Русский。偏好存 safeLocalStorage。
 * 简体/英文内联在基础包，其余语种由服务端首屏透传或浏览器切换时按需动态加载，避免把全语种词典打进首页根包。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { BASE_DICTS, localizeApiErrorFromDict, type Dict } from "@/i18n-base";
import { cachedLocaleDict, loadLocaleDict, seedLocaleDict } from "@/lib/i18n-loader";
import { htmlLangOf, isLang, type Lang } from "@/lib/lang";

export type { Dict, Lang };
export { LANGUAGES, htmlLangOf, isLang } from "@/lib/lang";

/** Exposed for component tests asserting Chinese/English copy without bundling all lazy locales. */
export const TRANSLATIONS: Record<"zh" | "en", Dict> = BASE_DICTS;

export function localizeApiError(lang: Lang, errorCode: string | undefined, fallback?: string): string {
	const dict = cachedLocaleDict(lang) ?? (lang === "zh-Hant" ? BASE_DICTS.zh : BASE_DICTS.en);
	return localizeApiErrorFromDict(dict, errorCode, fallback);
}

interface I18nCtx {
	lang: Lang;
	setLang: (l: Lang) => void;
	t: Dict;
}

const DEFAULT_CONTEXT: I18nCtx = { lang: "zh", setLang: () => {}, t: BASE_DICTS.zh };
const Ctx = createContext<I18nCtx>(DEFAULT_CONTEXT);

export function I18nProvider({
	children,
	initialLang,
	initialDict,
}: {
	children: React.ReactNode;
	initialLang?: Lang;
	initialDict?: Dict;
}) {
	const inherited = useContext(Ctx);
	const ownsContext = initialLang !== undefined || inherited === DEFAULT_CONTEXT;
	if (initialLang && initialDict) {
		seedLocaleDict(initialLang, initialDict);
	}
	// The server and first browser render use exactly the same serialized value.
	const [lang, setLangState] = useState<Lang>(initialLang ?? inherited.lang);
	const [dictRevision, setDictRevision] = useState(0);

	useEffect(() => {
		if (!ownsContext || initialLang !== undefined) return;
		const saved = safeLocalStorage.getItem("piweb.lang");
		if (isLang(saved)) {
			setLangState(saved);
			document.cookie = `piweb.lang=${saved}; Path=/; Max-Age=31536000; SameSite=Strict`;
		}
	}, [ownsContext, initialLang]);

	useEffect(() => {
		if (!ownsContext) return;
		document.documentElement.lang = htmlLangOf(lang);
		if (cachedLocaleDict(lang)) return;
		let alive = true;
		void loadLocaleDict(lang).then(() => {
			if (alive) setDictRevision((v) => v + 1);
		});
		return () => {
			alive = false;
		};
	}, [lang, ownsContext]);

	const setLang = useCallback((l: Lang) => {
		setLangState(l);
		safeLocalStorage.setItem("piweb.lang", l);
		document.cookie = `piweb.lang=${l}; Path=/; Max-Age=31536000; SameSite=Strict`;
	}, []);

	const fallbackDict = lang === "zh-Hant" || lang === "zh" ? BASE_DICTS.zh : BASE_DICTS.en;
	const resolvedDict = cachedLocaleDict(lang)
		?? (lang === initialLang && initialDict ? initialDict : undefined)
		?? fallbackDict;
	const contextValue = useMemo(
		() => ({ lang, setLang, t: resolvedDict }),
		// dictRevision forces downstream consumers to re-read once a lazy locale finishes loading
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[lang, setLang, resolvedDict, dictRevision],
	);
	return ownsContext ? <Ctx.Provider value={contextValue}>{children}</Ctx.Provider> : <>{children}</>;
}

export function useI18n(): I18nCtx {
	return useContext(Ctx);
}
