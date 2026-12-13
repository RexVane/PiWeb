/**
 * 自动归档策略的取值范围与类型。客户端和服务端共用，不依赖任何 Node 模块。
 */
export interface AutoArchivePolicy {
	enabled: boolean;
	olderThanDays: number;
}

/** 界面下拉里可选的保留时长（天）。 */
export const AUTO_ARCHIVE_OPTIONS_DAYS = [3, 7, 14, 30] as const;
/** 从未设置过策略时的保留时长。 */
export const AUTO_ARCHIVE_DEFAULT_DAYS = 30;
/** 接受的保留时长上限；下限固定为 1 天。 */
export const AUTO_ARCHIVE_MAX_DAYS = 365;

export function isValidAutoArchiveDays(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= AUTO_ARCHIVE_MAX_DAYS;
}
