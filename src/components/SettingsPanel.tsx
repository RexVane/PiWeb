"use client";

/**
 * 设置弹窗 v2（账号无关）：宽居中模态、左侧 224px 分组导航（4 组 / 11 节）、右侧分区内容。
 * 无顶部搜索、无账号登录；≤768px 手机端下钻：先显示分组列表，点进详情带「‹ 设置」返回。
 * pi 设置状态只在面板挂载一次（usePiSettingsState），切换分区零重复请求。
 */
import dynamic from "next/dynamic";
import { memo, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import {
	IconAlertCircle14,
	IconArchiveOutline20,
	IconChevronLeft14,
	IconCloseOutline14,
	IconCmdPrompt14,
	IconGlobeOutline14,
	IconInfoOutline16,
	IconModelOutline16,
	IconPersonalizationOutline16,
	IconSettingsOutline16,
	IconShieldOutline16,
	IconSparkOutline14,
	IconTerminalOutline16,
} from "@/components/icons";
import { useDialog } from "@/hooks/useDialog";
import { usePiSettingsState, type PiSettingsState } from "@/hooks/usePiSettingsState";
import { clientFetch as fetch } from "@/lib/client-fetch";
import type { MarketplaceTabId, SettingsSectionId } from "@/lib/contracts/marketplace-settings";
import { useModuleT } from "@/lib/module-i18n";
import { AboutUpdateSection } from "./settings/sections/AboutUpdateSection";
import { AppearanceSection } from "./settings/sections/AppearanceSection";
import { ChatBehaviorSection } from "./settings/sections/ChatBehaviorSection";
import { DevToolsSection } from "./settings/sections/DevToolsSection";
import { GeneralBasicSection } from "./settings/sections/GeneralBasicSection";
import { NetworkProxySection } from "./settings/sections/NetworkProxySection";
import { NotificationsSection } from "./settings/sections/NotificationsSection";
import { ShortcutsSection } from "./settings/sections/ShortcutsSection";
import { SETTINGS_V2_DICTS } from "./settings/sections/i18n-settings-v2";
import { Row } from "./settings/SharedControls";
import styles from "./SettingsPanel.module.css";

const MOBILE_QUERY = "(max-width: 768px)";

function subscribeMobileViewport(listener: () => void): () => void {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
	const query = window.matchMedia(MOBILE_QUERY);
	query.addEventListener?.("change", listener);
	return () => query.removeEventListener?.("change", listener);
}

function getMobileViewport(): boolean {
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(MOBILE_QUERY).matches;
}

function SettingsSectionLoading() {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	return (
		<div className="flex min-h-[160px] items-center justify-center p-6" role="status" aria-label={t.panelLoading}>
			<span
				className="piweb-spin"
				style={{ width: 16, height: 16, borderRadius: "50%", border: "2px solid var(--dsw-border-l3)", borderTopColor: "var(--dsw-accent)", display: "inline-block" }}
			/>
		</div>
	);
}

const ModelsSection = dynamic(() => import("./settings/ModelsSection").then((m) => m.ModelsSection), { ssr: false, loading: SettingsSectionLoading });
const RemoteSection = dynamic(() => import("@/components/RemoteSection").then((m) => m.RemoteSection), { ssr: false, loading: SettingsSectionLoading });
const ArchiveSection = dynamic(() => import("./settings/ArchiveSection").then((m) => m.ArchiveSection), { ssr: false, loading: SettingsSectionLoading });

export { SelectOption } from "./settings/SharedControls";

export type SettingsSection = SettingsSectionId;

interface NavItem {
	id: SettingsSectionId;
	label: string;
	icon: React.ReactNode;
}

interface NavGroup {
	id: string;
	label: string;
	items: NavItem[];
}

/** 非本地访问时保留的退出登录行（访问认证开启且无本机免登录）。 */
function RemoteLogoutRow({ pi }: { pi: PiSettingsState }) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const [logoutError, setLogoutError] = useState("");
	if (!pi.webAuth?.enabled || pi.webAuth.localBypass) return null;
	return (
		<div className="mt-5">
			<Row title={t.webAuth} desc={t.webAuthTokenOn}>
				<button
					type="button"
					className="btn-outline"
					style={{ height: "max(30px, calc(30px + var(--dsh-content-font-delta)))", padding: "0 14px", fontSize: "var(--dsh-ui-font-125)" }}
					onClick={async () => {
						setLogoutError("");
						try {
							const response = await fetch("/api/web-auth", { method: "DELETE" });
							const result = await response.json();
							if (!response.ok || !result?.success) throw new Error(result?.error || t.remoteFailed);
							window.location.href = "/login";
						} catch (failure) {
							setLogoutError(failure instanceof Error ? failure.message : t.remoteFailed);
						}
					}}
				>
					{t.logout}
				</button>
			</Row>
			{logoutError ? <p role="alert" style={{ color: "var(--dsw-danger)", marginTop: 8 }}>{logoutError}</p> : null}
		</div>
	);
}

export const SettingsPanel = memo(function SettingsPanel({
	open,
	onClose,
	onModelsChanged,
	initialSection,
	activeProviderId,
	onOpenSession,
	onOpenMarketplaceTab,
}: {
	open: boolean;
	onClose: () => void;
	onModelsChanged?: () => void | Promise<void>;
	/** 从别处直达某一节（如模型菜单的「管理模型」）；每次打开时应用。 */
	initialSection?: SettingsSection;
	/** 当前会话或首页正在使用的提供方 ID，用于高亮订阅看板里的「当前使用」徽标。 */
	activeProviderId?: string;
	/** 从归档管理直接点开历史会话查看。 */
	onOpenSession?: (path: string) => void;
	/** 关闭设置并直达市场对应页签（如「记忆」）。 */
	onOpenMarketplaceTab?: (tab: MarketplaceTabId) => void;
}) {
	const { t } = useModuleT(SETTINGS_V2_DICTS);
	const [section, setSection] = useState<SettingsSection>(initialSection ?? "general");
	const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
	const isMobile = useSyncExternalStore(subscribeMobileViewport, getMobileViewport, () => false);
	const pi = usePiSettingsState({ enabled: open });

	useEffect(() => {
		if (!open) {
			setMobileDetailOpen(false);
			return;
		}
		if (initialSection) {
			setSection(initialSection);
			setMobileDetailOpen(true);
		}
	}, [open, initialSection]);

	const [catalogError, setCatalogError] = useState<string | null>(null);
	const modelChangeGeneration = useRef(0);
	const modelsChanged = useCallback(async () => {
		const generation = ++modelChangeGeneration.current;
		setCatalogError(null);
		try {
			await onModelsChanged?.();
		} catch (error) {
			if (modelChangeGeneration.current === generation) {
				setCatalogError(error instanceof Error ? error.message : String(error));
			}
		}
	}, [onModelsChanged]);

	const dialogRef = useRef<HTMLDivElement>(null);
	const titleId = useId();
	useDialog({ open, onClose, ref: dialogRef });

	const selectSection = useCallback((id: SettingsSectionId) => {
		setSection(id);
		setMobileDetailOpen(true);
	}, []);

	if (!open) return null;

	const groups: NavGroup[] = [
		{
			id: "app",
			label: t.s2GroupApp,
			items: [
				{ id: "general", label: t.setGeneral, icon: <IconSettingsOutline16 size={15} /> },
				{ id: "appearance", label: t.appearance, icon: <IconPersonalizationOutline16 size={15} /> },
				{ id: "chat", label: t.s2NavChat, icon: <IconSparkOutline14 size={15} /> },
				{ id: "notifications", label: t.s2NavNotifications, icon: <IconAlertCircle14 size={15} /> },
				{ id: "shortcuts", label: t.s2NavShortcuts, icon: <IconCmdPrompt14 size={15} /> },
			],
		},
		{
			id: "models-env",
			label: t.s2GroupModelsEnv,
			items: [
				{ id: "models", label: t.setModels, icon: <IconModelOutline16 size={15} /> },
				{ id: "proxy", label: t.s2NavProxy, icon: <IconGlobeOutline14 size={15} /> },
				{ id: "dev", label: t.s2NavDev, icon: <IconTerminalOutline16 size={15} /> },
			],
		},
		{
			id: "data-remote",
			label: t.s2GroupDataRemote,
			items: [
				{ id: "archive", label: t.s2NavArchive, icon: <IconArchiveOutline20 size={15} /> },
				{ id: "remote", label: t.setRemote, icon: <IconShieldOutline16 size={15} /> },
			],
		},
		{
			id: "system",
			label: t.s2GroupSystem,
			items: [{ id: "about", label: t.s2NavAbout, icon: <IconInfoOutline16 size={15} /> }],
		},
	];

	const activeLabel = groups.flatMap((group) => group.items).find((item) => item.id === section)?.label ?? t.settings;
	const showNav = !isMobile || !mobileDetailOpen;
	const showDetail = !isMobile || mobileDetailOpen;
	const statusMessage = pi.error === "load"
		? t.settingsLoadFailed
		: pi.error === "save"
			? `${t.settingsSaveFailed}${pi.saveErrorDetail ? ` (${pi.saveErrorDetail})` : ""}`
			: pi.loading
				? t.settingsLoading
				: "";

	return (
		<div
			className="modal-mask fixed inset-0 z-[100] flex items-center justify-center"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				className={`settings-dialog glass-modal ${styles.dialog}`}
				style={{ borderRadius: "var(--pw-radius-modal)", boxShadow: "var(--pw-shadow-modal)" }}
			>
				<span id={titleId} className={styles.srOnly}>
					{t.settings}
				</span>

				{showNav && (
					<nav className={styles.nav} aria-label={t.settings} data-testid="settings-nav">
						<div className="flex items-center justify-between gap-2">
							<div className={styles.navTitle}>{t.settings}</div>
							{isMobile && (
								<button type="button" className="icon-btn" aria-label={t.close} onClick={onClose}>
									<IconCloseOutline14 size={15} />
								</button>
							)}
						</div>
						<div className={styles.navScroll}>
							{groups.map((group) => (
								<div key={group.id} className={styles.navGroup} role="group" aria-label={group.label}>
									<div className={styles.navGroupLabel}>{group.label}</div>
									{group.items.map((item) => {
										const active = section === item.id;
										return (
											<button
												key={item.id}
												type="button"
												data-testid={`settings-nav-${item.id}`}
												data-active={active ? "true" : undefined}
												aria-current={active ? "page" : undefined}
												className={`${styles.navItem} ${active ? styles.navItemActive : ""}`}
												onClick={() => selectSection(item.id)}
											>
												<span className={styles.navIcon} aria-hidden="true">
													{item.icon}
												</span>
												<span className={styles.navLabel}>{item.label}</span>
											</button>
										);
									})}
								</div>
							))}
						</div>
					</nav>
				)}

				{showDetail && (
					<div className={styles.content} data-testid={`settings-panel-${section}`}>
						<div className={styles.header}>
							{isMobile && (
								<button
									type="button"
									data-testid="settings-mobile-back"
									className={styles.backBtn}
									onClick={() => setMobileDetailOpen(false)}
								>
									<IconChevronLeft14 size={14} aria-hidden="true" />
									<span>{t.s2MobileBack}</span>
								</button>
							)}
							<div className={styles.headerTitle}>{activeLabel}</div>
							<button type="button" className="icon-btn" aria-label={t.close} onClick={onClose}>
								<IconCloseOutline14 size={15} />
							</button>
						</div>

						<div className={styles.scroll}>
							{(pi.loading || pi.error) && (
								<div role={pi.error ? "alert" : "status"} className={`${styles.banner} ${pi.error ? styles.bannerDanger : ""}`}>
									<span className={styles.bannerText}>{statusMessage}</span>
									{pi.error === "load" && (
										<button type="button" className="pw-chip" onClick={() => void pi.reload()}>
											{t.settingsRetry}
										</button>
									)}
								</div>
							)}
							{pi.warning && (
								<p role="status" className={styles.warning}>
									{pi.warning}
								</p>
							)}
							{catalogError && (
								<p role="alert" className={`${styles.banner} ${styles.bannerDanger}`}>
									{t.s2ModelsCatalogRefreshFailed}
									{catalogError}
								</p>
							)}

							{section === "general" && <GeneralBasicSection pi={pi} />}
							{section === "appearance" && <AppearanceSection />}
							{section === "chat" && <ChatBehaviorSection pi={pi} onOpenMarketplaceTab={onOpenMarketplaceTab} />}
							{section === "notifications" && <NotificationsSection />}
							{section === "shortcuts" && <ShortcutsSection />}
							{section === "models" && <ModelsSection onChanged={modelsChanged} activeProviderId={activeProviderId} />}
							{section === "proxy" && <NetworkProxySection pi={pi} />}
							{section === "dev" && <DevToolsSection />}
							{section === "archive" && <ArchiveSection onOpenSession={onOpenSession} />}
							{section === "remote" && (
								<>
									<RemoteSection />
									<RemoteLogoutRow pi={pi} />
								</>
							)}
							{section === "about" && <AboutUpdateSection pi={pi} />}
						</div>
					</div>
				)}
			</div>
		</div>
	);
});
