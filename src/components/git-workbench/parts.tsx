"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { IconCheckOutline14, IconCloseOutline14, IconWarningOutline16 } from "@/components/icons";
import css from "./GitWorkbench.module.css";

export interface GitNoticeData {
	tone: "ok" | "warn" | "error";
	text: string;
}

/** 圆角提示条：ok / warn / error 三种语义色，可选关闭按钮。 */
export function NoticeBanner({
	notice,
	onDismiss,
	dismissLabel,
	testId,
	ariaLabel,
	children,
}: {
	notice: GitNoticeData;
	onDismiss?: () => void;
	dismissLabel?: string;
	testId?: string;
	ariaLabel?: string;
	children?: ReactNode;
}) {
	return (
		<div
			className={css.notice}
			data-tone={notice.tone}
			data-testid={testId}
			role={notice.tone === "error" ? "alert" : "status"}
			aria-live={notice.tone === "error" ? "assertive" : "polite"}
			aria-label={ariaLabel}
		>
			<span className={css.noticeIcon} aria-hidden="true">
				{notice.tone === "ok" ? <IconCheckOutline14 size={13} /> : <IconWarningOutline16 size={13} />}
			</span>
			<span className={css.noticeText}>{notice.text}</span>
			{children}
			{onDismiss && (
				<button type="button" className={css.noticeClose} aria-label={dismissLabel} title={dismissLabel} onClick={onDismiss}>
					<IconCloseOutline14 size={10} aria-hidden="true" />
				</button>
			)}
		</div>
	);
}

/** 带不确定态（部分勾选）的原生复选框。 */
export function TriCheckbox({
	checked,
	indeterminate = false,
	disabled = false,
	onChange,
	ariaLabel,
	testId,
	className,
}: {
	checked: boolean;
	indeterminate?: boolean;
	disabled?: boolean;
	onChange: (checked: boolean) => void;
	ariaLabel: string;
	testId?: string;
	className?: string;
}) {
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (ref.current) ref.current.indeterminate = indeterminate && !checked;
	}, [indeterminate, checked]);
	return (
		<input
			ref={ref}
			type="checkbox"
			className={className ?? css.checkbox}
			checked={checked}
			disabled={disabled}
			aria-label={ariaLabel}
			data-testid={testId}
			onChange={(event) => onChange(event.target.checked)}
		/>
	);
}
