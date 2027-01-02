"use client";

/**
 * 设置面板共享的 pi 设置状态：只在 SettingsPanel 挂载一次，
 * 切换 chat / proxy / remote / about 等分区时复用同一份数据，不重复请求、不闪烁。
 * 管 /api/pi-settings、/api/version、/api/web-auth；整数草稿失焦提交并校验，失败回退。
 */
import { clientFetch as fetch } from "@/lib/client-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PiSettings } from "@/lib/pi-settings";

export interface RuntimeVersions {
	piWeb?: string;
	piEngine?: string;
	node?: string;
	agentDir?: string;
}

export interface WebAuthState {
	enabled: boolean;
	authenticated: boolean;
	localBypass?: boolean;
}

export interface PiSettingsDrafts {
	reserveTokens: string;
	keepRecentTokens: string;
	maxRetries: string;
	httpProxy: string;
}

export type PiDraftField = keyof PiSettingsDrafts;
export type PiIntegerSection = "compaction" | "retry";
export type PiIntegerField = "reserveTokens" | "keepRecentTokens" | "maxRetries";

export interface PiSettingsState {
	piSettings: PiSettings | null;
	loading: boolean;
	saving: boolean;
	error: "load" | "save" | null;
	/** 服务端给的保存失败原因；有就接在通用提示后面 */
	saveErrorDetail: string;
	warning: string;
	versions: RuntimeVersions | null;
	webAuth: WebAuthState | null;
	drafts: PiSettingsDrafts;
	reload: () => Promise<void>;
	patch: (patch: Record<string, unknown>) => Promise<boolean>;
	setDraft: (field: PiDraftField, value: string) => void;
	commitInteger: (section: PiIntegerSection, field: PiIntegerField) => Promise<void>;
	commitProxy: (override?: string) => Promise<void>;
}

const EMPTY_DRAFTS: PiSettingsDrafts = { reserveTokens: "", keepRecentTokens: "", maxRetries: "", httpProxy: "" };

function draftsFromSettings(value: PiSettings | Record<string, unknown> | null | undefined, current: PiSettingsDrafts): PiSettingsDrafts {
	if (!value || typeof value !== "object") return current;
	const compaction = (value as { compaction?: { reserveTokens?: unknown; keepRecentTokens?: unknown } }).compaction;
	const retry = (value as { retry?: { maxRetries?: unknown } }).retry;
	const httpProxy = (value as { httpProxy?: unknown }).httpProxy;
	return {
		reserveTokens: compaction?.reserveTokens !== undefined ? String(compaction.reserveTokens) : current.reserveTokens,
		keepRecentTokens: compaction?.keepRecentTokens !== undefined ? String(compaction.keepRecentTokens) : current.keepRecentTokens,
		maxRetries: retry?.maxRetries !== undefined ? String(retry.maxRetries) : current.maxRetries,
		httpProxy: typeof httpProxy === "string" ? httpProxy : current.httpProxy,
	};
}

/** 只在 enabled 首次为 true 时拉取一次；之后由面板内各分区共享。 */
export function usePiSettingsState({ enabled }: { enabled: boolean }): PiSettingsState {
	const [piSettings, setPiSettings] = useState<PiSettings | null>(null);
	const [versions, setVersions] = useState<RuntimeVersions | null>(null);
	const [webAuth, setWebAuth] = useState<WebAuthState | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<"load" | "save" | null>(null);
	const [saveErrorDetail, setSaveErrorDetail] = useState("");
	const [warning, setWarning] = useState("");
	const [drafts, setDrafts] = useState<PiSettingsDrafts>(EMPTY_DRAFTS);
	const settingsRequest = useRef(0);
	const savingRef = useRef(false);
	const loadedRef = useRef(false);

	const load = useCallback(async () => {
		const requestId = ++settingsRequest.current;
		setLoading(true);
		setSaving(false);
		savingRef.current = false;
		setError(null);
		setWarning("");
		const request = async (url: string) => {
			const response = await fetch(url);
			const json = await response.json();
			if (!response.ok || !json.success) throw new Error(json.error || `request failed (${response.status})`);
			return json.data;
		};
		const [ps, health, auth] = await Promise.allSettled([
			request("/api/pi-settings"),
			request("/api/version"),
			request("/api/web-auth"),
		]);
		if (requestId !== settingsRequest.current) return;
		if (ps.status === "fulfilled" && ps.value && typeof ps.value === "object") {
			const value = ps.value as PiSettings;
			setPiSettings(value);
			const compaction = (value as { compaction?: { reserveTokens?: unknown; keepRecentTokens?: unknown } }).compaction;
			const retry = (value as { retry?: { maxRetries?: unknown } }).retry;
			setDrafts({
				reserveTokens: compaction?.reserveTokens !== undefined ? String(compaction.reserveTokens) : "",
				keepRecentTokens: compaction?.keepRecentTokens !== undefined ? String(compaction.keepRecentTokens) : "",
				maxRetries: retry?.maxRetries !== undefined ? String(retry.maxRetries) : "",
				httpProxy: typeof value.httpProxy === "string" ? value.httpProxy : "",
			});
		} else {
			setPiSettings(null);
		}
		if (health.status === "fulfilled" && health.value?.piWeb) {
			setVersions({
				piWeb: health.value.piWeb,
				piEngine: health.value.piEngine,
				node: typeof health.value.node === "string" ? health.value.node : undefined,
				agentDir: typeof health.value.agentDir === "string" ? health.value.agentDir : undefined,
			});
		} else {
			setVersions(null);
		}
		if (auth.status === "fulfilled" && typeof auth.value?.enabled === "boolean") {
			setWebAuth({
				enabled: auth.value.enabled,
				authenticated: auth.value.authenticated === true,
				localBypass: auth.value.localBypass === true,
			});
		} else {
			setWebAuth(null);
		}
		if ([ps, health].some((item) => item.status === "rejected")) setError("load");
		setLoading(false);
	}, []);

	useEffect(() => {
		if (!enabled || loadedRef.current) return;
		loadedRef.current = true;
		void load();
	}, [enabled, load]);

	const reload = useCallback(async () => {
		loadedRef.current = true;
		await load();
	}, [load]);

	const patch = useCallback(async (body: Record<string, unknown>): Promise<boolean> => {
		if (!piSettings || savingRef.current) return false;
		savingRef.current = true;
		setSaving(true);
		setError(null);
		setSaveErrorDetail("");
		try {
			const response = await fetch("/api/pi-settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const json = await response.json();
			if (!response.ok || !json.success) throw new Error(json.error || "save failed");
			if (json.data?.compaction && json.data?.retry) {
				setPiSettings(json.data as PiSettings);
				setDrafts((current) => draftsFromSettings(json.data, current));
			}
			setWarning(typeof json.warning === "string" ? json.warning : "");
			return true;
		} catch (failure) {
			setError("save");
			setSaveErrorDetail(failure instanceof Error && failure.message !== "save failed" ? failure.message : "");
			return false;
		} finally {
			savingRef.current = false;
			setSaving(false);
		}
	}, [piSettings]);

	const setDraft = useCallback((field: PiDraftField, value: string) => {
		setDrafts((current) => ({ ...current, [field]: value }));
	}, []);

	const commitInteger = useCallback(async (section: PiIntegerSection, field: PiIntegerField) => {
		if (!piSettings) return;
		const saved = section === "retry"
			? piSettings.retry?.[field as "maxRetries"]
			: piSettings.compaction?.[field as "reserveTokens" | "keepRecentTokens"];
		const rollback = saved === undefined ? "" : String(saved);
		const raw = drafts[field].trim();
		const value = Number(raw);
		if (!raw || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000) {
			setError("save");
			setDrafts((current) => ({ ...current, [field]: rollback }));
			return;
		}
		if (saved !== undefined && value === saved) return;
		if (!(await patch({ [section]: { [field]: value } }))) {
			setDrafts((current) => ({ ...current, [field]: rollback }));
		}
	}, [piSettings, drafts, patch]);

	const commitProxy = useCallback(async (override?: string) => {
		if (!piSettings) return;
		const value = (override ?? drafts.httpProxy).trim();
		if (value === piSettings.httpProxy) return;
		if (!(await patch({ httpProxy: value }))) {
			setDrafts((current) => ({ ...current, httpProxy: piSettings.httpProxy }));
		}
	}, [piSettings, drafts.httpProxy, patch]);

	return {
		piSettings,
		loading,
		saving,
		error,
		saveErrorDetail,
		warning,
		versions,
		webAuth,
		drafts,
		reload,
		patch,
		setDraft,
		commitInteger,
		commitProxy,
	};
}
