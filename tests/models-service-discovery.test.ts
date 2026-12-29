import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { InMemoryCredentialStore, InMemoryModelsStore } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
	apisByUsage,
	catalogCapabilities,
	builtinCatalogModelIds,
	discoverModels,
	isPublicModelDiscoveryAddress,
	isTrustedCredentialEndpoint,
	preserveCustomProviderApiKeys,
	redactCustomProviderSecrets,
} from "../src/lib/models-service";
import { ModelDiscoveryError, publicModelDiscoveryFailure } from "../src/lib/model-discovery-error";

afterEach(() => {
	delete process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY;
});

async function withCatalogServer<T>(handler: (request: IncomingMessage, response: ServerResponse) => void, run: (baseUrl: string) => Promise<T>): Promise<T> {
	const server = createServer(handler);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const port = (server.address() as AddressInfo).port;
		return await run(`http://127.0.0.1:${port}/v1`);
	} finally {
		await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	}
}

async function discoveryFailure(input: Parameters<typeof discoverModels>[0]): Promise<ModelDiscoveryError> {
	try {
		await discoverModels(input);
	} catch (error) {
		if (error instanceof ModelDiscoveryError) return error;
		throw error;
	}
	throw new Error("expected model discovery to fail");
}

async function closedLoopbackBaseUrl(): Promise<string> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;
	await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	return `http://127.0.0.1:${port}/v1`;
}

describe("provider default API", () => {
	it("puts the protocol most models use first, ties alphabetical", () => {
		// 回归：以前取字母序第一个，大部分模型走 responses 的 provider 会给新模型配上 completions
		const models = [{ api: "openai-responses" }, { api: "openai-completions" }, { api: "openai-responses" }, { api: "" }, {}];
		expect(apisByUsage(models)).toEqual(["openai-responses", "openai-completions"]);
		expect(apisByUsage([{ api: "b" }, { api: "a" }])).toEqual(["a", "b"]);
		expect(apisByUsage([])).toEqual([]);
	});
});

describe("built-in catalog model IDs", () => {
	it("covers the static catalog and remote/extension models, but not models[] definitions", async () => {
		const staticRuntime = await ModelRuntime.create({
			modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
			credentials: new InMemoryCredentialStore(), modelsStore: new InMemoryModelsStore(),
		});
		const builtin = staticRuntime.getModels("anthropic")[0].id;
		const content = JSON.stringify({ providers: {
			anthropic: { models: [{ id: builtin, name: "Same ID" }, { id: "proxy-only-model" }] },
			gateway: { baseUrl: "https://gateway.invalid", api: "openai-completions", models: [{ id: "m" }] },
		} });
		const ids = await builtinCatalogModelIds(content, [
			{ provider: "anthropic", id: builtin },
			{ provider: "anthropic", id: "proxy-only-model" },
			{ provider: "anthropic", id: "remote-catalog-model" },
			{ provider: "gateway", id: "m" },
		]);
		// 同 ID 的 models[] 定义不能把内置模型挤出目录，否则下次编辑又会写回 models[]
		expect(ids.anthropic).toContain(builtin);
		expect(ids.anthropic).toContain("remote-catalog-model");
		expect(ids.anthropic).not.toContain("proxy-only-model");
		expect(ids.anthropic).toEqual([...ids.anthropic].sort());
		expect(ids).not.toHaveProperty("gateway");
	});
});

describe("provider model discovery", () => {
	it("reuses stored credentials only for a configured provider endpoint", () => {
		const configured = ["https://api.example.com/v1"];
		expect(isTrustedCredentialEndpoint(new URL("https://api.example.com/v1/models"), configured)).toBe(true);
		expect(isTrustedCredentialEndpoint(new URL("https://api.example.com/other/models"), configured)).toBe(false);
		expect(isTrustedCredentialEndpoint(new URL("https://api.example.com/v1/models?tenant=other"), configured)).toBe(false);
		expect(isTrustedCredentialEndpoint(new URL("https://attacker.test/v1/models"), configured)).toBe(false);
		expect(isTrustedCredentialEndpoint(new URL("http://api.example.com/v1/models"), configured)).toBe(false);
	});

	it("loads, normalizes, and deduplicates an OpenAI-compatible model catalog", async () => {
		process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY = "1";
		await withCatalogServer((request, response) => {
			expect(request.url).toBe("/v1/models");
			expect(request.headers.authorization).toBe("Bearer test-key");
			response.setHeader("Content-Type", "application/json");
			response.end(JSON.stringify({
					data: [
						{ id: "alpha", name: "Alpha" },
						{ id: "alpha", name: "Duplicate" },
						"beta",
						{ id: "" },
					],
			}));
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl: `${baseUrl}/`, api: "openai-responses", apiKey: "test-key" }))
				.resolves.toEqual([{ id: "alpha", name: "Alpha" }, { id: "beta" }]);
		});
	});

	it("uses Anthropic headers and preserves an existing models endpoint", async () => {
		process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY = "1";
		await withCatalogServer((request, response) => {
			expect(request.url).toBe("/v1/models");
			expect(request.headers["x-api-key"]).toBe("anthropic-key");
			expect(request.headers["anthropic-version"]).toBe("2023-06-01");
			expect(request.headers.authorization).toBeUndefined();
			response.end(JSON.stringify({ models: [{ id: "claude-test" }] }));
		}, async (baseUrl) => {
			await discoverModels({ baseUrl: `${baseUrl}/models`, api: "anthropic-messages", apiKey: "anthropic-key" });
		});
	});

	it("returns actionable errors for invalid URLs, failed requests, and empty catalogs", async () => {
		await expect(discoverModels({ baseUrl: "file:///tmp/models" })).rejects.toThrow("http 或 https");

		process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY = "1";
		await withCatalogServer((_request, response) => {
			response.writeHead(401).end("denied");
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl })).rejects.toThrow("HTTP 401");
		});
		await withCatalogServer((_request, response) => {
			response.end(JSON.stringify({ data: [{ name: "missing-id" }] }));
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl })).rejects.toThrow("没有可识别的模型 ID");
		});
	});

	it("rejects oversized model catalogs even without a content-length header", async () => {
		process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY = "1";
		await withCatalogServer((_request, response) => {
			response.end("x".repeat(4 * 1024 * 1024 + 1));
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl })).rejects.toThrow("模型目录响应过大");
		});
		await withCatalogServer((_request, response) => {
			response.setHeader("content-length", String(4 * 1024 * 1024 + 1));
			response.end("{}");
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl })).rejects.toThrow("模型目录响应过大");
		});
	});

	it("does not follow a model catalog redirect", async () => {
		process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY = "1";
		await withCatalogServer((_request, response) => {
			response.writeHead(302, { Location: "http://127.0.0.1:1/private" }).end();
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl })).rejects.toThrow("不允许重定向");
		});
	});

	it("blocks private and reserved targets unless explicitly enabled", async () => {
		expect(isPublicModelDiscoveryAddress("8.8.8.8")).toBe(true);
		expect(isPublicModelDiscoveryAddress("127.0.0.1")).toBe(false);
		expect(isPublicModelDiscoveryAddress("169.254.169.254")).toBe(false);
		expect(isPublicModelDiscoveryAddress("192.168.1.2")).toBe(false);
		expect(isPublicModelDiscoveryAddress("100.100.100.200")).toBe(false);
		expect(isPublicModelDiscoveryAddress("::1")).toBe(false);
		expect(isPublicModelDiscoveryAddress("::ffff:127.0.0.1")).toBe(false);
		await expect(discoverModels({ baseUrl: "http://127.0.0.1:11434/v1" })).rejects.toThrow("私有网络");
		await expect(discoverModels({ baseUrl: "http://localhost:11434/v1" })).rejects.toThrow("私有网络");
	});

	it("allows loopback discovery with the explicit allowPrivate flag (local gateways)", async () => {
		// 本地网关场景：显式勾选放行，不需要环境变量
		await withCatalogServer((_request, response) => {
			response.end(JSON.stringify({ data: [{ id: "llama-local" }] }));
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl, allowPrivate: true })).resolves.toEqual([{ id: "llama-local" }]);
		});
	});
});

describe("provider model discovery normalization and errors", () => {
	it("supports standard model type catalogs while filtering explicit non-chat resources", async () => {
		await withCatalogServer((_request, response) => {
			response.setHeader("Content-Type", "application/json");
			response.end(JSON.stringify({
				object: "list",
				data: [
					{ id: "sample", object: "model", type: "model" },
					{ id: "chat", object: "model", type: "chat", context_window: 128_000 },
					{ id: "language", type: "language" },
					{ id: "text", type: "text" },
					{ id: "generation", type: "text-generation" },
					{ id: "llm", type: "llm" },
					{ id: "embed", object: "model", type: "embedding" },
					{ id: "image", type: "image" },
					{ id: "tts", object: "audio" },
					{ id: "moderation", type: "moderation" },
					{ id: "rerank", type: "reranker" },
					{ id: "file", object: "file" },
					{ id: "image-camel", type: "imageModel" },
					{ id: "embed-camel", object: "textEmbedding" },
					{ id: "sample", name: "Duplicate", type: "model" },
					{ id: "  sample  ", name: "Trimmed duplicate", type: "model" },
				],
			}));
		}, async (baseUrl) => {
			await expect(discoverModels({ baseUrl, allowPrivate: true })).resolves.toEqual([
				{ id: "sample" },
				{ id: "chat", contextWindow: 128_000 },
				{ id: "language" },
				{ id: "text" },
				{ id: "generation" },
				{ id: "llm" },
			]);
		});
	});

	it("reads Anthropic display_name and common catalog envelopes", async () => {
		const cases: Array<{ payload: unknown; expected: unknown }> = [
			{ payload: { data: [{ type: "model", id: "claude-a", display_name: "Claude A" }], has_more: false }, expected: [{ id: "claude-a", name: "Claude A" }] },
			{ payload: { models: [{ model: "ollama-b", name: "Ollama B" }] }, expected: [{ id: "ollama-b", name: "Ollama B" }] },
			{ payload: { data: { models: [{ modelId: "nested-c", displayName: "Nested C" }] } }, expected: [{ id: "nested-c", name: "Nested C" }] },
			{ payload: { items: [{ id: "item-f", type: "model" }] }, expected: [{ id: "item-f" }] },
			{ payload: { result: [{ id: "result-d", object: "model" }, "result-e"] }, expected: [{ id: "result-d" }, { id: "result-e" }] },
			{ payload: [{ id: "raw-g", type: "model" }, "raw-h"], expected: [{ id: "raw-g" }, { id: "raw-h" }] },
		];
		for (const { payload, expected } of cases) {
			await withCatalogServer((_request, response) => {
				response.setHeader("Content-Type", "application/json");
				response.end(JSON.stringify(payload));
			}, async (baseUrl) => {
				await expect(discoverModels({ baseUrl, allowPrivate: true })).resolves.toEqual(expected);
			});
		}
	});

	it("classifies HTTP failures with distinct stable codes and safe messages", async () => {
		const cases = [
			[401, "MODEL_DISCOVERY_UNAUTHORIZED", 401, "HTTP 401"],
			[403, "MODEL_DISCOVERY_FORBIDDEN", 403, "HTTP 403"],
			[404, "MODEL_DISCOVERY_NOT_FOUND", 404, "HTTP 404"],
			[429, "MODEL_DISCOVERY_RATE_LIMITED", 429, "HTTP 429"],
			[400, "MODEL_DISCOVERY_REQUEST_REJECTED", 400, "拒绝了请求"],
			[408, "MODEL_DISCOVERY_TIMEOUT", 504, "超时"],
			[500, "MODEL_DISCOVERY_UPSTREAM_UNAVAILABLE", 502, "暂时不可用"],
		] as const;
		for (const [status, errorCode, publicStatus, text] of cases) {
			await withCatalogServer((_request, response) => {
				response.writeHead(status, { "Content-Type": "text/html" });
				response.end(`<html>private-server secret-token ${status}</html>`);
			}, async (baseUrl) => {
				const error = await discoveryFailure({ baseUrl, allowPrivate: true, apiKey: "test-key" });
				expect(error.errorCode).toBe(errorCode);
				expect(error.message).toContain(text);
				expect(error.message).not.toContain("private-server");
				expect(error.message).not.toContain("secret-token");
				expect(error.message).not.toContain("<html>");
				expect(publicModelDiscoveryFailure(error)).toMatchObject({ status: publicStatus, errorCode });
			});
		}
	});

	it("distinguishes upstream non-JSON, empty catalogs, blocked redirects, and oversized responses", async () => {
		await withCatalogServer((_request, response) => {
			response.writeHead(200, { "Content-Type": "text/html" });
			response.end("<html><body>private-server secret-token</body></html>");
		}, async (baseUrl) => {
			const error = await discoveryFailure({ baseUrl, allowPrivate: true });
			expect(error).toMatchObject({ errorCode: "MODEL_DISCOVERY_INVALID_JSON" });
			expect(error.message).toContain("不是有效 JSON");
			expect(error.message).not.toContain("请求内容不是有效的 JSON");
			expect(error.message).not.toContain("private-server");
			expect(publicModelDiscoveryFailure(error)?.status).toBe(502);
		});
		await withCatalogServer((_request, response) => {
			response.writeHead(204).end();
		}, async (baseUrl) => {
			expect((await discoveryFailure({ baseUrl, allowPrivate: true })).errorCode).toBe("MODEL_DISCOVERY_EMPTY");
		});
		await withCatalogServer((_request, response) => {
			response.end(JSON.stringify({ data: [{ id: "embed", type: "embedding" }] }));
		}, async (baseUrl) => {
			expect((await discoveryFailure({ baseUrl, allowPrivate: true })).errorCode).toBe("MODEL_DISCOVERY_EMPTY");
		});
		await withCatalogServer((_request, response) => {
			response.end(JSON.stringify({ data: [] }));
		}, async (baseUrl) => {
			expect((await discoveryFailure({ baseUrl, allowPrivate: true })).errorCode).toBe("MODEL_DISCOVERY_EMPTY");
		});
		await withCatalogServer((_request, response) => {
			response.writeHead(302, { Location: "http://127.0.0.1:1/private" }).end();
		}, async (baseUrl) => {
			const error = await discoveryFailure({ baseUrl, allowPrivate: true });
			expect(error).toMatchObject({ errorCode: "MODEL_DISCOVERY_REDIRECT_BLOCKED" });
			expect(error.message).toContain("不允许重定向");
			expect(error.message).not.toContain("127.0.0.1");
		});
		await withCatalogServer((_request, response) => {
			response.end("x".repeat(4 * 1024 * 1024 + 1));
		}, async (baseUrl) => {
			const error = await discoveryFailure({ baseUrl, allowPrivate: true });
			expect(error).toMatchObject({ errorCode: "MODEL_DISCOVERY_RESPONSE_TOO_LARGE" });
			expect(error.message).toContain("模型目录响应过大");
		});
	});

	it("types invalid URLs, private-network blocks, timeouts, and refused connections", async () => {
		expect((await discoveryFailure({ baseUrl: "" })).errorCode).toBe("MODEL_API_URL_MISSING");
		for (const baseUrl of ["not a url", "file:///tmp/models", "ftp://example.test/v1"]) {
			const error = await discoveryFailure({ baseUrl });
			expect(error.errorCode).toBe("MODEL_API_URL_INVALID");
			expect(error.message).toContain("http 或 https");
			expect(error.message).not.toContain(baseUrl);
		}
		const credentials = await discoveryFailure({ baseUrl: "https://user:secret-pass@example.test/v1" });
		expect(credentials.errorCode).toBe("MODEL_API_URL_CREDENTIALS");
		expect(credentials.message).not.toContain("secret-pass");
		const privateError = await discoveryFailure({ baseUrl: "http://127.0.0.1:11434/v1" });
		expect(privateError).toMatchObject({ errorCode: "MODEL_DISCOVERY_PRIVATE_NETWORK" });
		expect(publicModelDiscoveryFailure(privateError)?.status).toBe(400);
		const aborted = new AbortController();
		aborted.abort();
		const timeout = await discoveryFailure({ baseUrl: "http://127.0.0.1:1/v1", allowPrivate: true, signal: aborted.signal });
		expect(timeout).toMatchObject({ errorCode: "MODEL_DISCOVERY_TIMEOUT" });
		expect(publicModelDiscoveryFailure(timeout)?.status).toBe(504);
		const refused = await discoveryFailure({ baseUrl: await closedLoopbackBaseUrl(), allowPrivate: true });
		expect(refused).toMatchObject({ errorCode: "MODEL_DISCOVERY_NETWORK_ERROR" });
		expect(refused.message).not.toContain("127.0.0.1");
		expect(publicModelDiscoveryFailure(refused)?.status).toBe(502);
	});
});

describe("custom provider credential boundaries", () => {
	it("redacts inline API keys before returning models.json to the browser", () => {
		const result = redactCustomProviderSecrets(JSON.stringify({
			providers: {
				gateway: { baseUrl: "https://example.test/v1", apiKey: "secret", models: [{ id: "model-a" }] },
				public: { baseUrl: "http://localhost:11434/v1", models: [{ id: "local" }] },
			},
		}));

		expect(result.secretProviderIds).toEqual(["gateway"]);
		expect(result.content).not.toContain("secret");
		expect(JSON.parse(result.content).providers.gateway.apiKey).toBeUndefined();
	});

	it("preserves an existing inline key when the redacted editor saves other fields", () => {
		const previous = JSON.stringify({ providers: { gateway: { apiKey: "secret", baseUrl: "https://old.test/v1" } } });
		const incoming = JSON.stringify({ providers: { gateway: { baseUrl: "https://new.test/v1" } } });
		const merged = JSON.parse(preserveCustomProviderApiKeys(incoming, previous));

		expect(merged.providers.gateway).toEqual({ baseUrl: "https://new.test/v1", apiKey: "secret" });
	});

	it("does not restore credentials for a deleted provider", () => {
		const previous = JSON.stringify({ providers: { gateway: { apiKey: "secret" } } });
		const merged = JSON.parse(preserveCustomProviderApiKeys('{"providers":{}}', previous));

		expect(merged.providers).toEqual({});
	});

	it("removes an inline key on explicit null instead of resurrecting it", () => {
		const previous = JSON.stringify({ providers: { gateway: { apiKey: "secret", baseUrl: "https://old.test/v1" } } });
		const incoming = JSON.stringify({ providers: { gateway: { apiKey: null, baseUrl: "https://new.test/v1" } } });
		const merged = JSON.parse(preserveCustomProviderApiKeys(incoming, previous));

		expect(merged.providers.gateway).toEqual({ baseUrl: "https://new.test/v1" });
	});
});

describe("模型目录里的能力字段", () => {
	it("各家命名都能读出来，读不到就留空", () => {
		// 本机中转：context_window + modalities.input
		expect(catalogCapabilities({ context_window: 1_000_000, max_output_tokens: 32_000, modalities: { input: ["text", "image"], output: ["text"] } }))
			.toEqual({ contextWindow: 1_000_000, maxTokens: 32_000, vision: true });
		// OpenRouter：context_length + architecture.input_modalities + top_provider
		expect(catalogCapabilities({ context_length: 200_000, top_provider: { max_completion_tokens: 8192 }, architecture: { input_modalities: ["text"] } }))
			.toEqual({ contextWindow: 200_000, maxTokens: 8192, vision: false });
		// llama.cpp 风格：顶层 input_modalities + max_input_tokens，modalities 也可能是数组
		expect(catalogCapabilities({ max_input_tokens: 4096, input_modalities: ["text", "image"] })).toEqual({ contextWindow: 4096, vision: true });
		expect(catalogCapabilities({ modalities: ["text", "image"] })).toEqual({ vision: true });
		// 什么都没给就留空，让表单补缺省（不能自己编一个数）
		expect(catalogCapabilities({})).toEqual({});
		expect(catalogCapabilities({ context_window: 0, max_output_tokens: -1 })).toEqual({});
	});

	it("发现模型时把容量与视觉一起带回来", async () => {
		process.env.PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY = "1";
		await withCatalogServer((_request, response) => {
			response.end(JSON.stringify({ data: [
				{ id: "with-all", name: "全部都有", context_window: 1_000_000, max_output_tokens: 32_000, modalities: { input: ["text", "image"] } },
				{ id: "partial", context_length: 200_000, architecture: { input_modalities: ["text"] } },
				{ id: "plain" },
			] }));
		}, async (baseUrl) => {
			expect(await discoverModels({ baseUrl })).toEqual([
				{ id: "with-all", name: "全部都有", contextWindow: 1_000_000, maxTokens: 32_000, vision: true },
				{ id: "partial", contextWindow: 200_000, vision: false },
				{ id: "plain" },
			]);
		});
	});
});
