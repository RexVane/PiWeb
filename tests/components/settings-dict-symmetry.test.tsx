// @vitest-environment jsdom
/**
 * 设置 v2 私有词典的 5 语对称性 + 快捷键说明与真实行为一致。
 *
 * 两条说明曾经与实现对不上：
 * - `↑` 实际是「打开最近一条待发消息的编辑器」（editLatestQueued → startQueueEdit），
 *   文案却写「取回最近一条排队消息」。
 * - `Ctrl/⌘+Shift+V` 实际有两条行为（没有粘贴气泡时按纯文本插入；有气泡时把刚粘贴的
 *   链接转成纯文本），文案却只写了「粘贴链接时转为纯文本」。
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ShortcutsSection } from "@/components/settings/sections/ShortcutsSection";
import { SETTINGS_V2_DICTS, type SettingsV2Dict } from "@/components/settings/sections/i18n-settings-v2";

const LANGS = ["zh", "en", "zh-Hant", "ja", "ru"] as const;

function dictOf(lang: (typeof LANGS)[number]): SettingsV2Dict {
	const dict = SETTINGS_V2_DICTS[lang];
	if (!dict) throw new Error(`缺少 ${lang} 词典`);
	return dict as SettingsV2Dict;
}

afterEach(() => cleanup());

describe("设置 v2 词典 5 语对称性", () => {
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

	it("↑ 的说明是「编辑最近一条待发消息」而不是「取回排队消息」", () => {
		expect(dictOf("zh").s2ShortcutRestoreQueued).toBe("编辑最近一条待发消息");
		expect(dictOf("en").s2ShortcutRestoreQueued).toBe("Edit latest queued message");
		expect(dictOf("zh-Hant").s2ShortcutRestoreQueued).toContain("編輯");
		expect(dictOf("ja").s2ShortcutRestoreQueued).toContain("編集");
		expect(dictOf("ru").s2ShortcutRestoreQueued.toLowerCase()).toContain("измен");
	});

	it("Ctrl/⌘+Shift+V 的说明覆盖「纯文本粘贴」与「刚粘贴的链接转纯文本」两种行为", () => {
		expect(dictOf("zh").s2ShortcutLinkPlain).toBe("纯文本粘贴（或将刚粘贴的链接转为纯文本）");
		expect(dictOf("en").s2ShortcutLinkPlain).toBe("Paste as plain text (or convert just-pasted link)");
		for (const lang of LANGS) {
			const text = dictOf(lang).s2ShortcutLinkPlain;
			expect(text.trim(), lang).not.toBe("");
			expect(text, lang).not.toMatch(/^Paste a link as plain text$/);
		}
	});

	it("快捷键面板渲染的是修正后的说明", () => {
		render(<ShortcutsSection />);
		expect(screen.getByText("编辑最近一条待发消息")).toBeTruthy();
		expect(screen.getByText("纯文本粘贴（或将刚粘贴的链接转为纯文本）")).toBeTruthy();
		expect(screen.queryByText("取回最近一条排队消息")).toBeNull();
		expect(screen.queryByText("粘贴链接时转为纯文本")).toBeNull();
	});
});
