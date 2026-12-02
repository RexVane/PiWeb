// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MermaidDiagram } from "@/components/MermaidDiagram";
import { I18nProvider } from "@/i18n";
import { renderMermaid, type MermaidImage } from "@/lib/mermaid";

vi.mock("@/lib/mermaid", () => ({
	renderMermaid: vi.fn(),
	mermaidImageUrl: () => "data:image/svg+xml,test",
}));

const image: MermaidImage = { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 600"/>', width: 900, height: 600 };

function renderDiagram(source: string) {
	return render(
		<I18nProvider>
			<MermaidDiagram source={source} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.mocked(renderMermaid).mockReset().mockResolvedValue(image);
});
afterEach(cleanup);

describe("Mermaid diagram display", () => {
	it("renders static diagram image with Diagram/Source toggle and lightbox zoom", async () => {
		const { container } = renderDiagram("flowchart LR\n A --> B");
		const img = await screen.findByRole("img");
		expect(img.getAttribute("width")).toBe("900");
		expect(container.querySelector("pre")).toBeNull();

		// Switch to Source view and back to Diagram view
		fireEvent.click(screen.getByRole("button", { name: "源码" }));
		expect(container.querySelector("pre code")?.textContent).toBe("flowchart LR\n A --> B");
		expect(container.querySelector("img")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "图表" }));
		await screen.findByRole("img");

		// Open zoom lightbox and step zoom level
		fireEvent.click(container.querySelector(".md-diagram-actions button[aria-label='放大查看']")!);
		const dialog = await screen.findByRole("dialog");
		expect(dialog.textContent).toContain("100%");

		fireEvent.click(dialog.querySelector(".pw-lightbox-bar button[aria-label='放大查看']")!);
		expect(dialog.textContent).toContain("125%");
		expect(dialog.querySelector("img")?.getAttribute("width")).toBe("1125");

		fireEvent.click(screen.getByRole("button", { name: "重置缩放" }));
		expect(dialog.textContent).toContain("100%");

		fireEvent.click(screen.getByRole("button", { name: "关闭" }));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("preserves source on syntax failure", async () => {
		vi.mocked(renderMermaid).mockRejectedValue(new Error("syntax"));
		const { container } = renderDiagram("invalid diagram");
		await screen.findByText("图表暂时无法绘制，源码保留在下方。");
		expect(container.querySelector("pre code")?.textContent).toBe("invalid diagram");
		expect(container.querySelector("img")).toBeNull();
	});

	it("ignores stale render results after the source changes", async () => {
		let finishOld!: (value: MermaidImage) => void;
		vi.mocked(renderMermaid).mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
		const { rerender } = renderDiagram("old");
		rerender(
			<I18nProvider>
				<MermaidDiagram source="new" />
			</I18nProvider>,
		);
		await screen.findByRole("img");
		finishOld({ ...image, width: 1 });
		await waitFor(() => expect(screen.getByRole("img").getAttribute("width")).toBe("900"));
	});
});
