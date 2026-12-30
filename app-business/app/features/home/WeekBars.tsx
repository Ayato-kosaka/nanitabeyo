import type { UpcomingDay } from "@shared/contracts/analytics";
import { dayOfWeek } from "@shared/domain/serviceDate";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { weekdayNames } from "../../lib/time";
import { homeMessages } from "./messages";

const HEIGHT = 36;
type Week = { days: readonly UpcomingDay[]; weak: ReadonlySet<string> };
const topOf = (days: readonly UpcomingDay[]) => Math.max(1, ...days.map((day) => day.people));
const barClass = (isWeak: boolean) => cx("w-full rounded-t-[1px]", isWeak ? "bg-caution" : "bg-(--chart)");

/** カードの右の小さいグラフ。1 日 1 本。人数と日付はカレンダーと «おすすめの操作» にある */
export function WeekTrend({ days, weak }: Week) {
	const max = topOf(days);
	return (
		<span aria-hidden className="flex h-[22px] items-end justify-between border-b border-line-strong">
			{days.map((day) => (
				<span key={day.date} className="flex h-full w-[9px] items-end">
					{!day.isClosed && (
						<span style={{ height: `${(day.people / max) * 100}%` }} className={barClass(weak.has(day.date))} />
					)}
				</span>
			))}
		</span>
	);
}

/** 今後 7 日間の予約の人数。日付・曜日・人数を 1 日ずつ書き、休業日と予約の少ない日を区別する */
export function WeekBars({ days, weak }: Week) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const max = topOf(days);
	return (
		<ol aria-label={t("week")} className="flex w-full">
			{days.map((day) => (
				<li key={day.date} className="flex min-w-0 flex-1 flex-col items-center whitespace-nowrap">
					<span
						className={cx(
							"text-sub leading-[14px] tabular-nums",
							day.isClosed
								? "text-ink-3"
								: weak.has(day.date)
									? "font-bold text-caution-ink"
									: "font-medium text-ink-2",
						)}>
						{day.isClosed ? t("closedShort") : day.people}
					</span>
					<span
						aria-hidden
						style={{ height: HEIGHT }}
						className="mt-[3px] flex w-4 items-end border-b border-line-strong">
						{!day.isClosed && (
							<span style={{ height: `${(day.people / max) * 100}%` }} className={barClass(weak.has(day.date))} />
						)}
					</span>
					<span className="mt-1 text-sub leading-[14px] text-ink-3">
						{Number(day.date.slice(8))}
						{locale === "en" ? "" : weekdayNames(locale)[dayOfWeek(day.date)]}
					</span>
				</li>
			))}
		</ol>
	);
}
