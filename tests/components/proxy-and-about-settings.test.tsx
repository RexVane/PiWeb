// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProxySettings, sameProxyEndpoint } from "@/components/ProxySettings";
import { AboutUpdateSection } from "@/components/settings/sections/AboutUpdateSection";
import type { PiSettingsState } from "@/hooks/usePiSettingsState";

const automatic = {
	source: "system",
	http: "http://127.0.0.1:7897",
	https: "http://127.0.0.1:7897",
	detected: [{ url: "http://127.0.0.1:7897", source: "system" }],
};

function jsonResponse(data: unknown) {
	return { ok: true, status: 200, json: async () => ({ success: true, data }) };
}

const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});

function renderAbout(versions: Record<string, unknown> | null) {
	return render(<AboutUpdateSection pi={{ versions } as unknown as PiSettingsState} />);
}

beforeEach(() => {
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	Reflect.deleteProperty(navigator, "clipboard");
	Reflect.deleteProperty(document, "execCommand");
});

describe("sameProxyEndpoint", () => {
	it("compares protocol, host and port while ignoring credentials and default ports", () => {
		expect(sameProxyEndpoint("http://alice:secret@127.0.0.1:7897", "http://127.0.0.1:7897")).toBe(true);
		expect(sameProxyEndpoint("HTTP://Proxy.Local:8080", "http://proxy.local:8080")).toBe(true);
		expect(sameProxyEndpoint("http://127.0.0.1:80", "http://127.0.0.1")).toBe(true);
		expect(sameProxyEndpoint("https://127.0.0.1:7897", "http://127.0.0.1:7897")).toBe(false);
		expect(sameProxyEndpoint("http://127.0.0.1:7897", "http://127.0.0.1:7898")).toBe(false);
		expect(sameProxyEndpoint("http://127.0.0.1:7897", "http://localhost:7897")).toBe(false);
	});

	it("returns false for invalid or empty addresses", () => {
		expect(sameProxyEndpoint("not a url", "http://127.0.0.1:7897")).toBe(false);
		expect(sameProxyEndpoint("http://127.0.0.1:7897", "")).toBe(false);
		expect(sameProxyEndpoint("direct", "direct")).toBe(false);
	});
});

describe("ProxySettings credential protection", () => {
	it("keeps saved credentials in custom mode when the same detected endpoint is selected", async () => {
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST"
			? jsonResponse({ automatic, test: { proxy: automatic, ok: true, latencyMs: 20 } })
			: jsonResponse(automatic));
		vi.stubGlobal("fetch", fetchMock);
		const onChange = vi.fn();
		const onCommit = vi.fn();
		const saved = "http://alice:secret@127.0.0.1:7897";
		render(<ProxySettings value={saved} disabled={false} onChange={onChange} onCommit={onCommit} />);
		await waitFor(() => expect(screen.getByRole("button", { name: "网络代理" }).textContent).toContain("自定义"));

		fireEvent.click(screen.getByRole("button", { name: "网络代理" }));
		fireEvent.click(screen.getByRole("option", { name: "http://127.0.0.1:7897 (系统)" }));

		expect(onCommit).not.toHaveBeenCalled();
		expect(onChange).not.toHaveBeenCalled();
		const input = screen.getByRole("textbox", { name: "网络代理" }) as HTMLInputElement;
		expect(input.value).toBe(saved);
		expect(screen.getByRole("button", { name: "网络代理" }).textContent).toContain("自定义");
		await waitFor(() => expect(document.activeElement).toBe(input));
	});

	it("still commits detected presets when the endpoint differs or the value has no credentials", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(automatic)));
		const onCommit = vi.fn();
		const onChange = vi.fn();
		const { rerender } = render(<ProxySettings value="http://alice:secret@10.0.0.1:7897" disabled={false} onChange={onChange} onCommit={onCommit} />);
		await waitFor(() => expect(screen.getByRole("button", { name: "网络代理" }).textContent).toContain("自定义"));

		fireEvent.click(screen.getByRole("button", { name: "网络代理" }));
		fireEvent.click(screen.getByRole("option", { name: "http://127.0.0.1:7897 (系统)" }));
		expect(onCommit).toHaveBeenCalledWith("http://127.0.0.1:7897");
		expect(onChange).toHaveBeenCalledWith("http://127.0.0.1:7897");

		onCommit.mockClear();
		onChange.mockClear();
		rerender(<ProxySettings value="https://alice:secret@127.0.0.1:7897" disabled={false} onChange={onChange} onCommit={onCommit} />);
		fireEvent.click(screen.getByRole("button", { name: "网络代理" }));
		fireEvent.click(screen.getByRole("option", { name: "http://127.0.0.1:7897 (系统)" }));
		expect(onCommit).toHaveBeenCalledWith("http://127.0.0.1:7897");
	});

	it("survives malformed JSON responses during load and test", async () => {
		const badJson = { ok: true, status: 200, json: async () => { throw new Error("bad json"); } };
		vi.stubGlobal("fetch", vi.fn(async () => badJson));
		render(<ProxySettings value="http://manual:8080" disabled={false} onChange={vi.fn()} onCommit={vi.fn()} />);
		await waitFor(() => expect(screen.getByRole("button", { name: "测试连接" }).hasAttribute("disabled")).toBe(false));

		fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
		const status = await screen.findByRole("status");
		expect(status.textContent).toContain("测试失败，请检查代理与网络");
		expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("http://manual:8080");
	});
});

describe("AboutUpdateSection config directory", () => {
	it("shows the real agent directory from versions and copies it with feedback", async () => {
		const fetchMock = vi.fn(async (url: string) => url === "/api/update" ? jsonResponse({ results: {}, startId: "s1" }) : jsonResponse({}));
		vi.stubGlobal("fetch", fetchMock);
		renderAbout({ piWeb: "1.0.0", piEngine: "2.0.0", node: "v22.0.0", agentDir: "C:\\Users\\alice\\.pi\\agent" });

		expect(screen.getByTestId("about-agent-dir").textContent).toBe("C:\\Users\\alice\\.pi\\agent");
		const copy = screen.getByTestId("about-agent-dir-copy");
		expect(copy.getAttribute("aria-label")).toBe("复制配置目录路径");

		fireEvent.click(copy);
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("C:\\Users\\alice\\.pi\\agent"));
		await waitFor(() => expect(copy.getAttribute("aria-label")).toBe("已复制配置目录路径"));
		expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/version"))).toBe(false);
	});

	it("resets the copied indicator after about 1600ms and clears its timer on unmount", async () => {
		vi.useFakeTimers();
		vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ results: {}, startId: "s1" })));
		const view = renderAbout({ piWeb: "1.0.0", piEngine: "2.0.0", node: "v22", agentDir: "/srv/pi/agent" });
		await act(async () => { await Promise.resolve(); await Promise.resolve(); });
		const copy = screen.getByTestId("about-agent-dir-copy");
		const baseline = vi.getTimerCount();

		await act(async () => {
			fireEvent.click(copy);
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(copy.getAttribute("aria-label")).toBe("已复制配置目录路径");
		expect(vi.getTimerCount()).toBe(baseline + 1);

		act(() => { vi.advanceTimersByTime(1599); });
		expect(copy.getAttribute("aria-label")).toBe("已复制配置目录路径");
		act(() => { vi.advanceTimersByTime(1); });
		expect(copy.getAttribute("aria-label")).toBe("复制配置目录路径");
		expect(vi.getTimerCount()).toBe(baseline);

		await act(async () => {
			fireEvent.click(copy);
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(vi.getTimerCount()).toBe(baseline + 1);
		view.unmount();
		expect(vi.getTimerCount()).toBe(baseline);
	});

	it("falls back to the default path and fetches the real directory when versions omit agentDir", async () => {
		const fetchMock = vi.fn(async (url: string) => {
			if (url === "/api/version?scope=about") return jsonResponse({ piWeb: "1.0.0", piEngine: "2.0.0", node: "v22", agentDir: "/real/agent/dir" });
			if (url === "/api/update") return jsonResponse({ results: {}, startId: "s1" });
			throw new Error(`unexpected ${url}`);
		});
		vi.stubGlobal("fetch", fetchMock);
		renderAbout({ piWeb: "1.0.0", piEngine: "2.0.0", node: "v22" });
		await waitFor(() => expect(screen.getByTestId("about-agent-dir").textContent).toBe("/real/agent/dir"));
	});

	it("shows ~/.pi/agent when versions are unavailable", () => {
		vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ results: {}, startId: "s1" })));
		renderAbout(null);
		expect(screen.getByTestId("about-agent-dir").textContent).toBe("~/.pi/agent");
	});

	it("does not show copied state when writing to the clipboard fails", async () => {
		writeText.mockRejectedValueOnce(new Error("denied"));
		Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => false) });
		vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ results: {}, startId: "s1" })));
		renderAbout({ piWeb: "1.0.0", piEngine: "2.0.0", node: "v22", agentDir: "/srv/pi/agent" });
		const copy = screen.getByTestId("about-agent-dir-copy");
		fireEvent.click(copy);
		await waitFor(() => expect(writeText).toHaveBeenCalledWith("/srv/pi/agent"));
		expect(copy.getAttribute("aria-label")).toBe("复制配置目录路径");
	});
});
