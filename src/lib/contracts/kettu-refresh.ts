import type { ContextBreakdown, GitDiffOpenTarget, TrajTokens, WebMessage } from "@/lib/types";
import type { OverviewToolSnapshot } from "@/lib/overview-data";
import type { ProviderUsage } from "@/lib/provider-usage";

export const BOARD_SECTION_IDS = ["git", "agents", "terminals", "status", "artifacts"] as const;
export type BoardSectionId = (typeof BOARD_SECTION_IDS)[number];
export type BoardPlacement = "side" | "floating";
export type DrawerSectionLike = "home" | "project" | "board" | "import" | "terminal" | "git" | "artifacts";

export type ContextMeterSourceLike = {
	messages?: Array<{ role: string; content: unknown; timestamp?: number; usage?: TrajTokens } | Record<string, unknown>>;
	getMessages?: () => Array<Record<string, unknown>>;
	breakdown?: ContextBreakdown;
	compacted?: boolean;
	loadFull?: () => Promise<unknown> | unknown;
	sessionId?: string | null;
};

export interface BoardGitSummary {
	available: boolean;
	isRepo: boolean;
	root: string | null;
	branch: string | null;
	upstream: string | null;
	ahead: number;
	behind: number;
	detached: boolean;
	changesCount: number;
	insertions: number;
	deletions: number;
	statusError?: string;
}

export type BoardRefKind = "pull" | "issue";
export type BoardRefTone = "success" | "info" | "warn" | "danger" | "reject" | "draft" | "merged" | "neutral";

export interface BoardStatusItem {
	key: string;
	kind: BoardRefKind;
	number: number;
	title: string;
	url: string;
	stateLabel: string;
	tone: BoardRefTone;
	head?: string;
	base?: string;
	labels?: string[];
	comments?: number;
	updatedAt: number;
	priority: number;
}

export interface BoardStatusPayload {
	git: BoardGitSummary;
	items: BoardStatusItem[];
	githubRepo?: string | null;
	fetchedAt: number;
	error?: string;
}

export interface BoardArtifactItem {
	path: string;
	fileName: string;
	dirPath: string;
	from?: string;
	gitKind?: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
	diffMode?: "worktree" | "staged" | "untracked";
	counts?: { add: number; del: number };
	writtenInSession: boolean;
}

export interface BoardPanelProps {
	cwd: string;
	workspaceName?: string;
	sessionPath?: string;
	hasSession: boolean;
	messages: WebMessage[];
	tools: Record<string, OverviewToolSnapshot>;
	attentionDialogs?: Array<{ id: string; title: string; message?: string; ts?: number }>;
	contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null } | null;
	contextModel?: { provider: string; id: string } | null;
	contextSource?: ContextMeterSourceLike | Record<string, unknown>;
	gitRefreshKey?: string | number;
	active?: boolean;
	placement?: BoardPlacement;
	onOpenFile?: (path: string) => void;
	onOpenGitDiff?: (target: GitDiffOpenTarget) => void;
	onOpenTerminal?: (terminalId?: string) => void;
	onOpenDrawerSection?: (section: "project" | "import" | "terminal") => void;
	onFocusAttention?: () => void;
	onOpenGitPane?: (tab?: "changes" | "history" | "pr") => void;
}

/** 由 AppShell 提供的看板上下文数据（避免多层 props 穿透 DrawerPanel） */
export type BoardExtraContextData = Pick<
	BoardPanelProps,
	"messages" | "tools" | "contextUsage" | "contextModel" | "contextSource" | "attentionDialogs" | "gitRefreshKey"
>;

export interface BoardStoreState {
	boardPlacement: BoardPlacement;
	floatingBoardOpen: boolean;
	sectionOrder: BoardSectionId[];
	collapsedSections: Record<string, boolean>;
	moreDrawerOpen: Record<string, boolean>;
	setBoardPlacement: (placement: BoardPlacement) => void;
	setFloatingBoardOpen: (open: boolean) => void;
	toggleBoardSection: (id: BoardSectionId) => void;
	toggleMoreDrawer: (id: BoardSectionId) => void;
	moveBoardSection: (order: readonly BoardSectionId[]) => void;
	resetBoardOrder: () => void;
}

export type FolderChangeRefusalReason =
	| "missing" | "same" | "inside" | "contains" | "project" | "not_project" | "session_running";

export interface WorkspaceFolderChangeCounts {
	sessions: number;
	archivedSessions: number;
	runningSessions: number;
}

export interface WorkspaceFolderChangeCheck {
	from: string;
	to: string;
	name: string;
	refusal: { reason: FolderChangeRefusalReason; conflictName?: string } | null;
	counts: WorkspaceFolderChangeCounts;
}

export interface WorkspaceFolderChangeResult {
	from: string;
	to: string;
	movedSessions: number;
	skippedSessions: number;
	backupDir: string;
	workspaces: string[];
	aliases: Record<string, string>;
	archivedSessions: string[];
}

export type UsageRangeKey = "1" | "7" | "30" | "90" | "365" | "all";

export interface UsageTotals {
	tokens: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning: number;
	requests: number;
	cost: number;
	unpricedTokens: number;
	activeMs: number;
}

export interface UsageBucket {
	key: string;
	label: string;
	tokens: number;
	requests: number;
	cost: number;
	cacheRead: number;
	cacheWrite?: number;
	unpricedTokens?: number;
	/** Token 数按当前区间 breakdownByModel 的前几项对齐，剩余量由总数求得。 */
	modelTokens?: number[];
	input: number;
	output: number;
}

export interface UsageBreakdownRow {
	key: string;
	label: string;
	color?: string;
	tokens: number;
	requests: number;
	cost: number;
	unpricedTokens?: number;
	share: number;
}

export interface UsageDayActivity {
	date: string;
	tokens: number;
	requests: number;
	cost: number;
	level: 0 | 1 | 2 | 3 | 4;
}

export interface SubscriptionQuotaEntry {
	providerId: string;
	providerName: string;
	authReady: boolean;
	usage: ProviderUsage | null;
	failed?: boolean;
}

export interface UsageViewProps {
	onOpenSettings?: () => void;
}

export interface UsageStatsPayload {
	generatedAt: number;
	range: UsageRangeKey;
	granularity?: "hour" | "day" | "week" | "month";
	customFrom?: string;
	customTo?: string;
	heroTodayTokens: number;
	last30DaysTokens: number;
	last30DaysCost: number;
	last30DaysUnpricedTokens?: number;
	totals: UsageTotals;
	previousTotals: UsageTotals | null;
	buckets: UsageBucket[];
	previousBuckets: UsageBucket[];
	averageLinePerBucket: number;
	breakdownByModel: UsageBreakdownRow[];
	breakdownByProject: UsageBreakdownRow[];
	breakdownByType: UsageBreakdownRow[];
	activityDaily: UsageDayActivity[];
	hourDistribution: UsageBucket[];
	stats: {
		activeDays: number;
		totalDaysWindow: number;
		dailyAverageActiveTokens: number;
		currentStreak: number;
		longestStreak: number;
		longestStreakRange?: string;
		mostActiveWeekday: string;
		mostActiveWeekdayShare: number;
		busiestHourLabel: string;
		busiestHourTokens: number;
		topHoursShare: number;
		topHoursRangeLabel: string;
		quietestHourLabel: string;
		mostActiveLabel: string;
	};
	costBasisNote: string;
	filesScanned: number;
	messageCount: number;
}
