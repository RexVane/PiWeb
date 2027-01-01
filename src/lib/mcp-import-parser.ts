import { validateMcpServerConfig } from "@earendil-works/pi-mcp";
import type { McpExposure, McpParsedCandidate, McpProtocol } from "./contracts/marketplace-settings";
import { BoundaryError } from "./path-boundary";

export function isMcpExposure(value: unknown): value is McpExposure {
	return value === "codemode" || value === "deferred" || value === "direct" || value === "hidden";
}

export function normalizeMcpExposure(value: unknown): McpExposure | undefined {
	if (value === "codemode-deferred") return "codemode";
	return isMcpExposure(value) ? value : undefined;
}

export function isMcpProtocol(value: unknown): value is McpProtocol {
	return value === "auto" || value === "2026-07-28";
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function slug(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 64).replace(/^[-_]+|[-_]+$/g, "") || "mcp-server";
}

function commandName(command: string, args: string[]): string {
	const executable = command.split(/[\\/]/).pop()!.replace(/\.(?:cmd|exe)$/i, "");
	const target = /^(?:npx|uvx|node)$/i.test(executable) ? args.find((arg) => !arg.startsWith("-")) : undefined;
	const basename = (target || executable).split(/[\\/]/).pop()!;
	return slug(basename.replace(/@.+$/, "").replace(/\.(?:[cm]?[jt]s|py)$/i, ""));
}

function candidate(raw: unknown, suppliedName?: unknown): McpParsedCandidate {
	if (!isObject(raw) || (raw.command !== undefined && raw.url !== undefined)) {
		throw new BoundaryError("每个 MCP 服务必须只指定 command 或 url 其中一项。");
	}
	if (suppliedName !== undefined && (typeof suppliedName !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(suppliedName))) {
		throw new BoundaryError("MCP 名称应为 1–64 个字母、数字、下划线或连字符。");
	}
	const exposure = normalizeMcpExposure(raw.exposure);
	if (raw.exposure !== undefined && !exposure) throw new BoundaryError("MCP exposure 必须是 codemode、deferred、direct 或 hidden。");
	const { protocol, timeout } = raw;
	if (protocol !== undefined && !isMcpProtocol(protocol)) throw new BoundaryError("MCP protocol 必须是 auto 或 2026-07-28。");
	if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)) {
		throw new BoundaryError("MCP timeout 必须是正的有限秒数。");
	}
	const parsed = validateMcpServerConfig(suppliedName ?? "import", raw);
	if (parsed.kind === "invalid") throw new BoundaryError(parsed.error);
	const { description } = parsed.config;
	const settings = {
		...(description !== undefined && { description }),
		...(exposure !== undefined && { exposure }),
		...(timeout !== undefined && { timeout }),
		...(protocol !== undefined && { protocol }),
	};
	if (parsed.kind === "http") {
		const { url, headers } = parsed.config;
		if (raw.cwd !== undefined) throw new BoundaryError("HTTP 服务不能指定 cwd。");
		if (!/^https?:\/\/\S+$/i.test(url)) throw new BoundaryError("请输入有效的 HTTP(S) 地址。");
		const endpoint = new URL(url);
		const name = suppliedName ?? slug(endpoint.hostname + endpoint.pathname);
		return { name, transport: "http", url, ...(headers && { headers }), ...settings };
	}
	const { command, args, env, cwd } = parsed.config;
	if (!command.trim()) throw new BoundaryError("MCP 启动命令不能为空。");
	const name = suppliedName ?? commandName(command, args ?? []);
	return { name, transport: "stdio", command, ...(args && { args }), ...(env && { env }), ...(cwd !== undefined && { cwd }), ...settings };
}

function tokenize(line: string): string[] {
	const tokens: string[] = [];
	let quote = "", token = "", started = false;
	for (let index = 0; index < line.length; index++) {
		const char = line[index];
		if (!quote && /\s/.test(char)) {
			if (started) tokens.push(token);
			token = "";
			started = false;
			continue;
		}
		started = true;
		const next = line[index + 1];
		if (char === quote) quote = "";
		else if (!quote && (char === '"' || char === "'")) quote = char;
		else if (char === "\\" && quote !== "'" && next && (next === '"' || (!quote && /['\s]/.test(next)))) {
			token += next;
			index++;
		} else token += char;
	}
	if (quote) throw new BoundaryError("MCP 命令中的引号未闭合。");
	if (started) tokens.push(token);
	return tokens;
}

function parseAdd(tokens: string[]): McpParsedCandidate {
	const env = new Map<string, string>();
	const headers = new Map<string, string>();
	const server: Record<string, unknown> = {};
	let name: string | undefined, url: string | undefined;
	let local = false;
	let index = 3;
	while (index < tokens.length) {
		const token = tokens[index];
		if (token === "--") {
			index++;
			break;
		}
		if (token === "-l" || token === "--local") {
			local = true;
			index++;
			continue;
		}
		if (!token.startsWith("-")) {
			if (name === undefined) name = token;
			else if (!url && /^https?:\/\//i.test(token)) url = token;
			else break;
			index++;
			continue;
		}
		const [flag] = token.split("=", 1);
		const value = flag === token ? tokens[++index] : token.slice(flag.length + 1);
		if (!value || value === "--") throw new BoundaryError("MCP 命令选项缺少参数。");
		if (flag === "--env" || flag === "-e") {
			const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(value);
			if (!match) throw new BoundaryError("--env 应使用 KEY=VALUE 格式。");
			env.set(match[1], match[2]);
		} else if (flag === "--header" || flag === "-H") {
			const match = /^([^:\s]+):\s*(.*)$/.exec(value);
			if (!match) throw new BoundaryError("--header 应使用 Key: Value 格式。");
			headers.set(match[1], match[2]);
		} else if (flag === "--bearer-token-env-var" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
			headers.set("Authorization", `Bearer \${${value}}`);
		} else if (flag === "--scope" || flag === "-s") {
			if (!["project", "local", "user", "global"].includes(value)) throw new BoundaryError("MCP --scope 作用域无效。");
			local = value === "project" || value === "local";
		} else if (flag === "--transport" || flag === "-t") server.type = value;
		else if (flag === "--url") url = value;
		else if (flag === "--exposure") server.exposure = value;
		else if (flag === "--timeout") server.timeout = Number(value);
		else if (flag === "--protocol") server.protocol = value;
		else if (flag === "--description" || flag === "-d") server.description = value;
		else if (flag === "--cwd") server.cwd = value;
		else throw new BoundaryError("不支持此 MCP 命令选项。");
		index++;
	}
	if (!name) throw new BoundaryError("mcp add 缺少服务名称。");
	if (!url && /^https?:\/\//i.test(tokens[index])) url = tokens[index++];
	if (url) {
		if (index !== tokens.length || env.size) throw new BoundaryError("HTTP 服务不能包含启动命令、参数或环境变量。");
		server.url = url;
		if (headers.size) server.headers = Object.fromEntries(headers);
	} else {
		if (headers.size || !tokens[index]) throw new BoundaryError("mcp add 缺少 HTTP 地址或启动命令。");
		server.command = tokens[index];
		server.args = tokens.slice(index + 1);
		if (env.size) server.env = Object.fromEntries(env);
	}
	const parsed = candidate(server, name);
	if (local) parsed.scope = "project";
	return parsed;
}

export function parseMcpImportInput(raw: string): McpParsedCandidate[] {
	const input = raw.trim();
	if (!input) throw new BoundaryError("请输入 MCP 配置、命令或 URL。");
	if (input.startsWith("{")) {
		let config: unknown;
		try { config = JSON.parse(input); }
		catch { throw new BoundaryError("MCP 配置不是有效的 JSON。"); }
		if (!isObject(config)) throw new BoundaryError("MCP 配置必须是 JSON 对象。");
		const key = Object.hasOwn(config, "mcpServers") ? "mcpServers" : "servers";
		if (!Object.hasOwn(config, key)) return [candidate(config, config.name)];
		const servers = config[key];
		if (!isObject(servers) || !Object.keys(servers).length) {
			throw new BoundaryError(`${key} 必须是包含至少一个服务的对象。`);
		}
		return Object.entries(servers).map(([name, server]) => candidate(server, name));
	}
	if (/^https?:\/\//i.test(input)) return [candidate({ url: input })];
	const line = input.replace(/\\\r?\n/g, " ");
	if (/[\r\n\0]/.test(line)) throw new BoundaryError("请一次只输入一条 MCP 命令。");
	const tokens = tokenize(line);
	if (["claude", "codex", "pi"].includes(tokens[0]) && tokens[1] === "mcp" && tokens[2] === "add") return [parseAdd(tokens)];
	const [command, ...args] = tokens;
	if (/^(npx|uvx|node)$/i.test(command) && args.some((arg) => arg && !arg.startsWith("-"))) {
		return [candidate({ command, args })];
	}
	throw new BoundaryError("无法识别 MCP 输入，请粘贴 JSON、mcp add 命令、npx/uvx/node 命令或 HTTP(S) 地址。");
}
