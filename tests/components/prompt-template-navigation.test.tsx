// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionSidebar } from "@/components/SessionSidebar";

afterEach(cleanup);

describe("unified marketplace sidebar navigation", () => {
	it.each([false, true])("shows marketplace entry and keeps it active for legacy prompts view with collapsed=%s", (collapsed) => {
		const onSelectView = vi.fn();
		const { container } = render(<SessionSidebar sessions={[]} addedWorkspaces={[]} currentPath={null} groupBy="workspace" orderBy="updated"
			setGroupBy={vi.fn()} setOrderBy={vi.fn()} collapsed={collapsed} onToggleCollapse={vi.fn()} onOpen={vi.fn()} onNew={vi.fn()}
			onNewInWorkspace={vi.fn()} onRename={vi.fn(async () => {})} onOpenSettings={vi.fn()} onAddWorkspace={vi.fn()} activeView="prompts" onSelectView={onSelectView} />);
		const marketplace = screen.getByRole("button", { name: "市场" });
		const usage = screen.getByRole("button", { name: "用量" });
		fireEvent.click(marketplace);
		expect(onSelectView).toHaveBeenCalledWith("marketplace");
		const buttons = [...container.querySelectorAll<HTMLElement>("button")];
		expect(buttons.indexOf(usage)).toBeGreaterThan(buttons.indexOf(marketplace));
		expect(screen.queryByRole("button", { name: "技能" })).toBeNull();
		expect(screen.queryByRole("button", { name: "扩展" })).toBeNull();
		expect(screen.queryByRole("button", { name: "提示词模板" })).toBeNull();
		if (!collapsed) expect(marketplace.getAttribute("data-active")).toBe("true");
	});
});
