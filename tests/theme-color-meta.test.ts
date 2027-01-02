// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyPebrelTheme } from "@/lib/theme";

afterEach(() => {
	document.head.innerHTML = "";
	document.documentElement.removeAttribute("data-pebrel-theme");
	document.documentElement.removeAttribute("data-ds-dark-theme");
	document.documentElement.removeAttribute("data-ds-light-theme");
	localStorage.clear();
});

describe("themeColor meta sync & CSS token integrity", () => {
	it("updates existing theme-color meta tags when applying light/dark themes", () => {
		document.head.innerHTML = `
			<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fcfbf9" />
			<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#2e3440" />
		`;
		applyPebrelTheme("nord-paper", "dark");
		const metas = Array.from(document.head.querySelectorAll('meta[name="theme-color"]'));
		expect(metas.map((m) => m.getAttribute("content"))).toEqual(["#2e3440", "#2e3440"]);
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("nord-paper");

		applyPebrelTheme("dusk-mist", "dark");
		expect(metas.map((m) => m.getAttribute("content"))).toEqual(["#141a2e", "#141a2e"]);
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("dusk-mist");

		applyPebrelTheme("dusk-mist", "light");
		expect(metas.map((m) => m.getAttribute("content"))).toEqual(["#fcfbf9", "#fcfbf9"]);

		applyPebrelTheme("frost-sky", "light");
		expect(metas.map((m) => m.getAttribute("content"))).toEqual(["#ffffff", "#ffffff"]);
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("frost-sky");

		applyPebrelTheme("frost-sky", "dark");
		expect(metas.map((m) => m.getAttribute("content"))).toEqual(["#0f1115", "#0f1115"]);
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("frost-sky");
	});

	it("keeps CSS token definitions clean and free of undefined legacy tokens", () => {
		const css = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
		expect(css).toContain("--piweb-font-ui:");
		expect(css).not.toContain("--piweb-chat-line-height");
		expect(css).not.toContain("--dsw-bubble");
		expect(css).not.toContain("--dsw-border-strong");
		expect(css).not.toContain("--dsw-surface-l1");
		expect(css).not.toContain("--dsw-warning");
		expect(css).not.toContain("--dsw-markdown-code-block");
	});
});
