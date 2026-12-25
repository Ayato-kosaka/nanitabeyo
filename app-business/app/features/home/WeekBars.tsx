import type { UpcomingDay } from "@shared/contracts/analytics";
import { dayOfWeek } from "@shared/domain/serviceDate";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { weekdayNames } from "../../lib/time";
import { homeMessages } from "./messages";

const HEIGHT = 22;

/** 今後 7 日間の予約の人数。日付・曜日・人数を 1 日ずつ書き、休業日と予約の少ない日を区別する */
export function WeekBars({ days, weak }: { days: readonly UpcomingDay[]; weak: ReadonlySet<string> }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const max = Math.max(1, ...days.map((day) => day.people));
	return (
		<ol aria-label={t("week")} className="flex w-full">
			{days.map((day) => (
				<li key={day.date} className="flex min-w-0 flex-1 flex-col items-center whitespace-nowrap">
					<span
						className={cx(
							"text-badge leading-[11px] tabular-nums",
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
						className="mt-[3px] flex w-3 items-end border-b border-line-strong">
						{!day.isClosed && (
							<span
								style={{ height: `${(day.people / max) * 100}%` }}
								className={cx("w-full rounded-t-[1px]", weak.has(day.date) ? "bg-caution" : "bg-(--chart)")}
							/>
						)}
					</span>
					<span className="mt-[3px] text-badge leading-[11px] text-ink-3">
						{Number(day.date.slice(8))}
						{locale === "en" ? "" : weekdayNames(locale)[dayOfWeek(day.date)]}
					</span>
				</li>
			))}
		</ol>
	);
}
