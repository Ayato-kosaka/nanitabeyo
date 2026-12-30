import type { DayFacts, DiscoveryDay, ReservationReport } from "@shared/contracts/analytics";
import type { FactMetric, Span } from "@shared/domain/analytics";
import { dayOfWeek } from "@shared/domain/serviceDate";
import type { Locale } from "../../lib/i18n";
import { formatDate, weekdayNames } from "../../lib/time";
import { shortDay, spanText } from "./format";
import { discoveryOf, factOf, type DiscoveryMetric } from "./metrics";
import { groupDays, type ChartUnit } from "./period";

/** グラフと表の 1 点。1 日・1 週・1 か月のどれか */
export type TrendPoint = {
	key: string;
	/** 横軸の上段（日付・時）と下段（曜日） */
	label: string;
	subLabel?: string;
	/** ツールチップと表の見出し */
	title: string;
	value: number | null;
	past: number | null;
	/** 比べる側の日付。過去の値の横に出す */
	pastTitle?: string;
	isClosed?: boolean;
	isWeekend?: boolean;
};

type Dated = { date: string; isClosed?: boolean };
function pointsOf<T extends Dated>(
	days: readonly T[],
	previous: readonly T[] | null,
	unit: ChartUnit,
	locale: Locale,
	valueOf: (days: readonly T[]) => number | null,
	monthLabel: (month: number) => string,
	weekLabel: (day: string) => string,
	since: string | null = null,
): TrendPoint[] {
	const past = previous && groupDays(previous, unit);
	return groupDays(days, unit).map((group, index) => {
		const first = group[0]!;
		const last = group.at(-1)!;
		const before = past?.[index];
		const rangeOf = (from: Dated, to: Dated) =>
			unit === "day" ? formatDate(from.date, locale) : spanText({ from: from.date, to: to.date }, locale);
		const weekday = dayOfWeek(first.date);
		return {
			key: first.date,
			label:
				unit === "month"
					? monthLabel(Number(first.date.slice(5, 7)))
					: unit === "week"
						? weekLabel(shortDay(first.date))
						: shortDay(first.date),
			subLabel: unit === "day" ? weekdayNames(locale)[weekday] : undefined,
			title: rangeOf(first, last),
			// 台帳を使い始める前は «0» ではなく «記録なし»
			value: since !== null && last.date < since ? null : valueOf(group),
			past: before ? valueOf(before) : null,
			pastTitle: before && rangeOf(before[0]!, before.at(-1)!),
			isClosed: unit === "day" && first.isClosed,
			isWeekend: unit === "day" && (weekday === 0 || weekday === 6),
		};
	});
}

export type SeriesLabels = { month: (month: number) => string; week: (day: string) => string };
export const factPoints = (
	metric: FactMetric,
	days: readonly DayFacts[],
	previous: readonly DayFacts[] | null,
	unit: ChartUnit,
	locale: Locale,
	labels: SeriesLabels,
	/** 予約の記録が始まった日 */
	since: string | null,
) => pointsOf(days, previous, unit, locale, (group) => factOf(metric, group), labels.month, labels.week, since);
export const discoveryPoints = (
	metric: DiscoveryMetric,
	days: readonly DiscoveryDay[],
	previous: readonly DiscoveryDay[] | null,
	unit: ChartUnit,
	locale: Locale,
	labels: SeriesLabels,
) => pointsOf(days, previous, unit, locale, (group) => discoveryOf(metric, group), labels.month, labels.week);

/** 満席で断った組と、ほかの予約の席を移して受けた組の推移（#2303） */
export const seatingPoints = (
	key: "declined" | "moved",
	days: ReservationReport["seatingDays"],
	unit: ChartUnit,
	locale: Locale,
	labels: SeriesLabels,
	since: string | null,
) =>
	pointsOf(
		days,
		null,
		unit,
		locale,
		(group) => group.reduce((total, day) => total + day[key], 0),
		labels.month,
		labels.week,
		since,
	);

export const spanOf = (days: readonly { date: string }[]): Span => ({ from: days[0]!.date, to: days.at(-1)!.date });
