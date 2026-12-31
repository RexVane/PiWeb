// @vitest-environment jsdom
/** Kettu 4×3 字体设置表集成到通用设置面板的回归测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SettingsPanel } from "@/components/SettingsPanel";
import { clearRetiredFontPreferences } from "@/lib/theme";

vi.mock("@/lib/theme", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/theme")>();
	return { ...actual, applyPebrelTheme: vi.fn() };
});

function response(data: unknown) { return { ok: true, status: 200, json: async () => ({ success: true, data }) }; }

beforeEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute("style");
	vi.stubGlobal("fetch", vi.fn(async (url: string) => {
		if (url === "/api/models?view=settings") return response({ providers: [], customProviders: { content: JSON.stringify({ providers: {} }), revision: "rev-1", secretProviderIds: [] } });
		if (url === "/api/pi-settings") return response({ compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 20 }, retry: { enabled: true, maxRetries: 3, baseDelayMs: 50 } });
		if (url === "/api/version") return response({ piWeb: "0.test", piEngine: "0.test" });
		if (url === "/api/web-auth") return response({ enabled: false });
		if (url === "/api/fonts") return response({ sans: ["Inter"], cjk: ["Noto Sans SC"], mono: ["JetBrains Mono"], source: "host" });
		throw new Error(`unexpected URL ${url}`);
	}));
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	document.documentElement.removeAttribute("style");
});

async function renderSettings() {
	render(<SettingsPanel open onClose={vi.fn()} />);
	// 设置 v2：字体排版表在「外观」分区
	fireEvent.click(screen.getByRole("button", { name: "外观" }));
	await waitFor(() => expect(screen.getByText("跟代码一样")).toBeTruthy());
}

describe("Kettu 4x3 typography settings in GeneralSettings", () => {
	it("renders all four rows, default sizes, muted terminal CJK label, and code ligatures switch", async () => {
		await renderSettings();
		expect(screen.getByText("界面")).toBeTruthy();
		expect(screen.getByText("回复")).toBeTruthy();
		expect(screen.getByText("代码")).toBeTruthy();
		expect(screen.getByText("终端")).toBeTruthy();
		expect(screen.getByText("跟代码一样")).toBeTruthy();
		expect(screen.getAllByText("13 px").length).toBe(2);
		expect(screen.getByText("15 px")).toBeTruthy();
		expect(screen.getByText("12 px")).toBeTruthy();
		expect(screen.getByText("代码连字")).toBeTruthy();
	});

	it("keeps general settings scoped globally and preserves clearRetiredFontPreferences as a safe shim", async () => {
		await renderSettings();
		expect(screen.queryByText("配置作用域")).toBeNull();
		expect(screen.queryByText("全局设置目录，所有工作区共用")).toBeNull();
		expect(screen.queryByText("当前工作区")).toBeNull();
		expect(screen.queryByText("全局目录下的技能，所有工作区都能用")).toBeNull();

		expect(() => clearRetiredFontPreferences()).not.toThrow();
	});
});
