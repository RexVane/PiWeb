/**
 * 会话自动归档：定时把长期没有活动的会话归档。只归档，从不删除文件。
 *
 * 策略与归档状态都记在 PiWeb 自己的 web-workspaces.json 里，不碰 pi 的任何文件与内部实现。
 * 扫描只由定时器和「改动策略」触发，绝不放进 GET 处理器：读接口永远不写注册表。
 */
import { getLoadedActiveStatus, releaseLoadedSessionForArchive } from "./active-session-registry";
import { listSessions } from "./session-reader";
import { archiveInactiveSessions, getAutoArchivePolicy, selectAutoArchiveCandidates } from "./workspace-store";

/** 两次扫描之间的间隔；开关打开或改动保留时长时会立即额外扫一轮。 */
export const AUTO_ARCHIVE_SCAN_INTERVAL_MS = 5 * 60 * 1000;
/** 启动后先让首屏就绪，再做第一轮扫描。 */
export const AUTO_ARCHIVE_FIRST_SCAN_DELAY_MS = 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

async function scanOnce(now: number): Promise<string[]> {
	const policy = await getAutoArchivePolicy();
	// 没开启就到此为止：不扫会话目录，也不取写锁。
	if (!policy.enabled) return [];
	const cutoff = now - policy.olderThanDays * DAY_MS;
	const stale = (await listSessions()).filter((session) => Date.parse(session.modified) < cutoff);
	// 只读预筛：已归档 / 已置顶 / 刚手动恢复的会话连收工都不必做。
	const candidates = await selectAutoArchiveCandidates(stale, { olderThanDays: policy.olderThanDays, now });
	if (!candidates.length) return [];
	// 已加载的候选会话先让它收工；正在跑或有人开着的，这一轮先放过。
	const active = getLoadedActiveStatus();
	const skipped = new Set<string>();
	for (const session of candidates) {
		if (active[session.path]?.streaming || !(await releaseLoadedSessionForArchive(session.path))) skipped.add(session.path);
	}
	const archived = await archiveInactiveSessions(candidates, {
		olderThanDays: policy.olderThanDays,
		now,
		isActive: (sessionPath) => skipped.has(sessionPath),
	});
	if (archived.length) console.log(`[piweb] 自动归档了 ${archived.length} 个超过 ${policy.olderThanDays} 天没有活动的会话`);
	return archived;
}

let scanning: Promise<string[]> | null = null;
let followUp = false;

/**
 * 跑一轮自动归档，返回这一轮归档的会话路径。
 * 同一时刻只有一轮在跑：扫描期间又有人要求扫描（比如刚改了保留时长），等当前这轮结束后补扫一轮。
 */
export function runAutoArchiveScan(now = Date.now()): Promise<string[]> {
	if (scanning) {
		followUp = true;
		return scanning;
	}
	scanning = (async () => {
		let archived: string[] = [];
		do {
			followUp = false;
			archived = await scanOnce(now);
		} while (followUp);
		return archived;
	})().finally(() => {
		scanning = null;
	});
	return scanning;
}

interface AutoArchiveScheduler {
	first: ReturnType<typeof setTimeout>;
	repeat?: ReturnType<typeof setInterval>;
}

/** 启动定时扫描。可重复调用：开发模式热重载会重新求值本模块，定时器不能一份份叠加。 */
export function ensureAutoArchiveScheduler(): void {
	const store = globalThis as typeof globalThis & { __piWebAutoArchive?: AutoArchiveScheduler };
	if (store.__piWebAutoArchive) return;
	const scan = () => {
		void runAutoArchiveScan().catch((error) => {
			console.warn(`[piweb] 自动归档扫描失败：${error instanceof Error ? error.message : String(error)}`);
		});
	};
	const scheduler: AutoArchiveScheduler = {
		first: setTimeout(() => {
			scan();
			scheduler.repeat = setInterval(scan, AUTO_ARCHIVE_SCAN_INTERVAL_MS);
			scheduler.repeat.unref?.();
		}, AUTO_ARCHIVE_FIRST_SCAN_DELAY_MS),
	};
	scheduler.first.unref?.();
	store.__piWebAutoArchive = scheduler;
}
