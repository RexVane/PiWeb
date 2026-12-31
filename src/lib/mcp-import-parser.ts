import { validateMcpServerConfig } from "@earendil-works/pi-mcp";
import type { McpParsedCandidate } from "./contracts/marketplace-settings";
import { BoundaryError } from "./path-boundary";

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
	const parsed = validateMcpServerConfig(suppliedName ?? "import", raw);
	if (parsed.kind === "invalid") throw new BoundaryError(parsed.error);
	const description = parsed.config.description === undefined ? {} : { description: parsed.config.description };
	if (parsed.kind === "http") {
		const { url, headers } = parsed.config;
		if (!/^https?:\/\/\S+$/i.test(url)) throw new BoundaryError("请输入有效的 HTTP(S) 地址。");
		const endpoint = new URL(url);
		const name = suppliedName ?? slug(endpoint.hostname + endpoint.pathname);
		return { name, transport: "http", url, ...(headers && { headers }), ...description };
	}
	const { command, args, env } = parsed.config;
	if (!command.trim()) throw new BoundaryError("MCP 启动命令不能为空。");
	const name = suppliedName ?? commandName(command, args ?? []);
	return { name, transport: "stdio", command, ...(args && { args }), ...(env && { env }), ...description };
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
	let name: string | undefined, url: string | undefined, type: string | undefined;
	let index = 3;
	while (index < tokens.length) {
		const token = tokens[index];
		if (token === "--") {
			index++;
			break;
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
		} else if (flag === "--transport" || flag === "-t") type = value;
		else if (flag === "--url") url = value;
		else if (flag !== "--scope" && flag !== "-s") throw new BoundaryError("不支持此 MCP 命令选项。");
		index++;
	}
	if (!name) throw new BoundaryError("mcp add 缺少服务名称。");
	if (!url && /^https?:\/\//i.test(tokens[index])) url = tokens[index++];
	if (url) {
		if (index !== tokens.length || env.size) throw new BoundaryError("HTTP 服务不能包含启动命令、参数或环境变量。");
		return candidate({ type, url, ...(headers.size && { headers: Object.fromEntries(headers) }) }, name);
	}
	if (headers.size || !tokens[index]) throw new BoundaryError("mcp add 缺少 HTTP 地址或启动命令。");
	return candidate({ type, command: tokens[index], args: tokens.slice(index + 1), ...(env.size && { env: Object.fromEntries(env) }) }, name);
}

export function parseMcpImportInput(raw: string): McpParsedCandidate[] {
	const input = raw.trim();
	if (!input) throw new BoundaryError("请输入 MCP 配置、命令或 URL。");
	if (input.startsWith("{")) {
		let config: unknown;
		try { config = JSON.parse(input); }
		catch { throw new BoundaryError("MCP 配置不是有效的 JSON。"); }
		if (!isObject(config)) throw new BoundaryError("MCP 配置必须是 JSON 对象。");
		if (!Object.hasOwn(config, "mcpServers")) return [candidate(config, config.name)];
		if (!isObject(config.mcpServers) || !Object.keys(config.mcpServers).length) {
			throw new BoundaryError("mcpServers 必须是包含至少一个服务的对象。");
		}
		return Object.entries(config.mcpServers).map(([name, server]) => candidate(server, name));
	}
	if (/^https?:\/\//i.test(input)) return [candidate({ url: input })];
	const line = input.replace(/\\\r?\n/g, " ");
	if (/[\r\n\0]/.test(line)) throw new BoundaryError("请一次只输入一条 MCP 命令。");
	const tokens = tokenize(line);
	if (["claude", "codex"].includes(tokens[0]) && tokens[1] === "mcp" && tokens[2] === "add") return [parseAdd(tokens)];
	const [command, ...args] = tokens;
	if (/^(npx|uvx|node)$/i.test(command) && args.some((arg) => arg && !arg.startsWith("-"))) {
		return [candidate({ command, args })];
	}
	throw new BoundaryError("无法识别 MCP 输入，请粘贴 JSON、mcp add 命令、npx/uvx/node 命令或 HTTP(S) 地址。");
}
