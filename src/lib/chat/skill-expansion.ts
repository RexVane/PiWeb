/**
 * 技能命令展开的识别。
 *
 * 用户在输入框里发 `/skill:name args` 时，pi 会在 `_expandSkillCommand` 里把 SKILL.md 正文
 * 展开成提示词，格式是：
 *
 *   <skill name="computer-use" location="/path/SKILL.md">
 *   References are relative to /path.
 *
 *   ...正文...
 *   </skill>
 *   \n\n参数（有参数时才会追加）
 *
 * 这段展开文本会作为用户消息存进会话，所以重新打开会话时它依然在。直接渲染就是一大段
 * SKILL.md 正文；这里把它认出来，只留技能名给界面显示（正文与参数都不展示）。
 *
 * 保守起见只在整条消息「以 <skill 开头」时才认，避免把正文里恰好引用了这个标签的普通消息误判。
 */

export interface ExpandedSkill {
	/** 技能名（pi 展开时写入的 name 属性） */
	name: string;
	/** 用户在技能名后面打的正文（展开后追加在 `</skill>` 之后；没有则为空串） */
	args: string;
}

/** 整条消息就是一个技能展开时返回技能名与参数，否则返回 null */
export function parseExpandedSkill(text: string): ExpandedSkill | null {
	const trimmed = text.trimStart();
	if (!trimmed.startsWith("<skill ")) return null;
	const open = /^<skill\s+([^>]*)>/.exec(trimmed);
	if (!open) return null;
	const attrs = open[1];
	const name = /\bname\s*=\s*"([^"]*)"/.exec(attrs)?.[1]?.trim();
	if (!name) return null;
	// 必须能找到对应的闭合标签，才认定这是一次完整的展开（半截内容不认）
	const close = trimmed.lastIndexOf("</skill>");
	if (close < 0) return null;
	// 参数在闭合标签之后，与技能正文同属一条用户消息（pi 不单独发）
	return { name, args: trimmed.slice(close + "</skill>".length).trim() };
}

/** 宿主注入在用户提示词开头的包裹块：展示会话标题前要逐层剥掉，否则标题全是注入的指引正文 */
const LEADING_WRAPPER_RE =
	/^<(kettu-guide|kettu-memory|earlier_conversation|system_message|SYSTEM_MESSAGE|CONTEXT_SUMMARY)(?:\s[^>]*)?>[\s\S]*?<\/\1>\s*/;

function stripLeadingWrappers(text: string): string {
	let rest = text.trimStart();
	for (;;) {
		const match = LEADING_WRAPPER_RE.exec(rest);
		if (!match) return rest;
		rest = rest.slice(match[0].length).trimStart();
	}
}

/**
 * 拿用户消息当标题 / 摘要时用的文本：先剥掉开头宿主注入的包裹块，再把技能展开还原成
 * 用户当初打的 `/skill:name 参数`。会话列表、窗口标题、增长树的轮次标题都走它，
 * 不再露出 `<skill name=…>`、SKILL.md 正文或 `<kettu-*>` 注入内容。
 */
export function promptTitleText(text: string): string {
	const stripped = stripLeadingWrappers(text);
	const title = stripped.trim();
	const source = title ? title : text.trim();
	const skill = parseExpandedSkill(source);
	if (!skill) return source;
	return skill.args ? `/skill:${skill.name} ${skill.args}` : `/skill:${skill.name}`;
}
