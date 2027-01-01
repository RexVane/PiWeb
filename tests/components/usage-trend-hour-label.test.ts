// @vitest-environment jsdom
/**
 * 用量趋势图的小时刻度不再硬编码中文。
 *
 * 桶自带标签时按界面语言本地化没问题，但桶缺标签时曾直接拼 `${index}时`：
 * 英文 / 俄文界面会先出现中文再被 localizeHourLabel 兜一遍，纯属硬编码。
 * 现在兜底走词典键 uHourLabel，5 语各有各的写法。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

describe("用量趋势图的小时刻度", () => {
	it("缺标签时走词典的 uHourLabel，源码里不再出现硬编码的中文「时」模板", () => {
		const source = read("src/components/usage/UsageTrendChart.tsx");
		expect(source).toContain("t.uHourLabel");
		expect(source).not.toContain("${index}时");
		expect(source).not.toMatch(/`\$\{[^}]+\}时`/);
	});
});
