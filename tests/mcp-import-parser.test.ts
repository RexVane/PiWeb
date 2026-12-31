import { describe, expect, it } from "vitest";
import { parseMcpImportInput } from "../src/lib/mcp-import-parser";

describe("parseMcpImportInput", () => {
	it("parses every server in order, keeping only import fields and never expanding references", () => {
		const input = JSON.stringify({ mcpServers: {
			Local_1: { command: "node", args: ["index.js"], env: { HOME: "${HOME}" }, enabled: false, description: "local" },
			remote: { type: "streamable-http", url: "https://example.org/mcp", headers: { Authorization: "Bearer ${TOKEN}" }, oauth: { clientId: "other" } },
		} });
		expect(parseMcpImportInput(input)).toEqual([
			{ name: "Local_1", transport: "stdio", command: "node", args: ["index.js"], env: { HOME: "${HOME}" }, description: "local" },
			{ name: "remote", transport: "http", url: "https://example.org/mcp", headers: { Authorization: "Bearer ${TOKEN}" } },
		]);
	});

	it("supports single server objects with an optional name", () => {
		expect(parseMcpImportInput('{"name":"local","command":"python","args":["-m","demo"]}')).toEqual([
			{ name: "local", transport: "stdio", command: "python", args: ["-m", "demo"] },
		]);
		expect(parseMcpImportInput('{"url":"https://Example.org/api"}')).toEqual([
			{ name: "example-org-api", transport: "http", url: "https://Example.org/api" },
		]);
		expect(parseMcpImportInput('{"command":"npx","args":["-y","@org/abc@1.2.3"]}')[0].name).toBe("abc");
	});

	it("handles quoted or empty arguments, multiple env flags and a literal argument separator", () => {
		const input = `claude mcp add -s user -e 'FIRST=a=b c' demo --env=SECOND= -- node "dir/my app.js" '' --env child -- --flag`;
		expect(parseMcpImportInput(input)).toEqual([{
			name: "demo", transport: "stdio", command: "node", env: { FIRST: "a=b c", SECOND: "" },
			args: ["dir/my app.js", "", "--env", "child", "--", "--flag"],
		}]);
	});

	it("handles the Codex command syntax and leaves quoted Windows paths intact", () => {
		const input = 'codex mcp add local --env TOKEN=${TOKEN} -- node "C:\\my tools\\demo.js" --label "a \\"quote\\""';
		expect(parseMcpImportInput(input)).toEqual([{
			name: "local", transport: "stdio", command: "node", env: { TOKEN: "${TOKEN}" },
			args: ["C:\\my tools\\demo.js", "--label", 'a "quote"'],
		}]);
	});

	it("parses HTTP flags on either side of the name and URL", () => {
		const input = 'claude mcp add --transport http -H "X-Info: a: b" docs https://docs.example/mcp --header "Authorization: Bearer ${DOCS}"';
		expect(parseMcpImportInput(input)).toEqual([{
			name: "docs", transport: "http", url: "https://docs.example/mcp",
			headers: { "X-Info": "a: b", Authorization: "Bearer ${DOCS}" },
		}]);
		expect(parseMcpImportInput("codex mcp add docs --url=https://docs.example --bearer-token-env-var DOCS")).toEqual([{
			name: "docs", transport: "http", url: "https://docs.example", headers: { Authorization: "Bearer ${DOCS}" },
		}]);
		expect(parseMcpImportInput("codex mcp add local -- http://localhost:3100")[0]).toMatchObject({ name: "local", transport: "http" });
	});

	it.each([
		["npx -y @vendor/server-filesystem@latest /work", "server-filesystem", "npx", ["-y", "@vendor/server-filesystem@latest", "/work"]],
		["uvx mcp-server-time --tz Asia/Shanghai", "mcp-server-time", "uvx", ["mcp-server-time", "--tz", "Asia/Shanghai"]],
		['node "./tools/My Server.mjs" --debug', "my-server", "node", ["./tools/My Server.mjs", "--debug"]],
	] as const)("derives a clean package/script slug for %s", (input, name, command, args) => {
		expect(parseMcpImportInput(input)).toEqual([{ name, transport: "stdio", command, args }]);
	});

	it("uses the hostname and path, not the query string, for a bounded HTTP slug", () => {
		const url = "https://svc.example.com:1234/tools/v1?key=value#mcp";
		expect(parseMcpImportInput(`  ${url}\n`)).toEqual([{ name: "svc-example-com-tools-v1", transport: "http", url }]);
		expect(parseMcpImportInput(`http://localhost/${"x".repeat(100)}`)[0].name).toMatch(/^[a-z0-9_-]{1,64}$/);
	});

	it.each([
		" ", "not a command", "[]", "{bad", "{}", '{"mcpServers":{}}', '{"mcpServers":{"bad":null}}',
		'{"command":"node","url":"https://example.org"}', '{"command":" "}', '{"command":"node","args":[5]}',
		'{"command":"x","env":{"K":false}}', '{"url":"file:///tmp/a"}', "https://", "npx -y", 'node "unterminated',
		"codex mcp add", "claude mcp add name --", "codex mcp add one --env malformed -- node index.js",
		"claude mcp add -H malformed demo https://example.org", "claude mcp add --transport sse demo https://example.org",
		"node file.js\nnode second.js",
	])("rejects unparseable input: %s", (input) => {
		expect(() => parseMcpImportInput(input)).toThrow(/\S/);
	});
});
