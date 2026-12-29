import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

let dir: string;
let route: typeof import("../src/app/api/models/route");
let pi: typeof import("../src/lib/pi");
const custom = {
	providers: {
		localtest: {
			api: "openai-completions", baseUrl: "https://models.invalid/v1", apiKey: "fixture-only",
			models: [{ id: "chat", name: "Chat", reasoning: true, input: ["text", "image"], contextWindow: 123456,
				maxTokens: 23456, thinkingLevelMap: { low: null, xhigh: "xhigh" } }],
		},
	},
};
const read = (query: string, headers?: HeadersInit) => route.GET(new Request("http://localhost/api/models?" + query, { headers }));
const setHidden = (hidden: unknown, providerId = "anthropic") => route.POST(new Request("http://localhost/api/models", {
	method: "POST", body: JSON.stringify({ action: "setEnvironmentProviderHidden", providerId, hidden }),
}));

beforeAll(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), "piweb-env-provider-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", dir);
	vi.stubEnv("PI_OFFLINE", "1");
	vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "fixture-environment-only");
	vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected network request"); }));
	await fs.writeFile(path.join(dir, "models.json"), JSON.stringify(custom));
	await fs.writeFile(path.join(dir, "auth.json"), "{}");
	await fs.writeFile(path.join(dir, "settings.json"), JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-opus-5-5" }));
	vi.resetModules();
	pi = await import("../src/lib/pi");
	route = await import("../src/app/api/models/route");
});
afterAll(async () => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	await recycleGeneratedFixture(dir);
});

it("keeps the complete SDK catalog and sends only each view's data, including exact picker capabilities", async () => {
	const full = (await (await read("custom=1")).json()).data;
	const settings = (await (await read("view=settings")).json()).data;
	expect(full.models.length).toBeGreaterThan(100);
	expect(settings.models).toBeUndefined();
	expect(settings.customProviders).toEqual(full.customProviders);
	expect(settings.catalogModelIds).toEqual(full.catalogModelIds);
	expect(settings.thinkingProbePending).toBe(false);
	expect(settings.providers).toContainEqual(expect.objectContaining({
		id: "anthropic", authSource: "environment", usageSupported: false, keyManaged: false,
	}));
	expect(JSON.stringify(settings)).not.toContain("fixture-environment-only");
	expect(JSON.stringify(settings)).not.toContain("fixture-only");
	const usage = (await (await read("view=usage")).json()).data;
	expect(Object.keys(usage)).toEqual(["providers"]);
	expect(usage.providers.some((p: object) => "baseUrl" in p)).toBe(false);
	const response = await read("view=picker");
	const picker = (await response.json()).data;
	expect(picker.providers.every((p: { authReady: boolean }) => p.authReady)).toBe(true);
	const ready = new Set(picker.providers.map((p: { id: string }) => p.id));
	const available = full.models.filter((m: { provider: string }) => ready.has(m.provider));
	expect(picker.models.length).toBe(available.length);
	for (const [i, model] of picker.models.entries()) expect(available[i]).toMatchObject(model);
	expect(picker.models).toContainEqual(expect.objectContaining({
		provider: "localtest", id: "chat", contextWindow: 123456, reasoning: true, input: ["text", "image"],
		thinkingLevels: ["off", "minimal", "medium", "high", "xhigh"],
	}));
	expect((await read("view=picker", { "If-None-Match": response.headers.get("ETag")! })).status).toBe(304);
});

it("excludes only auto-discovered providers from PiWeb and restores them across runtimes without changing Pi files", async () => {
	const { newSessionDefaults } = await import("../src/lib/model-defaults");
	const { createPiWebModelRuntime } = await import("../src/lib/model-runtime-safe");
	const { createSessionModelRuntime, releaseSessionModelRuntime } = await import("../src/lib/session-model-runtime");
	const runtime = await pi.getModelRuntime();
	const session = await createSessionModelRuntime(runtime);
	const canSelect = async (view: string) => (await (await read("view=" + view)).json()).data.providers.some((p: { id: string }) => p.id === "anthropic");
	const isAvailable = () => runtime.getAvailableSnapshot().some((m) => m.provider === "anthropic");
	try {
		expect(isAvailable()).toBe(true);
		expect((await newSessionDefaults(dir)).model?.provider).toBe("anthropic");
		expect((await setHidden("yes")).status).toBe(400);
		expect((await setHidden(true, "localtest")).status).toBe(400);
		expect((await setHidden(true)).status).toBe(200);
		expect(isAvailable()).toBe(false);
		expect(runtime.getModels("anthropic").length).toBeGreaterThan(0);
		expect(await session.getAvailable("anthropic")).toHaveLength(0);
		expect(session.hasConfiguredAuth("anthropic")).toBe(false);
		expect((await newSessionDefaults(dir)).model?.provider).not.toBe("anthropic");
		expect(await canSelect("picker")).toBe(false);
		expect(await canSelect("usage")).toBe(false);
		const settings = (await (await read("view=settings")).json()).data;
		expect(settings.providers).toContainEqual(expect.objectContaining({ id: "anthropic", environmentHidden: true }));
		const restarted = await createPiWebModelRuntime();
		expect(restarted.hasConfiguredAuth("anthropic")).toBe(false);
		await restarted.dispose();
		expect((await setHidden(false)).status).toBe(200);
		expect(await canSelect("picker")).toBe(true);
		expect(session.hasConfiguredAuth("anthropic")).toBe(true);
		expect(isAvailable()).toBe(true);
		expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe("fixture-environment-only");
		expect(await fs.readFile(path.join(dir, "auth.json"), "utf8")).toBe("{}");
		expect(await fs.readFile(path.join(dir, "models.json"), "utf8")).toBe(JSON.stringify(custom));
		expect(fetch).not.toHaveBeenCalled();
	} finally { await releaseSessionModelRuntime(session); }
});
