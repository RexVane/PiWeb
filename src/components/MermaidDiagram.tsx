"use client";

import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChatScrollContext } from "@/components/chat/chat-scroll";
import { CopyButton } from "@/components/CopyButton";
import { IconCloseOutline14, IconZoomInOutline14 } from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { useI18n } from "@/i18n";
import { mermaidImageUrl, renderMermaid, type MermaidImage } from "@/lib/mermaid";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

function clampZoom(value: number): number {
	return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function useDarkThemeTick(): number {
	const [tick, setTick] = useState(0);
	useEffect(() => {
		if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
		const observer = new MutationObserver(() => { setTick((n) => n + 1); });
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
		if (document.body) {
			observer.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
		}
		return () => observer.disconnect();
	}, []);
	return tick;
}

function DiagramLightbox({ image, alt, onClose }: { image: MermaidImage; alt: string; onClose: () => void }) {
	const { t } = useI18n();
	const dialogRef = useRef<HTMLDivElement>(null);
	const [scale, setScale] = useState(1);
	useDialog({ open: true, onClose, ref: dialogRef });
	if (typeof document === "undefined") return null;

	return createPortal(
		<div
			ref={dialogRef}
			className="pw-lightbox pw-diagram-lightbox"
			role="dialog"
			aria-modal="true"
			aria-label={alt}
			onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
		>
			<div className="pw-lightbox-bar">
				<span className="pw-lightbox-count">{`${alt} · ${Math.round(scale * 100)}%`}</span>
				<button
					type="button"
					className="pw-lightbox-btn"
					onClick={() => setScale((s) => clampZoom(s - ZOOM_STEP))}
					disabled={scale <= MIN_ZOOM}
					aria-label={t.diagramZoomOut}
					title={t.diagramZoomOut}
				>
					−
				</button>
				<button
					type="button"
					className="pw-lightbox-btn"
					onClick={() => setScale(1)}
					disabled={scale === 1}
					aria-label={t.diagramZoomReset}
					title={t.diagramZoomReset}
				>
					100%
				</button>
				<button
					type="button"
					className="pw-lightbox-btn"
					onClick={() => setScale((s) => clampZoom(s + ZOOM_STEP))}
					disabled={scale >= MAX_ZOOM}
					aria-label={t.diagramZoom}
					title={t.diagramZoom}
				>
					+
				</button>
				<button type="button" className="pw-lightbox-btn" onClick={onClose} aria-label={t.close} title={t.close}>
					<IconCloseOutline14 size={14} />
				</button>
			</div>
			<div
				className="pw-diagram-lightbox-stage"
				onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
			>
				<div className="pw-diagram-lightbox-card">
					{/* eslint-disable-next-line @next/next/no-img-element */}
					<img
						className="pw-diagram-lightbox-img"
						src={mermaidImageUrl(image)}
						width={Math.round(image.width * scale)}
						height={Math.round(image.height * scale)}
						style={scale > 1 ? { maxWidth: "none", maxHeight: "none" } : undefined}
						alt={alt}
						draggable={false}
					/>
				</div>
			</div>
		</div>,
		document.body,
	);
}

export const MermaidDiagram = memo(function MermaidDiagram({ source }: { source: string }) {
	const { t } = useI18n();
	const scroll = useContext(ChatScrollContext);
	const themeTick = useDarkThemeTick();
	const [mode, setMode] = useState<"diagram" | "source">("diagram");
	const [zoomOpen, setZoomOpen] = useState(false);
	const [result, setResult] = useState<{ source: string; themeTick: number; image?: MermaidImage; failed?: boolean } | null>(null);
	const current = result?.source === source && result.themeTick === themeTick ? result : null;
	const image = current?.image;

	useEffect(() => {
		let active = true;
		void renderMermaid(source).then(
			(rendered) => { if (active) setResult({ source, themeTick, image: rendered }); },
			() => { if (active) setResult({ source, themeTick, failed: true }); },
		);
		return () => { active = false; };
	}, [source, themeTick]);

	useLayoutEffect(() => {
		if (scroll?.shouldPin()) scroll.pin();
	}, [image, current?.failed, mode, scroll]);

	return (
		<div className="md-diagram" data-mode={mode}>
			<div className="md-diagram-bar">
				<span className="md-diagram-lang">mermaid</span>
				<div className="md-diagram-tabs" role="group" aria-label={t.diagramTitle}>
					<button
						type="button"
						className="md-diagram-tab"
						data-active={mode === "diagram" ? "true" : undefined}
						aria-pressed={mode === "diagram"}
						onClick={() => setMode("diagram")}
					>
						{t.diagramViewDiagram}
					</button>
					<button
						type="button"
						className="md-diagram-tab"
						data-active={mode === "source" ? "true" : undefined}
						aria-pressed={mode === "source"}
						onClick={() => setMode("source")}
					>
						{t.diagramViewSource}
					</button>
				</div>
				<div className="md-diagram-actions">
					{mode === "diagram" && image && (
						<button
							type="button"
							className="icon-btn"
							title={t.diagramZoom}
							aria-label={t.diagramZoom}
							onClick={() => setZoomOpen(true)}
						>
							<IconZoomInOutline14 size={14} />
						</button>
					)}
					<CopyButton text={source} />
				</div>
			</div>

			{mode === "source" ? (
				<pre><code className="language-mermaid">{source}</code></pre>
			) : (
				<>
					{!current && <div className="md-diagram-status" role="status">{t.diagramLoading}</div>}
					{current?.failed && (
						<>
							<div className="md-diagram-status" role="status">{t.diagramFailed}</div>
							<pre><code className="language-mermaid">{source}</code></pre>
						</>
					)}
					{image && (
						<button
							type="button"
							className="md-diagram-canvas"
							title={t.diagramZoom}
							aria-label={`${t.diagramTitle} · ${t.diagramZoom}`}
							onClick={() => setZoomOpen(true)}
						>
							{/* 静态 SVG data URL 渲染为独立 img，避免 SVG 脚本或事件注入页面 DOM。 */}
							{/* eslint-disable-next-line @next/next/no-img-element */}
							<img src={mermaidImageUrl(image)} width={image.width} height={image.height} alt={t.diagramTitle} draggable={false} />
						</button>
					)}
				</>
			)}

			{zoomOpen && image && (
				<DiagramLightbox image={image} alt={t.diagramTitle} onClose={() => setZoomOpen(false)} />
			)}
		</div>
	);
});
