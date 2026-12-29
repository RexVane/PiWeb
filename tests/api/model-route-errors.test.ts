import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	catalog: vi.fn(), write: vi.fn(), resolveCapabilities: vi.fn(), defaults: vi.fn(), resolveWorkspace: vi.fn(),
	BoundaryError: class BoundaryError extends Error {},
	ValidationError: class CustomProvidersValidationError extends Error {},
	ConflictError: class CustomProvidersConflictError extends Error {},
}));
vi.mock("@/lib/agent-manager", () => ({ peekSessionModelRuntime: () => undefined }));
vi.mock("@/lib/path-security", () => ({ BoundaryError: mocks.BoundaryError, resolveWorkspacePath: mocks.resolveWorkspace, resolveSessionPath: vi.fn() }));
vi.mock("@/lib/model-defaults", () => ({ newSessionDefaults: mocks.defaults }));
vi.mock("@/lib/models-service", () => ({
	...Object.fromEntries(["answerLogin", "builtinCatalogModelIds", "cancelLogin", "contextWindowInfo", "discoverModels", "loginState", "providerUsage", "readCustomProviders", "removeApiKey", "setApiKey", "setModelContextWindow", "startLogin"].map((name) => [name, vi.fn()])),
	listModels: mocks.catalog, listModelsForPiWeb: mocks.catalog, listWorkspaceModelsForPiWeb: mocks.catalog,
	writeCustomProviders: mocks.write, resolveCustomModelCapabilities: mocks.resolveCapabilities, CustomProvidersValidationError: mocks.ValidationError, CustomProvidersConflictError: mocks.ConflictError,
}));
import { GET, POST } from "@/app/api/models/route";
import { GET as defaultsGET } from "@/app/api/models/defaults/route";
import { ModelDiscoveryError, modelDiscoveryFailure } from "@/lib/model-discovery-error";
import { discoverModels, loginState, setApiKey } from "@/lib/models-service";

const privateMessage = "C:\\private-server\\auth.json secret-token npm --config=private-server";
function post(body: unknown) { return POST(new Request("http://localhost/api/models", { method: "POST", body: JSON.stringify(body) })); }
async function safeFailure(response: Response, status: number) {
	expect(response.status).toBe(status);
	expect(response.headers.get("cache-control")).toBe("no-store");
	const result = await response.json();
	expect(result.success).toBe(false);
	expect(JSON.stringify(result)).not.toContain("private-server");
	expect(JSON.stringify(result)).not.toContain("secret-token");
	return result;
}
beforeEach(() => {
	vi.resetAllMocks();
	mocks.catalog.mockResolvedValue({ providers: [], models: [] });
	mocks.resolveWorkspace.mockResolvedValue("/workspace");
	mocks.defaults.mockResolvedValue({ modelThinkingLevels: {} });
});
describe("model API error boundaries", () => {
	it("requires a valid revision for automatic capability completion", async () => {
		for (const revision of [undefined, 123, "rev-1"]) {
			expect((await post({ action: "resolveCapabilities", revision })).status).toBe(400);
		}
		expect(mocks.resolveCapabilities).not.toHaveBeenCalled();
		mocks.resolveCapabilities.mockResolvedValueOnce({ filled: 0, customProviders: { content: '{"providers":{}}', revision: "missing" } });
		const response = await post({ action: "resolveCapabilities", revision: "missing" });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(mocks.resolveCapabilities).toHaveBeenCalledWith("missing");
	});
	it("reports automatic completion conflicts safely instead of overwriting manual changes", async () => {
		mocks.resolveCapabilities.mockRejectedValueOnce(new mocks.ConflictError(privateMessage));
		expect(await safeFailure(await post({ action: "resolveCapabilities", revision: "missing" }), 409)).toMatchObject({ errorCode: "CONFIG_CHANGED" });
	});
	it("redacts background authentication failures just like synchronous API errors", async () => {
		vi.mocked(loginState).mockReturnValueOnce({ done: true, prompt: null, notifyLog: [], error: privateMessage });
		const result = await post({ action: "loginState", providerId: "test" });
		const body = await result.json();
		expect(body).toMatchObject({ success: true, data: { done: true, error: expect.stringContaining("重新开始登录") } });
		expect(JSON.stringify(body)).not.toContain("private-server"); expect(JSON.stringify(body)).not.toContain("secret-token");
	});
	it("acknowledges a registered key-login job without waiting for subsequent interaction", async () => {
		vi.mocked(setApiKey).mockResolvedValueOnce(undefined);
		vi.mocked(loginState).mockReturnValueOnce({ done: false, prompt: null, notifyLog: [] });
		const result = await post({ action: "setKey", providerId: "test", apiKey: "test-key" });
		expect(result.status).toBe(202);
		expect(setApiKey).toHaveBeenCalledWith("test", "test-key", { background: true });
		expect(await result.json()).toMatchObject({ success: true, data: { accepted: true, done: false } });
	});
	it("hides catalog internal paths and command details in GET failures", async () => {
		mocks.catalog.mockRejectedValueOnce(new Error(privateMessage));
		expect(await safeFailure(await GET(new Request("http://localhost/api/models")), 500)).toMatchObject({ errorCode: "REQUEST_FAILED", error: expect.stringContaining("重试") });
	});
	it("hides post-save internal details while preserving an OS error category", async () => {
		mocks.write.mockRejectedValueOnce(Object.assign(new Error(privateMessage), { code: "EACCES" }));
		expect(await safeFailure(await post({ action: "saveCustomProviders", content: "{}" }), 500)).toMatchObject({ errorCode: "EACCES" });
	});
	it("keeps revision conflicts distinct and actionable", async () => {
		mocks.write.mockRejectedValueOnce(new mocks.ConflictError(privateMessage));
		expect(await safeFailure(await post({ action: "saveCustomProviders", content: "{}" }), 409)).toMatchObject({ errorCode: "CONFIG_CHANGED", error: expect.stringContaining("重新载入") });
	});
	it("retains validation errors but removes local paths", async () => {
		mocks.write.mockRejectedValueOnce(new mocks.ValidationError("invalid model at C:\\private-server\\models.json"));
		expect(await safeFailure(await post({ action: "saveCustomProviders", content: "{}" }), 400)).toMatchObject({ errorCode: "VALIDATION_ERROR", error: expect.stringContaining("invalid model") });
	});
	it("rejects a null body as noncached validation instead of a 500", async () => {
		expect(await safeFailure(await post(null), 400)).toMatchObject({ errorCode: "VALIDATION_ERROR" });
	});
	it("returns noncached successful catalogs and defaults, with ETag 304 revalidation for /api/models", async () => {
		const firstModels = await GET(new Request("http://localhost/api/models"));
		const defaultsResp = await defaultsGET(new Request("http://localhost/api/models/defaults?cwd=/workspace"));
		for (const response of [firstModels, defaultsResp]) {
			expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
		}
		const etag = firstModels.headers.get("etag");
		expect(etag).toBeTruthy();
		const repeat = await GET(new Request("http://localhost/api/models", { headers: { "if-none-match": etag! } }));
		expect(repeat.status).toBe(304);
		expect(repeat.headers.get("etag")).toBe(etag);
		expect(repeat.headers.get("cache-control")).toBe("no-store");
	});
	it("hides default lookup internals and preserves workspace validation status", async () => {
		mocks.defaults.mockRejectedValueOnce(new Error(privateMessage));
		expect(await safeFailure(await defaultsGET(new Request("http://localhost/api/models/defaults?cwd=/workspace")), 500)).toMatchObject({ error: expect.stringContaining("重试") });
		mocks.resolveWorkspace.mockRejectedValueOnce(new mocks.BoundaryError("workspace not found C:\\private-server\\workspace"));
		expect(await safeFailure(await defaultsGET(new Request("http://localhost/api/models/defaults?cwd=/workspace")), 400)).toMatchObject({ errorCode: "VALIDATION_ERROR" });
	});
	it("returns discovered models with no-store caching", async () => {
		vi.mocked(discoverModels).mockResolvedValueOnce([{ id: "sample" }]);
		const response = await post({ action: "discoverModels", baseUrl: "https://api.example.test/v1", apiKey: "test-key", allowPrivate: true });
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await response.json()).toEqual({ success: true, data: { models: [{ id: "sample" }] } });
		expect(discoverModels).toHaveBeenCalledWith({
			baseUrl: "https://api.example.test/v1", api: undefined, apiKey: "test-key", providerId: undefined, allowPrivate: true, headers: undefined,
		});
	});
	it("rejects missing, blank, or non-string base URLs before calling discovery", async () => {
		expect(await safeFailure(await post({ action: "discoverModels" }), 400)).toMatchObject({ errorCode: "MODEL_API_URL_MISSING" });
		expect(await safeFailure(await post({ action: "discoverModels", baseUrl: "   " }), 400)).toMatchObject({ errorCode: "MODEL_API_URL_MISSING" });
		expect(await safeFailure(await post({ action: "discoverModels", baseUrl: 123 }), 400)).toMatchObject({ errorCode: "MODEL_API_URL_INVALID" });
		expect(discoverModels).not.toHaveBeenCalled();
	});
	it.each([
		["MODEL_API_URL_CREDENTIALS", 400],
		["MODEL_DISCOVERY_PRIVATE_NETWORK", 400],
		["MODEL_DISCOVERY_CREDENTIAL_ENDPOINT_MISMATCH", 400],
		["MODEL_DISCOVERY_UNAUTHORIZED", 401],
		["MODEL_DISCOVERY_FORBIDDEN", 403],
		["MODEL_DISCOVERY_NOT_FOUND", 404],
		["MODEL_DISCOVERY_RATE_LIMITED", 429],
		["MODEL_DISCOVERY_REQUEST_REJECTED", 400],
		["MODEL_DISCOVERY_UPSTREAM_UNAVAILABLE", 502],
		["MODEL_DISCOVERY_TIMEOUT", 504],
		["MODEL_DISCOVERY_NETWORK_ERROR", 502],
		["MODEL_DISCOVERY_INVALID_JSON", 502],
		["MODEL_DISCOVERY_EMPTY", 400],
		["MODEL_DISCOVERY_REDIRECT_BLOCKED", 400],
		["MODEL_DISCOVERY_RESPONSE_TOO_LARGE", 502],
	] as const)("maps %s discovery errors to fixed safe responses", async (errorCode, status) => {
		const error = new ModelDiscoveryError(errorCode);
		error.message = privateMessage;
		vi.mocked(discoverModels).mockRejectedValueOnce(error);
		const result = await safeFailure(await post({ action: "discoverModels", baseUrl: "https://api.example.test/v1" }), status);
		const expected = modelDiscoveryFailure(errorCode);
		expect(result).toEqual({ success: false, error: expected.error, errorCode: expected.errorCode });
	});
	it("does not trust forged discovery codes or mislabel upstream SyntaxError as invalid request JSON", async () => {
		vi.mocked(discoverModels).mockRejectedValueOnce(Object.assign(new Error(privateMessage), { code: "MODEL_DISCOVERY_UNAUTHORIZED" }));
		expect(await safeFailure(await post({ action: "discoverModels", baseUrl: "https://api.example.test/v1" }), 500)).toEqual({
			success: false, error: "模型操作失败，请检查配置、凭据和网络后重试。", errorCode: "REQUEST_FAILED",
		});
		vi.mocked(discoverModels).mockRejectedValueOnce(new SyntaxError(privateMessage));
		expect(await safeFailure(await post({ action: "discoverModels", baseUrl: "https://api.example.test/v1" }), 500)).toEqual({
			success: false, error: "模型操作失败，请检查配置、凭据和网络后重试。", errorCode: "REQUEST_FAILED",
		});
		vi.mocked(discoverModels).mockRejectedValueOnce(new Error(privateMessage));
		expect(await safeFailure(await post({ action: "discoverModels", baseUrl: "https://api.example.test/v1" }), 500)).toMatchObject({
			errorCode: "REQUEST_FAILED", error: expect.stringContaining("重试"),
		});
	});
	it("redacts unknown discovery failures even when they carry an OS error code", async () => {
		vi.mocked(discoverModels).mockRejectedValueOnce(Object.assign(new Error(privateMessage), { code: "ENOENT" }));
		expect(await safeFailure(await post({ action: "discoverModels", baseUrl: "https://api.example.test/v1" }), 500)).toEqual({
			success: false, error: "模型操作失败，请检查配置、凭据和网络后重试。", errorCode: "REQUEST_FAILED",
		});
	});
	it("reports malformed request JSON separately from upstream response parsing", async () => {
		const response = await POST(new Request("http://localhost/api/models", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }));
		expect(await safeFailure(response, 400)).toEqual({ success: false, error: "请求内容不是有效的 JSON。", errorCode: "INVALID_JSON" });
		expect(discoverModels).not.toHaveBeenCalled();
	});
	it("rejects invalid discovery headers without echoing names or values", async () => {
		const nameResponse = await post({
			action: "discoverModels", baseUrl: "https://api.example.test/v1",
			headers: { "bad header private-server": "secret-token\r\nx" },
		});
		expect(await safeFailure(nameResponse, 400)).toEqual({
			success: false, error: "请求头名称无效，请使用合法的 HTTP 头名称。", errorCode: "VALIDATION_ERROR",
		});
		const valueResponse = await post({
			action: "discoverModels", baseUrl: "https://api.example.test/v1",
			headers: { "X-Test": "private-server\r\nsecret-token" },
		});
		expect(await safeFailure(valueResponse, 400)).toEqual({
			success: false, error: "请求头值无效，请检查是否包含换行或超过 4096 个字符。", errorCode: "VALIDATION_ERROR",
		});
		expect(discoverModels).not.toHaveBeenCalled();
	});
});
