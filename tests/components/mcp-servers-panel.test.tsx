// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MarketplaceAddModal } from "@/components/marketplace/MarketplaceAddModal";
import { McpServersPanel } from "@/components/marketplace/McpServersPanel";
import type { McpListPayload, McpServerView } from "@/lib/contracts/marketplace-settings";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
const fail = (error: string, status = 500) =>
	new Response(JSON.stringify({ success: false, error }), { status });

function makeServer(overrides: Partial<McpServerView> & { name: string }): McpServerView {
	return {
		scope: "user",
		transport: "stdio",
		enabled: true,
		effectiveEnabled: true,
		envKeys: [],
		envRefs: {},
		headerKeys: [],
		headerRefs: {},
		...overrides,
	};
}

function makePayload(
	servers: McpServerView[],
	builtinMcpEnabled = true,
	projectTrusted?: boolean,
): McpListPayload {
	return {
		servers,
		builtinMcpEnabled,
		globalConfigPath: "/home/user/.pi/agent/mcp.json",
		projectConfigPath: "/ws/.pi/mcp.json",
		cwd: "/ws",
		...(projectTrusted !== undefined ? { projectTrusted } : {}),
	};
}

interface McpState {
	servers: McpServerView[];
	builtinMcpEnabled: boolean;
	projectTrusted?: boolean;
	failGet?: string;
}

function setupMcp(
	initial: { servers: McpServerView[]; builtinMcpEnabled?: boolean; projectTrusted?: boolean; failGet?: string },
	onPost?: (body: Record<string, unknown>, state: McpState) => Promise<Response | undefined> | Response | undefined,
) {
	const state: McpState = {
		servers: initial.servers,
		builtinMcpEnabled: initial.builtinMcpEnabled !== false,
		projectTrusted: initial.projectTrusted,
		failGet: initial.failGet,
	};
	const posts: Record<string, unknown>[] = [];
	const gets: string[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (!url.startsWith("/api/mcp")) return fail("unexpected url", 404);
		if (init?.method === "POST") {
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			posts.push(body);
			const handled = onPost ? await onPost(body, state) : undefined;
			if (handled) return handled;
			if (body.action === "test") {
				return ok({ name: body.name, status: "connected", latencyMs: 12, tools: [] });
			}
			return ok({});
		}
		gets.push(url);
		if (state.failGet) return fail(state.failGet);
		return ok(makePayload(state.servers, state.builtinMcpEnabled, state.projectTrusted));
	});
	vi.stubGlobal("fetch", fetchMock);
	return {
		posts,
		gets,
		state,
		fetchMock,
		setState: (next: Partial<McpState>) => Object.assign(state, next),
	};
}

const EXPOSURE_DESCRIPTIONS = {
	codemode: "不把工具定义直接塞给模型，模型需要时在代码沙箱里按需查询并批量调用，最省上下文。",
	deferred: "平时对模型隐藏，等模型用 tool_search 搜到时再临时加载进当前轮。",
	direct: "像内置 read / bash 一样每次对话直接声明给模型，适合工具很少且高频使用的服务。",
	hidden: "服务保持连接，但默认对模型不可见（适合配合按单工具放行时使用）。",
} as const;

const FILESYSTEM = makeServer({
	name: "filesystem",
	scope: "user",
	transport: "stdio",
	description: "Local file access",
	command: "npx",
	args: ["-y", "@modelcontextprotocol/server-filesystem", "/ws"],
	envKeys: ["API_TOKEN"],
	envRefs: { API_TOKEN: "" },
	timeout: 15000,
	invalidError: "bad timeout value",
});

const REMOTE = makeServer({
	name: "remote",
	scope: "project",
	transport: "http",
	description: "Remote MCP endpoint",
	url: "https://mcp.example.com/mcp",
	headerKeys: ["Authorization"],
	headerRefs: { Authorization: "Bearer ${REMOTE_TOKEN}" },
});

const OVERRIDDEN = makeServer({
	name: "time",
	scope: "user",
	enabled: true,
	effectiveEnabled: false,
	projectOverrideEnabled: false,
	command: "uvx",
	args: ["mcp-server-time"],
	description: "Time utilities",
});

describe("McpServersPanel", () => {
	it("renders cards with transport and scope badges, filters by scope pills and query, and wires switches", async () => {
		const api = setupMcp({ servers: [FILESYSTEM, REMOTE, OVERRIDDEN] }, (body, state) => {
			if (body.action === "toggle") {
				state.servers = state.servers.map((server) =>
					server.name === "filesystem" ? { ...server, enabled: false, effectiveEnabled: false } : server,
				);
				return ok({});
			}
			return undefined;
		});
		const onAdd = vi.fn();
		const { rerender } = render(
			<McpServersPanel
				cwd="/ws"
				workspaceOptions={[{ value: "/ws", label: "Workspace" }]}
				onCwdChange={() => {}}
				onAdd={onAdd}
			/>,
		);

		await screen.findByText("filesystem");
		const fsCard = screen.getByTestId("mcp-card-user-filesystem");
		expect(within(fsCard).getByText("stdio")).toBeTruthy();
		expect(within(fsCard).getByText("全局")).toBeTruthy();
		expect(within(fsCard).getByText("npx -y @modelcontextprotocol/server-filesystem /ws")).toBeTruthy();
		expect(within(fsCard).getByText("Local file access")).toBeTruthy();
		// 默认 codemode 下不显示暴露方式徽章
		expect(within(fsCard).queryByText("按需搜索")).toBeNull();
		expect(within(fsCard).queryByText("直接暴露")).toBeNull();
		expect(within(fsCard).queryByText("已隐藏")).toBeNull();

		const remoteCard = screen.getByTestId("mcp-card-project-remote");
		expect(within(remoteCard).getByText("http")).toBeTruthy();
		expect(within(remoteCard).getByText("项目")).toBeTruthy();
		expect(within(remoteCard).getByText("https://mcp.example.com/mcp")).toBeTruthy();

		const timeCard = screen.getByTestId("mcp-card-user-time");
		expect(within(timeCard).getByText("项目覆盖")).toBeTruthy();
		const timeSwitch = within(timeCard).getByRole("switch", { name: "time" }) as HTMLButtonElement;
		expect(timeSwitch.getAttribute("aria-checked")).toBe("false");

		// Scope pills & workspace dropdown visibility (only visible in 当前项目)
		expect(screen.getByRole("tab", { name: /全部/ })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "当前工作区" })).toBeNull();
		fireEvent.click(screen.getByRole("tab", { name: /当前项目/ }));
		expect(screen.getByRole("button", { name: "当前工作区" })).toBeTruthy();
		expect(screen.queryByText("filesystem")).toBeNull();
		expect(screen.getByText("remote")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: /全局/ }));
		expect(screen.queryByRole("button", { name: "当前工作区" })).toBeNull();
		expect(screen.getByText("filesystem")).toBeTruthy();
		expect(screen.queryByText("remote")).toBeNull();

		fireEvent.click(screen.getByRole("tab", { name: /全部/ }));
		rerender(
			<McpServersPanel
				cwd="/ws"
				workspaceOptions={[{ value: "/ws", label: "Workspace" }]}
				onCwdChange={() => {}}
				query="remote"
				onAdd={onAdd}
			/>,
		);

		await waitFor(() => expect(screen.queryByText("filesystem")).toBeNull());
		expect(screen.getByText("remote")).toBeTruthy();

		// 顶部搜索无匹配时展示空提示
		rerender(<McpServersPanel cwd="/ws" query="no-such-server" onAdd={onAdd} />);
		await waitFor(() => expect(screen.getByText("没有匹配的 MCP 服务器")).toBeTruthy());

		// 切回真实数据并切换开关
		rerender(<McpServersPanel cwd="/ws" query="" onAdd={onAdd} />);
		await screen.findByText("filesystem");
		fireEvent.click(screen.getByRole("switch", { name: "filesystem" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "toggle",
				name: "filesystem",
				scope: "user",
				enabled: false,
				cwd: "/ws",
			}),
		);
		await waitFor(() =>
			expect(
				(screen.getByRole("switch", { name: "filesystem" }) as HTMLButtonElement).getAttribute("aria-checked"),
			).toBe("false"),
		);
	});

	it("drops the duplicate toolbar add button, GitHub entry points and configured heading", async () => {
		const api = setupMcp({ servers: [] });
		const onAdd = vi.fn();
		const { rerender } = render(
			<McpServersPanel
				cwd="/ws"
				workspaceOptions={[{ value: "/ws", label: "Workspace" }]}
				onCwdChange={() => {}}
				onAdd={onAdd}
			/>,
		);

		const empty = await screen.findByTestId("mcp-empty");
		expect(screen.queryByTestId("mcp-catalog-section")).toBeNull();
		expect(screen.queryByTestId("mcp-github-modal")).toBeNull();
		expect(screen.queryByRole("article")).toBeNull();
		expect(screen.queryByRole("button", { name: /GitHub/i })).toBeNull();
		// 不再渲染重复的「已配置的服务器」标题
		expect(screen.queryByRole("heading")).toBeNull();
		expect(screen.getByText("暂无 MCP 服务器")).toBeTruthy();
		// 工具栏只保留刷新；添加按钮仅出现在空态 CTA 中
		expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy();
		const addButtons = screen.getAllByRole("button", { name: "添加 MCP 服务器" });
		expect(addButtons).toHaveLength(1);
		expect(empty.contains(addButtons[0])).toBe(true);

		fireEvent.click(addButtons[0]);
		expect(onAdd).toHaveBeenCalledTimes(1);

		// 当前项目作用域下显示工作区下拉，但仍无 GitHub 特化入口
		expect(screen.queryByRole("button", { name: "当前工作区" })).toBeNull();
		fireEvent.click(screen.getByRole("tab", { name: /当前项目/ }));
		expect(screen.getByRole("button", { name: "当前工作区" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /GitHub/i })).toBeNull();
		fireEvent.click(screen.getByRole("tab", { name: /全部/ }));

		// 刷新按钮重新拉取列表
		const getsBefore = api.gets.length;
		fireEvent.click(screen.getByRole("button", { name: "刷新" }));
		await waitFor(() => expect(api.gets.length).toBe(getsBefore + 1));

		// 有服务器时不再出现重复的添加主按钮
		api.setState({ servers: [FILESYSTEM] });
		rerender(<McpServersPanel cwd="/ws" reloadSeq={1} onAdd={onAdd} />);
		await screen.findByTestId("mcp-card-user-filesystem");
		expect(screen.queryByRole("button", { name: "添加 MCP 服务器" })).toBeNull();
		expect(screen.queryByRole("heading")).toBeNull();
		expect(api.posts).toHaveLength(0);
	});

	it("shows exposure badges only for non-default effective exposure with plain-language tooltips", async () => {
		setupMcp({
			servers: [
				makeServer({ name: "default-mode", command: "npx" }),
				makeServer({ name: "direct-only", command: "npx", exposure: "direct" }),
				makeServer({ name: "deferred-card", command: "npx", exposure: "direct", effectiveExposure: "deferred" }),
				makeServer({ name: "hidden-card", command: "npx", exposure: "hidden", effectiveExposure: "hidden" }),
			],
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("default-mode");

		const defaultCard = screen.getByTestId("mcp-card-user-default-mode");
		expect(within(defaultCard).queryByText("按需搜索")).toBeNull();
		expect(within(defaultCard).queryByText("直接暴露")).toBeNull();
		expect(within(defaultCard).queryByText("已隐藏")).toBeNull();

		const directCard = screen.getByTestId("mcp-card-user-direct-only");
		const directBadge = within(directCard).getByText("直接暴露");
		expect(directBadge.getAttribute("title")).toBe(EXPOSURE_DESCRIPTIONS.direct);

		// effectiveExposure 优先于服务自身配置的 exposure
		const deferredCard = screen.getByTestId("mcp-card-user-deferred-card");
		const deferredBadge = within(deferredCard).getByText("按需搜索");
		expect(deferredBadge.getAttribute("title")).toBe(EXPOSURE_DESCRIPTIONS.deferred);
		expect(within(deferredCard).queryByText("直接暴露")).toBeNull();

		const hiddenCard = screen.getByTestId("mcp-card-user-hidden-card");
		const hiddenBadge = within(hiddenCard).getByText("已隐藏");
		expect(hiddenBadge.getAttribute("title")).toBe(EXPOSURE_DESCRIPTIONS.hidden);
	});

	it("warns about untrusted project servers and disables connection tests on card and modal", async () => {
		const hint = "当前项目尚未信任，项目级 MCP 服务器不会在会话中加载，也无法测试连接。";
		const projectServer = makeServer({ name: "project-tool", scope: "project", command: "npx" });
		const userServer = makeServer({ name: "user-tool", command: "npx" });
		setupMcp({ servers: [projectServer, userServer], projectTrusted: false });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("project-tool");

		const projectCard = screen.getByTestId("mcp-card-project-project-tool");
		const badge = within(projectCard).getByText("项目未信任");
		expect(badge.getAttribute("title")).toBe(hint);
		expect(within(projectCard).getByRole("note").textContent).toContain(hint);
		const cardTest = within(projectCard).getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
		expect(cardTest.disabled).toBe(true);
		expect(cardTest.getAttribute("title")).toBe(hint);

		const userCard = screen.getByTestId("mcp-card-user-user-tool");
		expect(within(userCard).queryByText("项目未信任")).toBeNull();
		const userTest = within(userCard).getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
		expect(userTest.disabled).toBe(false);

		fireEvent.click(within(projectCard).getByRole("button", { name: "project-tool" }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByRole("note").textContent).toContain(hint);
		const modalTest = within(dialog).getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
		expect(modalTest.disabled).toBe(true);
		expect(modalTest.getAttribute("title")).toBe(hint);
	});

	it("shows the builtin MCP warning banner and enables builtin support in one click", async () => {
		const api = setupMcp(
			{ servers: [FILESYSTEM], builtinMcpEnabled: false },
			(body, state) => {
				if (body.action === "enableBuiltin") {
					state.builtinMcpEnabled = true;
					return ok({ enabled: true });
				}
				return undefined;
			},
		);
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByTestId("mcp-builtin-banner");
		expect(screen.getByText("内置 MCP 支持未启用")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "启用内置 MCP 支持" }));
		await waitFor(() => expect(api.posts).toContainEqual({ action: "enableBuiltin", cwd: "/ws" }));
		await waitFor(() => expect(screen.queryByTestId("mcp-builtin-banner")).toBeNull());
		expect(screen.getByText("已启用内置 MCP 支持")).toBeTruthy();
	});

	it("tests a connection with a pending spinner, then shows connected, auth-required and error badges", async () => {
		let resolveFs!: (response: Response) => void;
		const pending = new Promise<Response>((resolve) => {
			resolveFs = resolve;
		});
		const api = setupMcp(
			{
				servers: [
					FILESYSTEM,
					makeServer({ name: "auth-only", transport: "http", url: "https://auth.example/mcp" }),
					makeServer({ name: "broken", command: "nope" }),
				],
			},
			async (body) => {
				if (body.action !== "test") return undefined;
				if (body.name === "filesystem") return pending;
				if (body.name === "auth-only") {
					return ok({ name: "auth-only", status: "auth_required", latencyMs: 9, tools: [], error: "401" });
				}
				return ok({ name: "broken", status: "error", latencyMs: 4, tools: [], error: "ECONNREFUSED" });
			},
		);
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("filesystem");

		const fsCard = screen.getByTestId("mcp-card-user-filesystem");
		const testButton = within(fsCard).getByRole("button", { name: "测试连接" });
		fireEvent.click(testButton);
		expect(within(fsCard).getByText("测试中…")).toBeTruthy();
		expect(testButton.getAttribute("aria-busy")).toBe("true");

		await act(async () => {
			resolveFs(
				ok({
					name: "filesystem",
					status: "connected",
					latencyMs: 42,
					tools: [
						{ name: "read_file", description: "Read a file" },
						{ name: "write_file" },
					],
				}),
			);
		});
		await waitFor(() => expect(within(fsCard).getByText("已连接 · 2 个工具")).toBeTruthy());
		expect(within(fsCard).getByText("42 ms")).toBeTruthy();

		const authCard = screen.getByTestId("mcp-card-user-auth-only");
		fireEvent.click(within(authCard).getByRole("button", { name: "测试连接" }));
		await waitFor(() => expect(within(authCard).getByText("需要认证")).toBeTruthy());

		const brokenCard = screen.getByTestId("mcp-card-user-broken");
		fireEvent.click(within(brokenCard).getByRole("button", { name: "测试连接" }));
		await waitFor(() => expect(within(brokenCard).getByText("连接失败")).toBeTruthy());

		expect(api.posts).toContainEqual({ action: "test", name: "filesystem", scope: "user", cwd: "/ws" });
	});

	it("opens the detail modal with invalid errors, editable fields, env ref editing, tool listing and an upsert payload", async () => {
		const api = setupMcp({ servers: [FILESYSTEM] }, (body) => {
			if (body.action === "test") {
				return ok({
					name: "filesystem",
					status: "connected",
					latencyMs: 18,
					tools: [{ name: "read_file", description: "Read a file from disk" }],
				});
			}
			return ok({});
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("filesystem");
		fireEvent.click(screen.getByRole("button", { name: "filesystem" }));

		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText(/bad timeout value/)).toBeTruthy();
		expect(within(dialog).getByText("配置异常：")).toBeTruthy();
		// 配置以可编辑表单展示
		expect((within(dialog).getByLabelText("描述") as HTMLInputElement).value).toBe("Local file access");
		expect((within(dialog).getByLabelText("启动命令") as HTMLInputElement).value).toBe("npx");
		expect((within(dialog).getByLabelText("参数") as HTMLTextAreaElement).value).toBe(
			"-y\n@modelcontextprotocol/server-filesystem\n/ws",
		);
		expect((within(dialog).getByLabelText("工作目录") as HTMLInputElement).value).toBe("");
		// 配置文件路径保留为紧凑元数据
		expect(within(dialog).getByText("配置文件")).toBeTruthy();
		expect(within(dialog).getByText("/home/user/.pi/agent/mcp.json")).toBeTruthy();
		expect(within(dialog).getByText("/ws/.pi/mcp.json")).toBeTruthy();
		// 已配置非默认超时，高级设置默认展开
		expect(within(dialog).getByRole("button", { name: /高级设置/ }).getAttribute("aria-expanded")).toBe("true");
		expect((within(dialog).getByLabelText("请求超时（秒）") as HTMLInputElement).value).toBe("15000");

		// 测试连接后在详情里列出工具
		fireEvent.click(within(dialog).getByRole("button", { name: "测试连接" }));
		await waitFor(() => expect(within(dialog).getByText("read_file")).toBeTruthy());
		expect(within(dialog).getByText("Read a file from disk")).toBeTruthy();
		expect(within(dialog).getByText("已连接 · 1 个工具")).toBeTruthy();

		// 已有密钥值留空 + 占位符
		const secretInput = within(dialog).getByLabelText("API_TOKEN") as HTMLInputElement;
		expect(secretInput.value).toBe("");
		expect(secretInput.getAttribute("placeholder")).toBe("已保存（留空保留）");

		// 显式清除已有键
		fireEvent.click(within(dialog).getByRole("button", { name: "清除 API_TOKEN" }));
		expect(within(dialog).getByRole("button", { name: "恢复 API_TOKEN" })).toBeTruthy();
		expect((within(dialog).getByLabelText("API_TOKEN") as HTMLInputElement).disabled).toBe(true);

		// 新增一条环境变量引用
		fireEvent.click(within(dialog).getByRole("button", { name: "添加环境变量" }));
		fireEvent.change(within(dialog).getByLabelText("变量名"), { target: { value: "NEW_KEY" } });
		fireEvent.change(within(dialog).getByLabelText("值"), { target: { value: "hello" } });

		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "filesystem",
					scope: "user",
					transport: "stdio",
					enabled: true,
					description: "Local file access",
					command: "npx",
					args: ["-y", "@modelcontextprotocol/server-filesystem", "/ws"],
					env: { NEW_KEY: "hello" },
					clearEnvKeys: ["API_TOKEN"],
					timeout: 15000,
				},
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("edits description, command, args and cwd in the detail modal and submits the complete upsert input", async () => {
		const editable = makeServer({
			name: "editable",
			transport: "stdio",
			description: "Old description",
			command: "uvx",
			args: ["old-arg", "second"],
			cwd: "/old/cwd",
		});
		const api = setupMcp({ servers: [editable] });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("editable");
		fireEvent.click(screen.getByRole("button", { name: "editable" }));
		const dialog = await screen.findByRole("dialog");

		const description = within(dialog).getByLabelText("描述") as HTMLInputElement;
		expect(description.value).toBe("Old description");
		const command = within(dialog).getByLabelText("启动命令") as HTMLInputElement;
		expect(command.value).toBe("uvx");
		const args = within(dialog).getByLabelText("参数") as HTMLTextAreaElement;
		expect(args.value).toBe("old-arg\nsecond");
		const cwd = within(dialog).getByLabelText("工作目录") as HTMLInputElement;
		expect(cwd.value).toBe("/old/cwd");
		// 未配置非默认高级项时高级设置默认折叠
		expect(within(dialog).getByRole("button", { name: /高级设置/ }).getAttribute("aria-expanded")).toBe("false");
		expect(within(dialog).queryByRole("radio")).toBeNull();

		fireEvent.change(description, { target: { value: "New description" } });
		fireEvent.change(command, { target: { value: "node" } });
		fireEvent.change(args, { target: { value: "server.js\n--port\n4000" } });
		fireEvent.change(cwd, { target: { value: "/new/cwd" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));

		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "editable",
					scope: "user",
					transport: "stdio",
					enabled: true,
					description: "New description",
					command: "node",
					args: ["server.js", "--port", "4000"],
					cwd: "/new/cwd",
				},
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("blocks saving a stdio server when the command is cleared", async () => {
		const api = setupMcp({ servers: [makeServer({ name: "no-cmd", transport: "stdio", command: "npx" })] });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("no-cmd");
		fireEvent.click(screen.getByRole("button", { name: "no-cmd" }));
		const dialog = await screen.findByRole("dialog");

		fireEvent.change(within(dialog).getByLabelText("启动命令"), { target: { value: "   " } });
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		expect((await within(dialog).findByRole("alert")).textContent).toContain("请填写启动命令");
		expect(api.posts.filter((post) => post.action === "upsert")).toHaveLength(0);
		expect(screen.getByRole("dialog")).toBeTruthy();
	});

	it("blocks saving an http server when the url is cleared", async () => {
		const api = setupMcp({
			servers: [makeServer({ name: "no-url", transport: "http", url: "https://example.com/mcp" })],
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("no-url");
		fireEvent.click(screen.getByRole("button", { name: "no-url" }));
		const dialog = await screen.findByRole("dialog");

		fireEvent.change(within(dialog).getByLabelText("服务地址"), { target: { value: "  " } });
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		expect((await within(dialog).findByRole("alert")).textContent).toContain("请填写服务地址");
		expect(api.posts.filter((post) => post.action === "upsert")).toHaveLength(0);
	});

	it("expands advanced settings with four explained exposure cards, timeout validation and protocol toggle", async () => {
		const defaults = makeServer({ name: "defaults", transport: "stdio", command: "npx", args: ["srv"] });
		const api = setupMcp({ servers: [defaults] });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("defaults");
		fireEvent.click(screen.getByRole("button", { name: "defaults" }));
		const dialog = await screen.findByRole("dialog");

		const toggle = within(dialog).getByRole("button", { name: /高级设置/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(within(dialog).queryByRole("radiogroup")).toBeNull();
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");

		expect(within(dialog).getByText("工具暴露方式")).toBeTruthy();
		expect(
			within(dialog).getByText("控制此服务的工具如何提供给模型；大多数服务保持默认「代码模式」最省上下文。"),
		).toBeTruthy();

		// 每一档都必须同时带标题与完整大白话说明
		const group = within(dialog).getByRole("radiogroup", { name: "工具暴露方式" });
		const expectations: Array<[string, string]> = [
			["代码模式（默认）", EXPOSURE_DESCRIPTIONS.codemode],
			["按需搜索", EXPOSURE_DESCRIPTIONS.deferred],
			["直接暴露", EXPOSURE_DESCRIPTIONS.direct],
			["隐藏工具", EXPOSURE_DESCRIPTIONS.hidden],
		];
		for (const [title, desc] of expectations) {
			expect(within(group).getByText(title)).toBeTruthy();
			expect(within(group).getByText(desc)).toBeTruthy();
		}
		const radios = within(group).getAllByRole("radio");
		expect(radios).toHaveLength(4);
		expect(radios[0].getAttribute("aria-checked")).toBe("true");
		expect(radios[1].getAttribute("aria-checked")).toBe("false");
		fireEvent.click(radios[2]);
		expect(radios[2].getAttribute("aria-checked")).toBe("true");
		expect(radios[0].getAttribute("aria-checked")).toBe("false");

		// 协议版本分段切换
		const protocolGroup = within(dialog).getByRole("group", { name: "MCP 协议版本" });
		const autoBtn = within(protocolGroup).getByRole("button", { name: "自动协商（默认）" });
		const statelessBtn = within(protocolGroup).getByRole("button", { name: "2026-07-28（无状态）" });
		expect(autoBtn.getAttribute("aria-pressed")).toBe("true");
		expect(statelessBtn.getAttribute("aria-pressed")).toBe("false");
		fireEvent.click(statelessBtn);
		expect(statelessBtn.getAttribute("aria-pressed")).toBe("true");
		expect(autoBtn.getAttribute("aria-pressed")).toBe("false");

		// 超时校验：非法值给内联错误并阻止保存
		const timeoutInput = within(dialog).getByLabelText("请求超时（秒）") as HTMLInputElement;
		expect(timeoutInput.getAttribute("placeholder")).toBe("默认 60");
		fireEvent.change(timeoutInput, { target: { value: "abc" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		await waitFor(() =>
			expect(within(dialog).getByRole("alert").textContent).toContain("超时时间必须是大于 0 的数字（秒）"),
		);
		expect(timeoutInput.getAttribute("aria-invalid")).toBe("true");
		expect(api.posts.filter((post) => post.action === "upsert")).toHaveLength(0);
		expect(screen.getByRole("dialog")).toBeTruthy();

		// 修正后保存完整高级字段
		fireEvent.change(timeoutInput, { target: { value: "45" } });
		expect(within(dialog).queryByRole("alert")).toBeNull();
		expect(timeoutInput.getAttribute("aria-invalid")).toBeNull();
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "defaults",
					scope: "user",
					transport: "stdio",
					enabled: true,
					command: "npx",
					args: ["srv"],
					exposure: "direct",
					protocol: "2026-07-28",
					timeout: 45,
				},
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("auto-opens advanced settings for non-default config and clears a removed timeout with null", async () => {
		const configured = makeServer({
			name: "configured",
			transport: "stdio",
			command: "uvx",
			args: ["mcp-server-time"],
			exposure: "deferred",
			effectiveExposure: "deferred",
			timeout: 15000,
			protocol: "2026-07-28",
		});
		const api = setupMcp({ servers: [configured] });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("configured");
		fireEvent.click(screen.getByRole("button", { name: "configured" }));
		const dialog = await screen.findByRole("dialog");

		expect(within(dialog).getByRole("button", { name: /高级设置/ }).getAttribute("aria-expanded")).toBe("true");
		const group = within(dialog).getByRole("radiogroup", { name: "工具暴露方式" });
		expect(within(group).getByRole("radio", { name: /按需搜索/ }).getAttribute("aria-checked")).toBe("true");
		const timeoutInput = within(dialog).getByLabelText("请求超时（秒）") as HTMLInputElement;
		expect(timeoutInput.value).toBe("15000");
		expect(within(dialog).getByRole("button", { name: "2026-07-28（无状态）" }).getAttribute("aria-pressed")).toBe(
			"true",
		);

		// 清空超时：对原本有超时的服务器发送 timeout: null
		fireEvent.change(timeoutInput, { target: { value: "" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "configured",
					scope: "user",
					transport: "stdio",
					enabled: true,
					command: "uvx",
					args: ["mcp-server-time"],
					exposure: "deferred",
					protocol: "2026-07-28",
					timeout: null,
				},
			}),
		);
	});

	it("edits the HTTP url and clears saved header keys in the detail modal", async () => {
		const secretHeader = makeServer({
			name: "remote",
			scope: "project",
			transport: "http",
			url: "https://api.example.com/mcp",
			headerKeys: ["Authorization"],
			headerRefs: { Authorization: "" },
		});
		const api = setupMcp({ servers: [secretHeader] });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("remote");
		fireEvent.click(screen.getByTestId("mcp-card-project-remote"));

		const dialog = await screen.findByRole("dialog");
		const urlInput = within(dialog).getByLabelText("服务地址") as HTMLInputElement;
		expect(urlInput.value).toBe("https://api.example.com/mcp");
		const headerInput = within(dialog).getByLabelText("Authorization") as HTMLInputElement;
		expect(headerInput.value).toBe("");
		expect(headerInput.getAttribute("placeholder")).toBe("已保存（留空保留）");
		expect(within(dialog).getByText("请求头")).toBeTruthy();

		fireEvent.change(urlInput, { target: { value: "https://api.example.com/v2" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "清除 Authorization" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "remote",
					scope: "project",
					transport: "http",
					enabled: true,
					url: "https://api.example.com/v2",
					headers: {},
					clearHeaderKeys: ["Authorization"],
				},
			}),
		);
	});

	it("offers project override toggle and project exposure override in the detail modal", async () => {
		const base = makeServer({ name: "time", transport: "stdio", command: "uvx", args: ["mcp-server-time"] });
		const api = setupMcp({ servers: [base] }, (body, state) => {
			if (body.action === "toggle") {
				state.servers = [{ ...base, effectiveEnabled: false, projectOverrideEnabled: false }];
				return ok({});
			}
			if (body.action === "override") {
				const exposure = (body.exposure ?? null) as McpServerView["exposure"] | null;
				state.servers = [
					{
						...base,
						effectiveEnabled: false,
						projectOverrideEnabled: false,
						projectOverrideExposure: exposure ?? undefined,
						effectiveExposure: exposure ?? "codemode",
					},
				];
				return ok({});
			}
			return undefined;
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("time");
		fireEvent.click(screen.getByRole("button", { name: "time" }));

		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("在当前项目中覆盖")).toBeTruthy();
		expect(within(dialog).getByText("仅对当前工作区生效，不修改全局配置。")).toBeTruthy();
		expect(within(dialog).getByText("跟随全局设置")).toBeTruthy();
		const overrideSwitch = within(dialog).getByRole("switch", { name: "当前项目覆盖 time" });
		expect(overrideSwitch.getAttribute("aria-checked")).toBe("true");

		fireEvent.click(overrideSwitch);
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "toggle",
				name: "time",
				scope: "user",
				enabled: false,
				projectOverride: true,
				cwd: "/ws",
			}),
		);
		await waitFor(() => expect(within(dialog).getByText("当前项目已停用")).toBeTruthy());
		expect(within(dialog).getByRole("switch", { name: "当前项目覆盖 time" }).getAttribute("aria-checked")).toBe(
			"false",
		);

		// 当前项目暴露方式：跟随全局 + 4 档选择
		const select = within(dialog).getByLabelText("当前项目暴露方式") as HTMLSelectElement;
		expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
			"跟随全局（代码模式（默认））",
			"代码模式（默认）",
			"按需搜索",
			"直接暴露",
			"隐藏工具",
		]);
		expect(select.value).toBe("");
		expect(within(dialog).getByText(EXPOSURE_DESCRIPTIONS.codemode)).toBeTruthy();

		fireEvent.change(select, { target: { value: "direct" } });
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "override",
				name: "time",
				scope: "user",
				cwd: "/ws",
				exposure: "direct",
			}),
		);
		await waitFor(() => expect(select.value).toBe("direct"));
		expect(within(dialog).getByText(EXPOSURE_DESCRIPTIONS.direct)).toBeTruthy();

		// 选回跟随全局时发送 exposure: null
		fireEvent.change(select, { target: { value: "" } });
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "override",
				name: "time",
				scope: "user",
				cwd: "/ws",
				exposure: null,
			}),
		);
		await waitFor(() => expect(select.value).toBe(""));
		expect(within(dialog).getByText(EXPOSURE_DESCRIPTIONS.codemode)).toBeTruthy();
	});

	it("sends projectOverride when toggling a user-scoped server that already has a project override", async () => {
		const api = setupMcp({ servers: [OVERRIDDEN] }, (body, state) => {
			if (body.action === "toggle") {
				state.servers = [{ ...OVERRIDDEN, effectiveEnabled: true, projectOverrideEnabled: true }];
				return ok({});
			}
			return undefined;
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("time");
		fireEvent.click(screen.getByRole("switch", { name: "time" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "toggle",
				name: "time",
				scope: "user",
				enabled: true,
				projectOverride: true,
				cwd: "/ws",
			}),
		);
	});

	it("confirms deletion with the confirm dialog before removing a server", async () => {
		const api = setupMcp({ servers: [FILESYSTEM] }, (body, state) => {
			if (body.action === "remove") {
				state.servers = [];
				return ok({ removed: true });
			}
			return undefined;
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("filesystem");
		fireEvent.click(screen.getByRole("button", { name: "filesystem" }));
		const dialog = await screen.findByRole("dialog");

		fireEvent.click(within(dialog).getByRole("button", { name: "删除服务器" }));
		const confirm = await screen.findByRole("alertdialog");
		expect(confirm.textContent).toContain("filesystem");
		fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(api.posts.some((post) => post.action === "remove")).toBe(false);
		expect(screen.getByRole("dialog")).toBeTruthy();

		fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "删除服务器" }));
		const confirmAgain = await screen.findByRole("alertdialog");
		fireEvent.click(within(confirmAgain).getByRole("button", { name: "删除" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({ action: "remove", name: "filesystem", scope: "user", cwd: "/ws" }),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await waitFor(() => expect(screen.queryByTestId("mcp-card-user-filesystem")).toBeNull());
		fireEvent.click(screen.getByRole("tab", { name: /当前项目/ }));
		await screen.findByText("暂无 MCP 服务器");
	});

	it("shows a load error with a working retry button", async () => {
		const api = setupMcp({ servers: [], failGet: "mcp config unreadable" });
		render(<McpServersPanel cwd="/ws" />);
		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("mcp config unreadable");

		api.setState({ failGet: undefined, servers: [FILESYSTEM] });
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		await screen.findByText("filesystem");
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("MarketplaceAddModal MCP advanced settings", () => {
	function stubMcpPosts(handler?: (body: Record<string, unknown>) => Response | undefined) {
		const posts: Record<string, unknown>[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				posts.push(body);
				return handler?.(body) ?? ok({ applied: true });
			}),
		);
		return posts;
	}

	it("keeps the default MCP payload minimal and keeps advanced settings collapsed", async () => {
		const posts = stubMcpPosts();
		const onAdded = vi.fn();
		render(<MarketplaceAddModal open cwd="/ws" onClose={() => {}} onAdded={onAdded} />);
		const dialog = await screen.findByRole("dialog");
		const toggle = within(dialog).getByRole("button", { name: /高级设置/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(within(dialog).queryByRole("radio")).toBeNull();

		fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "demo" } });
		fireEvent.change(within(dialog).getByLabelText("命令"), { target: { value: "npx" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "添加服务器" }));

		await waitFor(() =>
			expect(posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: { name: "demo", scope: "user", transport: "stdio", command: "npx" },
			}),
		);
		expect(onAdded).toHaveBeenCalledWith("mcp");
	});

	it("expands advanced settings with four explained exposure cards, validates timeout and submits advanced fields", async () => {
		const posts = stubMcpPosts();
		render(<MarketplaceAddModal open cwd="/ws" onClose={() => {}} onAdded={() => {}} />);
		const dialog = await screen.findByRole("dialog");
		fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "demo" } });
		fireEvent.change(within(dialog).getByLabelText("命令"), { target: { value: "npx" } });

		const toggle = within(dialog).getByRole("button", { name: /高级设置/ });
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");

		const group = within(dialog).getByRole("radiogroup", { name: "工具暴露方式" });
		const expectations: Array<[string, string]> = [
			["代码模式（默认）", EXPOSURE_DESCRIPTIONS.codemode],
			["按需搜索", EXPOSURE_DESCRIPTIONS.deferred],
			["直接暴露", EXPOSURE_DESCRIPTIONS.direct],
			["隐藏工具", EXPOSURE_DESCRIPTIONS.hidden],
		];
		for (const [title, desc] of expectations) {
			expect(within(group).getByText(title)).toBeTruthy();
			expect(within(group).getByText(desc)).toBeTruthy();
		}
		const radios = within(group).getAllByRole("radio");
		expect(radios[0].getAttribute("aria-checked")).toBe("true");
		fireEvent.click(radios[2]);
		expect(radios[2].getAttribute("aria-checked")).toBe("true");

		const protocolGroup = within(dialog).getByRole("group", { name: "MCP 协议版本" });
		fireEvent.click(within(protocolGroup).getByRole("button", { name: "2026-07-28（无状态）" }));
		expect(
			within(protocolGroup).getByRole("button", { name: "2026-07-28（无状态）" }).getAttribute("aria-pressed"),
		).toBe("true");

		// 非法超时阻止保存并显示内联错误
		const timeoutInput = within(dialog).getByLabelText("请求超时（秒）") as HTMLInputElement;
		fireEvent.change(timeoutInput, { target: { value: "-5" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "添加服务器" }));
		await waitFor(() =>
			expect(within(dialog).getByRole("alert").textContent).toContain("超时时间必须是大于 0 的数字（秒）"),
		);
		expect(timeoutInput.getAttribute("aria-invalid")).toBe("true");
		expect(posts).toHaveLength(0);

		fireEvent.change(timeoutInput, { target: { value: "30" } });
		expect(within(dialog).queryByRole("alert")).toBeNull();
		fireEvent.click(within(dialog).getByRole("button", { name: "添加服务器" }));
		await waitFor(() =>
			expect(posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "demo",
					scope: "user",
					transport: "stdio",
					exposure: "direct",
					protocol: "2026-07-28",
					timeout: 30,
					command: "npx",
				},
			}),
		);
	});

	it("backfills exposure, timeout and protocol from a parsed candidate and keeps default candidates minimal", async () => {
		const posts = stubMcpPosts((body) => {
			if (body.action !== "parse") return undefined;
			return ok({
				candidates: [
					{
						name: "remote-tools",
						transport: "http",
						url: "https://tools.example.com/mcp",
						exposure: "deferred",
						timeout: 45,
						protocol: "2026-07-28",
					},
					{
						name: "plain-tools",
						transport: "stdio",
						command: "uvx",
					},
				],
			});
		});
		render(<MarketplaceAddModal open cwd="/ws" onClose={() => {}} onAdded={() => {}} />);
		const dialog = await screen.findByRole("dialog");

		fireEvent.change(within(dialog).getByLabelText("智能粘贴（可选）"), {
			target: { value: "https://tools.example.com/mcp" },
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "解析配置" }));
		await waitFor(() =>
			expect((within(dialog).getByLabelText("名称") as HTMLInputElement).value).toBe("remote-tools"),
		);
		expect((within(dialog).getByLabelText("服务地址") as HTMLInputElement).value).toBe(
			"https://tools.example.com/mcp",
		);
		// 候选带非默认高级项时自动展开并回填
		expect(within(dialog).getByRole("button", { name: /高级设置/ }).getAttribute("aria-expanded")).toBe("true");
		expect(within(dialog).getByRole("radio", { name: /按需搜索/ }).getAttribute("aria-checked")).toBe("true");
		expect((within(dialog).getByLabelText("请求超时（秒）") as HTMLInputElement).value).toBe("45");
		expect(within(dialog).getByRole("button", { name: "2026-07-28（无状态）" }).getAttribute("aria-pressed")).toBe(
			"true",
		);

		fireEvent.click(within(dialog).getByRole("button", { name: "添加服务器" }));
		await waitFor(() =>
			expect(posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "remote-tools",
					scope: "user",
					transport: "http",
					exposure: "deferred",
					protocol: "2026-07-28",
					timeout: 45,
					url: "https://tools.example.com/mcp",
				},
			}),
		);

		// 选择默认高级项的候选：折叠且请求体保持精简
		fireEvent.click(within(dialog).getByRole("button", { name: /plain-tools/ }));
		expect(within(dialog).getByRole("button", { name: /高级设置/ }).getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(within(dialog).getByRole("button", { name: "添加服务器" }));
		await waitFor(() =>
			expect(posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: { name: "plain-tools", scope: "user", transport: "stdio", command: "uvx" },
			}),
		);
	});
});
