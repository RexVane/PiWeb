import { useCallback } from "react";
import { useI18n } from "@/i18n";
import type { Lang } from "@/lib/lang";

const zh = {
	artifactsScopeLabel: "产物范围",
	artifactsScopeSession: "本会话",
	artifactsScopeProject: "本项目",
	artifactsScopeComputer: "这台电脑",
	artifactsLoading: "正在读取项目历史…",
	artifactsLoadFailed: "项目历史读取失败",
	artifactsRetry: "重试",
	artifactsNoSession: "当前没有会话，无法列出本会话产物",
	artifactsNoProject: "未选择项目",
	artifactsNoKnownProjects: "没有可用项目",
	artifactsEmptySession: "本会话还没有文件产物",
	artifactsEmptyProject: "项目中暂无文件产物",
	artifactsEmptyComputer: "这台电脑上暂无文件产物",
	artifactsNoSnapshot: "项目历史尚未记录，版本信息不可用",
	artifactsNoSnapshotSession: "项目历史尚未记录，仅显示本次会话写入的文件",
	artifactsProjectNoHistory: "该项目尚未记录项目历史",
	artifactsGitUnavailable: "Git 不可用，无法读取项目历史",
	artifactsPartialErrors: "{n} 个项目读取失败",
	artifactsUnread: "有未读更新",
	artifactsVersionsToggle: "查看 {n} 个版本",
	artifactsVersionsList: "版本历史",
	artifactsOpenVersion: "打开版本 {n}",
	artifactsLatestVersion: "最新",
	artifactsJustNow: "刚刚",
	artifactsMinutesAgo: "{n}分钟",
	artifactsHoursAgo: "{n}小时",
	artifactsDaysAgo: "{n}天",
} as const;

export type ArtifactsI18nKey = keyof typeof zh;
type ArtifactsDict = Record<ArtifactsI18nKey, string>;

const en: ArtifactsDict = {
	artifactsScopeLabel: "Artifact scope",
	artifactsScopeSession: "Session",
	artifactsScopeProject: "Project",
	artifactsScopeComputer: "Computer",
	artifactsLoading: "Reading project history…",
	artifactsLoadFailed: "Could not read project history",
	artifactsRetry: "Retry",
	artifactsNoSession: "No active session, so session artifacts are unavailable",
	artifactsNoProject: "No project selected",
	artifactsNoKnownProjects: "No available projects",
	artifactsEmptySession: "No file artifacts in this session yet",
	artifactsEmptyProject: "No file artifacts in this project",
	artifactsEmptyComputer: "No file artifacts on this computer",
	artifactsNoSnapshot: "Project history has not been recorded yet; versions are unavailable",
	artifactsNoSnapshotSession: "Project history has not been recorded yet; showing files written in this session only",
	artifactsProjectNoHistory: "No project history has been recorded for this project",
	artifactsGitUnavailable: "Git is unavailable; project history cannot be read",
	artifactsPartialErrors: "Failed to load projects: {n}",
	artifactsUnread: "Unread update",
	artifactsVersionsToggle: "View {n} versions",
	artifactsVersionsList: "Version history",
	artifactsOpenVersion: "Open version {n}",
	artifactsLatestVersion: "Latest",
	artifactsJustNow: "just now",
	artifactsMinutesAgo: "{n}m",
	artifactsHoursAgo: "{n}h",
	artifactsDaysAgo: "{n}d",
};

const zhHant: ArtifactsDict = {
	artifactsScopeLabel: "產物範圍",
	artifactsScopeSession: "本會話",
	artifactsScopeProject: "本專案",
	artifactsScopeComputer: "這台電腦",
	artifactsLoading: "正在讀取專案歷史…",
	artifactsLoadFailed: "專案歷史讀取失敗",
	artifactsRetry: "重試",
	artifactsNoSession: "目前沒有會話，無法列出本會話產物",
	artifactsNoProject: "未選擇專案",
	artifactsNoKnownProjects: "沒有可用專案",
	artifactsEmptySession: "本會話還沒有檔案產物",
	artifactsEmptyProject: "專案中暫無檔案產物",
	artifactsEmptyComputer: "這台電腦上暫無檔案產物",
	artifactsNoSnapshot: "專案歷史尚未記錄，版本資訊不可用",
	artifactsNoSnapshotSession: "專案歷史尚未記錄，僅顯示本次會話寫入的檔案",
	artifactsProjectNoHistory: "該專案尚未記錄專案歷史",
	artifactsGitUnavailable: "Git 不可用，無法讀取專案歷史",
	artifactsPartialErrors: "{n} 個專案讀取失敗",
	artifactsUnread: "有未讀更新",
	artifactsVersionsToggle: "查看 {n} 個版本",
	artifactsVersionsList: "版本歷史",
	artifactsOpenVersion: "開啟版本 {n}",
	artifactsLatestVersion: "最新",
	artifactsJustNow: "剛剛",
	artifactsMinutesAgo: "{n}分鐘",
	artifactsHoursAgo: "{n}小時",
	artifactsDaysAgo: "{n}天",
};

const ja: ArtifactsDict = {
	artifactsScopeLabel: "成果物の範囲",
	artifactsScopeSession: "このセッション",
	artifactsScopeProject: "このプロジェクト",
	artifactsScopeComputer: "この PC",
	artifactsLoading: "プロジェクト履歴を読み込み中…",
	artifactsLoadFailed: "プロジェクト履歴を読み込めませんでした",
	artifactsRetry: "再試行",
	artifactsNoSession: "現在のセッションがないため、セッションの成果物を表示できません",
	artifactsNoProject: "プロジェクトが選択されていません",
	artifactsNoKnownProjects: "利用可能なプロジェクトがありません",
	artifactsEmptySession: "このセッションにはまだファイル成果物がありません",
	artifactsEmptyProject: "プロジェクトにファイル成果物はありません",
	artifactsEmptyComputer: "この PC にファイル成果物はありません",
	artifactsNoSnapshot: "プロジェクト履歴はまだ記録されていません。バージョン情報は利用できません",
	artifactsNoSnapshotSession: "プロジェクト履歴はまだ記録されていません。このセッションで書き込んだファイルのみ表示しています",
	artifactsProjectNoHistory: "このプロジェクトの履歴はまだ記録されていません",
	artifactsGitUnavailable: "Git が利用できないため、プロジェクト履歴を読み込めません",
	artifactsPartialErrors: "{n} 件のプロジェクトを読み込めませんでした",
	artifactsUnread: "未読の更新があります",
	artifactsVersionsToggle: "{n} 個のバージョンを表示",
	artifactsVersionsList: "バージョン履歴",
	artifactsOpenVersion: "バージョン {n} を開く",
	artifactsLatestVersion: "最新",
	artifactsJustNow: "たった今",
	artifactsMinutesAgo: "{n}分",
	artifactsHoursAgo: "{n}時間",
	artifactsDaysAgo: "{n}日",
};

const ru: ArtifactsDict = {
	artifactsScopeLabel: "Область артефактов",
	artifactsScopeSession: "Сессия",
	artifactsScopeProject: "Проект",
	artifactsScopeComputer: "Компьютер",
	artifactsLoading: "Чтение истории проекта…",
	artifactsLoadFailed: "Не удалось прочитать историю проекта",
	artifactsRetry: "Повторить",
	artifactsNoSession: "Нет активной сессии — артефакты сессии недоступны",
	artifactsNoProject: "Проект не выбран",
	artifactsNoKnownProjects: "Нет доступных проектов",
	artifactsEmptySession: "В этой сессии пока нет файловых артефактов",
	artifactsEmptyProject: "В проекте нет файловых артефактов",
	artifactsEmptyComputer: "На этом компьютере нет файловых артефактов",
	artifactsNoSnapshot: "История проекта ещё не записана; версии недоступны",
	artifactsNoSnapshotSession: "История проекта ещё не записана; показаны только файлы, записанные в этой сессии",
	artifactsProjectNoHistory: "История этого проекта ещё не записана",
	artifactsGitUnavailable: "Git недоступен; историю проекта прочитать нельзя",
	artifactsPartialErrors: "Не удалось загрузить проекты: {n}",
	artifactsUnread: "Есть непрочитанное обновление",
	artifactsVersionsToggle: "Показать версии: {n}",
	artifactsVersionsList: "История версий",
	artifactsOpenVersion: "Открыть версию {n}",
	artifactsLatestVersion: "Последняя",
	artifactsJustNow: "только что",
	artifactsMinutesAgo: "{n} мин",
	artifactsHoursAgo: "{n} ч",
	artifactsDaysAgo: "{n} дн",
};

export const ARTIFACT_DICTS: Record<Lang, ArtifactsDict> = {
	zh,
	en,
	"zh-Hant": zhHant,
	ja,
	ru,
};

function interpolate(template: string, vars?: Record<string, string | number>): string {
	if (!vars) return template;
	return template.replace(/\{(\w+)\}/g, (match, name: string) => (vars[name] === undefined ? match : String(vars[name])));
}

export function translateArtifacts(lang: Lang, key: ArtifactsI18nKey, vars?: Record<string, string | number>): string {
	const dict = ARTIFACT_DICTS[lang] ?? en;
	return interpolate(dict[key] ?? zh[key], vars);
}

export type ArtifactsTranslate = (key: ArtifactsI18nKey, vars?: Record<string, string | number>) => string;

export function useArtifactsT(): { t: ArtifactsTranslate; lang: Lang } {
	const { lang } = useI18n();
	const t = useCallback<ArtifactsTranslate>((key, vars) => translateArtifacts(lang, key, vars), [lang]);
	return { t, lang };
}
