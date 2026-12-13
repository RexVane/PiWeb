// @vitest-environment jsdom
/**
 * 右侧抽屉的入口条与「导入会话」标题行。
 *
 * - 改前入口按钮用 onMouseEnter/Leave 直接改 style.background：悬停时点下去这一项变成选中，
 *   移开时「选中就不复原」，底色永远留在上面，之后切到别的入口也还在。
 * - 改前「导入会话」的标题行写的是「右侧抽屉」，还摆在入口条上面；别的入口的标题行都在入口条下面。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { DrawerPanel, type DrawerSection } from "@/components/DrawerPanel";
import type { GrowthApi } from "@/hooks/useGrowth";

vi.mock("@/components/ProjectPanel", () => ({ ProjectPanel: () => <div>project</div> }));
vi.mock("@/components/SessionImportSection", () => ({ SessionImportSection: () => <div>import-body</div> }));
vi.mock("@/components/TerminalPanel", () => ({ TerminalPanel: () => <div>terminal-body</div> }));

afterEach(cleanup);

function Harness({ initial }: { initial: DrawerSection }) {
	const [section, setSection] = useState<DrawerSection>(initial);
	return (
		<DrawerPanel
			cwd="/w"
			section={section}
			onSectionChange={setSection}
			onClose={() => {}}
			growth={{} as GrowthApi}
			workspaceName="w"
			hasSession={false}
			onOpenFileNode={() => {}}
			onError={() => {}}
		/>
	);
}

describe("drawer panel", () => {
	it("keeps the 3 drawer tabs (project, import, terminal) without git or overview", () => {
		render(<Harness initial="project" />);
		const tabs = screen.getAllByRole("tab");
		expect(tabs).toHaveLength(3);
		expect(tabs.map((tab) => tab.getAttribute("data-testid"))).toEqual([
			"drawer-entry-project",
			"drawer-entry-import",
			"drawer-entry-terminal",
		]);
		expect(screen.queryByTestId("drawer-entry-git")).toBeNull();
		expect(screen.queryByTestId("drawer-entry-overview")).toBeNull();
		expect(screen.getByText("project")).toBeTruthy();
	});

	it("moves tab selection and focus with arrows, Home and End", () => {
		render(<Harness initial="project" />);
		expect(screen.queryByTestId("drawer-entry-prompts")).toBeNull();
		const project = screen.getByTestId("drawer-entry-project");
		project.focus();
		fireEvent.keyDown(project, { key: "ArrowRight" });
		expect(document.activeElement).toBe(screen.getByTestId("drawer-entry-import"));
		expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
		fireEvent.keyDown(document.activeElement!, { key: "End" });
		expect(document.activeElement).toBe(screen.getByTestId("drawer-entry-terminal"));
		fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
		expect(document.activeElement).toBe(project);
		fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
		expect(document.activeElement).toBe(screen.getByTestId("drawer-entry-terminal"));
		fireEvent.keyDown(document.activeElement!, { key: "Home" });
		expect(document.activeElement).toBe(project);
		expect(screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0)).toEqual([project]);
		const panel = screen.getByRole("tabpanel");
		expect(project.getAttribute("aria-controls")).toBe(panel.id);
		expect(panel.getAttribute("aria-labelledby")).toBe(project.id);
	});

	it("leaves no hover background behind after clicking a tab", () => {
		render(<Harness initial="project" />);
		const imp = screen.getByTestId("drawer-entry-import");
		fireEvent.mouseEnter(imp);
		fireEvent.click(imp);
		fireEvent.mouseLeave(imp);
		fireEvent.click(screen.getByTestId("drawer-entry-terminal"));
		for (const id of ["project", "import", "terminal"]) {
			expect(screen.getByTestId(`drawer-entry-${id}`).style.background, id).toBe("");
		}
	});

	it("titles the import section below the tab strip like the other panels", () => {
		render(<Harness initial="import" />);
		expect(screen.queryByText("右侧抽屉")).toBeNull();
		const title = screen.getByText("导入会话");
		const tabs = screen.getByRole("tablist");
		// 标题在入口条之后
		expect(tabs.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getByText("import-body")).toBeTruthy();
	});

	it("moves directly from project to session import and then terminal", () => {
		render(<Harness initial="project" />);
		fireEvent.keyDown(screen.getByTestId("drawer-entry-project"), { key: "ArrowRight" });
		expect(document.activeElement).toBe(screen.getByTestId("drawer-entry-import"));
		fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
		expect(document.activeElement).toBe(screen.getByTestId("drawer-entry-terminal"));
		expect(screen.getByText("terminal-body")).toBeTruthy();
		expect(screen.getAllByRole("tab")).toHaveLength(3);
	});
});
