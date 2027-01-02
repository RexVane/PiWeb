// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SettingsPanel } from "@/components/SettingsPanel";
import { ChatBehaviorSection } from "@/components/settings/sections/ChatBehaviorSection";
import type { PiSettingsState } from "@/hooks/usePiSettingsState";
import { MEMORY_CHANGED_EVENT, type MemoryConfig, type MemoryListPayload } from "@/lib/contracts/memory";

vi.mock("@/lib/theme", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/theme")>()),
	applyPebrelTheme: () => {},
	loadPebrelTheme: () => "dsh",
	loadThemeMode: () => "system",
}));

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

beforeEach(() => {
	localStorage.clear();
});

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
const failure = (error: string, status = 500) => new Response(JSON.stringify({ success: false, error }), { status });

function makePi(): PiSettingsState {
	return {
		piSettings: {
			compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
			retry: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
			cacheWarming: "idle",
			steeringMode: "one-at-a-time",
			followUpMode: "one-at-a-time",
			httpProxy: "",
		} as unknown as PiSettingsState["piSettings"],
		loading: false,
		saving: false,
		error: null,
		saveErrorDetail: "",
		warning: "",
		versions: null,
		webAuth: null,
		drafts: { reserveTokens: "16384", keepRecentTokens: "20000", maxRetries: "3", httpProxy: "" },
		reload: vi.fn(async () => {}),
		patch: vi.fn(async () => true),
		setDraft: vi.fn(),
		commitInteger: vi.fn(async () => {}),
		commitProxy: vi.fn(async () => {}),
	};
}

function payload(config: MemoryConfig): MemoryListPayload {
	return { config, global: [], projects: [], currentCwd: "/ws", storageRoot: "/home/user/.pi/agent/memories" };
}

function setupMemory(initial: MemoryConfig = { enabled: false, writeMode: "auto", maxEntriesPerLayer: 50 }) {
	let config = { ...initial };
	const posts: Array<Record<string, unknown>> = [];
	let failNextPost = false;
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/memories" && (init?.method ?? "GET").toUpperCase() === "GET") {
			return ok(payload(config));
		}
		if (url === "/api/memories" && init?.method === "POST") {
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			posts.push(body);
			if (failNextPost) {
				failNextPost = false;
				return failure("写入配置失败");
			}
			if (body.action === "config") {
				config = {
					...config,
					...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
					...(body.writeMode === "auto" || body.writeMode === "confirm" ? { writeMode: body.writeMode } : {}),
				};
				return ok({ config });
			}
			return ok({});
		}
		throw new Error(`unexpected URL ${url}`);
	});
	vi.stubGlobal("fetch", fetchMock);
	return {
		fetchMock,
		posts,
		setFailNextPost: (value: boolean) => {
			failNextPost = value;
		},
		setConfig: (next: MemoryConfig) => {
			config = { ...next };
		},
	};
}

describe("ChatBehaviorSection cross-session memory group", () => {
	it("loads config, optimistically toggles it, reveals write mode + manage entry, and dispatches MEMORY_CHANGED_EVENT", async () => {
		const db = setupMemory({ enabled: false, writeMode: "auto", maxEntriesPerLayer: 50 });
		const onOpenMarketplaceTab = vi.fn();
		const changed = vi.fn();
		window.addEventListener(MEMORY_CHANGED_EVENT, changed);
		try {
			render(<ChatBehaviorSection pi={makePi()} onOpenMarketplaceTab={onOpenMarketplaceTab} />);
			expect(screen.getByTestId("settings-memory-group")).toBeTruthy();
			const toggle = screen.getByTestId("settings-memory-toggle") as HTMLButtonElement;
			await waitFor(() => expect(toggle.disabled).toBe(false));
			expect(toggle.getAttribute("aria-checked")).toBe("false");
			expect(screen.queryByTestId("settings-memory-card")).toBeNull();

			fireEvent.click(toggle);
			// 乐观更新：点击后立即显示开启状态与折叠卡片
			expect(toggle.getAttribute("aria-checked")).toBe("true");
			expect(screen.getByTestId("settings-memory-card")).toBeTruthy();
			await waitFor(() =>
				expect(db.posts).toContainEqual({ action: "config", enabled: true }),
			);
			await waitFor(() => expect(changed).toHaveBeenCalled());
			await waitFor(() => expect(toggle.disabled).toBe(false));
			expect(toggle.getAttribute("aria-checked")).toBe("true");

			const manage = screen.getByTestId("settings-memory-manage");
			fireEvent.click(manage);
			expect(onOpenMarketplaceTab).toHaveBeenCalledWith("memories");

			// 写入方式下拉：切换为保存前确认
			fireEvent.click(screen.getByRole("button", { name: "写入方式" }));
			fireEvent.click(await screen.findByRole("option", { name: "保存前确认" }));
			await waitFor(() =>
				expect(db.posts).toContainEqual({ action: "config", writeMode: "confirm" }),
			);
			await waitFor(() => expect(screen.getByText("保存前先弹确认卡片")).toBeTruthy());
		} finally {
			window.removeEventListener(MEMORY_CHANGED_EVENT, changed);
		}
	});

	it("rolls back an optimistic toggle and write mode change when the server rejects them", async () => {
		const db = setupMemory({ enabled: false, writeMode: "auto", maxEntriesPerLayer: 50 });
		render(<ChatBehaviorSection pi={makePi()} onOpenMarketplaceTab={vi.fn()} />);
		const toggle = screen.getByTestId("settings-memory-toggle") as HTMLButtonElement;
		await waitFor(() => expect(toggle.disabled).toBe(false));

		db.setFailNextPost(true);
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		await waitFor(() => expect(screen.getByTestId("settings-memory-error")).toBeTruthy());
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		expect(screen.queryByTestId("settings-memory-card")).toBeNull();

		// 开启成功后，写入方式失败回滚
		fireEvent.click(toggle);
		await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
		await waitFor(() => expect(toggle.disabled).toBe(false));
		db.setFailNextPost(true);
		fireEvent.click(screen.getByRole("button", { name: "写入方式" }));
		fireEvent.click(await screen.findByRole("option", { name: "保存前确认" }));
		await waitFor(() => expect(screen.getByText("自动保存，支持对话内一键撤销")).toBeTruthy());
		expect(screen.getByTestId("settings-memory-error")).toBeTruthy();
	});

	it("reloads config when another surface dispatches MEMORY_CHANGED_EVENT", async () => {
		const db = setupMemory({ enabled: true, writeMode: "auto", maxEntriesPerLayer: 50 });
		render(<ChatBehaviorSection pi={makePi()} />);
		const toggle = screen.getByTestId("settings-memory-toggle") as HTMLButtonElement;
		await waitFor(() => expect(toggle.disabled).toBe(false));
		expect(toggle.getAttribute("aria-checked")).toBe("true");
		expect(screen.queryByTestId("settings-memory-manage")).toBeNull();

		db.setConfig({ enabled: false, writeMode: "confirm", maxEntriesPerLayer: 50 });
		window.dispatchEvent(new Event(MEMORY_CHANGED_EVENT));
		await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
		expect(screen.queryByTestId("settings-memory-card")).toBeNull();
	});

	it("forwards onOpenMarketplaceTab through SettingsPanel so Manage opens Marketplace › Memory", async () => {
		const memory: MemoryListPayload = payload({ enabled: true, writeMode: "auto", maxEntriesPerLayer: 50 });
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string) => {
				if (url === "/api/pi-settings") {
					return ok({
						compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
						retry: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
						cacheWarming: "idle",
						steeringMode: "one-at-a-time",
						followUpMode: "one-at-a-time",
						httpProxy: "",
					});
				}
				if (url === "/api/version") return ok({ piWeb: "0.4.0", piEngine: "1.2.3", node: "v22.0.0" });
				if (url === "/api/web-auth") return ok({ enabled: false });
				if (url === "/api/memories") return ok(memory);
				throw new Error(`unexpected URL ${url}`);
			}),
		);
		const onOpenMarketplaceTab = vi.fn();
		render(<SettingsPanel open initialSection="chat" onOpenMarketplaceTab={onOpenMarketplaceTab} onClose={vi.fn()} />);
		const manage = await screen.findByTestId("settings-memory-manage");
		expect(within(screen.getByTestId("settings-memory-group")).getByText("跨会话记忆")).toBeTruthy();
		fireEvent.click(manage);
		expect(onOpenMarketplaceTab).toHaveBeenCalledWith("memories");
	});
});
