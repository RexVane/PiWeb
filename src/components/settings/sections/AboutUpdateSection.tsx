"use client";

/** 更新与关于：PiWeb / Pi Engine 版本与更新控件、Node 版本、仓库链接与真实配置目录（可一键复制）。 */
import { useEffect, useRef, useState } from "react";
import { IconCheckOutline14, IconCopyOutline16, IconExternalLink12 } from "@/components/icons";
import { CopyCommand } from "@/components/update/CopyCommand";
import { checkUpdate, loadUpdates, runUpdate, useUpdates, type UpdateTarget } from "@/components/update/update-store";
import type { PiSettingsState } from "@/hooks/usePiSettingsState";
import { clientFetch } from "@/lib/client-fetch";
import { copyText } from "@/lib/clipboard";
import { useModuleT } from "@/lib/module-i18n";
import { Row } from "../SharedControls";
import { SETTINGS_V2_DICTS } from "./i18n-settings-v2";

const REPO_URL = "https://github.com/RexVane/PiWeb";
const DEFAULT_AGENT_DIR = "~/.pi/agent";
const COPY_FEEDBACK_MS = 1600;

/** RuntimeVersions 增加服务端真实配置目录；/api/version 已返回，共享状态可能尚未透传。 */
type AboutVersions = NonNullable<PiSettingsState["versions"]> & { agentDir?: string };

/** 版本号文本链接：等宽字体，悬停变主题色（新窗口打开对应仓库） */
function VersionLink({ href, value }: { href: string; value?: string }) {
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer"
			style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-secondary)", textDecoration: "none" }}
			onMouseEnter={(event) => (event.currentTarget.style.color = "var(--dsw-accent)")}
			onMouseLeave={(event) => (event.currentTarget.style.color = "var(--dsw-label-secondary)")}
		>
			{value ?? "—"}
		</a>
	);
}

function VersionValue({ value }: { value?: string }) {
	return (
		<span style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-secondary)" }}>
			{value ?? "—"}
		</span>
	);
}

/** 检查更新 / 更新控件：npm 安装的 piweb 走 npm install -g @rexvane/piweb@latest（服务端固定参数），
 *  Git 检出仍走 git pull + 本地构建；pi 走 npm install @latest（npm 安装只换依赖、不重建）。
 *  状态和右下角提示条共用（update-store）：启动检查的结果一到，这里直接显示「更新到 vX」或「已是最新」。 */
function UpdateControl({ target }: { target: UpdateTarget }) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const { phase, latest, command, error, busy: sessionBusy } = useUpdates().targets[target];
	const busy = phase === "checking" || phase === "updating" || phase === "restarting";

	useEffect(() => {
		void loadUpdates();
	}, []);

	if (phase === "idle" || phase === "latest" || phase === "error") {
		const label = phase === "latest" ? t.upToDate : phase === "error" ? (sessionBusy ? t.updateBusy : t.updateFailed) : t.checkUpdate;
		const color = phase === "latest" ? "var(--dsw-label-tertiary)" : phase === "error" ? "var(--dsw-danger)" : "var(--dsw-label-primary)";
		return (
			<button
				type="button"
				className="btn-outline"
				style={{ height: "max(26px, calc(26px + var(--dsh-content-font-delta)))", padding: "0 10px", fontSize: "var(--dsh-ui-font-xs)", color }}
				title={error || undefined}
				disabled={busy}
				onClick={() => void checkUpdate(target)}
			>
				{label}
			</button>
		);
	}
	if (phase === "available") {
		// Windows 无法替换运行中的安装目录（npm 会 EBUSY），此时给命令而不是按钮。
		if (command) {
			return (
				<span className="flex flex-col items-end gap-0.5" style={{ maxWidth: 300 }}>
					<CopyCommand command={command} />
					<span style={{ fontSize: "var(--dsh-ui-font-2xs)", color: "var(--dsw-label-tertiary)", textAlign: "right" }}>{t.updateManualHint}</span>
				</span>
			);
		}
		return (
			<button type="button" className="btn-primary-white" style={{ height: 26, padding: "0 12px", fontSize: 12 }} onClick={() => void runUpdate(target)}>
				{t.updateTo.replace("{v}", latest)}
			</button>
		);
	}
	if (phase === "updated") {
		return (
			<span className="flex flex-col items-end gap-0.5" style={{ maxWidth: 280, textAlign: "right" }}>
				<span style={{ fontSize: 12, color: "var(--dsw-success)" }}>{t.updatedTo.replace("{v}", latest)}</span>
				<span style={{ fontSize: 11, color: "var(--dsw-label-tertiary)" }}>{t.updateRestartHint}</span>
			</span>
		);
	}
	return (
		<span className="flex items-center gap-1.5" style={{ fontSize: 12, color: "var(--dsw-label-tertiary)" }}>
			<span className="h-3 w-3 flex-none animate-spin rounded-full border-2 border-current border-t-transparent" />
			{phase === "restarting" ? t.restartingNow : phase === "updating" ? t.updatingNow : t.checkingUpdate}
		</span>
	);
}

export function AboutUpdateSection({ pi }: { pi: PiSettingsState }) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const versions = pi.versions as AboutVersions | null;
	const providedAgentDir = typeof versions?.agentDir === "string" && versions.agentDir.trim() ? versions.agentDir.trim() : "";
	const [fetchedAgentDir, setFetchedAgentDir] = useState("");
	const [copied, setCopied] = useState(false);
	const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	// 共享的 pi.versions 若尚未透传 agentDir，向 /api/version 补取一次真实配置目录。
	useEffect(() => {
		if (providedAgentDir || !versions) return;
		let cancelled = false;
		void clientFetch("/api/version?scope=about")
			.then((response) => response.json().catch(() => null))
			.then((json) => {
				if (cancelled || !json?.success) return;
				const dir = json.data?.agentDir;
				if (typeof dir === "string" && dir.trim()) setFetchedAgentDir(dir.trim());
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, [providedAgentDir, versions]);

	useEffect(() => () => {
		if (copyTimer.current) clearTimeout(copyTimer.current);
	}, []);

	const agentDir = providedAgentDir || fetchedAgentDir || DEFAULT_AGENT_DIR;

	const handleCopy = () => {
		void copyText(agentDir).then((ok) => {
			if (!ok) return;
			setCopied(true);
			if (copyTimer.current) clearTimeout(copyTimer.current);
			copyTimer.current = setTimeout(() => {
				setCopied(false);
				copyTimer.current = null;
			}, COPY_FEEDBACK_MS);
		});
	};

	return (
		<div className="flex flex-col gap-5" data-testid="settings-section-about">
			<Row title={t.versionPiweb}>
				<div className="flex items-center gap-2.5">
					<VersionLink href={REPO_URL} value={versions?.piWeb} />
					<UpdateControl target="piweb" />
				</div>
			</Row>
			<Row title={t.s2VersionPiEngine}>
				<div className="flex items-center gap-2.5">
					<VersionValue value={versions?.piEngine} />
					<UpdateControl target="pi" />
				</div>
			</Row>
			<Row title={t.s2VersionNode}>
				<VersionValue value={versions?.node} />
			</Row>
			<Row title={t.s2AboutRepo} desc={t.s2AboutRepoDesc}>
				<a
					href={REPO_URL}
					target="_blank"
					rel="noreferrer"
					className="inline-flex items-center gap-1.5"
					style={{ fontFamily: "var(--font-mono)", fontSize: "var(--dsh-ui-font-sm)", color: "var(--dsw-label-secondary)", textDecoration: "none" }}
					onMouseEnter={(event) => (event.currentTarget.style.color = "var(--dsw-accent)")}
					onMouseLeave={(event) => (event.currentTarget.style.color = "var(--dsw-label-secondary)")}
				>
					<span>RexVane/PiWeb</span>
					<IconExternalLink12 size={12} />
				</a>
			</Row>
			<Row title={t.s2AboutConfigPath} desc={t.s2AboutConfigPathDesc}>
				<span className="flex min-w-0 items-center gap-1.5" style={{ maxWidth: "min(48vw, 320px)" }}>
					<code
						data-testid="about-agent-dir"
						title={agentDir}
						style={{
							fontFamily: "var(--font-mono)",
							fontSize: "var(--dsh-ui-font-sm)",
							color: "var(--dsw-label-secondary)",
							background: "var(--dsw-hover)",
							padding: "4px 8px",
							borderRadius: 8,
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						}}
					>
						{agentDir}
					</code>
					<button
						type="button"
						data-testid="about-agent-dir-copy"
						className="icon-btn flex-none"
						aria-label={copied ? t.s2AboutCopied : t.s2AboutCopyPath}
						title={copied ? t.s2AboutCopied : t.s2AboutCopyPath}
						style={{
							width: 24,
							height: 24,
							borderRadius: 8,
							border: "0.5px solid var(--dsw-border-l3)",
							color: copied ? "var(--dsw-success)" : undefined,
						}}
						onClick={handleCopy}
					>
						{copied ? <IconCheckOutline14 size={13} /> : <IconCopyOutline16 size={13} />}
					</button>
				</span>
			</Row>
		</div>
	);
}
