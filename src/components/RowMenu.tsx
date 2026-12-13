"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

const useWindowLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * 行菜单（会话 / 工作区 / 归档分组的「…」）：挂到 document.body 避免被 overflow-y-auto 滚动区裁切；
 * 底部空间不够时自动向上翻转，滚动或缩放时同步更新位置，锚点滚出可视区自动关闭。
 * 开在对话框里时（设置弹窗）声明自己的归属：焦点陷阱把菜单算进对话框，Escape 先关菜单、不关对话框。
 */
export function AnchoredRowMenu({
	anchor,
	menuRef,
	onClose,
	children,
}: {
	anchor: HTMLElement | null;
	menuRef: React.RefObject<HTMLDivElement | null>;
	onClose: () => void;
	children: React.ReactNode;
}) {
	const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

	useWindowLayoutEffect(() => {
		const update = () => {
			if (!anchor || !anchor.isConnected) {
				onClose();
				return;
			}
			const rect = anchor.getBoundingClientRect();
			const scrollParent = anchor.closest<HTMLElement>(".overflow-y-auto");
			const scrollRect = scrollParent?.getBoundingClientRect();
			if (scrollRect && scrollRect.height > 0 && rect.height > 0 && (rect.bottom <= scrollRect.top || rect.top >= scrollRect.bottom)) {
				onClose();
				return;
			}
			const popW = menuRef.current?.offsetWidth || 168;
			const popH = menuRef.current?.offsetHeight || 168;
			const pad = 8;
			const gap = 4;
			const spaceBelow = window.innerHeight - rect.bottom - pad - gap;
			const spaceAbove = rect.top - pad - gap;
			const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
			const rawTop = openAbove ? rect.top - popH - gap : rect.bottom + gap;
			const top = Math.max(pad, Math.min(window.innerHeight - popH - pad, rawTop));
			const left = Math.max(pad, Math.min(rect.right - popW, window.innerWidth - popW - pad));
			setPos((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
		};
		update();
		const inDialog = !!anchor?.closest("[data-dialog-root]");
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			// 对话框在冒泡阶段也监听 Escape，见到已处理的按键就不动：这里用捕获阶段先把菜单关掉。
			if (inDialog) e.preventDefault();
			onClose();
		};
		window.addEventListener("resize", update);
		window.addEventListener("scroll", update, true);
		document.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("resize", update);
			window.removeEventListener("scroll", update, true);
			document.removeEventListener("keydown", onKey, true);
		};
	}, [anchor, menuRef, onClose]);

	if (typeof document === "undefined") return null;
	const dialogOwner = anchor?.closest<HTMLElement>("[data-dialog-root]")?.dataset.dialogRoot;
	return createPortal(
		<div
			ref={menuRef}
			data-dialog-owner={dialogOwner}
			// 对话框遮罩是 z-[100]：开在对话框里的菜单要压过它（与 SelectOption 弹层同层），否则被弹窗盖住看不见。
			className={`popover fixed ${dialogOwner ? "z-[130]" : "z-[80]"} w-max min-w-[168px] py-1 shadow-xl`}
			style={pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999, opacity: 0 }}
			onClick={(e) => e.stopPropagation()}
		>
			{children}
		</div>,
		document.body,
	);
}

export function MenuItem({
	icon,
	label,
	title,
	danger,
	onClick,
}: {
	icon: React.ReactNode;
	label: string;
	title?: string;
	danger?: boolean;
	onClick: (e: React.MouseEvent) => void;
}) {
	return (
		<button
			title={title}
			data-danger={danger ? "true" : undefined}
			className="isx-menu-item mx-1 flex w-[calc(100%-8px)] items-center gap-2.5 rounded-lg text-left"
			style={{ fontSize: "var(--dsh-ui-font-sm)", padding: "8px 12px", color: danger ? "var(--dsw-danger)" : "var(--dsw-label-primary)" }}
			onClick={onClick}
		>
			<span className="isx-menu-icon shrink-0" style={{ display: "inline-flex" }}>{icon}</span>
			<span className="isx-menu-shift whitespace-nowrap">{label}</span>
		</button>
	);
}
