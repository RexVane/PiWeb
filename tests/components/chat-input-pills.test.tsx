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
import { readFileSync } from "node:fs";
import path from "node:path";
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

type ContextSourceProp = NonNullable<ComponentProps<typeof ChatInput>["contextSource"]>;
type TestContextMessage = {
	id?: string;
	streamId?: string;
	role?: string;
	content: Array<{ type: string; text?: string }>;
	usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
	stopReason?: string;
	timestamp?: number;
	summaryKind?: string;
	firstKeptEntryId?: string;
};

/** ChatInput 对 contextSource 的公开类型较窄；测试需要带 timestamp/summaryKind 的真实消息形状。 */
function contextSourceOf(messages: TestContextMessage[], extra: Record<string, unknown> = {}): ContextSourceProp {
	return { messages, ...extra } as unknown as ContextSourceProp;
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
	it("托盘在输入卡外部下方：左侧项目 / 单颗分支胶囊（分支+diff），右侧上下文圆环；卡片内不再放 BranchSelector 与 ContextMeter", async () => {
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

		// 分支选择器移到托盘（compact 样式），增删统计并入同一颗胶囊按钮
		const branchBtn = await within(tray).findByTestId("composer-branch-btn");
		expect(branchBtn.getAttribute("data-compact")).toBe("true");
		expect(branchBtn.className).toContain("pw-branch-pill");
		expect(branchBtn.querySelector(".pw-branch-pill-name")?.textContent).toBe("main");
		expect(branchBtn.querySelectorAll("svg")).toHaveLength(1); // 无下拉小箭头
		expect(tray.querySelector(".pw-tray-diff")).toBeNull();
		expect(within(card).queryByTestId("composer-branch-btn")).toBeNull();

		const diff = within(branchBtn).getByTestId("composer-tray-diff");
		expect(diff.textContent).toContain("+12");
		expect(diff.textContent).toContain("−4");
		expect(diff.textContent).toContain("↑3");
		expect(within(branchBtn).getByText("+12").className).toContain("pw-tray-ins");
		expect(within(branchBtn).getByText("−4").className).toContain("pw-tray-del");
		expect(within(branchBtn).getByText("↑3").className).toContain("pw-tray-ahead");

		// 上下文圆环只保留在托盘，点击弹窗逻辑不变（按钮可访问名称仍含「上下文」）
		const ring = await within(tray).findByRole("button", { name: /上下文/ });
		expect(within(card).queryByRole("button", { name: /上下文/ })).toBeNull();
		fireEvent.click(ring);
		expect(await screen.findByTestId("context-inspector-modal")).toBeTruthy();
		expect(within(card).getByRole("button", { name: "添加文件或文件夹" })).toBeTruthy();
	});

	it("整颗分支胶囊是一个原生可聚焦按钮：点统计数字也打开分支概览，且无变更不伪造 +0 −0", async () => {
		stubGit({ isRepo: true, insertions: 8127, deletions: 1553 });
		renderInput({ cwd: "/work/my-project", contextVisible: false });
		const branchBtn = await screen.findByTestId("composer-branch-btn");
		expect(branchBtn.tagName).toBe("BUTTON");
		expect(branchBtn.getAttribute("type")).toBe("button");
		expect(branchBtn.getAttribute("aria-haspopup")).toBe("dialog");
		expect(branchBtn.getAttribute("aria-expanded")).toBe("false");
		expect(branchBtn.getAttribute("aria-label")).toContain("+8127");
		expect(branchBtn.getAttribute("aria-label")).toContain("−1553");
		expect(branchBtn.querySelector("button")).toBeNull();

		branchBtn.focus();
		expect(document.activeElement).toBe(branchBtn);

		const ins = within(branchBtn).getByText("+8127");
		const del = within(branchBtn).getByText("−1553");
		expect(ins.parentElement?.className).toBe("pw-branch-pill-diff");
		expect(del.parentElement?.className).toBe("pw-branch-pill-diff");

		// 点统计数字（按钮内部文本）同样触发同一个按钮，打开现有分支概览
		fireEvent.click(ins);
		await screen.findByTestId("branch-summary-popover");
		expect(branchBtn.getAttribute("aria-expanded")).toBe("true");
		expect(branchBtn.getAttribute("data-open")).toBe("true");
	});

	it("没有 diff 数据时不伪造：只显示真实的 ahead；干净工作区不出现 +0 −0；无项目时显示「无项目」且不显示右侧指标", async () => {
		cleanup();
		stubGit({ isRepo: true, ahead: 1 });
		renderInput({ cwd: "/work/repo", contextVisible: false });
		const branchBtn = await screen.findByTestId("composer-branch-btn");
		const diff = within(branchBtn).getByTestId("composer-tray-diff");
		expect(diff.textContent).toBe("↑1");
		expect(diff.textContent).not.toContain("+");
		expect(screen.queryByTestId("composer-tray-speed")).toBeNull();
		expect(screen.queryByTestId("composer-tray-cache")).toBeNull();
		expect(screen.queryByRole("button", { name: /上下文/ })).toBeNull();

		// 真实 summary 接口在干净仓库返回 insertions: 0, deletions: 0：不渲染任何统计
		cleanup();
		stubGit({ isRepo: true, ahead: 0, insertions: 0, deletions: 0, changesCount: 0 });
		renderInput({ cwd: "/work/repo", contextVisible: false });
		const cleanBtn = await screen.findByTestId("composer-branch-btn");
		expect(cleanBtn.querySelector(".pw-branch-pill-name")?.textContent).toBe("main");
		expect(within(cleanBtn).queryByTestId("composer-tray-diff")).toBeNull();
		expect(cleanBtn.textContent).not.toContain("+0");
		expect(cleanBtn.textContent).not.toContain("−0");

		// 只有文件改动数（没有逐行增删）时保留真实改动数，不伪造行数
		cleanup();
		stubGit({ isRepo: true, changesCount: 3 });
		renderInput({ cwd: "/work/repo", contextVisible: false });
		const filesBtn = await screen.findByTestId("composer-branch-btn");
		const filesDiff = within(filesBtn).getByTestId("composer-tray-diff");
		expect(filesDiff.textContent).toBe("3 处改动");
		expect(filesDiff.querySelector(".pw-tray-changes")).toBeTruthy();

		cleanup();
		stubGit();
		renderInput({ cwd: undefined, contextVisible: false });
		expect(screen.getByTestId("composer-tray-project").textContent).toContain("无项目");
		expect(screen.queryByTestId("composer-branch-btn")).toBeNull();
		expect(screen.queryByTestId("composer-tray-diff")).toBeNull();
	});

	it("分支、速率、缓存和上下文只在指针悬停时显示胶囊，弹窗展开后移开也恢复透明", () => {
		const css = readFileSync(path.resolve(process.cwd(), "src/components/chat-input/composer.css"), "utf8");
		const pillRule = css.match(/\.pw-branch-pill,\s*\.pw-tray-speed,\s*\.pw-tray-cache,\s*\.pw-tray-context-btn\s*\{[^}]*\}/)?.[0] ?? "";
		expect(pillRule).toContain("border-radius: 999px");
		expect(pillRule).toContain("background: transparent");
		expect(pillRule).toContain("box-shadow: none");
		expect(pillRule).toContain("height: 22px");
		expect(pillRule).not.toContain("--dsw-accent");
		expect(css).not.toMatch(/\.pw-(?:branch-pill|tray-speed|tray-cache|tray-context-btn)\[(?:data-open|aria-expanded)/);

		const hover = css.match(/@media \(hover: hover\)[^{]*\{\s*\.pw-branch-pill:hover[^}]*\}/)?.[0] ?? "";
		expect(hover).toContain(".pw-branch-pill:hover:not(:disabled)");
		expect(hover).toContain(".pw-tray-speed:hover");
		expect(hover).toContain(".pw-tray-cache:hover");
		expect(hover).toContain(".pw-tray-context-btn:hover");
		expect(hover).toContain("background: var(--dsw-hover)");
		expect(hover).toContain("box-shadow: inset 0 0 0 1px var(--dsw-border-l1)");
		expect(hover).not.toMatch(/(?:padding|height|width|gap):/);
		expect(css).toMatch(/\.pw-branch-pill:focus-visible,\s*\.pw-tray-speed:focus-visible,\s*\.pw-tray-cache:focus-visible,\s*\.pw-tray-context-btn:focus-visible\s*\{[^}]*outline:/);
	});

	it("分支在窄屏只省略分支名，保留增删统计", () => {
		const css = readFileSync(path.resolve(process.cwd(), "src/components/chat-input/composer.css"), "utf8");
		const nameRule = css.match(/\.pw-branch-pill-name\s*\{[^}]*\}/)?.[0] ?? "";
		expect(nameRule).toContain("min-width: 0");
		expect(nameRule).toContain("text-overflow: ellipsis");
		expect(nameRule).toContain("white-space: nowrap");

		const diffRule = css.match(/\.pw-branch-pill-diff\s*\{[^}]*\}/)?.[0] ?? "";
		expect(diffRule).toContain("flex: none");

		expect(css).toContain("color: var(--dsw-success)");
		expect(css).toContain("color: var(--dsw-danger)");
		const narrow = css.slice(css.indexOf("@container pw-tray (max-width: 330px)"));
		expect(narrow).not.toMatch(/\.pw-branch-pill-diff[^}]*display:\s*none/);
	});

	it("输出速率含首字等待按总模型用时计算，缓存命中率取最后一次真实 Pi 用量且独立可点", () => {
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
		renderInput({
			stats,
			contextVisible: true,
			contextSource: contextSourceOf([
				{ role: "user", content: [{ type: "text", text: "hello" }] },
				{
					role: "assistant",
					content: [{ type: "text", text: "hi" }],
					usage: { input: 1000, output: 500, cacheRead: 500, cacheWrite: 0 },
				},
			]),
		});
		const speed = screen.getByTestId("composer-tray-speed");
		expect(speed.textContent).toBe("125 tok/s");
		expect(speed.getAttribute("title")).toContain("输出速率");
		expect(speed.getAttribute("title")).toContain("500 tok");

		const cachePill = screen.getByTestId("composer-tray-cache");
		expect(cachePill.tagName).toBe("BUTTON");
		expect(cachePill.className).toBe("pw-tray-cache");
		expect(cachePill.getAttribute("aria-haspopup")).toBe("dialog");
		expect(cachePill.getAttribute("aria-expanded")).toBe("false");
		expect(cachePill.querySelector("svg")).toBeTruthy();
		expect(cachePill.querySelectorAll("svg rect")).toHaveLength(2);
		expect(within(cachePill).getByTestId("composer-tray-cache-value").textContent).toBe("33%");
		expect(cachePill.getAttribute("title")).toContain("缓存命中率");
		expect(cachePill.getAttribute("title")).toContain("缓存读取 500 tok");
		expect(cachePill.getAttribute("title")).toContain("缓存写入 0 tok");
		expect(cachePill.getAttribute("title")).toContain("输入 1,000 tok");

		// 独立点击缓存胶囊：打开缓存详情浮窗，不打开速度浮窗
		fireEvent.click(cachePill);
		const popover = screen.getByTestId("cache-popover");
		expect(cachePill.getAttribute("aria-expanded")).toBe("true");
		expect(speed.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByTestId("speed-popover")).toBeNull();
		expect(popover.textContent).toContain("缓存命中率");
		expect(screen.getByTestId("cache-hero-value").textContent).toBe("33%");
		expect(screen.getByTestId("cache-summary").textContent).toContain("500 来自缓存");
		expect(screen.getByTestId("cache-summary").textContent).toContain("1.00K 新增");
		// 大标题已显示命中率，下方只保留缓存读 / 写 / 输入三项，不再重复一行「缓存命中率」
		expect(screen.queryByTestId("cache-detail-hit")).toBeNull();
		expect(popover.querySelectorAll('[data-testid^="cache-detail-"]')).toHaveLength(3);
		expect(screen.getByTestId("cache-detail-read").textContent).toContain("缓存读取");
		expect(screen.getByTestId("cache-detail-read").textContent).toContain("500 tokens");
		expect(screen.getByTestId("cache-detail-write").textContent).toContain("缓存写入");
		expect(screen.getByTestId("cache-detail-write").textContent).toContain("0 tokens");
		expect(screen.getByTestId("cache-detail-input").textContent).toContain("输入");
		expect(screen.getByTestId("cache-detail-input").textContent).toContain("1,000 tokens");
		expect(screen.getByTestId("cache-composition-bar")).toBeTruthy();

		// 切到速度时关闭缓存详情，避免两处重复显示。
		fireEvent.click(speed);
		expect(screen.queryByTestId("cache-popover")).toBeNull();
		expect(cachePill.getAttribute("aria-expanded")).toBe("false");
		expect(screen.getByTestId("speed-popover")).toBeTruthy();
		expect(screen.queryByTestId("speed-cache")).toBeNull();
	});

	it("没有缓存上报时缓存胶囊显示 — 与原因，空白新会话不占位；已有会话无 decode 或无计时仍保留可点击速度胶囊（总速率或 — tok/s）", () => {
		const coldStats: WebStats = {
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
		renderInput({ stats: coldStats });
		expect(screen.getByTestId("composer-tray-speed").textContent).toBe("100 tok/s");
		const coldCache = screen.getByTestId("composer-tray-cache");
		expect(within(coldCache).getByTestId("composer-tray-cache-value").textContent).toBe("—");
		fireEvent.click(coldCache);
		expect(screen.getByTestId("cache-hero-value").textContent).toBe("—");
		expect(screen.getByTestId("cache-summary").textContent).toContain("暂无缓存统计");
		expect(screen.getByTestId("cache-detail-read").textContent).toContain("—");
		fireEvent.keyDown(document, { key: "Escape" });

		cleanup();
		// 最后一条真实用量存在但上游未上报缓存字段：显示 — 和「上游未上报缓存指标」
		renderInput({
			stats: coldStats,
			contextVisible: true,
			contextSource: contextSourceOf([
				{ role: "user", content: [{ type: "text", text: "hi" }] },
				{ role: "assistant", content: [], usage: { input: 800, output: 100, cacheRead: 0, cacheWrite: 0 } },
			]),
		});
		const unreportedCache = screen.getByTestId("composer-tray-cache");
		expect(within(unreportedCache).getByTestId("composer-tray-cache-value").textContent).toBe("—");
		fireEvent.click(unreportedCache);
		expect(screen.getByTestId("cache-hero-value").textContent).toBe("—");
		expect(screen.getByTestId("cache-summary").textContent).toContain("上游未上报缓存指标");
		expect(screen.getByTestId("cache-detail-read").textContent).toContain("0 tokens");
		expect(screen.getByTestId("cache-detail-write").textContent).toContain("0 tokens");
		expect(screen.getByTestId("cache-detail-input").textContent).toContain("800 tokens");
		fireEvent.keyDown(document, { key: "Escape" });

		cleanup();
		const untimedStats: WebStats = {
			...coldStats,
			llmMs: 0,
		};
		renderInput({ stats: untimedStats });
		const untimedBtn = screen.getByTestId("composer-tray-speed");
		expect(untimedBtn.tagName).toBe("BUTTON");
		expect(untimedBtn.textContent).toBe("— tok/s");
		expect(within(screen.getByTestId("composer-tray-cache")).getByTestId("composer-tray-cache-value").textContent).toBe("—");

		cleanup();
		// 空白新会话：没有任何已存在会话的迹象，不占位
		renderInput({ contextVisible: false });
		expect(screen.queryByTestId("composer-tray-cache")).toBeNull();
	});

	it("托盘右侧顺序为速度、缓存命中率、上下文圆环+百分比；缓存与上下文各自独立可点", async () => {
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
			contextSource: contextSourceOf([
				{ role: "user", content: [{ type: "text", text: "hello context" }] },
				{
					role: "assistant",
					content: [{ type: "text", text: "hello answer" }],
					usage: { input: 1000, output: 400, cacheRead: 500, cacheWrite: 0 },
				},
			]),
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

		// 2) 缓存命中率胶囊在速度和上下文之间：双层服务器图标 + 百分比，独立打开缓存浮窗
		const cachePill = within(tray).getByTestId("composer-tray-cache");
		expect(cachePill.className).toBe("pw-tray-cache");
		expect(within(cachePill).getByTestId("composer-tray-cache-value").textContent).toBe("33%");
		fireEvent.click(cachePill);
		expect(screen.getByTestId("cache-popover")).toBeTruthy();
		expect(screen.queryByTestId("context-inspector-modal")).toBeNull();
		expect(screen.queryByTestId("speed-popover")).toBeNull();
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("cache-popover")).toBeNull());

		// 3) 进度条和上下文占用百分比使用同一个按钮
		const ringBtn = within(tray).getByRole("button", { name: /上下文/ });
		const percent = within(ringBtn).getByTestId("context-meter-percent");
		expect(percent.textContent).toBe("59%");
		expect(ringBtn.querySelector("svg rect:last-child")?.getAttribute("width")).toBe("59%");
		expect(ringBtn.querySelector("circle")).toBeNull();
		expect(ringBtn.textContent).toBe("59%");

		// 点数字：打开原 ContextMeter 完整居中弹窗（模型 / 窗口等原信息保留）
		fireEvent.click(percent);
		let modal = await screen.findByTestId("context-inspector-modal");
		expect(modal.textContent).toContain("test/test-model");
		expect(modal.textContent).toContain("上下文窗口");
		expect(modal.textContent).toContain("200K");
		expect(screen.queryByTestId("cache-popover")).toBeNull();
		const closeButtons = screen.getAllByRole("button", { name: "关闭" });
		fireEvent.click(closeButtons[closeButtons.length - 1]!);
		await waitFor(() => expect(screen.queryByTestId("context-inspector-modal")).toBeNull());

		// 点进度条同样打开弹窗
		fireEvent.click(ringBtn.querySelector("svg")!);
		modal = await screen.findByTestId("context-inspector-modal");
		expect(modal.textContent).toContain("test/test-model");
	});

	it("ContextMeter 默认不显示百分比（showPercent 默认关闭，避免看板重复百分比）", () => {
		render(<ContextMeter percent={59} tokens={118000} contextWindow={200000} />);
		const button = screen.getByRole("button", { name: /59\.00% 上下文估算/ });
		expect(button.querySelector("[data-testid='context-meter-percent']")).toBeNull();
		expect(button.querySelectorAll("circle")).toHaveLength(2);
		expect(button.textContent).toBe("");
	});

	it("缓存命中率与上下文弹窗口径一致：取有效上下文最后一条真实 assistant 用量，跳过 error/aborted/pending 并受 compaction 边界约束", () => {
		const stats: WebStats = {
			userMessages: 2,
			assistantMessages: 2,
			toolCalls: 0,
			totalMessages: 4,
			// 会话累计值与最后一次请求不同：托盘缓存不能用这个累计口径
			tokens: { input: 100, output: 10, cacheRead: 9900, cacheWrite: 0, total: 10010 },
			cost: 0,
			llmMs: 2000,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 2000,
			decodeTokens: 10,
		};
		const baseTs = 1_700_000_000_000;
		const messages: TestContextMessage[] = [
			{ id: "u0", role: "user", content: [], timestamp: baseTs - 5000 },
			{
				id: "a0",
				role: "assistant",
				content: [],
				timestamp: baseTs - 4000,
				usage: { input: 100, output: 10, cacheRead: 900, cacheWrite: 0 }, // 压缩前 90%，应被边界排除
			},
			{ id: "c1", role: "summary", summaryKind: "compaction", content: [], timestamp: baseTs - 1000 },
			{ id: "u1", role: "user", content: [], timestamp: baseTs },
			{
				id: "a1",
				role: "assistant",
				content: [],
				timestamp: baseTs + 1000,
				usage: { input: 600, output: 50, cacheRead: 300, cacheWrite: 100 }, // 300 / 1000 = 30%
			},
			{
				id: "a2",
				role: "assistant",
				content: [],
				timestamp: baseTs + 2000,
				stopReason: "error",
				usage: { input: 1, output: 0, cacheRead: 9999, cacheWrite: 0 },
			},
			{
				id: "a3",
				role: "assistant",
				content: [],
				timestamp: baseTs + 3000,
				stopReason: "pending",
				usage: { input: 1, output: 0, cacheRead: 8888, cacheWrite: 0 },
			},
			{
				id: "a4",
				role: "assistant",
				content: [],
				timestamp: baseTs + 4000,
				stopReason: "aborted",
				usage: { input: 1, output: 0, cacheRead: 7777, cacheWrite: 0 },
			},
		];
		renderInput({ stats, contextVisible: true, contextSource: contextSourceOf(messages) });
		const cachePill = screen.getByTestId("composer-tray-cache");
		expect(within(cachePill).getByTestId("composer-tray-cache-value").textContent).toBe("30%");
		fireEvent.click(cachePill);
		expect(screen.getByTestId("cache-hero-value").textContent).toBe("30%");
		expect(screen.getByTestId("cache-detail-read").textContent).toContain("300 tokens");
		expect(screen.getByTestId("cache-detail-write").textContent).toContain("100 tokens");
		expect(screen.getByTestId("cache-detail-input").textContent).toContain("600 tokens");
		expect(screen.getByTestId("cache-summary").textContent).toContain("700 新增");

		// cacheRead 覆盖全部输入算 100%；其余按弹窗口径最多 99%
		cleanup();
		renderInput({
			contextVisible: true,
			contextSource: contextSourceOf([
				{ role: "user", content: [] },
				{ role: "assistant", content: [], usage: { input: 0, output: 0, cacheRead: 1000, cacheWrite: 0 } },
			]),
		});
		expect(within(screen.getByTestId("composer-tray-cache")).getByTestId("composer-tray-cache-value").textContent).toBe("100%");

		cleanup();
		renderInput({
			contextVisible: true,
			contextSource: contextSourceOf([
				{ role: "user", content: [] },
				{ role: "assistant", content: [], usage: { input: 1, output: 0, cacheRead: 9999, cacheWrite: 0 } },
			]),
		});
		expect(within(screen.getByTestId("composer-tray-cache")).getByTestId("composer-tray-cache-value").textContent).toBe("99%");
	});

	it("流式 token 与速率刷新不扫描历史消息；消息结束/压缩后刷新命中率，不保留陈旧值", () => {
		stubGit();
		const baseTs = 1_700_000_000_000;
		let historyReads = 0;
		const track = (list: TestContextMessage[]): TestContextMessage[] =>
			new Proxy(list, {
				get(target, prop, receiver) {
					if (typeof prop === "string" && /^\d+$/.test(prop)) {
						const index = Number(prop);
						// 尾部读取是 O(1) 信号；扫描历史会读到倒数第二条及更早的消息
						if (index < target.length - 1) historyReads += 1;
					}
					return Reflect.get(target, prop, receiver);
				},
			}) as TestContextMessage[];
		let rawMessages: TestContextMessage[] = [
			{ role: "user", content: [{ type: "text", text: "hello" }], timestamp: baseTs },
			{
				role: "assistant",
				content: [{ type: "text", text: "hi" }],
				timestamp: baseTs + 1000,
				usage: { input: 1000, output: 100, cacheRead: 500, cacheWrite: 0 },
			},
		];
		let messages: TestContextMessage[] = track(rawMessages);
		const getMessages = vi.fn(() => messages);
		const contextSource = { getMessages, sessionId: "s1" } as unknown as ContextSourceProp;
		const stats: WebStats = {
			userMessages: 1,
			assistantMessages: 1,
			toolCalls: 0,
			totalMessages: 2,
			tokens: { input: 1000, output: 100, cacheRead: 500, cacheWrite: 0, total: 1600 },
			cost: 0,
			llmMs: 1000,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 1000,
			decodeTokens: 100,
		};
		const baseTrajectory = [
			{ seq: 1, kind: "user", ts: baseTs, detail: "hello" },
			{ seq: 2, kind: "message", ts: baseTs + 1000, title: "assistant", tokens: { input: 1000, output: 100, cacheRead: 500 } },
		] as const;
		const rerenderWith = (view: ReturnType<typeof renderInput>, options: {
			stats?: WebStats;
			trajectory?: unknown;
			isStreaming?: boolean;
		}) =>
			view.rerender(
				<ChatInput
					isStreaming={options.isStreaming ?? false}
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
					cwd="/work/repo"
					stats={options.stats ?? stats}
					trajectory={(options.trajectory ?? baseTrajectory) as unknown as ComponentProps<typeof ChatInput>["trajectory"]}
					contextVisible
					contextSource={contextSource}
					onSend={vi.fn(async () => ({ success: true }))}
					onSteer={vi.fn(async () => ({ success: true }))}
					onAbort={vi.fn()}
					onSelectModel={vi.fn()}
					onSelectLevel={vi.fn()}
				/>,
			);
		const view = renderInput({
			cwd: "/work/repo",
			stats,
			trajectory: baseTrajectory as unknown as ComponentProps<typeof ChatInput>["trajectory"],
			contextVisible: true,
			contextSource,
		});
		expect(historyReads).toBeGreaterThan(0);
		expect(within(screen.getByTestId("composer-tray-cache")).getByTestId("composer-tray-cache-value").textContent).toBe("33%");

		// 第一条流式 token 到达：追加 pending assistant，尾部结构变化，重算一次；仍取上一条已完成用量 33%
		const pendingBase: TestContextMessage = {
			role: "assistant",
			streamId: "s2",
			stopReason: "pending",
			timestamp: baseTs + 2000,
			content: [{ type: "text", text: "he" }],
		};
		rawMessages = [...rawMessages, pendingBase];
		messages = track(rawMessages);
		rerenderWith(view, {
			isStreaming: true,
			trajectory: [...baseTrajectory, { seq: 3, kind: "message", ts: baseTs + 2000, title: "assistant" }],
		});
		const readsAfterStreamStart = historyReads;
		expect(readsAfterStreamStart).toBeGreaterThan(0);

		// 后续流式 token 只改正文 + 速率刷新换 trajectory 引用：尾部信号不变，不扫描历史
		for (let i = 0; i < 4; i += 1) {
			rawMessages = [
				...rawMessages.slice(0, -1),
				{ ...pendingBase, content: [{ type: "text", text: `he${"l".repeat(i + 1)}` }] },
			];
			messages = track(rawMessages);
			rerenderWith(view, {
				isStreaming: true,
				trajectory: [...baseTrajectory, { seq: 3 + i, kind: "message", ts: baseTs + 2000 + i, title: "assistant" }],
			});
		}
		expect(historyReads).toBe(readsAfterStreamStart);

		// 消息结束：真实用量信号变化，重新读取并刷新命中率 900 / (100 + 900) = 90%
		rawMessages = [
			...rawMessages.slice(0, -1),
			{
				role: "assistant",
				content: [{ type: "text", text: "hello" }],
				timestamp: baseTs + 2000,
				stopReason: "stop",
				usage: { input: 100, output: 50, cacheRead: 900, cacheWrite: 0 },
			},
		];
		messages = track(rawMessages);
		const nextStats: WebStats = {
			...stats,
			assistantMessages: 2,
			totalMessages: 3,
			tokens: { input: 1100, output: 150, cacheRead: 1400, cacheWrite: 0, total: 2650 },
		};
		rerenderWith(view, { stats: nextStats });
		expect(historyReads).toBeGreaterThan(readsAfterStreamStart);
		expect(within(screen.getByTestId("composer-tray-cache")).getByTestId("composer-tray-cache-value").textContent).toBe("90%");

		// 压缩后有效上下文里没有新的真实用量：刷新为 —，不能保留压缩前的 90% 陈旧值
		rawMessages = [
			...rawMessages,
			{
				role: "summary",
				summaryKind: "compaction",
				content: [{ type: "text", text: "summary" }],
				timestamp: baseTs + 3000,
			},
		];
		messages = track(rawMessages);
		rerenderWith(view, { stats: nextStats });
		expect(within(screen.getByTestId("composer-tray-cache")).getByTestId("composer-tray-cache-value").textContent).toBe("—");
	});

	it("缓存浮窗：Esc/关闭按钮/点外关闭并恢复焦点，与分支和速度互斥，不抢占上下文胶囊", async () => {
		stubGit({
			isRepo: true,
			ahead: 1,
			insertions: 5,
			deletions: 2,
		});
		const stats: WebStats = {
			userMessages: 2,
			assistantMessages: 2,
			toolCalls: 0,
			totalMessages: 4,
			tokens: { input: 100, output: 50, cacheRead: 9900, cacheWrite: 0, total: 10050 },
			cost: 0.01,
			llmMs: 2000,
			toolMs: 0,
			ttftMs: 0,
			ttftSteps: 0,
			decodeMs: 2000,
			decodeTokens: 50,
		};
		const trajectory = [
			{ seq: 1, kind: "user", ts: 1, detail: "hi" },
			{ seq: 2, kind: "message", ts: 2, title: "assistant", tokens: { input: 100, output: 50, cacheRead: 9900 }, timing: { durationMs: 2000 } },
		] as unknown as ComponentProps<typeof ChatInput>["trajectory"];
		renderInput({
			cwd: "/work/repo",
			stats,
			trajectory,
			contextVisible: true,
			contextPercent: 59,
			contextTokens: 118000,
			contextWindow: 200000,
			contextSource: contextSourceOf([
				{ role: "user", content: [] },
				{ role: "assistant", content: [], usage: { input: 100, output: 50, cacheRead: 9900, cacheWrite: 0 } },
			]),
		});
		const branchBtn = await screen.findByTestId("composer-branch-btn");
		const speedBtn = screen.getByTestId("composer-tray-speed");
		const cacheBtn = screen.getByTestId("composer-tray-cache");
		expect(within(cacheBtn).getByTestId("composer-tray-cache-value").textContent).toBe("99%");

		// 点缓存胶囊打开详情，且不打开其他胶囊
		cacheBtn.focus();
		fireEvent.click(cacheBtn);
		expect(screen.getByTestId("cache-popover").getAttribute("role")).toBe("dialog");
		expect(cacheBtn.getAttribute("aria-expanded")).toBe("true");
		expect(speedBtn.getAttribute("aria-expanded")).toBe("false");
		expect(branchBtn.getAttribute("aria-expanded")).toBe("false");

		// Esc 关闭并恢复焦点到缓存胶囊
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("cache-popover")).toBeNull());
		expect(document.activeElement).toBe(cacheBtn);
		expect(cacheBtn.getAttribute("aria-expanded")).toBe("false");

		// 关闭按钮同样关闭并恢复焦点
		fireEvent.click(cacheBtn);
		expect(screen.getByTestId("cache-popover")).toBeTruthy();
		fireEvent.click(screen.getByTestId("cache-close-btn"));
		await waitFor(() => expect(screen.queryByTestId("cache-popover")).toBeNull());
		expect(document.activeElement).toBe(cacheBtn);

		// 点外部关闭
		fireEvent.click(cacheBtn);
		expect(screen.getByTestId("cache-popover")).toBeTruthy();
		fireEvent.mouseDown(document.body);
		await waitFor(() => expect(screen.queryByTestId("cache-popover")).toBeNull());

		// 与速度浮窗互斥
		fireEvent.click(cacheBtn);
		expect(screen.getByTestId("cache-popover")).toBeTruthy();
		fireEvent.click(speedBtn);
		expect(screen.queryByTestId("cache-popover")).toBeNull();
		expect(screen.getByTestId("speed-popover")).toBeTruthy();
		expect(cacheBtn.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(cacheBtn);
		expect(screen.queryByTestId("speed-popover")).toBeNull();
		expect(screen.getByTestId("cache-popover")).toBeTruthy();
		expect(speedBtn.getAttribute("aria-expanded")).toBe("false");

		// 与分支摘要浮窗互斥
		fireEvent.click(branchBtn);
		await screen.findByTestId("branch-summary-popover");
		await waitFor(() => expect(screen.queryByTestId("cache-popover")).toBeNull());
		fireEvent.click(cacheBtn);
		await waitFor(() => expect(screen.queryByTestId("branch-summary-popover")).toBeNull());
		expect(screen.getByTestId("cache-popover")).toBeTruthy();

		// 点上下文胶囊（按下指针即让缓存浮窗关闭），打开原上下文弹窗
		const contextBtn = screen.getByRole("button", { name: /上下文/ });
		fireEvent.mouseDown(contextBtn);
		fireEvent.click(contextBtn);
		await waitFor(() => expect(screen.queryByTestId("cache-popover")).toBeNull());
		const modal = await screen.findByTestId("context-inspector-modal");
		expect(modal).toBeTruthy();
	});

	it("缓存浮窗响应式定位：320px 窄屏不裁切、底部空间足够向上弹出、resize 重算", async () => {
		const originalWidth = window.innerWidth;
		const originalHeight = window.innerHeight;
		const setViewport = (w: number, h: number) => {
			Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
			Object.defineProperty(window, "innerHeight", { configurable: true, value: h });
			Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: w });
			Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: h });
		};
		try {
			setViewport(1280, 800);
			renderInput({
				contextVisible: true,
				contextSource: contextSourceOf([
					{ role: "user", content: [] },
					{ role: "assistant", content: [], usage: { input: 100, output: 10, cacheRead: 9900, cacheWrite: 0 } },
				]),
			});
			const trigger = screen.getByTestId("composer-tray-cache");
			let mockRect = { left: 1180, right: 1240, top: 740, bottom: 762, width: 60, height: 22, x: 1180, y: 740, toJSON: () => {} };
			vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(() => mockRect as DOMRect);
			fireEvent.click(trigger);
			const popover = await screen.findByTestId("cache-popover");
			expect(popover.getAttribute("data-placement")).toBe("up");
			expect(parseFloat(popover.style.width)).toBe(300);
			expect(parseFloat(popover.style.left) + 300).toBeLessThanOrEqual(1280 - 8);
			// 浮窗底边在触发胶囊上方留 8px，不遮挡同排其他胶囊（jsdom 无布局高度，按默认 240 估算）
			expect(parseFloat(popover.style.top)).toBeLessThanOrEqual(740 - 8 - 240 + 0.5);

			setViewport(320, 568);
			mockRect = { left: 250, right: 310, top: 510, bottom: 532, width: 60, height: 22, x: 250, y: 510, toJSON: () => {} };
			fireEvent(window, new Event("resize"));
			await waitFor(() => {
				expect(parseFloat(popover.style.width)).toBe(300);
				expect(parseFloat(popover.style.left)).toBeGreaterThanOrEqual(8);
				expect(parseFloat(popover.style.left) + parseFloat(popover.style.width)).toBeLessThanOrEqual(312);
			});
		} finally {
			setViewport(originalWidth, originalHeight);
		}
	});

	it("320/360/390 窄屏样式收紧且不隐藏缓存或分支统计：保持默认透明与悬停胶囊", () => {
		const css = readFileSync(path.resolve(process.cwd(), "src/components/chat-input/composer.css"), "utf8");
		const media = css.match(/@media \(max-width: 600px\)\s*\{[^}]*\.pw-composer-tray\s*\{[^}]*\}/)?.[0] ?? "";
		expect(media).toContain("gap: 6px");
		expect(media).toContain("padding-inline: 4px");

		const mid = css.match(/@container pw-tray \(max-width: 480px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
		expect(mid).toContain(".pw-tray-cache");
		expect(mid).toContain(".pw-tray-cache > svg");
		expect(mid).toContain(".pw-tray-context-btn > svg");
		expect(mid).not.toMatch(/\.pw-tray-cache[^}]*display:\s*none/);

		const narrow = css.match(/@container pw-tray \(max-width: 330px\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
		expect(narrow).toContain(".pw-tray-speed,\n\t.pw-tray-cache,\n\t.pw-tray-context-btn");
		expect(narrow).toContain(".pw-tray-cache > svg");
		expect(narrow).toContain(".pw-tray-context-btn > svg");
		expect(narrow).toContain("font-size: 10px");
		expect(narrow).not.toMatch(/\.pw-tray-cache[^}]*display:\s*none/);
		expect(narrow).not.toMatch(/\.pw-branch-pill-diff[^}]*display:\s*none/);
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
