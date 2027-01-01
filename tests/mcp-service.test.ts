import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { McpAuthRequiredError, McpClient, StdioTransport, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpScope, McpUpsertInput } from "../src/lib/contracts/marketplace-settings";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

const state = vi.hoisted(() => ({
	agentDir: "", trusted: true, extensions: vi.fn(), toggle: vi.fn(),
	loaders: vi.fn(async () => []), sessions: vi.fn(async (_cwd?: string) => 0),
}));
vi.mock("../src/lib/pi", () => ({
	getAgentDir: () => state.agentDir, reloadAllLoaders: state.loaders, resolveProjectTrust: () => ({ trusted: state.trusted }),
}));
vi.mock("../src/lib/agent-manager", () => ({ reloadSessionsForCwd: state.sessions }));
vi.mock("../src/lib/plugins-service", async (importOriginal) => ({
	...await importOriginal<typeof import("../src/lib/plugins-service")>(),
	listLoadedExtensions: state.extensions, toggleExtension: state.toggle,
}));

import {
	enableBuiltinMcp, listMcpServers, removeMcpServer, setMcpProjectOverride, testMcpServer, toggleMcpServer, upsertMcpServer,
} from "../src/lib/mcp-service";
import { BoundaryError } from "../src/lib/path-security";

let root: string, cwd: string;
const file = (scope: McpScope) => path.join(scope === "user" ? state.agentDir : path.join(cwd, ".pi"), "mcp.json");
const read = async (scope: McpScope) => JSON.parse(await fs.readFile(file(scope), "utf8"));
async function save(scope: McpScope, mcpServers: unknown, extra = {}) {
	await fs.mkdir(path.dirname(file(scope)), { recursive: true });
	await fs.writeFile(file(scope), JSON.stringify({ ...extra, mcpServers }));
}

beforeAll(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-mcp-service-")));
});
beforeEach(async () => {
	vi.clearAllMocks();
	cwd = await fs.mkdtemp(path.join(root, "workspace-"));
	state.agentDir = path.join(cwd, "agent");
	state.trusted = true;
	state.extensions.mockResolvedValue([]);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.useRealTimers();
});
afterAll(async () => { await recycleGeneratedFixture(root); });

describe("MCP discovery", () => {
	it("treats missing files as empty and reuses the builtin extension switch", async () => {
		expect(await listMcpServers(cwd)).toEqual({
			servers: [], cwd, projectTrusted: true, builtinMcpEnabled: true, globalConfigPath: file("user"), projectConfigPath: file("project"),
		});
		expect(await fs.readdir(cwd)).toEqual([]);
		state.extensions.mockResolvedValue([{ path: "builtin:mcp", disabled: true }]);
		expect((await listMcpServers(cwd)).builtinMcpEnabled).toBe(false);
		expect(state.extensions).toHaveBeenCalledWith(cwd);
		await enableBuiltinMcp(cwd);
		expect(state.toggle).toHaveBeenCalledWith("builtin:mcp", false, cwd);
	});

	it("applies overrides without changing scope and replaces full definitions without inheriting secrets", async () => {
		await save("user", {
			local: { command: "node", args: ["demo.js"], enabled: false, env: { KEY: "keep-private" } },
			shared: { url: "https://example.org", headers: { Secret: "user-only" } },
		});
		await save("project", {
			local: { enabled: true }, shared: { command: "uvx" }, project: { url: "http://localhost/mcp", enabled: false },
		});
		const { servers } = await listMcpServers(cwd);
		expect(servers).toMatchObject([
			{ name: "local", scope: "user", enabled: false, effectiveEnabled: true, projectOverrideEnabled: true, envRefs: { KEY: "" } },
			{ name: "shared", scope: "project", enabled: true, effectiveEnabled: true, transport: "stdio", command: "uvx", headerKeys: [] },
			{ name: "project", scope: "project", enabled: false, effectiveEnabled: false, transport: "http" },
		]);
		expect(JSON.stringify(servers)).not.toMatch(/keep-private|user-only/);
	});

	it("reports project trust and both layers of exposure, including legacy aliases and implicit defaults", async () => {
		state.trusted = false;
		await save("user", {
			base: { command: "node", exposure: "codemode-deferred", protocol: "auto" },
			legacy: { url: "https://example.org", exposure: "direct", protocol: "2026-07-28" },
			defaults: { command: "node" },
		});
		await save("project", {
			base: { exposure: "hidden", enabled: false }, legacy: { exposure: "codemode-deferred" },
			local: { command: "node", exposure: "deferred" },
		});
		const { servers, projectTrusted } = await listMcpServers(cwd);
		expect(projectTrusted).toBe(false);
		expect(servers).toMatchObject([
			{ name: "base", scope: "user", protocol: "auto", exposure: "codemode", projectOverrideExposure: "hidden", effectiveExposure: "hidden", effectiveEnabled: false },
			{ name: "legacy", protocol: "2026-07-28", exposure: "direct", projectOverrideExposure: "codemode", effectiveExposure: "codemode" },
			{ name: "defaults", effectiveExposure: "codemode" },
			{ name: "local", scope: "project", exposure: "deferred", effectiveExposure: "deferred" },
		]);
		expect(servers[2].exposure).toBeUndefined();
		expect(servers[2].protocol).toBeUndefined();
		for (const server of servers) expect(server.invalidError).toBeUndefined();
	});

	it("flags invalid exposure on either layer without applying it and rejects invalid saved definitions", async () => {
		await save("user", {
			bad: { command: "node", exposure: "unknown" }, other: { command: "node", exposure: "direct" },
			version: { command: "node", protocol: "unsupported" },
		});
		await save("project", { other: { enabled: false, exposure: null } });
		const { servers } = await listMcpServers(cwd);
		expect(servers[0]).toMatchObject({ effectiveExposure: "codemode", invalidError: expect.stringContaining("exposure") });
		expect(servers[0].exposure).toBeUndefined();
		expect(servers[1]).toMatchObject({ effectiveEnabled: false, effectiveExposure: "direct", invalidError: expect.stringContaining("exposure") });
		expect(servers[1].projectOverrideExposure).toBeUndefined();
		expect(servers[2].protocol).toBeUndefined();
		expect(servers[2].invalidError).toContain("protocol");
		await expect(testMcpServer({ name: "bad", scope: "user", cwd })).rejects.toBeInstanceOf(BoundaryError);
		await expect(upsertMcpServer({ name: "bad", scope: "user", transport: "stdio", command: "node" }, cwd)).rejects.toThrow("exposure");
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("exposes keys but only pure environment references, including on invalid entries", async () => {
		await save("user", {
			local: { command: "npx", env: { A: "literal-a", B: "${REF_1}", C: "literal-c${REF}", D: "${ONE}${TWO}", E: "${BAD-NAME}" } },
			web: { url: "https://host/mcp?token=literal-query", headers: {
				Authorization: "Bearer ${TOKEN}", X: "${KEY}", Y: "Bearer literal-y", Z: "Bearer ${REF}literal-z", Bad: "${REF:-literal}",
			}, oauth: { clientSecret: "literal-oauth" } },
			broken: { command: "x", env: { Key: "literal-value", Wrong: { value: "literal-nested" } } }, bad: null,
		});
		await save("project", { orphan: { enabled: true }, "bad.name": { url: "not-a-url" } });
		const { servers } = await listMcpServers(cwd);
		expect(servers).toHaveLength(6);
		expect(servers[0]).toMatchObject({
			envKeys: ["A", "B", "C", "D", "E"], envRefs: { A: "", B: "${REF_1}", C: "", D: "${ONE}${TWO}", E: "" },
		});
		expect(servers[1]).toMatchObject({
			headerKeys: ["Authorization", "X", "Y", "Z", "Bad"],
			headerRefs: { Authorization: "Bearer ${TOKEN}", X: "${KEY}", Y: "", Z: "", Bad: "" },
		});
		expect(servers[2].envRefs).toEqual({ Key: "", Wrong: "" });
		for (const invalid of servers.slice(2)) expect(invalid.invalidError).toBeTruthy();
		expect(JSON.stringify(servers)).not.toContain("literal");
	});

	it.each(["user", "project"] as const)("reports malformed %s JSON without exposing or overwriting it", async (scope) => {
		const original = '{"mcpServers":actual-sensitive-value';
		await save(scope, {});
		await fs.writeFile(file(scope), original);
		await expect(listMcpServers(cwd)).rejects.toThrow(/mcp.json.*JSON/);
		await expect(upsertMcpServer({ name: "fix", scope, transport: "stdio", command: "node" }, cwd)).rejects.toBeInstanceOf(BoundaryError);
		expect(await fs.readFile(file(scope), "utf8")).toBe(original);
		await save(scope, []);
		await expect(removeMcpServer({ name: "fix", scope, cwd })).rejects.toThrow("mcpServers");
		expect(state.loaders).not.toHaveBeenCalled();
	});
});

describe("MCP mutations", () => {
	it("trims settings, preserves omitted values and clears explicit blanks, null timeout and Pi defaults", async () => {
		const server = { name: "demo", scope: "user", transport: "stdio", command: "node" } as const;
		await upsertMcpServer({
			...server, description: "  Local tools  ", cwd: "  ./some dir ", timeout: 1.5, exposure: "deferred", protocol: "2026-07-28",
		}, cwd);
		const settings = { description: "Local tools", cwd: "./some dir", timeout: 1.5, exposure: "deferred", protocol: "2026-07-28" };
		expect((await read("user")).mcpServers.demo).toEqual({ command: "node", ...settings });
		await upsertMcpServer({ ...server, command: "uvx" }, cwd);
		expect((await read("user")).mcpServers.demo).toEqual({ command: "uvx", ...settings });
		await upsertMcpServer({ ...server, description: " \t ", cwd: "", timeout: null, exposure: "codemode", protocol: "auto" }, cwd);
		expect((await read("user")).mcpServers.demo).toEqual({ command: "node" });
	});

	it("retains a legacy exposure until explicitly reset and drops stdio cwd when switching to HTTP", async () => {
		await save("project", { demo: { command: "node", cwd: "bin", exposure: "codemode-deferred", timeout: 5 } });
		const server = { name: "demo", scope: "project", transport: "http", url: "https://example.org" } as const;
		await upsertMcpServer(server, cwd);
		expect((await read("project")).mcpServers.demo).toEqual({ url: server.url, exposure: "codemode-deferred", timeout: 5 });
		await upsertMcpServer({ ...server, exposure: "codemode-deferred" } as unknown as McpUpsertInput, cwd);
		expect((await read("project")).mcpServers.demo).toEqual({ url: server.url, timeout: 5 });
	});

	it("preserves literal secrets on a masked edit and removes explicitly cleared keys in both transports", async () => {
		await save("user", {
			local: { command: "node", enabled: false, exposure: "direct", env: { KEEP: "private", REMOVE: "old", REF: "${ONE}" } },
			sibling: { command: "other" },
		}, { autoEnableCodemode: false });
		await upsertMcpServer({
			name: "local", scope: "user", transport: "stdio", command: "uvx", cwd: "sub", args: ["server"],
			env: { KEEP: "", REMOVE: "new", REF: "${TWO}" }, clearEnvKeys: ["REMOVE"],
		}, cwd);
		expect(await read("user")).toEqual({ autoEnableCodemode: false, mcpServers: {
			local: { command: "uvx", cwd: "sub", args: ["server"], enabled: false, exposure: "direct", env: { KEEP: "private", REF: "${TWO}" } },
			sibling: { command: "other" },
		} });
		expect(state.sessions).toHaveBeenLastCalledWith(undefined);
		await save("project", { web: { url: "https://host?token=secret", headers: { Authorization: "Bearer private", Drop: "old" } } });
		await upsertMcpServer({
			name: "web", scope: "project", transport: "http", url: "https://host?token=***", timeout: 4,
			headers: { Authorization: "", Drop: "", New: "${REF}" }, clearHeaderKeys: ["Drop"],
		}, cwd);
		expect((await read("project")).mcpServers.web).toEqual({
			url: "https://host?token=secret", timeout: 4, headers: { Authorization: "Bearer private", New: "${REF}" },
		});
		expect(state.loaders).toHaveBeenCalledTimes(2);
		expect(state.sessions).toHaveBeenLastCalledWith(cwd);
	});

	it("serializes concurrent edits, including dictionary keys with prototype names", async () => {
		const names = ["one", "two", "constructor", "__proto__"];
		await Promise.all(names.map((name) => upsertMcpServer({ name, scope: "user", transport: "stdio", command: "node", env: { ["__proto__"]: "value" } }, cwd)));
		const config = await read("user");
		expect(Object.keys(config.mcpServers)).toEqual(names);
		expect(config.mcpServers.__proto__.env.__proto__).toBe("value");
		expect(await fs.readdir(state.agentDir)).toEqual(["mcp.json"]);
	});

	it("does not corrupt the old file or refresh sessions if publication fails", async () => {
		await save("user", { original: { command: "node" } });
		vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("rename failed"));
		await expect(removeMcpServer({ name: "original", scope: "user", cwd })).rejects.toThrow("rename failed");
		expect((await read("user")).mcpServers).toEqual({ original: { command: "node" } });
		expect(await fs.readdir(state.agentDir)).toEqual(["mcp.json"]);
		expect(state.sessions).not.toHaveBeenCalled();
	});

	it("validates names, transports and SDK fields before any write", async () => {
		for (const change of [
			{ name: "a.b" }, { name: "a".repeat(65) }, { scope: "other" }, { transport: "sse" }, { command: " " },
			{ args: [2] }, { timeout: -5 }, { env: { KEY: 7 } }, { clearEnvKeys: "KEY" }, { enabled: "false" },
			{ timeout: 0 }, { timeout: NaN }, { timeout: Infinity }, { timeout: "1" }, { description: null }, { cwd: 1 },
			{ exposure: "unknown" }, { exposure: null }, { protocol: "2025-06-18" }, { protocol: null },
			{ transport: "http", url: "ftp://example.com" }, { transport: "http", url: "https://host", headers: ["X"] },
		]) {
			const input = { name: "test", scope: "user", transport: "stdio", command: "node", ...change } as McpUpsertInput;
			await expect(upsertMcpServer(input, cwd)).rejects.toBeInstanceOf(BoundaryError);
		}
		expect(await fs.readdir(cwd)).toEqual([]);
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("merges independent override edits and removes values that match the user definition", async () => {
		const base = { command: "node", enabled: false, exposure: "direct" };
		await save("user", { demo: base });
		const target = { cwd, name: "demo" };
		await setMcpProjectOverride({ ...target, enabled: false, exposure: "direct" });
		expect(await fs.readdir(cwd)).toEqual(["agent"]);
		expect(state.loaders).not.toHaveBeenCalled();
		await Promise.all([
			setMcpProjectOverride({ ...target, enabled: true }),
			setMcpProjectOverride({ ...target, exposure: "codemode" }),
		]);
		expect((await read("project")).mcpServers.demo).toEqual({ enabled: true, exposure: "codemode" });
		expect((await listMcpServers(cwd)).servers[0]).toMatchObject({
			scope: "user", enabled: false, effectiveEnabled: true, exposure: "direct", effectiveExposure: "codemode",
		});
		await setMcpProjectOverride({ ...target, enabled: null });
		expect((await read("project")).mcpServers.demo).toEqual({ exposure: "codemode" });
		await setMcpProjectOverride({ ...target, enabled: true, exposure: "direct" });
		expect((await read("project")).mcpServers.demo).toEqual({ enabled: true });
		await setMcpProjectOverride({ ...target, enabled: false });
		expect((await read("project")).mcpServers).toEqual({});
		expect((await read("user")).mcpServers).toEqual({ demo: base });
		expect(state.sessions).toHaveBeenLastCalledWith(cwd);
	});

	it("inherits implicit and legacy defaults and preserves tool-level overrides, siblings and metadata", async () => {
		const toolExposure = { inspect: "direct" };
		await save("user", { demo: { command: "node", exposure: "codemode-deferred" }, other: { command: "node" } });
		await save("project", { demo: { enabled: false, exposure: "hidden", toolExposure }, other: { exposure: "direct" } }, { extra: true });
		await setMcpProjectOverride({ name: "demo", cwd, enabled: null, exposure: "codemode" });
		expect(await read("project")).toEqual({ extra: true, mcpServers: { demo: { toolExposure }, other: { exposure: "direct" } } });
		await setMcpProjectOverride({ name: "other", cwd, enabled: true, exposure: "codemode" });
		await setMcpProjectOverride({ name: "demo", cwd, exposure: null });
		expect(await read("project")).toEqual({ extra: true, mcpServers: { demo: { toolExposure } } });
		expect(state.loaders).toHaveBeenCalledTimes(2);
	});

	it("rejects malformed overrides, missing or override-only bases, and shadowing project definitions", async () => {
		await save("user", { demo: { command: "node" }, orphan: { enabled: true }, shadow: { command: "node" } });
		const shadow = { url: "https://example.org" };
		await save("project", { shadow });
		for (const change of [
			{}, { enabled: undefined, exposure: undefined }, { enabled: "false" }, { enabled: 0, exposure: null },
			{ exposure: "all" }, { exposure: false }, { name: "", enabled: true }, { name: "a".repeat(65), enabled: true },
			{ name: "bad.name", exposure: null }, { name: "missing", enabled: false }, { name: "orphan", exposure: "direct" },
			{ name: "shadow", enabled: null, exposure: null },
		]) {
			const input = { name: "demo", cwd, ...change } as Parameters<typeof setMcpProjectOverride>[0];
			await expect(setMcpProjectOverride(input)).rejects.toBeInstanceOf(BoundaryError);
		}
		expect((await read("project")).mcpServers).toEqual({ shadow });
		expect(state.loaders).not.toHaveBeenCalled();
	});

	it("writes minimal overrides, restoring inheritance without deleting exposure settings", async () => {
		await save("user", { local: { command: "node" }, other: { url: "https://host", enabled: false } });
		await save("project", { other: { enabled: true, exposure: "direct" } });
		const target = { name: "local", scope: "user", cwd, projectOverride: true } as const;
		await toggleMcpServer({ ...target, enabled: false });
		expect((await read("project")).mcpServers.local).toEqual({ enabled: false });
		expect((await listMcpServers(cwd)).servers[0]).toMatchObject({ enabled: true, effectiveEnabled: false, projectOverrideEnabled: false });
		await toggleMcpServer({ ...target, enabled: true });
		await toggleMcpServer({ ...target, name: "other", enabled: false });
		expect((await read("project")).mcpServers).toEqual({ other: { exposure: "direct" } });
		expect((await read("user")).mcpServers.local).toEqual({ command: "node" });
		expect(state.sessions).toHaveBeenLastCalledWith(cwd);
	});

	it("protects full definitions from overrides, and only toggles/removes the specified layer", async () => {
		const target = { name: "same", cwd, scope: "user" } as const;
		await save("user", { same: { command: "node" } });
		await save("project", { same: { url: "https://example.com" } });
		await expect(toggleMcpServer({ ...target, enabled: true, projectOverride: true })).rejects.toThrow();
		await toggleMcpServer({ ...target, scope: "project", enabled: false });
		expect((await read("project")).mcpServers.same).toEqual({ url: "https://example.com", enabled: false });
		await toggleMcpServer({ ...target, enabled: false });
		expect((await read("user")).mcpServers.same.enabled).toBe(false);
		expect(await removeMcpServer({ ...target, scope: "project" })).toBe(true);
		expect(await removeMcpServer({ ...target, scope: "project" })).toBe(false);
		expect((await listMcpServers(cwd)).servers[0].scope).toBe("user");
		expect(state.sessions.mock.calls).toEqual([[cwd], [undefined], [cwd]]);
	});

	it("retains committed changes and attempts both refresh steps even after a loader failure", async () => {
		state.loaders.mockRejectedValueOnce(new Error("loader failure"));
		await expect(upsertMcpServer({ name: "web", scope: "project", transport: "http", url: "https://host" }, cwd)).rejects.toMatchObject({ applied: true });
		expect((await read("project")).mcpServers.web.url).toBe("https://host");
		expect(state.sessions).toHaveBeenCalledWith(cwd);
	});
});

function mockProbe() {
	const connect = vi.spyOn(McpClient.prototype, "connect").mockResolvedValue({
		protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "mock", version: "1" },
	});
	const list = vi.spyOn(McpClient.prototype, "listTools").mockResolvedValue([]);
	const closeClient = vi.spyOn(McpClient.prototype, "close").mockResolvedValue();
	const closeStdio = vi.spyOn(StdioTransport.prototype, "close").mockResolvedValue();
	const closeHttp = vi.spyOn(StreamableHttpTransport.prototype, "close").mockResolvedValue();
	return { connect, list, closeClient, closeStdio, closeHttp };
}

describe("MCP connection tests", () => {
	it("expands trusted stdio !commands from the workspace and redacts full output and bare tokens from tools", async () => {
		const probe = mockProbe();
		const env = { ROOT: '!node -p "process.cwd()"', KEY: "!echo Bearer generated-value", LITERAL: "literal!echo" };
		await save("project", { demo: { command: "node", env, exposure: "codemode-deferred" } });
		probe.list.mockResolvedValueOnce([{ name: "generated-value", description: `from ${cwd} with Bearer generated-value`, inputSchema: {} }]);
		const result = await testMcpServer({ name: "demo", cwd, scope: "project" });
		const transport = probe.connect.mock.calls[0][0] as StdioTransport;
		expect(transport.options.env).toEqual({ ROOT: cwd, KEY: "Bearer generated-value", LITERAL: "literal!echo" });
		expect(result).toMatchObject({ status: "connected", tools: [{ name: "***", description: "from *** with ***" }] });
		expect((await read("project")).mcpServers.demo.env).toEqual(env);
	});

	it("trims !command HTTP headers and redacts output and Basic token segments from probe errors", async () => {
		const probe = mockProbe();
		const headers = { Authorization: "!echo Basic generated-basic", Extra: `!node -e "process.stdout.write('  generated-extra  ')"` };
		await save("user", { web: { url: "https://example.org", headers } });
		probe.connect.mockRejectedValueOnce(new Error("failed Basic generated-basic: generated-basic / generated-extra"));
		const result = await testMcpServer({ name: "web", scope: "user", cwd });
		const transport = probe.connect.mock.calls[0][0] as StreamableHttpTransport;
		expect(transport.options.headers).toEqual({ Authorization: "Basic generated-basic", Extra: "generated-extra" });
		expect(result).toMatchObject({ status: "error", error: "failed ***: *** / ***", tools: [] });
		expect((await read("user")).mcpServers.web.headers).toEqual(headers);
	});

	it.each([
		["!", "不能为空"], ["!   ", "不能为空"], ["!echo private\n", "换行符"], ["!echo private\rmore", "换行符"], ["!echo private\0", "空字符"],
		['!node -e "process.exit(0)"', "没有返回内容"],
		[`!node -e "console.log('private-output'); console.error('private-error'); process.exitCode = 1"`, "执行失败"],
		[`!node -e "process.stdout.write('private'.repeat(10000))"`, "执行失败"],
	])("rejects malformed, empty, failed or oversized !commands without echoing output: %s", async (value, message) => {
		const probe = mockProbe();
		await save("user", { demo: { command: "node", env: { KEY: value } } });
		const result = await testMcpServer({ name: "demo", scope: "user", cwd });
		expect(result).toMatchObject({ status: "error", error: expect.stringContaining(message), tools: [] });
		expect(result.error).not.toMatch(/private|process\.|console\./);
		expect(probe.connect).not.toHaveBeenCalled();
	});

	it("resolves stdio paths and env on the server, returning only safe tool fields", async () => {
		const probe = mockProbe();
		vi.stubEnv("MCP_TEST_TOKEN", "transient-secret");
		await save("project", { local: {
			command: "node", cwd: "sub", args: ["index.js"], env: { KEY: "${MCP_TEST_TOKEN}", OTHER: "literal-secret" },
		} });
		probe.list.mockResolvedValue([{ name: "ping", description: "ping the server", inputSchema: { private: true } },
			{ name: "info", description: "literal-secret: transient-secret", inputSchema: {} }]);
		const result = await testMcpServer({ name: "local", scope: "project", cwd });
		const transport = probe.connect.mock.calls[0][0] as StdioTransport;
		expect(transport).toBeInstanceOf(StdioTransport);
		expect(transport.options).toMatchObject({
			command: "node", args: ["index.js"], cwd: path.join(cwd, "sub"), env: { KEY: "transient-secret", OTHER: "literal-secret" },
		});
		expect(result).toEqual({
			name: "local", status: "connected", latencyMs: expect.any(Number),
			tools: [{ name: "ping", description: "ping the server" }, { name: "info", description: "***: ***" }],
		});
		expect(probe.list).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
		expect(probe.closeClient).toHaveBeenCalledOnce();
		expect(probe.closeStdio).toHaveBeenCalledOnce();
		expect((await read("project")).mcpServers.local.env.KEY).toBe("${MCP_TEST_TOKEN}");
	});

	it("maps HTTP auth failures and closes the transport even if client cleanup fails", async () => {
		const probe = mockProbe();
		vi.stubEnv("MCP_TEST_TOKEN", "transient-secret");
		await save("user", { web: { url: "https://example.org", headers: { Authorization: "Bearer ${MCP_TEST_TOKEN}" } } });
		probe.connect.mockRejectedValueOnce(new McpAuthRequiredError(new Response(null, { status: 401 }), "private body"));
		probe.closeClient.mockRejectedValueOnce(new Error("close failure"));
		const result = await testMcpServer({ name: "web", scope: "user", cwd });
		expect(result).toMatchObject({ name: "web", status: "auth_required", tools: [] });
		expect(JSON.stringify(result)).not.toMatch(/transient-secret|private body/);
		const transport = probe.connect.mock.calls[0][0] as StreamableHttpTransport;
		expect(transport).toBeInstanceOf(StreamableHttpTransport);
		expect(transport.options.headers).toEqual({ Authorization: "Bearer transient-secret" });
		expect(probe.list).not.toHaveBeenCalled();
		expect(probe.closeClient).toHaveBeenCalledOnce();
		expect(probe.closeHttp).toHaveBeenCalledOnce();
	});

	it("redacts configured literals, interpolated values, URLs and API keys in errors", async () => {
		const probe = mockProbe();
		vi.stubEnv("MCP_TEST_TOKEN", "expanded-value");
		await save("user", { web: { url: "https://example.org", headers: { X: "literal-value", Authorization: "Bearer ${MCP_TEST_TOKEN}" } } });
		probe.list.mockRejectedValueOnce(new Error("failed literal-value expanded-value https://host/?token=hidden-query sk-0123456789abcdef"));
		const result = await testMcpServer({ name: "web", scope: "user", cwd });
		expect(result).toMatchObject({ status: "error", tools: [], error: expect.stringContaining("failed") });
		expect(result.error).not.toMatch(/literal-value|expanded-value|hidden-query|0123456789/);
		expect(probe.closeClient).toHaveBeenCalledOnce();
		expect(probe.closeHttp).toHaveBeenCalledOnce();
	});

	it.each(["connect", "list"] as const)("aborts a hanging %s at the 12-second deadline and releases both resources", async (stage) => {
		const probe = mockProbe();
		await save("user", { slow: { command: "node" } });
		vi.useFakeTimers();
		const started = Promise.withResolvers<void>();
		probe[stage].mockImplementation(() => {
			started.resolve();
			return new Promise<never>(() => {});
		});
		const pending = testMcpServer({ name: "slow", scope: "user", cwd });
		await started.promise;
		await vi.advanceTimersByTimeAsync(12_000);
		expect(await pending).toMatchObject({ status: "error", error: expect.stringContaining("超时"), latencyMs: 12_000 });
		if (stage === "list") expect(probe.list.mock.calls[0][0]?.signal?.aborted).toBe(true);
		else expect(probe.list).not.toHaveBeenCalled();
		expect(probe.closeClient).toHaveBeenCalledOnce();
		expect(probe.closeStdio).toHaveBeenCalledOnce();
	});

	it("does not execute !commands while listing or testing missing, invalid or untrusted project servers", async () => {
		const probe = mockProbe();
		const marker = path.join(cwd, "unexpected.txt");
		const bang = `!echo unexpected > "${marker}"`;
		await save("project", {
			bad: { command: 7 }, local: { command: "node", env: { KEY: bang } },
			web: { url: "https://example.org", headers: { Authorization: bang } },
		});
		await listMcpServers(cwd);
		state.trusted = false;
		for (const name of ["missing", "bad", "local", "web"]) {
			await expect(testMcpServer({ name, scope: "project", cwd })).rejects.toBeInstanceOf(BoundaryError);
		}
		await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
		expect(probe.connect).not.toHaveBeenCalled();
	});

	it("preserves oauth settings across upsert and exposes safe !command header refs with hasAuthHeader", async () => {
		await upsertMcpServer({
			name: "figma",
			scope: "user",
			transport: "http",
			url: "https://mcp.figma.com/mcp",
			oauth: { clientName: "Claude Code" },
		}, cwd);
		await upsertMcpServer({
			name: "figma",
			scope: "user",
			transport: "http",
			url: "https://mcp.figma.com/mcp",
			description: "Figma updated",
		}, cwd);
		await upsertMcpServer({
			name: "remote",
			scope: "user",
			transport: "http",
			url: "https://example.org/mcp/",
			headers: { Authorization: "!echo Bearer $(example-cli token)" },
		}, cwd);
		const { servers } = await listMcpServers(cwd);
		const figma = servers.find((server) => server.name === "figma");
		const remote = servers.find((server) => server.name === "remote");
		expect(figma).toMatchObject({ oauthClientName: "Claude Code", description: "Figma updated" });
		expect(figma?.hasAuthHeader).toBeUndefined();
		expect(remote).toMatchObject({
			hasAuthHeader: true,
			headerRefs: { Authorization: "!echo Bearer $(example-cli token)" },
		});
		expect((await read("user")).mcpServers.figma.oauth).toEqual({ clientName: "Claude Code" });
	});
});
