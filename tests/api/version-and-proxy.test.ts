import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
	agentDir: vi.fn<() => string>(() => "/data/custom/pi-agent"),
	versions: vi.fn<() => Promise<{ piWeb: string; piEngine: string }>>(async () => ({ piWeb: "0.9.0", piEngine: "1.2.3" })),
	storedProxy: vi.fn<() => string | null>(() => null),
	automatic: vi.fn(),
	test: vi.fn(),
}));

vi.mock("@/lib/agent-paths", () => ({ getAgentDir: deps.agentDir }));
vi.mock("@/lib/version", () => ({ getRuntimeVersions: deps.versions }));
vi.mock("@/lib/pi-settings", () => ({ getStoredHttpProxyRaw: deps.storedProxy }));
vi.mock("../../scripts/system-proxy.mjs", () => ({ readSystemProxy: () => null }));
vi.mock("@/lib/proxy-status", async (original) => ({
	...await original<typeof import("@/lib/proxy-status")>(),
	automaticProxy: deps.automatic,
	testProxyConnection: deps.test,
}));

import { GET as version } from "@/app/api/version/route";
import { POST as proxyPost } from "@/app/api/proxy/route";

const automatic = { source: "system" as const, http: "http://127.0.0.1:7890", https: "http://127.0.0.1:7890" };
const storedProxy = "http://alice:s3cret-pass@127.0.0.1:7890";
const post = (body: unknown) => proxyPost(new Request("http://127.0.0.1:30141/api/proxy", {
	method: "POST",
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
}));

beforeEach(() => {
	vi.clearAllMocks();
	deps.agentDir.mockReturnValue("/data/custom/pi-agent");
	deps.storedProxy.mockReturnValue(null);
	deps.automatic.mockReturnValue(automatic);
	deps.test.mockResolvedValue({ ok: true, latencyMs: 12 });
});

describe("GET /api/version", () => {
	it("includes the real agent config directory alongside versions and node", async () => {
		const response = await version();
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.json()).toEqual({
			success: true,
			data: { piWeb: "0.9.0", piEngine: "1.2.3", node: process.version, agentDir: "/data/custom/pi-agent" },
		});
		expect(deps.agentDir).toHaveBeenCalledTimes(1);
	});
});

describe("POST /api/proxy redacted password resolution", () => {
	it("substitutes the stored raw proxy when the redacted password matches the same endpoint and username", async () => {
		deps.storedProxy.mockReturnValue(storedProxy);
		deps.test.mockResolvedValue({
			ok: true,
			latencyMs: 15,
			status: 204,
			proxy: { source: "manual", http: storedProxy, https: storedProxy },
		});
		const response = await post({ proxy: "http://alice:***@127.0.0.1:7890" });
		expect(response.status).toBe(200);
		expect(deps.test).toHaveBeenCalledWith(storedProxy, expect.objectContaining({ automatic }));
		const json = await response.json();
		const serialized = JSON.stringify(json);
		expect(serialized).not.toContain("s3cret-pass");
		expect(json.data.test.proxy).toEqual({ source: "manual", http: "http://127.0.0.1:7890", https: "http://127.0.0.1:7890" });
		expect(json.data.automatic.http).toBe("http://127.0.0.1:7890");
	});

	it("also recognizes the percent-encoded redaction marker", async () => {
		deps.storedProxy.mockReturnValue(storedProxy);
		await post({ proxy: "http://alice:%2A%2A%2A@127.0.0.1:7890" });
		expect(deps.test).toHaveBeenCalledWith(storedProxy, expect.objectContaining({ automatic }));
	});

	it("keeps the literal redacted value when stored credentials do not match endpoint or username", async () => {
		deps.storedProxy.mockReturnValue(storedProxy);
		const mismatches = [
			"http://bob:***@127.0.0.1:7890",
			"http://alice:***@127.0.0.1:7891",
			"http://alice:***@127.0.0.2:7890",
			"https://alice:***@127.0.0.1:7890",
		];
		for (const candidate of mismatches) {
			deps.test.mockClear();
			const response = await post({ proxy: candidate });
			expect(deps.test).toHaveBeenCalledWith(candidate, expect.objectContaining({ automatic }));
			expect(JSON.stringify(await response.json())).not.toContain("s3cret-pass");
		}
	});

	it("keeps the literal value when no stored proxy exists or the stored value is unusable", async () => {
		await post({ proxy: "http://alice:***@127.0.0.1:7890" });
		expect(deps.test).toHaveBeenLastCalledWith("http://alice:***@127.0.0.1:7890", expect.objectContaining({ automatic }));
		expect(deps.storedProxy).toHaveBeenCalledTimes(1);

		deps.test.mockClear();
		deps.storedProxy.mockReturnValue("not a url");
		await post({ proxy: "http://alice:***@127.0.0.1:7890" });
		expect(deps.test).toHaveBeenLastCalledWith("http://alice:***@127.0.0.1:7890", expect.objectContaining({ automatic }));
	});

	it("does not touch stored credentials when the password is not redacted", async () => {
		deps.storedProxy.mockReturnValue(storedProxy);
		await post({ proxy: "http://alice:typed@127.0.0.1:7890" });
		expect(deps.storedProxy).not.toHaveBeenCalled();
		expect(deps.test).toHaveBeenCalledWith("http://alice:typed@127.0.0.1:7890", expect.objectContaining({ automatic }));
	});

	it("never leaks credentials returned by the test result and only forwards safe fields", async () => {
		deps.test.mockResolvedValue({
			ok: false,
			latencyMs: 8,
			code: "http",
			status: 407,
			proxy: { source: "manual", http: "http://bob:hunter2@10.0.0.1:8080", https: "http://bob:hunter2@10.0.0.1:8080" },
			error: "http://bob:hunter2@10.0.0.1:8080 failed",
		});
		const response = await post({ proxy: "http://bob:hunter2@10.0.0.1:8080" });
		const json = await response.json();
		expect(JSON.stringify(json)).not.toContain("hunter2");
		expect(json.data.test).toEqual({
			ok: false,
			latencyMs: 8,
			code: "http",
			status: 407,
			proxy: { source: "manual", http: "http://10.0.0.1:8080", https: "http://10.0.0.1:8080" },
		});
	});
});
