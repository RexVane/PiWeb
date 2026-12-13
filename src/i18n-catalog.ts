import { BASE_DICTS, localizeApiErrorFromDict, type Dict } from "@/i18n-base";
import { ja } from "@/i18n-locales/ja";
import { ru } from "@/i18n-locales/ru";
import { zhHant } from "@/i18n-locales/zh-Hant";
import type { Lang } from "@/lib/lang";

/** Full 5-language catalog for tests and complete server/tooling lookups. */
export const TRANSLATIONS: Record<Lang, Dict> = {
	zh: BASE_DICTS.zh,
	en: BASE_DICTS.en,
	ja,
	ru,
	"zh-Hant": zhHant,
};

export function localizeApiError(lang: Lang, errorCode: string | undefined, fallback?: string): string {
	return localizeApiErrorFromDict(TRANSLATIONS[lang], errorCode, fallback);
}
