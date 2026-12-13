"use client";

/**
 * 设置弹窗（对齐 dsh SettingsRoot）：居中模态、左导航 + 右侧行式内容。
 * 四节：General / Models / 远程连接 / 归档管理。
 */
import dynamic from "next/dynamic";
import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { IconArchiveOutline20, IconCloseOutline14, IconModelOutline16, IconSettingsOutline16, IconShieldOutline16 } from "@/components/icons";
import { useI18n } from "@/i18n";
import { useDialog } from "@/hooks/useDialog";
import { GeneralSection } from "./settings/GeneralSection";

function SettingsSectionLoading() {
	const { t } = useI18n();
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

type Section = "general" | "models" | "remote" | "archive";
export type SettingsSection = Section;

export const SettingsPanel = memo(function SettingsPanel({
	open,
	onClose,
	onModelsChanged,
	initialSection,
	activeProviderId,
	onOpenSession,
}: {
	open: boolean;
	onClose: () => void;
	onModelsChanged?: () => void | Promise<void>;
	/** 从别处直达某一节（如模型菜单的「管理模型」）；每次打开时应用。 */
	initialSection?: Section;
	/** 当前会话或首页正在使用的提供方 ID，用于高亮订阅看板里的「当前使用」徽标。 */
	activeProviderId?: string;
	/** 从归档管理直接点开历史会话查看。 */
	onOpenSession?: (path: string) => void;
}) {
	const { t, lang, setLang } = useI18n();
	const [section, setSection] = useState<Section>(initialSection ?? "general");
	useEffect(() => {
		if (open && initialSection) setSection(initialSection);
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

	if (!open) return null;

	const navItems: { id: Section; label: string; icon: React.ReactNode }[] = [
		{ id: "general", label: t.setGeneral, icon: <IconSettingsOutline16 size={15} /> },
		{ id: "models", label: t.setModels, icon: <IconModelOutline16 size={15} /> },
		{ id: "remote", label: t.setRemote, icon: <IconShieldOutline16 size={15} /> },
		{ id: "archive", label: t.setArchive, icon: <IconArchiveOutline20 size={15} /> },
	];

	return (
		<div
			className="modal-mask fixed inset-0 z-[100] flex items-center justify-center"
			onMouseDown={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				className="settings-dialog glass-modal flex overflow-hidden"
				style={{
					width: 800,
					maxWidth: "calc(100vw - 48px)",
					height: "min(800px, calc(100vh - 48px))",
					borderRadius: "var(--pw-radius-modal)",
					boxShadow: "var(--pw-shadow-modal)",
				}}
			>
				{/* 左导航（Iconsax .isx-menu-item：h42 r8，悬停/激活高对比反转 + 文字右移 + 右侧短竖条） */}
				<div className="settings-nav flex w-52 flex-none flex-col gap-1 py-4 pl-4 pr-3">
					<div id={titleId} className="settings-title px-2 pb-3" style={{ fontSize: "calc(16px + var(--dsh-content-font-delta))", fontWeight: 500 }}>
						{t.settings}
					</div>
					{navItems.map((n) => (
						<button
							key={n.id}
							data-active={section === n.id ? "true" : undefined}
							className="isx-menu-item flex min-h-[42px] items-center gap-2.5 rounded-lg px-3 text-left"
							style={{
								paddingLeft: 10,
								paddingRight: 14,
								fontSize: "var(--dsh-content-font-size)",
								color: section === n.id ? "var(--dsw-bg-base)" : "var(--dsw-label-secondary)",
							}}
							onClick={() => setSection(n.id)}
						>
							<span className="isx-menu-icon" style={{ display: "inline-flex" }}>{n.icon}</span>
							<span className="isx-menu-shift">{n.label}</span>
						</button>
					))}
				</div>

				{/* 右侧内容 */}
				<div className="flex min-w-0 flex-1 flex-col">
					<div className="flex items-center gap-2 px-6 py-3.5">
						<div className="flex-1" />
						<button type="button" className="icon-btn" aria-label={t.close} onClick={onClose}>
							<IconCloseOutline14 size={15} />
						</button>
					</div>
					<div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
						{catalogError && (
							<p role="alert" className="mb-4 rounded-xl px-3 py-2" style={{ fontSize: "var(--dsh-ui-font-125)", background: "rgba(236,19,19,.1)", color: "var(--dsw-danger)" }}>
								{lang === "en" ? "The configuration is saved, but the model catalog could not refresh: " : "配置已保存，但模型目录刷新失败："}
								{catalogError}
							</p>
						)}
						{section === "general" && <GeneralSection lang={lang} setLang={setLang} />}
						{section === "models" && <ModelsSection onChanged={modelsChanged} activeProviderId={activeProviderId} />}
						{section === "remote" && <RemoteSection />}
						{section === "archive" && <ArchiveSection onOpenSession={onOpenSession} />}
					</div>
				</div>
			</div>
		</div>
	);
});
