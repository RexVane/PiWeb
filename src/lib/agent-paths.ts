import os from "node:os";
import path from "node:path";

function expandTilde(value: string): string {
	if (value === "~") return os.homedir();
	if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(os.homedir(), value.slice(2));
	return value;
}

/** Resolve Pi agent directory without importing the full Pi coding-agent runtime. */
export function getAgentDir(): string {
	const envDir = process.env.PI_CODING_AGENT_DIR;
	if (envDir) return expandTilde(envDir);
	return path.join(os.homedir(), ".pi", "agent");
}

/** Encode an absolute session JSONL path into a URL-safe ID. */
export function encodeSessionId(sessionPath: string): string {
	return Buffer.from(sessionPath, "utf8").toString("base64url");
}

/** Decode a URL-safe session ID back into its JSONL path. */
export function decodeSessionId(id: string): string {
	return Buffer.from(id, "base64url").toString("utf8");
}

/** Validate basic URL-safe session ID syntax before path resolution. */
export function isSessionId(id: string): boolean {
	return /^[A-Za-z0-9_-]+$/.test(id) && id.length > 8;
}
