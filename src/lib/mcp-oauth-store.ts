/**
 * Pi-compatible OAuth credential store & loopback login manager for HTTP MCP servers.
 * Uses only public exports from `@earendil-works/pi-mcp` and `@earendil-works/pi-mcp/oauth`.
 * Credentials live in `<agentDir>/mcp-auth.json`, keyed by `${mcpNamespace(name)}|${url}`.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import {
	completeMcpSignIn,
	createMcpAuthProvider,
	listenForLoopbackSignIn,
	startMcpSignIn,
	waitForLoopbackSignIn,
	type McpAuthProvider,
	type McpOAuthServerStore,
	type McpOAuthSettings,
	type McpOAuthState,
} from "@earendil-works/pi-mcp/oauth";
import { getAgentDir } from "./agent-paths";
import { replaceFileAtomically } from "./atomic-file";
import type { McpOAuthStartResult, McpOAuthStatusResult } from "./contracts/marketplace-settings";
import { redactSecrets } from "./secret-redaction";
import { withSettingsWriteLock } from "./settings-write-lock";

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const LOGIN_RETENTION_MS = 10 * 60 * 1000;
const AUTH_FILENAME = "mcp-auth.json";

const PI_CLIENT_METADATA_DOCUMENTS = {
	baseUrl: "https://pi.dev/oauth",
	listsRedirectUrl(callbackUrl: string | undefined): boolean {
		if (!callbackUrl) return true;
		try {
			const parsed = new URL(callbackUrl);
			return (
				parsed.protocol === "http:" &&
				(parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
				parsed.pathname === "/callback"
			);
		} catch {
			return false;
		}
	},
};

function authFilePath(): string {
	return path.join(getAgentDir(), AUTH_FILENAME);
}

function storeKeys(name: string, serverUrl: string): { key: string; legacyKey: string } {
	const legacyKey = String(new URL(serverUrl));
	return { key: `${mcpNamespace(name)}|${legacyKey}`, legacyKey };
}

function parseStates(raw: string): Record<string, McpOAuthState> {
	if (!raw.trim()) return {};
	const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
	return parsed && typeof parsed === "object" && !Array.isArray(parsed)
		? (parsed as Record<string, McpOAuthState>)
		: {};
}

async function readStatesFile(file: string): Promise<Record<string, McpOAuthState>> {
	try {
		return parseStates(await fs.readFile(file, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

async function writeStatesFile(file: string, states: Record<string, McpOAuthState>): Promise<void> {
	await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	const temporary = `${file}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, `${JSON.stringify(states, null, 2)}\n`, { flag: "wx", mode: 0o600 });
		await replaceFileAtomically(temporary, file);
	} finally {
		await fs.unlink(temporary).catch(() => undefined);
	}
}

const refreshChains = new Map<string, Promise<unknown>>();

function withInProcessRefreshLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
	const previous = refreshChains.get(key) ?? Promise.resolve();
	const next = previous.then(fn, fn);
	const settled = next.then(
		() => undefined,
		() => undefined,
	);
	refreshChains.set(key, settled);
	void settled.finally(() => {
		if (refreshChains.get(key) === settled) refreshChains.delete(key);
	});
	return next;
}

export function forMcpOAuthServer(name: string, serverUrl: string): McpOAuthServerStore {
	const { key, legacyKey } = storeKeys(name, serverUrl);
	return {
		async load(): Promise<McpOAuthState | undefined> {
			const file = authFilePath();
			return withSettingsWriteLock(file, async () => {
				const states = await readStatesFile(file);
				if (states[key] || !states[legacyKey]) return states[key];
				const migrated = states[legacyKey];
				states[key] = migrated;
				delete states[legacyKey];
				await writeStatesFile(file, states);
				return migrated;
			});
		},
		async save(state: McpOAuthState): Promise<void> {
			const file = authFilePath();
			await withSettingsWriteLock(file, async () => {
				const states = await readStatesFile(file);
				states[key] = state;
				await writeStatesFile(file, states);
			});
		},
		withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
			return withInProcessRefreshLock(`${authFilePath()}::${key}`, fn);
		},
	};
}

export async function hasMcpOAuthTokens(name: string, serverUrl: string): Promise<boolean> {
	try {
		const { key, legacyKey } = storeKeys(name, serverUrl);
		const states = await readStatesFile(authFilePath());
		const entry = states[key] ?? states[legacyKey];
		return Boolean(entry?.tokens?.access_token);
	} catch {
		return false;
	}
}

export async function removeMcpOAuthTokens(name: string, serverUrl: string): Promise<boolean> {
	const file = authFilePath();
	const { key, legacyKey } = storeKeys(name, serverUrl);
	return withSettingsWriteLock(file, async () => {
		const states = await readStatesFile(file);
		const stored = key in states ? key : legacyKey in states ? legacyKey : undefined;
		if (!stored) return false;
		delete states[stored];
		await writeStatesFile(file, states);
		return true;
	});
}

export function createPiMcpAuthProvider(
	name: string,
	serverUrl: string,
	settings?: McpOAuthSettings,
): McpAuthProvider {
	return createMcpAuthProvider({
		serverUrl,
		store: forMcpOAuthServer(name, serverUrl),
		settings: () => settings ?? {},
		onChallenge: () => undefined,
		clientName: "pi",
		clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS,
	});
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function renderCallbackPage(page: { ok: boolean; message?: string; details?: string }): string {
	const title = page.ok ? "授权已完成 · PiWeb" : "授权失败 · PiWeb";
	const heading = page.ok ? "已成功连接 MCP 服务" : "MCP 授权失败";
	const body = page.ok
		? "你可以关闭此浏览器标签页，返回 PiWeb 查看连接状态。"
		: escapeHtml(redactSecrets([page.message, page.details].filter(Boolean).join(" — ") || "请返回 PiWeb 重试。"));
	const accent = page.ok ? "#10b981" : "#ef4444";
	return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#16181d;color:#eceff4;font-family:system-ui,-apple-system,sans-serif;"><div style="max-width:440px;padding:28px 32px;border-radius:16px;background:#1f2430;border:1px solid #353c4d;text-align:center;"><div style="width:44px;height:44px;margin:0 auto 14px;border-radius:999px;background:${accent}22;color:${accent};display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700;">${page.ok ? "✓" : "!"}</div><h1 style="margin:0 0 8px;font-size:18px;font-weight:600;">${heading}</h1><p style="margin:0;font-size:13.5px;line-height:1.55;color:#a5b0c2;">${body}</p></div></body></html>`;
}

interface PendingOAuthLogin {
	status: "pending" | "authorized" | "error";
	error?: string;
	controller: AbortController;
	createdAt: number;
	finishedAt?: number;
}

const pendingLogins = new Map<string, PendingOAuthLogin>();

function pruneLogins(): void {
	const now = Date.now();
	for (const [id, entry] of pendingLogins) {
		if (entry.finishedAt && now - entry.finishedAt > LOGIN_RETENTION_MS) {
			pendingLogins.delete(id);
		}
	}
}

export async function startWebMcpOAuthLogin(options: {
	name: string;
	serverUrl: string;
	settings?: McpOAuthSettings;
	onAuthorized?: () => Promise<void> | void;
}): Promise<McpOAuthStartResult> {
	pruneLogins();
	const settings = options.settings ?? {};
	const store = forMcpOAuthServer(options.name, options.serverUrl);
	const { callback, redirectUrl } = await listenForLoopbackSignIn({
		serverUrl: options.serverUrl,
		store,
		settings,
		clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS,
		renderPage: renderCallbackPage,
	});
	const signIn = {
		serverUrl: options.serverUrl,
		store,
		settings,
		redirectUrl,
		clientName: "pi",
		clientMetadataDocuments: PI_CLIENT_METADATA_DOCUMENTS,
	};
	let started;
	try {
		started = await startMcpSignIn(signIn);
	} catch (error) {
		await callback.close().catch(() => undefined);
		throw error;
	}
	if (started.kind === "authorized") {
		await callback.close().catch(() => undefined);
		await options.onAuthorized?.();
		return { status: "authorized" };
	}

	const loginId = randomUUID();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error("OAuth 授权等待超时，请重试。")), LOGIN_TIMEOUT_MS);
	const entry: PendingOAuthLogin = {
		status: "pending",
		controller,
		createdAt: Date.now(),
	};
	pendingLogins.set(loginId, entry);

	void (async () => {
		try {
			const response = await waitForLoopbackSignIn({
				callback,
				authorization: started,
				signal: controller.signal,
			});
			await completeMcpSignIn({ ...signIn, authorization: started, response, signal: controller.signal });
			entry.status = "authorized";
			await options.onAuthorized?.();
		} catch (error) {
			entry.status = "error";
			entry.error = redactSecrets(error instanceof Error ? error.message : "OAuth 授权失败。");
		} finally {
			clearTimeout(timer);
			entry.finishedAt = Date.now();
			await callback.close().catch(() => undefined);
		}
	})();

	return {
		status: "redirect",
		loginId,
		authorizationUrl: started.authorizationUrl,
	};
}

export function getWebMcpOAuthLoginStatus(loginId: string): McpOAuthStatusResult {
	pruneLogins();
	const entry = pendingLogins.get(loginId);
	if (!entry) return { status: "error", error: "未找到对应的授权会话，请重新发起授权。" };
	if (entry.status === "error") return { status: "error", error: entry.error || "OAuth 授权失败。" };
	return { status: entry.status };
}
