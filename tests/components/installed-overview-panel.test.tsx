// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { InstalledOverviewPanel } from "@/components/marketplace/InstalledOverviewPanel";
import type { McpListPayload, McpServerView } from "@/lib/contracts/marketplace-settings";

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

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

interface SkillFixture {
	name: string;
	description: string;
	filePath: string;
	scope: "user" | "project";
	origin: "top-level" | "package";
	sourceLabel: string;
	disabled: boolean;
}

function makeSkill(
	name: string,
	scope: "user" | "project" = "user",
	overrides: Partial<SkillFixture> = {},
): SkillFixture {
	const filePath =
		scope === "project" ? `/ws/.pi/skills/${name}/SKILL.md` : `/home/user/.agents/skills/${name}/SKILL.md`;
	return {
		name,
		description: `Description of ${name}`,
		filePath,
		scope,
		origin: "top-level",
		sourceLabel: scope === "project" ? ".pi/skills" : "~/.agents/skills",
		disabled: false,
		...overrides,
	};
}

interface TemplateFixture {
	name: string;
	description: string;
	filePath: string;
	scope: "user" | "project";
	origin: "top-level" | "package";
	sourceLabel: string;
	disabled: boolean;
	canToggle: boolean;
	canEdit?: boolean;
	canDelete: boolean;
}

function makeTemplate(
	name: string,
	scope: "user" | "project" = "user",
	overrides: Partial<TemplateFixture> = {},
): TemplateFixture {
	const filePath =
		scope === "project" ? `/ws/.pi/prompts/${name}.md` : `/home/user/.pi/prompts/${name}.md`;
	return {
		name,
		description: `Template ${name}`,
		filePath,
		scope,
		origin: "top-level",
		sourceLabel: scope === "project" ? ".pi/prompts" : "~/.pi/agent/prompts",
		disabled: false,
		canToggle: true,
		canEdit: true,
		canDelete: true,
		...overrides,
	};
}

interface PackageFixture {
	source: string;
	scope: "user" | "project";
	disabled: boolean;
	resources: { extensions: number; skills: number; prompts: number; themes: number };
}

function makePackage(source: string, scope: "user" | "project" = "user", disabled = false): PackageFixture {
	return {
		source,
		scope,
		disabled,
		resources: { extensions: 1, skills: 0, prompts: 0, themes: 0 },
	};
}

interface ExtensionFixture {
	name: string;
	path: string;
	disabled?: boolean;
	error?: string;
	scope?: "user" | "project" | "temporary";
	origin?: "builtin" | "top-level" | "package";
	sourceInfo?: {
		source: string;
		scope: "user" | "project" | "temporary";
		origin: "package" | "top-level";
	};
}

function makeExtension(name: string, path: string, overrides: Partial<ExtensionFixture> = {}): ExtensionFixture {
	return { name, path, disabled: false, ...overrides };
}

type EndpointKey = "mcp" | "skills" | "plugins" | "prompt-templates";

interface PanelDb {
	servers: McpServerView[];
	skills: SkillFixture[];
	packages: PackageFixture[];
	extensions: ExtensionFixture[];
	templates: TemplateFixture[];
	fail?: Set<EndpointKey>;
	failPost?: Set<EndpointKey>;
	skillContent?: string;
	templateContent?: string;
}

function cwdOf(url: string): string {
	try {
		return new URL(url, "http://localhost").searchParams.get("cwd") ?? "";
	} catch {
		return "";
	}
}

function endpointKeyOf(path: string): EndpointKey {
	return path.replace(/^\/api\//, "") as EndpointKey;
}

function setupPanelFetch(db: PanelDb) {
	const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
	const gets: string[] = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const path = url.split("?")[0];
		const method = (init?.method ?? "GET").toUpperCase();
		if (method === "POST") {
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			posts.push({ path, body });
			if (db.failPost?.has(endpointKeyOf(path))) return failure({ error: "action failed" }, 500);
			if (path === "/api/mcp" && body.action === "toggle") {
				const index = db.servers.findIndex((item) => item.name === body.name && item.scope === body.scope);
				if (index >= 0) {
					const current = db.servers[index];
					const nextEnabled = body.enabled === true;
					db.servers[index] = body.projectOverride === true
						? { ...current, projectOverrideEnabled: nextEnabled, effectiveEnabled: nextEnabled }
						: { ...current, enabled: nextEnabled, effectiveEnabled: nextEnabled };
				}
				return ok({ applied: true });
			}
			if (path === "/api/skills") {
				if (body.action === "toggle") {
					const skill = db.skills.find((item) => item.filePath === body.filePath);
					if (skill) skill.disabled = body.disabled === true;
					return ok({});
				}
				if (body.action === "read") return ok({ content: db.skillContent ?? "# Skill body" });
			}
			if (path === "/api/plugins" && body.action === "toggle") {
				if (body.kind === "package") {
					const pkg = db.packages.find((item) => item.source === body.source && item.scope === body.scope);
					if (pkg) pkg.disabled = body.disabled === true;
					return ok({});
				}
				if (body.kind === "extension") {
					const extension = db.extensions.find((item) => item.path === body.path);
					if (extension) extension.disabled = body.disabled === true;
					return ok({});
				}
			}
			if (path === "/api/prompt-templates") {
				if (body.action === "toggle") {
					const template = db.templates.find((item) => item.filePath === body.filePath);
					if (template) template.disabled = body.disabled === true;
					return ok({});
				}
				if (body.action === "read") return ok({ content: db.templateContent ?? "# Template body" });
			}
			return failure({ error: "unknown action" }, 400);
		}
		gets.push(url);
		if (db.fail?.has(endpointKeyOf(path))) return failure({ error: `${path} failed` }, 500);
		if (path === "/api/mcp") {
			const payload: McpListPayload = {
				servers: db.servers,
				builtinMcpEnabled: true,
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

function expectPill(id: string, label: string, count: string) {
	const pill = screen.getByTestId(`installed-filter-${id}`);
	expect(within(pill).getByText(label)).toBeTruthy();
	expect(within(pill).getByText(count)).toBeTruthy();
}

describe("InstalledOverviewPanel", () => {
	it("loads all four endpoints in parallel, renders the compact summary, filter pills and grouped rows", async () => {
		const db: PanelDb = {
			servers: [
				makeServer({ name: "filesystem", command: "npx", args: ["-y", "fs-server"] }),
				makeServer({
					name: "github",
					transport: "http",
					scope: "project",
					enabled: false,
					effectiveEnabled: false,
					url: "https://api.github.com/mcp",
				}),
			],
			skills: [makeSkill("review"), makeSkill("deploy", "project", { disabled: true })],
			packages: [makePackage("npm:pi-demo"), makePackage("npm:pi-off", "project", true)],
			extensions: [
				makeExtension("codemode", "builtin:codemode"),
				makeExtension("magpie", "/ws/.pi/extensions/magpie.ts"),
				makeExtension("pkg-owned", "/home/user/.pi/agent/npm/node_modules/pi-demo/ext.ts", {
					sourceInfo: { source: "npm:pi-demo", scope: "user", origin: "package" },
				}),
				makeExtension("pkg-owned-explicit", "/x/explicit.ts", { scope: "user", origin: "package" }),
			],
			templates: [makeTemplate("review"), makeTemplate("draft", "project", { disabled: true })],
		};
		const { gets } = setupPanelFetch(db);
		const { rerender } = render(<InstalledOverviewPanel cwd="/ws" />);

		await screen.findByTestId("installed-mcp-user-filesystem");
		expect(gets).toEqual(
			expect.arrayContaining([
				"/api/mcp?cwd=%2Fws",
				"/api/skills?cwd=%2Fws",
				"/api/plugins?cwd=%2Fws",
				"/api/prompt-templates?cwd=%2Fws",
			]),
		);
		expect(gets).toHaveLength(4);

		// MCP 2 (1 enabled) + skills 2 (1) + extensions 2 packages + 2 standalone = 4 (3) + prompts 2 (1) = 10 / 6
		expect(screen.getByTestId("installed-summary").textContent).toBe("共 10 项 · 6 项已启用");
		expectPill("all", "全部", "10");
		expectPill("mcp", "MCP 服务器", "2");
		expectPill("skills", "技能", "2");
		expectPill("plugins", "扩展", "4");
		expectPill("prompts", "提示词模板", "2");

		const sectionIds = Array.from(
			screen.getByTestId("installed-overview").querySelectorAll('[data-testid^="installed-section-"]'),
		).map((element) => element.getAttribute("data-testid"));
		expect(sectionIds).toEqual([
			"installed-section-mcp",
			"installed-section-skills",
			"installed-section-plugins",
			"installed-section-prompts",
		]);

		expect(screen.getByTestId("installed-mcp-user-filesystem")).toBeTruthy();
		expect(screen.getByTestId("installed-mcp-project-github")).toBeTruthy();
		expect(screen.getByTestId("installed-skill-user-review")).toBeTruthy();
		expect(screen.getByTestId("installed-skill-project-deploy")).toBeTruthy();
		expect(screen.getByTestId("installed-package-user-npm:pi-demo")).toBeTruthy();
		expect(screen.getByTestId("installed-package-project-npm:pi-off")).toBeTruthy();
		expect(screen.getByTestId("installed-extension-user-codemode")).toBeTruthy();
		expect(screen.getByTestId("installed-extension-user-magpie")).toBeTruthy();
		expect(screen.queryByTestId("installed-extension-user-pkg-owned")).toBeNull();
		expect(screen.queryByTestId("installed-extension-user-pkg-owned-explicit")).toBeNull();
		expect(screen.queryByText("pkg-owned")).toBeNull();
		expect(screen.getByTestId("installed-template-user-review")).toBeTruthy();
		expect(screen.getByTestId("installed-template-project-draft")).toBeTruthy();

		// 状态与来源徽章
		expect(within(screen.getByTestId("installed-mcp-user-filesystem")).getByText("已启用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-mcp-project-github")).getByText("已停用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-package-user-npm:pi-demo")).getByText("已启用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-package-user-npm:pi-demo")).getByText("pi-demo")).toBeTruthy();
		expect(within(screen.getByTestId("installed-package-user-npm:pi-demo")).getByText("扩展包")).toBeTruthy();
		expect(within(screen.getByTestId("installed-package-project-npm:pi-off")).getByText("已停用")).toBeTruthy();
		expect(within(screen.getByTestId("installed-extension-user-codemode")).getByText("内置")).toBeTruthy();
		expect(within(screen.getByTestId("installed-extension-user-magpie")).getByText("本地")).toBeTruthy();

		// 未提供回调时不显示「查看」按钮
		expect(screen.queryByRole("button", { name: "查看" })).toBeNull();

		// reloadSeq 触发重新加载
		const getsBefore = gets.length;
		rerender(<InstalledOverviewPanel cwd="/ws" reloadSeq={1} />);
		await waitFor(() => expect(gets.length).toBe(getsBefore + 4));
	});

	it("infers extension placement when scope/origin are omitted and never double-counts package-owned extensions", async () => {
		const db: PanelDb = {
			servers: [],
			skills: [],
			packages: [makePackage("npm:pkg-one")],
			extensions: [
				makeExtension("builtin-one", "builtin:foo"),
				makeExtension("local-one", "/ws/local-one.ts"),
				makeExtension("pkg-inferred", "/x/pkg-inferred.ts", {
					sourceInfo: { source: "npm:pkg-one", scope: "project", origin: "package" },
				}),
				makeExtension("pkg-explicit", "/x/pkg-explicit.ts", { scope: "project", origin: "package" }),
				makeExtension("project-local", "/ws/project-local.ts", { scope: "project", origin: "top-level" }),
			],
			templates: [],
		};
		setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);

		await screen.findByTestId("installed-extension-user-builtin-one");
		// 1 package + 3 standalone（内置 + 2 个本地扩展），包内置扩展不进独立计数
		expectPill("plugins", "扩展", "4");
		expect(screen.getByTestId("installed-summary").textContent).toBe("共 4 项 · 4 项已启用");
		expect(screen.getByTestId("installed-extension-user-builtin-one")).toBeTruthy();
		expect(screen.getByTestId("installed-extension-user-local-one")).toBeTruthy();
		expect(screen.getByTestId("installed-extension-project-project-local")).toBeTruthy();
		expect(screen.queryByTestId("installed-extension-project-pkg-inferred")).toBeNull();
		expect(screen.queryByTestId("installed-extension-project-pkg-explicit")).toBeNull();
		expect(within(screen.getByTestId("installed-extension-user-builtin-one")).getByText("内置")).toBeTruthy();
		expect(within(screen.getByTestId("installed-extension-user-builtin-one")).getByText("全局")).toBeTruthy();
		expect(within(screen.getByTestId("installed-extension-project-project-local")).getByText("本地")).toBeTruthy();
		expect(within(screen.getByTestId("installed-extension-project-project-local")).getByText("项目")).toBeTruthy();

		// 其余空分类单行折叠
		expect(screen.getByTestId("installed-section-mcp").getAttribute("data-state")).toBe("empty");
		expect(within(screen.getByTestId("installed-section-mcp")).getByText("暂无 MCP 服务器")).toBeTruthy();
		expect(screen.getByTestId("installed-section-skills").getAttribute("data-state")).toBe("empty");
		expect(screen.getByTestId("installed-section-prompts").getAttribute("data-state")).toBe("empty");
	});

	it("filters by category pills, status segment and search query in place", async () => {
		const db: PanelDb = {
			servers: [
				makeServer({ name: "filesystem", command: "npx" }),
				makeServer({
					name: "github",
					transport: "http",
					scope: "project",
					enabled: false,
					effectiveEnabled: false,
				}),
			],
			skills: [
				makeSkill("git-helper", "user", { description: "Git workflow helper" }),
				makeSkill("old-skill", "user", { disabled: true }),
			],
			packages: [makePackage("npm:pi-demo")],
			extensions: [makeExtension("magpie", "/ws/magpie.ts")],
			templates: [makeTemplate("review"), makeTemplate("draft", "user", { disabled: true })],
		};
		setupPanelFetch(db);
		const { rerender } = render(<InstalledOverviewPanel cwd="/ws" />);
		await screen.findByTestId("installed-mcp-user-filesystem");

		// 分类筛选胶囊
		fireEvent.click(screen.getByTestId("installed-filter-skills"));
		expect(screen.getByTestId("installed-filter-skills").getAttribute("aria-selected")).toBe("true");
		expect(screen.getByTestId("installed-section-skills")).toBeTruthy();
		expect(screen.queryByTestId("installed-section-mcp")).toBeNull();
		expect(screen.queryByTestId("installed-section-plugins")).toBeNull();
		expect(screen.queryByTestId("installed-section-prompts")).toBeNull();
		fireEvent.click(screen.getByTestId("installed-filter-plugins"));
		expect(screen.getByTestId("installed-section-plugins")).toBeTruthy();
		expect(screen.queryByTestId("installed-section-skills")).toBeNull();
		fireEvent.click(screen.getByTestId("installed-filter-all"));
		expect(screen.getByTestId("installed-section-mcp")).toBeTruthy();
		expect(screen.getByTestId("installed-section-prompts")).toBeTruthy();

		// 状态筛选：仅已停用
		fireEvent.click(screen.getByTestId("installed-status-disabled"));
		expect(screen.getByTestId("installed-status-disabled").getAttribute("aria-pressed")).toBe("true");
		expect(screen.queryByTestId("installed-mcp-user-filesystem")).toBeNull();
		expect(screen.getByTestId("installed-mcp-project-github")).toBeTruthy();
		expect(screen.queryByTestId("installed-package-user-npm:pi-demo")).toBeNull();
		expect(screen.getByTestId("installed-skill-user-old-skill")).toBeTruthy();
		expect(screen.queryByTestId("installed-skill-user-git-helper")).toBeNull();
		expect(screen.getByTestId("installed-template-user-draft")).toBeTruthy();
		expect(screen.queryByTestId("installed-template-user-review")).toBeNull();
		expect(screen.getByTestId("installed-count-mcp").textContent).toBe("1");
		expect(screen.getByTestId("installed-count-skills").textContent).toBe("1");

		// 状态筛选：仅已启用
		fireEvent.click(screen.getByTestId("installed-status-enabled"));
		expect(screen.getByTestId("installed-mcp-user-filesystem")).toBeTruthy();
		expect(screen.queryByTestId("installed-mcp-project-github")).toBeNull();
		expect(screen.getByTestId("installed-skill-user-git-helper")).toBeTruthy();
		expect(screen.queryByTestId("installed-skill-user-old-skill")).toBeNull();
		expect(screen.getByTestId("installed-package-user-npm:pi-demo")).toBeTruthy();
		expect(screen.getByTestId("installed-template-user-review")).toBeTruthy();
		fireEvent.click(screen.getByTestId("installed-status-all"));
		expect(screen.getByTestId("installed-mcp-project-github")).toBeTruthy();
		expect(screen.getByTestId("installed-skill-user-old-skill")).toBeTruthy();

		// 顶部搜索跨分类过滤
		rerender(<InstalledOverviewPanel cwd="/ws" query="github" />);
		expect(screen.getByTestId("installed-mcp-project-github")).toBeTruthy();
		expect(screen.queryByTestId("installed-mcp-user-filesystem")).toBeNull();
		expect(within(screen.getByTestId("installed-section-skills")).getByText("没有匹配的条目")).toBeTruthy();
		expect(within(screen.getByTestId("installed-section-plugins")).getByText("没有匹配的条目")).toBeTruthy();
		expect(within(screen.getByTestId("installed-section-prompts")).getByText("没有匹配的条目")).toBeTruthy();

		rerender(<InstalledOverviewPanel cwd="/ws" query="workflow" />);
		expect(screen.getByTestId("installed-skill-user-git-helper")).toBeTruthy();
		expect(screen.queryByTestId("installed-skill-user-old-skill")).toBeNull();
		rerender(<InstalledOverviewPanel cwd="/ws" query="magpie.ts" />);
		expect(screen.getByTestId("installed-extension-user-magpie")).toBeTruthy();
		expect(screen.queryByTestId("installed-skill-user-git-helper")).toBeNull();
	});

	it("shows global empty states for an empty workspace and for empty search results", async () => {
		const db: PanelDb = { servers: [], skills: [], packages: [], extensions: [], templates: [] };
		setupPanelFetch(db);
		const { rerender } = render(<InstalledOverviewPanel cwd="/ws" />);

		await screen.findByTestId("installed-empty-state");
		expect(screen.getByTestId("installed-empty-state").textContent).toBe("当前工作区还没有已安装的资源");
		expect(screen.getByTestId("installed-summary").textContent).toBe("共 0 项 · 0 项已启用");
		expect(screen.queryByTestId("installed-section-mcp")).toBeNull();
		expectPill("all", "全部", "0");
		expectPill("mcp", "MCP 服务器", "0");
		expectPill("plugins", "扩展", "0");

		rerender(<InstalledOverviewPanel cwd="/ws" query="nothing" />);
		expect(screen.getByTestId("installed-empty-state").textContent).toBe("没有符合当前筛选条件的已安装资源");
	});

	it("shows the filtered empty state when no loaded item matches the status filter", async () => {
		const db: PanelDb = {
			servers: [makeServer({ name: "filesystem" })],
			skills: [],
			packages: [],
			extensions: [],
			templates: [],
		};
		setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);
		await screen.findByTestId("installed-mcp-user-filesystem");

		fireEvent.click(screen.getByTestId("installed-status-disabled"));
		expect(screen.getByTestId("installed-empty-state").textContent).toBe("没有符合当前筛选条件的已安装资源");
		expect(screen.queryByTestId("installed-section-mcp")).toBeNull();

		fireEvent.click(screen.getByTestId("installed-status-all"));
		expect(screen.getByTestId("installed-section-mcp")).toBeTruthy();
	});

	it("collapses empty categories into a single line and keeps single-category empty hints", async () => {
		const db: PanelDb = {
			servers: [makeServer({ name: "filesystem" })],
			skills: [],
			packages: [],
			extensions: [],
			templates: [makeTemplate("review")],
		};
		setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);
		await screen.findByTestId("installed-mcp-user-filesystem");

		expect(screen.getByTestId("installed-section-mcp").getAttribute("data-state")).toBe("ready");
		const skillsSection = screen.getByTestId("installed-section-skills");
		expect(skillsSection.getAttribute("data-state")).toBe("empty");
		expect(within(skillsSection).getByText("暂无技能")).toBeTruthy();
		expect(within(skillsSection).queryByRole("switch")).toBeNull();
		expect(screen.getByTestId("installed-count-skills").textContent).toBe("0");
		const pluginsSection = screen.getByTestId("installed-section-plugins");
		expect(pluginsSection.getAttribute("data-state")).toBe("empty");
		expect(within(pluginsSection).getByText("暂无扩展或扩展包")).toBeTruthy();
		expect(within(pluginsSection).queryAllByRole("switch")).toHaveLength(0);
		expect(screen.getByTestId("installed-section-prompts").getAttribute("data-state")).toBe("ready");

		// 单分类视图下空分类仍显示分类空提示而非全局空状态
		fireEvent.click(screen.getByTestId("installed-filter-skills"));
		expect(screen.getByTestId("installed-section-skills").getAttribute("data-state")).toBe("empty");
		expect(within(screen.getByTestId("installed-section-skills")).getByText("暂无技能")).toBeTruthy();
		expect(screen.queryByTestId("installed-empty-state")).toBeNull();
		expect(screen.queryByTestId("installed-section-mcp")).toBeNull();
	});

	it("shows the partial failure banner, unavailable counts, and recovers on refresh", async () => {
		const db: PanelDb = {
			servers: [
				makeServer({ name: "filesystem", command: "npx" }),
				makeServer({
					name: "github",
					transport: "http",
					scope: "project",
					enabled: false,
					effectiveEnabled: false,
				}),
			],
			skills: [makeSkill("a"), makeSkill("b"), makeSkill("c", "project")],
			packages: [makePackage("npm:pi-demo"), makePackage("npm:pi-off", "project", true)],
			extensions: [makeExtension("one", "/x/one.ts"), makeExtension("two", "/x/two.ts")],
			templates: [makeTemplate("review")],
			fail: new Set(["skills"]),
		};
		const { gets } = setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);
		await screen.findByTestId("installed-mcp-user-filesystem");

		const partial = screen.getByTestId("installed-partial-error");
		expect(partial.getAttribute("role")).toBe("status");
		expect(partial.textContent).toContain("部分数据读取失败，可点击刷新重试。");
		expect(screen.queryByTestId("installed-all-error")).toBeNull();
		expect(within(screen.getByTestId("installed-filter-skills")).getByText("—")).toBeTruthy();
		expect(screen.getByTestId("installed-section-skills").getAttribute("data-state")).toBe("failed");
		expect(within(screen.getByTestId("installed-section-skills")).getByText("读取失败")).toBeTruthy();
		expect(screen.getByTestId("installed-count-skills").textContent).toBe("—");
		// MCP 2 (1) + extensions 4 (3) + prompts 1 (1) = 7 / 5（技能失败不计入）
		expect(screen.getByTestId("installed-summary").textContent).toBe("共 7 项 · 5 项已启用");
		expectPill("plugins", "扩展", "4");

		// 修复失败接口后点击刷新恢复
		db.fail = undefined;
		const getsBefore = gets.length;
		fireEvent.click(screen.getByRole("button", { name: "刷新" }));
		await waitFor(() => expect(gets.length).toBe(getsBefore + 4));
		await screen.findByTestId("installed-skill-user-a");
		expect(screen.queryByTestId("installed-partial-error")).toBeNull();
		expectPill("skills", "技能", "3");
		expect(screen.getByTestId("installed-summary").textContent).toBe("共 10 项 · 8 项已启用");
	});

	it("shows the full load error banner and marks every category unavailable when all endpoints fail", async () => {
		const db: PanelDb = {
			servers: [],
			skills: [],
			packages: [],
			extensions: [],
			templates: [],
			fail: new Set(["mcp", "skills", "plugins", "prompt-templates"]),
		};
		setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);

		const alert = await screen.findByTestId("installed-all-error");
		expect(alert.getAttribute("role")).toBe("alert");
		expect(alert.textContent).toContain("读取已安装资源失败。");
		expect(screen.queryByTestId("installed-partial-error")).toBeNull();
		expect(screen.queryByTestId("installed-empty-state")).toBeNull();
		for (const id of ["mcp", "skills", "plugins", "prompts"]) {
			expect(screen.getByTestId(`installed-section-${id}`).getAttribute("data-state")).toBe("failed");
			expect(screen.getByTestId(`installed-count-${id}`).textContent).toBe("—");
			expect(within(screen.getByTestId(`installed-filter-${id}`)).getByText("—")).toBeTruthy();
			expect(screen.getByTestId(`installed-section-${id}`).textContent).toContain("读取失败");
		}
	});

	it("toggles each resource category inline with the exact API payload and refreshes the row", async () => {
		const db: PanelDb = {
			servers: [
				makeServer({ name: "filesystem", command: "npx" }),
				makeServer({ name: "overridden", projectOverrideEnabled: true }),
			],
			skills: [makeSkill("review")],
			packages: [makePackage("npm:pi-demo")],
			extensions: [
				makeExtension("codemode", "builtin:codemode"),
				makeExtension("magpie", "/ws/magpie.ts", { disabled: true }),
			],
			templates: [makeTemplate("review"), makeTemplate("draft", "user", { disabled: true })],
		};
		const { posts } = setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);
		await screen.findByTestId("installed-mcp-user-filesystem");

		const clickSwitch = async (
			rowTestId: string,
			expectedPost: { path: string; body: Record<string, unknown> },
			expectedChecked: boolean,
		) => {
			fireEvent.click(within(screen.getByTestId(rowTestId)).getByRole("switch"));
			await waitFor(() => expect(posts).toContainEqual(expectedPost));
			await waitFor(() => {
				const toggle = within(screen.getByTestId(rowTestId)).getByRole("switch");
				expect(toggle.getAttribute("aria-checked")).toBe(String(expectedChecked));
				expect((toggle as HTMLButtonElement).disabled).toBe(false);
			});
		};

		await clickSwitch(
			"installed-mcp-user-filesystem",
			{ path: "/api/mcp", body: { action: "toggle", name: "filesystem", scope: "user", enabled: false, cwd: "/ws" } },
			false,
		);
		expect(within(screen.getByTestId("installed-mcp-user-filesystem")).getByText("已停用")).toBeTruthy();

		await clickSwitch(
			"installed-mcp-user-overridden",
			{
				path: "/api/mcp",
				body: { action: "toggle", name: "overridden", scope: "user", enabled: false, projectOverride: true, cwd: "/ws" },
			},
			false,
		);

		await clickSwitch(
			"installed-skill-user-review",
			{
				path: "/api/skills",
				body: { action: "toggle", filePath: "/home/user/.agents/skills/review/SKILL.md", disabled: true, cwd: "/ws" },
			},
			false,
		);

		await clickSwitch(
			"installed-package-user-npm:pi-demo",
			{
				path: "/api/plugins",
				body: { action: "toggle", kind: "package", source: "npm:pi-demo", scope: "user", disabled: true, cwd: "/ws" },
			},
			false,
		);

		await clickSwitch(
			"installed-extension-user-codemode",
			{
				path: "/api/plugins",
				body: { action: "toggle", kind: "extension", path: "builtin:codemode", disabled: true, cwd: "/ws" },
			},
			false,
		);

		await clickSwitch(
			"installed-extension-user-magpie",
			{
				path: "/api/plugins",
				body: { action: "toggle", kind: "extension", path: "/ws/magpie.ts", disabled: false, cwd: "/ws" },
			},
			true,
		);

		await clickSwitch(
			"installed-template-user-draft",
			{
				path: "/api/prompt-templates",
				body: { action: "toggle", filePath: "/home/user/.pi/prompts/draft.md", disabled: false, cwd: "/ws" },
			},
			true,
		);
	});

	it("shows a dismissible action error banner when a toggle fails", async () => {
		const db: PanelDb = {
			servers: [makeServer({ name: "filesystem", command: "npx" })],
			skills: [],
			packages: [],
			extensions: [],
			templates: [],
			failPost: new Set(["mcp"]),
		};
		const { posts } = setupPanelFetch(db);
		render(<InstalledOverviewPanel cwd="/ws" />);
		await screen.findByTestId("installed-mcp-user-filesystem");

		fireEvent.click(within(screen.getByTestId("installed-mcp-user-filesystem")).getByRole("switch"));
		await waitFor(() => expect(posts).toHaveLength(1));
		const alert = await screen.findByTestId("installed-action-error");
		expect(alert.getAttribute("role")).toBe("alert");
		expect(alert.textContent).toContain("切换状态失败，请稍后重试。");
		expect(
			within(screen.getByTestId("installed-mcp-user-filesystem")).getByRole("switch").getAttribute("aria-checked"),
		).toBe("true");
		expect(screen.queryByTestId("installed-partial-error")).toBeNull();

		fireEvent.click(within(alert).getByRole("button", { name: "关闭" }));
		expect(screen.queryByTestId("installed-action-error")).toBeNull();
	});

	it("opens skill and prompt template files and navigates from inline manage actions", async () => {
		const db: PanelDb = {
			servers: [makeServer({ name: "filesystem" })],
			skills: [makeSkill("review")],
			packages: [makePackage("npm:pi-demo")],
			extensions: [makeExtension("magpie", "/ws/magpie.ts")],
			templates: [
				makeTemplate("review", "user", { canEdit: true, canDelete: true }),
				makeTemplate("locked", "user", { canEdit: false, canDelete: true }),
			],
			skillContent: "# Skill body",
			templateContent: "# Template body",
		};
		const { posts } = setupPanelFetch(db);
		const onNavigate = vi.fn();
		const onOpenSkillFile = vi.fn();
		const onOpenTemplateFile = vi.fn();
		render(
			<InstalledOverviewPanel
				cwd="/ws"
				onNavigate={onNavigate}
				onOpenSkillFile={onOpenSkillFile}
				onOpenTemplateFile={onOpenTemplateFile}
			/>,
		);
		await screen.findByTestId("installed-skill-user-review");

		const clickView = async (rowTestId: string) => {
			const viewButton = () => within(screen.getByTestId(rowTestId)).getByRole("button", { name: "查看" });
			fireEvent.click(viewButton());
			await waitFor(() => expect((viewButton() as HTMLButtonElement).disabled).toBe(false));
		};

		await clickView("installed-skill-user-review");
		expect(posts).toContainEqual({
			path: "/api/skills",
			body: { action: "read", filePath: "/home/user/.agents/skills/review/SKILL.md", cwd: "/ws" },
		});
		expect(onOpenSkillFile).toHaveBeenCalledWith("/home/user/.agents/skills/review/SKILL.md", "# Skill body");

		await clickView("installed-template-user-review");
		expect(posts).toContainEqual({
			path: "/api/prompt-templates",
			body: { action: "read", filePath: "/home/user/.pi/prompts/review.md", cwd: "/ws" },
		});
		expect(onOpenTemplateFile).toHaveBeenCalledWith(
			"/home/user/.pi/prompts/review.md",
			"# Template body",
			"/ws",
			true,
		);

		await clickView("installed-template-user-locked");
		expect(onOpenTemplateFile).toHaveBeenLastCalledWith(
			"/home/user/.pi/prompts/locked.md",
			"# Template body",
			"/ws",
			false,
		);

		const clickManage = (rowTestId: string, tab: string) => {
			fireEvent.click(within(screen.getByTestId(rowTestId)).getByRole("button", { name: "管理" }));
			expect(onNavigate).toHaveBeenLastCalledWith(tab);
		};
		clickManage("installed-mcp-user-filesystem", "mcp");
		clickManage("installed-skill-user-review", "skills");
		clickManage("installed-package-user-npm:pi-demo", "plugins");
		clickManage("installed-extension-user-magpie", "plugins");
		clickManage("installed-template-user-review", "prompts");

		fireEvent.click(within(screen.getByTestId("installed-section-skills")).getByRole("button", { name: /管理全部/ }));
		expect(onNavigate).toHaveBeenLastCalledWith("skills");
		fireEvent.click(within(screen.getByTestId("installed-section-plugins")).getByRole("button", { name: /管理全部/ }));
		expect(onNavigate).toHaveBeenLastCalledWith("plugins");
	});

	it("renders the workspace selector and forwards cwd changes", async () => {
		const db: PanelDb = { servers: [], skills: [], packages: [], extensions: [], templates: [] };
		setupPanelFetch(db);
		const onCwdChange = vi.fn();
		render(
			<InstalledOverviewPanel
				cwd="/ws"
				workspaceOptions={[
					{ value: "/ws", label: "PiWeb" },
					{ value: "/other", label: "Other" },
				]}
				onCwdChange={onCwdChange}
			/>,
		);
		await screen.findByTestId("installed-empty-state");

		fireEvent.click(screen.getByRole("button", { name: "当前工作区" }));
		fireEvent.click(await screen.findByRole("option", { name: "Other" }));
		expect(onCwdChange).toHaveBeenCalledWith("/other");
	});

	it("ignores stale load responses when cwd changes mid-flight", async () => {
		const deferred: Array<() => void> = [];
		const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const path = url.split("?")[0];
			const cwd = cwdOf(url);
			if ((init?.method ?? "GET").toUpperCase() !== "GET") return Promise.resolve(ok({}));
			const server = makeServer({ name: cwd === "/a" ? "from-a" : "from-b" });
			const data =
				path === "/api/mcp"
					? { servers: [server], builtinMcpEnabled: true, globalConfigPath: "/g", cwd }
					: path === "/api/skills"
						? { skills: [] }
						: path === "/api/plugins"
							? { packages: [], extensions: [] }
							: { templates: [], projectTrusted: true };
			const response = ok(data);
			if (cwd === "/a") {
				return new Promise<Response>((resolve) => {
					deferred.push(() => resolve(response));
				});
			}
			return Promise.resolve(response);
		});
		vi.stubGlobal("fetch", fetchMock);

		const { rerender } = render(<InstalledOverviewPanel cwd="/a" />);
		await waitFor(() => expect(deferred).toHaveLength(4));

		rerender(<InstalledOverviewPanel cwd="/b" />);
		await screen.findByTestId("installed-mcp-user-from-b");

		// 旧工作区的响应晚到也不能覆盖新工作区数据
		deferred.forEach((resolve) => resolve());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(screen.getByTestId("installed-mcp-user-from-b")).toBeTruthy();
		expect(screen.queryByTestId("installed-mcp-user-from-a")).toBeNull();
	});

	it("跟随父级 marketplace 容器宽度折叠：窄分栏与手机端一致，不再横向溢出", async () => {
		const css = read("src/components/marketplace/InstalledOverviewPanel.module.css");
		// 父级 .content 已经声明 container: marketplace / inline-size，这里只消费它。
		expect(css).toContain("@container marketplace (max-width: 720px)");
		expect(css).toContain("@container marketplace (max-width: 420px)");
		// 两档折叠规则与视口媒体查询保持一致（筛选条收紧、工作区标签隐藏、行按钮收窄）。
		const container720 = css.slice(css.indexOf("@container marketplace (max-width: 720px)"));
		expect(container720).toContain(".filterBar");
		expect(container720).toContain(".row");
		const container420 = css.slice(css.indexOf("@container marketplace (max-width: 420px)"));
		expect(container420).toContain(".workspaceLabel");
		expect(container420).toContain(".rowBtn");
	});
});

