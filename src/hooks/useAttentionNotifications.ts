"use client";

import { useEffect, useRef } from "react";
import { useI18n } from "@/i18n";
import { useAttentionNotifyEnabled, useAttentionNotifyPreferred } from "@/lib/attention-notify";
import { useUiPrefs } from "@/lib/ui-prefs";
import type { ExtensionDialog, PiWebState } from "./usePiWeb";

const BODY_LIMIT = 200;

export type NotificationChimeKind = "attention" | "done" | "error";

const CHIME_NOTES: Record<NotificationChimeKind, ReadonlyArray<{ freq: number; delay: number; duration: number; gain: number }>> = {
	attention: [
		{ freq: 587.33, delay: 0, duration: 0.12, gain: 0.055 },
		{ freq: 880, delay: 0.09, duration: 0.16, gain: 0.055 },
	],
	done: [
		{ freq: 523.25, delay: 0, duration: 0.12, gain: 0.05 },
		{ freq: 659.25, delay: 0.095, duration: 0.18, gain: 0.05 },
	],
	error: [
		{ freq: 392, delay: 0, duration: 0.13, gain: 0.055 },
		{ freq: 329.63, delay: 0.11, duration: 0.2, gain: 0.05 },
	],
};

/** 播放一声短促柔和的 WebAudio 提示音；jsdom 或被浏览器静音策略阻止时全链路静默兜底 */
export function playNotificationChime(kind: NotificationChimeKind): void {
	if (typeof window === "undefined") return;
	const AudioCtx =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (typeof AudioCtx !== "function") return;
	let ctx: AudioContext | null = null;
	try {
		ctx = new AudioCtx();
		if (ctx.state === "suspended" && typeof ctx.resume === "function") {
			void Promise.resolve(ctx.resume()).catch(() => undefined);
		}
		const notes = CHIME_NOTES[kind];
		const baseTime = typeof ctx.currentTime === "number" ? ctx.currentTime : 0;
		let maxEnd = 0;
		let lastOsc: OscillatorNode | null = null;
		const cleanupNodes: Array<() => void> = [];
		let closed = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const release = () => {
			if (closed) return;
			closed = true;
			if (timer !== undefined) clearTimeout(timer);
			for (const fn of cleanupNodes) {
				try {
					fn();
				} catch {
					/* ignore */
				}
			}
			try {
				if (ctx && typeof ctx.close === "function") {
					void Promise.resolve(ctx.close()).catch(() => undefined);
				}
			} catch {
				/* ignore */
			}
		};

		for (const note of notes) {
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			const start = baseTime + note.delay;
			const end = start + note.duration;
			maxEnd = Math.max(maxEnd, note.delay + note.duration);
			osc.type = "sine";
			if (typeof osc.frequency?.setValueAtTime === "function") {
				osc.frequency.setValueAtTime(note.freq, start);
			} else if (osc.frequency) {
				osc.frequency.value = note.freq;
			}
			if (typeof gain.gain?.setValueAtTime === "function") {
				gain.gain.setValueAtTime(0.0001, start);
				if (typeof gain.gain.exponentialRampToValueAtTime === "function") {
					gain.gain.exponentialRampToValueAtTime(note.gain, start + 0.015);
					gain.gain.exponentialRampToValueAtTime(0.0001, end);
				}
			}
			osc.connect(gain);
			gain.connect(ctx.destination);
			osc.start(start);
			osc.stop(end);
			lastOsc = osc;
			cleanupNodes.push(() => {
				osc.disconnect?.();
				gain.disconnect?.();
			});
		}
		if (lastOsc) {
			lastOsc.onended = release;
		}
		timer = setTimeout(release, Math.ceil((maxEnd + 0.15) * 1000));
	} catch {
		try {
			if (ctx && typeof ctx.close === "function") {
				void Promise.resolve(ctx.close()).catch(() => undefined);
			}
		} catch {
			/* ignore */
		}
	}
}

/** 用户是不是正看着这个页面：标签页在后台、或窗口失焦（在别的程序里）都算不在 */
function pageHasAttention(): boolean {
	return document.visibilityState === "visible" && document.hasFocus();
}

function dialogText(dialog: ExtensionDialog): string {
	const text = dialog.title || dialog.message;
	return (text ?? "").trim();
}

function show(title: string, tag: string, lines: Array<string | undefined>): Notification | null {
	try {
		const notification = new Notification(title, { body: lines.filter(Boolean).join("\n").slice(0, BODY_LIMIT), tag });
		notification.onclick = () => {
			window.focus();
			notification.close();
		};
		return notification;
	} catch {
		// 安卓 Chrome 只允许 service worker 发通知，这里直接构造会抛：当作没开
		return null;
	}
}

/**
 * 用户不在页面上时，为当前会话弹系统通知：出现新的待答对话框（选择窗口、权限申请、扩展对话框），
 * 或这一轮跑完 / 出错。点通知回到页面；对话框被答掉、会话又跑起来或用户自己回来了，通知跟着收掉。
 */
export function useAttentionNotifications(state: Pick<PiWebState, "extensionDialogs" | "snapshot" | "messages">, sessionTitle: string): void {
	const { t } = useI18n();
	const canNotify = useAttentionNotifyEnabled();
	const preferred = useAttentionNotifyPreferred();
	const prefs = useUiPrefs();
	const dialogs = state.extensionDialogs;
	const sessionPath = state.snapshot?.sessionPath ?? null;
	const streaming = state.snapshot?.isStreaming === true;
	// 正文取触发那一刻的值；会话改名、切语言、来了新消息都不该重跑触发判断
	const latest = useRef({ t, sessionTitle, messages: state.messages, prefs, canNotify, preferred });
	latest.current = { t, sessionTitle, messages: state.messages, prefs, canNotify, preferred };
	// 见过的对话框不再提醒：刷新、重连、切回会话时快照会把同一批待答请求再发一遍
	const seen = useRef(new Set<string>());
	const shown = useRef(new Map<string, Notification>());
	const turnShown = useRef<Notification | null>(null);
	const previous = useRef<{ sessionPath: string | null; streaming: boolean }>({ sessionPath: null, streaming: false });

	useEffect(() => {
		const pending = new Set(dialogs.map((dialog) => dialog.id));
		for (const [id, notification] of shown.current) {
			if (pending.has(id)) continue;
			notification.close();
			shown.current.delete(id);
		}
		const { t, sessionTitle, prefs, canNotify: allowSystem, preferred: masterOn } = latest.current;
		let chimed = false;
		for (const dialog of dialogs) {
			if (seen.current.has(dialog.id)) continue;
			if (!masterOn || !prefs.notifyOnNeedsInput || pageHasAttention()) continue;
			if (allowSystem) {
				const notification = show(t.notifyAttentionTitle, `piweb-attention-${dialog.id}`, [sessionTitle, dialogText(dialog) || t.notifyAttentionBody]);
				if (notification) shown.current.set(dialog.id, notification);
			}
			if (prefs.notifySound && !chimed) {
				chimed = true;
				playNotificationChime("attention");
			}
		}
		seen.current = pending;
	}, [dialogs, canNotify, preferred]);

	useEffect(() => {
		const before = previous.current;
		previous.current = { sessionPath, streaming };
		if (streaming) {
			turnShown.current?.close();
			turnShown.current = null;
			return;
		}
		// 换会话时「上一个在跑、这一个空闲」不是跑完
		if (!sessionPath || before.sessionPath !== sessionPath || !before.streaming) return;
		const { t, sessionTitle, messages, prefs, canNotify: allowSystem, preferred: masterOn } = latest.current;
		if (!masterOn || !prefs.notifyOnComplete || pageHasAttention()) return;
		const last = messages[messages.length - 1];
		const stop = last?.role === "assistant" ? last.stopReason : undefined;
		// 用户自己点的停止不用再告诉他一遍
		if (stop === "aborted") return;
		const failed = stop === "error";
		const detail = failed ? last?.errorMessage?.trim() : undefined;
		if (allowSystem) {
			turnShown.current = show(failed ? t.notifyErrorTitle : t.notifyDoneTitle, `piweb-turn-${sessionPath}`, sessionTitle || detail ? [sessionTitle, detail] : [t.notifyAttentionBody]);
		}
		if (prefs.notifySound) {
			playNotificationChime(failed ? "error" : "done");
		}
	}, [sessionPath, streaming, canNotify, preferred]);

	useEffect(() => {
		const clear = () => {
			for (const notification of shown.current.values()) notification.close();
			shown.current.clear();
			turnShown.current?.close();
			turnShown.current = null;
		};
		window.addEventListener("focus", clear);
		return () => {
			window.removeEventListener("focus", clear);
			clear();
		};
	}, []);
}
