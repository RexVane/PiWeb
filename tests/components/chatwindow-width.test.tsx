// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ChatWindow } from "@/components/ChatWindow";

const key = "piweb.chatContentWidth";
const variable = "--dsh-chat-content-width";

afterEach(() => {
	cleanup();
	localStorage.removeItem(key);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function setup() {
	vi.stubGlobal("innerWidth", 2048);
	const { container, getByTestId } = render(<div className="pi-main"><ChatWindow messages={[]} tools={{}} /></div>);
	const main = container.querySelector<HTMLElement>(".pi-main")!;
	const right = main.querySelector<HTMLElement>('[data-side="right"]')!;
	const left = main.querySelector<HTMLElement>('[data-side="left"]')!;
	const root = right.parentElement!;
	const resize = (value: number) => {
		Object.defineProperty(root, "clientWidth", { configurable: true, value });
		fireEvent.resize(window);
	};
	resize(1680);
	vi.spyOn(getByTestId("chat-content"), "getBoundingClientRect").mockImplementation(
		() => new DOMRect(0, 0, parseFloat(main.style.getPropertyValue(variable)) || 760, 200),
	);
	for (const handle of [right, left]) handle.setPointerCapture = vi.fn();
	const frames = new Map<number, FrameRequestCallback>();
	let id = 0;
	vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
		frames.set(++id, callback);
		return id;
	});
	vi.stubGlobal("cancelAnimationFrame", (frame: number) => frames.delete(frame));
	const paint = () => act(() => {
		const callbacks = [...frames.values()];
		frames.clear();
		callbacks.forEach((callback) => callback(0));
	});
	return { left, right, resize, paint, frames, width: () => main.style.getPropertyValue(variable) };
}

describe("chat reading width", () => {
	it("batches pointer moves, skips repeated limits and follows the available column beyond 1200px", () => {
		const { right, resize, frames, paint, width } = setup();
		fireEvent.pointerDown(right, { button: 0, clientX: 500, pointerId: 2 });
		for (const clientX of [526, 625, 850]) fireEvent.pointerMove(right, { clientX, pointerId: 2 });
		expect(frames.size).toBe(1);
		expect(width()).toBe("");
		paint();
		expect(width()).toBe("1460px");
		expect(localStorage.getItem(key)).toBeNull();
		// 松手早于下一帧时也不能丢失最后的移动。
		fireEvent.pointerMove(right, { clientX: 1100, pointerId: 2 });
		fireEvent.pointerUp(right, { pointerId: 2 });
		expect(frames.size).toBe(0);
		expect(width()).toBe("1616px");
		expect(localStorage.getItem(key)).toBe("fill");
		resize(1760);
		expect(width()).toBe("1696px");
		fireEvent.doubleClick(right);
		expect(localStorage.getItem(key)).toBeNull();
		expect(width()).toBe("");
	});

	it("restores the saved width when capture is lost or the drag is cancelled", () => {
		localStorage.setItem(key, "1200");
		const { left, paint, frames, width } = setup();
		expect(width()).toBe("1616px");
		fireEvent.pointerDown(left, { clientX: 300, button: 0, pointerId: 3 });
		fireEvent.pointerMove(left, { clientX: 440, pointerId: 3 });
		paint();
		expect(width()).toBe("1336px");
		fireEvent.pointerMove(left, { clientX: 540, pointerId: 3 });
		fireEvent.pointerCancel(left, { pointerId: 3 });
		expect(frames.size).toBe(0);
		expect(width()).toBe("1616px");
		expect(left.hasAttribute("data-dragging")).toBe(false);
		expect(localStorage.getItem(key)).toBe("1200");
	});

	it("supports both handles by keyboard and releases space on narrow screens", () => {
		const { left, right, resize, width } = setup();
		fireEvent.keyDown(left, { key: "ArrowLeft" });
		expect(width()).toBe("784px");
		fireEvent.keyDown(right, { key: "ArrowLeft" });
		expect(width()).toBe("760px");
		fireEvent.keyDown(left, { key: "Home" });
		expect(width()).toBe("480px");
		fireEvent.keyDown(right, { key: "End" });
		expect(width()).toBe("1616px");
		resize(485);
		expect(width()).toBe("");
		expect(right.parentElement?.dataset.resizable).toBe("false");
	});
});
