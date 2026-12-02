// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MarkdownBlock, StreamingMarkdownBlock } from "@/components/MarkdownBlock";
import { preprocessMarkdownMath } from "@/lib/chat/markdown-math";
import { I18nProvider } from "@/i18n";

afterEach(cleanup);

function renderMarkdown(text: string, streaming = false) {
	return render(
		<I18nProvider>
			{streaming ? <StreamingMarkdownBlock text={text} /> : <MarkdownBlock text={text} />}
		</I18nProvider>,
	);
}

describe("LaTeX math preprocessing", () => {
	it("converts TeX delimiters while protecting currency and code", () => {
		expect(preprocessMarkdownMath("Total is $100 and $200 today.")).toBe("Total is \\$100 and $200 today.");
		expect(preprocessMarkdownMath("Range $50–$100, then $x = 1$.")).toBe("Range \\$50–\\$100, then $x = 1$.");
		expect(preprocessMarkdownMath("Value \\(x + y\\) inline.")).toBe("Value $$x + y$$ inline.");
		expect(preprocessMarkdownMath("Inline `[1]` and \\(   \\) stay untouched; see \\[note\\].")).toBe(
			"Inline `[1]` and \\(   \\) stay untouched; see \\[note\\].",
		);
		const fenced = "```ts\nconst p = \"$100 and $200\";\nconst tex = \"\\\\(x\\\\)\";\n```";
		expect(preprocessMarkdownMath(fenced)).toBe(fenced);
		expect(preprocessMarkdownMath("Code `$x^2$` and `\\(y\\)`.")).toBe("Code `$x^2$` and `\\(y\\)`.");
	});
});

describe("Markdown LaTeX rendering", () => {
	it("renders inline and display math from $, $$, \\(...\\), \\[...\\], and math fences", () => {
		const { container } = renderMarkdown(
			[
				"Inline $x^2 + y^2 = z^2$ and \\( \\alpha + \\beta \\).",
				"",
				"$$",
				"\\int_0^1 x\\,dx = \\frac{1}{2}",
				"$$",
				"",
				"\\[",
				"E = mc^2",
				"\\]",
				"",
				"```math",
				"a^2 + b^2 = c^2",
				"```",
			].join("\n"),
		);

		expect(container.querySelectorAll(".katex").length).toBeGreaterThanOrEqual(5);
		expect(container.querySelectorAll(".katex-display").length).toBe(3);
	});

	it("does not misparse currency amounts, code spans, or code fences as KaTeX", () => {
		const { container } = renderMarkdown(
			[
				"Revenue rose from $100 to $200, or roughly $50-$100 per seat (single $40 also safe).",
				"",
				"Inline code `$a^2 + b^2$` and `\\(x+1\\)`.",
				"",
				"```bash",
				"echo \"$x + y$\" '\\(z\\)'",
				"```",
			].join("\n"),
		);

		expect(container.querySelector(".katex")).toBeNull();
		expect(container.textContent).toContain("$100");
		expect(container.textContent).toContain("$200");
		expect(container.textContent).toContain("$50-$100");
		expect(container.querySelector("code")?.textContent).toBe("$a^2 + b^2$");
	});

	it("renders safely on malformed LaTeX and during streaming", () => {
		const { container, rerender } = renderMarkdown("Streaming \\(x^2 + ", true);
		expect(container.querySelector(".katex")).toBeNull();

		rerender(
			<I18nProvider>
				<StreamingMarkdownBlock text={"Streaming \\(x^2 + y^2\\) and broken $\\nope{$"} />
			</I18nProvider>,
		);

		expect(container.querySelectorAll(".katex").length).toBe(1);
		expect(container.querySelector(".katex-error")).not.toBeNull();
	});
});
