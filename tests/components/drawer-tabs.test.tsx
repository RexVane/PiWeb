// @vitest-environment jsdom
/**
 * 右侧动态标签条（DrawerTabs）：
 * - 每项始终有图标 + 可读名称 + 独立关闭键（长名只在限定 max-width 内省略，不挤压按钮）；
 * - 标签项不参与收缩，超出时仅标签条横向滚动（CSS 契约回归检查）；
 * - 打开 / 键盘选择 / 切换 / 关闭后，选中的一项（连同 ×）自动滚进标签条可见区域；
 * - 自动滚动只改标签条自身的 scrollLeft：不调用 scrollIntoView、不移动焦点、不打断用户手动滚动。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { DrawerTabs, tabScrollDelta } from "@/components/drawer/DrawerTabs";
import { nextSectionAfterClosingTab, type DrawerSectionValue, type DrawerTabId, type TerminalTabMeta } from "@/components/drawer/drawer-tabs";

const EDGE = 4;
const VIEW_LEFT = 100;
const VIEW_WIDTH = 240;
const VIEW_RIGHT = VIEW_LEFT + VIEW_WIDTH;

/** 模拟 348px 右栏下标签条的真实布局：标签条可视宽 240px，5 个标签总宽 461px（需要横滚）。 */
const FIVE_TABS: Array<{ id: DrawerTabId; width: number }> = [
	{ id: "project", width: 74 },
	{ id: "board", width: 74 },
	{ id: "import", width: 98 },
	{ id: "terminal", width: 128 },
	{ id: "git", width: 71 },
];

interface LayoutItem {
	id: string;
	offset: number;
	width: number;
}

function makeRect(left: number, width: number): DOMRect {
	return {
		left,
		right: left + width,
		width,
		height: 28,
		top: 0,
		bottom: 28,
		x: left,
		y: 0,
		toJSON: () => ({}),
	} as DOMRect;
}

/**
 * 给 jsdom 装一个极简的标签条布局模型：
 * getBoundingClientRect 按 scrollLeft 返回相对视口的位置，scrollLeft 的 setter 按 maxScroll 夹紧。
 */
function installStripLayout(items: Array<{ id: DrawerTabId; width: number }>) {
	const layout: LayoutItem[] = [];
	let offset = 0;
	for (const item of items) {
		layout.push({ id: item.id, offset, width: item.width });
		offset += item.width + 4;
	}
	const totalWidth = Math.max(0, offset - 4);
	const maxScroll = Math.max(0, totalWidth - VIEW_WIDTH);
	const state = { scrollLeft: 0 };

	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
		const testId = this.getAttribute("data-testid");
		if (testId === "drawer-tablist") return makeRect(VIEW_LEFT, VIEW_WIDTH);
		if (testId?.startsWith("drawer-tab-item-")) {
			const id = testId.slice("drawer-tab-item-".length);
			const item = layout.find((entry) => entry.id === id);
			if (item) return makeRect(VIEW_LEFT + item.offset - state.scrollLeft, item.width);
		}
		return makeRect(0, 0);
	});

	Object.defineProperty(HTMLElement.prototype, "scrollLeft", {
		configurable: true,
		get(this: HTMLElement) {
			return this.getAttribute("data-testid") === "drawer-tablist" ? state.scrollLeft : 0;
		},
		set(this: HTMLElement, value: number) {
			if (this.getAttribute("data-testid") !== "drawer-tablist") return;
			const next = Number(value);
			state.scrollLeft = Number.isFinite(next) ? Math.max(0, Math.min(next, maxScroll)) : 0;
		},
	});

	return {
		state,
		maxScroll,
		rectOf(id: DrawerTabId) {
			const item = layout.find((entry) => entry.id === id)!;
			const left = VIEW_LEFT + item.offset - state.scrollLeft;
			return { left, right: left + item.width };
		},
		/** 选中项完整落在标签条可视区域内（含右侧 ×，不要求贴边留白）。 */
		isFullyVisible(id: DrawerTabId) {
			const rect = this.rectOf(id);
			return rect.left >= VIEW_LEFT - 0.01 && rect.right <= VIEW_RIGHT + 0.01;
		},
		/** 选中项完整可见且左右至少留有 4px 呼吸边距。 */
		hasBreathingRoom(id: DrawerTabId) {
			const rect = this.rectOf(id);
			return rect.left >= VIEW_LEFT + EDGE - 0.01 && rect.right <= VIEW_RIGHT - EDGE + 0.01;
		},
	};
}

const DEFAULT_TERMINAL_META: TerminalTabMeta = { label: "终端", running: false, terminalId: null };

function TabsHarness({
	initialTabs,
	initialSection,
	terminalMeta = DEFAULT_TERMINAL_META,
}: {
	initialTabs: DrawerTabId[];
	initialSection: DrawerSectionValue;
	terminalMeta?: TerminalTabMeta;
}) {
	const [tabs, setTabs] = useState<DrawerTabId[]>(initialTabs);
	const [section, setSection] = useState<DrawerSectionValue>(initialSection);
	const select = (id: DrawerTabId) => setSection(id);
	const close = (id: DrawerTabId) => {
		const nextSection = nextSectionAfterClosingTab(tabs, id, section);
		setTabs((current) => current.filter((item) => item !== id));
		setSection(nextSection);
	};
	return (
		<DrawerTabs
			panelId="drawer-content"
			tabs={tabs}
			section={section}
			terminalMeta={terminalMeta}
			onSelect={select}
			onCloseTab={close}
			onGoHome={() => setSection("home")}
			onCollapse={() => {}}
		/>
	);
}

function tablist(): HTMLElement {
	return screen.getByTestId("drawer-tablist");
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	delete (HTMLElement.prototype as { scrollLeft?: unknown }).scrollLeft;
});

describe("tabScrollDelta", () => {
	it("returns a delta only when the tab (with its close button) is outside the visible strip", () => {
		const view = { left: 100, right: 340 };
		expect(tabScrollDelta(view, { left: 120, right: 200 })).toBe(0);
		// 恰好贴边（含 4px 呼吸边距）也不动
		expect(tabScrollDelta(view, { left: 104, right: 336 })).toBe(0);
		// 左侧被裁：向左滚
		expect(tabScrollDelta(view, { left: 90, right: 170 })).toBe(-14);
		// 右侧（含 ×）被裁：向右滚
		expect(tabScrollDelta(view, { left: 300, right: 400 })).toBe(64);
		// 自定义边距
		expect(tabScrollDelta(view, { left: 102, right: 200 }, 0)).toBe(0);
		expect(tabScrollDelta(view, { left: 102, right: 200 }, 8)).toBe(-6);
		// 未布局 / 零宽时不动
		expect(tabScrollDelta({ left: 100, right: 100 }, { left: 90, right: 170 })).toBe(0);
		expect(tabScrollDelta(view, { left: 120, right: 120 })).toBe(0);
	});
});

describe("DrawerTabs structure", () => {
	it("keeps icon, readable label and an independent close button on every tab", () => {
		const longTitle = "一个非常非常长的真实终端标题会被省略号截断";
		render(
			<TabsHarness
				initialTabs={["project", "board", "import", "terminal", "git", "artifacts"]}
				initialSection="project"
				terminalMeta={{ label: longTitle, running: true, terminalId: "t1" }}
			/>,
		);
		const expectedLabels: Record<DrawerTabId, string> = {
			project: "文件",
			board: "看板",
			import: "导入会话",
			terminal: longTitle,
			git: "Git",
			artifacts: "产物",
		};
		expect(tablist().getAttribute("role")).toBe("tablist");
		for (const id of ["project", "board", "import", "terminal", "git", "artifacts"] as const) {
			const item = screen.getByTestId(`drawer-tab-item-${id}`);
			const main = within(item).getByTestId(`drawer-tab-${id}`);
			const close = within(item).getByTestId(`drawer-tab-close-${id}`);
			// 图标始终在
			expect(main.querySelector("svg")).toBeTruthy();
			// 完整名称在 DOM 里（长名由 CSS 省略号截断，title 保留全名）
			expect(main.textContent).toContain(expectedLabels[id]);
			expect(main.getAttribute("title")).toBe(expectedLabels[id]);
			// 关闭键是独立的兄弟按钮，不在主按钮内部（避免嵌套按钮与误触）
			expect(main.contains(close)).toBe(false);
			expect(close.tagName).toBe("BUTTON");
			expect(close.getAttribute("aria-label")).toBe(`关闭 ${expectedLabels[id]}`);
			expect(close.querySelector("svg")).toBeTruthy();
		}
		// 运行中的终端标签保留绿色圆点
		expect(screen.getByTestId("drawer-tab-terminal-dot")).toBeTruthy();
	});

	it("keeps tab items non-shrinking so the strip scrolls instead of squeezing tabs", () => {
		// jsdom 不做布局：直接对 CSS Module 源码做关键声明回归检查（防止再次被 flex 压缩到只剩 ×）
		const cssPath = resolve(process.cwd(), "src/components/drawer/Drawer.module.css");
		const source = readFileSync(cssPath, "utf8");
		const block = (selector: string): string => {
			const match = new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(source);
			expect(match, `missing rule ${selector}`).toBeTruthy();
			return match![1]!;
		};
		const tabsScroll = block(".tabsScroll");
		expect(tabsScroll).toContain("overflow-x: auto");
		expect(tabsScroll).toMatch(/flex:\s*1 1 0%/);
		expect(tabsScroll).toMatch(/min-width:\s*0/);
		const tabItem = block(".tabItem");
		expect(tabItem).toMatch(/flex:\s*0 0 auto/);
		expect(tabItem).toMatch(/max-width:\s*152px/);
		expect(tabItem).toMatch(/max-width:\s*min\(152px, 100%\)/);
		const tabMain = block(".tabMain");
		expect(tabMain).toMatch(/flex:\s*0 1 auto/);
		expect(tabMain).toMatch(/min-width:\s*0/);
		const tabClose = block(".tabClose");
		expect(tabClose).toMatch(/flex:\s*none/);
		const tabLabel = block(".tabLabel");
		expect(tabLabel).toContain("text-overflow: ellipsis");
		expect(tabLabel).toContain("white-space: nowrap");
		// 窄宽紧凑规则保留（仍保证有界 max-width）
		expect(source).toContain("@container drawerStrip (max-width: 340px)");
		expect(source).toMatch(/@container drawerStrip \(max-width: 340px\)[\s\S]*?\.tabItem\s*\{[^}]*max-width:\s*min\(128px, 100%\)/);
	});
});

describe("DrawerTabs auto-scroll", () => {
	it("scrolls the active tab (with its close button) into view on mount, click, keyboard and close", () => {
		const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
		const layout = installStripLayout(FIVE_TABS);

		// 1) 打开时最后一个标签被选中：自动滚到可见区域（整项含 ×）
		render(<TabsHarness initialTabs={["project", "board", "import", "terminal", "git"]} initialSection="git" />);
		expect(layout.state.scrollLeft).toBe(layout.maxScroll);
		expect(layout.isFullyVisible("git")).toBe(true);
		expect(tablist().scrollLeft).toBe(layout.maxScroll);

		// 2) 点击最左侧标签：向左滚回可见区域（滚到最左端，整项含 × 完整可见）
		fireEvent.click(screen.getByTestId("drawer-tab-project"));
		expect(layout.state.scrollLeft).toBe(0);
		expect(layout.isFullyVisible("project")).toBe(true);
		expect(screen.getByTestId("drawer-tab-project").getAttribute("aria-selected")).toBe("true");

		// 3) 键盘 ←/→ 选择：焦点留在标签上，选中的标签（含 ×）自动滚进可见区域
		const projectTab = screen.getByTestId("drawer-tab-project");
		projectTab.focus();
		fireEvent.keyDown(projectTab, { key: "ArrowRight" }); // board
		fireEvent.keyDown(screen.getByTestId("drawer-tab-board"), { key: "ArrowRight" }); // import
		fireEvent.keyDown(screen.getByTestId("drawer-tab-import"), { key: "ArrowRight" }); // terminal
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("true");
		expect(layout.hasBreathingRoom("terminal")).toBe(true);
		expect(layout.state.scrollLeft).toBeGreaterThan(0);
		expect(document.activeElement).toBe(screen.getByTestId("drawer-tab-terminal"));

		fireEvent.keyDown(screen.getByTestId("drawer-tab-terminal"), { key: "End" }); // git（最右）
		expect(screen.getByTestId("drawer-tab-git").getAttribute("aria-selected")).toBe("true");
		expect(layout.isFullyVisible("git")).toBe(true);
		expect(document.activeElement).toBe(screen.getByTestId("drawer-tab-git"));

		// 4) Delete 关闭当前活动标签：切到左邻 terminal，并确保新选中项可见
		fireEvent.keyDown(screen.getByTestId("drawer-tab-git"), { key: "Delete" });
		expect(screen.queryByTestId("drawer-tab-git")).toBeNull();
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("true");
		expect(layout.isFullyVisible("terminal")).toBe(true);

		// 5) 关闭非活动标签（最左 project）：选中项 terminal 仍保持可见
		fireEvent.click(screen.getByTestId("drawer-tab-close-project"));
		expect(screen.queryByTestId("drawer-tab-project")).toBeNull();
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("true");
		expect(layout.isFullyVisible("terminal")).toBe(true);

		// 6) 关闭最左的剩余标签后选中项若被挤出可见区，会自动滚回
		fireEvent.click(screen.getByTestId("drawer-tab-board")); // 选中 board（在最左）
		expect(layout.hasBreathingRoom("board")).toBe(true);
		fireEvent.click(screen.getByTestId("drawer-tab-close-board")); // 关闭活动页 → 右邻 import
		expect(screen.getByTestId("drawer-tab-import").getAttribute("aria-selected")).toBe("true");
		expect(layout.isFullyVisible("import")).toBe(true);

		// 自动滚动只改标签条 scrollLeft，从不调用 scrollIntoView（不会连带滚动页面）
		expect(scrollIntoView).not.toHaveBeenCalled();
	});

	it("scrolls to the newly opened last tab when a tab is appended", () => {
		const layout = installStripLayout(FIVE_TABS);
		const controlled = (tabs: DrawerTabId[], section: DrawerSectionValue) => (
			<DrawerTabs
				panelId="drawer-content"
				tabs={tabs}
				section={section}
				terminalMeta={DEFAULT_TERMINAL_META}
				onSelect={() => {}}
				onCloseTab={() => {}}
				onGoHome={() => {}}
				onCollapse={() => {}}
			/>
		);
		const { rerender } = render(controlled(["project", "board", "import"], "import"));
		// 3 个标签总宽 254px 略超 240px 可视宽：最后一个标签仍完整可见
		expect(layout.isFullyVisible("import")).toBe(true);

		// 追加第 4 个标签 terminal 并切过去：标签条向右滚动，新标签（含 ×）完整可见
		rerender(controlled(["project", "board", "import", "terminal"], "terminal"));
		expect(screen.getByTestId("drawer-tab-terminal").getAttribute("aria-selected")).toBe("true");
		expect(layout.isFullyVisible("terminal")).toBe(true);
		const afterFourth = layout.state.scrollLeft;
		expect(afterFourth).toBeGreaterThan(0);

		// 再追加第 5 个标签 git 并切过去：继续滚到最右，新标签完整可见
		rerender(controlled(["project", "board", "import", "terminal", "git"], "git"));
		expect(screen.getByTestId("drawer-tab-git").getAttribute("aria-selected")).toBe("true");
		expect(layout.isFullyVisible("git")).toBe(true);
		expect(layout.state.scrollLeft).toBeGreaterThan(afterFourth);
		expect(layout.state.scrollLeft).toBe(layout.maxScroll);
	});

	it("does not interrupt manual scrolling, steal focus, or jump on unrelated re-renders", () => {
		const layout = installStripLayout(FIVE_TABS);
		const { rerender } = render(
			<TabsHarness initialTabs={["project", "board", "import", "terminal", "git"]} initialSection="project" />,
		);
		expect(layout.state.scrollLeft).toBe(0);

		// 用户手动把标签条滚到中间，并把焦点放在「打开工具首页」按钮上
		tablist().scrollLeft = 120;
		const addButton = screen.getByTestId("drawer-add-tool");
		addButton.focus();
		expect(layout.state.scrollLeft).toBe(120);

		// 无关更新（终端真实标题变化 / 运行圆点变化）：标签集合与选中项都没变 → 不把滚动位置拉回选中项
		rerender(
			<TabsHarness
				initialTabs={["project", "board", "import", "terminal", "git"]}
				initialSection="project"
				terminalMeta={{ label: "dev server", running: true, terminalId: "t1" }}
			/>,
		);
		expect(layout.state.scrollLeft).toBe(120);
		expect(document.activeElement).toBe(addButton);

		// 再次无关更新：仍然不打断
		rerender(
			<TabsHarness
				initialTabs={["project", "board", "import", "terminal", "git"]}
				initialSection="project"
				terminalMeta={{ label: "dev server", running: false, terminalId: "t1" }}
			/>,
		);
		expect(layout.state.scrollLeft).toBe(120);
		expect(document.activeElement).toBe(addButton);

		// 真正切换选中项时才滚动，且仍不抢焦点（焦点继续留在首页按钮上）
		fireEvent.click(screen.getByTestId("drawer-tab-git"));
		expect(layout.isFullyVisible("git")).toBe(true);
		expect(document.activeElement).toBe(addButton);
	});
});
