"use client";

/**
 * 按天分组的对话时间线大纲（对话区右侧）：
 * 收起时是一列竖向胶囊/圆点，每一条对应「某一天」的对话（轮数越多胶囊越高）；
 * 悬停或点击展开该天的卡片（标题 + 日期时间段 + 轮数 + 当天各轮对话时间与首句列表），
 * 点击卡片内任意一轮即可平滑跳转。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n, type Dict, type Lang } from "@/i18n";
import { promptTitleText } from "@/lib/chat/skill-expansion";
import type { WebMessage } from "@/lib/types";

export interface OutlineTurn {
	key: string;
	userIndex: number;
	assistantIndexes: number[];
	extraIndexes: number[];
	noticeIndex?: number;
}

interface DayTurnItem {
	key: string;
	turnIndex: number;
	messageId?: string;
	el?: HTMLElement;
	timestamp?: number;
	timeLabel: string;
	text: string;
}

interface DayGroup {
	key: string;
	title: string;
	dateLabel: string;
	timeRange: string;
	subtitle: string;
	turns: DayTurnItem[];
}

const WEEKDAYS: Record<Lang, readonly string[]> = {
	zh: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
	"zh-Hant": ["週日", "週一", "週二", "週三", "週四", "週五", "週六"],
	en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
	ja: ["日", "月", "火", "水", "木", "金", "土"],
	ru: ["вс", "пн", "вт", "ср", "чт", "пт", "сб"],
};

const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const RU_MONTHS = ["янв.", "февр.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сент.", "окт.", "нояб.", "дек."] as const;

function dayKeyOf(timestamp: number): string {
	const d = new Date(timestamp);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatClock(timestamp: number): string {
	const d = new Date(timestamp);
	return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function formatDayDate(timestamp: number, lang: Lang, nowYear: number): string {
	const d = new Date(timestamp);
	const y = d.getFullYear();
	const m = d.getMonth() + 1;
	const day = d.getDate();
	const w = WEEKDAYS[lang][d.getDay()];
	if (lang === "zh" || lang === "zh-Hant") {
		return y === nowYear ? `${m}月${day}日${w}` : `${y}年${m}月${day}日${w}`;
	}
	if (lang === "ja") {
		return y === nowYear ? `${m}月${day}日(${w})` : `${y}年${m}月${day}日(${w})`;
	}
	if (lang === "ru") {
		const month = RU_MONTHS[d.getMonth()];
		return y === nowYear ? `${w}, ${day} ${month}` : `${w}, ${day} ${month} ${y}`;
	}
	const month = EN_MONTHS[d.getMonth()];
	return y === nowYear ? `${w}, ${month} ${day}` : `${w}, ${month} ${day}, ${y}`;
}

function pillHeight(turnCount: number): number {
	if (turnCount <= 1) return 4;
	if (turnCount <= 3) return 8;
	if (turnCount <= 7) return 12;
	return 16;
}

function messageText(message: WebMessage): string {
	return message.content
		.filter((c): c is { type: "text"; text: string } => c.type === "text" && typeof c.text === "string")
		.map((c) => c.text)
		.join("\n");
}

function firstTimestampInTurn(turn: OutlineTurn, messages: WebMessage[]): number | undefined {
	const indexes = [turn.userIndex, ...turn.extraIndexes, ...turn.assistantIndexes].filter((idx) => idx >= 0);
	for (const idx of indexes) {
		const ts = messages[idx]?.timestamp;
		if (typeof ts === "number" && Number.isFinite(ts)) return ts;
	}
	return undefined;
}

function buildGroupsFromTurns(turns: DayTurnItem[], lang: Lang, t: Dict): DayGroup[] {
	if (!turns.length) return [];
	const nowYear = new Date().getFullYear();
	const groups: Array<{ key: string; sampleTs?: number; turns: DayTurnItem[] }> = [];
	const byKey = new Map<string, number>();

	for (const item of turns) {
		const key = item.timestamp !== undefined ? dayKeyOf(item.timestamp) : "undated";
		const existing = byKey.get(key);
		if (existing !== undefined) {
			groups[existing].turns.push(item);
		} else {
			byKey.set(key, groups.length);
			groups.push({ key, sampleTs: item.timestamp, turns: [item] });
		}
	}

	return groups.map((group) => {
		const count = group.turns.length;
		const countLabel = (count === 1 ? t.outlineTurnsOne : t.outlineTurnsMany).replace("{n}", String(count));
		const dateLabel = group.sampleTs !== undefined ? formatDayDate(group.sampleTs, lang, nowYear) : t.outlineUnknownDay;
		const dated = group.turns.filter((item) => item.timeLabel);
		const firstClock = dated[0]?.timeLabel ?? "";
		const lastClock = dated[dated.length - 1]?.timeLabel ?? "";
		const timeRange = firstClock && lastClock ? (firstClock === lastClock ? firstClock : `${firstClock} – ${lastClock}`) : "";
		const dateAndTime = [dateLabel, timeRange].filter(Boolean).join(", ");
		const subtitle = `${dateAndTime} · ${countLabel}`;
		const title = group.turns.find((item) => item.text.length >= 6 && item.text !== t.outlineImagePrompt)?.text ?? group.turns[0].text;
		return {
			key: group.key,
			title,
			dateLabel,
			timeRange,
			subtitle,
			turns: group.turns,
		};
	});
}

function findTurnElement(root: HTMLElement, turn: DayTurnItem): HTMLElement | null {
	if (turn.el?.isConnected) return turn.el;
	let el: HTMLElement | null = null;
	if (turn.messageId) {
		if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
			el = root.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(turn.messageId)}"]`);
		} else {
			for (const node of root.querySelectorAll<HTMLElement>("[data-message-id]")) {
				if (node.dataset.messageId === turn.messageId) {
					el = node;
					break;
				}
			}
		}
	}
	el ??= root.querySelector<HTMLElement>(`[data-turn-slot="${turn.turnIndex}"]`);
	if (el) turn.el = el;
	return el;
}

function isTouchEnvironment(): boolean {
	return typeof window !== "undefined" && Boolean(window.matchMedia?.("(hover: none), (pointer: coarse)").matches);
}

interface OutlineRailProps {
	scrollRef: React.RefObject<HTMLDivElement | null>;
	revision: string;
	messages?: WebMessage[];
	turns?: OutlineTurn[];
	hasEarlier?: boolean;
	loadingEarlier?: boolean;
	onLoadEarlier?: () => void;
}

function outlineRailPropsEqual(prev: OutlineRailProps, next: OutlineRailProps): boolean {
	if (
		prev.scrollRef !== next.scrollRef ||
		prev.revision !== next.revision ||
		prev.hasEarlier !== next.hasEarlier ||
		prev.loadingEarlier !== next.loadingEarlier ||
		prev.onLoadEarlier !== next.onLoadEarlier
	) return false;
	if (prev.messages === next.messages && prev.turns === next.turns) return true;
	const prevMessages = prev.messages;
	const nextMessages = next.messages;
	const prevTurns = prev.turns;
	const nextTurns = next.turns;
	if (!prevMessages || !nextMessages || !prevTurns || !nextTurns) return false;
	if (prevTurns.length !== nextTurns.length) return false;
	// 流式输出期间助手文本每帧更新，但大纲只看各回合的用户消息、bash 命令与时间起点；
	// 这些条目身份不变时直接跳过整棵大纲重渲染与滚动监听重建。
	for (let i = 0; i < prevTurns.length; i += 1) {
		const pt: OutlineTurn = prevTurns[i];
		const nt: OutlineTurn = nextTurns[i];
		if (pt.key !== nt.key || pt.userIndex !== nt.userIndex || pt.noticeIndex !== nt.noticeIndex) return false;
		if (pt.noticeIndex !== undefined) continue;
		if (pt.userIndex >= 0) {
			const pm = prevMessages[pt.userIndex];
			const nm = nextMessages[nt.userIndex];
			if (pm !== nm) return false;
			if (typeof pm?.timestamp !== "number" || !Number.isFinite(pm.timestamp)) {
				if (firstTimestampInTurn(pt, prevMessages) !== firstTimestampInTurn(nt, nextMessages)) return false;
			}
		} else {
			const pBash = pt.extraIndexes.find((idx) => prevMessages[idx]?.role === "bashExecution");
			const nBash = nt.extraIndexes.find((idx) => nextMessages[idx]?.role === "bashExecution");
			if (pBash !== nBash) return false;
			if (pBash !== undefined && prevMessages[pBash] !== nextMessages[pBash]) return false;
		}
	}
	return true;
}

function OutlineRailImpl({
	scrollRef,
	revision,
	messages,
	turns,
	hasEarlier = false,
	loadingEarlier = false,
	onLoadEarlier,
}: OutlineRailProps) {
	const { t, lang } = useI18n();
	const [domDays, setDomDays] = useState<DayGroup[]>([]);
	const [activeDay, setActiveDay] = useState(0);
	const [activeTurnKey, setActiveTurnKey] = useState<string | null>(null);
	const [hoveredDay, setHoveredDay] = useState<number | null>(null);
	const [open, setOpen] = useState(false);
	const listRef = useRef<HTMLDivElement>(null);
	const railRef = useRef<HTMLDivElement>(null);
	const dayBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const prevPreviewDayRef = useRef<number | null>(null);

	const messageDays = useMemo<DayGroup[] | null>(() => {
		if (!messages) return null;
		const resolvedTurns: OutlineTurn[] = turns ?? messages.flatMap((m, i) => (
			m.role === "user"
				? [{ key: `u${i}`, userIndex: i, assistantIndexes: [], extraIndexes: [] }]
				: []
		));
		const items: DayTurnItem[] = [];
		let lastKnownTs: number | undefined;
		resolvedTurns.forEach((turn, turnIndex) => {
			if (turn.noticeIndex !== undefined) return;
			if (turn.userIndex >= 0) {
				const msg = messages[turn.userIndex];
				if (!msg) return;
				const rawText = messageText(msg);
				const cleanText = promptTitleText(rawText).replace(/\s+/g, " ").trim();
				const hasImage = msg.content.some((c) => c.type === "image");
				const text = cleanText || (hasImage ? t.outlineImagePrompt : "");
				if (!text) return;
				const ts = firstTimestampInTurn(turn, messages) ?? lastKnownTs;
				if (ts !== undefined) lastKnownTs = ts;
				items.push({
					key: turn.key,
					turnIndex,
					messageId: msg.id,
					timestamp: ts,
					timeLabel: ts !== undefined ? formatClock(ts) : "",
					text,
				});
				return;
			}
			const bashIdx = turn.extraIndexes.find((idx) => messages[idx]?.role === "bashExecution");
			if (bashIdx !== undefined) {
				const bashMsg = messages[bashIdx];
				const cmd = (bashMsg?.bash?.command ?? "").replace(/\s+/g, " ").trim();
				if (!cmd) return;
				const ts = bashMsg.timestamp ?? lastKnownTs;
				if (ts !== undefined) lastKnownTs = ts;
				items.push({
					key: turn.key,
					turnIndex,
					messageId: bashMsg.id,
					timestamp: ts,
					timeLabel: ts !== undefined ? formatClock(ts) : "",
					text: `! ${cmd}`,
				});
			}
		});
		return buildGroupsFromTurns(items, lang, t);
	}, [lang, messages, t, turns]);

	// 当未传入 messages（独立渲染/DOM 测试场景）时回退读取 DOM 用户消息
	const collectDom = useCallback(() => {
		if (messages) return;
		const root = scrollRef.current;
		if (!root) return;
		const items: DayTurnItem[] = [];
		const nodes = root.querySelectorAll<HTMLElement>('[data-role="user"]');
		let idx = 0;
		for (const node of nodes) {
			const bubble = node.querySelector<HTMLElement>(".msg-user-bubble") ?? node;
			const text = (bubble.textContent ?? "").replace(/\s+/g, " ").trim();
			if (!text) continue;
			const rawTs = node.dataset.timestamp ? Number(node.dataset.timestamp) : NaN;
			const ts = Number.isFinite(rawTs) ? rawTs : undefined;
			items.push({
				key: `dom-${idx}`,
				turnIndex: idx,
				messageId: node.dataset.messageId,
				el: node,
				timestamp: ts,
				timeLabel: ts !== undefined ? formatClock(ts) : "",
				text,
			});
			idx += 1;
		}
		setDomDays(buildGroupsFromTurns(items, lang, t));
	}, [lang, messages, scrollRef, t]);

	useEffect(() => {
		if (messages) return;
		const timer = setTimeout(collectDom, revision.endsWith(":1") ? 400 : 0);
		return () => clearTimeout(timer);
	}, [collectDom, messages, revision]);

	useEffect(() => {
		if (messages) return;
		const root = scrollRef.current;
		if (!root) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const observer = new MutationObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(collectDom, 300);
		});
		observer.observe(root, { childList: true, subtree: true });
		return () => {
			observer.disconnect();
			clearTimeout(timer);
		};
	}, [collectDom, messages, scrollRef]);

	const days = messageDays ?? domDays;
	const totalTurns = useMemo(() => days.reduce((sum, d) => sum + d.turns.length, 0), [days]);

	// 随滚动高亮当前所在的日期与对话轮次（缓存已连接节点 + 二分查找，避免每帧 O(N²) DOM 扫描与全量重排）
	useEffect(() => {
		const root = scrollRef.current;
		if (!root || !days.length) return;
		const entries: Array<{ dayIndex: number; item: DayTurnItem }> = [];
		for (let d = 0; d < days.length; d += 1) {
			for (const item of days[d].turns) entries.push({ dayIndex: d, item });
		}
		if (!entries.length) return;
		const resolveElements = (): Array<{ dayIndex: number; item: DayTurnItem; el: HTMLElement }> => {
			let missing = false;
			for (const entry of entries) {
				if (!entry.item.el?.isConnected) {
					missing = true;
					break;
				}
			}
			if (missing) {
				const byMessageId = new Map<string, HTMLElement>();
				for (const el of root.querySelectorAll<HTMLElement>("[data-message-id]")) {
					const id = el.dataset.messageId;
					if (id && !byMessageId.has(id)) byMessageId.set(id, el);
				}
				const bySlot = new Map<string, HTMLElement>();
				for (const el of root.querySelectorAll<HTMLElement>("[data-turn-slot]")) {
					const slot = el.dataset.turnSlot;
					if (slot) bySlot.set(slot, el);
				}
				for (const entry of entries) {
					if (entry.item.el?.isConnected) continue;
					const found = (entry.item.messageId ? byMessageId.get(entry.item.messageId) : undefined)
						?? bySlot.get(String(entry.item.turnIndex));
					if (found) entry.item.el = found;
				}
			}
			const connected: Array<{ dayIndex: number; item: DayTurnItem; el: HTMLElement }> = [];
			for (const entry of entries) {
				if (entry.item.el?.isConnected) connected.push({ dayIndex: entry.dayIndex, item: entry.item, el: entry.item.el });
			}
			return connected;
		};
		let frame = 0;
		const update = () => {
			frame = 0;
			const connected = resolveElements();
			if (!connected.length) {
				setActiveDay(0);
				setActiveTurnKey(days[0]?.turns[0]?.key ?? null);
				return;
			}
			const threshold = root.getBoundingClientRect().top + 80;
			let lo = 0;
			let hi = connected.length - 1;
			let best = -1;
			while (lo <= hi) {
				const mid = (lo + hi) >> 1;
				if (connected[mid].el.getBoundingClientRect().top <= threshold) {
					best = mid;
					lo = mid + 1;
				} else {
					hi = mid - 1;
				}
			}
			if (best >= 0) {
				setActiveDay(connected[best].dayIndex);
				setActiveTurnKey(connected[best].item.key);
			} else {
				setActiveDay(0);
				setActiveTurnKey(days[0]?.turns[0]?.key ?? null);
			}
		};
		const onScroll = () => {
			if (!frame) frame = requestAnimationFrame(update);
		};
		update();
		root.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			root.removeEventListener("scroll", onScroll);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [days, revision, scrollRef]);

	const clampedActiveDay = Math.min(Math.max(0, activeDay), Math.max(0, days.length - 1));
	const previewDayIndex = Math.min(Math.max(0, hoveredDay ?? clampedActiveDay), Math.max(0, days.length - 1));
	const previewDay = days[previewDayIndex];

	// 切换预览天时同步列表滚动位置（当前天滚到可视区，别的天回到顶部）
	useEffect(() => {
		if (!open) {
			prevPreviewDayRef.current = null;
			return;
		}
		const list = listRef.current;
		if (!list) return;
		if (previewDayIndex === clampedActiveDay) {
			list.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
		} else if (prevPreviewDayRef.current !== previewDayIndex) {
			list.scrollTop = 0;
		}
		prevPreviewDayRef.current = previewDayIndex;
	}, [open, previewDayIndex, clampedActiveDay]);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: PointerEvent) => {
			if (event.target instanceof Node && railRef.current?.contains(event.target)) return;
			setOpen(false);
			setHoveredDay(null);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpen(false);
				setHoveredDay(null);
			}
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [open]);

	if (totalTurns < 2 && days.length < 2) return null;

	const jumpToTurn = (dayIndex: number, turn: DayTurnItem) => {
		const root = scrollRef.current;
		if (!root) return;
		const el = findTurnElement(root, turn);
		if (!el) return;
		const top = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - 16;
		root.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
		setActiveDay(dayIndex);
		setActiveTurnKey(turn.key);
		if (isTouchEnvironment()) {
			setOpen(false);
			setHoveredDay(null);
		}
	};

	return (
		<div
			ref={railRef}
			className="outline-rail absolute right-2 top-1/2 z-20 flex -translate-y-1/2 items-center"
			onMouseLeave={() => {
				setOpen(false);
				setHoveredDay(null);
			}}
			aria-label={t.outline}
		>
			{open && previewDay && (
				<div className="absolute right-full top-1/2 -translate-y-1/2 pr-2.5">
					<div
						className="outline-day-popover flex max-h-[70vh] w-[310px] max-w-[calc(100vw-48px)] flex-col overflow-hidden"
						role="region"
						aria-label={previewDay.dateLabel}
						style={{
							background: "var(--dsw-glass-popover)",
							border: "1px solid var(--dsw-border-l2)",
							borderRadius: 14,
							boxShadow: "var(--dsw-elevation-panel)",
						}}
					>
						{hasEarlier && onLoadEarlier && (
							<button
								type="button"
								className="w-full border-b px-3.5 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[var(--dsw-hover)] disabled:opacity-50"
								style={{ borderColor: "var(--dsw-border-l1)", color: "var(--dsw-accent)" }}
								disabled={loadingEarlier}
								onClick={onLoadEarlier}
							>
								{loadingEarlier ? t.loadingEarlierMessages : `↑ ${t.outlineLoadEarlier}`}
							</button>
						)}
						<div className="flex-none px-3.5 pb-2 pt-3">
							<div
								className="line-clamp-2"
								style={{
									fontSize: 15,
									fontWeight: 600,
									lineHeight: "21px",
									color: "var(--dsw-label-primary)",
								}}
								title={previewDay.title}
							>
								{previewDay.title}
							</div>
							<div
								className="mt-1 truncate"
								style={{
									fontSize: 12,
									lineHeight: "17px",
									color: "var(--dsw-label-caption)",
								}}
							>
								{previewDay.subtitle}
							</div>
						</div>
						<div ref={listRef} className="outline-day-list min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
							{previewDay.turns.map((item) => {
								const isCurrent = item.key === activeTurnKey;
								return (
									<button
										key={item.key}
										type="button"
										data-active={isCurrent}
										className="outline-day-turn flex w-full items-baseline gap-2.5 rounded-lg px-2 py-1 text-left transition-colors"
										style={{
											background: isCurrent ? "var(--dsw-accent-soft)" : "transparent",
											color: isCurrent ? "var(--dsw-accent)" : "var(--dsw-label-secondary)",
										}}
										title={item.text}
										onClick={() => jumpToTurn(previewDayIndex, item)}
									>
										{item.timeLabel && (
											<span
												className="w-[38px] flex-none text-right tabular-nums"
												style={{
													fontSize: 12,
													lineHeight: "20px",
													color: isCurrent ? "var(--dsw-accent)" : "var(--dsw-label-caption)",
												}}
											>
												{item.timeLabel}
											</span>
										)}
										<span
											className="min-w-0 flex-1 truncate"
											style={{
												fontSize: 13,
												lineHeight: "20px",
												fontWeight: isCurrent ? 500 : 400,
											}}
										>
											{item.text}
										</span>
									</button>
								);
							})}
						</div>
					</div>
				</div>
			)}
			<div
				className="outline-rail-trigger flex max-h-[70vh] flex-col items-center overflow-y-auto py-1.5 pl-2 pr-0.5"
				role="group"
				aria-label={t.outlineToggle}
			>
				{days.map((day, i) => {
					const isPreview = open && previewDayIndex === i;
					const isActive = i === clampedActiveDay;
					const count = day.turns.length;
					const countLabel = (count === 1 ? t.outlineTurnsOne : t.outlineTurnsMany).replace("{n}", String(count));
					return (
						<button
							key={day.key}
							ref={(el) => { dayBtnRefs.current[i] = el; }}
							type="button"
							className="outline-day-btn"
							data-day-key={day.key}
							data-active={isActive}
							aria-label={`${day.dateLabel} · ${countLabel}`}
							aria-expanded={isPreview}
							title={`${day.dateLabel} · ${countLabel}`}
							onMouseEnter={() => {
								setHoveredDay(i);
								setOpen(true);
							}}
							onFocus={(e) => {
								try {
									if (!e.currentTarget.matches(":focus-visible")) return;
								} catch {
									/* ignore selector fallback */
								}
								setHoveredDay(i);
								setOpen(true);
							}}
							onClick={() => {
								if (isTouchEnvironment() && (!open || previewDayIndex !== i)) {
									setHoveredDay(i);
									setOpen(true);
									return;
								}
								jumpToTurn(i, day.turns[0]);
							}}
							onKeyDown={(e) => {
								if (e.key === "ArrowDown") {
									e.preventDefault();
									const next = Math.min(days.length - 1, i + 1);
									dayBtnRefs.current[next]?.focus();
								} else if (e.key === "ArrowUp") {
									e.preventDefault();
									const prev = Math.max(0, i - 1);
									dayBtnRefs.current[prev]?.focus();
								}
							}}
						>
							<span
								aria-hidden
								className="outline-day-pill"
								style={{
									width: isPreview ? 5 : 4,
									height: pillHeight(count),
									background: isPreview
										? "var(--dsw-accent)"
										: isActive
											? (open && previewDayIndex !== i ? "color-mix(in srgb, var(--dsw-accent) 55%, var(--dsw-border-l4))" : "var(--dsw-accent)")
											: "var(--dsw-border-l4)",
								}}
							/>
						</button>
					);
				})}
			</div>
		</div>
	);
}

export const OutlineRail = memo(OutlineRailImpl, outlineRailPropsEqual);
