import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { recycleGeneratedFixture } from "../fixtures/system-trash";
import { JsoncSettingsStorage } from "@/lib/jsonc-settings-storage";
import { npmTransactionPath } from "@/lib/npm-install-transaction";
import { securePackageManager } from "@/lib/package-manager-safe";

const state = vi.hoisted(() => ({
	agentDir: "", cwd: "", manager: undefined as DefaultPackageManager | undefined, settings: undefined as SettingsManager | undefined,
	loaders: vi.fn(async () => []), sessions: vi.fn(async (_cwd?: string) => 0), ready: vi.fn(async () => {}),
	refreshSettings: vi.fn(async (_cwd: string) => false),
}));
vi.mock("@/lib/pi", () => ({
	getAgentDir: () => state.agentDir, reloadAllLoaders: state.loaders, resolveProjectTrust: () => ({ trusted: true }),
	getSettingsManager: () => state.settings, getPackageManager: () => state.manager, resourceLoaderReady: state.ready,
	refreshSettingsManagerIfStale: state.refreshSettings,
	getResourceLoader: () => ({ getExtensions: () => ({ extensions: [], errors: [] }) }),
}));
vi.mock("@/lib/agent-manager", () => ({ reloadSessionsForCwd: state.sessions }));
vi.mock("@/lib/app-root", () => ({ get APP_ROOT() { return state.cwd; } }));

import { GET, POST, dynamic } from "@/app/api/mcp/route";
import { POST as plugins } from "@/app/api/plugins/route";
import { POST as skills } from "@/app/api/skills/route";

const url = "http://localhost/api/mcp";
let root: string;
const get = (cwd = state.cwd) => GET(new Request(`${url}?cwd=${encodeURIComponent(cwd)}`));
const request = (body: unknown, endpoint = "mcp") => new Request(`http://localhost/api/${endpoint}`, {
	method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const post = (body: unknown) => POST(request(body));
const read = async (file: string) => JSON.parse(await fs.readFile(file, "utf8"));

beforeAll(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-mcp-api-")));
});
beforeEach(async () => {
	vi.clearAllMocks();
	vi.stubEnv("PIWEB_FS_STRICT_WORKSPACES", "0");
	const base = await fs.mkdtemp(path.join(root, "case-"));
	state.agentDir = path.join(base, "agent");
	state.cwd = path.join(base, "workspace");
	await fs.mkdir(state.agentDir);
	await fs.mkdir(state.cwd);
	state.settings = SettingsManager.fromStorage(new JsoncSettingsStorage(state.cwd, state.agentDir), { projectTrusted: true });
	state.manager = securePackageManager(new DefaultPackageManager({ cwd: state.cwd, agentDir: state.agentDir, settingsManager: state.settings }));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});
afterAll(async () => { await recycleGeneratedFixture(root); });

describe("/api/mcp", () => {
	it("parses the marketplace input without saving it or resolving a server variable", async () => {
		vi.stubEnv("MCP_ROUTE_VAR", "never-expand");
		const response = await post({ action: "parse", input: "claude mcp add demo -e KEY=${MCP_ROUTE_VAR} -- node server.js" });
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ success: true, data: { candidates: [
			{ name: "demo", transport: "stdio", command: "node", args: ["server.js"], env: { KEY: "${MCP_ROUTE_VAR}" } },
		] } });
		expect(state.loaders).not.toHaveBeenCalled();
		expect((await (await get()).json()).data.servers).toEqual([]);
	});

	it("passes Pi and VS Code imports through without executing command references", async () => {
		const marker = path.join(state.cwd, "unexpected.txt");
		const bang = `!echo unexpected > "${marker}"`;
		const raw = `pi mcp add -l demo --exposure codemode-deferred --protocol auto --timeout 2 --cwd bin -e 'KEY=${bang}' -- node run.js`;
		expect(await (await post({ action: "parse", raw })).json()).toEqual({ success: true, data: { candidates: [{
			name: "demo", scope: "project", transport: "stdio", command: "node", args: ["run.js"], cwd: "bin", env: { KEY: bang },
			exposure: "codemode", protocol: "auto", timeout: 2,
		}] } });
		const server = { url: "https://example.org", headers: { Authorization: bang }, exposure: "hidden" };
		const input = JSON.stringify({ servers: { web: server } });
		expect(await (await post({ action: "parse", input })).json()).toMatchObject({
			data: { candidates: [{ ...server, name: "web", transport: "http" }] },
		});
		await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("applies and clears user-server overrides through the resolved project and reports effective settings", async () => {
		const server = { name: "demo", scope: "user", transport: "stdio", command: "node", protocol: "2026-07-28", exposure: "deferred", timeout: 2 };
		expect((await post({ action: "upsert", server })).status).toBe(200);
		const target = { action: "override", name: server.name, cwd: state.cwd };
		const response = await post({ ...target, enabled: false, exposure: "hidden" });
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await response.json()).toEqual({ success: true, data: { applied: true } });
		const file = path.join(state.cwd, ".pi", "mcp.json");
		expect((await read(file)).mcpServers).toEqual({ demo: { enabled: false, exposure: "hidden" } });
		expect((await (await get()).json()).data).toMatchObject({ projectTrusted: true, servers: [{
			...server, enabled: true, effectiveEnabled: false, projectOverrideEnabled: false,
			effectiveExposure: "hidden", projectOverrideExposure: "hidden",
		}] });
		expect((await post({ ...target, scope: "user", exposure: null })).status).toBe(200);
		expect((await read(file)).mcpServers).toEqual({ demo: { enabled: false } });
		expect((await post({ ...target, enabled: null, exposure: "codemode" })).status).toBe(200);
		expect((await read(file)).mcpServers).toEqual({ demo: { exposure: "codemode" } });
		expect((await post({ ...target, exposure: "deferred" })).status).toBe(200);
		expect((await read(file)).mcpServers).toEqual({});
		expect((await (await get()).json()).data.servers[0]).toMatchObject({ ...server, effectiveEnabled: true, effectiveExposure: "deferred" });
		expect(state.sessions).toHaveBeenLastCalledWith(state.cwd);
	});

	it("rejects incomplete or invalid override requests without changing a valid user server", async () => {
		const file = path.join(state.agentDir, "mcp.json");
		const original = { mcpServers: { demo: { command: "node" } } };
		await fs.writeFile(file, JSON.stringify(original));
		for (const change of [
			{}, { name: null, enabled: false }, { name: "bad.name", exposure: null }, { name: "a".repeat(65), exposure: "direct" },
			{ scope: "project", exposure: "direct" }, { scope: "global", enabled: true }, { scope: null, exposure: null },
			{ enabled: 1 }, { enabled: "false", exposure: null }, { exposure: false }, { exposure: "codemode-deferred" },
			{ exposure: "unknown", enabled: true }, { name: "missing", enabled: false },
		]) {
			const response = await post({ action: "override", name: "demo", ...change });
			expect(response.status).toBe(400);
			expect(response.headers.get("Cache-Control")).toBe("private, no-store");
			expect(await response.json()).toMatchObject({ success: false, error: expect.any(String) });
		}
		expect(await read(file)).toEqual(original);
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("separates server cwd from the resolved workspace and never sends saved credentials to the browser", async () => {
		expect(dynamic).toBe("force-dynamic");
		const server = { scope: "user", name: "demo", transport: "stdio", command: "node", cwd: "bin", env: { Key: "private-value", Ref: "${REF}" } };
		const saved = await post({ action: "upsert", server, cwd: state.cwd });
		expect(saved.status).toBe(200);
		expect(await saved.text()).not.toContain("private-value");
		const response = await get();
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		const payload = await response.json();
		expect(payload).toMatchObject({ success: true, data: { cwd: state.cwd, servers: [{
			name: "demo", scope: "user", cwd: "bin", envKeys: ["Key", "Ref"], envRefs: { Key: "", Ref: "${REF}" },
		}] } });
		expect(JSON.stringify(payload)).not.toContain("private-value");
		const target = { name: "demo", scope: "user", cwd: state.cwd };
		expect((await post({ action: "toggle", ...target, enabled: false, projectOverride: true })).status).toBe(200);
		expect((await (await get()).json()).data.servers[0]).toMatchObject({ enabled: true, effectiveEnabled: false });
		expect(await (await post({ action: "remove", ...target, scope: "project" })).json()).toEqual({ success: true, data: { removed: true } });
		expect(await (await post({ action: "remove", ...target, scope: "project" })).json()).toMatchObject({ data: { removed: false } });
		expect((await (await get()).json()).data.servers[0].effectiveEnabled).toBe(true);
	});

	it("enables builtin:mcp via the existing settings path", async () => {
		const file = path.join(state.agentDir, "settings.json");
		await fs.writeFile(file, JSON.stringify({ extensions: ["-builtin:mcp", "-builtin:codemode"] }));
		await state.settings!.reload();
		expect((await (await get()).json()).data.builtinMcpEnabled).toBe(false);
		expect((await post({ action: "enableBuiltin", cwd: state.cwd })).status).toBe(200);
		expect((await read(file)).extensions).toEqual(["-builtin:codemode"]);
		expect(state.sessions).toHaveBeenCalledWith(undefined);
	});

	it("tests the saved HTTP definition via the real MCP handshake, not an arbitrary request URL", async () => {
		const server = { name: "web", scope: "user", transport: "http", url: "https://saved.invalid/mcp", headers: { Authorization: "Bearer saved-token" } };
		await post({ action: "upsert", server });
		const methods: string[] = [];
		const fetch = vi.fn(async (endpoint: URL, options: RequestInit) => {
			expect(String(endpoint)).toBe(server.url);
			expect(new Headers(options.headers).get("Authorization")).toBe(server.headers.Authorization);
			const message = JSON.parse(String(options.body));
			methods.push(message.method);
			if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
			const result = message.method === "initialize"
				? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
				: { tools: [{ name: "read", description: "Read it", inputSchema: { type: "object" } }] };
			return Response.json({ jsonrpc: "2.0", id: message.id, result });
		});
		vi.stubGlobal("fetch", fetch);
		const response = await post({ action: "test", name: "web", scope: "user", url: "https://ignored.invalid" });
		const payload = await response.json();
		expect(payload).toMatchObject({ success: true, data: { status: "connected", name: "web", tools: [{ name: "read", description: "Read it" }] } });
		expect(JSON.stringify(payload)).not.toContain("saved-token");
		expect(methods).toEqual(["initialize", "notifications/initialized", "tools/list"]);
	});

	it("returns 400 for invalid inputs and workspace boundaries, with private error responses", async () => {
		const missing = path.join(state.cwd, "missing");
		const invalid = [
			null, [], {}, { action: "unknown" }, { action: "parse", raw: "" }, { action: "parse", input: 1 },
			{ action: "parse", input: "pi mcp add demo --timeout 0 -- node" }, { action: "parse", input: '{"servers":{}}' },
			{ action: "upsert", server: { name: "x", scope: "user", transport: "stdio", command: "node", exposure: "bad" } },
			{ action: "upsert", server: { name: "x", scope: "user", transport: "stdio", command: "node", protocol: "bad" } },
			{ action: "upsert", server: { name: "x", scope: "user", transport: "stdio" } },
			{ action: "upsert", server: { name: "x", scope: "user", transport: "http", url: "file:///tmp" } },
			{ action: "toggle", enabled: "true", scope: "user", name: "web" }, { action: "toggle", enabled: true, projectOverride: 1 },
			{ action: "remove", name: "../web", scope: "user" }, { action: "test", name: "web", scope: "scope" },
			{ action: "test", name: "absent", scope: "user", command: "node" }, { action: "enableBuiltin", cwd: missing },
			{ action: "oauthStart", name: "absent", scope: "user" },
			{ action: "oauthStatus", loginId: "" },
			{ action: "oauthLogout", name: "absent", scope: "user" },
		];
		const responses = await Promise.all([get(missing), POST(new Request(url, { method: "POST", body: "{" })), ...invalid.map(post)]);
		for (const response of responses) {
			expect(response.status).toBe(400);
			expect(response.headers.get("Cache-Control")).toBe("private, no-store");
			expect(await response.json()).toMatchObject({ success: false, error: expect.any(String) });
		}
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("reports saved changes as warnings and unexpected failures as sanitized 500s", async () => {
		state.sessions.mockRejectedValueOnce(new Error("unsafe-backend-detail"));
		const response = await post({ action: "upsert", server: { name: "saved", scope: "user", transport: "stdio", command: "node" } });
		const payload = await response.json();
		expect(payload).toMatchObject({ success: true, data: { applied: true, warning: expect.any(String) } });
		expect(JSON.stringify(payload)).not.toContain("unsafe-backend-detail");
		expect((await (await get()).json()).data.servers[0].name).toBe("saved");
		state.ready.mockRejectedValueOnce(new Error("unsafe-backend-detail sk-abcdef0123456789"));
		const failed = await get();
		expect(failed.status).toBe(500);
		expect(failed.headers.get("Cache-Control")).toBe("private, no-store");
		expect(await failed.text()).not.toMatch(/unsafe-backend-detail|abcdef0123456789/);
	});
});

describe("marketplace installation routes", () => {
	it.each(["project", "user"] as const)("creates a %s skill once and quotes untrusted YAML text", async (scope) => {
		const body = {
			action: "create", scope, cwd: state.cwd, name: "my_skill-1", description: "Demo: test\n---\ndisable-model-invocation: true", content: "# Hello\n正文",
		};
		const response = await skills(request(body, "skills"));
		const base = scope === "project" ? path.join(state.cwd, ".pi") : state.agentDir;
		const filePath = path.join(base, "skills", body.name, "SKILL.md");
		expect(await response.json()).toEqual({ success: true, data: { filePath, name: body.name, scope } });
		const text = await fs.readFile(filePath, "utf8");
		const parts = text.split(/^---$/m);
		expect(parse(parts[1])).toEqual({ name: body.name, description: body.description });
		expect(parts[2].trim()).toBe(body.content);
		const conflict = await skills(request({ ...body, content: "do not overwrite" }, "skills"));
		expect(conflict.status).toBe(409);
		expect(await fs.readFile(filePath, "utf8")).toBe(text);
		expect(state.loaders).toHaveBeenCalledOnce();
		expect(state.sessions).toHaveBeenCalledWith(scope === "project" ? state.cwd : undefined);
	});

	it("rejects invalid skill slugs, missing content, invalid scope and oversized UTF-8 files", async () => {
		const body = { action: "create", scope: "project", name: "demo", description: "short", content: "body", cwd: state.cwd };
		for (const change of [
			{ name: "../path" }, { name: "Upper" }, { name: "-bad" }, { name: "x".repeat(65) }, { description: " " },
			{ content: "\n" }, { content: "字".repeat(350_000) }, { scope: "global" },
		]) expect((await skills(request({ ...body, ...change }, "skills"))).status).toBe(400);
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("refuses linked project configuration directories for both MCP and skills", async () => {
		await fs.symlink(state.agentDir, path.join(state.cwd, ".pi"), process.platform === "win32" ? "junction" : "dir");
		const server = { name: "test", scope: "project", transport: "stdio", command: "node" };
		expect((await post({ action: "upsert", cwd: state.cwd, server })).status).toBe(400);
		expect((await skills(request({ action: "create", cwd: state.cwd, scope: "project", name: "demo", description: "short", content: "body" }, "skills"))).status).toBe(400);
		expect(await fs.readdir(state.agentDir)).toEqual([]);
	});

	it("rechecks cached trust before allowing a project package installation", async () => {
		const install = vi.spyOn(state.manager!, "install").mockResolvedValue();
		state.refreshSettings.mockImplementationOnce(async () => {
			state.settings!.setProjectTrusted(false);
			return true;
		});
		const response = await plugins(request({ action: "install", local: true, source: "./local", cwd: state.cwd }, "plugins"));
		expect(state.refreshSettings).toHaveBeenCalledWith(state.cwd);
		expect(response.status).toBe(400);
		expect(install).not.toHaveBeenCalled();
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("validates installs and persists an SDK-local source relative to project settings", async () => {
		const install = vi.spyOn(state.manager!, "install");
		const body = { action: "install", local: true, source: "./my-package", cwd: state.cwd };
		for (const change of [{ source: "" }, { source: "npm:--not-a-registry-package" }, { local: "true" }]) {
			expect((await plugins(request({ ...body, ...change }, "plugins"))).status).toBe(400);
		}
		expect(install).not.toHaveBeenCalled();
		await fs.mkdir(path.resolve(state.cwd, body.source));
		expect((await plugins(request(body, "plugins"))).status).toBe(200);
		expect(install).toHaveBeenCalledWith(body.source, { local: true });
		const directory = path.join(state.cwd, ".pi");
		const config = await read(path.join(directory, "settings.json"));
		expect(path.resolve(directory, config.packages[0])).toBe(path.resolve(state.cwd, body.source));
		expect(state.sessions).toHaveBeenCalledWith(state.cwd);
	});

	it("stages npm installs, preserves versioned package filters and rolls back failed changes without network access", async () => {
		const prefix = path.join(state.agentDir, "npm");
		const settings = path.join(state.agentDir, "settings.json");
		const stored = { packages: [{ source: "npm:@test/demo@1", extensions: ["filter.ts"] }], disabledPackages: ["npm:other"], theme: "kept" };
		await fs.writeFile(settings, JSON.stringify(stored));
		const install = vi.spyOn(state.manager!, "install").mockImplementation(async (source) => {
			const stage = npmTransactionPath(prefix);
			expect(stage).not.toBe(prefix);
			await fs.writeFile(path.join(stage, "prepared.txt"), source);
		});
		const body = { action: "install", cwd: state.cwd, source: "npm:@test/demo@2" };
		expect(await (await plugins(request(body, "plugins"))).json()).toEqual({ success: true });
		expect(install).toHaveBeenCalledWith(body.source, { local: false });
		const updated = { ...stored, packages: [{ ...stored.packages[0], source: body.source }] };
		expect(await read(settings)).toEqual(updated);
		expect(state.sessions).toHaveBeenCalledWith(undefined);
		const add = state.manager!.addSourceToSettings.bind(state.manager!);
		vi.spyOn(state.manager!, "addSourceToSettings").mockImplementationOnce((source, options) => {
			add(source, options);
			throw new Error("late installation failure");
		});
		expect((await plugins(request({ ...body, source: "npm:@test/demo@3" }, "plugins"))).status).toBe(500);
		expect(await fs.readFile(path.join(prefix, "prepared.txt"), "utf8")).toBe(body.source);
		expect(await read(settings)).toEqual(updated);
		expect(state.settings!.getGlobalSettings().packages).toEqual(updated.packages);
		expect(state.loaders).toHaveBeenCalledOnce();
	});
});
