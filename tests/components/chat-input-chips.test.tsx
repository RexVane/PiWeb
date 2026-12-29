// @vitest-environment jsdom
/**
 * 输入卡的 chip 显示：
 * - 引用：只取 basename 时目录和同名文件分不清（`src/lib` 与 `src/lib.ts`；`a/index.ts` 与 `b/index.ts`），
 *   所以目录带尾斜杠、其余保留尾部两段；
 * - 图片：以前是 56px 的 object-cover（裁成方形），贴了截图看不出是哪张，也点不开，
 *   现在不裁切、可点开放大、Esc 关闭。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ChatInput, type ChatDraft } from "@/components/ChatInput";

afterEach(cleanup);

function renderInput(initialDraft: Partial<ChatDraft>) {
	render(
		<ChatInput
			isStreaming={false}
			model={{ provider: "test", id: "test-model", name: "Test Model" }}
			contextPercent={null} contextTokens={null} contextWindow={null}
			thinkingLevels={[]} models={[]} providerNames={{}} authByProvider={{}}
			queue={{ steering: [], followUp: [] }}
			initialDraft={{ text: "", images: [], uploads: [], references: [], ...initialDraft }}
			onSend={vi.fn(async () => ({ success: true }))}
			onSteer={vi.fn(async () => ({ success: true }))}
			onAbort={vi.fn()} onSelectModel={vi.fn()} onSelectLevel={vi.fn()}
		/>,
	);
}

describe("引用 chip 的显示", () => {
	it("目录带尾斜杠，其余保留尾部两段：目录和同名文件都分得清", () => {
		renderInput({ references: ["src/lib/", "src/lib/index.ts", "src/components/index.ts", "README.md"] });
		const chips = screen.getByTestId("composer-references");
		// 只取标签那一段（chip 里还有 ✕ 按钮，textContent 会把它也带上）
		const labels = [...chips.querySelectorAll("[title] span.truncate")].map((node) => node.textContent);
		expect(labels).toEqual(["src/lib/", "…/lib/index.ts", "…/components/index.ts", "README.md"]);
		// 完整路径仍在 title 里（hover 能看到）
		expect(chips.querySelector('[title="src/lib/index.ts"]')).toBeTruthy();
	});

	it("本机选择的绝对路径文件夹仅显示文件夹名，完整路径保留在悬停提示中", () => {
		renderInput({ references: ["/Users/kaijimima/Downloads/LInux期末大作业/"] });
		const chips = screen.getByTestId("composer-references");
		expect(chips.querySelector("[title]")?.getAttribute("title")).toBe("/Users/kaijimima/Downloads/LInux期末大作业");
		expect(chips.querySelector("[title] span.truncate")?.textContent).toBe("LInux期末大作业");
	});

	it("超过 4 个先折叠：前 4 个 + 「展开 N」，点开显示全部并能收起", () => {
		const many = Array.from({ length: 7 }, (_, i) => `src/lib/file-${i}.ts`);
		renderInput({ references: many });
		const chips = screen.getByTestId("composer-references");
		expect(chips.querySelectorAll("[title] span.truncate")).toHaveLength(4);
		expect(screen.getByTestId("references-toggle").textContent).toBe("展开 3");

		fireEvent.click(screen.getByTestId("references-toggle"));
		expect(screen.getByTestId("composer-references").querySelectorAll("[title] span.truncate")).toHaveLength(7);
		fireEvent.click(screen.getByTestId("references-toggle"));
		expect(screen.getByTestId("composer-references").querySelectorAll("[title] span.truncate")).toHaveLength(4);
	});

	it("不超过 4 个不出现折叠开关", () => {
		renderInput({ references: ["a.ts", "b.ts", "c.ts", "d.ts"] });
		expect(screen.queryByTestId("references-toggle")).toBeNull();
	});
});

describe("图片 chip", () => {
	const png = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
	const jpeg = { type: "image" as const, data: "BBBB", mimeType: "image/jpeg" };

	it("缩略图不裁切，点开可放大，Esc 关闭且不外溢，焦点还给缩略图", () => {
		renderInput({ images: [png, jpeg] });
		const thumbs = screen.getAllByLabelText("点击放大预览");
		expect(thumbs).toHaveLength(2);
		expect(thumbs[0].querySelector("img")?.className).toContain("object-contain");
		expect(thumbs[0].querySelector("img")?.className).not.toContain("object-cover");
		thumbs[0].focus();
		fireEvent.click(thumbs[0]);
		const dialog = screen.getByRole("dialog");
		// 挂在 body 上：输入卡祖先的 backdrop-filter 会让 fixed 只盖住输入卡
		expect(dialog.parentElement).toBe(document.body);
		expect(dialog.querySelector("img")?.getAttribute("src")).toContain("AAAA");
		expect(document.activeElement?.getAttribute("aria-label")).toBe("关闭");

		// 页面上其它监听 document 的面板（文件预览、设置等）不该跟着被 Esc 关掉
		const outer = vi.fn();
		document.addEventListener("keydown", outer);
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		document.removeEventListener("keydown", outer);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(outer).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(thumbs[0]);
	});

	it("预览里 ← → 切换、显示第几张，点背景关闭、点图片不关", () => {
		renderInput({ images: [png, jpeg] });
		fireEvent.click(screen.getAllByLabelText("点击放大预览")[0]);
		const dialog = screen.getByRole("dialog");
		expect(dialog.textContent).toContain("1 / 2");
		fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
		expect(dialog.querySelector("img")?.getAttribute("src")).toContain("BBBB");
		expect(dialog.textContent).toContain("2 / 2");
		// 循环：最后一张再往右回到第一张
		fireEvent.click(within(dialog).getByLabelText("下一张"));
		expect(dialog.querySelector("img")?.getAttribute("src")).toContain("AAAA");
		fireEvent.click(dialog.querySelector("img")!);
		expect(screen.queryByRole("dialog")).toBeTruthy();
		fireEvent.click(dialog);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	const many = (count: number) => Array.from({ length: count }, (_, i) => ({ type: "image" as const, data: `IMG${i}`, mimeType: "image/png" }));

	it("任意数量的图片都能直接预览和移除，不需要先展开", () => {
		renderInput({ images: many(16) });
		const images = screen.getByTestId("composer-images");
		const previews = within(images).getAllByLabelText("点击放大预览");
		expect(previews).toHaveLength(16);
		expect(within(images).getAllByLabelText(/^删除 /)).toHaveLength(16);
		expect(previews.every((button) => button.tabIndex === 0)).toBe(true);
		previews[14].focus();
		fireEvent.click(previews[14]);
		expect(screen.getByRole("dialog").querySelector("img")?.getAttribute("src")).toContain("IMG14");
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(document.activeElement).toBe(previews[14]);
	});

	it("预览里删除后接着看下一张；删的是哪张，其余卡片的 DOM 原样保留", () => {
		renderInput({ images: many(6) });
		const rail = screen.getByTestId("composer-images");
		const second = rail.querySelector('img[src*="IMG1"]');
		fireEvent.click(screen.getAllByLabelText("点击放大预览")[2]);
		const dialog = screen.getByRole("dialog");
		expect(dialog.querySelector("img")?.getAttribute("src")).toContain("IMG2");
		fireEvent.click(within(dialog).getByText("删除"));
		expect(screen.getByRole("dialog").querySelector("img")?.getAttribute("src")).toContain("IMG3");
		expect(screen.getByRole("dialog").textContent).toContain("3 / 5");
		expect(rail.children).toHaveLength(5);
		// key 不再是「base64 前 12 位 + 下标」：删掉中间一张，后面的卡片不会被复用成别的图
		expect(rail.querySelector('img[src*="IMG1"]')).toBe(second);
	});

	it("删除按钮按序号标识，删掉的是对应那张", () => {
		renderInput({ images: [png, jpeg] });
		fireEvent.click(screen.getByLabelText("删除 1"));
		const left = screen.getAllByLabelText("点击放大预览");
		expect(left).toHaveLength(1);
		expect(left[0].querySelector("img")?.getAttribute("src")).toContain("BBBB");
	});
});

describe("输入框内的图片、文件和路径引用", () => {
	const uploads = Array.from({ length: 6 }, (_, i) => ({ name: `file-${i}.txt`, path: `/uploads/file-${i}.txt`, size: i * 1000 }));
	const images = ["AAAA", "BBBB"].map(data => ({ type: "image" as const, data, mimeType: "image/png" }));

	it("所有文件在横向列表中展示图标、名称和大小，可以直接移除中间的文件", () => {
		renderInput({ uploads });
		const rail = screen.getByTestId("composer-uploads");
		expect(rail.querySelectorAll(".pw-file-card")).toHaveLength(6);
		expect(rail.querySelector(".pw-file-symbol")).toBeTruthy();
		expect(rail.textContent).toContain("TXT · 0 B");
		fireEvent.click(screen.getByRole("button", { name: "删除 file-3.txt" }));
		expect(rail.textContent).not.toContain("file-3.txt");
		expect(rail.textContent).toContain("file-4.txt");
		expect(rail.querySelectorAll(".pw-file-card")).toHaveLength(5);
	});

	it("预览和路径引用都在输入卡中，位于正文上方，不遮挡消息", () => {
		renderInput({ images, uploads, references: ["src/lib/format.ts"] });
		const tray = screen.getByTestId("composer-attachments");
		const textbox = screen.getByRole("textbox");
		expect(tray.closest(".isx-composer")).toBe(textbox.closest(".isx-composer"));
		expect(tray.compareDocumentPosition(textbox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(tray.classList.contains("absolute")).toBe(false);
		const media = within(tray).getByTestId("composer-media");
		expect(within(media).getByTestId("composer-images")).toBeTruthy();
		expect(within(media).getByTestId("composer-uploads")).toBeTruthy();
		expect(within(tray).getByTestId("composer-references").textContent).toContain("lib/format.ts");
	});

	it("加号菜单只清空选中的一类附件，清空后收回空间并保留正文", () => {
		renderInput({ images, uploads, text: "草稿" });
		const plus = screen.getByRole("button", { name: "添加文件或文件夹" });
		fireEvent.click(plus);
		fireEvent.click(screen.getByRole("menuitem", { name: "清空图片" }));
		expect(screen.queryByTestId("composer-images")).toBeNull();
		expect(screen.getByTestId("composer-uploads")).toBeTruthy();
		fireEvent.click(plus);
		fireEvent.click(screen.getByRole("menuitem", { name: "清空文件" }));
		expect(screen.queryByTestId("composer-attachments")).toBeNull();
		expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("草稿");
	});
});
