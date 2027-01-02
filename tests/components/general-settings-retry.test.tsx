// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePiSettingsState } from "@/hooks/usePiSettingsState";
import { ChatBehaviorSection } from "@/components/settings/sections/ChatBehaviorSection";
import { AppearanceSection } from "@/components/settings/sections/AppearanceSection";
import { SETTINGS_V2_DICTS } from "@/components/settings/sections/i18n-settings-v2";
import { useModuleT } from "@/lib/module-i18n";

const settings = (maxRetries = 3, compactionOverrides: Partial<{ enabled: boolean; reserveTokens: number; keepRecentTokens: number }> = {}) => ({
	compaction: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000, ...compactionOverrides },
	retry: { enabled: true, maxRetries, baseDelayMs: 2_000 },
	cacheWarming: "idle", steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", httpProxy: "",
});
const response = (data: unknown) => Response.json({ success: true, data });
const input = () => screen.getByRole("spinbutton", { name: "最大重试次数" }) as HTMLInputElement;
const reserveInput = () => screen.getByRole("spinbutton", { name: "触发阈值保留 (Tokens)" }) as HTMLInputElement;
const keepRecentInput = () => screen.getByRole("spinbutton", { name: "保留近期内容 (Tokens)" }) as HTMLInputElement;

/** 轻量 harness：接入真实的 usePiSettingsState，并像 SettingsPanel 一样展示加载/保存失败横幅。 */
function Harness() {
	const pi = usePiSettingsState({ enabled: true });
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	return (
		<div>
			{(pi.loading || pi.error) && (
				<div role={pi.error ? "alert" : "status"}>
					<span>
						{pi.error === "load"
							? t.settingsLoadFailed
							: pi.error === "save"
								? `${t.settingsSaveFailed}${pi.saveErrorDetail ? ` (${pi.saveErrorDetail})` : ""}`
								: t.settingsLoading}
					</span>
				</div>
			)}
			<ChatBehaviorSection pi={pi} />
			<AppearanceSection />
		</div>
	);
}

function setup(save?: (patch: unknown) => Promise<Response>) {
	let current = settings();
	const writes = vi.fn(save ?? (async (patch) => {
		const p = patch as { compaction?: Record<string, unknown>; retry?: Record<string, unknown> };
		current = {
			...current,
			...(p.compaction ? { compaction: { ...current.compaction, ...p.compaction } } : {}),
			...(p.retry ? { retry: { ...current.retry, ...p.retry } } : {}),
		};
		return response(current);
	}));
	vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
		if (url === "/api/pi-settings") return init?.method === "PUT" ? writes(JSON.parse(String(init.body))) : response(current);
		if (url === "/api/version") return response({ piWeb: "test", piEngine: "test" });
		if (url === "/api/web-auth") return response({ enabled: false });
		if (url === "/api/memories") return response({ config: { enabled: false, writeMode: "auto", maxEntriesPerLayer: 50 } });
		if (url === "/api/fonts") return response({ sans: [], cjk: [], mono: [], source: "fallback" });
		throw new Error(`Unexpected URL ${url}`);
	}));
	render(<Harness />);
	return writes;
}
beforeEach(() => {
	localStorage.clear();
	document.documentElement.removeAttribute("data-pebrel-theme");
	document.documentElement.removeAttribute("data-ds-dark-theme");
	document.documentElement.removeAttribute("data-ds-light-theme");
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe("retry count draft commits", () => {
	it.each(["", "-1", "1.5", "1000000001"])("restores the saved count and sends no request for invalid input %j", async (value) => {
		const writes = setup();
		await waitFor(() => expect(input().value).toBe("3"));
		fireEvent.change(input(), { target: { value } }); fireEvent.blur(input());
		expect(input().value).toBe("3");
		expect(screen.getByRole("alert").textContent).toContain("设置未保存");
		expect(writes).not.toHaveBeenCalled();
	});

	it.each(["response", "network"])("restores the saved count after a %s failure", async (failure) => {
		const writes = setup(async () => {
			if (failure === "network") throw new Error("connection interrupted");
			return Response.json({ success: false, error: "write failed" }, { status: 500 });
		});
		await waitFor(() => expect(input().value).toBe("3"));
		fireEvent.change(input(), { target: { value: "7" } }); fireEvent.blur(input());
		await waitFor(() => expect(input().value).toBe("3"));
		expect(writes).toHaveBeenCalledExactlyOnceWith({ retry: { maxRetries: 7 } });
		expect(screen.getByRole("alert").textContent).toContain("设置未保存");
		expect(input().disabled).toBe(false);
	});

	it("rolls back to the most recent successful count after a later save fails", async () => {
		let attempts = 0;
		const writes = setup(async () => ++attempts === 1
			? response(settings(6)) : Response.json({ success: false, error: "write failed" }, { status: 500 }));
		await waitFor(() => expect(input().value).toBe("3"));
		fireEvent.change(input(), { target: { value: "6" } }); fireEvent.blur(input());
		await waitFor(() => expect(writes).toHaveBeenCalledOnce());
		await waitFor(() => expect(input().disabled).toBe(false));
		expect(input().value).toBe("6");
		fireEvent.change(input(), { target: { value: "9" } }); fireEvent.blur(input());
		await waitFor(() => expect(input().value).toBe("6"));
		expect(writes).toHaveBeenLastCalledWith({ retry: { maxRetries: 9 } });
	});
});

describe("theme mode & compaction parameters", () => {
	it("defaults to Frost & Sky in light mode, defaults Nord & Dusk to dark on first pick, and preserves user mode edits afterwards", async () => {
		setup();
		const cardLabel = (id: string) => screen.getByTestId(`theme-card-${id}`).textContent?.trim();
		await waitFor(() => expect(screen.getByTestId("theme-card-frost-sky").getAttribute("aria-pressed")).toBe("true"));

		// 1) 首次安装默认：素雪晴空 + 浅色，4 套主题卡顺序与名称保持不变
		expect(cardLabel("frost-sky")).toBe("素雪晴空");
		expect(cardLabel("nord-paper")).toBe("北欧纸墨");
		expect(cardLabel("dusk-mist")).toBe("暮色微光");
		expect(cardLabel("ink-fox")).toBe("墨曜");
		expect(screen.getByRole("button", { name: "浅色" }).getAttribute("aria-pressed")).toBe("true");

		// 2) 首次选择「暮色微光」自动跟随深色
		fireEvent.click(screen.getByTestId("theme-card-dusk-mist"));
		await waitFor(() => expect(screen.getByTestId("theme-card-dusk-mist").getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("dusk-mist");
		expect(localStorage.getItem("piweb.theme")).toBe("dark");
		expect(screen.getByRole("button", { name: "深色" }).getAttribute("aria-pressed")).toBe("true");

		// 3) 用户把「暮色微光」手动改为浅色后，后续再切回来保持浅色不被覆盖
		fireEvent.click(screen.getByRole("button", { name: "浅色" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "浅色" }).getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.theme")).toBe("light");

		// 4) 首次选择「北欧纸墨」自动跟随深色
		fireEvent.click(screen.getByTestId("theme-card-nord-paper"));
		await waitFor(() => expect(screen.getByTestId("theme-card-nord-paper").getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("nord-paper");
		expect(localStorage.getItem("piweb.theme")).toBe("dark");
		expect(screen.getByRole("button", { name: "深色" }).getAttribute("aria-pressed")).toBe("true");

		// 5) 切回「暮色微光」保留用户修改后的浅色（不再重置为深色）
		fireEvent.click(screen.getByTestId("theme-card-dusk-mist"));
		await waitFor(() => expect(screen.getByTestId("theme-card-dusk-mist").getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.theme")).toBe("light");
		expect(screen.getByRole("button", { name: "浅色" }).getAttribute("aria-pressed")).toBe("true");

		// 6) 切回「素雪晴空」仍保持浅色；用户改成深色后再切走切回也保持深色
		fireEvent.click(screen.getByTestId("theme-card-frost-sky"));
		await waitFor(() => expect(screen.getByTestId("theme-card-frost-sky").getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("frost-sky");
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("frost-sky");
		expect(screen.getByRole("button", { name: "浅色" }).getAttribute("aria-pressed")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: "深色" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "深色" }).getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.theme")).toBe("dark");
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("frost-sky");

		fireEvent.click(screen.getByTestId("theme-card-dusk-mist"));
		await waitFor(() => expect(screen.getByTestId("theme-card-dusk-mist").getAttribute("aria-pressed")).toBe("true"));
		expect(screen.getByRole("button", { name: "浅色" }).getAttribute("aria-pressed")).toBe("true");

		fireEvent.click(screen.getByTestId("theme-card-frost-sky"));
		await waitFor(() => expect(screen.getByTestId("theme-card-frost-sky").getAttribute("aria-pressed")).toBe("true"));
		expect(screen.getByRole("button", { name: "深色" }).getAttribute("aria-pressed")).toBe("true");

		// 7) 第 4 套「墨曜」首次选择默认深色（样式由 layout.tsx 静态导入，不再运行时注入 <style>）
		fireEvent.click(screen.getByTestId("theme-card-ink-fox"));
		await waitFor(() => expect(screen.getByTestId("theme-card-ink-fox").getAttribute("aria-pressed")).toBe("true"));
		expect(localStorage.getItem("piweb.pebrelTheme")).toBe("ink-fox");
		expect(document.documentElement.getAttribute("data-pebrel-theme")).toBe("ink-fox");
		expect(document.getElementById("piweb-ink-fox-theme")).toBeNull();
		expect(screen.getByRole("button", { name: "深色" }).getAttribute("aria-pressed")).toBe("true");
	});

	it("shows reserveTokens and keepRecentTokens under 自动压缩 only when enabled and persists edits", async () => {
		const writes = setup();
		const group = await screen.findByRole("group", { name: "自动压缩" });
		await waitFor(() => expect(within(group).getByRole("spinbutton", { name: "触发阈值保留 (Tokens)" })).toBeTruthy());
		expect(reserveInput().value).toBe("16384");
		expect(keepRecentInput().value).toBe("20000");

		fireEvent.change(reserveInput(), { target: { value: "24000" } });
		fireEvent.blur(reserveInput());
		await waitFor(() => expect(writes).toHaveBeenCalledWith({ compaction: { reserveTokens: 24000 } }));

		await waitFor(() => expect(keepRecentInput().disabled).toBe(false));
		fireEvent.change(keepRecentInput(), { target: { value: "12000" } });
		fireEvent.blur(keepRecentInput());
		await waitFor(() => expect(writes).toHaveBeenLastCalledWith({ compaction: { keepRecentTokens: 12000 } }));

		// 非法输入不发送请求并回退
		fireEvent.change(reserveInput(), { target: { value: "-5" } });
		fireEvent.blur(reserveInput());
		expect(reserveInput().value).toBe("24000");
		expect(screen.getByRole("alert").textContent).toContain("设置未保存");

		// 关闭自动压缩开关时折叠隐藏两个参数
		await waitFor(() => expect(screen.getByRole("switch", { name: "自动压缩" }).getAttribute("aria-checked")).toBe("true"));
		fireEvent.click(screen.getByRole("switch", { name: "自动压缩" }));
		await waitFor(() => expect(screen.queryByRole("spinbutton", { name: "触发阈值保留 (Tokens)" })).toBeNull());
		expect(screen.queryByRole("spinbutton", { name: "保留近期内容 (Tokens)" })).toBeNull();
	});
});
