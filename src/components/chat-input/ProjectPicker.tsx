"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { IconCheckOutline14, IconFolderOpenOutline16, IconSearchOutline16 } from "@/components/icons";
import { IconFolderDashed16 } from "@/components/icons-kettu";
import { useI18n } from "@/i18n";
import { useShellKettuT } from "@/i18n-shell-kettu";
import { useExitTransition } from "@/hooks/useExitTransition";
import { isNoWorkspaceSentinel, NO_WORKSPACE_CWD } from "@/lib/no-workspace";
import { canonicalDraftPath, sameWorkspacePath } from "@/lib/workspace-path";
import styles from "./ProjectPicker.module.css";

function ProjectIcon() {
	return (
		<svg width="17" height="17" viewBox="0 0 20 20" aria-hidden>
			<path fill="currentColor" d="M1.2 5a2.8 2.8 0 0 1 2.8-2.8h3.5c.8 0 1.5.3 2 .9l1.4 1.6h5.2a2.7 2.7 0 0 1 2.7 2.7v7.4a2.8 2.8 0 0 1-2.8 2.8H4a2.8 2.8 0 0 1-2.8-2.8z" />
			<path d="M1.3 7.7h17.4v7.1a2.7 2.7 0 0 1-2.7 2.7H4a2.7 2.7 0 0 1-2.7-2.7z" fill="white" fillOpacity=".16" />
			<path d="m8.1 10-2 2 2 2m3.8-4 2 2-2 2" stroke="white" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.4" />
		</svg>
	);
}

type Props = {
	cwd: string;
	knownCwds: string[];
	missingWorkspaces: string[];
	getWorkspaceName?: (cwd: string) => string;
	setCwd: (path: string) => void;
	onOpenCreateWorkspace: () => void;
};

export function ProjectPicker({ cwd, knownCwds, missingWorkspaces, getWorkspaceName, setCwd, onOpenCreateWorkspace }: Props) {
	const { t } = useI18n();
	const { t: shell } = useShellKettuT();
	const id = useId();
	const [open, setOpen] = useState(false);
	const present = useExitTransition(open);
	const [query, setQuery] = useState("");
	const [position, setPosition] = useState<CSSProperties>({});
	const trigger = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const noFolder = isNoWorkspaceSentinel(cwd);
	const missing = useMemo(() => new Set(missingWorkspaces.map(canonicalDraftPath)), [missingWorkspaces]);
	const projects = useMemo(() => {
		const counts = new Map<string, number>();
		const entries = knownCwds.filter(path => !isNoWorkspaceSentinel(path)).map(path => {
			const parts = path.split(/[\\/]/).filter(Boolean);
			const name = getWorkspaceName?.(path) || parts.at(-1) || path;
			counts.set(name, (counts.get(name) ?? 0) + 1);
			return { path, name, parent: parts.at(-2), disabled: missing.has(canonicalDraftPath(path)) };
		});
		return entries.map(row => ({ ...row, hint: (counts.get(row.name) ?? 0) > 1 ? row.parent : undefined }));
	}, [knownCwds, getWorkspaceName, missing]);
	const current = projects.find(p => sameWorkspacePath(p.path, cwd));
	const label = noFolder ? shell.noProjectLabel : current?.name || (cwd && (getWorkspaceName?.(cwd) || cwd.split(/[\\/]/).filter(Boolean).at(-1))) || t.chooseProject;
	const normalized = query.trim().toLowerCase();
	const filtered = normalized ? projects.filter(p => (p.name + " " + p.path).toLowerCase().includes(normalized)) : projects;

	useLayoutEffect(() => {
		if (!open || !trigger.current) return;
		const anchor = trigger.current;
		const container = anchor.closest("[data-hero]");
		const measure = () => {
			const host = container?.getBoundingClientRect();
			const rect = anchor.getBoundingClientRect();
			const viewport = window.visualViewport;
			const x = viewport?.offsetLeft ?? 0;
			const y = viewport?.offsetTop ?? 0;
			const w = viewport?.width ?? window.innerWidth;
			const h = viewport?.height ?? window.innerHeight;
			const above = rect.top - Math.max(y, host?.top ?? 0) - 14;
			const below = Math.min(y + h, host?.bottom ?? Infinity) - rect.bottom - 14;
			const down = below >= Math.min(340, 148 + 37 * projects.length) || below >= above;
			const width = Math.min(320, Math.max(0, w - 20));
			setPosition({
				left: Math.max(x + 10, Math.min(rect.left, x + w - width - 10)),
				width, maxHeight: Math.max(0, Math.min(340, down ? below : above)),
				...(down ? { top: rect.bottom + 6, transformOrigin: "left top" }
					: { bottom: window.innerHeight - rect.top + 6, transformOrigin: "left bottom" }),
			});
		};
		measure();
		search.current?.focus({ preventScroll: true });
		const observer = new ResizeObserver(measure);
		observer.observe(anchor);
		if (container) observer.observe(container);
		const composer = anchor.closest("[data-hero-composer]");
		if (composer) observer.observe(composer);
		window.addEventListener("resize", measure);
		window.visualViewport?.addEventListener("resize", measure);
		window.visualViewport?.addEventListener("scroll", measure);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", measure);
			window.visualViewport?.removeEventListener("resize", measure);
			window.visualViewport?.removeEventListener("scroll", measure);
		};
	}, [open, projects.length]);

	useLayoutEffect(() => {
		const target = list.current;
		if (!target || !open) return;
		const selected = target.querySelector<HTMLButtonElement>('[aria-current="true"]');
		target.scrollTop = !normalized && selected ? Math.max(0, selected.offsetTop - (target.clientHeight - selected.offsetHeight) / 2) : 0;
	}, [open, normalized, position.maxHeight, cwd]);

	useEffect(() => {
		if (!open) return;
		const outside = (event: Event) => {
			const target = event.target as Node;
			if (!menu.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
		};
		const escape = (event: globalThis.KeyboardEvent) => {
			if (event.key !== "Escape" || event.isComposing) return;
			event.preventDefault();
			setOpen(false);
			trigger.current?.focus({ preventScroll: true });
		};
		document.addEventListener("mousedown", outside);
		document.addEventListener("focusin", outside);
		document.addEventListener("keydown", escape);
		return () => {
			document.removeEventListener("mousedown", outside);
			document.removeEventListener("focusin", outside);
			document.removeEventListener("keydown", escape);
		};
	}, [open]);

	const select = (path: string) => {
		setCwd(path);
		setOpen(false);
		trigger.current?.focus({ preventScroll: true });
	};
	const browse = () => {
		setOpen(false);
		onOpenCreateWorkspace();
	};
	const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.nativeEvent.isComposing) return;
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
			event.preventDefault();
			browse();
			return;
		}
		if (event.key === "Enter" && event.target === search.current) {
			event.preventDefault();
			const first = filtered.find(p => !p.disabled);
			if (first) select(first.path);
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		event.preventDefault();
		const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button:enabled"));
		const index = options.indexOf(document.activeElement as HTMLElement);
		options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
	};

	return (
		<>
			<button type="button" ref={trigger} className="hero-chip" data-testid="composer-project-picker"
				data-open={open} aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
				data-workspace-missing={current?.disabled || undefined}
				title={current?.disabled ? cwd + " · " + t.workspaceMissing : cwd && !noFolder ? cwd : label}
				onClick={() => { setQuery(""); setOpen(v => !v); }}>
				{noFolder ? <IconFolderDashed16 size={17} aria-hidden /> : <ProjectIcon />}
				<span className="truncate">{label}</span>
			</button>
			{present && createPortal(
				<div id={id} role="dialog" aria-label={t.chooseProject} ref={menu} data-testid="workspace-menu"
					data-open={open} inert={!open || undefined} aria-hidden={!open || undefined}
					className={styles.menu + " pw-popup-motion z-[75]"} style={position} onKeyDown={navigate}>
					<label className={styles.search}>
						<IconSearchOutline16 size={16} />
						<input ref={search} value={query} onChange={e => setQuery(e.target.value)} placeholder={t.searchWorkspaces} aria-label={t.searchWorkspaces} />
					</label>
					<div className={styles.group}>
						<button type="button" data-testid="workspace-none-option" aria-current={noFolder || undefined} onClick={() => select(NO_WORKSPACE_CWD)}>
							<IconFolderDashed16 size={18} aria-hidden /><span>{shell.noProjectLabel}</span>
							{noFolder && <IconCheckOutline14 size={15} />}
						</button>
					</div>
					<div ref={list} data-testid="workspace-menu-list" className={styles.list + " relative min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain"}>
						{!normalized && filtered.length > 0 && <div className={styles.label}>{t.recentProjects}</div>}
						{normalized && !filtered.length && <div className={styles.label}>{t.projectNotFound}</div>}
						{filtered.map(row => (
							<button type="button" key={row.path} disabled={row.disabled} title={row.disabled ? row.path + " · " + t.workspaceMissing : row.path}
								data-workspace-missing={row.disabled || undefined} aria-current={row === current || undefined} onClick={() => select(row.path)}>
								<ProjectIcon />
								<span>{row.name}{row.hint && <small>{row.hint}</small>}</span>
								{row === current && <IconCheckOutline14 size={15} />}
							</button>
						))}
					</div>
					<div className={styles.group}>
						<button type="button" onClick={browse}>
							<IconFolderOpenOutline16 size={18} aria-hidden />
							<span>{t.openExistingProject}</span>
							<kbd aria-hidden>Ctrl+O</kbd>
						</button>
					</div>
				</div>, document.body,
			)}
		</>
	);
}
