"use client";

import { useEffect, useState, type ReactNode } from "react";
import styles from "./ExpandableRows.module.css";

/** 展开时才挂载长列表。收起动画期间内容不可聚焦，再次打开会取消卸载。 */
export function ExpandableRows({ id, open, renderContent }: {
	id: string;
	open: boolean;
	renderContent: () => ReactNode;
}) {
	const [retain, setRetain] = useState(open);
	useEffect(() => {
		if (open) {
			setRetain(true);
			return;
		}
		if (!retain) return;
		if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
			setRetain(false);
			return;
		}
		const timer = setTimeout(() => setRetain(false), 220);
		return () => clearTimeout(timer);
	}, [open, retain]);

	return (
		<div id={id} className={styles.collapse} data-open={open} inert={!open || undefined} aria-hidden={!open || undefined}>
			<div className={styles.inner}>{open || retain ? renderContent() : null}</div>
		</div>
	);
}
