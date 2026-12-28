/**
 * Kettu 风格改造专用图标（独立文件，与 icons.tsx 并存避免冲突）。
 * 延续 PiWeb 圆润轻描边体系（currentColor，strokeWidth ~1.4）。
 */
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const S16 = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.4,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

export const IconSidebarSplit16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<rect x="2.1" y="3.1" width="11.8" height="9.8" rx="2.8" />
		<path d="M5.8 3.1v9.8" />
	</svg>
);

export const IconGlobe16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<circle cx="8" cy="8" r="5.8" />
		<ellipse cx="8" cy="8" rx="2.7" ry="5.8" />
		<path d="M2.4 8h11.2" />
	</svg>
);

export const IconGitHubMark16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" {...rest}>
		<path d="M8 1.5a6.5 6.5 0 0 0-2.05 12.67c.32.06.44-.14.44-.31v-1.2c-1.8.39-2.18-.87-2.18-.87-.29-.75-.72-.95-.72-.95-.59-.4.05-.4.05-.4.65.05 1 .67 1 .67.58 1 1.52.71 1.89.54.06-.42.23-.71.41-.87-1.43-.16-2.94-.72-2.94-3.18 0-.7.25-1.28.67-1.73-.07-.16-.29-.82.06-1.7 0 0 .55-.18 1.8.67a6.2 6.2 0 0 1 3.28 0c1.25-.85 1.8-.67 1.8-.67.35.88.13 1.54.06 1.7.42.45.67 1.03.67 1.73 0 2.47-1.51 3.01-2.95 3.17.23.2.44.59.44 1.19v1.76c0 .18.12.38.45.31A6.5 6.5 0 0 0 8 1.5Z" />
	</svg>
);

export const IconPRGit16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<circle cx="4.5" cy="3.5" r="1.6" />
		<circle cx="4.5" cy="12.5" r="1.6" />
		<circle cx="11.5" cy="3.5" r="1.6" />
		<path d="M4.5 5.1v5.8M11.5 5.1v3.4a3.5 3.5 0 0 1-3.5 3.5H6.6" />
	</svg>
);

export const IconIssueGit16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<circle cx="8" cy="8" r="5.8" />
		<circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
	</svg>
);

export const IconFolderDashed16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} strokeDasharray="1.75 3.708" strokeDashoffset={2} {...rest}>
		<path d="M2.25 4.6A1.35 1.35 0 0 1 3.6 3.25h3.05l1.45 1.55h4.3a1.35 1.35 0 0 1 1.35 1.35v5.5a1.35 1.35 0 0 1-1.35 1.35H3.6a1.35 1.35 0 0 1-1.35-1.35V4.6Z" />
	</svg>
);

export const IconFolderSwap16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<path d="M2.25 4.6A1.35 1.35 0 0 1 3.6 3.25h3.05l1.45 1.55h4.3a1.35 1.35 0 0 1 1.35 1.35v5.5a1.35 1.35 0 0 1-1.35 1.35H3.6a1.35 1.35 0 0 1-1.35-1.35V4.6Z" />
		<path d="M6.2 9h4.4m-1.5-1.5L10.6 9l-1.5 1.5" />
	</svg>
);

export const IconImportTray16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<path d="M8 2.2v7.1M5.2 6.7 8 9.5l2.8-2.8" />
		<path d="M3 10.2v1.6A1.7 1.7 0 0 0 4.7 13.5h6.6a1.7 1.7 0 0 0 1.7-1.7v-1.6" />
	</svg>
);

export const IconArchiveBox16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<rect x="2.3" y="2.6" width="11.4" height="3" rx="0.9" />
		<path d="M3.3 5.6v6.1c0 .94.76 1.7 1.7 1.7h6c.94 0 1.7-.76 1.7-1.7V5.6M6.4 8.4h3.2" />
	</svg>
);

export const IconChevronRightOutline12 = ({ size = 12, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} strokeWidth={1.6} {...rest}>
		<path d="m6.2 3.8 4.2 4.2-4.2 4.2" />
	</svg>
);

export const IconSparkles16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<path d="M8 2.2 9.3 5.7 12.8 7 9.3 8.3 8 11.8 6.7 8.3 3.2 7l3.5-1.3L8 2.2Z" />
		<path d="M12.3 10.4l.5 1.4 1.4.5-1.4.5-.5 1.4-.5-1.4-1.4-.5 1.4-.5.5-1.4Z" strokeWidth={1.1} />
	</svg>
);

export const IconQuote16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<path d="M3 9.5h2.5A2.5 2.5 0 0 0 8 7V4.5H4.5A1.5 1.5 0 0 0 3 6v3.5ZM8.5 9.5H11a2.5 2.5 0 0 0 2.5-2.5V4.5H10A1.5 1.5 0 0 0 8.5 6v3.5Z" />
	</svg>
);

export const IconFloatPanel16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<rect x="2.2" y="2.8" width="11.6" height="10.4" rx="2.5" />
		<rect x="8.4" y="5" width="3.6" height="6" rx="1" />
	</svg>
);

export const IconGauge16 = ({ size = 16, ...rest }: P) => (
	<svg width={size} height={size} viewBox="0 0 16 16" {...S16} {...rest}>
		<path d="M2.6 12.2a6.2 6.2 0 1 1 10.8 0" />
		<path d="M8 12.2 10.6 7.4" />
	</svg>
);
