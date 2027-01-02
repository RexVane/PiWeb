/**
 * Shared contracts for Marketplace (`市场`) + Settings v2 (`设置`).
 * Frozen before parallel multi-Agent implementation — keep imports side-effect free.
 */

export type MarketplaceTabId = "discover" | "mcp" | "skills" | "plugins" | "prompts" | "memories" | "installed";

export type McpTransportKind = "stdio" | "http";

export type McpScope = "user" | "project";

export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

export type McpProtocol = "auto" | "2026-07-28";

export interface McpOAuthClientConfig {
	clientName?: string;
	clientId?: string;
	scope?: string;
	clientRegistration?: "auto" | "dcr" | "cimd";
}

export interface McpOAuthStartResult {
	status: "authorized" | "redirect";
	loginId?: string;
	authorizationUrl?: string;
}

export interface McpOAuthStatusResult {
	status: "pending" | "authorized" | "error";
	error?: string;
}

export interface McpServerView {
	name: string;
	scope: McpScope;
	transport: McpTransportKind;
	/** Configured enabled state in this server's defining file (defaults to true). */
	enabled: boolean;
	/** Effective enabled state after applying project override (if any). */
	effectiveEnabled: boolean;
	/** When defined in user scope and overridden in project scope, stores project override value. */
	projectOverrideEnabled?: boolean;
	/** Configured tool exposure in this server's defining file (defaults to "codemode" at runtime). */
	exposure?: McpExposure;
	/** Effective tool exposure after applying project override (defaults to "codemode"). */
	effectiveExposure?: McpExposure;
	/** When defined in user scope and exposure is overridden in project scope. */
	projectOverrideExposure?: McpExposure;
	/** MCP protocol revision ("auto" | "2026-07-28"). */
	protocol?: McpProtocol;
	description?: string;
	command?: string;
	args?: string[];
	cwd?: string;
	url?: string;
	/** All env keys present on the server config (literal secret values are never exposed). */
	envKeys: string[];
	/** Env entries whose configured value is a `${VAR}` or safe command reference string (empty string if secret literal). */
	envRefs: Record<string, string>;
	/** All HTTP header keys present on the server config (literal secret values are never exposed). */
	headerKeys: string[];
	/** Header entries whose configured value is a `${VAR}` / `Bearer ${VAR}` / safe command reference string (empty string if secret literal). */
	headerRefs: Record<string, string>;
	timeout?: number;
	invalidError?: string;
	hasAuthHeader?: boolean;
	oauthAuthorized?: boolean;
	oauthClientName?: string;
}

export interface McpListPayload {
	servers: McpServerView[];
	builtinMcpEnabled: boolean;
	globalConfigPath: string;
	projectConfigPath?: string;
	cwd: string;
	projectTrusted?: boolean;
}

export interface McpUpsertInput {
	name: string;
	scope: McpScope;
	transport: McpTransportKind;
	enabled?: boolean;
	exposure?: McpExposure;
	protocol?: McpProtocol;
	description?: string;
	command?: string;
	args?: string[];
	cwd?: string;
	/** Empty string for an existing key preserves the saved secret value unless listed in `clearEnvKeys`. */
	env?: Record<string, string>;
	clearEnvKeys?: string[];
	url?: string;
	/** Empty string for an existing key preserves the saved secret value unless listed in `clearHeaderKeys`. */
	headers?: Record<string, string>;
	clearHeaderKeys?: string[];
	oauth?: McpOAuthClientConfig;
	timeout?: number | null;
}

export interface McpTestResult {
	name: string;
	status: "connected" | "auth_required" | "error";
	latencyMs: number;
	tools: Array<{ name: string; description?: string }>;
	error?: string;
}

export interface McpParsedCandidate {
	name: string;
	transport: McpTransportKind;
	scope?: McpScope;
	command?: string;
	args?: string[];
	cwd?: string;
	env?: Record<string, string>;
	url?: string;
	headers?: Record<string, string>;
	description?: string;
	exposure?: McpExposure;
	timeout?: number;
	protocol?: McpProtocol;
}

export type SettingsSectionId =
	| "general"
	| "appearance"
	| "chat"
	| "notifications"
	| "shortcuts"
	| "models"
	| "proxy"
	| "dev"
	| "archive"
	| "remote"
	| "about";

export type PaneBorderStyle = "soft" | "standard" | "sharp";
