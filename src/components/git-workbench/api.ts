/**
 * Git 工作台的浏览器端 API 封装（全部走既有 /api/git 与 /api/board）。
 * 约定：所有函数不抛异常，统一返回 { ok, data, error? }；调用方取消时带 aborted 标记。
 */
import { clientFetch } from "@/lib/client-fetch";
import type {
	CommitSelectedResult,
	CreatePrResult,
	GitActionResult,
	GitActionWithInfo,
	GitCommitFilesPayload,
	GitHistoryPayload,
	GitHistoryScope,
	LinkedPr,
	SwitchBranchResult,
	WorkbenchBranches,
	WorkbenchGitInfo,
} from "./types";

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return Boolean(error && typeof error === "object" && (error as { name?: string }).name === "AbortError");
}

async function readResult<T>(res: Response, signal?: AbortSignal): Promise<GitActionResult<T>> {
	let json: { success?: boolean; data?: T | null; error?: string } | null = null;
	try {
		json = (await res.json()) as { success?: boolean; data?: T | null; error?: string };
	} catch {
		json = null;
	}
	if (signal?.aborted) return { ok: false, data: null, aborted: true };
	if (!res.ok || json?.success !== true || json.data === undefined || json.data === null) {
		return {
			ok: false,
			data: null,
			error: typeof json?.error === "string" && json.error ? json.error : `HTTP ${res.status}`,
		};
	}
	return { ok: true, data: json.data };
}

async function getJson<T>(url: string, signal?: AbortSignal): Promise<GitActionResult<T>> {
	try {
		const res = await clientFetch(url, { signal, cache: "no-store", headers: { Accept: "application/json" } });
		return await readResult<T>(res, signal);
	} catch (error) {
		if (isAbort(error, signal)) return { ok: false, data: null, aborted: true };
		return { ok: false, data: null, error: errorMessage(error) };
	}
}

async function postAction<T>(body: Record<string, unknown>, signal?: AbortSignal, timeoutMs = 30_000): Promise<GitActionResult<T>> {
	try {
		const res = await clientFetch("/api/git", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify(body),
			signal,
			timeoutMs,
		});
		return await readResult<T>(res, signal);
	} catch (error) {
		if (isAbort(error, signal)) return { ok: false, data: null, aborted: true };
		return { ok: false, data: null, error: errorMessage(error) };
	}
}

/** GET /api/git?cwd=...（默认完整结果，含 S6 扩展字段） */
export function fetchGitInfo(cwd: string, signal?: AbortSignal): Promise<GitActionResult<WorkbenchGitInfo>> {
	return getJson<WorkbenchGitInfo>(`/api/git?cwd=${encodeURIComponent(cwd)}`, signal);
}

/** GET /api/git?cwd=...&history=1&scope=current|all&skip=&limit= */
export function fetchGitHistory(
	cwd: string,
	options: { scope: GitHistoryScope; skip?: number; limit?: number },
	signal?: AbortSignal,
): Promise<GitActionResult<GitHistoryPayload>> {
	const scope = options.scope === "all" ? "all" : "current";
	const skip = Math.max(0, Math.floor(options.skip ?? 0));
	const limit = Math.max(1, Math.floor(options.limit ?? 80));
	const url = `/api/git?cwd=${encodeURIComponent(cwd)}&history=1&scope=${scope}&skip=${skip}&limit=${limit}`;
	return getJson<GitHistoryPayload>(url, signal);
}

/** GET /api/git?cwd=...&branches=1 */
export function fetchGitBranches(cwd: string, signal?: AbortSignal): Promise<GitActionResult<WorkbenchBranches>> {
	return getJson<WorkbenchBranches>(`/api/git?cwd=${encodeURIComponent(cwd)}&branches=1`, signal);
}

/** GET /api/git?cwd=...&commitFiles=<hash> */
export function fetchGitCommitFiles(cwd: string, hash: string, signal?: AbortSignal): Promise<GitActionResult<GitCommitFilesPayload>> {
	return getJson<GitCommitFilesPayload>(`/api/git?cwd=${encodeURIComponent(cwd)}&commitFiles=${encodeURIComponent(hash)}`, signal);
}

/** GET /api/board?cwd=...，只取 PR 列表（失败静默为空，不打断创建 PR 流程）。 */
export async function fetchBoardPulls(cwd: string, signal?: AbortSignal): Promise<GitActionResult<LinkedPr[]>> {
	const result = await getJson<{ items?: unknown }>(`/api/board?cwd=${encodeURIComponent(cwd)}`, signal);
	if (!result.ok || !result.data) return { ok: false, data: null, error: result.error, aborted: result.aborted };
	const items = Array.isArray(result.data.items) ? result.data.items : [];
	const pulls: LinkedPr[] = [];
	for (const raw of items) {
		if (!raw || typeof raw !== "object") continue;
		const item = raw as Record<string, unknown>;
		if (item.kind !== "pull") continue;
		const number = typeof item.number === "number" ? item.number : Number(item.number);
		const url = typeof item.url === "string" ? item.url : "";
		if (!Number.isFinite(number) || !url) continue;
		pulls.push({
			number,
			title: typeof item.title === "string" ? item.title : "",
			url,
			...(typeof item.head === "string" && item.head ? { head: item.head } : {}),
			...(typeof item.stateLabel === "string" && item.stateLabel ? { stateLabel: item.stateLabel } : {}),
			...(typeof item.tone === "string" && item.tone ? { tone: item.tone } : {}),
		});
	}
	return { ok: true, data: pulls };
}

/** POST /api/git { action: "commitSelected", cwd, paths, message, push, branch? } */
export function runCommitSelected(
	input: { cwd: string; paths: string[]; message: string; push: boolean; branch?: string },
	signal?: AbortSignal,
): Promise<GitActionResult<CommitSelectedResult>> {
	return postAction<CommitSelectedResult>(
		{
			action: "commitSelected",
			cwd: input.cwd,
			paths: input.paths,
			message: input.message,
			push: input.push,
			...(input.branch ? { branch: input.branch } : {}),
		},
		signal,
		180_000,
	);
}

/** POST /api/git { action: "push", cwd } */
export function runGitPush(cwd: string, signal?: AbortSignal): Promise<GitActionResult<GitActionWithInfo>> {
	return postAction<GitActionWithInfo>({ action: "push", cwd }, signal, 120_000);
}

/** POST /api/git { action: "pull", cwd } */
export function runGitPull(cwd: string, signal?: AbortSignal): Promise<GitActionResult<GitActionWithInfo>> {
	return postAction<GitActionWithInfo>({ action: "pull", cwd }, signal, 120_000);
}

/** POST /api/git { action: "switchBranch", cwd, branch, kind } */
export function runSwitchBranch(
	cwd: string,
	branch: string,
	kind: "local" | "remote",
	signal?: AbortSignal,
): Promise<GitActionResult<SwitchBranchResult>> {
	return postAction<SwitchBranchResult>({ action: "switchBranch", cwd, branch, kind }, signal, 60_000);
}

/** POST /api/git { action: "createPr", cwd, branch, base, title, body, draft } */
export function runCreatePr(
	input: { cwd: string; branch: string; base: string; title: string; body: string; draft: boolean },
	signal?: AbortSignal,
): Promise<GitActionResult<CreatePrResult>> {
	return postAction<CreatePrResult>(
		{
			action: "createPr",
			cwd: input.cwd,
			branch: input.branch,
			base: input.base,
			title: input.title,
			body: input.body,
			draft: input.draft,
		},
		signal,
		300_000,
	);
}
