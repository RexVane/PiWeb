"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconCheckOutline14, IconChevronDown14 } from "@/components/icons";
import { useExitTransition } from "@/hooks/useExitTransition";
import css from "./ToolbarMenu.module.css";

export interface ToolbarAction {
	id: string;
	label: string;
	icon: ReactNode;
	hint?: string;
	checked?: boolean;
	danger?: boolean;
	onSelect: () => void;
}

export interface ToolbarGroup {
	label?: string;
	items: ToolbarAction[];
}

interface Props {
	label: string;
	title?: string;
	trigger: ReactNode;
	testId: string;
	className: string;
	align?: "start" | "end";
	width?: number;
	heading?: ReactNode;
	groups: ToolbarGroup[];
	disabled?: boolean;
}

const itemSelector = 'button[role^="menuitem"]';

/** 标题与标签栏共用。浮层挂在 body 上，窄窗口和横向滚动条都不会裁掉菜单。 */
export function ToolbarMenu({
	label, title, trigger, testId, className, align = "start", width = 264, heading, groups, disabled,
}: Props) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const present = useExitTransition(open);
	const [position, setPosition] = useState<CSSProperties>({});
	const button = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const focusLast = useRef(false);

	function close() {
		setOpen(false);
		button.current?.focus({ preventScroll: true });
	}

	useLayoutEffect(() => {
		const anchor = button.current;
		const menu = panel.current;
		if (!open || !anchor || !menu) return;
		const viewport = window.visualViewport;
		const positionMenu = () => {
			const rect = anchor.getBoundingClientRect();
			const x = viewport?.offsetLeft ?? 0;
			const y = viewport?.offsetTop ?? 0;
			const w = viewport?.width ?? window.innerWidth;
			const h = viewport?.height ?? window.innerHeight;
			const menuWidth = Math.min(width, Math.max(0, w - 16));
			const start = align === "end" ? rect.right - menuWidth : rect.left;
			const top = rect.bottom + 5;
			setPosition({
				left: Math.max(x + 8, Math.min(start, x + w - menuWidth - 8)),
				top, width: menuWidth, maxHeight: Math.max(0, y + h - top - 8),
				transformOrigin: align === "end" ? "right top" : "left top",
			});
		};
		positionMenu();
		const items = menu.querySelectorAll<HTMLButtonElement>(itemSelector);
		const current = menu.querySelector<HTMLButtonElement>('[aria-checked="true"]');
		const initial = focusLast.current ? items[items.length - 1] : current ?? items[0];
		initial?.focus({ preventScroll: true });
		const frame = requestAnimationFrame(() => {
			if (initial) menu.scrollTop = Math.max(0, initial.offsetTop + initial.offsetHeight - menu.clientHeight + 8);
		});
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(positionMenu);
		observer?.observe(anchor);
		window.addEventListener("resize", positionMenu);
		viewport?.addEventListener("resize", positionMenu);
		viewport?.addEventListener("scroll", positionMenu);
		return () => {
			cancelAnimationFrame(frame);
			observer?.disconnect();
			window.removeEventListener("resize", positionMenu);
			viewport?.removeEventListener("resize", positionMenu);
			viewport?.removeEventListener("scroll", positionMenu);
		};
	}, [open, width, align]);

	useEffect(() => {
		if (!open) return;
		function outside(event: Event) {
			const target = event.target as Node;
			if (!button.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
		}
		document.addEventListener("pointerdown", outside, true);
		document.addEventListener("focusin", outside);
		return () => {
			document.removeEventListener("pointerdown", outside, true);
			document.removeEventListener("focusin", outside);
		};
	}, [open]);

	function navigate(event: KeyboardEvent<HTMLDivElement>) {
		if (event.nativeEvent.isComposing) return;
		if (event.key === "Tab") {
			close();
			return;
		}
		if (!["ArrowDown", "ArrowUp", "Home", "End", "Escape"].includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === "Escape") return close();
		const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(itemSelector));
		const current = items.indexOf(document.activeElement as HTMLButtonElement);
		const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
			: (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
		items[next]?.focus();
	}

	return (
		<>
			<button
				ref={button}
				type="button"
				className={`${css.trigger} ${className}`}
				title={title ?? label}
				aria-label={label}
				aria-haspopup="menu"
				aria-controls={open ? id : undefined}
				aria-expanded={open}
				data-testid={testId}
				disabled={disabled}
				onClick={() => { focusLast.current = false; setOpen(!open); }}
				onKeyDown={(event) => {
					if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
					event.preventDefault();
					focusLast.current = event.key === "ArrowUp";
					setOpen(true);
				}}
			>
				{trigger}
				<IconChevronDown14 className={css.chevron} size={12} aria-hidden />
			</button>
			{present && createPortal(
				<div
					ref={panel}
					id={id}
					role="menu"
					aria-label={label}
					data-open={open}
					aria-hidden={!open || undefined}
					inert={!open || undefined}
					className={`${css.panel} pw-popup-motion`}
					style={position}
					onKeyDown={navigate}
				>
					{heading}
					{groups.filter(group => group.items.length).map(group => (
						<div key={group.items[0]!.id} className={css.group} role="group" aria-label={group.label}>
							{group.label && <div className={css.groupName} aria-hidden>{group.label}</div>}
							{group.items.map(item => (
								<button
									key={item.id}
									type="button"
									role={item.checked === undefined ? "menuitem" : "menuitemradio"}
									tabIndex={-1}
									aria-checked={item.checked}
									data-danger={item.danger}
									className={css.item}
									title={item.label}
									onClick={() => { close(); item.onSelect(); }}
								>
									<span className={css.icon} aria-hidden>{item.icon}</span>
									<span className={css.name}>{item.label}</span>
									{item.hint && <span className={css.hint} aria-hidden>{item.hint}</span>}
									{item.checked && <IconCheckOutline14 aria-hidden />}
								</button>
							))}
						</div>
					))}
				</div>,
				document.body,
			)}
		</>
	);
}
