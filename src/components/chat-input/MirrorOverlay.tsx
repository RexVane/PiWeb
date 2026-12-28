"use client";

/**
 * 镜像高亮层：与 <textarea> 绝对同坐标、同字体/行高/换行规则的 aria-hidden 渲染层。
 * textarea 文字透明、光标可见；本层把链接、GitHub 引用、@文件、技能与命令渲染成 Kettu 小胶囊。
 * 胶囊 pointer-events: auto 并阻止 mousedown 抢焦点。
 *
 * 光标所在逻辑行及之前的 token 由父组件放进 expandedFrom：本层把它们渲染成「原文等宽高亮」
 * （.pw-inline-token，无 padding/margin/字号变化），保证折行、光标与选区坐标和 textarea 完全一致；
 * 只有更靠后逻辑行的 token 才折叠成胶囊。未聚焦时全部折叠成胶囊。
 */
import type { CSSProperties, Ref } from "react";
import { IconFolderClose16, IconImageOutline16, IconTerminalOutline14 } from "@/components/icons";
import {
	IconGitHubMark16,
	IconGlobe16,
	IconIssueGit16,
	IconPRGit16,
	IconSparkles16,
} from "@/components/icons-kettu";
import { fileIconSrc } from "@/lib/file-icons";
import {
	shortenUrlPath,
	type ComposerToken,
	type GitHubRefToken,
	type LinkToken,
	type MentionToken,
} from "@/lib/composer-chips";

const PULL_COLOR = "#a06bff";
const ISSUE_COLOR = "#2ea043";

export interface MirrorOverlayProps {
	text: string;
	tokens: readonly ComposerToken[];
	/** 需要按原文等宽高亮渲染（不作为折叠胶囊）的 token.from 集合 */
	expandedFrom: ReadonlySet<number>;
	highlightRange: { from: number; to: number } | null;
	fontStyle: CSSProperties;
	mirrorRef?: Ref<HTMLDivElement>;
	onChipClick: (token: ComposerToken, anchor: HTMLElement) => void;
	onCommandRemove: (token: ComposerToken) => void;
}

/** 同名提及（≥2）时取最短不冲突的尾段路径（如 components/Btn.tsx） */
function disambiguatedMention(path: string, allPaths: readonly string[]): { dirPart: string; namePart: string; trailingSlash: boolean } {
	const trailingSlash = path.endsWith("/");
	const segments = path.replace(/\/+$/, "").split("/").filter(Boolean);
	const name = segments[segments.length - 1] ?? path;
	const others = allPaths.filter((p) => p !== path).map((p) => p.replace(/\/+$/, "").split("/").filter(Boolean));
	for (let k = 2; k <= segments.length; k += 1) {
		const tail = segments.slice(-k);
		const clash = others.some((o) => o.length >= k && tail.every((seg, i) => o[o.length - k + i] === seg));
		if (!clash) return { dirPart: `${segments.slice(-k, -1).join("/")}/`, namePart: name, trailingSlash };
	}
	if (segments.length >= 2) return { dirPart: `${segments.slice(0, -1).join("/")}/`, namePart: name, trailingSlash };
	return { dirPart: "", namePart: name, trailingSlash };
}

function LinkChipBody({ token }: { token: LinkToken }) {
	const gh = token.github;
	if (gh?.refType && gh.number !== undefined) {
		const pull = gh.refType === "pull";
		return (
			<>
				{pull ? (
					<IconPRGit16 size={13} style={{ color: PULL_COLOR }} aria-hidden="true" />
				) : (
					<IconIssueGit16 size={13} style={{ color: ISSUE_COLOR }} aria-hidden="true" />
				)}
				<span className="pw-chip-label">
					<span className="pw-chip-strong">{gh.owner}/{gh.repo}</span>
					<span className="pw-chip-refnum">#{gh.number}</span>
				</span>
			</>
		);
	}
	if (token.isGitHub) {
		const base = gh ? `/${gh.owner}/${gh.repo}` : "";
		const rest = gh && base && token.path.startsWith(base) ? token.path.slice(base.length) : "";
		return (
			<>
				<IconGitHubMark16 size={13} aria-hidden="true" />
				<span className="pw-chip-label">
					<span className="pw-chip-strong">github.com</span>
					{base ? <span className="pw-chip-sub">{base}</span> : null}
					{rest ? <span className="pw-chip-sub">{shortenUrlPath(rest, 20)}</span> : null}
				</span>
			</>
		);
	}
	if (token.isLocal) {
		const pathPart = token.path === "/" ? "" : token.path;
		return (
			<>
				<IconTerminalOutline14 size={13} aria-hidden="true" />
				<span className="pw-chip-label">
					<span className="pw-chip-strong">{token.host}</span>
					{pathPart ? <span className="pw-chip-sub">{shortenUrlPath(pathPart, 20)}</span> : null}
				</span>
			</>
		);
	}
	const pathPart = token.path === "/" ? "" : token.path;
	const shortPath = pathPart ? shortenUrlPath(pathPart, Math.max(8, 44 - token.host.length)) : "";
	return (
		<>
			<IconGlobe16 size={13} aria-hidden="true" />
			<span className="pw-chip-label">
				<span className="pw-chip-strong">{token.host}</span>
				{shortPath ? <span className="pw-chip-sub">{shortPath}</span> : null}
			</span>
		</>
	);
}

function RefChipBody({ token }: { token: GitHubRefToken }) {
	return (
		<>
			<IconIssueGit16 size={13} style={{ color: ISSUE_COLOR }} aria-hidden="true" />
			<span className="pw-chip-label">
				{token.owner && token.repo ? (
					<>
						<span className="pw-chip-strong">{token.owner}/{token.repo}</span>
						<span className="pw-chip-sub">#</span>
						<span className="pw-chip-strong">{token.number}</span>
					</>
				) : (
					<>
						<span className="pw-chip-refnum">#</span>
						<span className="pw-chip-strong">{token.number}</span>
					</>
				)}
			</span>
		</>
	);
}

function MentionChipBody({ token, allPaths }: { token: MentionToken; allPaths: readonly string[] }) {
	const basename = (p: string) => p.replace(/\/+$/, "").split("/").pop()?.toLowerCase() ?? "";
	const duplicate = allPaths.some((p) => p !== token.path && basename(p) === token.name.toLowerCase());
	const parts = duplicate
		? disambiguatedMention(token.path, allPaths)
		: { dirPart: "", namePart: token.name, trailingSlash: token.dir };
	return (
		<>
			{token.dir ? (
				<IconFolderClose16 size={13} style={{ flex: "none", color: "var(--dsw-warn)" }} aria-hidden="true" />
			) : token.kind === "mention-image" ? (
				<IconImageOutline16 size={13} style={{ flex: "none", color: "var(--dsw-label-secondary)" }} aria-hidden="true" />
			) : (
				/* eslint-disable-next-line @next/next/no-img-element -- 静态文件类型图标（同 FileViewer / ChatWindow） */
				<img src={fileIconSrc(token.name)} alt="" aria-hidden="true" draggable={false} />
			)}
			<span className="pw-chip-label">
				{parts.dirPart ? <span className="pw-chip-sub">{parts.dirPart}</span> : null}
				<span className="pw-chip-strong">
					{parts.namePart}
					{parts.trailingSlash ? "/" : ""}
				</span>
				{token.lineRange ? <span className="pw-chip-line">:{token.lineRange}</span> : null}
			</span>
		</>
	);
}

export function MirrorOverlay({
	text,
	tokens,
	expandedFrom,
	highlightRange,
	fontStyle,
	mirrorRef,
	onChipClick,
	onCommandRemove,
}: MirrorOverlayProps) {
	const mentionPaths = tokens.filter((t): t is MentionToken => t.kind.startsWith("mention-")).map((t) => t.path);
	const nodes: React.ReactNode[] = [];
	let cursor = 0;

	const chipProps = (token: ComposerToken, extraClass: string, title: string) => ({
		className: `pw-inline-chip ${extraClass}${highlightRange && highlightRange.from === token.from && highlightRange.to === token.to ? " pw-inline-chip-highlight" : ""}`,
		"data-chip-kind": token.kind,
		"data-chip-from": token.from,
		"data-chip-to": token.to,
		title,
		onMouseDown: (event: React.MouseEvent) => {
			event.preventDefault();
		},
		onClick: (event: React.MouseEvent<HTMLSpanElement>) => {
			event.preventDefault();
			event.stopPropagation();
			onChipClick(token, event.currentTarget);
		},
	});

	for (const token of tokens) {
		if (cursor < token.from) nodes.push(text.slice(cursor, token.from));
		if (expandedFrom.has(token.from)) {
			const highlighted = highlightRange !== null && highlightRange.from === token.from && highlightRange.to === token.to;
			nodes.push(
				<span
					key={`${token.kind}:${token.from}:text`}
					className={`pw-inline-token pw-inline-token-${token.kind}${highlighted ? " pw-inline-token-highlight" : ""}`}
					data-token-kind={token.kind}
					data-token-from={token.from}
					data-token-to={token.to}
				>
					{text.slice(token.from, token.to)}
				</span>,
			);
		} else if (token.kind === "link") {
			nodes.push(
				<span key={`${token.kind}:${token.from}`} {...chipProps(token, token.isGitHub ? "pw-inline-chip-ref" : token.isLocal ? "pw-inline-chip-local" : "pw-inline-chip-link", token.url)}>
					<LinkChipBody token={token} />
				</span>,
			);
		} else if (token.kind === "gh-ref") {
			nodes.push(
				<span key={`${token.kind}:${token.from}`} {...chipProps(token, "pw-inline-chip-ref", token.text)}>
					<RefChipBody token={token} />
				</span>,
			);
		} else if (token.kind === "mention-file" || token.kind === "mention-folder" || token.kind === "mention-image") {
			nodes.push(
				<span key={`${token.kind}:${token.from}`} {...chipProps(token, "pw-inline-chip-mention", token.lineRange ? `${token.path}:${token.lineRange}` : token.path)}>
					<MentionChipBody token={token} allPaths={mentionPaths} />
				</span>,
			);
		} else if (token.kind === "skill") {
			nodes.push(
				<span key={`${token.kind}:${token.from}`} {...chipProps(token, "pw-inline-chip-skill", token.text)}>
					<IconSparkles16 size={13} style={{ color: "var(--dsw-accent)" }} aria-hidden="true" />
					<span className="pw-chip-label">
						<span className="pw-chip-slash">/</span>
						<span className="pw-chip-strong">{token.text.slice(1)}</span>
					</span>
				</span>,
			);
		} else {
			nodes.push(
				<span key={`${token.kind}:${token.from}`} {...chipProps(token, "pw-inline-chip-command", token.text)}>
					<IconTerminalOutline14 size={13} aria-hidden="true" />
					<span className="pw-chip-label">
						<span className="pw-chip-slash">/</span>
						<span className="pw-chip-strong">{token.text.slice(1)}</span>
					</span>
					<span
						className="pw-chip-x"
						onMouseDown={(event) => {
							event.preventDefault();
							event.stopPropagation();
						}}
						onClick={(event) => {
							event.preventDefault();
							event.stopPropagation();
							onCommandRemove(token);
						}}
					>
						✕
					</span>
				</span>,
			);
		}
		cursor = token.to;
	}
	if (cursor < text.length) nodes.push(text.slice(cursor));

	return (
		<div ref={mirrorRef} aria-hidden="true" data-testid="composer-mirror" className="pw-composer-mirror" style={fontStyle}>
			{nodes}
			<span>{"\u200b"}</span>
		</div>
	);
}
