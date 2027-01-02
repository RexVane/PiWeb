import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMORY_TOOL_NAMES, type MemoryToolPayload } from "../src/lib/contracts/memory";
import { listMemories, readMemory, rememberMemory, undoMemory, updateMemory, updateMemoryConfig } from "../src/lib/memory-service";
import { createPiMemoryExtension, PI_MEMORY_TOOLS } from "../src/lib/pi-memory-extension";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

let root: string;
let cwd: string;
let agentDir: string;
const content = { title: "Build mode", description: "Use production mode", body: "# Context\nVerify this in the scripts." };
const target = { layer: "project", id: "build-mode" } as const;

beforeAll(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-memory-ext-")));
	cwd = path.join(root, "workspace");
	await fs.mkdir(cwd);
});

beforeEach(async () => {
	agentDir = await fs.mkdtemp(path.join(root, "agent-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
});

afterAll(async () => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	await recycleGeneratedFixture(root);
});

function setup() {
	const extension = createPiMemoryExtension({ cwd });
	const tools = new Map<string, ToolDefinition>();
	type Hook = (event: { systemPrompt: string }) => Promise<{ systemPrompt: string } | undefined>;
	const on = vi.fn<(type: string, handler: Hook) => void>();
	const confirm = vi.fn<(title: string, body: string) => Promise<boolean>>().mockResolvedValue(true);
	extension.factory({ on, registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool) } as unknown as ExtensionAPI);
	const start = on.mock.calls[0][1];
	const call = async (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
		const tool = tools.get(name);
		if (!tool) throw new Error(`Missing tool ${name}`);
		const result = await tool.execute("test", args, signal, undefined, { ui: { confirm } } as unknown as ExtensionToolContext);
		const first = result.content[0];
		if (first.type !== "text") throw new Error("Expected a text result");
		const payload = JSON.parse(first.text) as MemoryToolPayload;
		expect(result.details).toEqual(payload);
		expect(result.isError).toBe(!payload.ok);
		return payload;
	};
	return { extension, tools, on, start, confirm, call };
}

describe("PiWeb memory extension", () => {
	it("registers the catalog and rechecks the prompt and all five tools without reloading the extension", async () => {
		const { extension, tools, on, start, call, confirm } = setup();
		expect(extension.name).toBe("piweb-memory");
		expect(on).toHaveBeenCalledWith("before_agent_start", expect.any(Function));
		expect([...tools.keys()]).toEqual(Object.values(MEMORY_TOOL_NAMES));
		for (const definition of Object.values(PI_MEMORY_TOOLS)) expect(tools.get(definition.name)).toMatchObject(definition);
		expect([...tools.values()].filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name)).toEqual(["list_memories", "read_memory"]);
		const event = { systemPrompt: "Earlier extension guidance" };
		expect((await start(event))?.systemPrompt).toMatch(/^Earlier extension guidance\n\n<piweb-memory>/);
		await rememberMemory({ ...content, layer: "project", cwd });
		expect((await start(event))?.systemPrompt).toContain("[build-mode] Build mode");
		await updateMemoryConfig({ enabled: false });
		expect(await start(event)).toBeUndefined();
		for (const [op, name] of Object.entries(MEMORY_TOOL_NAMES)) {
			expect(await call(name)).toEqual({ ok: false, op, disabled: true, error: "Memory is disabled in PiWeb settings." });
		}
		expect(confirm).not.toHaveBeenCalled();
		await updateMemoryConfig({ enabled: true });
		expect(await call("list_memories")).toMatchObject({ ok: true, count: 1 });
	});

	it("limits searches and reads to the session workspace and global layer", async () => {
		const { call } = setup();
		const other = path.join(root, "other");
		await rememberMemory({ ...content, layer: "project", cwd });
		await rememberMemory({ ...content, layer: "project", cwd: other, body: "Unrelated workspace" });
		await rememberMemory({ ...content, layer: "global", title: "Global fact" });
		const list = await call("list_memories", { query: "VERIFY", cwd: other });
		expect(list).toMatchObject({ ok: true, op: "list", count: 2, entries: [target, { layer: "global", id: "global-fact" }] });
		expect(JSON.stringify(list)).not.toContain("scripts");
		expect(await call("list_memories", { offset: 1 })).toMatchObject({ count: 1, entries: [{ layer: "global" }] });
		expect(await call("list_memories", { layer: "project" })).toMatchObject({ count: 1, entries: [target] });
		expect(await call("read_memory", { ...target, cwd: other })).toEqual({ ok: true, op: "read", ...target, cwd, ...content });
		expect(await call("read_memory", { ...target, id: "unknown" })).toMatchObject({ ok: false, op: "read" });
	});

	it("emits complete before/after payloads and persistent undo tokens for each mutation", async () => {
		const { call, confirm } = setup();
		const created = await call("remember", { ...content, layer: "project" });
		expect(created).toEqual({ ok: true, op: "remember", ...target, cwd, ...content, before: null, after: content, undoToken: expect.any(String) });
		expect((await readMemory({ ...target, cwd }))?.updatedBy).toBe("pi");
		const revised = { ...content, title: "Preferred build" };
		const updated = await call("update_memory", { ...target, title: revised.title });
		expect(updated).toEqual({ ok: true, op: "update", ...target, cwd, ...revised, before: content, after: revised, undoToken: expect.any(String) });
		const forgotten = await call("forget_memory", target);
		expect(forgotten).toEqual({ ok: true, op: "forget", ...target, cwd, ...revised, before: revised, after: null, undoToken: expect.any(String) });
		expect(confirm).not.toHaveBeenCalled();
		expect(await undoMemory(forgotten.undoToken!)).toMatchObject({ undone: true, entry: revised });
	});

	it("asks before every write in confirm mode, and never writes rejected changes", async () => {
		const { call, confirm } = setup();
		await updateMemoryConfig({ writeMode: "confirm" });
		confirm.mockResolvedValue(false);
		expect(await call("remember", { layer: "project", ...content })).toMatchObject({ ok: true, op: "remember", layer: "project", title: content.title, rejected: true });
		expect((await listMemories({ cwd })).projects).toEqual([]);
		confirm.mockResolvedValueOnce(true);
		expect(await call("remember", { layer: "project", ...content })).toMatchObject({ ok: true, undoToken: expect.any(String) });
		const file = path.join(agentDir, "piweb-memories", "undo-history.json");
		const saved = await fs.readFile(file, "utf8");
		expect(await call("update_memory", { ...target, body: "New body" })).toEqual({ ok: true, op: "update", ...target, title: content.title, rejected: true });
		expect(confirm).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining("New body"));
		expect(await call("forget_memory", target)).toEqual({ ok: true, op: "forget", ...target, title: content.title, rejected: true });
		expect(await fs.readFile(file, "utf8")).toBe(saved);
		expect(await call("read_memory", target)).toMatchObject(content);
		expect(confirm).toHaveBeenCalledTimes(4);
	});

	it("does not show secrets in confirmation or overwrite edits made while the prompt is open", async () => {
		const { call, confirm } = setup();
		await updateMemoryConfig({ writeMode: "confirm" });
		const secret = "sk-" + "x".repeat(25);
		const error = await call("remember", { ...content, layer: "global", title: secret });
		expect(error.ok).toBe(false);
		expect(error.error).not.toContain(secret);
		expect(confirm).not.toHaveBeenCalled();
		await rememberMemory({ ...content, layer: "project", cwd });
		confirm.mockImplementationOnce(async () => {
			await updateMemory({ ...target, cwd, title: "User edit" });
			return true;
		});
		expect(await call("forget_memory", target)).toMatchObject({ ok: false });
		expect(await readMemory({ ...target, cwd })).toMatchObject({ title: "User edit" });
	});

	it("exposes the same memory tools through the real cold catalog and the Pi session loader", async () => {
		vi.stubEnv("PI_OFFLINE", "1");
		vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network disabled for memory extension tests"); }));
		await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always", compaction: { enabled: false } }));
		await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { local: {
			api: "openai-completions", baseUrl: "https://test.invalid/v1", apiKey: "fixture",
			models: [{ id: "alpha", name: "Alpha", contextWindow: 4096, maxTokens: 512 }],
		} } }));
		const manager = await import("../src/lib/agent-manager");
		const { sessionPath } = await manager.createNewSession(cwd, { provider: "local", modelId: "alpha" });
		const managed = manager.getManaged(sessionPath);
		try {
			const cold = await manager.buildSnapshot(managed);
			const session = await manager.ensureSession(managed);
			const expected = expect.arrayContaining(Object.values(MEMORY_TOOL_NAMES));
			expect(cold.tools.active).toEqual(expected);
			expect(session.getActiveToolNames()).toEqual(expected);
			const { systemPromptOptions } = await session.extensionRunner.emitBeforeAgentStart(
				{ messageType: "user", prompt: "hello" }, { cwd, forceSystemPrompt: "Prior guidance" },
			);
			expect(systemPromptOptions.forceSystemPrompt).toMatch(/^Prior guidance[\s\S]*terminal_run[\s\S]*<piweb-memory>/);
		} finally { await manager.disposeSession(managed); }
	});
});
