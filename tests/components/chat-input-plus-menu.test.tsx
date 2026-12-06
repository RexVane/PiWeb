// @vitest-environment jsdom
/**
 * 输入框左下角 `+` 菜单：
 * - 点击 `+` 打开菜单（添加文件 / 添加文件夹），不会直接拉起浏览上传；
 * - 「添加文件」走原有文件上传 input，选中的是具体文件；
 * - 「添加文件夹」走本地系统目录选择器（/api/workspaces action: "pickDirectory"），
 *   远端回退应用内 DirectoryPicker，最终仅生成一个文件夹引用 chip（绝不展开/上传内部子文件）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ChatInput, type ChatDraft } from "@/components/ChatInput";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function renderInput(initialDraft: Partial<ChatDraft> = {}, onSend = vi.fn(async () => ({ success: true }))) {
	render(
		<ChatInput
			isStreaming={false}
			model={{ provider: "test", id: "test-model", name: "Test Model" }}
			contextPercent={null}
			contextTokens={null}
			contextWindow={null}
			thinkingLevels={[]}
			models={[]}
			providerNames={{}}
			authByProvider={{}}
			queue={{ steering: [], followUp: [] }}
			initialDraft={{ text: "", images: [], uploads: [], references: [], ...initialDraft }}
			onSend={onSend}
			onSteer={vi.fn(async () => ({ success: true }))}
			onAbort={vi.fn()}
			onSelectModel={vi.fn()}
			onSelectLevel={vi.fn()}
		/>,
	);
	return { onSend };
}

describe("输入框左下角 + 菜单与添加文件夹", () => {
	it("点击 + 打开包含添加文件和添加文件夹的菜单，Esc 或点外侧关闭", () => {
		renderInput();
		const plusBtn = screen.getByRole("button", { name: "添加文件或文件夹" });
		expect(screen.queryByTestId("composer-plus-menu")).toBeNull();

		fireEvent.click(plusBtn);
		const menu = screen.getByTestId("composer-plus-menu");
		expect(within(menu).getByRole("menuitem", { name: "添加文件" })).toBeTruthy();
		expect(within(menu).getByRole("menuitem", { name: "添加文件夹" })).toBeTruthy();

		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByTestId("composer-plus-menu")).toBeNull();

		fireEvent.click(plusBtn);
		expect(screen.getByTestId("composer-plus-menu")).toBeTruthy();
		fireEvent.mouseDown(document.body);
		expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
	});

	it("点击「添加文件」关闭菜单并触发隐藏文件选择框", () => {
		renderInput();
		const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
		const clickSpy = vi.spyOn(fileInput, "click").mockImplementation(() => {});

		fireEvent.click(screen.getByRole("button", { name: "添加文件或文件夹" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "添加文件" }));

		expect(clickSpy).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
	});

	it("点击「添加文件夹」只生成单个文件夹标签并悬停显示完整路径，不触发文件上传", async () => {
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			expect(body.action).toBe("pickDirectory");
			return {
				ok: true,
				status: 200,
				json: async () => ({
					success: true,
					data: { path: "/Users/kaijimima/Downloads/LInux期末大作业", canceled: false },
				}),
			};
		});
		vi.stubGlobal("fetch", fetchMock);

		const { onSend } = renderInput();
		fireEvent.click(screen.getByRole("button", { name: "添加文件或文件夹" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "添加文件夹" }));

		const refs = await screen.findByTestId("composer-references");
		expect(refs.querySelectorAll("[title]")).toHaveLength(1);
		const chip = refs.querySelector("[title]") as HTMLElement;
		expect(chip.getAttribute("title")).toBe("/Users/kaijimima/Downloads/LInux期末大作业");
		expect(chip.querySelector("span.truncate")?.textContent).toBe("LInux期末大作业");
		expect(screen.queryByTestId("composer-uploads")).toBeNull();

		// 再次选取同一个文件夹不会重复生成芯片
		fireEvent.click(screen.getByRole("button", { name: "添加文件或文件夹" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "添加文件夹" }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		expect(screen.getByTestId("composer-references").querySelectorAll("[title]")).toHaveLength(1);

		// 发送时拼成单个 @路径，不夹带上传文件
		fireEvent.click(screen.getByRole("button", { name: "发送" }));
		await waitFor(() =>
			expect(onSend).toHaveBeenCalledWith("@/Users/kaijimima/Downloads/LInux期末大作业/", []),
		);
	});

	it("原生对话框不可用或远程访问时打开 DirectoryPicker，只引用不加入工作区", async () => {
		const workspaceActions: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				const body = init?.body ? JSON.parse(String(init.body)) : {};
				if (url === "/api/workspaces") {
					workspaceActions.push(String(body.action));
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { path: null, canceled: false, remote: true } }),
					};
				}
				if (url === "/api/fs") {
					if (body.action === "roots") {
						return { ok: true, status: 200, json: async () => ({ success: true, data: { roots: [] } }) };
					}
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								path: "/Users/kaijimima/Downloads/LInux期末大作业",
								parent: "/Users/kaijimima/Downloads",
								entries: [{ name: "minish", path: "/Users/kaijimima/Downloads/LInux期末大作业/minish" }],
								truncated: false,
							},
						}),
					};
				}
				throw new Error(`unexpected fetch: ${url}`);
			}),
		);

		renderInput();
		fireEvent.click(screen.getByRole("button", { name: "添加文件或文件夹" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "添加文件夹" }));

		const dialog = await screen.findByRole("dialog");
		expect(dialog.textContent).toContain("选择文件夹");
		await within(dialog).findByText("/Users/kaijimima/Downloads/LInux期末大作业");
		fireEvent.click(within(dialog).getByRole("button", { name: "选择此文件夹" }));

		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const refs = await screen.findByTestId("composer-references");
		expect(refs.querySelector("[title]")?.getAttribute("title")).toBe("/Users/kaijimima/Downloads/LInux期末大作业");
		expect(refs.querySelector("[title] span.truncate")?.textContent).toBe("LInux期末大作业");
		expect(workspaceActions).toEqual(["pickDirectory"]);
	});
});
