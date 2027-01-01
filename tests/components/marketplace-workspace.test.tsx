// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MarketplaceWorkspaceView } from "@/components/marketplace/MarketplaceWorkspaceView";
import { MARKETPLACE_DICTS } from "@/i18n-marketplace";
import type {
	McpListPayload,
	McpParsedCandidate,
	McpServerView,
	McpUpsertInput,
} from "@/lib/contracts/marketplace-settings";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
const failure = (body: Record<string, unknown>, status = 500) =>
	new Response(JSON.stringify({ success: false, ...body }), { status });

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

function makeSkill(name: string, scope: "user" | "project" = "user", description = `Description of ${name}`) {
	const filePath =
		scope === "project"
			? `/ws/.pi/skills/${name}/SKILL.md`
			: `/home/user/.agents/skills/${name}/SKILL.md`;
	return {
		name,
		description,
		filePath,
		scope,
		origin: "top-level" as const,
		sourceLabel: scope === "project" ? ".pi/skills" : "~/.agents/skills",
		baseDir: filePath.replace(/\/SKILL\.md$/, ""),
		disabled: false,
	};
}

function makeTemplate(name: string, scope: "user" | "project" = "user", description = `Template ${name}`) {
	return {
		name,
		description,
		argumentHint: "",
		filePath: scope === "project" ? `/ws/.pi/prompts/${name}.md` : `/home/user/.pi/prompts/${name}.md`,
		scope,
		origin: "top-level" as const,
		sourceLabel: scope === "project" ? ".pi/prompts" : "~/.pi/agent/prompts",
		disabled: false,
		canToggle: true,
		canDelete: true,
		canEdit: true,
	};
}

function makePackage(source: string, scope: "user" | "project" = "user", disabled = false) {
	return {
		source,
		scope,
		disabled,
		resources: { extensions: 1, skills: 0, prompts: 0, themes: 0 },
	};
}

interface WorkspaceDb {
	mcpServers: McpServerView[];
	builtinMcpEnabled: boolean;
	skills: ReturnType<typeof makeSkill>[];
	packages: ReturnType<typeof makePackage>[];
	extensions: Array<{ name: string; path: string }>;
	templates: ReturnType<typeof makeTemplate>[];
	parseCandidates: McpParsedCandidate[];
	failEndpoint?: "mcp" | "skills" | "plugins" | "prompt-templates";
}

function defaultDb(patch: Partial<WorkspaceDb> = {}): WorkspaceDb {
	return {
		mcpServers: [],
		builtinMcpEnabled: true,
		skills: [],
		packages: [],
		extensions: [],
		templates: [],
		parseCandidates: [],
		...patch,
	};
}

function cwdOf(url: string): string {
	try {
		return new URL(url, "http://localhost").searchParams.get("cwd") ?? "";
	} catch {
		return "";
	}
}

function setupFetch(db: WorkspaceDb) {
	const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
	const gets: string[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const path = url.split("?")[0];
		if (init?.method === "POST") {
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			posts.push({ path, body });
			if (path === "/api/mcp") {
				if (body.action === "parse") return ok({ candidates: db.parseCandidates });
				if (body.action === "upsert") {
					const server = body.server as McpUpsertInput;
					const nextServer: McpServerView = {
						name: server.name,
						scope: server.scope,
						transport: server.transport,
						enabled: server.enabled !== false,
						effectiveEnabled: server.enabled !== false,
						description: server.description,
						command: server.command,
						args: server.args,
						url: server.url,
						envKeys: Object.keys(server.env ?? {}),
						envRefs: server.env ?? {},
						headerKeys: Object.keys(server.headers ?? {}),
						headerRefs: server.headers ?? {},
					};
					db.mcpServers = [
						...db.mcpServers.filter((item) => !(item.name === nextServer.name && item.scope === nextServer.scope)),
						nextServer,
					];
					return ok({});
				}
				return ok({});
			}
			if (path === "/api/plugins") return ok({});
			if (path === "/api/skills") {
				if (body.action === "create") {
					const name = String(body.name);
					const scope = body.scope === "project" ? "project" : "user";
					db.skills = [...db.skills, makeSkill(name, scope, String(body.description ?? ""))];
					return ok({ filePath: makeSkill(name, scope).filePath, name, scope });
				}
				return ok({});
			}
			if (path === "/api/prompt-templates") {
				if (body.action === "create") {
					const name = String(body.name);
					if (db.templates.some((item) => item.name === name && item.scope === body.scope)) {
						return failure({ errorCode: "TEMPLATE_EXISTS", error: "exists" }, 409);
					}
					const scope = body.scope === "project" ? "project" : "user";
					db.templates = [...db.templates, makeTemplate(name, scope)];
					return ok({ filePath: makeTemplate(name, scope).filePath });
				}
				return ok({});
			}
			return ok({});
		}
		gets.push(url);
		if (db.failEndpoint && path === `/api/${db.failEndpoint}`) {
			return failure({ error: `${db.failEndpoint} failed` }, 500);
		}
		if (path === "/api/mcp") {
			const payload: McpListPayload = {
				servers: db.mcpServers,
				builtinMcpEnabled: db.builtinMcpEnabled,
				globalConfigPath: "/home/user/.pi/agent/mcp.json",
				projectConfigPath: "/ws/.pi/mcp.json",
				cwd: cwdOf(url),
			};
			return ok(payload);
		}
		if (path === "/api/skills") return ok({ skills: db.skills });
		if (path === "/api/plugins") return ok({ packages: db.packages, extensions: db.extensions });
		if (path === "/api/prompt-templates") return ok({ templates: db.templates, projectTrusted: true });
		return failure({ error: "not found" }, 404);
	});
	vi.stubGlobal("fetch", fetchMock);
	return { fetchMock, posts, gets };
}

const baseProps = { knownCwds: ["/ws"], defaultCwd: "/ws", getWorkspaceName: (cwd: string) => (cwd === "/ws" ? "PiWeb" : cwd) };

describe("MarketplaceWorkspaceView", () => {
	it("opens on a clean discover coming-soon state, links to pi.dev/packages, and jumps through quick actions", async () => {
		const db = defaultDb();
		const { fetchMock, gets } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} />);

		const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
		expect(tabs).toEqual(["发现", "MCP 服务器", "技能", "扩展", "提示词模板", "已安装"]);
		expect(screen.getByRole("tab", { name: "发现" }).getAttribute("aria-selected")).toBe("true");

		const discover = screen.getByTestId("marketplace-discover");
		expect(discover.textContent).toContain("https://pi.dev/packages");
		const link = within(discover).getByRole("link", { name: /打开 pi\.dev\/packages/ });
		expect(link.getAttribute("href")).toBe("https://pi.dev/packages");
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noreferrer");

		// 发现页没有硬编码假目录，也不会主动请求任何列表接口
		expect(fetchMock).not.toHaveBeenCalled();
		expect(within(discover).getAllByRole("button").length).toBeGreaterThanOrEqual(5);

		// 快捷卡片打开 + 添加
		fireEvent.click(screen.getByTestId("discover-quick-add"));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("添加资源")).toBeTruthy();
		expect(within(dialog).getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
			"MCP 服务器",
			"安装 Pi 扩展包",
			"新建技能",
			"新建提示词模板",
		]);
		fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

		// 快捷卡片跳转 MCP 服务器页签
		fireEvent.click(screen.getByTestId("discover-quick-mcp"));
		expect(screen.getByRole("tab", { name: "MCP 服务器" }).getAttribute("aria-selected")).toBe("true");
		await screen.findByTestId("mcp-servers-panel");
		await waitFor(() => expect(gets).toContain("/api/mcp?cwd=%2Fws"));
	});

	it("syncs initialTab changes and loads skills, plugins and prompt templates on demand", async () => {
		const db = defaultDb({
			skills: [makeSkill("git-workflow")],
			packages: [makePackage("npm:pi-demo")],
			templates: [makeTemplate("review")],
		});
		const { gets } = setupFetch(db);
		const { rerender } = render(<MarketplaceWorkspaceView {...baseProps} initialTab="skills" />);

		expect(screen.getByRole("tab", { name: "技能" }).getAttribute("aria-selected")).toBe("true");
		await screen.findByText("git-workflow");
		expect(gets).toContain("/api/skills?cwd=%2Fws");

		rerender(<MarketplaceWorkspaceView {...baseProps} initialTab="plugins" />);
		expect(screen.getByRole("tab", { name: "扩展" }).getAttribute("aria-selected")).toBe("true");
		await screen.findByText("pi-demo");
		expect(gets).toContain("/api/plugins?cwd=%2Fws");

		rerender(<MarketplaceWorkspaceView {...baseProps} initialTab="prompts" promptsReloadSeq={0} />);
		expect(screen.getByRole("tab", { name: "提示词模板" }).getAttribute("aria-selected")).toBe("true");
		await screen.findByText("review");
		const promptsBefore = gets.filter((url) => url.startsWith("/api/prompt-templates")).length;

		rerender(<MarketplaceWorkspaceView {...baseProps} initialTab="prompts" promptsReloadSeq={1} />);
		await waitFor(() =>
			expect(gets.filter((url) => url.startsWith("/api/prompt-templates")).length).toBe(promptsBefore + 1),
		);
	});

	it("focuses the top search bar with Ctrl+F, filters MCP and installed items, and clears on own-search tabs", async () => {
		const db = defaultDb({
			mcpServers: [
				makeServer({ name: "filesystem", command: "npx", args: ["-y", "fs-server"] }),
				makeServer({ name: "github", transport: "http", scope: "project", url: "https://api.github.com/mcp" }),
			],
			packages: [makePackage("npm:pi-demo")],
		});
		const { gets } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} initialTab="mcp" />);
		await screen.findByText("filesystem");

		const search = screen.getByRole("searchbox", { name: "搜索市场" }) as HTMLInputElement;
		expect(search.readOnly).toBe(false);
		expect(document.activeElement).not.toBe(search);
		fireEvent.keyDown(window, { key: "f", ctrlKey: true });
		expect(document.activeElement).toBe(search);

		fireEvent.change(search, { target: { value: "github" } });
		await waitFor(() => expect(screen.queryByText("filesystem")).toBeNull());
		expect(screen.getByText("github")).toBeTruthy();

		// 技能页有独立搜索框：切过去时清空顶部搜索并提示使用下方搜索
		fireEvent.click(screen.getByRole("tab", { name: "技能" }));
		await waitFor(() => expect(gets.some((url) => url.startsWith("/api/skills"))).toBe(true));
		await waitFor(() => expect(search.value).toBe(""));
		expect(search.readOnly).toBe(true);
		expect(search.getAttribute("placeholder")).toBe("请使用下方搜索框筛选");
		fireEvent.keyDown(window, { key: "f", ctrlKey: true });
		expect(document.activeElement).toBe(search);

		// 已安装页签由顶部搜索直接过滤
		fireEvent.click(screen.getByRole("tab", { name: "已安装" }));
		await screen.findByTestId("installed-overview");
		await waitFor(() => expect(search.readOnly).toBe(false));
		fireEvent.change(search, { target: { value: "github" } });
		await waitFor(() => expect(screen.getByTestId("installed-mcp-project-github")).toBeTruthy());
		expect(screen.queryByTestId("installed-mcp-user-filesystem")).toBeNull();
		expect(screen.getByText("没有匹配的条目")).toBeTruthy();
	});

	it("parses pasted MCP config, upserts the server and refreshes the list", async () => {
		const db = defaultDb({
			parseCandidates: [
				{
					name: "github",
					transport: "stdio",
					command: "npx",
					args: ["-y", "@modelcontextprotocol/server-github"],
					env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
					description: "GitHub tools",
				},
			],
		});
		const { posts } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} initialTab="mcp" />);
		await screen.findByTestId("mcp-empty");
		expect(screen.queryByTestId("mcp-catalog-section")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "添加" }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByRole("tab", { name: "MCP 服务器" }).getAttribute("aria-selected")).toBe("true");

		// 空输入点击解析给出内联错误，不发请求
		fireEvent.click(within(dialog).getByRole("button", { name: "解析配置" }));
		expect(within(dialog).getByRole("alert").textContent).toContain("请先粘贴配置内容");
		expect(posts).toHaveLength(0);

		const paste = within(dialog).getByLabelText("智能粘贴（可选）");
		const input = "{\"mcpServers\": {\"github\": {\"command\": \"npx\"}}}";
		fireEvent.change(paste, { target: { value: input } });
		fireEvent.click(within(dialog).getByRole("button", { name: "解析配置" }));
		await waitFor(() =>
			expect(posts).toContainEqual({ path: "/api/mcp", body: { action: "parse", input } }),
		);

		await waitFor(() =>
			expect((within(dialog).getByLabelText("名称") as HTMLInputElement).value).toBe("github"),
		);
		expect((within(dialog).getByLabelText("命令") as HTMLInputElement).value).toBe("npx");
		expect((within(dialog).getByLabelText("参数（每行一个）") as HTMLTextAreaElement).value).toBe(
			"-y\n@modelcontextprotocol/server-github",
		);
		expect((within(dialog).getByLabelText("变量名") as HTMLInputElement).value).toBe("GITHUB_TOKEN");
		expect((within(dialog).getByLabelText("值") as HTMLInputElement).value).toBe("${GITHUB_TOKEN}");

		fireEvent.click(within(dialog).getByRole("button", { name: "添加服务器" }));
		await waitFor(() =>
			expect(posts).toContainEqual({
				path: "/api/mcp",
				body: {
					action: "upsert",
					cwd: "/ws",
					server: {
						name: "github",
						scope: "user",
						transport: "stdio",
						description: "GitHub tools",
						command: "npx",
						args: ["-y", "@modelcontextprotocol/server-github"],
						env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
					},
				},
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		// reloadSeq 触发列表刷新，新服务器出现在卡片中
		await screen.findByTestId("mcp-card-user-github");
	});

	it("installs a Pi package with project scope from the add modal", async () => {
		const db = defaultDb();
		const { posts, gets } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} initialTab="plugins" />);
		await waitFor(() => expect(gets.some((url) => url.startsWith("/api/plugins"))).toBe(true));

		fireEvent.click(screen.getByRole("button", { name: "添加" }));
		const dialog = await screen.findByRole("dialog");
		fireEvent.click(within(dialog).getByRole("tab", { name: "安装 Pi 扩展包" }));

		const link = within(dialog).getByRole("link", { name: /pi\.dev\/packages/ });
		expect(link.getAttribute("href")).toBe("https://pi.dev/packages");
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noreferrer");

		fireEvent.change(within(dialog).getByLabelText("扩展包来源"), { target: { value: "npm:pi-demo" } });
		const scopeGroup = within(dialog).getByRole("group", { name: "作用域" });
		fireEvent.click(within(scopeGroup).getByRole("button", { name: "当前项目" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "安装扩展包" }));

		await waitFor(() =>
			expect(posts).toContainEqual({
				path: "/api/plugins",
				body: { action: "install", source: "npm:pi-demo", local: true, cwd: "/ws" },
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(screen.getByRole("tab", { name: "扩展" }).getAttribute("aria-selected")).toBe("true");
		await waitFor(() => expect(gets.filter((url) => url.startsWith("/api/plugins")).length).toBeGreaterThanOrEqual(2));
	});

	it("creates a skill with inline validation and refreshes the skills tab", async () => {
		const db = defaultDb();
		const { posts } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} initialTab="skills" />);
		await waitFor(() => expect(screen.getByRole("tab", { name: "技能" }).getAttribute("aria-selected")).toBe("true"));

		fireEvent.click(screen.getByRole("button", { name: "添加" }));
		const dialog = await screen.findByRole("dialog");
		fireEvent.click(within(dialog).getByRole("tab", { name: "新建技能" }));

		fireEvent.click(within(dialog).getByRole("button", { name: "创建技能" }));
		expect(within(dialog).getByRole("alert").textContent).toContain("请填写技能标识");

		fireEvent.change(within(dialog).getByLabelText("技能标识（slug）"), { target: { value: "release-notes" } });
		fireEvent.change(within(dialog).getByLabelText("描述"), { target: { value: "Write release notes" } });
		fireEvent.change(within(dialog).getByLabelText("SKILL.md 内容"), { target: { value: "# Release notes\nSteps" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "创建技能" }));

		await waitFor(() =>
			expect(posts).toContainEqual({
				path: "/api/skills",
				body: {
					action: "create",
					name: "release-notes",
					description: "Write release notes",
					content: "# Release notes\nSteps",
					scope: "user",
					cwd: "/ws",
				},
			}),
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await screen.findByText("release-notes");
	});

	it("creates a prompt template, reports name conflicts inline and refreshes the list", async () => {
		const db = defaultDb({ templates: [makeTemplate("review")] });
		const { posts } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} initialTab="prompts" />);
		await screen.findByText("review");

		fireEvent.click(screen.getByRole("button", { name: "添加" }));
		const dialog = await screen.findByRole("dialog");
		fireEvent.click(within(dialog).getByRole("tab", { name: "新建提示词模板" }));

		fireEvent.change(within(dialog).getByLabelText("模板名称"), { target: { value: "review" } });
		fireEvent.change(within(dialog).getByLabelText("模板内容"), { target: { value: "Review the diff" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "创建模板" }));

		await waitFor(() =>
			expect(within(dialog).getByRole("alert").textContent).toContain("同名模板已存在，请更换名称"),
		);
		expect(posts).toContainEqual({
			path: "/api/prompt-templates",
			body: {
				action: "create",
				cwd: "/ws",
				name: "review",
				scope: "user",
				content: "Review the diff",
				overwrite: false,
			},
		});

		fireEvent.change(within(dialog).getByLabelText("模板名称"), { target: { value: "deploy" } });
		fireEvent.click(within(dialog).getByRole("button", { name: "创建模板" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await screen.findByText("deploy");
	});

	it("renders installed overview stats, tolerates partial failures, refreshes and navigates", async () => {
		const db = defaultDb({
			mcpServers: [
				makeServer({ name: "filesystem", command: "npx" }),
				makeServer({ name: "github", transport: "http", scope: "project", enabled: false, effectiveEnabled: false }),
			],
			skills: [makeSkill("a"), makeSkill("b"), makeSkill("c", "project")],
			packages: [makePackage("npm:pi-demo"), makePackage("npm:pi-off", "project", true)],
			extensions: [{ name: "one", path: "/x/one.ts" }, { name: "two", path: "/x/two.ts" }],
			templates: [makeTemplate("review")],
			failEndpoint: "skills",
		});
		const { gets } = setupFetch(db);
		render(<MarketplaceWorkspaceView {...baseProps} initialTab="installed" />);
		await screen.findByTestId("installed-overview");

		const mcpStat = screen.getByTestId("installed-stat-mcp");
		await waitFor(() => expect(within(mcpStat).getByText("2")).toBeTruthy());
		expect(within(mcpStat).getByText("1 个已启用")).toBeTruthy();

		const skillsStat = screen.getByTestId("installed-stat-skills");
		expect(within(skillsStat).getByText("—")).toBeTruthy();
		expect(within(skillsStat).getByText("读取失败")).toBeTruthy();

		const pluginsStat = screen.getByTestId("installed-stat-plugins");
		expect(within(pluginsStat).getByText("2")).toBeTruthy();
		expect(within(pluginsStat).getByText("2 个扩展组件")).toBeTruthy();

		const promptsStat = screen.getByTestId("installed-stat-prompts");
		expect(within(promptsStat).getByText("1")).toBeTruthy();
		expect(within(promptsStat).getByText("1 个全局 · 0 个项目")).toBeTruthy();

		expect(screen.getByText("部分数据读取失败，可点击刷新重试。")).toBeTruthy();

		// 列表展示启停状态
		expect(within(screen.getByTestId("installed-mcp-user-filesystem")).getByText("已启用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-mcp-project-github")).getByText("已停用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-package-user-npm:pi-demo")).getByText("已启用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-package-project-npm:pi-off")).getByText("已停用")).toBeTruthy();

		// 顶部搜索直接过滤两个列表
		const search = screen.getByRole("searchbox", { name: "搜索市场" });
		fireEvent.change(search, { target: { value: "pi-off" } });
		await waitFor(() => expect(screen.getByTestId("installed-package-project-npm:pi-off")).toBeTruthy());
		expect(screen.queryByTestId("installed-package-user-npm:pi-demo")).toBeNull();
		expect(screen.queryByTestId("installed-mcp-user-filesystem")).toBeNull();
		expect(screen.getByText("没有匹配的条目")).toBeTruthy();
		fireEvent.change(search, { target: { value: "" } });

		// 修复失败的接口后点击刷新
		db.failEndpoint = undefined;
		const skillsGetsBefore = gets.filter((url) => url.startsWith("/api/skills")).length;
		fireEvent.click(screen.getByRole("button", { name: "刷新" }));
		await waitFor(() =>
			expect(gets.filter((url) => url.startsWith("/api/skills")).length).toBe(skillsGetsBefore + 1),
		);
		await waitFor(() => expect(within(skillsStat).getByText("3")).toBeTruthy());
		expect(screen.queryByText("部分数据读取失败，可点击刷新重试。")).toBeNull();

		// 点击统计卡一键跳到对应页签
		fireEvent.click(mcpStat);
		expect(screen.getByRole("tab", { name: "MCP 服务器" }).getAttribute("aria-selected")).toBe("true");
		await screen.findByTestId("mcp-servers-panel");
		await screen.findByText("filesystem");
	});

	it("shares the selected workspace and workspace options across tabs", async () => {
		const db = defaultDb();
		const { gets } = setupFetch(db);
		render(
			<MarketplaceWorkspaceView
				knownCwds={["/a", "/b"]}
				defaultCwd="/a"
				getWorkspaceName={(cwd) => cwd}
				initialTab="mcp"
			/>,
		);
		await screen.findByTestId("mcp-servers-panel");
		await waitFor(() => expect(gets).toContain("/api/mcp?cwd=%2Fa"));

		fireEvent.click(screen.getByRole("tab", { name: /当前项目/ }));
		fireEvent.click(screen.getByRole("button", { name: "当前工作区" }));
		fireEvent.click(await screen.findByRole("option", { name: "/b" }));
		await waitFor(() => expect(gets).toContain("/api/mcp?cwd=%2Fb"));

		fireEvent.click(screen.getByRole("tab", { name: "技能" }));
		await waitFor(() => expect(gets).toContain("/api/skills?cwd=%2Fb"));

		fireEvent.click(screen.getByRole("tab", { name: "扩展" }));
		await waitFor(() => expect(gets).toContain("/api/plugins?cwd=%2Fb"));
	});

	it("ships complete five-language marketplace dictionaries", () => {
		const zhKeys = Object.keys(MARKETPLACE_DICTS.zh).sort();
		for (const lang of ["zh", "en", "zh-Hant", "ja", "ru"] as const) {
			const dict = MARKETPLACE_DICTS[lang];
			expect(Object.keys(dict).sort()).toEqual(zhKeys);
			for (const key of zhKeys) {
				expect(dict[key as keyof typeof dict].trim().length).toBeGreaterThan(0);
			}
		}
		expect(MARKETPLACE_DICTS.en.mTabMcp).toBe("MCP servers");
		expect(MARKETPLACE_DICTS["zh-Hant"].mTabMcp).toBe("MCP 伺服器");
		expect(MARKETPLACE_DICTS.ja.mTabMcp).toBe("MCP サーバー");
		expect(MARKETPLACE_DICTS.ru.mTabMcp).toBe("MCP-серверы");
		expect(MARKETPLACE_DICTS.zh.mMcpSavedPlaceholder).toBe("已保存（留空保留）");
	});
});
