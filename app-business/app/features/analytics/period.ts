import { MAX_ANALYTICS_DAYS } from "@shared/contracts/analytics";
import { daysIn, type Compare, type Span } from "@shared/domain/analytics";
import { addDays } from "@shared/domain/serviceDate";

/**
 * #2194 分析の期間。どれも昨日で終わる。
 *
 * 【設計】«直近 30 日» を選ばせない。曜日の数がそろわず、前の期間と比べると «週末が 1 回多いだけ» の差が出る。
 */
export const PERIOD_PRESETS = ["weeks4", "weeks13", "last_month", "this_month"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

/** 今月は、月の初日にはまだ 1 日も終わっていないので null */
export function presetSpan(preset: PeriodPreset, today: string): Span | null {
	const yesterday = addDays(today, -1);
	const monthStart = `${today.slice(0, 7)}-01`;
	switch (preset) {
		case "weeks4":
			return { from: addDays(yesterday, -27), to: yesterday };
		case "weeks13":
			return { from: addDays(yesterday, -90), to: yesterday };
		case "last_month": {
			const to = addDays(monthStart, -1);
			return { from: `${to.slice(0, 7)}-01`, to };
		}
		case "this_month":
			return monthStart > yesterday ? null : { from: monthStart, to: yesterday };
	}
}

export type Period = Span & { preset: PeriodPreset | null };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * URL の期間。`range` は «直近 4 週間» などの名前で持ち、翌日に開いても昨日までになる。
 * 読めない・順番が逆・長すぎる・まだ来ていない日は、直近 4 週間として開く。
 */
export function periodFrom(params: URLSearchParams, today: string): Period {
	const from = params.get("from") ?? "";
	const to = params.get("to") ?? "";
	const isUsable = DATE.test(from) && DATE.test(to) && from <= to && to < today;
	if (isUsable && daysIn({ from, to }) <= MAX_ANALYTICS_DAYS) return { from, to, preset: null };
	const preset = PERIOD_PRESETS.find((name) => name === params.get("range")) ?? "weeks4";
	const span = presetSpan(preset, today);
	return span ? { ...span, preset } : { ...presetSpan("weeks4", today)!, preset: "weeks4" };
}

/** 画面で選ぶ比較の対象 */
export const COMPARE_CHOICES = ["previous", "last_year", "none"] as const;
export type CompareChoice = (typeof COMPARE_CHOICES)[number];
export const compareFrom = (params: URLSearchParams): CompareChoice =>
	COMPARE_CHOICES.find((choice) => choice === params.get("compare")) ?? "previous";
/** «先月» «今月» の前の期間は、前の月にする（日数の違う月どうしを、日付の並びで比べる） */
export const compareFor = (choice: CompareChoice, preset: PeriodPreset | null): Compare =>
	choice === "previous" && (preset === "last_month" || preset === "this_month") ? "previous_month" : choice;

export const CHART_UNITS = ["day", "week", "month"] as const;
export type ChartUnit = (typeof CHART_UNITS)[number];
/** 日ごとに見ると 1 組の増減で大きく動く指標（率と、件数の少ないもの）は、週から始める */
export function defaultUnit(days: number, isSparse: boolean): ChartUnit {
	if (days > 62) return "week";
	return isSparse && days >= 14 ? "week" : "day";
}

/** 週は末尾から 7 日ごと（端数の日は、いちばん古い側に寄せる）。月は暦の月 */
export function groupDays<T extends { date: string }>(days: readonly T[], unit: ChartUnit): T[][] {
	if (unit === "day") return days.map((day) => [day]);
	const groups: T[][] = [];
	if (unit === "week") {
		for (let end = days.length; end > 0; end -= 7) groups.unshift(days.slice(Math.max(0, end - 7), end));
		return groups;
	}
	for (const day of days) {
		const last = groups.at(-1);
		if (last?.[0]?.date.slice(0, 7) === day.date.slice(0, 7)) last.push(day);
		else groups.push([day]);
	}
	return groups;
}
