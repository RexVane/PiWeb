/**
 * /skill:name 展开的识别：pi 会把 SKILL.md 正文展开成一整段提示词（见 lib/chat/skill-expansion），
 * 用户打的正文接在 `</skill>` 之后，与技能正文同属一条用户消息。这里盯三件事：
 *   - 真的展开能认出来（名称、参数都对）；
 *   - 界面只显示技能名 + 参数，SKILL.md 正文不进界面；
 *   - 普通消息不会被误判——正文里恰好提到 <skill 字样、半截内容（没有闭合标签）都要放过。
 */
import { describe, expect, it } from "vitest";
import { parseExpandedSkill, promptTitleText } from "@/lib/chat/skill-expansion";

const expanded = (name: string, body = "正文内容", base = "/Users/x/.agents/skills") =>
	`<skill name="${name}" location="${base}/${name}/SKILL.md">\nReferences are relative to ${base}/${name}.\n\n${body}\n</skill>`;

describe("parseExpandedSkill", () => {
	it(" recognises an expanded skill and returns its name", () => {
		expect(parseExpandedSkill(expanded("computer-use"))).toEqual({ name: "computer-use", args: "" });
	});

	it("keeps the arguments pi appends after the skill block", () => {
		// 有参数时展开结果形如 `<skill ...>…</skill>\n\n参数`；参数要显示（Claude Code 里它是技能调用的入参）
		const withArgs = `${expanded("pdf-tools")}\n\nextract report.pdf`;
		expect(parseExpandedSkill(withArgs)).toEqual({ name: "pdf-tools", args: "extract report.pdf" });
	});

	it("keeps multi-line arguments intact", () => {
		const withArgs = `${expanded("pdf-tools")}\n\n第一行\n第二行`;
		expect(parseExpandedSkill(withArgs)?.args).toBe("第一行\n第二行");
	});

	it("tolerates leading whitespace", () => {
		expect(parseExpandedSkill(`\n\n  ${expanded("pdf-tools")}`)).toEqual({ name: "pdf-tools", args: "" });
	});

	it("does not treat ordinary messages as skills", () => {
		expect(parseExpandedSkill("帮我看看 <skill name=\"x\"> 这个标签")).toBeNull();
		expect(parseExpandedSkill("普通提问")).toBeNull();
		expect(parseExpandedSkill("")).toBeNull();
	});

	it("requires a closing tag so a half-streamed block is not shown as a chip", () => {
		expect(parseExpandedSkill('<skill name="pdf-tools" location="/tmp/SKILL.md">\n正文还没写完')).toBeNull();
	});

	it("requires a name attribute", () => {
		expect(parseExpandedSkill('<skill location="/tmp/SKILL.md">\n正文\n</skill>')).toBeNull();
	});
});

describe("promptTitleText", () => {
	it("turns an expanded skill back into what the user typed", () => {
		// 会话列表、窗口标题、增长树轮次标题都拿它：不能露出 <skill name=…> 和 SKILL.md 正文
		expect(promptTitleText(expanded("pdf-tools"))).toBe("/skill:pdf-tools");
		expect(promptTitleText(`${expanded("pdf-tools")}\n\nextract report.pdf`)).toBe("/skill:pdf-tools extract report.pdf");
	});

	it("returns ordinary text unchanged", () => {
		expect(promptTitleText("普通提问")).toBe("普通提问");
		expect(promptTitleText("帮我看看 <skill name=\"x\"> 这个标签")).toBe("帮我看看 <skill name=\"x\"> 这个标签");
	});

	it("strips leading kettu-guide / kettu-memory wrappers to reveal the real prompt", () => {
		const text = [
			"<kettu-guide>You are working in Kettu.\n<kettu-memory>\n- [piweb] 偏好\n</kettu-memory>\n</kettu-guide>",
			"<kettu-memory>\n- [global] 用户偏好\n</kettu-memory>",
			"",
			"帮我实现 Agent 4 的三个修复",
		].join("\n");
		expect(promptTitleText(text)).toBe("帮我实现 Agent 4 的三个修复");
	});

	it("strips multiple stacked uppercase wrapper blocks", () => {
		const text = [
			"<CONTEXT_SUMMARY>\n摘要正文\n</CONTEXT_SUMMARY>",
			"<SYSTEM_MESSAGE>\n系统提示\n</SYSTEM_MESSAGE>",
			"真实提问内容",
		].join("\n");
		expect(promptTitleText(text)).toBe("真实提问内容");
	});

	it("preserves skill commands after wrapper stripping", () => {
		const text = `<kettu-guide>指引正文</kettu-guide>\n${expanded("pdf-tools")}\n\nextract report.pdf`;
		expect(promptTitleText(text)).toBe("/skill:pdf-tools extract report.pdf");
		expect(promptTitleText(expanded("pdf-tools"))).toBe("/skill:pdf-tools");
	});

	it("falls back safely when the entire text is wrapper blocks", () => {
		const wrapped = "<kettu-guide>指引正文</kettu-guide>\n<kettu-memory>记忆条目</kettu-memory>";
		expect(promptTitleText(wrapped)).toBe(wrapped);
		expect(promptTitleText(wrapped).length).toBeGreaterThan(0);
	});
});
