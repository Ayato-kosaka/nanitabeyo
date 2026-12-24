import type { CalendarDay, CalendarEntry } from "@shared/contracts/stores";
import { addDays, dayOfWeek } from "@shared/domain/serviceDate";
import { formatSlot } from "@shared/domain/storeHours";
import { cx } from "../../../lib/cx";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatMonth, weekdayNames } from "../../../lib/time";
import { holidayMessages } from "./messages";

/** 1 か月。日ごとに «休み・時間の変更・受付の停止» と予約の組数を出す */
export function MonthTable({
	month,
	today,
	days,
	entries,
	onSelect,
}: {
	/** その月の 1 日 */
	month: string;
	today: string;
	days: ReadonlyMap<string, CalendarDay>;
	entries: ReadonlyMap<string, readonly CalendarEntry[]>;
	onSelect: (date: string) => void;
}) {
	const t = useT(holidayMessages);
	const locale = useLocale();
	const dates: string[] = [];
	for (let date = month; date.startsWith(month.slice(0, 7)); date = addDays(date, 1)) dates.push(date);
	return (
		<section aria-label={formatMonth(month, locale)} className="flex flex-col gap-1">
			<h3 className="text-section font-bold">{formatMonth(month, locale)}</h3>
			<div aria-hidden className="grid grid-cols-7 text-center text-sub font-semibold text-ink-3">
				{weekdayNames(locale).map((name) => (
					<span key={name}>{name}</span>
				))}
			</div>
			<div className="grid grid-cols-7 gap-0.5">
				{dates.map((date, index) => {
					const day = days.get(date);
					const kinds = new Set(entries.get(date)?.map((entry) => entry.kind));
					const isClosed = day !== undefined && day.hours.length === 0;
					const isExtraClosed = isClosed && day.isChanged;
					const isSpecial = !isClosed && Boolean(day?.isChanged);
					const isStopped = kinds.has("web_stop");
					const count = day?.reservations.count ?? 0;
					const isPast = date < today;
					const hours = isClosed ? t("markClosed") : (day?.hours.map(formatSlot).join("、") ?? "");
					return (
						<button
							key={date}
							type="button"
							disabled={isPast || !day}
							style={index === 0 ? { gridColumnStart: dayOfWeek(date) + 1 } : undefined}
							aria-current={date === today ? "date" : undefined}
							aria-label={t("dayLabel", {
								date: formatDate(date, locale),
								holiday: day?.holidayName ? ` ${day.holidayName}` : "",
								hours,
								groups: count > 0 ? ` ${t("groups", { n: count })}` : "",
							})}
							onClick={() => onSelect(date)}
							className={cx(
								"flex min-h-14 min-w-0 flex-col items-center gap-px rounded-m border border-transparent py-1 text-body",
								"hover-fine:border-line-input",
								isPast && "text-ink-disabled",
								isClosed && !isPast && "bg-surface-2 text-ink-3",
								isExtraClosed && !isPast && "border-line-input font-bold text-ink",
								isSpecial && !isPast && "border-line-input font-bold",
								date === today && "underline underline-offset-4",
							)}>
							<span className="flex items-center gap-0.5">
								{Number(date.slice(8))}
								{day?.holidayName && (
									<span aria-hidden className="text-sub font-semibold text-danger">
										祝
									</span>
								)}
							</span>
							{!isPast && (isClosed || isSpecial || isStopped) && (
								<span className={cx("text-sub leading-tight", isSpecial && "text-warn")}>
									{isClosed ? t("markClosed") : isSpecial ? t("markSpecial") : t("markStop")}
								</span>
							)}
							{!isPast && count > 0 && (
								<span className={cx("text-sub leading-tight", isExtraClosed ? "font-bold text-danger" : "text-ink-3")}>
									{t("groups", { n: count })}
								</span>
							)}
						</button>
					);
				})}
			</div>
		</section>
	);
}
