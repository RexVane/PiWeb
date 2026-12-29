import { describe, expect, it } from "vitest";
import { localizeApiError as localizeRuntimeApiError } from "@/i18n";
import { BASE_DICTS, localizeApiErrorFromDict, type Dict } from "@/i18n-base";
import { ja } from "@/i18n-locales/ja";
import { ru } from "@/i18n-locales/ru";
import { zhHant } from "@/i18n-locales/zh-Hant";
import { loadLocaleDict } from "@/lib/i18n-loader";
import { LANGUAGES, htmlLangOf, isLang, type Lang } from "@/lib/lang";

const TRANSLATIONS: Record<Lang, Dict> = {
	zh: BASE_DICTS.zh,
	en: BASE_DICTS.en,
	ja,
	ru,
	"zh-Hant": zhHant,
};

function localizeApiError(lang: Lang, errorCode: string | undefined, fallback?: string): string {
	return localizeApiErrorFromDict(TRANSLATIONS[lang], errorCode, fallback);
}

describe("localizeApiError", () => {
	it("localizes supported API errors in all five languages", () => {
		const codes = [
			"INVALID_JSON", "VALIDATION_ERROR", "OUT_OF_WORKSPACE", "NOT_FOUND", "NOT_A_FILE",
			"FILE_NOT_FOUND", "IS_DIRECTORY", "QUEUE_CHANGED", "QUEUE_EDIT_UNSUPPORTED", "ENOENT",
			"EACCES", "EPERM", "ELOCKED", "EBUSY", "ENOSPC", "ETIMEDOUT", "REQUEST_FAILED", "TRASH_UNAVAILABLE", "SESSION_NOT_ARCHIVED",
		];
		for (const { value: lang } of LANGUAGES) {
			for (const code of codes) {
				const message = localizeApiError(lang, code, "__fallback__");
				expect(message, `${lang}:${code}`).not.toBe("__fallback__");
				expect(message, `${lang}:${code}`).not.toBe("");
			}
			expect(localizeApiError(lang, "NOT_FOUND")).toBe(TRANSLATIONS[lang].apiErrorEnoent);
			expect(localizeApiError(lang, "FILE_NOT_FOUND")).toBe(TRANSLATIONS[lang].apiErrorEnoent);
			expect(localizeApiError(lang, "IS_DIRECTORY")).toBe(TRANSLATIONS[lang].apiErrorNotAFile);
		}
		expect(localizeRuntimeApiError("zh", "ENOENT")).toBe(TRANSLATIONS.zh.apiErrorEnoent);
		expect(localizeRuntimeApiError("en", "ENOENT")).toBe(TRANSLATIONS.en.apiErrorEnoent);
	});

	it("prefers the mapped message over the server message", () => {
		expect(localizeApiError("en", "ENOENT", "请求的资源不存在。")).toBe("The requested resource does not exist.");
		expect(localizeApiError("zh", "ENOENT", "请求的资源不存在。")).toBe("请求的资源不存在。");
		expect(localizeApiError("en", "VALIDATION_ERROR", "请求参数无效，请检查后重试。")).toContain("parameters are invalid");
	});

	it("falls back to the original server message for unknown codes", () => {
		expect(localizeApiError("en", "GROWTH_NOT_A_REPO", "该目录不是 Git 仓库。")).toBe("该目录不是 Git 仓库。");
		expect(localizeApiError("en", undefined, "服务器返回的消息")).toBe("服务器返回的消息");
		expect(localizeApiError("zh", "CUSTOM_CODE", "自定义消息")).toBe("自定义消息");
	});

	it("falls back to the localized generic text without a code or message", () => {
		expect(localizeApiError("zh", undefined)).toBe("请求失败，请重试。");
		expect(localizeApiError("en", "UNKNOWN")).toBe("Request failed. Please try again.");
		expect(localizeApiError("en", "UNKNOWN", "  ")).toBe("Request failed. Please try again.");
	});
});

describe("language catalog", () => {
	it("offers English, Simplified/Traditional Chinese, Japanese and Russian", () => {
		expect(LANGUAGES.map((language) => language.value)).toEqual(["zh", "zh-Hant", "en", "ja", "ru"]);
		expect(LANGUAGES.every((language) => language.label.trim().length > 0)).toBe(true);
	});

	it("validates saved language values and maps them to <html lang>", () => {
		expect(isLang("zh-Hant")).toBe(true);
		expect(isLang("ja")).toBe(true);
		expect(isLang("ru")).toBe(true);
		expect(isLang("pt-BR")).toBe(false);
		expect(isLang(undefined)).toBe(false);
		expect(htmlLangOf("zh")).toBe("zh-CN");
		expect(htmlLangOf("zh-Hant")).toBe("zh-Hant");
		expect(htmlLangOf("en")).toBe("en");
		expect(htmlLangOf("ja")).toBe("ja");
		expect(htmlLangOf("ru")).toBe("ru");
	});
});

describe("translation dictionaries", () => {
	const source = TRANSLATIONS.zh;
	const placeholders = (value: string) => [...value.matchAll(/\{[a-zA-Z0-9_]+\}/g)].map((match) => match[0]).sort();

	it("have identical key sets and non-empty values in every language", () => {
		const expectedKeys = Object.keys(source).sort();
		for (const { value: lang } of LANGUAGES) {
			const dict = TRANSLATIONS[lang];
			expect(Object.keys(dict).sort(), lang).toEqual(expectedKeys);
			for (const key of expectedKeys) {
				expect(dict[key as keyof typeof dict], `${lang}:${key}`).toBeTruthy();
			}
		}
	});

	it("keep every {placeholder} of the Chinese source in each translation", () => {
		for (const { value: lang } of LANGUAGES) {
			const dict = TRANSLATIONS[lang];
			for (const key of Object.keys(source) as Array<keyof typeof source>) {
				expect(placeholders(dict[key]), `${lang}:${key}`).toEqual(placeholders(source[key]));
			}
		}
	});

	it("actually translate the API error strings instead of copying Chinese", () => {
		for (const lang of ["en", "ja", "ru", "zh-Hant"] as const) {
			const dict = TRANSLATIONS[lang];
			expect(dict.apiErrorRequestFailed).not.toBe(source.apiErrorRequestFailed);
			expect(dict.settings).not.toBe(source.settings);
		}
	});

	it("lazy-loads every locale dictionary dynamically on demand", async () => {
		for (const { value: lang } of LANGUAGES) {
			const loaded = await loadLocaleDict(lang);
			expect(loaded).toEqual(TRANSLATIONS[lang]);
		}
	});
});
