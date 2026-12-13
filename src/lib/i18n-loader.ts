import { BASE_DICTS, type Dict } from "@/i18n-base";
import type { Lang } from "@/lib/lang";

const loadedDicts: Partial<Record<Lang, Dict>> = {
	zh: BASE_DICTS.zh,
	en: BASE_DICTS.en,
};
const pendingDicts = new Map<Lang, Promise<Dict>>();

export function cachedLocaleDict(lang: Lang): Dict | undefined {
	return loadedDicts[lang];
}

export function seedLocaleDict(lang: Lang, dict: Dict): void {
	if (!loadedDicts[lang]) loadedDicts[lang] = dict;
}

export async function loadLocaleDict(lang: Lang): Promise<Dict> {
	const cached = loadedDicts[lang];
	if (cached) return cached;
	const pending = pendingDicts.get(lang);
	if (pending) return pending;
	const promise = (async () => {
		let dict: Dict;
		switch (lang) {
			case "ja":
				dict = (await import("@/i18n-locales/ja")).ja;
				break;
			case "ru":
				dict = (await import("@/i18n-locales/ru")).ru;
				break;
			case "zh-Hant":
				dict = (await import("@/i18n-locales/zh-Hant")).zhHant;
				break;
			case "en":
				dict = BASE_DICTS.en;
				break;
			default:
				dict = BASE_DICTS.zh;
				break;
		}
		loadedDicts[lang] = dict;
		return dict;
	})().finally(() => {
		if (pendingDicts.get(lang) === promise) pendingDicts.delete(lang);
	});
	pendingDicts.set(lang, promise);
	return promise;
}
