/**
 * 无文件夹对话与虚拟工作区的服务端受管目录：
 * - 不在文件夹中工作：~/.pi/agent/scratch（全局共用、干净隔离、不进工作区列表）
 * - 创建无源文件夹的命名工作区：~/.pi/agent/workspaces/<slug>-<id>（独立隔离目录 + 别名）
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAgentDir } from "./agent-paths";
import { samePath } from "./path-boundary";

export function noWorkspaceDirPath(agentDir = getAgentDir()): string {
	return path.join(agentDir, "scratch");
}

export async function ensureNoWorkspaceDir(agentDir = getAgentDir()): Promise<string> {
	const dir = noWorkspaceDirPath(agentDir);
	await fs.mkdir(dir, { recursive: true });
	return fs.realpath(dir).catch(() => path.resolve(dir));
}

export async function resolveNoWorkspaceDir(agentDir = getAgentDir()): Promise<string> {
	const dir = noWorkspaceDirPath(agentDir);
	return fs.realpath(dir).catch(() => path.resolve(dir));
}

export async function isNoWorkspaceDir(cwd: string | null | undefined, agentDir = getAgentDir()): Promise<boolean> {
	if (!cwd) return false;
	const target = await resolveNoWorkspaceDir(agentDir);
	const candidate = await fs.realpath(path.resolve(cwd)).catch(() => path.resolve(cwd));
	return samePath(candidate, target);
}

export async function createVirtualWorkspaceDir(name: string, agentDir = getAgentDir()): Promise<string> {
	const root = path.join(agentDir, "workspaces");
	await fs.mkdir(root, { recursive: true });
	const asciiSlug = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	const folder = `${asciiSlug || "workspace"}-${randomUUID().slice(0, 8)}`;
	const dir = path.join(root, folder);
	await fs.mkdir(dir, { recursive: true });
	return fs.realpath(dir).catch(() => path.resolve(dir));
}
