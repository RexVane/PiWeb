"use client";

import { useEffect, useRef, type RefObject } from "react";

const BEFORE_LAYOUT = "piweb:before-chat-layout";
const READABLE = "p, pre, li, h1, h2, h3, h4, table, [data-role='user']";

// 先命中视口顶部的文本，段间空白或浏览器不支持命中测试时才沿文档顺序查找。
function visibleBlock(scroller: HTMLElement, contentRect: DOMRect, viewport: DOMRect) {
	const top = viewport.top + 8;
	const x = Math.max(viewport.left + 8, contentRect.left + 24);
	const hit = document.elementFromPoint?.(x, top)?.closest(READABLE);
	if (hit && scroller.contains(hit)) return hit;
	for (const node of scroller.querySelectorAll(READABLE)) {
		const rect = node.getBoundingClientRect();
		if (rect.bottom > top && rect.top < viewport.bottom) return node;
	}
}

/** Call before changing the columns, while the currently visible text still has its old geometry. */
export function preserveChatReadingPosition(): void {
	window.dispatchEvent(new Event(BEFORE_LAYOUT));
}

interface ReadingAnchor {
	element?: Element;
	range?: Range;
	top: number;
	bottom: boolean;
	width: number;
	capturedAt: number;
}

export function useChatReadingAnchor(rootRef: RefObject<HTMLElement | null>, scrollRef: RefObject<HTMLElement | null>, shouldPin: () => boolean): void {
	const anchor = useRef<ReadingAnchor | null>(null);
	useEffect(() => {
		const root = rootRef.current;
		const scroller = scrollRef.current;
		if (!root || !scroller) return;
		// 正文抓手只改变内层内容宽度，外层聊天列可能始终不变。
		const content = scroller.querySelector<HTMLElement>("[data-chat-content]") ?? root;
		let frame = 0;
		let previous: { element: WeakRef<Element>; scrollTop: number } | null = null;
		const restore = () => {
			const saved = anchor.current;
			anchor.current = null;
			if (!saved || Date.now() - saved.capturedAt > 500 || content.getBoundingClientRect().width === saved.width) return;
			if (saved.bottom) {
				scroller.scrollTop = scroller.scrollHeight;
				return;
			}
			const rect = saved.range?.startContainer.isConnected ? saved.range.getBoundingClientRect() : saved.element?.isConnected ? saved.element.getBoundingClientRect() : null;
			if (rect) {
				scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top - saved.top;
				if (saved.element) previous = { element: new WeakRef(saved.element), scrollTop: scroller.scrollTop };
			}
		};
		const capture = () => {
			if (frame) cancelAnimationFrame(frame);
			// A new drag frame may arrive before the previous restore frame. Finish it first.
			restore();
			const bounds = content.getBoundingClientRect();
			const geometry = { width: bounds.width, capturedAt: Date.now() };
			if (shouldPin()) {
				previous = null;
				anchor.current = { top: 0, bottom: true, ...geometry };
				return;
			}
			const viewport = scroller.getBoundingClientRect();
			// 连续拖动时复用上一帧还原到顶部的段落，滚动后重新定位。
			const last = previous?.scrollTop === scroller.scrollTop ? previous.element.deref() : null;
			previous = null;
			const lastRect = last?.isConnected ? last.getBoundingClientRect() : null;
			const element = lastRect && lastRect.bottom > viewport.top + 8 && lastRect.top < viewport.bottom
				? last : visibleBlock(scroller, bounds, viewport);
			if (!element) return;
			const rect = element.getBoundingClientRect();
			const x = Math.max(viewport.left + 8, rect.left + 8);
			const y = Math.max(viewport.top + 8, rect.top + 4);
			const range = document.caretRangeFromPoint?.(x, y);
			if (range && scroller.contains(range.startContainer) && range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset < (range.startContainer.textContent?.length ?? 0)) {
				range.setEnd(range.startContainer, range.startOffset + 1);
				anchor.current = { element, range, top: range.getBoundingClientRect().top - viewport.top, bottom: false, ...geometry };
			} else {
				anchor.current = { element, top: rect.top - viewport.top, bottom: false, ...geometry };
			}
		};
		const observer = new ResizeObserver(() => {
			if (!anchor.current) return;
			if (frame) cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				frame = 0;
				restore();
			});
		});
		observer.observe(content);
		window.addEventListener(BEFORE_LAYOUT, capture);
		return () => {
			observer.disconnect();
			window.removeEventListener(BEFORE_LAYOUT, capture);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [rootRef, scrollRef, shouldPin]);
}
