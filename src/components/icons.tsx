/**
 * 图标集 —— 统一小巧圆润的轻描边体系（圆角端点、圆滑连接、柔和视觉留白），
 * 全部遵循 { size, className } props 约定并跟随 currentColor 适配亮/暗与各外观。
 */
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const STROKE_16 = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.4,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

const STROKE_14 = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.38,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

/** 新建会话（圆角缺口方框 + 纤细斜笔） */
export const IconNewChatOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M8.55 2.75H5A2.25 2.25 0 0 0 2.75 5v6A2.25 2.25 0 0 0 5 13.25h6A2.25 2.25 0 0 0 13.25 11V7.45" />
		<path d="M11.9 2.55a1.05 1.05 0 0 1 1.55 1.55l-4.95 4.95-2.05.5.5-2.05 4.95-4.95Z" strokeWidth={1.32} />
	</svg>
);

/** 极简圆润放大镜 */
export const IconSearchOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="7.3" cy="7.3" r="4.2" />
		<path d="m10.45 10.45 2.65 2.65" />
	</svg>
);

/** 柔和六瓣圆润齿轮（设置） */
export const IconSettingsOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M6.66 3.30Q6.85 2.57 8.00 2.57Q9.15 2.57 9.34 3.30Q9.52 4.03 10.10 4.36Q10.67 4.70 11.40 4.49Q12.12 4.29 12.70 5.29Q13.28 6.28 12.74 6.81Q12.20 7.34 12.20 8.00Q12.20 8.66 12.74 9.19Q13.28 9.72 12.70 10.71Q12.12 11.71 11.40 11.51Q10.67 11.30 10.10 11.64Q9.52 11.97 9.34 12.70Q9.15 13.43 8.00 13.43Q6.85 13.43 6.66 12.70Q6.48 11.97 5.90 11.64Q5.33 11.30 4.60 11.51Q3.88 11.71 3.30 10.71Q2.72 9.72 3.26 9.19Q3.80 8.66 3.80 8.00Q3.80 7.34 3.26 6.81Q2.72 6.28 3.30 5.29Q3.88 4.29 4.60 4.49Q5.33 4.70 5.90 4.36Q6.48 4.03 6.66 3.30Z" />
		<circle cx="8" cy="8" r="1.95" />
	</svg>
);

/** 左侧边栏开关（圆润超椭圆外框 + 悬浮内侧竖条） */
export const IconPanelLeftOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.1" y="2.85" width="11.8" height="10.3" rx="3" />
		<path d="M5.65 5.4v5.2" />
	</svg>
);

/** 右侧抽屉开关（圆润超椭圆外框 + 悬浮右侧竖条） */
export const IconPanelRightOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.1" y="2.85" width="11.8" height="10.3" rx="3" />
		<path d="M10.35 5.4v5.2" />
	</svg>
);

/** 加号（圆角端点） */
export const IconPlusOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M8 3.25v9.5M3.25 8h9.5" />
	</svg>
);

/** 对勾 */
export const IconCheckOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.55} {...rest}>
		<path d="M3 7.35 5.7 10.05 11.15 4.2" />
	</svg>
);

/** 关闭叉号 */
export const IconCloseOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.45} {...rest}>
		<path d="m4 4 6 6m0-6-6 6" />
	</svg>
);

/** 复制（双叠大圆角小方框） */
export const IconCopyOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="5.65" y="5.65" width="7.6" height="7.6" rx="2.15" />
		<path d="M3.65 10.1h-.15A1.75 1.75 0 0 1 1.75 8.35V4.5A2.25 2.25 0 0 1 4 2.25h3.85A1.75 1.75 0 0 1 9.6 4v.15" />
	</svg>
);

/** 刷新（柔和环形箭头） */
export const IconRefreshOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} {...rest}>
		<path d="M11.35 7.45A4.45 4.45 0 1 1 10.2 3.9l.85.85" />
		<path d="M11.15 2.45v2.35H8.8" />
	</svg>
);

/** Git 分支（三空心小圆点 + 圆滑折弯线） */
export const IconBranchOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="4.75" cy="4.15" r="1.45" />
		<circle cx="4.75" cy="11.85" r="1.45" />
		<circle cx="11.25" cy="5.5" r="1.45" />
		<path d="M4.75 5.6v4.8" />
		<path d="M11.25 6.95c0 2.05-1.4 3.2-3.45 3.35H6.2" />
	</svg>
);

/** 引用到输入框：圆润 @ 号 */
export const IconAtOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="8" cy="8" r="2.25" />
		<path d="M10.25 5.8v2.65a1.65 1.65 0 0 0 3.3 0V8a5.55 5.55 0 1 0-2.2 4.42" />
	</svg>
);

/** 编辑铅笔（细长斜向圆角胶囊笔） */
export const IconEditOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M10.7 3.0a1.63 1.63 0 0 1 2.3 2.3L6.45 11.85a1.8 1.8 0 0 1-.82.47l-2.28.58.58-2.28c.07-.3.23-.58.47-.82L10.7 3.0Z" />
		<path d="m9.35 4.35 2.3 2.3" />
	</svg>
);

/** 删除垃圾桶（圆润桶身） */
export const IconTrashOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.75 4.65h10.5" />
		<path d="M6.1 4.65v-.85a1.35 1.35 0 0 1 1.35-1.35h1.1a1.35 1.35 0 0 1 1.35 1.35v.85" />
		<path d="m4.15 4.65.58 7.05a2 2 0 0 0 2 1.85h2.54a2 2 0 0 0 2-1.85l.58-7.05" />
		<path d="M6.75 7.25v3.6M9.25 7.25v3.6" />
	</svg>
);

/** 细描圆润上箭头（发送） */
export const IconSendArrowUp14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.6} {...rest}>
		<path d="M7 11.15V2.95" />
		<path d="M3.65 6.15 7 2.8l3.35 3.35" />
	</svg>
);

/** 停止（柔和圆角小方块） */
export const IconStopFill16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" fill="none" {...rest}>
		<rect x="4" y="4" width="8" height="8" rx="2.2" fill="currentColor" />
	</svg>
);

/** 导出 / 下载（底部圆润托盘 + 居中箭头） */
export const IconDownloadOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.85 9.85v1.3a2.1 2.1 0 0 0 2.1 2.1h6.1a2.1 2.1 0 0 0 2.1-2.1v-1.3" />
		<path d="M8 2.75v6.8" />
		<path d="M5.45 7.15 8 9.7l2.55-2.55" />
	</svg>
);

/** 小巧圆润下折角 */
export const IconChevronDown14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.45} {...rest}>
		<path d="M4.2 5.65 7 8.45l2.8-2.8" />
	</svg>
);

/** 小巧圆润左折角 */
export const IconChevronLeft14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.45} {...rest}>
		<path d="M8.35 4.2 5.55 7l2.8 2.8" />
	</svg>
);

/** 小巧圆润右折角 */
export const IconChevronRight14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.45} {...rest}>
		<path d="M5.65 4.2 8.45 7l-2.8 2.8" />
	</svg>
);

/** 小巧圆润上折角 */
export const IconChevronUp14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.45} {...rest}>
		<path d="M4.2 8.35 7 5.55l2.8 2.8" />
	</svg>
);

/** 展开的圆润文件夹 */
export const IconFolderOpenOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.35 11.35V4.85a1.8 1.8 0 0 1 1.8-1.8h1.9c.45 0 .88.22 1.15.58l.42.56c.24.31.6.5 1 .5h2.65a1.75 1.75 0 0 1 1.75 1.75v.45" />
		<path d="M2.45 11.45 3.4 7.9a1.55 1.55 0 0 1 1.5-1.15h7.65a1.25 1.25 0 0 1 1.2 1.6l-.9 3.25a1.8 1.8 0 0 1-1.74 1.35H4.15a1.7 1.7 0 0 1-1.7-1.5Z" />
	</svg>
);

/** 闭合的小巧圆润文件夹 */
export const IconFolderClose16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.25 5.1a1.85 1.85 0 0 1 1.85-1.85h1.95c.46 0 .9.22 1.18.58l.42.54c.24.3.6.48.98.48h3.27a1.85 1.85 0 0 1 1.85 1.85v4.2a1.85 1.85 0 0 1-1.85 1.85H4.1a1.85 1.85 0 0 1-1.85-1.85V5.1Z" />
		<path d="M2.35 6.8h11.3" strokeOpacity={0.55} />
	</svg>
);

/** 新建工作区（圆润文件夹 + 右上微加号） */
export const IconProjectAddOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M13.5 8.55v2.35a1.85 1.85 0 0 1-1.85 1.85H4.1a1.85 1.85 0 0 1-1.85-1.85V5.1A1.85 1.85 0 0 1 4.1 3.25h1.9c.45 0 .88.21 1.16.57l.4.51c.2.26.5.42.84.46" />
		<path d="M12 2.95v3.5M10.25 4.7h3.5" />
	</svg>
);

/** 滑杆（圆润调节轨道） */
export const IconPersonalizationOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.5 4.25h5.25M11.25 4.25h2.25" />
		<circle cx="9.5" cy="4.25" r="1.5" />
		<path d="M2.5 8h2.25M8.25 8h5.25" />
		<circle cx="6.5" cy="8" r="1.5" />
		<path d="M2.5 11.75h5.25M11.25 11.75h2.25" />
		<circle cx="9.5" cy="11.75" r="1.5" />
	</svg>
);

/** 扩展 / 插件（四枚小巧圆角方格） */
export const IconPluginOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.8" y="2.8" width="4" height="4" rx="1.35" />
		<rect x="9.2" y="2.8" width="4" height="4" rx="1.35" />
		<rect x="2.8" y="9.2" width="4" height="4" rx="1.35" />
		<rect x="9.2" y="9.2" width="4" height="4" rx="1.35" />
	</svg>
);

/** 模型 / 资源层叠（圆润叠层图标） */
export const IconDataOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M7.55 2.75a.95.95 0 0 1 .9 0l4.65 2.5a.55.55 0 0 1 0 .97l-4.65 2.5a.95.95 0 0 1-.9 0L2.9 6.22a.55.55 0 0 1 0-.97l4.65-2.5Z" />
		<path d="m2.9 8.75 4.65 2.45a.95.95 0 0 0 .9 0l4.65-2.45" />
		<path d="m2.9 11.25 4.65 2.45a.95.95 0 0 0 .9 0l4.65-2.45" />
	</svg>
);
export const IconModelOutline16 = IconDataOutline16;

/** 上下文压缩 */
export const IconCompactionOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.85 3v8.25a2 2 0 0 0 2 2h2.4M8.75 2.75h2.4a2 2 0 0 1 2 2V13" />
		<path d="M5.75 6.75h4.5M5.75 9.45h3.15" />
	</svg>
);

/** 立方体（包 / 模块） */
export const IconCubeOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M7.5 2.4a1 1 0 0 1 1 0l4.2 2.42a1 1 0 0 1 .5.87v4.62a1 1 0 0 1-.5.87l-4.2 2.42a1 1 0 0 1-1 0L3.3 11.18a1 1 0 0 1-.5-.87V5.69a1 1 0 0 1 .5-.87L7.5 2.4Z" />
		<path d="M3.05 5.4 8 8.2l4.95-2.8M8 8.2v5.3" />
	</svg>
);

/** 信息圆圈 */
export const IconInfoOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="8" cy="8" r="5.5" />
		<path d="M8 7.55v3.1" />
		<circle cx="8" cy="5.35" r="0.6" fill="currentColor" stroke="none" />
	</svg>
);

/** 技能（柔弧四芒星 + 微星） */
export const IconSkillOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M6.75 3.6c.42 2.75 1.9 4.23 4.65 4.65-2.75.42-4.23 1.9-4.65 4.65-.42-2.75-1.9-4.23-4.65-4.65 2.75-.42 4.23-1.9 4.65-4.65Z" />
		<path d="M12.1 2.4v2.9M10.65 3.85h2.9" />
	</svg>
);

/** 警示圆圈 */
export const IconWarningOutline16 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} {...rest}>
		<circle cx="7" cy="7" r="5.25" />
		<path d="M7 4.45v3.1" />
		<circle cx="7" cy="9.65" r="0.6" fill="currentColor" stroke="none" />
	</svg>
);

/** 时钟 */
export const IconClockOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="8" cy="8" r="5.5" />
		<path d="M8 4.85V8.1l2.25 1.35" />
	</svg>
);

/** 圆柱数据库 */
export const IconDatabaseOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<ellipse cx="8" cy="4.25" rx="4.75" ry="1.65" />
		<path d="M3.25 4.25v3.75c0 .9 2.13 1.65 4.75 1.65s4.75-.75 4.75-1.65V4.25" />
		<path d="M3.25 8v3.75c0 .9 2.13 1.65 4.75 1.65s4.75-.75 4.75-1.65V8" />
	</svg>
);

/** 文档（圆润折角单页） */
export const IconFileOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M9.1 2.35H4.95A1.85 1.85 0 0 0 3.1 4.2v7.6a1.85 1.85 0 0 0 1.85 1.85h6.1a1.85 1.85 0 0 0 1.85-1.85V6.15L9.1 2.35Z" />
		<path d="M9 2.45v2.75a1 1 0 0 0 1 1h2.75" />
	</svg>
);

/** 图片（圆润画框 + 圆点山景） */
export const IconImageOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.25" y="2.85" width="11.5" height="10.3" rx="2.35" />
		<circle cx="5.65" cy="6.15" r="0.95" fill="currentColor" stroke="none" />
		<path d="m2.75 11.15 2.7-2.6a1 1 0 0 1 1.4 0l1.7 1.65 1.85-2.15a1 1 0 0 1 1.52.04l1.53 1.96" />
	</svg>
);

/** GitHub Octocat 品牌标（视觉微缩与小巧线条齐平） */
export const IconGitOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 24 24" fill="none" fillRule="evenodd" {...rest}>
		<path
			fill="currentColor"
			transform="translate(1.8 1.8) scale(0.85)"
			d="M12 0c6.63 0 12 5.276 12 11.79-.001 5.067-3.29 9.567-8.175 11.187-.6.118-.825-.25-.825-.56 0-.398.015-1.665.015-3.242 0-1.105-.375-1.813-.81-2.181 2.67-.295 5.475-1.297 5.475-5.822 0-1.297-.465-2.344-1.23-3.169.12-.295.54-1.503-.12-3.125 0 0-1.005-.324-3.3 1.209a11.32 11.32 0 00-3-.398c-1.02 0-2.04.133-3 .398-2.295-1.518-3.3-1.209-3.3-1.209-.66 1.622-.24 2.83-.12 3.125-.765.825-1.23 1.887-1.23 3.169 0 4.51 2.79 5.527 5.46 5.822-.345.294-.66.81-.765 1.577-.69.31-2.415.81-3.495-.973-.225-.354-.9-1.223-1.845-1.209-1.005.015-.405.56.015.781.51.28 1.095 1.327 1.23 1.666.24.663 1.02 1.93 4.035 1.385 0 .988.015 1.916.015 2.196 0 .31-.225.664-.825.56C3.303 21.374-.003 16.867 0 11.791 0 5.276 5.37 0 12 0z"
		/>
	</svg>
);

/** 圆润轮廓盾牌 + 对勾（安全 / 远程访问） */
export const IconShieldOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M8 2.25 12.6 4a1.25 1.25 0 0 1 .8 1.17v2.48c0 2.95-1.95 5.15-5.08 6.2a1 1 0 0 1-.64 0C4.55 12.8 2.6 10.6 2.6 7.65V5.17A1.25 1.25 0 0 1 3.4 4L8 2.25Z" />
		<path d="m6.05 8.15 1.35 1.35 2.65-2.75" />
	</svg>
);

/** 会话树小巧圆润展开指示（展开时旋转 90°） */
export const IconTriangleRightFill14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.5} {...rest}>
		<path d="M5.55 4.25 8.45 7l-2.9 2.75" />
	</svg>
);

/** 三枚小圆点「…」菜单 */
export const IconEllipsisOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" {...rest}>
		<circle cx="3.75" cy="8" r="1.05" />
		<circle cx="8" cy="8" r="1.05" />
		<circle cx="12.25" cy="8" r="1.05" />
	</svg>
);

/** 极简圆润文档 + 文本行（Read 工具行图标） */
export const IconBrowseOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M9.1 2.35H4.95A1.85 1.85 0 0 0 3.1 4.2v7.6a1.85 1.85 0 0 0 1.85 1.85h6.1a1.85 1.85 0 0 0 1.85-1.85V6.15L9.1 2.35Z" />
		<path d="M9 2.45v2.75a1 1 0 0 0 1 1h2.75" />
		<path d="M5.75 8.75h4.5M5.75 11h3" />
	</svg>
);

/** 圆润终端小框 `>_`（命令步骤 / 后台任务图标） */
export const IconTerminalOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.1" y="2.85" width="11.8" height="10.3" rx="2.9" />
		<path d="M5 6.45 6.85 8 5 9.55" />
		<path d="M8.45 9.75H11" />
	</svg>
);

/** 圆润归档箱 */
export const IconArchiveOutline20 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.1" y="2.8" width="11.8" height="3.2" rx="1.25" />
		<path d="M3.15 6v5.25a2 2 0 0 0 2 2h5.7a2 2 0 0 0 2-2V6" />
		<path d="M6.45 9.35h3.1" />
	</svg>
);

/** 45° 斜向小巧圆润图钉轮廓 */
export const IconPinOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="m9.5 2.75 3.75 3.75" />
		<path d="M12.2 5.45 9.95 7.7l.75 2.4-4.8-4.8 2.4.75 2.25-2.25" />
		<path d="M8.3 7.7 3.25 12.75" />
	</svg>
);

/** 45° 斜向小巧圆润图钉实心（置顶态高亮） */
export const IconPinFill16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M9.5 2.75 13.25 6.5 12.2 5.45 9.95 7.7l.75 2.4-4.8-4.8 2.4.75 2.25-2.25Z" fill="currentColor" />
		<path d="M8.3 7.7 3.25 12.75" />
	</svg>
);

/** 代码块换行切换 */
export const IconWrapTextOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M2.85 4.35h10.3M2.85 8h7.55a1.85 1.85 0 1 1 0 3.7H8.8M2.85 11.7h3.1" />
		<path d="m10.15 10.25-1.55 1.45 1.55 1.45" />
	</svg>
);

/** 圆润地球仪线框（网络搜索） */
export const IconGlobeOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="8" cy="8" r="5.45" />
		<ellipse cx="8" cy="8" rx="2.45" ry="5.45" />
		<path d="M2.75 8h10.5" />
	</svg>
);

/** 外部链接微图标（圆角缺口小方框 + 右上斜箭头） */
export const IconExternalLink12 = ({ size = 12, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 14 14" {...STROKE_14} strokeWidth={1.38} {...rest}>
		<path d="M6.45 2.55H4.3A1.75 1.75 0 0 0 2.55 4.3v5.4A1.75 1.75 0 0 0 4.3 11.45h5.4A1.75 1.75 0 0 0 11.45 9.7V7.55" />
		<path d="M8.55 2.55h2.9v2.9M11.2 2.8 6.45 7.55" />
	</svg>
);

/** 推演星芒 */
export const IconSparkOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M7.65 2.5c.38 2.6 1.75 3.97 4.35 4.35-2.6.38-3.97 1.75-4.35 4.35-.38-2.6-1.75-3.97-4.35-4.35 2.6-.38 3.97-1.75 4.35-4.35Z" />
		<path d="M12.35 10.75v2.5M11.1 12h2.5" />
	</svg>
);

/** 极简圆润线框大脑（流式思考步骤） */
export const IconThinkBrain14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" {...rest}>
		<path d="M12 6C11.35 4.1 7.6 3.95 6.6 6.1A2.85 2.85 0 0 0 4.85 10.75a3.05 3.05 0 0 0 .95 5.5c.3 2.7 4.55 3.45 6.2 1.75" />
		<path d="M12 6c.65-1.9 4.4-2.05 5.4.1a2.85 2.85 0 0 1 1.75 4.65 3.05 3.05 0 0 1-.95 5.5c-.3 2.7-4.55 3.45-6.2 1.75" />
		<path d="M12 6v12" />
		<path d="M7.3 10.6c1.05 0 1.95.65 2.4 1.55" />
		<path d="M16.7 10.6c-1.05 0-1.95.65-2.4 1.55" />
	</svg>
);

/** 圆润轻量灯泡（思考步骤） */
export const IconThinkBulb14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M6.45 11.75h3.1M6.85 13.5h2.3" />
		<path d="M5.8 9.65a3.65 3.65 0 1 1 4.4 0c-.45.45-.65 1.02-.65 1.6h-3.1c0-.58-.2-1.15-.65-1.6Z" />
	</svg>
);

/** 无边框圆润终端提示符 `>_` */
export const IconCmdPrompt14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M3.75 5.15 6.85 8l-3.1 2.85" />
		<path d="M8.35 11h4" />
	</svg>
);

/** 简洁圆润斜铅笔（文件编辑步骤） */
export const IconEditPencil14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M10.7 3.0a1.63 1.63 0 0 1 2.3 2.3L6.45 11.85a1.8 1.8 0 0 1-.82.47l-2.28.58.58-2.28c.07-.3.23-.58.47-.82L10.7 3.0Z" />
		<path d="m9.35 4.35 2.3 2.3" />
	</svg>
);

/** 圆润文档 + 笔（新建 / 覆写文件步骤） */
export const IconFileWrite14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<path d="M8.5 2.6H4.85A1.85 1.85 0 0 0 3 4.45v7.1a1.85 1.85 0 0 0 1.85 1.85h6.3A1.85 1.85 0 0 0 13 11.55V8.15" />
		<path d="M11.45 2.85a1.25 1.25 0 0 1 1.77 1.77l-4.5 4.5-1.95.5.5-1.95 4.18-4.82Z" />
	</svg>
);

/** 圆圈叹号（失败步骤） */
export const IconAlertCircle14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="8" cy="8" r="5.5" />
		<path d="M8 5.25v3.3" />
		<circle cx="8" cy="10.75" r="0.65" fill="currentColor" stroke="none" />
	</svg>
);

/** 圆润放大镜 + 加号 */
export const IconZoomInOutline14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="7.25" cy="7.25" r="4.35" />
		<path d="M7.25 5.4v3.7M5.4 7.25h3.7" />
		<path d="m10.55 10.55 2.7 2.7" />
	</svg>
);

/** 右侧会话概述图标（双空心小圆点 + 双圆角横线，参考 Codex 概览入口） */
export const IconOverviewOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<circle cx="4.6" cy="5.25" r="1.65" />
		<path d="M8.5 5.25h4.75" />
		<circle cx="4.6" cy="10.75" r="1.65" />
		<path d="M8.5 10.75h4.75" />
	</svg>
);

/** 六点拖拽排序手柄 */
export const IconGripVertical14 = ({ size = 14, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" {...rest}>
		<circle cx="5.75" cy="4.15" r="0.95" />
		<circle cx="10.25" cy="4.15" r="0.95" />
		<circle cx="5.75" cy="8" r="0.95" />
		<circle cx="10.25" cy="8" r="0.95" />
		<circle cx="5.75" cy="11.85" r="0.95" />
		<circle cx="10.25" cy="11.85" r="0.95" />
	</svg>
);

/** 本机电脑轮廓图标（圆润屏 + 轻细底座） */
export const IconLaptopOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.85" y="3.35" width="10.3" height="7.1" rx="1.8" />
		<path d="M1.85 12.65h12.3" />
	</svg>
);

/** 终端轮廓图标（圆润超椭圆框 + `>_`） */
export const IconTerminalOutline16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...STROKE_16} {...rest}>
		<rect x="2.1" y="2.85" width="11.8" height="10.3" rx="2.9" />
		<path d="M5 6.45 6.85 8 5 9.55" />
		<path d="M8.45 9.75H11" />
	</svg>
);
