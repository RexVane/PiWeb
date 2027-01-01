// @vitest-environment jsdom
/**
 * Enter 行为的存储兜底。
 *
 * 浏览器禁用站点存储、隐私模式或配额写满时，`localStorage` 会抛错而不是返回 null。
 * 裸调会让整条渲染路径炸掉：设置面板打不开、输入卡的提示文案也读不到。
 * 这里验证：存储不可用时读取永远拿到可用默认值，写入永远不抛错且照常广播订阅者。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { safeLocalStorage } from "@/lib/browser-storage";
import { DEFAULT_ENTER_BEHAVIOR, getEnterBehavior, setEnterBehavior, useEnterBehavior } from "@/lib/enter-behavior";

const KEY = "piweb.enterBehavior";

/** 模拟浏览器策略禁用 localStorage：任何读写都直接抛错。 */
function blockLocalStorage(): void {
	vi.stubGlobal("localStorage", {
		get length(): number { throw new Error("storage blocked"); },
		clear(): void { throw new Error("storage blocked"); },
		getItem(): string | null { throw new Error("storage blocked"); },
		key(): string | null { throw new Error("storage blocked"); },
		removeItem(): void { throw new Error("storage blocked"); },
		setItem(): void { throw new Error("storage blocked"); },
	});
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	try {
		localStorage.clear();
	} catch {
		/* 存储仍被禁用时忽略 */
	}
	// safeLocalStorage 的内存兜底是模块级状态，测试之间要清干净。
	safeLocalStorage.removeItem(KEY);
});

describe("enter-behavior 的存储兜底", () => {
	it("存储被拒绝时 getEnterBehavior 不抛错并回落到默认值", () => {
		blockLocalStorage();
		expect(() => getEnterBehavior()).not.toThrow();
		expect(getEnterBehavior()).toBe(DEFAULT_ENTER_BEHAVIOR);
	});

	it("存储被拒绝时 setEnterBehavior 不抛错，且仍把界面状态切到新行为", () => {
		blockLocalStorage();
		const { result } = renderHook(() => useEnterBehavior());
		expect(result.current).toBe(DEFAULT_ENTER_BEHAVIOR);
		expect(() => act(() => setEnterBehavior("queue"))).not.toThrow();
		expect(result.current).toBe("queue");
	});

	it("存储正常时读写往返一致", () => {
		setEnterBehavior("queue");
		expect(getEnterBehavior()).toBe("queue");
		expect(localStorage.getItem(KEY)).toBe("queue");
		setEnterBehavior("steer");
		expect(getEnterBehavior()).toBe("steer");
	});

	it("存了非法值时回落到默认值而不是抛错", () => {
		localStorage.setItem(KEY, "nonsense");
		expect(getEnterBehavior()).toBe(DEFAULT_ENTER_BEHAVIOR);
	});
});
