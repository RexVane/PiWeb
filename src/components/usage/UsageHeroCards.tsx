"use client";

import type { UsageStatsPayload } from "@/lib/contracts/kettu-refresh";
import { fill, type UsageDict } from "@/i18n-usage";
import { formatCompactNumber, formatUsd, type CompactLang } from "@/lib/usage-stats-shared";
import { LineChartIcon } from "./UsageIcons";
import { MiniBars } from "./UsageSparkline";
import styles from "./UsageWorkspaceView.module.css";

export interface UsageStatsHeroCardProps {
	payload: UsageStatsPayload;
	t: UsageDict;
	lang: CompactLang;
}

/** 行 1 左侧「用量统计」大卡：今天的 token、近 30 天概览与近 30 天每日 token 迷你柱。 */
export function UsageStatsHeroCard({ payload, t, lang }: UsageStatsHeroCardProps) {
	const last30Tokens = payload.activityDaily.slice(-30).map((day) => day.tokens);
	const unpriced = (payload.last30DaysUnpricedTokens ?? 0) > 0;
	return (
		<section className={styles.heroCard} aria-labelledby="usage-stats-hero-title" data-testid="usage-stats-hero">
			<div className={styles.cardTitleRow}>
				<h2 id="usage-stats-hero-title" className={styles.cardTitle}>
					<LineChartIcon size={15} className={styles.cardTitleIcon} />
					{t.uStatsTitle}
				</h2>
			</div>
			<div className={styles.heroBody}>
				<div className={styles.heroMain}>
					<div className={styles.heroValueRow}>
						<span className={styles.heroValue} data-testid="usage-hero-today">
							{formatCompactNumber(payload.heroTodayTokens, lang)}
						</span>
						<span className={styles.heroUnit}>{t.uTodayTokens}</span>
					</div>
					<div className={styles.heroFoot} data-testid="usage-hero-month">
						{fill(unpriced && !payload.last30DaysCost ? t.uLast30Tokens : t.uLast30Days, {
							tokens: formatCompactNumber(payload.last30DaysTokens, lang),
							cost: formatUsd(payload.last30DaysCost),
						})}
						{unpriced && <span> · {payload.last30DaysCost ? t.uPartiallyPriced : t.uUnpriced}</span>}
					</div>
				</div>
				<MiniBars values={last30Tokens} width={180} height={44} gap={2.4} className={styles.sparkBars} data-testid="usage-hero-spark" />
			</div>
		</section>
	);
}
