// @vitest-environment jsdom
/**
 * Track 5 — 右侧标签条 `+` 弹出菜单与实心放大标签胶囊：
 * - 点击 `+` 打开锚定菜单，而不是把当前面板替换成工具首页；
 * - 菜单仅包含 4 个右栏工具（终端 / Git / 产物 / 导入会话）及其 T/G/A/I 快捷键角标；
 * - 支持 ↑/↓/Home/End/Enter/Esc、Tab、点击外部关闭与 ARIA menu 语义；
 * - 选择 `终端` 时优先调用 onNewTerminal，否则回落 onSelect("terminal")。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { DrawerTabs } from "@/components/drawer/DrawerTabs";
import { nextSectionAfterClosingTab, type DrawerSectionValue, type DrawerTabId, type TerminalTabMeta } from "@/components/drawer/drawer-tabs";

const DEFAULT_TERMINAL_META: TerminalTabMeta = { label: "终端", running: false, terminalId: null };

function MenuHarness({
	initialTabs = ["terminal"],
	initialSection = "terminal",
	onSelectSpy,
	onGoHomeSpy,
	onNewTerminal,
	onCollapseSpy,
}: {
	initialTabs?: DrawerTabId[];
	initialSection?: DrawerSectionValue;
	onSelectSpy?: (id: DrawerTabId) => void;
	onGoHomeSpy?: () => void;
	onNewTerminal?: () => void;
	onCollapseSpy?: () => void;
}) {
	const [tabs, setTabs] = useState<DrawerTabId[]>(initialTabs);
	const [section, setSection] = useState<DrawerSectionValue>(initialSection);
	return (
		<div>
			<span data-testid="section-state">{section}</span>
			<DrawerTabs
				panelId="drawer-content"
				tabs={tabs}
				section={section}
				terminalMeta={DEFAULT_TERMINAL_META}
				onSelect={(id) => {
					onSelectSpy?.(id);
					setTabs((current) => (current.includes(id) ? current : [...current, id]));
					setSection(id);
				}}
				onCloseTab={(id) => {
					setTabs((current) => current.filter((item) => item !== id));
					setSection((current) => nextSectionAfterClosingTab(tabs, id, current));
				}}
				onNewTerminal={onNewTerminal}
				onGoHome={() => {
					onGoHomeSpy?.();
					setSection("home");
				}}
				onCollapse={() => onCollapseSpy?.()}
			/>
		</div>
	);
}

function openMenu() {
	const trigger = screen.getByTestId("drawer-add-tool");
	fireEvent.click(trigger);
	const menu = screen.getByRole("menu");
	return { trigger, menu };
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("DrawerTabs + add-tool popover menu", () => {
	it("opens an anchored menu instead of navigating home when clicking +", () => {
		const onGoHome = vi.fn();
		render(<MenuHarness initialTabs={["terminal"]} initialSection="terminal" onGoHomeSpy={onGoHome} />);
		const trigger = screen.getByTestId("drawer-add-tool");
		expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(trigger);

		expect(screen.getByTestId("section-state").textContent).toBe("terminal");
		expect(onGoHome).not.toHaveBeenCalled();
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
		const menu = screen.getByRole("menu");
		expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
		expect(menu.getAttribute("data-open")).toBe("true");
		expect(menu.className).toContain("pw-popup-motion");
		// 渲染到 body 的固定定位浮层，不被标签条横向滚动容器裁剪
		expect(menu.parentElement).toBe(document.body);

		// 仅 4 个右栏工具，按固定顺序，不含文件 / 看板
		const items = within(menu).getAllByRole("menuitem");
		expect(items.map((item) => item.textContent)).toEqual(["终端T", "GitG", "产物A", "导入会话I"]);
		expect(items.map((item) => item.getAttribute("data-testid"))).toEqual([
			"drawer-add-tool-terminal",
			"drawer-add-tool-git",
			"drawer-add-tool-artifacts",
			"drawer-add-tool-import",
		]);
		expect(within(menu).queryByText("看板")).toBeNull();
		expect(within(menu).queryByText("文件")).toBeNull();
		expect(items.filter((item) => item.getAttribute("role") === "menuitem")).toHaveLength(4);
		// 打开后焦点落入首项，方便直接键盘操作
		expect(document.activeElement).toBe(items[0]);
	});

	it("selects a tool through onSelect(id), closes the menu and returns focus to +", async () => {
		const onSelect = vi.fn();
		render(<MenuHarness initialTabs={["terminal"]} initialSection="terminal" onSelectSpy={onSelect} />);
		const { trigger, menu } = openMenu();

		fireEvent.click(within(menu).getByTestId("drawer-add-tool-git"));

		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect).toHaveBeenCalledWith("git");
		expect(screen.getByTestId("section-state").textContent).toBe("git");
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(trigger.getAttribute("aria-controls")).toBeNull();
		expect(document.activeElement).toBe(trigger);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// 产物 / 导入会话同样走 onSelect
		const second = openMenu();
		fireEvent.click(within(second.menu).getByTestId("drawer-add-tool-artifacts"));
		expect(onSelect).toHaveBeenLastCalledWith("artifacts");
		const third = openMenu();
		fireEvent.click(within(third.menu).getByTestId("drawer-add-tool-import"));
		expect(onSelect).toHaveBeenLastCalledWith("import");
		expect(screen.getByTestId("section-state").textContent).toBe("import");
	});

	it("calls onSelect(id) for every item and invokes the optional onNewTerminal hook for terminal", () => {
		const onSelect = vi.fn();
		const onNewTerminal = vi.fn();
		const first = render(
			<MenuHarness initialTabs={[]} initialSection="home" onSelectSpy={onSelect} onNewTerminal={onNewTerminal} />,
		);
		const menu = openMenu().menu;
		fireEvent.click(within(menu).getByTestId("drawer-add-tool-terminal"));
		expect(onSelect).toHaveBeenCalledTimes(1);
		expect(onSelect).toHaveBeenCalledWith("terminal");
		expect(onNewTerminal).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("section-state").textContent).toBe("terminal");
		first.unmount();

		// 未提供 onNewTerminal 时干净回落到 onSelect("terminal")
		const fallbackSelect = vi.fn();
		render(<MenuHarness initialTabs={[]} initialSection="home" onSelectSpy={fallbackSelect} />);
		fireEvent.click(within(openMenu().menu).getByTestId("drawer-add-tool-terminal"));
		expect(fallbackSelect).toHaveBeenCalledTimes(1);
		expect(fallbackSelect).toHaveBeenCalledWith("terminal");
		expect(screen.getByTestId("section-state").textContent).toBe("terminal");
	});

	it("supports ↑/↓/Home/End/Enter/Esc keyboard navigation with roving focus", async () => {
		const onSelect = vi.fn();
		render(<MenuHarness initialTabs={["terminal"]} initialSection="terminal" onSelectSpy={onSelect} />);
		const trigger = screen.getByTestId("drawer-add-tool");
		trigger.focus();

		// 触发器上按 ArrowDown 打开菜单并聚焦首项
		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		const menu = screen.getByRole("menu");
		const items = within(menu).getAllByRole("menuitem");
		expect(document.activeElement).toBe(items[0]);

		fireEvent.keyDown(menu, { key: "ArrowDown" });
		expect(document.activeElement).toBe(items[1]);
		fireEvent.keyDown(menu, { key: "End" });
		expect(document.activeElement).toBe(items[3]);
		fireEvent.keyDown(menu, { key: "ArrowDown" }); // wrap to first
		expect(document.activeElement).toBe(items[0]);
		fireEvent.keyDown(menu, { key: "ArrowUp" }); // wrap to last
		expect(document.activeElement).toBe(items[3]);
		fireEvent.keyDown(menu, { key: "Home" });
		expect(document.activeElement).toBe(items[0]);

		// Enter 激活当前聚焦项
		fireEvent.keyDown(menu, { key: "ArrowDown" });
		expect(document.activeElement).toBe(items[1]);
		fireEvent.keyDown(menu, { key: "Enter" });
		expect(onSelect).toHaveBeenCalledWith("git");
		expect(screen.getByTestId("section-state").textContent).toBe("git");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// Esc 关闭并把焦点还给 +
		const reopened = openMenu();
		expect(document.activeElement).toBe(within(reopened.menu).getAllByRole("menuitem")[0]);
		fireEvent.keyDown(reopened.menu, { key: "Escape" });
		expect(reopened.trigger.getAttribute("aria-expanded")).toBe("false");
		expect(document.activeElement).toBe(reopened.trigger);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// ArrowUp 从触发器打开时聚焦末项；Enter 也能从触发器打开菜单（兼容脚本派发 keydown）
		fireEvent.keyDown(reopened.trigger, { key: "ArrowUp" });
		const upMenu = screen.getByRole("menu");
		expect(document.activeElement).toBe(within(upMenu).getAllByRole("menuitem")[3]);
		fireEvent.keyDown(upMenu, { key: "Escape" });
		expect(reopened.trigger.getAttribute("aria-expanded")).toBe("false");
		fireEvent.keyDown(reopened.trigger, { key: "Enter" });
		const enterMenu = screen.getByRole("menu");
		expect(document.activeElement).toBe(within(enterMenu).getAllByRole("menuitem")[0]);
	});

	it("dismisses on outside pointerdown, focus leaving the menu, trigger toggle and Tab", async () => {
		render(<MenuHarness initialTabs={["terminal"]} initialSection="terminal" />);
		const trigger = screen.getByTestId("drawer-add-tool");

		// 点击外部（pointerdown 与 mousedown 均可关闭）
		openMenu();
		fireEvent.pointerDown(document.body);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		openMenu();
		fireEvent.mouseDown(document.body);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// 再次点击 + 切换关闭
		openMenu();
		fireEvent.click(trigger);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// 焦点移到菜单外关闭
		openMenu();
		const outside = document.createElement("button");
		document.body.appendChild(outside);
		fireEvent.focusIn(outside);
		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		outside.remove();
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		// Tab 收起菜单（不阻止默认 Tab 行为）
		const reopened = openMenu();
		fireEvent.keyDown(reopened.menu, { key: "Tab" });
		expect(reopened.trigger.getAttribute("aria-expanded")).toBe("false");
	});

	it("keeps onGoHome only for the back button and when no tabs remain", () => {
		const onGoHome = vi.fn();
		render(<MenuHarness initialTabs={["terminal"]} initialSection="terminal" onGoHomeSpy={onGoHome} />);
		fireEvent.click(screen.getByTestId("drawer-back-home"));
		expect(onGoHome).toHaveBeenCalledTimes(1);
		expect(screen.getByTestId("section-state").textContent).toBe("home");
		expect(screen.queryByTestId("drawer-back-home")).toBeNull();

		// 0 个标签时回到 home 视图，+ 仍只负责打开菜单
		cleanup();
		const homeGo = vi.fn();
		render(<MenuHarness initialTabs={[]} initialSection="home" onGoHomeSpy={homeGo} />);
		openMenu();
		expect(homeGo).not.toHaveBeenCalled();
		expect(screen.getByTestId("section-state").textContent).toBe("home");
	});
});

describe("Track 5 CSS contracts", () => {
	const source = readFileSync(resolve(process.cwd(), "src/components/drawer/Drawer.module.css"), "utf8");
	const block = (selector: string): string => {
		const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(source);
		expect(match, `missing rule ${selector}`).toBeTruthy();
		return match![1]!;
	};

	it("makes tab pills bigger, solid and elevated in active state", () => {
		const tabItem = block(".tabItem");
		expect(tabItem).toMatch(/height:\s*34px/);
		expect(tabItem).toMatch(/border-radius:\s*10px/);
		expect(tabItem).toMatch(/max-width:\s*184px/);
		expect(tabItem).toMatch(/font-size:\s*14px/);

		const active = block('.tabItem[data-active="true"]');
		expect(active).toContain("var(--dsw-bg-elevated)");
		expect(active).toContain("var(--dsw-layer-3)");
		expect(active).toContain("1px solid var(--dsw-border-l3)");
		expect(active).toContain("0 1px 3px rgba(0, 0, 0, 0.28)");
		expect(active).toMatch(/font-size:\s*14px/);
		expect(active).toMatch(/font-weight:\s*600/);

		expect(source).toMatch(/\.tabIcon\s*\{[^}]*width:\s*19px/);
		expect(source).toMatch(/\.tabIcon svg\s*\{[^}]*width:\s*19px/);
		expect(block(".tabDot")).toMatch(/width:\s*7px/);
		expect(block(".stripAction")).toMatch(/width:\s*34px/);
		expect(block(".stripAction")).toMatch(/height:\s*34px/);
	});

	it("styles the + popover menu with crisp elevation for dark and light themes", () => {
		const addMenu = block(".addMenu");
		expect(addMenu).toContain("var(--dsw-layer-2)");
		expect(addMenu).toContain("box-shadow: var(--pw-shadow-floating)");
		expect(addMenu).toContain("border-radius: 14px");
		expect(block(".addMenuItem")).toMatch(/min-height:\s*36px/);
		expect(block(".addMenuKey")).toContain("var(--font-mono)");
	});
});
