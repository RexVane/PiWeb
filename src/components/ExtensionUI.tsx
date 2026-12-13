"use client";

/**
 * 扩展界面桥的浏览器端：对话框（select / confirm / input）、通知条、页脚状态。
 * 对应 pi RPC 模式的 extension_ui_request；没有页面应答时服务端按超时/取消处理。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconCheckOutline14, IconChevronDown14, IconCloseOutline14, IconShieldOutline16, IconZoomInOutline14 } from "@/components/icons";
import { SelectOption } from "@/components/settings/SharedControls";
import { useI18n } from "@/i18n";
import { useDialog } from "@/hooks/useDialog";
import type { ExtensionDialog, PiWebNotice } from "@/hooks/usePiWeb";
import type { WebExtensionWidget, WebUiFormChoice, WebUiFormField, WebUiNode, WebUiResult } from "@/lib/types";

const TONE_COLOR: Record<string, string> = {
	default: "var(--dsw-label-primary)",
	muted: "var(--dsw-label-caption)",
	accent: "var(--dsw-accent)",
	success: "var(--dsw-success)",
	warning: "var(--dsw-warn)",
	danger: "var(--dsw-danger)",
};

type FormValueMap = Record<string, string | boolean | string[]>;

function normalizeFormChoices(field: WebUiFormField): WebUiFormChoice[] {
	if (field.choices?.length) return field.choices;
	return (field.options ?? []).map((opt) => ({ value: opt, label: opt }));
}

function isEditableElement(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

/**
 * 扩展送来的 JSON UI 树 → 网页组件。
 *
 * 扩展跑在服务端，只能给数据；这里负责把它画成和 PiWeb 一致的界面（不是贴一块终端）。
 * 树已经在服务端过了一遍白名单与长度限制，这里仍然只按类型渲染，不注入 HTML。
 */
function WebUiForm({ fields, submitLabel, onAction }: { fields: WebUiFormField[]; submitLabel?: string; onAction: (result: WebUiResult) => void }) {
	const { t } = useI18n();
	const [values, setValues] = useState<FormValueMap>(() => {
		const initial: FormValueMap = {};
		for (const field of fields) {
			if (field.kind === "confirm") {
				initial[field.name] = false;
			} else if (field.kind === "multiselect") {
				initial[field.name] = Array.isArray(field.value) ? field.value : [];
			} else if (field.kind === "select" || field.kind === "radio") {
				const choices = normalizeFormChoices(field);
				initial[field.name] = typeof field.value === "string" ? field.value : choices[0]?.value ?? "";
			} else {
				initial[field.name] = typeof field.value === "string" ? field.value : "";
			}
		}
		return initial;
	});
	const [otherActive, setOtherActive] = useState<Record<string, boolean>>({});
	const [otherText, setOtherText] = useState<Record<string, string>>({});

	const inputStyle = {
		height: 32,
		padding: "0 10px",
		fontSize: 12.5,
		borderRadius: 8,
		background: "var(--dsw-hover)",
		border: "0.5px solid var(--dsw-border-l2)",
		color: "var(--dsw-label-primary)",
		outline: "none",
		width: "100%",
	} as const;

	const submitForm = () => {
		const resolved: FormValueMap = { ...values };
		for (const field of fields) {
			if (!field.allowOther || !otherActive[field.name]) continue;
			const custom = (otherText[field.name] ?? "").trim();
			if (field.kind === "radio") {
				if (custom) resolved[field.name] = custom;
			} else if (field.kind === "multiselect") {
				const current = Array.isArray(resolved[field.name]) ? (resolved[field.name] as string[]) : [];
				if (custom && !current.includes(custom)) resolved[field.name] = [...current, custom];
			}
		}
		onAction({ values: resolved });
	};

	return (
		<form
			className="flex flex-col gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				submitForm();
			}}
		>
			{fields.map((field) => {
				if (field.kind === "select") {
					const choices = normalizeFormChoices(field);
					return (
						<div key={field.name} className="flex flex-col gap-1.5">
							<span style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>{field.label}</span>
							<SelectOption
								variant="field"
								label={field.label}
								value={String(values[field.name] ?? "")}
								options={choices.map((c) => ({ value: c.value, label: c.label }))}
								onChange={(next) => setValues((prev) => ({ ...prev, [field.name]: next }))}
							/>
						</div>
					);
				}

				if (field.kind === "radio" || field.kind === "multiselect") {
					const isMulti = field.kind === "multiselect";
					const choices = normalizeFormChoices(field);
					const selectedArray = Array.isArray(values[field.name]) ? (values[field.name] as string[]) : [];
					const selectedSingle = typeof values[field.name] === "string" ? String(values[field.name]) : "";
					const isOtherChecked = Boolean(otherActive[field.name]);
					return (
						<div key={field.name} className="flex flex-col gap-1.5" role={isMulti ? "group" : "radiogroup"} aria-label={field.label}>
							<span style={{ fontSize: 12, fontWeight: 550, color: "var(--dsw-label-primary)" }}>{field.label}</span>
							<div className="flex flex-col gap-1.5">
								{choices.map((choice) => {
									const checked = isMulti
										? selectedArray.includes(choice.value)
										: !isOtherChecked && selectedSingle === choice.value;
									return (
										<button
											key={choice.value}
											type="button"
											role={isMulti ? "checkbox" : "radio"}
											aria-checked={checked}
											data-checked={checked ? "true" : "false"}
											className="pw-extension-choice-card"
											onClick={() => {
												if (isMulti) {
													const next = checked
														? selectedArray.filter((v) => v !== choice.value)
														: [...selectedArray, choice.value];
													setValues((prev) => ({ ...prev, [field.name]: next }));
												} else {
													setOtherActive((prev) => ({ ...prev, [field.name]: false }));
													setValues((prev) => ({ ...prev, [field.name]: choice.value }));
												}
											}}
										>
											<span
												aria-hidden="true"
												className="mt-0.5 flex flex-none items-center justify-center"
												style={{
													width: 15,
													height: 15,
													borderRadius: isMulti ? 4 : 99,
													border: checked ? "1px solid var(--dsw-accent)" : "1px solid var(--dsw-border-l3)",
													background: checked ? "var(--dsw-accent)" : "transparent",
													color: "var(--dsw-bg-base)",
												}}
											>
												{checked && (isMulti ? <IconCheckOutline14 size={11} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />)}
											</span>
											<span className="min-w-0 flex-1">
												<span className="flex items-center gap-1.5" style={{ fontSize: 12.5, color: "var(--dsw-label-primary)" }}>
													<span className="truncate">{choice.label}</span>
													{choice.recommended && (
														<span
															className="rounded px-1.5 py-0.5"
															style={{ fontSize: 10, fontWeight: 550, color: "var(--dsw-accent)", background: "var(--dsw-accent-soft)" }}
														>
															{t.extensionDialogRecommended}
														</span>
													)}
												</span>
												{choice.description && (
													<span className="mt-0.5 block" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", lineHeight: 1.4 }}>
														{choice.description}
													</span>
												)}
											</span>
										</button>
									);
								})}

								{field.allowOther && (
									<div className="flex flex-col gap-1.5">
										<button
											type="button"
											role={isMulti ? "checkbox" : "radio"}
											aria-checked={isOtherChecked}
											data-checked={isOtherChecked ? "true" : "false"}
											className="pw-extension-choice-card"
											onClick={() => {
												const next = isMulti ? !isOtherChecked : true;
												setOtherActive((prev) => ({ ...prev, [field.name]: next }));
											}}
										>
											<span
												aria-hidden="true"
												className="mt-0.5 flex flex-none items-center justify-center"
												style={{
													width: 15,
													height: 15,
													borderRadius: isMulti ? 4 : 99,
													border: isOtherChecked ? "1px solid var(--dsw-accent)" : "1px solid var(--dsw-border-l3)",
													background: isOtherChecked ? "var(--dsw-accent)" : "transparent",
													color: "var(--dsw-bg-base)",
												}}
											>
												{isOtherChecked && (isMulti ? <IconCheckOutline14 size={11} /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />)}
											</span>
											<span style={{ fontSize: 12.5, color: "var(--dsw-label-primary)" }}>{t.extensionDialogOther}</span>
										</button>
										{isOtherChecked && (
											<input
												autoFocus
												value={otherText[field.name] ?? ""}
												placeholder={field.placeholder || t.extensionDialogOtherPlaceholder}
												onChange={(event) => setOtherText((prev) => ({ ...prev, [field.name]: event.target.value }))}
												style={inputStyle}
											/>
										)}
									</div>
								)}
							</div>
						</div>
					);
				}

				if (field.kind === "confirm") {
					const checked = values[field.name] === true;
					return (
						<button
							key={field.name}
							type="button"
							role="checkbox"
							aria-checked={checked}
							data-checked={checked ? "true" : "false"}
							className="pw-extension-choice-card items-center"
							onClick={() => setValues((prev) => ({ ...prev, [field.name]: !checked }))}
						>
							<span
								aria-hidden="true"
								className="flex flex-none items-center justify-center"
								style={{
									width: 15,
									height: 15,
									borderRadius: 4,
									border: checked ? "1px solid var(--dsw-accent)" : "1px solid var(--dsw-border-l3)",
									background: checked ? "var(--dsw-accent)" : "transparent",
									color: "var(--dsw-bg-base)",
								}}
							>
								{checked && <IconCheckOutline14 size={11} />}
							</span>
							<span style={{ fontSize: 12.5, color: "var(--dsw-label-primary)" }}>{field.label}</span>
						</button>
					);
				}

				if (field.kind === "textarea") {
					return (
						<label key={field.name} className="flex flex-col gap-1.5">
							<span style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>{field.label}</span>
							<textarea
								value={String(values[field.name] ?? "")}
								placeholder={field.placeholder}
								onChange={(event) => setValues((prev) => ({ ...prev, [field.name]: event.target.value }))}
								onKeyDown={(event) => {
									if (event.nativeEvent.isComposing || event.keyCode === 229) return;
									if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
										event.preventDefault();
										submitForm();
									}
								}}
								style={{
									...inputStyle,
									height: "auto",
									minHeight: 84,
									padding: "8px 10px",
									lineHeight: 1.5,
									resize: "vertical",
								}}
							/>
						</label>
					);
				}

				return (
					<label key={field.name} className="flex flex-col gap-1.5">
						<span style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>{field.label}</span>
						<input
							value={String(values[field.name] ?? "")}
							placeholder={field.placeholder}
							onChange={(event) => setValues((prev) => ({ ...prev, [field.name]: event.target.value }))}
							style={inputStyle}
						/>
					</label>
				);
			})}
			<div className="flex justify-end">
				<button type="submit" className="btn-primary-white" style={{ height: 30, padding: "0 14px", fontSize: 12.5 }}>
					{submitLabel || t.confirm}
				</button>
			</div>
		</form>
	);
}

/** 一个列表项：标签在左、说明在右，选中项左侧一条强调色 */
function WebUiRow({ item, selected, onAction }: {
	item: { label: string; description?: string; action?: string; disabled?: boolean };
	selected: boolean;
	onAction: (result: WebUiResult) => void;
}) {
	return (
		<button
			type="button"
			role="option"
			aria-selected={selected}
			aria-disabled={item.disabled === true}
			disabled={item.disabled === true}
			className="flex w-full items-center gap-3 text-left transition-colors hover:bg-[var(--dsw-hover)] disabled:cursor-default disabled:opacity-45"
			style={{
				padding: "8px 12px",
				background: selected ? "var(--dsw-active)" : "transparent",
				borderLeft: selected ? "2px solid var(--dsw-accent)" : "2px solid transparent",
			}}
			onClick={() => onAction(item.action ? { action: item.action } : { values: { selected: item.label } })}
		>
			<span className="min-w-0 flex-1 truncate" style={{ fontSize: 13, color: "var(--dsw-label-primary)" }}>
				{item.label}
			</span>
			{item.description && (
				<span className="flex-none" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>{item.description}</span>
			)}
		</button>
	);
}

function WebUiNodeView({ node, onAction }: { node: WebUiNode; onAction: (result: WebUiResult) => void }) {
	switch (node.type) {
		case "box": {
			const row = node.direction === "row";
			return (
				<div
					className="flex min-w-0"
					style={{ flexDirection: row ? "row" : "column", gap: node.gap ?? 10, flexWrap: row ? "wrap" : "nowrap", alignItems: row ? "center" : "stretch" }}
				>
					{node.children.map((child, index) => (
						<WebUiNodeView key={index} node={child} onAction={onAction} />
					))}
				</div>
			);
		}
		case "text":
			return (
				<div
					className="whitespace-pre-wrap break-words"
					style={{
						fontSize: node.mono ? 11.5 : 13,
						lineHeight: 1.6,
						fontFamily: node.mono ? "var(--font-mono)" : "inherit",
						color: TONE_COLOR[node.tone ?? "default"],
					}}
				>
					{node.text}
				</div>
			);
		case "list":
			return (
				<div
					className="flex flex-col overflow-hidden rounded-[10px]"
					style={{ border: "0.5px solid var(--dsw-border-l2)" }}
					role="listbox"
				>
					{node.items.map((item, index) => (
						<div key={`${index}-${item.label}`} style={index > 0 ? { borderTop: "0.5px solid var(--dsw-border-l1)" } : undefined}>
							<WebUiRow item={item} selected={node.selected === index} onAction={onAction} />
						</div>
					))}
				</div>
			);
		case "table":
			return (
				<div className="overflow-x-auto rounded-[10px]" style={{ border: "0.5px solid var(--dsw-border-l2)" }}>
					<table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12.5 }}>
						<thead>
							<tr style={{ background: "var(--dsw-hover)" }}>
								{node.columns.map((column) => (
									<th key={column} className="text-left" style={{ padding: "7px 12px", color: "var(--dsw-label-caption)", fontWeight: 500, fontSize: 11.5 }}>
										{column}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{node.rows.map((row, rowIndex) => (
								<tr key={rowIndex} style={{ borderTop: "0.5px solid var(--dsw-border-l1)" }}>
									{row.map((cell, cellIndex) => (
										<td key={cellIndex} style={{ padding: "7px 12px", color: "var(--dsw-label-secondary)" }}>{cell}</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			);
		case "progress": {
			const percent = Math.round(node.value * 100);
			return (
				<div className="flex flex-col gap-1.5">
					{node.label && (
						<div className="flex items-baseline justify-between" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)" }}>
							<span>{node.label}</span>
							<span className="tabular-nums">{percent}%</span>
						</div>
					)}
					<div className="overflow-hidden rounded-full" style={{ height: 5, background: "var(--dsw-hover)" }}>
						<div style={{ width: `${percent}%`, height: "100%", background: "var(--dsw-accent)", borderRadius: 99 }} />
					</div>
				</div>
			);
		}
		case "code":
			return (
				<pre
					className="overflow-auto rounded-[10px]"
					style={{
						fontSize: 11.5,
						lineHeight: 1.55,
						fontFamily: "var(--font-mono)",
						background: "var(--dsw-hover)",
						color: "var(--dsw-label-secondary)",
						margin: 0,
						padding: "10px 12px",
						whiteSpace: "pre-wrap",
						maxHeight: 260,
					}}
				>
					{node.text}
				</pre>
			);
		case "form":
			return <WebUiForm fields={node.fields} submitLabel={node.submitLabel} onAction={onAction} />;
		default:
			return null;
	}
}

/** message 若全是 "key : value" 行（权限对话框的常见形态），解析成键值表渲染 */
function parseKeyValueRows(message: string): { key: string; value: string }[] | null {
	const lines = message.split("\n").map((l) => l.trim()).filter(Boolean);
	if (!lines.length) return null;
	const rows: { key: string; value: string }[] = [];
	for (const line of lines) {
		const m = /^([^:\s]{1,20})\s*:\s(.+)$/.exec(line);
		if (!m) return null;
		rows.push({ key: m[1], value: m[2] });
	}
	return rows;
}

export function ExtensionDialogHost({
	dialog,
	onAnswer,
	embedded = false,
	queueCount = 0,
}: {
	dialog: ExtensionDialog | null;
	onAnswer: (id: string, response: { value?: string; confirmed?: boolean; cancelled?: boolean }) => void;
	cwd?: string;
	sessionPath?: string;
	embedded?: boolean;
	queueCount?: number;
}) {
	const { t } = useI18n();
	const [text, setText] = useState("");
	const [idx, setIdx] = useState(0);
	const [poppedOut, setPoppedOut] = useState(false);
	const [remainingSec, setRemainingSec] = useState<number | null>(null);
	const dialogRef = useRef<HTMLDivElement>(null);
	const isModal = !embedded || poppedOut;

	useDialog({
		open: !!dialog && isModal,
		ref: dialogRef,
		onClose: () => {
			if (dialog) onAnswer(dialog.id, { cancelled: true });
		},
	});
	const dialogId = dialog?.id;
	const dialogMethod = dialog?.method;
	const dialogMessage = dialog?.message;
	const dialogPrefill = dialog?.prefill;
	const dialogTimeout = dialog?.timeout;
	const dialogTs = dialog?.ts;
	const isPermission = /permission|approve|allow/i.test(dialog?.title ?? "");
	const kvRows = useMemo(() => (dialogMessage ? parseKeyValueRows(dialogMessage) : null), [dialogMessage]);
	const isEditor = dialogMethod === "editor";

	useEffect(() => {
		// editor 的初始内容由扩展给（prefill），其余对话框每次从空开始
		setText(dialogMethod === "editor" ? dialogPrefill ?? "" : "");
		setIdx(0);
		setPoppedOut(false);
	}, [dialogId, dialogMethod, dialogPrefill]);

	useEffect(() => {
		if (!dialogId || !dialogTimeout || dialogTimeout > 120_000 || dialogTs === undefined) {
			setRemainingSec(null);
			return;
		}
		const deadline = dialogTs + dialogTimeout;
		const tick = () => {
			const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
			setRemainingSec(left);
		};
		tick();
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [dialogId, dialogTimeout, dialogTs]);

	useEffect(() => {
		if (!dialogId) return;
		const previous = document.activeElement;
		const hostEl = dialogRef.current;
		if (dialogMethod !== "input" && dialogMethod !== "editor") hostEl?.focus({ preventScroll: true });
		return () => {
			const focused = document.activeElement;
			if ((!focused || focused === document.body || hostEl?.contains(focused)) && previous instanceof HTMLElement && previous.isConnected) {
				previous.focus({ preventScroll: true });
			}
		};
	}, [dialogId, dialogMethod, isModal]);

	const handleDialogKeyDown = useCallback((event: {
		key: string;
		metaKey: boolean;
		ctrlKey: boolean;
		altKey: boolean;
		isComposing?: boolean;
		keyCode?: number;
		target: EventTarget | null;
		currentTarget?: EventTarget | null;
		preventDefault: () => void;
		stopPropagation?: () => void;
	}) => {
		if (!dialog) return;
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation?.();
			onAnswer(dialog.id, { cancelled: true });
			return;
		}
		const target = event.target;
		const insideOwnCard = target instanceof Node && dialogRef.current?.contains(target);
		const editingElsewhere = !insideOwnCard && isEditableElement(target);
		if (editingElsewhere) return;

		if (dialog.method === "select") {
			const options = dialog.options ?? [];
			if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				event.preventDefault();
				event.stopPropagation?.();
				setIdx((current) => Math.max(0, Math.min(current + (event.key === "ArrowDown" ? 1 : -1), Math.max(0, options.length - 1))));
			} else if (event.key === "Enter" && !isEditableElement(target)) {
				event.preventDefault();
				event.stopPropagation?.();
				onAnswer(dialog.id, { value: options[idx] });
			} else if (!event.metaKey && !event.ctrlKey && !event.altKey && /^[1-9]$/.test(event.key) && !isEditableElement(target)) {
				const chosen = options[Number(event.key) - 1];
				if (chosen !== undefined) {
					event.preventDefault();
					event.stopPropagation?.();
					onAnswer(dialog.id, { value: chosen });
				}
			}
		} else if (dialog.method === "confirm" && event.key === "Enter" && !isEditableElement(target)) {
			if (target instanceof HTMLElement && target.tagName === "BUTTON") return;
			event.preventDefault();
			event.stopPropagation?.();
			onAnswer(dialog.id, { confirmed: true });
		}
	}, [dialog, idx, onAnswer]);

	useEffect(() => {
		if (!dialog || isModal) return;
		const onDocKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (dialogRef.current && event.target instanceof Node && dialogRef.current.contains(event.target)) return;
			handleDialogKeyDown(event);
		};
		document.addEventListener("keydown", onDocKeyDown);
		return () => document.removeEventListener("keydown", onDocKeyDown);
	}, [dialog, isModal, handleDialogKeyDown]);

	if (!dialog) return null;

	const cardWidthStyle = !isModal
		? { width: "100%" }
		: { width: isEditor ? "min(92vw,640px)" : dialog.method === "web" ? "min(92vw,640px)" : "min(92vw,480px)", background: "var(--dsw-glass-modal)" };

	return (
		<div
			ref={dialogRef}
			tabIndex={-1}
			className={isModal ? "fixed inset-0 z-[120] flex items-center justify-center p-4" : "mb-2.5 flex w-full flex-col outline-none"}
			style={isModal ? { background: "var(--dsw-mask)" } : undefined}
			role="dialog"
			aria-modal={isModal ? true : undefined}
			aria-label={dialog.title}
			data-embedded={!isModal ? "true" : undefined}
			data-testid="extension-dialog-host"
			onKeyDown={(event) => {
				event.stopPropagation();
				handleDialogKeyDown({
					key: event.key,
					metaKey: event.metaKey,
					ctrlKey: event.ctrlKey,
					altKey: event.altKey,
					isComposing: event.nativeEvent.isComposing,
					keyCode: event.keyCode,
					target: event.target,
					currentTarget: event.currentTarget,
					preventDefault: () => event.preventDefault(),
				});
			}}
		>
			<div className={isModal ? "popover flex flex-col gap-3 p-5" : "pw-extension-card flex flex-col"} style={cardWidthStyle}>
				<div className={isModal ? "flex items-start gap-2.5" : "pw-extension-card-head flex items-start gap-2.5 px-4 py-3"}>
					{isPermission ? (
						<span className="flex-none flex items-center justify-center rounded-lg" style={{ width: 28, height: 28, background: "color-mix(in srgb, var(--dsw-warn) 15%, transparent)" }}>
							<IconShieldOutline16 size={15} style={{ color: "var(--dsw-warn)" }} />
						</span>
					) : (
						<span
							aria-hidden="true"
							className="flex-none flex items-center justify-center rounded-lg font-semibold"
							style={{ width: 28, height: 28, fontSize: 13, color: "var(--dsw-accent)", background: "var(--dsw-accent-soft)" }}
						>
							?
						</span>
					)}
					<div className="min-w-0 flex-1">
						<div className="flex items-center gap-2">
							<span className="min-w-0 flex-1 truncate" style={{ fontSize: 14, fontWeight: 600, lineHeight: 1.4 }}>{dialog.title}</span>
							{queueCount > 1 && (
								<span
									className="flex-none rounded-md px-1.5 py-0.5 tabular-nums"
									data-testid="extension-dialog-queue"
									style={{ fontSize: 10.5, color: "var(--dsw-accent)", background: "var(--dsw-accent-soft)" }}
								>
									1 / {queueCount}
								</span>
							)}
							{remainingSec !== null && (
								<span
									className="flex-none rounded-md px-1.5 py-0.5 tabular-nums"
									data-testid="extension-dialog-countdown"
									style={{
										fontSize: 10.5,
										color: remainingSec <= 10 ? "var(--dsw-warn)" : "var(--dsw-label-caption)",
										background: "var(--dsw-hover)",
									}}
								>
									{t.extensionDialogRemaining.replace("{s}", String(remainingSec))}
								</span>
							)}
						</div>
						<div className="mt-0.5" style={{ fontSize: 10.5, color: "var(--dsw-label-caption)" }}>{t.extensionDialogTag}</div>
					</div>
					{embedded && (
						<button
							type="button"
							className="icon-btn flex-none"
							style={{ width: 24, height: 24 }}
							title={poppedOut ? t.extensionDialogDock : t.extensionDialogExpand}
							aria-label={poppedOut ? t.extensionDialogDock : t.extensionDialogExpand}
							data-testid="extension-dialog-popout"
							onClick={() => setPoppedOut((v) => !v)}
						>
							{poppedOut ? <IconChevronDown14 size={13} /> : <IconZoomInOutline14 size={13} />}
						</button>
					)}
					{!isModal && (
						<button
							type="button"
							className="icon-btn flex-none"
							style={{ width: 24, height: 24 }}
							title={t.cancel}
							aria-label={t.cancel}
							onClick={() => onAnswer(dialog.id, { cancelled: true })}
						>
							<IconCloseOutline14 size={12} />
						</button>
					)}
				</div>

				<div
					className={isModal ? "flex flex-col gap-3" : "flex flex-col gap-3 px-4 py-3"}
					style={!isModal ? { maxHeight: "46vh", overflowY: "auto" } : undefined}
				>
					{kvRows ? (
						<div className="flex flex-col gap-1.5 rounded-xl px-3 py-2.5" style={{ background: "var(--dsw-hover)" }}>
							{kvRows.map(({ key, value }) => (
								<div key={key} className="flex items-baseline gap-2">
									<span className="flex-none" style={{ fontSize: 11.5, color: "var(--dsw-label-caption)", width: 72 }}>{key}</span>
									<span className="min-w-0 flex-1 break-all" style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, color: "var(--dsw-label-primary)" }}>{value}</span>
								</div>
							))}
						</div>
					) : dialog.message ? (
						<div className="whitespace-pre-wrap rounded-xl px-3 py-2.5" style={{ fontSize: 12.5, color: "var(--dsw-label-secondary)", lineHeight: 1.55, background: "var(--dsw-hover)" }}>{dialog.message}</div>
					) : null}

					{dialog.method === "select" && (
						<div className="flex max-h-72 flex-col overflow-y-auto rounded-xl" style={{ border: "0.5px solid var(--dsw-border-l2)" }} role="listbox">
							{(dialog.options ?? []).map((opt, i) => {
								const affirmative = /^(yes|allow|always)/i.test(opt.trim());
								const negative = /^(no|deny|never)/i.test(opt.trim());
								return (
									<button
										key={`${i}-${opt}`}
										type="button"
										role="option"
										aria-selected={i === idx}
										data-shortcut={i < 9 ? String(i + 1) : undefined}
										className="pw-extension-option"
										style={{
											fontSize: 13,
											fontWeight: affirmative || negative ? 550 : 400,
											color: affirmative ? "var(--dsw-accent)" : negative ? "var(--dsw-danger)" : "var(--dsw-label-primary)",
											background: i === idx ? "var(--dsw-hover)" : "transparent",
											borderLeft: i === idx ? "2px solid var(--dsw-accent)" : "2px solid transparent",
											borderTop: i > 0 ? "0.5px solid var(--dsw-border-l1)" : undefined,
										}}
										onMouseEnter={() => setIdx(i)}
										onClick={() => onAnswer(dialog.id, { value: opt })}
									>
										{opt}
									</button>
								);
							})}
						</div>
					)}

					{dialog.method === "input" && (
						<input
							autoFocus
							value={text}
							placeholder={dialog.placeholder}
							onChange={(e) => setText(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) onAnswer(dialog.id, { value: text });
							}}
							className="rounded-xl px-3 py-2 outline-none"
							style={{ fontSize: 13, background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }}
						/>
					)}

					{dialog.method === "editor" && (
						<textarea
							autoFocus
							value={text}
							onChange={(e) => setText(e.target.value)}
							onKeyDown={(e) => {
								if (e.nativeEvent.isComposing || e.keyCode === 229) return;
								// Ctrl/Cmd + Enter 提交：多行编辑里单独的 Enter 是换行
								if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) onAnswer(dialog.id, { value: text });
							}}
							className="rounded-xl px-3 py-2 outline-none"
							style={{ fontSize: 13, minHeight: isModal ? 180 : 120, maxHeight: isModal ? "52vh" : "30vh", fontFamily: "var(--font-mono)", lineHeight: 1.6, background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)", resize: "vertical" }}
						/>
					)}

					{dialog.method === "web" && (
						<div style={{ maxHeight: isModal ? "58vh" : "38vh", overflowY: "auto", margin: "0 -2px", padding: "0 2px" }}>
							<WebUiNodeView
								key={dialog.id}
								node={dialog.tree ?? { type: "code", text: dialog.webText ?? "" }}
								onAction={(result) => onAnswer(dialog.id, { value: JSON.stringify(result) })}
							/>
						</div>
					)}

					<div className="flex items-center justify-end gap-2">
						{isEditor && (
							<span className="mr-auto font-mono" style={{ fontSize: 11, color: "var(--dsw-label-caption)" }}>
								Ctrl / Cmd + Enter
							</span>
						)}
						<button type="button" className="btn-outline" style={{ height: 30, fontSize: 12.5 }} onClick={() => onAnswer(dialog.id, { cancelled: true })}>{t.cancel}</button>
						{dialog.method === "confirm" && (
							<button type="button" className="btn-primary-white" style={{ height: 30, fontSize: 12.5 }} onClick={() => onAnswer(dialog.id, { confirmed: true })}>{t.confirm}</button>
						)}
						{dialog.method === "input" && (
							<button type="button" className="btn-primary-white" style={{ height: 30, fontSize: 12.5 }} onClick={() => onAnswer(dialog.id, { value: text })}>{t.confirm}</button>
						)}
						{dialog.method === "editor" && (
							<button type="button" className="btn-primary-white" style={{ height: 30, fontSize: 12.5 }} onClick={() => onAnswer(dialog.id, { value: text })}>{t.confirm}</button>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}

/**
 * 扩展 setWidget 的文字块（待办列表、计划进度之类）：对应 pi 终端输入框上方 / 下方的 widget。
 * 只有字符串数组（组件工厂在 RPC 模式同样是忽略的），按 key 各占一块、等宽字体原样显示。
 */
export function ExtensionWidgets({ widgets, placement, className }: { widgets: Record<string, WebExtensionWidget>; placement: "aboveEditor" | "belowEditor"; className?: string }) {
	const { t } = useI18n();
	const entries = Object.entries(widgets).filter(([, widget]) => widget.placement === placement && widget.lines.length > 0);
	if (!entries.length) return null;
	return (
		<div className={`mx-auto flex w-full flex-col gap-1${className ? ` ${className}` : ""}`} data-widget-placement={placement} aria-label={t.extensionWidget}>
			{entries.map(([key, widget]) => (
				<pre
					key={key}
					className="overflow-x-auto whitespace-pre-wrap break-words rounded-xl px-3 py-2"
					style={{ margin: 0, fontFamily: "var(--font-mono)", fontSize: 12, lineHeight: 1.5, color: "var(--dsw-label-secondary)", background: "var(--dsw-hover)", border: "0.5px solid var(--dsw-border-l2)" }}
				>
					{widget.lines.join("\n")}
				</pre>
			))}
		</div>
	);
}

export function ExtensionNotices({
	notices,
	onDismiss,
	children,
}: {
	notices: PiWebNotice[];
	onDismiss: (id: string) => void;
	/** 同一摞里的其它常驻提示（如更新提示条），排在扩展通知上面，免得两处浮层叠在一起 */
	children?: React.ReactNode;
}) {
	const { t } = useI18n();
	const text = (n: PiWebNotice) => {
		if (n.code === "external_reload") return t.externalSessionReloaded.replace("{n}", String(n.count ?? 0));
		if (n.code === "external_write") return t.externalSessionWriting.replace("{n}", String(n.count ?? 0));
		return n.message;
	};
	// 通知 6 秒后自动消失
	useEffect(() => {
		if (!notices.length) return;
		const timers = notices.map((n) => setTimeout(() => onDismiss(n.id), Math.max(500, 6000 - (Date.now() - n.ts))));
		return () => timers.forEach(clearTimeout);
	}, [notices, onDismiss]);
	// 有 children 时容器常驻：children 自己决定显示与否，容器里没东西时什么也看不见（pointer-events-none）
	if (!notices.length && !children) return null;
	const color = (type: string) => (type === "error" ? "var(--dsw-danger)" : type === "warning" ? "var(--dsw-warn)" : "var(--dsw-accent)");
	// 手机上输入卡占满底部，放底部会盖住发送按钮：窄屏改挂到顶栏下面
	return (
		<div className="pointer-events-none fixed right-4 top-16 z-[110] flex w-[min(92vw,360px)] flex-col gap-2 sm:top-auto sm:bottom-24">
			{children}
			{notices.map((n) => (
				<button
					key={n.id}
					className="pointer-events-auto rounded-xl px-3 py-2 text-left"
					style={{ fontSize: 12.5, background: "var(--dsw-glass-popover)", border: "0.5px solid var(--dsw-border-l2)", boxShadow: "var(--dsw-elevation-soft)", borderLeft: `3px solid ${color(n.type)}` }}
					onClick={() => onDismiss(n.id)}
				>
					{text(n)}
				</button>
			))}
		</div>
	);
}
