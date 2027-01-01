// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

function makePayload(servers: McpServerView[], builtinMcpEnabled = true): McpListPayload {
	return {
		servers,
		builtinMcpEnabled,
		globalConfigPath: "/home/user/.pi/agent/mcp.json",
		projectConfigPath: "/ws/.pi/mcp.json",
		cwd: "/ws",
	};
}

interface McpState {
	servers: McpServerView[];
	builtinMcpEnabled: boolean;
	failGet?: string;
}

function setupMcp(
	initial: { servers: McpServerView[]; builtinMcpEnabled?: boolean; failGet?: string },
	onPost?: (body: Record<string, unknown>, state: McpState) => Promise<Response | undefined> | Response | undefined,
) {
	const state: McpState = {
		servers: initial.servers,
		builtinMcpEnabled: initial.builtinMcpEnabled !== false,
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
		return ok(makePayload(state.servers, state.builtinMcpEnabled));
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

const FILESYSTEM = makeServer({
	name: "filesystem",
	scope: "user",
	transport: "stdio",
	description: "Local file access",
	command: "npx",
	args: ["-y", "@modelcontextprotocol/server-filesystem", "/ws"],
	envKeys: ["GITHUB_TOKEN"],
	envRefs: { GITHUB_TOKEN: "" },
	timeout: 15000,
	invalidError: "bad timeout value",
});

const GITHUB = makeServer({
	name: "github",
	scope: "project",
	transport: "http",
	description: "GitHub MCP endpoint",
	url: "https://api.github.com/mcp",
	headerKeys: ["Authorization"],
	headerRefs: { Authorization: "Bearer ${GITHUB_TOKEN}" },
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
		const api = setupMcp({ servers: [FILESYSTEM, GITHUB, OVERRIDDEN] }, (body, state) => {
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

		const ghCard = screen.getByTestId("mcp-card-project-github");
		expect(within(ghCard).getByText("http")).toBeTruthy();
		expect(within(ghCard).getByText("项目")).toBeTruthy();
		expect(within(ghCard).getByText("https://api.github.com/mcp")).toBeTruthy();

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
		expect(screen.getByText("github")).toBeTruthy();

		fireEvent.click(screen.getByRole("tab", { name: /全局/ }));
		expect(screen.queryByRole("button", { name: "当前工作区" })).toBeNull();
		expect(screen.getByText("filesystem")).toBeTruthy();
		expect(screen.queryByText("github")).toBeNull();

		fireEvent.click(screen.getByRole("tab", { name: /全部/ }));
		rerender(
			<McpServersPanel
				cwd="/ws"
				workspaceOptions={[{ value: "/ws", label: "Workspace" }]}
				onCwdChange={() => {}}
				query="github"
				onAdd={onAdd}
			/>,
		);

		await waitFor(() => expect(screen.queryByText("filesystem")).toBeNull());
		expect(screen.getByText("github")).toBeTruthy();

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

	it("keeps the configured list empty without a recommendations section and offers GitHub only outside project scope", async () => {
		setupMcp({ servers: [] });
		const onAdd = vi.fn();
		render(<McpServersPanel cwd="/ws" workspaceOptions={[{ value: "/ws", label: "Workspace" }]} onCwdChange={() => {}} onAdd={onAdd} />);
		await screen.findByTestId("mcp-empty");
		expect(screen.queryByTestId("mcp-catalog-section")).toBeNull();
		expect(screen.queryByRole("article")).toBeNull();
		expect(screen.getByRole("button", { name: "连接 GitHub MCP" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "当前工作区" })).toBeNull();

		fireEvent.click(screen.getByRole("tab", { name: /当前项目/ }));
		expect(screen.getByRole("button", { name: "当前工作区" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "连接 GitHub MCP" })).toBeNull();
		const empty = await screen.findByTestId("mcp-empty");
		expect(screen.getByText("暂无 MCP 服务器")).toBeTruthy();
		fireEvent.click(within(empty).getByRole("button", { name: /添加 MCP 服务器/ }));
		expect(onAdd).toHaveBeenCalledTimes(1);
	});

	it("connects via gh CLI from the toolbar and renders only the configured GitHub card", async () => {
		const api = setupMcp({ servers: [] }, (body, state) => {
			if (body.action === "upsert") {
				const server = body.server as Record<string, unknown>;
				state.servers = [
					makeServer({
						name: String(server.name),
						scope: "user",
						transport: server.transport as "http" | "stdio",
						url: server.url as string | undefined,
						hasAuthHeader: Boolean((server.headers as Record<string, string> | undefined)?.Authorization),
					}),
				];
				return ok({});
			}
			if (body.action === "test") {
				return ok({ name: body.name, status: "connected", latencyMs: 15, tools: [{ name: "get_me" }] });
			}
			return undefined;
		});
		render(<McpServersPanel cwd="/ws" />);
		fireEvent.click(await screen.findByRole("button", { name: "连接 GitHub MCP" }));
		const modal = await screen.findByTestId("mcp-github-modal");
		fireEvent.click(within(modal).getByRole("button", { name: /复用本机 GitHub CLI/ }));
		fireEvent.click(within(modal).getByRole("button", { name: "连接" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual(
				expect.objectContaining({
					action: "upsert",
					cwd: "/ws",
					server: expect.objectContaining({
						name: "github",
						scope: "user",
						transport: "http",
						url: "https://api.githubcopilot.com/mcp/",
						headers: { Authorization: "!echo Bearer $(gh auth token)" },
					}),
				}),
			),
		);
		await waitFor(() => expect(screen.queryByTestId("mcp-github-modal")).toBeNull());
		expect(screen.queryByTestId("mcp-catalog-section")).toBeNull();
		const github = await screen.findByTestId("mcp-card-user-github");
		expect(within(github).getByRole("button", { name: "GitHub" })).toBeTruthy();
		expect(within(github).getByRole("switch").getAttribute("aria-checked")).toBe("true");
		expect(await within(github).findByText("已连接 · 1 个工具")).toBeTruthy();
		expect(screen.getAllByRole("article")).toHaveLength(1);
	});

	it("does not show a catalog for disabled, removed, or unmatched servers", async () => {
		const api = setupMcp({ servers: [makeServer({
			name: "github",
			transport: "http",
			url: "https://api.githubcopilot.com/mcp/",
			enabled: false,
			effectiveEnabled: false,
		})] });
		const { rerender } = render(<McpServersPanel cwd="/ws" />);
		const github = await screen.findByTestId("mcp-card-user-github");
		expect(within(github).getByRole("switch").getAttribute("aria-checked")).toBe("false");
		expect(screen.queryByRole("button", { name: "连接 GitHub MCP" })).toBeNull();
		expect(screen.queryByTestId("mcp-catalog-section")).toBeNull();
		api.setState({ servers: [] });
		rerender(<McpServersPanel cwd="/ws" reloadSeq={1} />);
		expect(await screen.findByTestId("mcp-empty")).toBeTruthy();
		expect(screen.queryByRole("article")).toBeNull();
		expect(screen.getByRole("button", { name: "连接 GitHub MCP" })).toBeTruthy();
		rerender(<McpServersPanel cwd="/ws" reloadSeq={1} query="chrome-devtools" />);
		expect(await screen.findByText("没有匹配的 MCP 服务器")).toBeTruthy();
		expect(screen.queryByTestId("mcp-catalog-section")).toBeNull();
		expect(api.posts).toHaveLength(0);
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

	it("tests a connection with a pending spinner, then shows connected, auth-required and error badges", async () => {
		let resolveFs!: (response: Response) => void;
		const pending = new Promise<Response>((resolve) => {
			resolveFs = resolve;
		});
		const api = setupMcp(
			{
				servers: [
					FILESYSTEM,
					makeServer({ name: "gh", transport: "http", url: "https://gh.example/mcp" }),
					makeServer({ name: "broken", command: "nope" }),
				],
			},
			async (body) => {
				if (body.action !== "test") return undefined;
				if (body.name === "filesystem") return pending;
				if (body.name === "gh") {
					return ok({ name: "gh", status: "auth_required", latencyMs: 9, tools: [], error: "401" });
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

		const ghCard = screen.getByTestId("mcp-card-user-gh");
		fireEvent.click(within(ghCard).getByRole("button", { name: "测试连接" }));
		await waitFor(() => expect(within(ghCard).getByText("需要认证")).toBeTruthy());

		const brokenCard = screen.getByTestId("mcp-card-user-broken");
		fireEvent.click(within(brokenCard).getByRole("button", { name: "测试连接" }));
		await waitFor(() => expect(within(brokenCard).getByText("连接失败")).toBeTruthy());

		expect(api.posts).toContainEqual({ action: "test", name: "filesystem", scope: "user", cwd: "/ws" });
	});

	it("opens the detail modal with invalid errors, env ref editing, tool listing and an upsert payload", async () => {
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
		expect(within(dialog).getByText("npx")).toBeTruthy();
		expect(within(dialog).getByText("-y @modelcontextprotocol/server-filesystem /ws")).toBeTruthy();

		// 测试连接后在详情里列出工具
		fireEvent.click(within(dialog).getByRole("button", { name: "测试连接" }));
		await waitFor(() => expect(within(dialog).getByText("read_file")).toBeTruthy());
		expect(within(dialog).getByText("Read a file from disk")).toBeTruthy();
		expect(within(dialog).getByText("已连接 · 1 个工具")).toBeTruthy();

		// 已有密钥值留空 + 占位符；已有引用可编辑
		const secretInput = within(dialog).getByLabelText("GITHUB_TOKEN") as HTMLInputElement;
		expect(secretInput.value).toBe("");
		expect(secretInput.getAttribute("placeholder")).toBe("已保存（留空保留）");

		// 显式清除已有键
		fireEvent.click(within(dialog).getByRole("button", { name: "清除 GITHUB_TOKEN" }));
		expect(within(dialog).getByRole("button", { name: "恢复 GITHUB_TOKEN" })).toBeTruthy();
		expect((within(dialog).getByLabelText("GITHUB_TOKEN") as HTMLInputElement).disabled).toBe(true);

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
					clearEnvKeys: ["GITHUB_TOKEN"],
					timeout: 15000,
				},
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("edits HTTP header refs with the saved placeholder and clears header keys", async () => {
		const secretHeader = makeServer({
			name: "github",
			scope: "project",
			transport: "http",
			url: "https://api.github.com/mcp",
			headerKeys: ["Authorization"],
			headerRefs: { Authorization: "" },
		});
		const api = setupMcp({ servers: [secretHeader] });
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("github");
		fireEvent.click(screen.getByTestId("mcp-card-project-github"));

		const dialog = await screen.findByRole("dialog");
		const headerInput = within(dialog).getByLabelText("Authorization") as HTMLInputElement;
		expect(headerInput.value).toBe("");
		expect(headerInput.getAttribute("placeholder")).toBe("已保存（留空保留）");
		expect(within(dialog).getByText("请求头")).toBeTruthy();

		fireEvent.click(within(dialog).getByRole("button", { name: "清除 Authorization" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "保存更改" }));
		await waitFor(() =>
			expect(api.posts).toContainEqual({
				action: "upsert",
				cwd: "/ws",
				server: {
					name: "github",
					scope: "project",
					transport: "http",
					enabled: true,
					url: "https://api.github.com/mcp",
					headers: {},
					clearHeaderKeys: ["Authorization"],
				},
			}),
		);
	});

	it("offers a project override toggle in the detail modal for user-scoped servers", async () => {
		const base = makeServer({ name: "time", transport: "stdio", command: "uvx", args: ["mcp-server-time"] });
		const api = setupMcp({ servers: [base] }, (body, state) => {
			if (body.action === "toggle") {
				state.servers = [{ ...base, effectiveEnabled: false, projectOverrideEnabled: false }];
				return ok({});
			}
			return undefined;
		});
		render(<McpServersPanel cwd="/ws" />);
		await screen.findByText("time");
		fireEvent.click(screen.getByRole("button", { name: "time" }));

		const dialog = await screen.findByRole("dialog");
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
