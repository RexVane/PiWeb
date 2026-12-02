// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MarkdownBlock, StreamingMarkdownBlock } from "@/components/MarkdownBlock";
import { I18nProvider } from "@/i18n";
import { renderMermaid } from "@/lib/mermaid";

vi.mock("@/lib/mermaid", () => ({
	renderMermaid: vi.fn().mockResolvedValue({
		svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"/>',
		width: 240,
		height: 120,
	}),
	mermaidImageUrl: () => "data:image/svg+xml,mock",
}));

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("Markdown Mermaid lazy fence behavior", () => {
	it("renders closed mermaid fences as diagram cards while keeping unclosed fences as plain source", async () => {
		const { container, rerender } = render(
			<I18nProvider>
				<StreamingMarkdownBlock text={"```mermaid\nflowchart LR\nA -->"} live={true} />
			</I18nProvider>,
		);
		expect(container.querySelector(".md-diagram")).toBeNull();
		expect(renderMermaid).not.toHaveBeenCalled();

		// Unclosed mermaid block even after streaming ends still stays plain source
		rerender(
			<I18nProvider>
				<MarkdownBlock text={"```mermaid\nflowchart LR\nA -->"} />
			</I18nProvider>,
		);
		expect(container.querySelector(".md-diagram")).toBeNull();
		expect(renderMermaid).not.toHaveBeenCalled();

		// Once closing fence completes (trailing newline during streaming or live={false}), MermaidDiagram lazily renders
		rerender(
			<I18nProvider>
				<StreamingMarkdownBlock text={"```mermaid\nflowchart LR\nA --> B\n```\n"} live={true} />
			</I18nProvider>,
		);
		expect(container.querySelector(".md-diagram")).not.toBeNull();
		await screen.findByRole("img");
		expect(renderMermaid).toHaveBeenCalledWith("flowchart LR\nA --> B");

		// Even without trailing newline, finalizing stream (live={false}) renders closed fence
		vi.mocked(renderMermaid).mockClear();
		rerender(
			<I18nProvider>
				<StreamingMarkdownBlock text={"```mermaid\nflowchart TD\nX --> Y\n```"} live={false} />
			</I18nProvider>,
		);
		expect(container.querySelector(".md-diagram")).not.toBeNull();
		await screen.findByRole("img");
		expect(renderMermaid).toHaveBeenCalledWith("flowchart TD\nX --> Y");
	});
});
