"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { PreviewImage } from "@/components/PreviewImage";
import { useI18n } from "@/i18n";
import type { WebContent } from "@/lib/types";

type MessageImage = Extract<WebContent, { type: "image" }>;
export type EditablePrompt = { entryId: string; text: string; images: MessageImage[] };
export type ResendMessage = (entryId: string, text: string) => void | boolean | Promise<boolean | void>;

export function ReeditIcon() {
	return (
		<svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
			<path d="M7.5 3.5 3.5 7.4l4 4M4 7.4h8.2a4.6 4.6 0 1 1 0 9.2H9" />
		</svg>
	);
}

export function UserImages({ images, hasBubbleBelow = true, compact = false }: {
	images: MessageImage[];
	hasBubbleBelow?: boolean;
	compact?: boolean;
}) {
	if (!images.length) return null;
	return (
		<div className={compact ? "msg-reedit-images" : (hasBubbleBelow ? "mb-2 " : "") + "flex max-w-[85%] flex-wrap justify-end gap-2 self-end"}>
			{images.map((image, index) => (
				<PreviewImage
					key={index}
					image={image}
					images={images}
					index={index}
					className={compact ? "h-12 w-12 flex-none rounded-lg object-cover" : "max-h-72 max-w-full rounded-2xl object-contain"}
					style={{ border: "0.5px solid var(--dsw-border-l2)" }}
				/>
			))}
		</div>
	);
}

/** 原消息图片由 Pi 按 entryId 取回。编辑期间不触碰普通草稿，也不提前切换会话分支。 */
export function MessageEditor({ source, docked = false, onResend, onClose }: {
	source: EditablePrompt;
	docked?: boolean;
	onResend: ResendMessage;
	onClose: () => void;
}) {
	const { t } = useI18n();
	const [draft, setDraft] = useState(source.text);
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const editor = useRef<HTMLTextAreaElement>(null);
	const composing = useRef(false);
	const empty = !draft.trim() && source.images.length === 0;

	useLayoutEffect(() => {
		const input = editor.current;
		if (!input) return;
		input.style.height = "auto";
		input.style.height = Math.min(input.scrollHeight, 336) + "px";
	}, [draft]);

	async function submit() {
		if (pending || empty) return;
		setPending(true);
		setFailed(false);
		try {
			const result = onResend(source.entryId, draft.trim());
			if ((result instanceof Promise ? await result : result) !== false) {
				onClose();
				return;
			}
		} catch {
			// 拒绝或请求失败时保留改过的文字，允许重试。
		}
		setFailed(true);
		setPending(false);
		editor.current?.focus();
	}

	return (
		<div className={docked ? "msg-reedit" : "flex w-full flex-col items-end"}>
			{docked && (
				<div className="msg-reedit-heading">
					<ReeditIcon />
					<strong>{t.reeditFromHere}</strong>
					<span>{t.reeditHint}</span>
				</div>
			)}
			<UserImages images={source.images} compact={docked} />
			<div className={docked ? "w-full" : "msg-user-bubble w-full"}>
				<textarea
					ref={editor}
					className="msg-edit-input"
					value={draft}
					autoFocus
					readOnly={pending}
					aria-label={t.editMessage}
					placeholder={t.inputPlaceholder}
					onChange={e => { setDraft(e.target.value); setFailed(false); }}
					onCompositionStart={() => { composing.current = true; }}
					onCompositionEnd={() => { composing.current = false; }}
					onKeyDown={e => {
						if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229 || pending) return;
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							onClose();
						} else if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							void submit();
						}
					}}
				/>
			</div>
			<div className="msg-edit-actions">
				{failed && <span role="alert">{t.editMessageFailed}</span>}
				<button type="button" className="btn-outline" disabled={pending} onClick={onClose}>{t.cancel}</button>
				<button type="button" className="btn-primary-white" disabled={pending || empty} onClick={() => void submit()}>
					{t.sendEdit}
				</button>
			</div>
		</div>
	);
}
