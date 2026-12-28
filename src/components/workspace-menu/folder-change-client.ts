"use client";

import { clientFetch as fetch } from "@/lib/client-fetch";
import type { WorkspaceFolderChangeCheck, WorkspaceFolderChangeResult } from "@/lib/contracts/kettu-refresh";

export interface PickDirectoryResult {
	path: string | null;
	canceled?: boolean;
	remote?: boolean;
	browse?: boolean;
}

/** 只弹原生文件夹选择器取回路径，不自动把文件夹添加为工作区。 */
export async function pickDirectoryForChange(): Promise<PickDirectoryResult> {
	const r = await fetch("/api/workspaces", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "pickDirectory" }),
	});
	const j = await r.json();
	if (!r.ok || !j.success) throw new Error(j.error || `request failed (${r.status})`);
	return (j.data ?? { path: null, canceled: true }) as PickDirectoryResult;
}

export async function fetchFolderChangeCheck(from: string, to: string): Promise<WorkspaceFolderChangeCheck> {
	const r = await fetch("/api/workspaces", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "changeFolderCheck", path: from, to }),
	});
	const j = await r.json();
	if (!r.ok || !j.success) throw new Error(j.error || `request failed (${r.status})`);
	return j.data as WorkspaceFolderChangeCheck;
}

export async function runFolderChange(from: string, to: string): Promise<WorkspaceFolderChangeResult> {
	const r = await fetch("/api/workspaces", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "changeFolder", path: from, to }),
	});
	const j = await r.json();
	if (!r.ok || !j.success) throw new Error(j.error || `request failed (${r.status})`);
	return j.data as WorkspaceFolderChangeResult;
}

export interface ArchiveProjectResponse {
	archivedSessions?: string[];
	archivedAt?: Record<string, number>;
	archivedPaths?: string[];
	archivedCount?: number;
	stoppedSessions?: number;
	workspaces?: string[];
	removedWorkspaces?: string[];
	aliases?: Record<string, string>;
}

export async function runArchiveProject(cwd: string): Promise<ArchiveProjectResponse> {
	const r = await fetch("/api/workspaces", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ action: "archiveProject", path: cwd }),
	});
	const j = await r.json();
	if (!r.ok || !j.success) throw new Error(j.error || `request failed (${r.status})`);
	return (j.data ?? {}) as ArchiveProjectResponse;
}
