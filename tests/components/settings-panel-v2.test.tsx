// @vitest-environment jsdom
/** 设置 v2（账号无关、4 组 11 节）：无搜索、无账号、共享 pi 设置状态、缓存预热、分隔线属性、手机下钻。 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SettingsPanel } from "@/components/SettingsPanel";
import { UI_PREFS_STORAGE_KEY, getUiPrefs } from "@/lib/ui-prefs";

function jsonResponse(data: unknown) {
	return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ success: true, data }) };
}

function baseSettings() {
	return {
		compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
		retry: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
		cacheWarming: "idle",
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
		httpProxy: "",
	};
}

function setup() {
	let current = baseSettings();
	const writes: Array<Record<string, unknown>> = [];
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
		if (url === "/api/pi-settings") {
			if (init?.method === "PUT") {
				const patch = JSON.parse(String(init.body)) as Record<string, unknown>;
				writes.push(patch);
				current = {
					...current,
					...(patch.cacheWarming ? { cacheWarming: patch.cacheWarming as string } : {}),
					...(patch.compaction ? { compaction: { ...current.compaction, ...(patch.compaction as object) } } : {}),
					...(patch.retry ? { retry: { ...current.retry, ...(patch.retry as object) } } : {}),
					...(patch.steeringMode ? { steeringMode: patch.steeringMode as string } : {}),
					...(patch.followUpMode ? { followUpMode: patch.followUpMode as string } : {}),
					...(typeof patch.httpProxy === "string" ? { httpProxy: patch.httpProxy } : {}),
				};
				return jsonResponse(current);
			}
			return jsonResponse(current);
		}
		if (url === "/api/version") return jsonResponse({ piWeb: "0.4.0", piEngine: "1.2.3", node: "v22.0.0" });
		if (url === "/api/memories") {
			return jsonResponse({
				config: { enabled: true, writeMode: "auto", maxEntriesPerLayer: 50 },
				global: [],
				projects: [],
				currentCwd: "",
				storageRoot: "",
			});
		}
		if (url === "/api/web-auth") return jsonResponse({ enabled: false });
		if (url === "/api/terminal") {
			return jsonResponse({
				shells: [
					{ path: "/bin/zsh", name: "zsh", args: [] },
					{ path: "/bin/bash", name: "bash", args: [] },
				],
				defaultShell: { path: "/bin/zsh", name: "zsh", args: [] },
			});
		}
		if (url === "/api/models?view=settings") {
			return jsonResponse({ providers: [], customProviders: { content: JSON.stringify({ providers: {} }), revision: "rev-1", secretProviderIds: [] } });
		}
		if (url === "/api/update") return jsonResponse({ results: {}, startId: "s1" });
		if (url === "/api/fonts") return jsonResponse({ sans: ["Inter"], cjk: ["Noto Sans SC"], mono: ["JetBrains Mono"], source: "host" });
		if (url === "/api/proxy") return jsonResponse({ source: "none", http: null, https: null });
		if (url === "/api/remote") {
			return jsonResponse({
				blocked: "auth",
				public: { running: false, ready: false, url: "", engineAvailable: false },
				lan: { running: false, urls: [] },
			});
		}
		if (url === "/api/sessions?archived=only") return jsonResponse({ sessions: [], workspaceRegistry: {} });
		throw new Error(`unexpected URL ${url}`);
	});
	vi.stubGlobal("fetch", fetchMock);
	return { fetchMock, writes };
}

const NAV_SECTIONS = ["general", "appearance", "chat", "notifications", "shortcuts", "models", "proxy", "dev", "archive", "remote", "about"] as const;

beforeEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute("data-pw-border-style");
	document.documentElement.removeAttribute("data-pebrel-theme");
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	document.documentElement.removeAttribute("data-pw-border-style");
	document.documentElement.removeAttribute("data-pebrel-theme");
});

describe("SettingsPanel v2 shell", () => {
	it("renders 4 groups and 11 sections with no top search input and no account/login entry", async () => {
		setup();
		render(<SettingsPanel open onClose={vi.fn()} />);
		const dialog = screen.getByRole("dialog", { name: "设置" });
		expect(dialog.getAttribute("aria-modal")).toBe("true");

		// 明确要求：没有顶部搜索框
		expect(dialog.querySelector('input[type="search"], [role="searchbox"]')).toBeNull();
		expect(within(dialog).queryByRole("searchbox")).toBeNull();
		expect(within(dialog).queryByRole("textbox")).toBeNull();
		expect(within(dialog).queryByPlaceholderText(/搜索|search/i)).toBeNull();

		// 4 个分组
		for (const label of ["应用", "模型与环境", "数据与连接", "系统"]) {
			expect(within(dialog).getByText(label)).toBeTruthy();
		}
		// 11 个分区导航
		for (const id of NAV_SECTIONS) {
			expect(screen.getByTestId(`settings-nav-${id}`)).toBeTruthy();
		}
		expect(screen.getByTestId("settings-nav-general").getAttribute("data-active")).toBe("true");

		// 明确要求：没有账号 / 登录分区
		expect(screen.queryByTestId("settings-nav-account")).toBeNull();
		expect(within(dialog).queryByText(/账号|登录|account|sign in/i)).toBeNull();
	});

	it("shares one pi-settings load across section switches without refetching", async () => {
		const { fetchMock } = setup();
		render(<SettingsPanel open onClose={vi.fn()} />);
		const callsTo = (url: string) => fetchMock.mock.calls.filter(([requested]) => requested === url).length;

		await waitFor(() => expect((screen.getByRole("switch", { name: "自动压缩" }) as HTMLButtonElement).disabled).toBe(false));
		expect(callsTo("/api/pi-settings")).toBe(1);
		expect(callsTo("/api/version")).toBe(1);
		expect(callsTo("/api/web-auth")).toBe(1);

		fireEvent.click(screen.getByTestId("settings-nav-chat"));
		expect(screen.getByTestId("settings-panel-chat")).toBeTruthy();
		await waitFor(() => expect((screen.getByRole("switch", { name: "自动重试" }) as HTMLButtonElement).disabled).toBe(false));

		fireEvent.click(screen.getByTestId("settings-nav-proxy"));
		expect(screen.getByTestId("settings-panel-proxy")).toBeTruthy();
		await waitFor(() => expect(screen.getByRole("button", { name: "网络代理" })).toBeTruthy());

		fireEvent.click(screen.getByTestId("settings-nav-remote"));
		expect(screen.getByTestId("settings-panel-remote")).toBeTruthy();
		await waitFor(() => expect(fetchMock.mock.calls.some(([requested]) => requested === "/api/remote")).toBe(true));

		fireEvent.click(screen.getByTestId("settings-nav-about"));
		expect(screen.getByTestId("settings-panel-about")).toBeTruthy();
		await waitFor(() => expect(screen.getByText("0.4.0")).toBeTruthy());
		expect(screen.getByText("1.2.3")).toBeTruthy();
		expect(screen.getByText("v22.0.0")).toBeTruthy();

		fireEvent.click(screen.getByTestId("settings-nav-general"));
		expect(screen.getByTestId("settings-panel-general")).toBeTruthy();
		expect(screen.getByTestId("settings-nav-general").getAttribute("data-active")).toBe("true");

		// 全程只拉取一次 pi-settings / version / web-auth
		expect(callsTo("/api/pi-settings")).toBe(1);
		expect(callsTo("/api/version")).toBe(1);
		expect(callsTo("/api/web-auth")).toBe(1);
	});

	it("patches cacheWarming through the shared pi-settings state", async () => {
		const { writes } = setup();
		render(<SettingsPanel open onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("settings-nav-chat"));
		await screen.findByTestId("settings-panel-chat");

		const trigger = await waitFor(() => {
			const button = screen.getByRole("button", { name: "缓存预热" }) as HTMLButtonElement;
			expect(button.disabled).toBe(false);
			return button;
		});
		expect(trigger.textContent).toContain("空闲时也预热");

		fireEvent.click(trigger);
		const streaming = screen.getAllByRole("option").find((option) => option.textContent?.includes("仅回合进行中"));
		expect(streaming).toBeTruthy();
		fireEvent.click(streaming!);

		await waitFor(() => expect(writes).toContainEqual({ cacheWarming: "streaming" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "缓存预热" }).textContent).toContain("仅回合进行中"));
	});

	it("applies paneBorderStyle immediately to documentElement and persists it", async () => {
		setup();
		render(<SettingsPanel open onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("settings-nav-appearance"));
		await screen.findByTestId("settings-panel-appearance");

		expect(document.documentElement.getAttribute("data-pw-border-style")).toBe("standard");
		fireEvent.click(screen.getByRole("button", { name: "柔和" }));
		expect(document.documentElement.getAttribute("data-pw-border-style")).toBe("soft");
		expect(getUiPrefs().paneBorderStyle).toBe("soft");
		expect(JSON.parse(localStorage.getItem(UI_PREFS_STORAGE_KEY) ?? "{}").paneBorderStyle).toBe("soft");

		fireEvent.click(screen.getByRole("button", { name: "锐利" }));
		expect(document.documentElement.getAttribute("data-pw-border-style")).toBe("sharp");
		expect(getUiPrefs().paneBorderStyle).toBe("sharp");
	});

	it("renders visual Git diff layout preview cards and updates uiPrefs.gitDiffLayout", async () => {
		setup();
		render(<SettingsPanel open onClose={vi.fn()} />);
		fireEvent.click(screen.getByTestId("settings-nav-dev"));
		await screen.findByTestId("settings-section-dev");

		const unified = screen.getByTestId("git-diff-card-unified");
		const split = screen.getByTestId("git-diff-card-split");
		expect(unified.getAttribute("aria-pressed")).toBe("true");
		expect(split.getAttribute("aria-pressed")).toBe("false");
		expect(unified.textContent).toContain("单栏");
		expect(split.textContent).toContain("并排");

		fireEvent.click(split);
		expect(split.getAttribute("data-active")).toBe("true");
		expect(unified.getAttribute("aria-pressed")).toBe("false");
		expect(getUiPrefs().gitDiffLayout).toBe("split");
		expect(JSON.parse(localStorage.getItem(UI_PREFS_STORAGE_KEY) ?? "{}").gitDiffLayout).toBe("split");
	});

	it("keeps compact desktop dialog sizing and mobile drill-down rules in SettingsPanel.module.css", () => {
		const css = readFileSync(resolve(process.cwd(), "src/components/SettingsPanel.module.css"), "utf8");
		expect(css).toContain("width: min(920px, calc(100vw - 48px)) !important;");
		expect(css).toContain("max-width: 960px !important;");
		expect(css).toContain("height: min(760px, calc(100vh - 48px)) !important;");
		expect(css).toMatch(/\.nav\s*\{[\s\S]*?width:\s*220px;/);
		expect(css).toMatch(/@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.dialog:global\(\.settings-dialog\)/);
		expect(css).toMatch(/@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.nav\s*\{[\s\S]*?width:\s*100%;/);
	});

	it("updates defaultNewSessionWorkspace and notification sub-toggles in local UI prefs", async () => {
		setup();
		render(<SettingsPanel open onClose={vi.fn()} />);

		const defaultWsTrigger = screen.getByRole("button", { name: "新建会话默认工作区" });
		expect(defaultWsTrigger.textContent).toContain("上次使用的工作区");
		fireEvent.click(defaultWsTrigger);
		const noneOption = screen.getAllByRole("option").find((option) => option.textContent?.includes("不绑定工作区"));
		expect(noneOption).toBeTruthy();
		fireEvent.click(noneOption!);
		expect(getUiPrefs().defaultNewSessionWorkspace).toBe("no-workspace");

		fireEvent.click(screen.getByTestId("settings-nav-notifications"));
		await screen.findByTestId("settings-section-notifications");

		const completeSwitch = screen.getByRole("switch", { name: "任务完成时通知" });
		const needsInputSwitch = screen.getByRole("switch", { name: "需要确认或输入时通知" });
		const soundSwitch = screen.getByRole("switch", { name: "提示音" });
		expect(completeSwitch.getAttribute("aria-checked")).toBe("true");
		expect(needsInputSwitch.getAttribute("aria-checked")).toBe("true");
		expect(soundSwitch.getAttribute("aria-checked")).toBe("false");

		fireEvent.click(completeSwitch);
		fireEvent.click(needsInputSwitch);
		fireEvent.click(soundSwitch);

		expect(getUiPrefs()).toMatchObject({
			defaultNewSessionWorkspace: "no-workspace",
			notifyOnComplete: false,
			notifyOnNeedsInput: false,
			notifySound: true,
		});
	});
});

describe("SettingsPanel v2 mobile drill-down", () => {
	it("shows the grouped nav full width first, opens detail with a back button, and returns", async () => {
		setup();
		const originalMatchMedia = window.matchMedia;
		window.matchMedia = ((query: string) => ({
			matches: query.includes("max-width: 768px"),
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		})) as typeof window.matchMedia;
		try {
			render(<SettingsPanel open onClose={vi.fn()} />);

			// 初始：全宽分组列表，详情面板尚未打开
			expect(screen.getByTestId("settings-nav")).toBeTruthy();
			expect(screen.queryByTestId("settings-panel-general")).toBeNull();
			expect(screen.queryByTestId("settings-mobile-back")).toBeNull();

			// 点任意分区 → 全宽详情 + 顶部「‹ 设置」返回按钮
			fireEvent.click(screen.getByTestId("settings-nav-chat"));
			expect(screen.getByTestId("settings-panel-chat")).toBeTruthy();
			expect(screen.queryByTestId("settings-nav")).toBeNull();
			const back = screen.getByTestId("settings-mobile-back");
			expect(back.textContent).toContain("设置");

			// 返回 → 回到分组列表
			fireEvent.click(back);
			expect(screen.getByTestId("settings-nav")).toBeTruthy();
			expect(screen.queryByTestId("settings-panel-chat")).toBeNull();
			expect(screen.queryByTestId("settings-mobile-back")).toBeNull();
		} finally {
			window.matchMedia = originalMatchMedia;
		}
	});
});
