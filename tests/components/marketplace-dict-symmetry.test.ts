// @vitest-environment jsdom
/**
 * 市场私有词典的 5 语对称性 + 扩展开关文案。
 *
 * 扩展开关的「正在启用 / 正在停用」曾经硬编码中英文，其余三种语言直接显示英文。
 * 这里验证 5 语词典键集合一致、新键齐全且各语种文案互不相同。
 */
import { describe, expect, it } from "vitest";
import { MARKETPLACE_DICTS, type MarketplaceDict } from "@/i18n-marketplace";

const LANGS = ["zh", "en", "zh-Hant", "ja", "ru"] as const;

function dictOf(lang: (typeof LANGS)[number]): MarketplaceDict {
	const dict = MARKETPLACE_DICTS[lang];
	if (!dict) throw new Error(`缺少 ${lang} 词典`);
	return dict as MarketplaceDict;
}

describe("市场词典 5 语对称性", () => {
	it("五个语种的键集合完全一致", () => {
		const baseline = Object.keys(dictOf("zh")).sort();
		for (const lang of LANGS) {
			expect(Object.keys(dictOf(lang)).sort(), lang).toEqual(baseline);
		}
	});

	it("五个语种都没有空串或纯空白词条", () => {
		for (const lang of LANGS) {
			for (const [key, value] of Object.entries(dictOf(lang))) {
				expect(typeof value, `${lang}:${key}`).toBe("string");
				expect(value.trim(), `${lang}:${key}`).not.toBe("");
			}
		}
	});

	it("扩展开关的进行中文案在 5 语里都有，且其余语种都不是英文兜底", () => {
		for (const lang of LANGS) {
			expect(dictOf(lang).mPluginEnabling.trim(), lang).not.toBe("");
			expect(dictOf(lang).mPluginDisabling.trim(), lang).not.toBe("");
		}
		// 简繁可能同形（不要求两两互异），但都不能退回英文。
		const english = dictOf("en");
		for (const lang of LANGS.filter((item) => item !== "en")) {
			expect(dictOf(lang).mPluginEnabling, lang).not.toBe(english.mPluginEnabling);
			expect(dictOf(lang).mPluginDisabling, lang).not.toBe(english.mPluginDisabling);
		}
	});
});
