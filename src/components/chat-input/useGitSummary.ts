"use client";

import { clientFetch as fetch } from "@/lib/client-fetch";
import { useEffect, useState } from "react";
import { fetchCoalescedJson } from "@/lib/git-client-cache";
import { isNoWorkspaceSentinel } from "@/lib/no-workspace";

/** /api/git?cwd=&summary=1 返回的 GitInfo 摘要（insertions/deletions 可能由扩展接口可选提供） */
export interface ComposerGitSummary {
	available?: boolean;
	isRepo?: boolean;
	root?: string | null;
	branch?: string | null;
	upstream?: string | null;
	ahead?: number;
	behind?: number;
	detached?: boolean;
	insertions?: number;
	deletions?: number;
	changesCount?: number;
	counts?: { total?: number; conflicts?: number; staged?: number; unstaged?: number; untracked?: number };
}

const POLL_MS = 15_000;

/**
 * 输入框外部托盘用的 Git 摘要：
 * - 并发同 URL 请求合并（fetchCoalescedJson），不缓存过期响应；
 * - 每 15s 轮询一次 + cwd / refreshKey 变化时重取，避免高频请求；
 * - 无项目 / __no_workspace__ 不发请求。
 */
export function useGitSummary(cwd: string | undefined, refreshKey?: number): ComposerGitSummary | null {
	const [summary, setSummary] = useState<ComposerGitSummary | null>(null);
	const disabled = !cwd || isNoWorkspaceSentinel(cwd);

	useEffect(() => {
		if (!cwd || disabled) {
			setSummary(null);
			return;
		}
		let alive = true;
		const controller = new AbortController();
		const load = async () => {
			const url = `/api/git?cwd=${encodeURIComponent(cwd)}&summary=1`;
			try {
				const json = await fetchCoalescedJson<{ success?: boolean; data?: ComposerGitSummary | null } | null>(
					url,
					async (signal) => {
						const res = await fetch(url, { signal });
						if (!res || typeof res.json !== "function") return null;
						return await res.json();
					},
					controller.signal,
				);
				if (!alive || !json?.success || !json.data || typeof json.data !== "object") return;
				setSummary(json.data);
			} catch {
				/* 中止 / 网络失败：保留上次摘要即可 */
			}
		};
		void load();
		const timer = window.setInterval(() => {
			void load();
		}, POLL_MS);
		return () => {
			alive = false;
			controller.abort();
			window.clearInterval(timer);
		};
	}, [cwd, refreshKey, disabled]);

	return disabled ? null : summary;
}
