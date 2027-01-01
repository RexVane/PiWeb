import type { McpServerView } from "./contracts/marketplace-settings";

export const GITHUB_MCP = {
	name: "github",
	transport: "http",
	url: "https://api.githubcopilot.com/mcp/",
} as const;

export function isGitHubMcp(server: Pick<McpServerView, "name" | "url">): boolean {
	return server.name.toLowerCase() === GITHUB_MCP.name || server.url === GITHUB_MCP.url;
}
