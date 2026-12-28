// @vitest-environment jsdom
/**
 * Kettu 风格输入框：外部托盘行（项目 / 分支 / diff / 速率 / 缓存 / 上下文圆环）、
 * 运行中 placeholder、镜像高亮层伪内联胶囊（链接 / GitHub 引用 / @文件 / 命令 / 技能）、
 * 编辑态原文等宽高亮（多行光标对齐 / 选区 / IME / 超长 URL / 原生退格）、
 * @ 文件菜单「打开文件」、粘贴链接气泡与 Ctrl+Shift+V 纯文本粘贴。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { ChatInput, type SlashCommand } from "@/components/ChatInput";
import { ContextMeter } from "@/components/ContextMeter";
import type { WebStats } from "@/lib/types";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	localStorage.clear();
});

const commands: SlashCommand[] = [
	{ name: "compact", desc: "压缩历史", kind: "builtin" },
	{ name: "skill:probe", desc: "Probe", kind: "skill" },
	{ name: "review", desc: "Review", kind: "template", argumentHint: "target" },
];

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

function stubGit(overrides: Record<string, unknown> = {}) {
	const isRepo = overrides.isRepo === true;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => {
			if (url.startsWith("/api/git?")) {
				if (url.includes("branches=1")) {
					return jsonResponse({
						success: true,
						data: {
							available: true,
							isRepo,
							root: isRepo ? "/repo" : null,
							current: isRepo ? "main" : null,
							detached: false,
							local: isRepo ? [{ name: "main", kind: "local", current: true }] : [],
							remote: [],
						},
					});
				}
				return jsonResponse({
					success: true,
					data: {
						available: true,
						isRepo,
						root: isRepo ? "/repo" : null,
						branch: isRepo ? "main" : null,
						upstream: null,
						ahead: 0,
						behind: 0,
						detached: false,
						files: [],
						commits: [],
						...overrides,
					},
				});
			}
			if (url.startsWith("/api/github?")) return jsonResponse({ success: true, data: { identity: null } });
			if (url.startsWith("/api/files?index=1")) {
				return jsonResponse({ success: true, data: { files: ["src/lib/fuzzy.ts", "README.md"], source: "git", truncated: false } });
			}
			return jsonResponse({ success: true, data: null });
		}),
	);
}

function renderInput(overrides: Partial<ComponentProps<typeof ChatInput>> = {}) {
	const onSend = vi.fn(async () => ({ success: true }));
	const view = render(
		<ChatInput
			isStreaming={false}
			model={{ provider: "test", id: "test-model", name: "Test Model" }}
			contextPercent={null}
			contextTokens={null}
			contextWindow={null}
			thinkingLevels={[]}
			models={[]}
			providerNames={{}}
			authByProvider={{}}
			queue={{ steering: [], followUp: [] }}
			commands={commands}
			onSend={onSend}
			onSteer={vi.fn(async () => ({ success: true }))}
			onAbort={vi.fn()}
			onSelectModel={vi.fn()}
			onSelectLevel={vi.fn()}
			{...overrides}
		/>,
	);
	return { ...view, onSend, textarea: screen.getByRole("textbox") as HTMLTextAreaElement };
}

/** 输入后失焦：折叠态展示胶囊（编辑中则光标所在行及之前按原文等宽高亮） */
function type(textarea: HTMLTextAreaElement, value: string) {
	fireEvent.change(textarea, { target: { value } });
	fireEvent.blur(textarea);
}

function focusAt(textarea: HTMLTextAreaElement, start: number, end = start) {
	textarea.focus();
	textarea.setSelectionRange(start, end);
	fireEvent.select(textarea);
}

function stubClipboard(value: { writeText?: (text: string) => Promise<void>; readText?: () => Promise<string> } | undefined) {
	const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
	if (value === undefined) {
		delete (navigator as unknown as { clipboard?: unknown }).clipboard;
	} else {
		Object.defineProperty(navigator, "clipboard", { configurable: true, value });
	}
	return () => {
		if (original) Object.defineProperty(navigator, "clipboard", original);
		else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
	};
}

describe("输入框外部托盘行（ComposerTray）", () => {
	it("托盘在输入卡外部下方：左侧项目 / 分支 / diff，右侧上下文圆环；卡片内不再放 BranchSelector 与 ContextMeter", async () => {
		stubGit({ isRepo: true, ahead: 3, insertions: 12, deletions: 4 });
		renderInput({
			cwd: "/work/my-project",
			contextVisible: true,
			contextPercent: 28,
			contextTokens: 280,
			contextWindow: 1000,
		});
		const card = document.querySelector(".isx-composer") as HTMLElement;
		const tray = screen.getByTestId("composer-tray");
		expect(tray.contains(card)).toBe(false);
		expect(card.compareDocumentPosition(tray) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		expect(within(tray).getByTestId("composer-tray-project").textContent).toContain("my-project");
		const diff = await within(tray).findByTestId("composer-tray-diff");
		expect(diff.textContent).toContain("+12");
		expect(diff.textContent).toContain("−4");
		expect(diff.textContent).toContain("↑3");

		// 分支选择器原封不动移到托盘（compact 样式）
		const branchBtn = await within(tray).findByTestId("composer-branch-btn");
		expect(branchBtn.getAttribute("data-compact")).toBe("true");
		expect(within(card).queryByTestId("composer-branch-btn")).toBeNull();

		// 上下文圆环只保留在托盘，点击弹窗逻辑不变（按钮可访问名称仍含「上下文」）
		const ring = await within(tray).findByRole("button", { name: /上下文/ });
		expect(within(card).queryByRole("button", { name: /上下文/ })).toBeNull();
		fireEvent.click(ring);
		expect(await screen.findByTestId("context-inspector-modal")).toBeTruthy();
		expect(within(card).getByRole("button", { name: "添加文件或文件夹" })).toBeTruthy();
	});

	it("没有 diff 数据时不伪造：只显示真实的 ahead；无项目时显示「无项目」且不显示右侧指标", async () => {
		cleanup();
		stubGit({ isRepo: true, ahead: 1 });
		renderInput({ cwd: "/work/repo", contextVisible: false });
		const diff = await screen.findByTestId("composer-tray-diff");
		expect(diff.textContent).toBe("↑1");
		expect(diff.textContent).not.toContain("+");
		expect(screen.queryByTestId("composer-tray-speed")).toBeNull();
		expect(screen.queryByTestId("composer-tray-cache")).toBeNull();
		expect(screen.queryByRole("button", { name: /上下文/ })).toBeNull();

		cleanup();
		stubGit();
		renderInput({ cwd: undefined, contextVisible: false });
		expect(screen.getByTestId("composer-tray-project").textContent).toContain("无项目");
		expect(screen.queryByTestId("composer-branch-btn")).toBeNull();
		expect(screen.queryByTestId("composer-tray-diff")).toBeNull();
	});

	it("输出速率 = decodeTokens / (decodeMs / 1000)，缓存命中率 = cacheRead / (input + cacheRead + cacheWrite)", () => {
		const stats: WebStats = {
			userMessages: 3,
			assistantMessages: 3,
			toolCalls: 2,
			totalMessages: 6,
			tokens: { input: 1000, output: 500, cacheRead: 500, cacheWrite: 0, total: 2000 },
			cost: 0.0123,
			llmMs: 4000,
			toolMs: 300,
			ttftMs: 500,
			ttftSteps: 1,
			decodeMs: 2000,
			decodeTokens: 400,
		};
		renderInput({ stats });
		const speed = screen.getByTestId("composer-tray-speed");
		expect(speed.textContent).toBe("200 tok/s");
		expect(speed.getAttribute("title")).toContain("输出速率");
		expect(speed.getAttribute("title")).toContain("400 tok");
		const cache = screen.getByTestId("composer-tray-cache");
		expect(cache.textContent).toBe("33%");
		expect(cache.getAttribute("title")).toContain("缓存命中率");
		expect(cache.getAttribute("title")).toContain("500 tok");
	});

	it("没有缓存数据或没有 decode 数据时对应指标不显示（不伪造 100%）", () => {
		const stats: WebStats = {
			userMessages: 1,
			assistantMessages: 1,
			toolCalls: 0,
			totalMessages: 2,
			tokens: { input: 800, output: 100, cacheRead: 0, cacheWrite: 0, total: 900 },
			cost: 0,
			llmMs: 1000,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 0,
			decodeTokens: 0,
		};
		renderInput({ stats });
		expect(screen.queryByTestId("composer-tray-speed")).toBeNull();
		expect(screen.queryByTestId("composer-tray-cache")).toBeNull();
	});

	it("托盘右侧仅保留速度胶囊 / 缓存命中 / 圆环+百分比；点百分比或圆环都打开原 ContextMeter 完整弹窗", async () => {
		stubGit();
		const stats: WebStats = {
			userMessages: 2,
			assistantMessages: 2,
			toolCalls: 0,
			totalMessages: 4,
			tokens: { input: 1000, output: 400, cacheRead: 500, cacheWrite: 0, total: 1900 },
			cost: 0.01,
			llmMs: 2000,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 2000,
			decodeTokens: 400,
		};
		const model = { provider: "test", id: "test-model", name: "Test Model" };
		renderInput({
			stats,
			model,
			contextVisible: true,
			contextPercent: 59,
			contextTokens: 118000,
			contextWindow: 200000,
			contextSource: {
				messages: [{ role: "user", content: [{ type: "text", text: "hello context" }] }],
			},
		});
		const tray = screen.getByTestId("composer-tray");
		const right = tray.querySelector(".pw-tray-right") as HTMLElement;
		expect(Array.from(right.children).map((el) => el.className)).toEqual(["pw-tray-speed", "pw-tray-cache", "pw-tray-context"]);
		// 旧版轮数 / LLM / 耗时长行彻底移除，不再出现在托盘文本里
		expect(tray.textContent).not.toContain("LLM");
		expect(tray.textContent).not.toMatch(/轮|耗时/);

		// 1) 速度胶囊：速度表图标 + 数字 + 低对比 tok/s
		const speed = within(tray).getByTestId("composer-tray-speed");
		expect(speed.className).toBe("pw-tray-speed");
		expect(speed.querySelector("svg")).toBeTruthy();
		expect(speed.querySelector(".pw-tray-speed-value")?.textContent).toBe("200");
		expect(speed.querySelector(".pw-tray-speed-unit")?.textContent).toBe("tok/s");
		expect(speed.textContent).toBe("200 tok/s");

		// 2) 缓存命中率：小数据库图标 + 百分比
		const cache = within(tray).getByTestId("composer-tray-cache");
		expect(cache.className).toBe("pw-tray-cache");
		expect(cache.querySelector("svg")).toBeTruthy();
		expect(cache.textContent).toBe("33%");

		// 3) 圆环 + 上下文占用百分比（例如 ◯ 59%），同一个按钮
		const ringBtn = within(tray).getByRole("button", { name: /上下文/ });
		const percent = within(ringBtn).getByTestId("context-meter-percent");
		expect(percent.textContent).toBe("59%");
		expect(ringBtn.querySelector("svg")).toBeTruthy();
		expect(ringBtn.textContent).toBe("59%");

		// 点数字：打开原 ContextMeter 完整居中弹窗（模型 / 窗口等原信息保留）
		fireEvent.click(percent);
		let modal = await screen.findByTestId("context-inspector-modal");
		expect(modal.textContent).toContain("test/test-model");
		expect(modal.textContent).toContain("上下文窗口");
		expect(modal.textContent).toContain("200K");
		const closeButtons = screen.getAllByRole("button", { name: "关闭" });
		fireEvent.click(closeButtons[closeButtons.length - 1]!);
		await waitFor(() => expect(screen.queryByTestId("context-inspector-modal")).toBeNull());

		// 点圆环同样打开弹窗
		fireEvent.click(ringBtn.querySelector("svg")!);
		modal = await screen.findByTestId("context-inspector-modal");
		expect(modal.textContent).toContain("test/test-model");
	});

	it("ContextMeter 默认不显示百分比（showPercent 默认关闭，避免看板重复百分比）", () => {
		render(<ContextMeter percent={59} tokens={118000} contextWindow={200000} />);
		const button = screen.getByRole("button", { name: /59\.00% 上下文估算/ });
		expect(button.querySelector("[data-testid='context-meter-percent']")).toBeNull();
		expect(button.textContent).toBe("");
	});
});

describe("运行中 placeholder", () => {
	it("按 enterBehavior 切换插话 / 排队提示，采纳参数命令时仍显示参数提示", () => {
		renderInput({ isStreaming: true });
		expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("立即发送一条消息 · Esc 停止");
		cleanup();

		localStorage.setItem("piweb.enterBehavior", "queue");
		renderInput({ isStreaming: true });
		expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("排队一条消息 · Esc 停止");
		cleanup();

		renderInput({ isStreaming: true, disabled: true });
		expect(screen.getByRole("textbox").getAttribute("placeholder")).not.toContain("Esc 停止");
		cleanup();

		renderInput({
			isStreaming: true,
			initialDraft: { text: "", images: [], uploads: [], references: [], adopted: commands[2] },
		});
		expect(screen.getByRole("textbox").getAttribute("placeholder")).toBe("target");
		cleanup();

		renderInput({ isStreaming: false });
		expect(screen.getByRole("textbox").getAttribute("placeholder")).toContain("给 pi");
	});
});

describe("镜像层伪内联胶囊", () => {
	it("失焦渲染 GitHub 胶囊；聚焦编辑时按原文等宽高亮；选区与 IME 组字退回原生显示", () => {
		const { textarea } = renderInput();
		const url = "https://github.com/KettuAI/Kettu";
		type(textarea, `see ${url} now`);
		const mirror = screen.getByTestId("composer-mirror");
		expect(mirror.getAttribute("aria-hidden")).toBe("true");
		const chip = mirror.querySelector('[data-chip-kind="link"]') as HTMLElement;
		expect(chip).toBeTruthy();
		expect(chip.textContent).toContain("github.com");
		expect(chip.textContent).toContain("/KettuAI/Kettu");
		expect(textarea.getAttribute("data-mirror")).toBe("true");
		expect(textarea.value).toBe(`see ${url} now`);

		// 光标进入 token 内部：该 token（光标所在行）改为原文等宽高亮，不再折叠成胶囊
		focusAt(textarea, 14);
		const editing = screen.getByTestId("composer-mirror");
		expect(editing.querySelector('[data-chip-kind="link"]')).toBeNull();
		const token = editing.querySelector('.pw-inline-token[data-token-kind="link"]') as HTMLElement;
		expect(token.textContent).toBe(url);
		expect(textarea.getAttribute("data-mirror")).toBe("true");

		// 有选区：退回原生 textarea 显示选区，镜像层隐藏
		focusAt(textarea, 2, 12);
		expect(screen.queryByTestId("composer-mirror")).toBeNull();
		expect(textarea.getAttribute("data-mirror")).toBeNull();

		// 选区收拢到末尾：镜像层恢复，链接仍为原文等宽高亮
		focusAt(textarea, textarea.value.length);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeNull();
		expect(screen.getByTestId("composer-mirror").querySelector('.pw-inline-token[data-token-kind="link"]')?.textContent).toBe(url);

		// IME 组字期间退回原生显示，结束后恢复
		fireEvent.compositionStart(textarea);
		expect(screen.queryByTestId("composer-mirror")).toBeNull();
		expect(textarea.getAttribute("data-mirror")).toBeNull();
		fireEvent.compositionEnd(textarea);
		expect(screen.getByTestId("composer-mirror")).toBeTruthy();

		// 失焦后收拢回胶囊
		fireEvent.blur(textarea);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeTruthy();
	});

	it("多行文本：光标所在逻辑行及之前按原文等宽高亮，更靠后行的 token 保持折叠胶囊", () => {
		const { textarea } = renderInput();
		const url = "https://github.com/KettuAI/Kettu";
		const value = `see ${url}\nnext line @README.md\nend @lib/x.ts`;
		type(textarea, value);
		// 失焦：全部折叠为 3 个胶囊
		expect(screen.getByTestId("composer-mirror").querySelectorAll("[data-chip-kind]")).toHaveLength(3);

		// 光标在第 2 行：第 1 行链接与第 2 行 @README.md 按原文，第 3 行保持胶囊
		const line2 = value.indexOf("next");
		focusAt(textarea, line2);
		let mirror = screen.getByTestId("composer-mirror");
		expect(Array.from(mirror.querySelectorAll(".pw-inline-token")).map((el) => el.textContent)).toEqual([url, "@README.md"]);
		expect(Array.from(mirror.querySelectorAll("[data-chip-kind]")).map((el) => el.getAttribute("data-chip-kind"))).toEqual(["mention-file"]);
		expect(mirror.querySelector('[data-chip-kind="mention-file"]')?.textContent).toContain("x.ts");

		// 光标在第 1 行：只有链接按原文，后两行都是胶囊
		focusAt(textarea, 0);
		mirror = screen.getByTestId("composer-mirror");
		expect(Array.from(mirror.querySelectorAll(".pw-inline-token")).map((el) => el.textContent)).toEqual([url]);
		expect(mirror.querySelectorAll("[data-chip-kind]")).toHaveLength(2);

		// 光标在末尾：全部按原文，无折叠胶囊
		focusAt(textarea, value.length);
		mirror = screen.getByTestId("composer-mirror");
		expect(mirror.querySelectorAll("[data-chip-kind]")).toHaveLength(0);
		expect(Array.from(mirror.querySelectorAll(".pw-inline-token")).map((el) => el.textContent)).toEqual([url, "@README.md", "@lib/x.ts"]);
	});

	it("超长 URL：编辑态按原文完整高亮（自然折行，不与 textarea 错位），失焦折叠成截断胶囊", () => {
		const { textarea } = renderInput();
		const longUrl = `https://github.com/KettuAI/Kettu/blob/main/src/components/very/long/path/to/some/deeply/nested/file.tsx?ref=feature-branch&token=${"a".repeat(60)}`;
		type(textarea, `look ${longUrl} done`);
		const chip = screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]') as HTMLElement;
		expect(chip).toBeTruthy();
		expect(chip.textContent).toContain("github.com");
		expect(chip.textContent).not.toContain("token=");

		// 光标在末尾（编辑中）：原文完整渲染，没有折叠胶囊
		focusAt(textarea, textarea.value.length);
		const mirror = screen.getByTestId("composer-mirror");
		expect(mirror.querySelectorAll("[data-chip-kind]")).toHaveLength(0);
		const expanded = mirror.querySelector('.pw-inline-token[data-token-kind="link"]') as HTMLElement;
		expect(expanded.textContent).toBe(longUrl);
		expect(mirror.textContent).toContain(`look ${longUrl} done`);

		// 失焦恢复胶囊
		fireEvent.blur(textarea);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeTruthy();
	});

	it("编辑态 Backspace 不被拦截：token 与普通文字都按原生逐字回退", () => {
		const { textarea } = renderInput();
		const url = "https://github.com/KettuAI/Kettu";
		type(textarea, `see ${url}`);
		focusAt(textarea, textarea.value.length);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeNull();
		expect(screen.getByTestId("composer-mirror").querySelector('.pw-inline-token[data-token-kind="link"]')?.textContent).toBe(url);

		const notCanceled = fireEvent.keyDown(textarea, { key: "Backspace" });
		expect(notCanceled).toBe(true);
		// 模拟浏览器原生删掉最后一个字符
		fireEvent.change(textarea, { target: { value: `see ${url.slice(0, -1)}` } });
		expect(textarea.value).toBe(`see ${url.slice(0, -1)}`);
		// 失焦后仍按新文本识别为链接胶囊
		fireEvent.blur(textarea);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeTruthy();

		cleanup();
		const plain = renderInput();
		type(plain.textarea, "abc");
		focusAt(plain.textarea, 3);
		expect(fireEvent.keyDown(plain.textarea, { key: "Backspace" })).toBe(true);
	});

	it("点击链接胶囊弹出菜单：在浏览器打开 / 复制链接 / 转为纯文本 / 移除", async () => {
		const restoreClipboard = stubClipboard({ writeText: vi.fn(async () => {}) });
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		try {
			const { textarea } = renderInput();
			const url = "https://github.com/KettuAI/Kettu";
			type(textarea, `see ${url} now`);
			const chip = screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]') as HTMLElement;
			fireEvent.click(chip);
			let menu = await screen.findByTestId("chip-menu");
			expect(within(menu).getByRole("menuitem", { name: "在浏览器打开" })).toBeTruthy();
			expect(within(menu).getByRole("menuitem", { name: "复制链接" })).toBeTruthy();
			expect(within(menu).getByRole("menuitem", { name: "转为纯文本" })).toBeTruthy();
			fireEvent.click(within(menu).getByRole("menuitem", { name: "在浏览器打开" }));
			expect(openSpy).toHaveBeenCalledWith(url, "_blank", "noopener,noreferrer");
			expect(screen.queryByTestId("chip-menu")).toBeNull();

			// 复制链接
			fireEvent.click(chip);
			menu = await screen.findByTestId("chip-menu");
			fireEvent.click(within(menu).getByRole("menuitem", { name: "复制链接" }));
			expect(navigator.clipboard.writeText).toHaveBeenCalledWith(url);

			// 转为纯文本：正文不变，胶囊消失
			fireEvent.click(chip);
			menu = await screen.findByTestId("chip-menu");
			fireEvent.click(within(menu).getByRole("menuitem", { name: "转为纯文本" }));
			expect(textarea.value).toBe(`see ${url} now`);
			fireEvent.blur(textarea);
			expect(screen.queryByTestId("composer-mirror")).toBeNull();
			expect(screen.queryByTestId("chip-menu")).toBeNull();
		} finally {
			restoreClipboard();
		}
	});

	it("@文件胶囊显示文件名、行号与同名消歧父目录，点击菜单可转为纯文本 / 移除", async () => {
		const { textarea } = renderInput();
		type(textarea, "check @src/components/Btn.tsx:41-44 and @lib/Btn.tsx maybe @README.md");
		const mirror = screen.getByTestId("composer-mirror");
		const mentions = Array.from(mirror.querySelectorAll('[data-chip-kind="mention-file"]')) as HTMLElement[];
		expect(mentions).toHaveLength(3);
		// 同名文件 ≥2：带父目录消歧
		expect(mentions[0]!.textContent).toContain("components/");
		expect(mentions[0]!.textContent).toContain("Btn.tsx");
		expect(mentions[0]!.textContent).toContain(":41-44");
		expect(mentions[1]!.textContent).toContain("lib/");
		// 唯一文件只显示 basename
		expect(mentions[2]!.textContent).toBe("README.md");

		// 未传 onOpenWorkspaceFile 时菜单只有复制路径 / 转为纯文本 / 移除
		fireEvent.click(mentions[2]!);
		const menu = await screen.findByTestId("chip-menu");
		expect(within(menu).getByRole("menuitem", { name: "复制路径" })).toBeTruthy();
		expect(within(menu).queryByRole("menuitem", { name: "打开文件" })).toBeNull();
		fireEvent.click(within(menu).getByRole("menuitem", { name: "转为纯文本" }));
		expect(textarea.value).toContain("@README.md");
		fireEvent.blur(textarea);
		expect(Array.from(screen.getByTestId("composer-mirror").querySelectorAll('[data-chip-kind="mention-file"]'))).toHaveLength(2);

		// 移除第一个 token（整体从正文删除）
		const first = screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="mention-file"]') as HTMLElement;
		fireEvent.click(first);
		const menu2 = await screen.findByTestId("chip-menu");
		fireEvent.click(within(menu2).getByRole("menuitem", { name: "移除" }));
		expect(textarea.value).toBe("check  and @lib/Btn.tsx maybe @README.md");
	});

	it("@ 文件 / 图片菜单「打开文件」用 onOpenWorkspaceFile 传相对路径（不含行号），不复用上传预览；目录仅复制路径", async () => {
		const restoreClipboard = stubClipboard({ writeText: vi.fn(async () => {}) });
		const onOpenWorkspaceFile = vi.fn();
		const onPreviewFile = vi.fn();
		try {
			const { textarea } = renderInput({ onOpenWorkspaceFile, onPreviewFile });
			type(textarea, "check @src/lib/fuzzy.ts and @shot.png and @src/lib/");
			const mirror = screen.getByTestId("composer-mirror");
			const fileChip = mirror.querySelector('[data-chip-kind="mention-file"]') as HTMLElement;
			const imageChip = mirror.querySelector('[data-chip-kind="mention-image"]') as HTMLElement;
			const folderChip = mirror.querySelector('[data-chip-kind="mention-folder"]') as HTMLElement;
			expect(fileChip && imageChip && folderChip).toBeTruthy();

			fireEvent.click(fileChip);
			let menu = await screen.findByTestId("chip-menu");
			fireEvent.click(within(menu).getByRole("menuitem", { name: "打开文件" }));
			expect(onOpenWorkspaceFile).toHaveBeenLastCalledWith("src/lib/fuzzy.ts");
			expect(onPreviewFile).not.toHaveBeenCalled();
			expect(screen.queryByTestId("chip-menu")).toBeNull();

			fireEvent.click(imageChip);
			menu = await screen.findByTestId("chip-menu");
			fireEvent.click(within(menu).getByRole("menuitem", { name: "打开文件" }));
			expect(onOpenWorkspaceFile).toHaveBeenLastCalledWith("shot.png");
			expect(onPreviewFile).not.toHaveBeenCalled();

			// 目录只提供复制路径，没有「打开文件」
			fireEvent.click(folderChip);
			menu = await screen.findByTestId("chip-menu");
			expect(within(menu).queryByRole("menuitem", { name: "打开文件" })).toBeNull();
			fireEvent.click(within(menu).getByRole("menuitem", { name: "复制路径" }));
			expect(navigator.clipboard.writeText).toHaveBeenCalledWith("src/lib/");

			// 带 :行号 的提及只把相对文件路径传给回调
			cleanup();
			const second = renderInput({ onOpenWorkspaceFile, onPreviewFile });
			type(second.textarea, "see @src/lib/fuzzy.ts:41-44");
			fireEvent.click(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="mention-file"]') as HTMLElement);
			menu = await screen.findByTestId("chip-menu");
			fireEvent.click(within(menu).getByRole("menuitem", { name: "打开文件" }));
			expect(onOpenWorkspaceFile).toHaveBeenLastCalledWith("src/lib/fuzzy.ts");
		} finally {
			restoreClipboard();
		}
	});

	it("已知工作区清单里不存在的 @ 文件显示「文件已不存在」且不可打开", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url.startsWith("/api/git?")) {
				return jsonResponse({
					success: true,
					data: url.includes("branches=1")
						? { available: true, isRepo: true, root: "/repo", current: "main", detached: false, local: [], remote: [] }
						: { available: true, isRepo: true, root: "/repo", branch: "main", upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: [] },
				});
			}
			if (url.startsWith("/api/files?index=1")) {
				return jsonResponse({ success: true, data: { files: ["src/lib/fuzzy.ts", "README.md"], source: "git", truncated: false } });
			}
			return jsonResponse({ success: true, data: null });
		});
		vi.stubGlobal("fetch", fetchMock);
		const onOpenWorkspaceFile = vi.fn();
		const { textarea } = renderInput({ cwd: "/work/missing-files-repo", onOpenWorkspaceFile });
		type(textarea, "@");
		await waitFor(() => expect(screen.getByTestId("mention-menu").textContent).toContain("README.md"));
		// 换成清单里不存在的文件
		fireEvent.change(textarea, { target: { value: "look @gone.ts" } });
		fireEvent.blur(textarea);
		const chip = screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="mention-file"]') as HTMLElement;
		fireEvent.click(chip);
		const menu = await screen.findByTestId("chip-menu");
		const missing = within(menu).getByRole("menuitem", { name: "文件已不存在" }) as HTMLButtonElement;
		expect(missing.disabled).toBe(true);
		expect(within(menu).queryByRole("menuitem", { name: "打开文件" })).toBeNull();
		expect(onOpenWorkspaceFile).not.toHaveBeenCalled();
	});

	it("行首命令与技能渲染为胶囊；点 ✕ 从正文移除命令 token", () => {
		const { textarea } = renderInput();
		type(textarea, "/compact\nrun /skill:probe");
		const mirror = screen.getByTestId("composer-mirror");
		const commandChip = mirror.querySelector('[data-chip-kind="command"]') as HTMLElement;
		const skillChip = mirror.querySelector('[data-chip-kind="skill"]') as HTMLElement;
		expect(commandChip.textContent).toContain("compact");
		expect(skillChip.textContent).toContain("skill:probe");

		fireEvent.click(commandChip.querySelector(".pw-chip-x") as HTMLElement);
		expect(textarea.value).toBe("\nrun /skill:probe");
	});

	it("GitHub 短引用：显式 owner/repo#N 直接打开 issue；裸 #123 通过仓库身份解析，拿不到时退回菜单", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		const fetchMock = vi.fn(async (url: string) => {
			if (url.startsWith("/api/git?")) {
				return jsonResponse({
					success: true,
					data: url.includes("branches=1")
						? { available: true, isRepo: true, root: "/repo", current: "main", detached: false, local: [], remote: [] }
						: { available: true, isRepo: true, root: "/repo", branch: "main", upstream: null, ahead: 0, behind: 0, detached: false, files: [], commits: [] },
				});
			}
			if (url.startsWith("/api/github?")) return jsonResponse({ success: true, data: { identity: null } });
			return jsonResponse({ success: true, data: null });
		});
		vi.stubGlobal("fetch", fetchMock);
		const { textarea } = renderInput({ cwd: "/work/repo" });
		await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("summary=1"))).toBe(true));
		type(textarea, "修复 KettuAI/Kettu#45 和 #123");
		await waitFor(() => {
			const mirror = screen.queryByTestId("composer-mirror");
			expect(mirror?.querySelectorAll('[data-chip-kind="gh-ref"]')).toHaveLength(2);
		});
		const chips = Array.from(screen.getByTestId("composer-mirror").querySelectorAll('[data-chip-kind="gh-ref"]')) as HTMLElement[];
		fireEvent.click(chips[0]!);
		await waitFor(() => expect(openSpy).toHaveBeenCalledWith("https://github.com/KettuAI/Kettu/issues/45", "_blank", "noopener"));
		// 裸 #123：拿不到 repo 身份 → 不打开错误链接，退回菜单
		fireEvent.click(chips[1]!);
		const menu = await screen.findByTestId("chip-menu");
		expect(within(menu).getByRole("menuitem", { name: "转为纯文本" })).toBeTruthy();
		expect(openSpy).toHaveBeenCalledTimes(1);
	});
});

describe("粘贴链接为胶囊 + 气泡", () => {
	it("剪贴板恰好是一条 URL：插入光标处并成为高亮链接（编辑态原文高亮，失焦后胶囊）；点「粘贴为文本」转为纯文本", async () => {
		const { textarea } = renderInput();
		type(textarea, "see");
		focusAt(textarea, 3);
		const url = "https://github.com/KettuAI/Kettu";
		fireEvent.paste(textarea, {
			clipboardData: { getData: (type: string) => (type === "text/plain" ? url : "") },
		});
		expect(textarea.value).toBe(`see ${url}`);
		const toast = await screen.findByTestId("paste-link-toast");
		expect(toast.textContent).toContain("已粘贴为链接");
		expect(toast.textContent).toContain("粘贴为文本");
		expect(toast.textContent).toContain("Ctrl+Shift+V");
		// 光标在链接末尾：链接按原文等宽高亮并带高亮描边，不折叠成宽度不同的胶囊
		const mirror = screen.getByTestId("composer-mirror");
		expect(mirror.querySelectorAll("[data-chip-kind]")).toHaveLength(0);
		const highlighted = mirror.querySelector('.pw-inline-token[data-token-kind="link"]') as HTMLElement;
		expect(highlighted.textContent).toBe(url);
		expect(highlighted.className).toContain("pw-inline-token-highlight");
		// 失焦后收拢为胶囊
		fireEvent.blur(textarea);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeTruthy();

		fireEvent.click(within(toast).getByRole("button", { name: /粘贴为文本/ }));
		expect(screen.queryByTestId("paste-link-toast")).toBeNull();
		expect(textarea.value).toBe(`see ${url}`);
		fireEvent.blur(textarea);
		expect(screen.queryByTestId("composer-mirror")).toBeNull();
	});

	it("Ctrl+Shift+V 把刚粘贴的链接转为纯文本；Esc 与继续输入都会关闭气泡", async () => {
		const { textarea } = renderInput();
		textarea.focus();
		const url = "https://example.com/docs";
		fireEvent.paste(textarea, {
			clipboardData: { getData: (type: string) => (type === "text/plain" ? url : "") },
		});
		expect(await screen.findByTestId("paste-link-toast")).toBeTruthy();
		expect(screen.getByTestId("composer-mirror").querySelector('[data-token-kind="link"]')).toBeTruthy();
		fireEvent.keyDown(textarea, { key: "v", ctrlKey: true, shiftKey: true });
		expect(screen.queryByTestId("paste-link-toast")).toBeNull();
		expect(screen.queryByTestId("composer-mirror")).toBeNull();
		expect(textarea.value).toBe(url);
		// 纯文本态即使失焦也不会变回胶囊
		fireEvent.blur(textarea);
		expect(screen.queryByTestId("composer-mirror")).toBeNull();

		// 再次粘贴：继续输入非光标移动按键 → 气泡消失、链接仍被识别（编辑态原文高亮 / 失焦胶囊）
		cleanup();
		const second = renderInput();
		second.textarea.focus();
		fireEvent.paste(second.textarea, {
			clipboardData: { getData: (type: string) => (type === "text/plain" ? url : "") },
		});
		expect(await screen.findByTestId("paste-link-toast")).toBeTruthy();
		fireEvent.keyDown(second.textarea, { key: "a" });
		expect(screen.queryByTestId("paste-link-toast")).toBeNull();
		expect(screen.getByTestId("composer-mirror").querySelector('.pw-inline-token[data-token-kind="link"]')).toBeTruthy();
		fireEvent.blur(second.textarea);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeTruthy();

		// Esc 关闭气泡，不删除内容
		cleanup();
		const third = renderInput();
		third.textarea.focus();
		fireEvent.paste(third.textarea, {
			clipboardData: { getData: (type: string) => (type === "text/plain" ? url : "") },
		});
		expect(await screen.findByTestId("paste-link-toast")).toBeTruthy();
		fireEvent.keyDown(third.textarea, { key: "Escape" });
		expect(screen.queryByTestId("paste-link-toast")).toBeNull();
		expect(third.textarea.value).toBe(url);
		fireEvent.blur(third.textarea);
		expect(screen.getByTestId("composer-mirror").querySelector('[data-chip-kind="link"]')).toBeTruthy();
	});

	it("普通文本粘贴不走链接胶囊；纯 <a href> HTML 剪贴板也能识别为链接", () => {
		const { textarea } = renderInput();
		textarea.focus();
		fireEvent.paste(textarea, {
			clipboardData: { getData: (type: string) => (type === "text/plain" ? "hello world" : "") },
		});
		expect(textarea.value).toBe("");
		expect(screen.queryByTestId("paste-link-toast")).toBeNull();

		fireEvent.paste(textarea, {
			clipboardData: {
				getData: (type: string) =>
					type === "text/plain" ? "" : '<a href="https://github.com/KettuAI/Kettu">Kettu</a>',
			},
		});
		expect(textarea.value).toBe("https://github.com/KettuAI/Kettu");
		expect(screen.getByTestId("paste-link-toast")).toBeTruthy();
	});

	it("没有刚粘贴区间时 Ctrl+Shift+V 走异步剪贴板纯文本插入：不转胶囊、不弹气泡，继续编辑也不变回胶囊", async () => {
		const restore = stubClipboard({ readText: vi.fn(async () => "https://github.com/a/b") });
		try {
			const { textarea } = renderInput();
			textarea.focus();
			fireEvent.keyDown(textarea, { key: "v", ctrlKey: true, shiftKey: true });
			await waitFor(() => expect(textarea.value).toBe("https://github.com/a/b"));
			// 纯文本插入不弹链接气泡、不转胶囊（失焦后也保持纯文本）
			expect(screen.queryByTestId("paste-link-toast")).toBeNull();
			expect(screen.queryByTestId("composer-mirror")).toBeNull();
			fireEvent.blur(textarea);
			expect(screen.queryByTestId("composer-mirror")).toBeNull();

			// 在纯文本 URL 上继续追加参数，仍保持纯文本而不是变回链接胶囊
			fireEvent.change(textarea, { target: { value: "https://github.com/a/b?x=1" } });
			expect(textarea.value).toBe("https://github.com/a/b?x=1");
			fireEvent.blur(textarea);
			expect(screen.queryByTestId("composer-mirror")).toBeNull();
		} finally {
			restore();
		}
	});

	it("剪贴板 API 不可用时 Ctrl+Shift+V 回退原生粘贴：粘贴 URL 仍按纯文本插入，不变回胶囊", () => {
		const restore = stubClipboard(undefined);
		try {
			const { textarea } = renderInput();
			textarea.focus();
			fireEvent.keyDown(textarea, { key: "v", ctrlKey: true, shiftKey: true });
			fireEvent.paste(textarea, {
				clipboardData: { getData: (type: string) => (type === "text/plain" ? "https://github.com/a/b" : "") },
			});
			expect(textarea.value).toBe("https://github.com/a/b");
			expect(screen.queryByTestId("paste-link-toast")).toBeNull();
			fireEvent.blur(textarea);
			expect(screen.queryByTestId("composer-mirror")).toBeNull();
		} finally {
			restore();
		}
	});
});
