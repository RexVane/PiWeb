import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { WebEvent } from "../src/lib/types";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

vi.mock("../src/lib/growth-tracker", () => ({
	GROWTH_TRACKER_VERSION: 1,
	createGrowthTracker: () => ({ version: 1, prepare: async () => {}, onEvent: () => {}, getError: () => null, dispose: () => {} }),
}));

let root: string;
let manager: typeof import("../src/lib/agent-manager");
let pi: typeof import("../src/lib/pi");
let catalog: typeof import("../src/lib/models-service");
const managed: import("../src/lib/agent-manager").Managed[] = [];
const provider = (host: string) => ({
	baseUrl: `https://${host}.invalid/v1`, api: "openai-completions", apiKey: `${host}-key`,
	models: [{ id: "probe", name: "Probe", reasoning: false, input: ["text"], contextWindow: 4096, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
});

beforeAll(async () => {
	// Canonical root: pi keys resource loaders by realpath, and Windows temp dirs may be
	// spelled with an 8.3 short name (`...\RUNNER~1\...`).
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-provider-isolation-")));
	const agentDir = path.join(root, "agent");
	await fs.mkdir(agentDir);
	await fs.writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always", compaction: { enabled: false } }));
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("PI_OFFLINE", "1");
	vi.stubGlobal("fetch", vi.fn(() => { throw new Error("network forbidden"); }));
	vi.resetModules();
	pi = await import("../src/lib/pi");
	manager = await import("../src/lib/agent-manager");
	catalog = await import("../src/lib/models-service");
});
afterAll(async () => {
	for (const m of managed) await manager.disposeSessionPath(m.sessionPath);
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await recycleGeneratedFixture(root);
});

async function create(name: string, extension?: string) {
	const cwd = path.join(root, name);
	await fs.mkdir(path.join(cwd, ".pi", "extensions"), { recursive: true });
	const file = path.join(cwd, ".pi", "extensions", "provider.js");
	if (extension) await fs.writeFile(file, extension);
	const { sessionPath } = await manager.createNewSession(cwd);
	const m = manager.getManaged(sessionPath);
	managed.push(m);
	return { m, session: await manager.ensureSession(m), file };
}

describe("session model provider isolation", () => {
	it("keeps project providers, same-name overrides and model selection within the owning session", async () => {
		const extension = (host: string) => `export default pi => pi.registerProvider('audit-provider', ${JSON.stringify(provider(host))});`;
		const a = await create("a", extension("a"));
		const b = await create("b", extension("b"));
		const c = await create("c");
		const shared = await pi.getModelRuntime();
		expect(a.session.modelRuntime).not.toBe(b.session.modelRuntime);
		expect(shared.getModel("audit-provider", "probe")).toBeUndefined();
		expect(c.session.modelRuntime.getModel("audit-provider", "probe")).toBeUndefined();
		expect(a.session.modelRuntime.getModel("audit-provider", "probe")?.baseUrl).toBe("https://a.invalid/v1");
		expect(b.session.modelRuntime.getModel("audit-provider", "probe")?.baseUrl).toBe("https://b.invalid/v1");
		expect(await manager.execute(a.m, { cmd: "setModel", provider: "audit-provider", modelId: "probe" })).toMatchObject({ ok: true });
		expect(await manager.execute(c.m, { cmd: "setModel", provider: "audit-provider", modelId: "probe" })).toMatchObject({ ok: false });
		expect((await catalog.listModelsForPiWeb(a.session.modelRuntime)).models.find((m) => m.provider === "audit-provider")?.baseUrl).toBe("https://a.invalid/v1");
		expect((await catalog.listModelsForPiWeb(b.session.modelRuntime)).models.find((m) => m.provider === "audit-provider")?.baseUrl).toBe("https://b.invalid/v1");
		expect((await catalog.listModelsForPiWeb(c.session.modelRuntime)).models.some((m) => m.provider === "audit-provider")).toBe(false);
		await fs.writeFile(a.file, "export default pi => {};");
		await a.session.reload();
		expect(a.session.modelRuntime.getModel("audit-provider", "probe")).toBeUndefined();
		expect(b.session.modelRuntime.getModel("audit-provider", "probe")?.baseUrl).toBe("https://b.invalid/v1");
		b.session.modelRuntime.unregisterProvider("audit-provider");
		expect(shared.getRegisteredProviderIds()).not.toContain("audit-provider");
	});

	it("refreshes shared model configuration without replacing or leaking session overrides", async () => {
		const file = path.join(process.env.PI_CODING_AGENT_DIR!, "models.json");
		await fs.writeFile(file, JSON.stringify({ providers: { stored: provider("old") } }));
		await pi.refreshModelRuntime();
		const a = await create("config-a", `export default pi => pi.registerProvider('private-a', ${JSON.stringify(provider("a"))});`);
		const b = await create("config-b");
		const before = a.session.modelRuntime;
		await fs.writeFile(file, JSON.stringify({ providers: { stored: provider("new") } }));
		await pi.refreshModelRuntime();
		expect(a.session.modelRuntime).toBe(before);
		for (const session of [a.session, b.session]) {
			expect(session.modelRuntime.getModel("stored", "probe")?.baseUrl).toBe("https://new.invalid/v1");
		}
		expect(a.session.modelRuntime.getModel("private-a", "probe")).toBeDefined();
		expect(b.session.modelRuntime.getModel("private-a", "probe")).toBeUndefined();
		await fs.writeFile(file, JSON.stringify({ providers: {} }));
		await pi.refreshModelRuntime();
		expect(a.session.modelRuntime.getModel("stored", "probe")).toBeUndefined();
		expect(b.session.modelRuntime.getModel("stored", "probe")).toBeUndefined();
	});

	it("removes native and virtual extension registrations on reload without altering another session", async () => {
		const a = await create("native-a");
		const b = await create("native-b");
		const builtin = a.session.modelRuntime.getProvider("anthropic")!;
		a.session.modelRuntime.registerNativeProvider({ ...builtin, id: "native-private", getModels: () => [] });
		a.session.modelRuntime.registerVirtualModel({ provider: "virtual-private", id: "route", name: "Private route", route: () => { throw new Error("not called"); } });
		expect(a.session.modelRuntime.getRegisteredProviderIds()).toContain("native-private");
		expect(a.session.modelRuntime.getModel("virtual-private", "route")).toBeDefined();
		expect(b.session.modelRuntime.getProvider("native-private")).toBeUndefined();
		expect(b.session.modelRuntime.getModel("virtual-private", "route")).toBeUndefined();
		await pi.refreshModelRuntime();
		expect(a.session.modelRuntime.getModel("virtual-private", "route")).toBeDefined();
		await a.session.reload();
		expect(a.session.modelRuntime.getProvider("native-private")).toBeUndefined();
		expect(a.session.modelRuntime.getModel("virtual-private", "route")).toBeUndefined();
	});

	it("retains persisted remote models and removes deleted builtin overrides on refresh", async () => {
		const shared = await pi.getModelRuntime();
		const base = shared.getModels("anthropic")[0];
		const agentDir = process.env.PI_CODING_AGENT_DIR!;
		const remote = { ...base, id: "audit-remote", name: "Remote model", contextWindow: 123456 };
		const cached = { models: [remote], lastModified: Date.now() + 86400000, checkedAt: Date.now(), etag: '"audit"' };
		await fs.writeFile(path.join(agentDir, "models-store.json"), JSON.stringify({ anthropic: cached }));
		await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { anthropic: { modelOverrides: { [base.id]: { contextWindow: 12345 } } } } }));
		await pi.refreshModelRuntime();
		const a = await create("remote-a");
		expect(a.session.modelRuntime.getModel("anthropic", "audit-remote")?.contextWindow).toBe(123456);
		expect(a.session.modelRuntime.getModel("anthropic", base.id)?.contextWindow).toBe(12345);
		await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {} }));
		await pi.refreshModelRuntime();
		expect(a.session.modelRuntime.getModel("anthropic", base.id)?.contextWindow).toBe(base.contextWindow);
		expect(a.session.modelRuntime.getModel("anthropic", "audit-remote")?.contextWindow).toBe(123456);
		await a.session.reload();
		expect(a.session.modelRuntime.getModel("anthropic", "audit-remote")?.contextWindow).toBe(123456);
		expect(JSON.parse(await fs.readFile(path.join(agentDir, "models-store.json"), "utf8"))).toEqual({ anthropic: cached });
	});

	it("serves only the requested session's model catalog and validates the session boundary", async () => {
		const a = await create("api-a", `export default pi => pi.registerProvider('api-private', ${JSON.stringify(provider("api"))});`);
		const b = await create("api-b");
		const { GET } = await import("../src/app/api/models/route");
		const list = async (query: string) => {
			const result = await GET(new Request(`http://localhost/api/models?${query}`));
			return { status: result.status, body: await result.json() };
		};
		const first = await list(`session=${pi.encodeSessionId(a.m.sessionPath)}`);
		expect(first.status).toBe(200);
		expect(first.body.data.models.some((m: { provider: string }) => m.provider === "api-private")).toBe(true);
		expect((await list(`session=${pi.encodeSessionId(b.m.sessionPath)}`)).body.data.models.some((m: { provider: string }) => m.provider === "api-private")).toBe(false);
		expect((await list("full=1")).body.data.models.some((m: { provider: string }) => m.provider === "api-private")).toBe(false);
		expect((await list(`session=${pi.encodeSessionId(path.join(root, "outside.jsonl"))}`)).status).toBe(400);
	});

	it("discovers a workspace's providers without starting a session or consuming its discovery queue", async () => {
		const cwd = path.join(root, "catalog-workspace");
		await fs.mkdir(path.join(cwd, ".pi", "extensions"), { recursive: true });
		await fs.writeFile(path.join(cwd, ".pi", "extensions", "provider.js"), `export default pi => {
			pi.registerProvider('workspace-private', ${JSON.stringify(provider("workspace"))});
			pi.on('session_start', () => { throw new Error('catalog must not start a session'); });
		};`);
		const { GET } = await import("../src/app/api/models/route");
		const read = async () => {
			const result = await GET(new Request(`http://localhost/api/models?cwd=${encodeURIComponent(cwd)}`));
			expect(result.status).toBe(200);
			return result.json();
		};
		for (let i = 0; i < 2; i += 1) {
			expect((await read()).data.models.some((model: { provider: string }) => model.provider === "workspace-private")).toBe(true);
		}
		expect((await pi.getModelRuntime()).getProvider("workspace-private")).toBeUndefined();
		expect(pi.getResourceLoader(cwd).getExtensions().runtime.pendingProviderRegistrations).toHaveLength(1);
		expect((await catalog.listWorkspaceModelsForPiWeb(path.join(root, "api-b"))).models.some((model) => model.provider === "workspace-private")).toBe(false);
	});

	it("applies model and thinking in one createNewSession call and rejects invalid options", async () => {
		const agentDir = process.env.PI_CODING_AGENT_DIR!;
		await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { stored: provider("one") } }));
		await pi.refreshModelRuntime();

		const cwd = path.join(root, "single-rtt");
		await fs.mkdir(cwd, { recursive: true });
		await expect(manager.createNewSession(cwd, { provider: "stored" } as any)).rejects.toThrow();

		const { sessionPath, setupApplied } = await manager.createNewSession(cwd, {
			provider: "stored",
			modelId: "probe",
			thinking: "off",
		});
		expect(setupApplied).toBe(true);
		const m = manager.getManaged(sessionPath);
		managed.push(m);

		const snapshot = await manager.buildSnapshot(m);
		expect(snapshot.model).toMatchObject({ provider: "stored", id: "probe" });
		expect(snapshot.thinkingLevel).toBe("off");
	});

	it("preserves pre-selected model and thinking level across ensureSession cold start even when settings specify another default", async () => {
		const agentDir = process.env.PI_CODING_AGENT_DIR!;
		const settingsFile = path.join(agentDir, "settings.json");
		const originalSettings = await fs.readFile(settingsFile, "utf8");
		try {
			await fs.writeFile(path.join(agentDir, "models.json"), JSON.stringify({
				providers: {
					"default-provider": {
						baseUrl: "https://default.invalid/v1",
						api: "openai-completions",
						apiKey: "default-key",
						models: [{ id: "default-model", name: "Default", reasoning: true, input: ["text"], contextWindow: 4096, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
					},
					"selected-provider": {
						baseUrl: "https://selected.invalid/v1",
						api: "openai-completions",
						apiKey: "selected-key",
						models: [
							{ id: "selected-model", name: "Selected", reasoning: true, input: ["text"], contextWindow: 4096, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
							{ id: "switched-model", name: "Switched", reasoning: true, input: ["text"], contextWindow: 4096, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
						],
					},
				},
			}));
			await fs.writeFile(settingsFile, JSON.stringify({
				defaultProjectTrust: "always",
				compaction: { enabled: false },
				defaultProvider: "default-provider",
				defaultModel: "default-model",
				defaultThinkingLevel: "xhigh",
			}));
			await pi.refreshModelRuntime();

			const cwd = path.join(root, "cold-model-preserve");
			await fs.mkdir(cwd, { recursive: true });
			const { sessionPath } = await manager.createNewSession(cwd, {
				provider: "selected-provider",
				modelId: "selected-model",
				thinking: "high",
			});
			const m = manager.getManaged(sessionPath);
			managed.push(m);
			const session = await manager.ensureSession(m);
			expect(session.model).toMatchObject({ provider: "selected-provider", id: "selected-model" });
			expect(session.thinkingLevel).toBe("high");
			const events: WebEvent[] = [];
			manager.observeManagedEvents(m, (event) => events.push(event));
			const select = (modelId: string) => manager.execute(m, { cmd: "setModel", provider: "selected-provider", modelId });
			expect(await select("missing-model")).toMatchObject({ ok: false });
			expect(await select("selected-model")).toMatchObject({ ok: true });
			expect(await Promise.all([select("switched-model"), select("selected-model")])).toMatchObject([{ ok: true }, { ok: true }]);
			const changes = events.flatMap((event) => event.type === "message" && event.message.role === "modelChange" ? [event.message] : []);
			expect(changes).toEqual([]);
			expect((await manager.buildSnapshot(m)).messages.filter((message) => message.role === "modelChange")).toEqual(changes);

			const coldSwitched = await manager.createNewSession(cwd, { provider: "selected-provider", modelId: "selected-model" });
			const m2 = manager.getManaged(coldSwitched.sessionPath);
			managed.push(m2);
			expect(await manager.execute(m2, { cmd: "setModel", provider: "selected-provider", modelId: "switched-model" })).toMatchObject({ ok: true });
			expect(await manager.execute(m2, { cmd: "setThinkingLevel", level: "medium" })).toMatchObject({ ok: true });
			expect(m2.session).toBeNull();
			const coldChanges = (await manager.buildSnapshot(m2)).messages.filter((message) => message.role === "modelChange");
			expect(coldChanges).toEqual([]);
			expect(m2.pendingModelChange).toMatchObject({ from: { name: "Selected" }, to: { name: "Switched" } });
			const session2 = await manager.ensureSession(m2);
			expect(session2.model).toMatchObject({ provider: "selected-provider", id: "switched-model" });
			expect(session2.thinkingLevel).toBe("medium");
			expect(m2.pendingModelChange).toMatchObject({ from: { name: "Selected" }, to: { name: "Switched" } });
			expect((await manager.buildSnapshot(m2)).messages.filter((message) => message.role === "modelChange")).toEqual(coldChanges);
		} finally {
			await fs.writeFile(settingsFile, originalSettings);
		}
	});
});

describe("deferred model timeline", () => {
	beforeAll(async () => {
		const config = provider("timeline");
		config.models = ["A", "B", "C"].map((id) => ({ ...config.models[0], id, name: id }));
		await fs.writeFile(path.join(process.env.PI_CODING_AGENT_DIR!, "models.json"), JSON.stringify({ providers: { timeline: config } }));
		await pi.refreshModelRuntime();
	});

	async function timeline(name: string) {
		const cwd = path.join(root, name);
		await fs.mkdir(path.join(cwd, ".pi", "extensions"), { recursive: true });
		await fs.writeFile(path.join(cwd, ".pi", "extensions", "input.js"), [
			"export default pi => {",
			"  pi.registerCommand('skip', { handler: async () => {} });",
			"  pi.on('input', event => event.text === 'handled' ? { action: 'handled' } : undefined);",
			"}",
		].join("\n"));
		const { sessionPath } = await manager.createNewSession(cwd, { provider: "timeline", modelId: "A" });
		return openTimeline(sessionPath);
	}

	function openTimeline(sessionPath: string) {
		const m = manager.getManaged(sessionPath);
		managed.push(m);
		const changes: WebEvent[] = [];
		manager.observeManagedEvents(m, (event) => {
			if (event.type === "message" && event.message.role === "modelChange") changes.push(event);
		});
		const select = (modelId: string) => manager.execute(m, { cmd: "setModel", provider: "timeline", modelId });
		const entries = () => m.sm.getBranch().filter((entry) => entry.type === "custom" && entry.customType === "piweb-model-change");
		const start = async (useTool = false) => {
			const session = await manager.ensureSession(m);
			session.agent.streamFunction = (model) => {
				const stream = createAssistantMessageEventStream();
				const message: AssistantMessage = {
					role: "assistant", content: [{ type: "text", text: "done" }], timestamp: Date.now(), stopReason: "stop",
					api: model.api, provider: model.provider, model: model.id,
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				};
				if (useTool) {
					useTool = false;
					message.content = [{ type: "toolCall", id: "read1", name: "read", arguments: { path: ".pi/extensions/input.js" } }];
					message.stopReason = "toolUse";
				}
				stream.push({ type: "done", reason: message.stopReason === "toolUse" ? "toolUse" : "stop", message });
				return stream;
			};
			return session;
		};
		const send = async () => {
			expect(await manager.execute(m, { cmd: "prompt", text: "send" })).toMatchObject({ ok: true });
			await m.session!.waitForIdle();
		};
		return { m, changes, entries, select, start, send };
	}

	it.each(["B", "C", "A"])("uses the last reply after reopening an idle A → B selection and sending with %s", async (target) => {
		const original = await timeline("timeline-reopen-" + target);
		await original.start();
		await original.send();
		expect(await original.select("B")).toMatchObject({ ok: true });
		expect(original.entries()).toEqual([]);
		await manager.disposeSessionPath(original.m.sessionPath);

		const reopened = openTimeline(original.m.sessionPath);
		expect(reopened.m.pendingModelChange).toBeUndefined();
		const session = await reopened.start();
		expect(session.model?.id).toBe("B");
		if (target !== "B") expect(await reopened.select(target)).toMatchObject({ ok: true });
		await reopened.send();
		expect(reopened.entries()).toMatchObject(target === "A" ? [] : [{ data: { from: { id: "A" }, to: { id: target } } }]);
		expect(reopened.m.pendingModelChange).toBeUndefined();
	});

	it.each(["A", "B", "C"])("closes, reuses or supersedes a dangling legacy A → B notice when sending with %s", async (target) => {
		const { m, entries, select, start, send } = await timeline("timeline-tail-" + target);
		await start();
		await send();
		const model = (id: string) => ({ id, name: id, provider: "timeline" });
		const legacy = { from: model("A"), to: model("B") };
		m.sm.appendCustomEntry("piweb-model-change", legacy);
		expect(await select(target)).toMatchObject({ ok: true });
		await send();
		const expected = [legacy];
		if (target !== "B") expected.push({ from: model(target === "A" ? "B" : "A"), to: model(target) });
		expect(entries()).toMatchObject(expected.map((data) => ({ data })));
		expect(m.pendingModelChange).toBeUndefined();
	});

	it("uses the selection before an interrupted user message rather than a later idle selection", async () => {
		const { m, entries, select, start, send } = await timeline("timeline-interrupted");
		m.sm.appendModelChange("timeline", "B");
		m.sm.appendMessage({ role: "user", content: "中断", timestamp: Date.now() });
		m.sm.appendModelChange("timeline", "A");
		await start();
		expect(await select("C")).toMatchObject({ ok: true });
		await send();
		expect(entries()).toMatchObject([{ data: { from: { id: "B" }, to: { id: "C" } } }]);
	});

	it("keeps the virtual selection across physical responses and when switching away", async () => {
		const { entries, select, start, send } = await timeline("timeline-virtual");
		const session = await start();
		session.modelRuntime.registerVirtualModel({
			provider: "timeline", id: "router", name: "Router",
			route: () => ({ model: session.modelRuntime.getModel("timeline", "B")!, thinkingLevel: "off" }),
		});
		expect(await select("router")).toMatchObject({ ok: true });
		await send();
		await send();
		expect(session.routedModel?.model.id).toBe("B");
		expect(await select("C")).toMatchObject({ ok: true });
		await send();
		expect(entries()).toMatchObject([
			{ data: { from: { id: "A" }, to: { id: "router" } } },
			{ data: { from: { id: "router", name: "Router" }, to: { id: "C" } } },
		]);
	});

	it("does not consume a pending switch when the old request delivers its first frame late", async () => {
		const { m, entries, select, start, send } = await timeline("timeline-late");
		const session = await start();
		const stream = session.agent.streamFunction;
		session.agent.streamFunction = async (...args) => {
			session.agent.streamFunction = stream;
			await select("B");
			return stream(...args);
		};
		await send();
		expect(entries()).toEqual([]);
		expect(m.pendingModelChange).toMatchObject({ from: { id: "A" }, to: { id: "B" } });
		await send();
		expect(entries()).toMatchObject([{ data: { from: { id: "A" }, to: { id: "B" } } }]);
	});

	it("publishes the switch after the tool result and before the next assistant starts in the same turn", async () => {
		const { m, entries, select, start, send } = await timeline("timeline-tools");
		const session = await start(true);
		const events: string[] = [];
		manager.observeManagedEvents(m, (event) => {
			if (event.type === "message") events.push(`${event.message.role}:${event.phase}`);
		});
		session.agent.afterToolCall = async () => {
			await select("B");
			await select("C");
			return undefined;
		};
		await send();
		expect(entries()).toMatchObject([{ data: { from: { id: "A" }, to: { id: "C" } } }]);
		expect(events.filter((event) => ["assistant:start", "modelChange:end", "toolResult:end"].includes(event)))
			.toEqual(["assistant:start", "toolResult:end", "modelChange:end", "assistant:start"]);
		expect(m.sm.getBranch().flatMap((entry) => entry.type === "message" && entry.message.role === "assistant"
			? [entry.message.model] : entry.type === "custom" && entry.customType === "piweb-model-change" ? ["change"] : []))
			.toEqual(["A", "change", "C"]);
		expect(m.pendingModelChange).toBeUndefined();
		await send();
		expect(entries()).toHaveLength(1);
	});

	it("keeps A → B → C silent until acceptance, then records A → C once before the user message", async () => {
		const { m, changes, entries, select, start } = await timeline("timeline-cold");
		expect(await Promise.all([select("B"), select("C")])).toMatchObject([{ ok: true }, { ok: true }]);
		expect(m.session).toBeNull();
		expect(entries()).toEqual([]);
		expect(changes).toEqual([]);
		const session = await start();
		expect(session.model?.id).toBe("C");
		expect(await manager.execute(m, { cmd: "prompt", text: " " })).toMatchObject({ ok: false });
		expect(await manager.execute(m, { cmd: "sendQueueNow" })).toMatchObject({ data: { skipped: true } });
		expect(await manager.execute(m, { cmd: "prompt", text: "/skip" })).toMatchObject({ data: { command: true } });
		await vi.waitFor(() => expect(m.commandRunning).toBe(false));
		expect(await manager.execute(m, { cmd: "prompt", text: "handled" })).toMatchObject({ ok: true });
		const reject = vi.spyOn(session, "prompt").mockRejectedValueOnce(new Error("preflight rejected"));
		expect(await manager.execute(m, { cmd: "prompt", text: "rejected" })).toMatchObject({ ok: false });
		reject.mockRestore();
		expect(entries()).toEqual([]);
		expect(changes).toEqual([]);
		for (const text of ["send", "again"]) {
			expect(await manager.execute(m, { cmd: "prompt", text })).toMatchObject({ ok: true });
			await session.waitForIdle();
		}
		const change = { from: { provider: "timeline", id: "A" }, to: { provider: "timeline", id: "C" } };
		expect(changes).toMatchObject([{ message: { modelChange: change } }]);
		expect(entries()).toMatchObject([{ data: change }]);
		expect(m.pendingModelChange).toBeUndefined();
		const snapshot = await manager.buildSnapshot(m);
		expect(snapshot.messages.filter((item) => item.role === "modelChange" || item.role === "user").map((item) => item.role))
			.toEqual(["modelChange", "user", "user"]);
	});

	it("discards a warm A → B → A round trip even after sending", async () => {
		const { m, changes, entries, select, start } = await timeline("timeline-warm");
		const session = await start();
		expect(await Promise.all([select("B"), select("A")])).toMatchObject([{ ok: true }, { ok: true }]);
		expect(await manager.execute(m, { cmd: "prompt", text: "send" })).toMatchObject({ ok: true });
		await session.waitForIdle();
		expect(changes).toEqual([]);
		expect(entries()).toEqual([]);
	});

	it("merges cycling with a warm selection and flushes on immediate queue submission", async () => {
		const { m, changes, entries, select, start } = await timeline("timeline-immediate");
		const session = await start();
		session.setScopedModels(["A", "B", "C"].map((id) => ({ model: session.modelRuntime.getModel("timeline", id)! })));
		expect(await manager.execute(m, { cmd: "cycleModel" })).toMatchObject({ ok: true, data: { model: "B" } });
		expect(await select("C")).toMatchObject({ ok: true });
		expect(entries()).toEqual([]);
		await session.followUp("queued");
		expect(await manager.execute(m, { cmd: "sendQueueNow" })).toMatchObject({ ok: true });
		await session.waitForIdle();
		expect(changes).toHaveLength(1);
		expect(entries()).toMatchObject([{ data: { from: { id: "A" }, to: { id: "C" } } }]);
	});

	it.each(["steer", "followUp"] as const)("flushes only when Pi queues a real %s message", async (cmd) => {
		const { m, entries, select, start } = await timeline("timeline-" + cmd);
		const session = await start();
		expect(await select("B")).toMatchObject({ ok: true });
		expect(await manager.execute(m, { cmd, text: "idle" })).toMatchObject({ ok: false });
		const streaming = vi.spyOn(session, "isStreaming", "get").mockReturnValue(true);
		try {
			expect(await manager.execute(m, { cmd, text: "  " })).toMatchObject({ ok: false });
			expect(await manager.execute(m, { cmd, text: "/skip" })).toMatchObject({ ok: false });
			expect(await manager.execute(m, { cmd, text: "handled" })).toMatchObject({ ok: true });
			expect(entries()).toEqual([]);
			expect(await manager.execute(m, { cmd, text: "accepted" })).toMatchObject({ ok: true });
			expect(entries()).toMatchObject([{ data: { from: { id: "A" }, to: { id: "B" } } }]);
		} finally {
			streaming.mockRestore();
			session.clearQueue();
		}
	});
});

describe("model event display name and editAndResend resync", () => {
	it("includes the model display name in warm and cold setModel events", async () => {
		const extension = `export default pi => pi.registerProvider('audit-provider', ${JSON.stringify(provider("model-name"))});`;
		const warm = await create("model-name-warm", extension);
		const warmEvents: WebEvent[] = [];
		manager.observeManagedEvents(warm.m, (event) => warmEvents.push(event));
		expect(await manager.execute(warm.m, { cmd: "setModel", provider: "audit-provider", modelId: "probe" })).toMatchObject({ ok: true });
		expect(warmEvents.filter((event) => event.type === "model").at(-1)).toMatchObject({ provider: "audit-provider", model: "probe", name: "Probe" });

		// 冷会话走 selectModel 的冷启动分支：不启动 agent 也要带上模型显示名
		const cwd = path.join(root, "model-name-cold");
		await fs.mkdir(path.join(cwd, ".pi", "extensions"), { recursive: true });
		await fs.writeFile(path.join(cwd, ".pi", "extensions", "provider.js"), extension);
		const { sessionPath } = await manager.createNewSession(cwd);
		const cold = manager.getManaged(sessionPath);
		managed.push(cold);
		const coldEvents: WebEvent[] = [];
		manager.observeManagedEvents(cold, (event) => coldEvents.push(event));
		expect(await manager.execute(cold, { cmd: "setModel", provider: "audit-provider", modelId: "probe" })).toMatchObject({ ok: true });
		expect(cold.session).toBeNull();
		expect(coldEvents.find((event) => event.type === "model")).toMatchObject({ provider: "audit-provider", model: "probe", name: "Probe" });
	});

	function editFixture(prompt: (text: string, options: any) => Promise<void>) {
		// 假会话也要带工具 API：applySessionTools 会读 getAllTools / getActiveToolNames 并写回激活集
		const tools = ["read", "bash", "edit"].map((name) => ({ name, execute: vi.fn(async () => ({ content: [] })) }));
		const session = {
			agent: { state: { tools } },
			prompt: vi.fn(prompt),
			navigateTree: vi.fn(async () => ({ cancelled: false })),
			isStreaming: false,
			isIdle: true,
			getAllTools: () => tools,
			getActiveToolNames: () => tools.map((tool) => tool.name),
			setActiveToolsByName: vi.fn(),
			extensionRunner: { getCommand: () => undefined },
		};
		const m = {
			session, creating: null, disposed: false, promptSubmitting: false, runActive: false,
			resourceReloading: false, resourceReloadPending: false, cwd: "/edit-resend", sessionPath: "/edit-resend/session.jsonl",
			seq: 0, buffer: [], subscribers: new Set(), lastActive: 0,
			requestedTools: new Set<string>(),
			ledger: { entries: [], statsVersion: 0, onEvent: () => {}, drainDirty: () => [] },
			messageIds: new WeakMap(),
			growth: { version: 1, prepare: vi.fn(async () => {}), onEvent: () => {} },
		} as unknown as import("../src/lib/agent-manager").Managed;
		const events = () => m.buffer.map((frame) => JSON.parse(frame.json) as WebEvent);
		return { m, session, events };
	}

	it("publishes resync when editAndResend rejects the follow-up prompt after navigating the tree", async () => {
		const { m, session, events } = editFixture(async (_text, options) => {
			options.preflightResult(false);
			throw new Error("provider down");
		});
		const result = await manager.execute(m, { cmd: "editAndResend", entryId: "entry-1", text: "改过的内容" });
		expect(result).toEqual({ ok: false, error: "provider down" });
		expect(session.navigateTree).toHaveBeenCalledWith("entry-1");
		expect(events().filter((event) => event.type === "resync")).toHaveLength(1);
		expect(m.promptSubmitting).toBe(false);
	});

	it("publishes resync when editAndResend throws after navigating the tree", async () => {
		const { m, events } = editFixture(() => {
			throw new Error("boom");
		});
		const result = await manager.execute(m, { cmd: "editAndResend", entryId: "entry-2", text: "再改一次" });
		expect(result).toEqual({ ok: false, error: "boom" });
		expect(events().filter((event) => event.type === "resync")).toHaveLength(1);
	});

	it("does not publish resync when editAndResend succeeds or navigation is cancelled", async () => {
		const ok = editFixture(async (_text, options) => {
			options.preflightResult(true);
		});
		expect(await manager.execute(ok.m, { cmd: "editAndResend", entryId: "entry-3", text: "正常重发" })).toEqual({ ok: true, data: { accepted: true } });
		expect(ok.events().some((event) => event.type === "resync")).toBe(false);

		const cancelled = editFixture(async () => {});
		cancelled.session.navigateTree.mockResolvedValueOnce({ cancelled: true } as never);
		expect(await manager.execute(cancelled.m, { cmd: "editAndResend", entryId: "entry-4", text: "取消" })).toEqual({ ok: false, error: "edit cancelled" });
		expect(cancelled.session.prompt).not.toHaveBeenCalled();
		expect(cancelled.events().some((event) => event.type === "resync")).toBe(false);
	});
});
