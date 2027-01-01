// @vitest-environment jsdom
/**
 * 用量页私有词典的 5 语对称性 + 新增键的具体文案。
 *
 * 类型层面 `Record<UsageKey, string>` 已经挡住漏译，但那只在编译期生效；
 * 这里再从运行时兜一层：五个语种的键集合必须完全一致、没有空串，
 * 新增的「小时兜底格式」与「套餐额度失败原因」必须有真实文案。
 */
import { describe, expect, it } from "vitest";
import { USAGE_DICTS, fill, type UsageDict } from "@/i18n-usage";

const LANGS = ["zh", "en", "zh-Hant", "ja", "ru"] as const;

function dictOf(lang: (typeof LANGS)[number]): UsageDict {
	const dict = USAGE_DICTS[lang];
	if (!dict) throw new Error(`缺少 ${lang} 词典`);
	return dict as UsageDict;
}

describe("用量词典 5 语对称性", () => {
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

	it("小时兜底格式按语种给出对应写法", () => {
		expect(fill(dictOf("zh").uHourLabel, { h: 14 })).toBe("14时");
		expect(fill(dictOf("en").uHourLabel, { h: 14 })).toBe("14:00");
		expect(fill(dictOf("zh-Hant").uHourLabel, { h: 14 })).toBe("14時");
		expect(fill(dictOf("ja").uHourLabel, { h: 14 })).toBe("14時");
		expect(fill(dictOf("ru").uHourLabel, { h: 14 })).toBe("14:00");
	});

	it("套餐额度的三种失败原因各有独立文案，且互不相同", () => {
		for (const lang of LANGS) {
			const dict = dictOf(lang);
			const reasons = [dict.uPlanErrorNotQuota, dict.uPlanErrorNoWindows, dict.uPlanErrorRequestFailed];
			expect(new Set(reasons).size, lang).toBe(3);
			for (const reason of reasons) expect(reason.trim(), lang).not.toBe("");
		}
	});
});
