import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	isMcpServerOverride,
	McpAuthRequiredError,
	McpClient,
	StdioTransport,
	StreamableHttpTransport,
	validateMcpServerConfig,
} from "@earendil-works/pi-mcp";
import type { McpListPayload, McpScope, McpServerView, McpTestResult, McpUpsertInput } from "./contracts/marketplace-settings";
import { reloadSessionsForCwd } from "./agent-manager";
import { replaceFileAtomically } from "./atomic-file";
import { BoundaryError } from "./path-boundary";
import { getAgentDir, reloadAllLoaders, resolveProjectTrust } from "./pi";
import { listLoadedExtensions, ResourceRefreshError, toggleExtension } from "./plugins-service";
import { FileSizeLimitError, readFileBounded } from "./read-file-bounded";
import { redactSecrets } from "./secret-redaction";
import { withSettingsWriteLock } from "./settings-write-lock";

const MAX_CONFIG_BYTES = 1024 * 1024;
const TEST_TIMEOUT_MS = 12_000;
const ENV_REFERENCE = /^(?:Bearer\s+)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*\})+$/;
type Fields = Record<string, unknown>;
type ServerTarget = { name: string; scope: McpScope; cwd: string };

function isObject(value: unknown): value is Fields {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertTarget({ name, scope }: Pick<ServerTarget, "name" | "scope">): void {
	if (typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
		throw new BoundaryError("MCP 名称应为 1–64 个字母、数字、下划线或连字符。");
	}
	if (scope !== "user" && scope !== "project") throw new BoundaryError("MCP 作用域必须是 user 或 project。");
}

function configPath(scope: McpScope, cwd: string): string {
	return path.join(scope === "project" ? path.join(cwd, ".pi") : getAgentDir(), "mcp.json");
}

async function checkProjectDirectory(file: string): Promise<void> {
	const directory = await fs.lstat(path.dirname(file));
	if (!directory.isDirectory() || directory.isSymbolicLink()) throw new BoundaryError("项目 .pi 目录不能是链接。");
}

async function readConfig(scope: McpScope, cwd: string): Promise<{ document: Fields; servers: Map<string, unknown> }> {
	const file = configPath(scope, cwd);
	const label = scope === "project" ? "项目 .pi/mcp.json" : "用户 mcp.json";
	let document: unknown;
	try {
		if (scope === "project") await checkProjectDirectory(file);
		const stat = await fs.lstat(file);
		if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new BoundaryError(`${label} 必须是普通文件，不能是链接。`);
		const text = (await readFileBounded(file, MAX_CONFIG_BYTES)).toString("utf8");
		document = JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { document: {}, servers: new Map() };
		if (error instanceof SyntaxError) throw new BoundaryError(`${label} 不是有效的 JSON，请修复文件后重试。`);
		if (error instanceof FileSizeLimitError) throw new BoundaryError(`${label} 超过 1 MB 限制。`);
		throw error;
	}
	if (!isObject(document) || (document.mcpServers !== undefined && !isObject(document.mcpServers))) {
		throw new BoundaryError(`${label} 和其中的 mcpServers 必须是 JSON 对象。`);
	}
	return { document, servers: new Map(Object.entries(document.mcpServers ?? {})) };
}

function maskedRefs(values: unknown): Record<string, string> {
	if (!isObject(values)) return {};
	return Object.fromEntries(Object.entries(values).map(([key, value]) => [
		key, typeof value === "string" && ENV_REFERENCE.test(value) ? value : "",
	]));
}

function serverView(name: string, scope: McpScope, raw: unknown, override?: Fields): McpServerView {
	const entry = isObject(raw) ? raw : {};
	const parsed = validateMcpServerConfig(name, raw);
	let invalidError = parsed.kind === "invalid" ? redactSecrets(parsed.error) : undefined;
	const enabled = entry.enabled !== false;
	let projectOverrideEnabled: boolean | undefined;
	if (override) {
		if (Object.keys(override).some((key) => !["enabled", "exposure", "toolExposure"].includes(key))) {
			invalidError = "项目覆盖只能修改 enabled、exposure 或 toolExposure。";
		} else if (override.enabled !== undefined && typeof override.enabled !== "boolean") {
			invalidError = "项目覆盖的 enabled 必须是布尔值。";
		} else projectOverrideEnabled = override.enabled;
	}
	const envRefs = maskedRefs(entry.env);
	const headerRefs = maskedRefs(entry.headers);
	return {
		name, scope, enabled, effectiveEnabled: projectOverrideEnabled ?? enabled, projectOverrideEnabled,
		transport: parsed.kind !== "invalid" ? parsed.kind : "url" in entry ? "http" : "stdio",
		description: typeof entry.description === "string" ? redactSecrets(entry.description) : undefined,
		command: typeof entry.command === "string" ? redactSecrets(entry.command) : undefined,
		args: Array.isArray(entry.args) && entry.args.every((arg) => typeof arg === "string") ? entry.args.map(redactSecrets) : undefined,
		cwd: typeof entry.cwd === "string" ? redactSecrets(entry.cwd) : undefined,
		url: typeof entry.url === "string" ? redactSecrets(entry.url) : undefined,
		envKeys: Object.keys(envRefs), envRefs, headerKeys: Object.keys(headerRefs), headerRefs,
		timeout: typeof entry.timeout === "number" ? entry.timeout : undefined,
		invalidError,
	};
}

export async function listMcpServers(cwd: string): Promise<McpListPayload> {
	const [user, project, extensions] = await Promise.all([
		readConfig("user", cwd), readConfig("project", cwd), listLoadedExtensions(cwd),
	]);
	const servers = new Map<string, McpServerView>();
	for (const [name, raw] of user.servers) servers.set(name, serverView(name, "user", raw));
	for (const [name, raw] of project.servers) {
		if (isObject(raw) && isMcpServerOverride(raw) && user.servers.has(name)) {
			servers.set(name, serverView(name, "user", user.servers.get(name), raw));
		} else servers.set(name, serverView(name, "project", raw));
	}
	return {
		cwd, servers: [...servers.values()],
		globalConfigPath: configPath("user", cwd), projectConfigPath: configPath("project", cwd),
		builtinMcpEnabled: !extensions.some((extension) => extension.path === "builtin:mcp" && extension.disabled),
	};
}

async function changeConfig(scope: McpScope, cwd: string, change: (servers: Map<string, unknown>) => boolean | Promise<boolean>): Promise<boolean> {
	const file = configPath(scope, cwd);
	const changed = await withSettingsWriteLock(file, async () => {
		const { document, servers } = await readConfig(scope, cwd);
		if (!await change(servers)) return false;
		document.mcpServers = Object.fromEntries(servers);
		const text = JSON.stringify(document, null, 2) + "\n";
		if (Buffer.byteLength(text) > MAX_CONFIG_BYTES) throw new BoundaryError("mcp.json 超过 1 MB 限制。");
		await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
		if (scope === "project") await checkProjectDirectory(file);
		const temporary = `${file}.${randomUUID()}.tmp`;
		try {
			await fs.writeFile(temporary, text, { flag: "wx", mode: 0o600 });
			await replaceFileAtomically(temporary, file);
		} finally { await fs.unlink(temporary).catch(() => undefined); }
		return true;
	});
	if (!changed) return false;
	const failures: unknown[] = [];
	try { await reloadAllLoaders(); } catch (error) { failures.push(error); }
	try { await reloadSessionsForCwd(scope === "project" ? cwd : undefined); } catch (error) { failures.push(error); }
	if (failures.length) throw new ResourceRefreshError("MCP 配置已保存，但刷新失败，请重载会话。", { cause: new AggregateError(failures) });
	return true;
}

function mergeSecrets(saved: unknown, submitted?: Record<string, string>, clear: string[] = []): Fields | undefined {
	if (!Array.isArray(clear) || !clear.every((key) => typeof key === "string")) throw new BoundaryError("待清除的键必须是字符串数组。");
	if (submitted !== undefined && !isObject(submitted)) throw new BoundaryError("env 或 headers 必须是对象。");
	const values = new Map(Object.entries(isObject(saved) ? saved : {}));
	for (const [key, value] of Object.entries(submitted ?? {})) {
		if (value !== "" || !values.has(key)) values.set(key, value);
	}
	for (const key of clear) values.delete(key);
	return values.size ? Object.fromEntries(values) : undefined;
}

function checkedConfig(name: string, entry: unknown) {
	const parsed = validateMcpServerConfig(name, entry);
	if (parsed.kind === "invalid") throw new BoundaryError(redactSecrets(parsed.error));
	if (parsed.kind === "stdio" && !parsed.config.command.trim()) throw new BoundaryError("MCP 启动命令不能为空。");
	return parsed;
}

export async function upsertMcpServer(input: McpUpsertInput, cwd: string): Promise<void> {
	assertTarget(input);
	const { name, scope, transport } = input;
	if (transport !== "stdio" && transport !== "http") throw new BoundaryError("MCP 传输方式必须是 stdio 或 http。");
	await changeConfig(scope, cwd, (servers) => {
		const saved = servers.get(name);
		const previous = isObject(saved) ? saved : {};
		const entry: Fields = { ...previous, description: input.description, timeout: input.timeout };
		if (input.enabled !== undefined) entry.enabled = input.enabled;
		for (const key of ["type", "command", "args", "cwd", "env", "url", "headers"]) delete entry[key];
		if (transport === "stdio") {
			delete entry.oauth;
			delete entry.auth;
			entry.command = input.command;
			entry.args = input.args;
			entry.cwd = input.cwd;
			entry.env = mergeSecrets(previous.env, input.env, input.clearEnvKeys);
		} else {
			entry.url = typeof previous.url === "string" && input.url === redactSecrets(previous.url) ? previous.url : input.url;
			entry.headers = mergeSecrets(previous.headers, input.headers, input.clearHeaderKeys);
		}
		checkedConfig(name, entry);
		servers.set(name, entry);
		return true;
	});
}

export async function toggleMcpServer(input: ServerTarget & { enabled: boolean; projectOverride?: boolean }): Promise<void> {
	assertTarget(input);
	const { name, scope, cwd, enabled, projectOverride } = input;
	if (typeof enabled !== "boolean" || (projectOverride !== undefined && typeof projectOverride !== "boolean")) {
		throw new BoundaryError("enabled 和 projectOverride 必须是布尔值。");
	}
	await changeConfig(projectOverride ? "project" : scope, cwd, async (servers) => {
		const saved = servers.get(name);
		if (projectOverride) {
			if (saved !== undefined && (!isObject(saved) || !isMcpServerOverride(saved))) {
				throw new BoundaryError("项目中已有同名服务，不能用开关覆盖它。");
			}
			const user = (await readConfig("user", cwd)).servers.get(name);
			if (!isObject(user) || isMcpServerOverride(user)) throw new BoundaryError("找不到要覆盖的用户 MCP 服务。");
			const override = { ...saved };
			if (enabled === (user.enabled !== false)) delete override.enabled;
			else override.enabled = enabled;
			if (!Object.keys(override).length) return servers.delete(name);
			servers.set(name, override);
		} else {
			if (!isObject(saved)) throw new BoundaryError("找不到指定作用域中的 MCP 服务。");
			servers.set(name, { ...saved, enabled });
		}
		return true;
	});
}

export async function removeMcpServer(input: ServerTarget): Promise<boolean> {
	assertTarget(input);
	return changeConfig(input.scope, input.cwd, (servers) => servers.delete(input.name));
}

export async function enableBuiltinMcp(cwd: string): Promise<void> {
	await toggleExtension("builtin:mcp", false, cwd);
}

function expandValues(values: Record<string, string> | undefined, secrets: Set<string>): Record<string, string> | undefined {
	if (!values) return undefined;
	return Object.fromEntries(Object.entries(values).map(([key, value]) => {
		const expanded = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, variable: string) => {
			const resolved = process.env[variable];
			if (resolved === undefined) throw new Error(`MCP 所需的环境变量 ${variable} 未设置。`);
			if (resolved) secrets.add(resolved);
			return resolved;
		});
		if (expanded) secrets.add(expanded);
		const token = /^(?:Bearer|Basic)\s+(.+)$/i.exec(expanded)?.[1];
		if (token) secrets.add(token);
		return [key, expanded];
	}));
}

function expandHome(value: string): string {
	return /^~[\\/]/.test(value) ? path.join(os.homedir(), value.slice(2)) : value;
}

async function probe(client: McpClient, transport: StdioTransport | StreamableHttpTransport) {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const deadline = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				const timeout = new Error("MCP 连接测试超时（12 秒）。");
				reject(timeout);
				controller.abort(timeout);
			}, TEST_TIMEOUT_MS);
		});
		const connectAndList = async () => {
			await client.connect(transport);
			controller.signal.throwIfAborted();
			return client.listTools({ signal: controller.signal });
		};
		return await Promise.race([connectAndList(), deadline]);
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

export async function testMcpServer(input: ServerTarget): Promise<McpTestResult> {
	assertTarget(input);
	const { name, scope, cwd } = input;
	const { servers } = await readConfig(scope, cwd);
	if (!servers.has(name)) throw new BoundaryError("找不到指定作用域中的 MCP 服务。");
	const parsed = checkedConfig(name, servers.get(name));
	if (scope === "project" && !resolveProjectTrust(cwd).trusted) throw new BoundaryError("请先信任此项目，再测试项目中的 MCP 服务。");
	const started = Date.now();
	const secrets = new Set<string>();
	const redact = (text: string) => {
		for (const value of secrets) text = text.replaceAll(value, "***");
		return redactSecrets(text);
	};
	let transport: StdioTransport | StreamableHttpTransport | undefined;
	let client: McpClient | undefined;
	try {
		if (parsed.kind === "stdio") {
			const config = parsed.config;
			transport = new StdioTransport({
				command: expandHome(config.command), args: config.args?.map(expandHome),
				cwd: path.resolve(cwd, expandHome(config.cwd ?? ".")), env: expandValues(config.env, secrets),
			});
		} else {
			transport = new StreamableHttpTransport({
				url: parsed.config.url, headers: expandValues(parsed.config.headers, secrets), openGetStream: false,
			});
		}
		client = new McpClient({
			name: "piweb", version: "1", protocol: parsed.config.protocol,
			requestTimeoutMs: TEST_TIMEOUT_MS, connectTimeoutMs: TEST_TIMEOUT_MS,
		});
		const tools = await probe(client, transport);
		return {
			name, status: "connected", latencyMs: Date.now() - started,
			tools: tools.map((tool) => ({ name: redact(tool.name), ...(tool.description && { description: redact(tool.description) }) })),
		};
	} catch (error) {
		return {
			name, status: error instanceof McpAuthRequiredError ? "auth_required" : "error",
			latencyMs: Date.now() - started, tools: [], error: redact(error instanceof Error ? error.message : "MCP 连接失败。"),
		};
	} finally {
		await Promise.allSettled([client, transport].map(async (resource) => resource?.close()));
	}
}
