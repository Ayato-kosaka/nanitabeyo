import { MAX_ANALYTICS_DAYS } from "@shared/contracts/analytics";
import { daysIn, type Span } from "@shared/domain/analytics";
import { addDays } from "@shared/domain/serviceDate";

/**
 * #2194 分析の期間。どれも昨日で終わる。
 *
 * 【設計】«直近 30 日» を選ばせない。曜日の数がそろわず、前の期間と比べると «週末が 1 回多いだけ» の差が出る。
 */
export const PERIOD_PRESETS = ["weeks4", "weeks13", "lastMonth"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export function presetSpan(preset: PeriodPreset, today: string): Span {
	const yesterday = addDays(today, -1);
	if (preset === "lastMonth") {
		const to = addDays(`${today.slice(0, 7)}-01`, -1);
		return { from: `${to.slice(0, 7)}-01`, to };
	}
	return { from: addDays(yesterday, 1 - (preset === "weeks4" ? 28 : 91)), to: yesterday };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** URL の期間。読めない・順番が逆・長すぎる・まだ来ていない日は、直近 4 週間として開く */
export function spanFrom(params: URLSearchParams, today: string): Span {
	const from = params.get("from") ?? "";
	const to = params.get("to") ?? "";
	const isUsable = DATE.test(from) && DATE.test(to) && from <= to && to < today;
	return isUsable && daysIn({ from, to }) <= MAX_ANALYTICS_DAYS ? { from, to } : presetSpan("weeks4", today);
}

export const presetOf = (span: Span, today: string): PeriodPreset | null =>
	PERIOD_PRESETS.find((preset) => {
		const { from, to } = presetSpan(preset, today);
		return from === span.from && to === span.to;
	}) ?? null;

export type Bucket = Span & { values: number };
/** 棒の本数が読める数に収まるよう、1 日 → 7 日 → 28 日ごとにまとめる。端数の日は、いちばん古い側に寄せる */
export function bucketsOf(days: readonly { date: string; value: number }[]): Bucket[] {
	const size = days.length <= 31 ? 1 : days.length <= 31 * 7 ? 7 : 28;
	const buckets: Bucket[] = [];
	for (let end = days.length; end > 0; end -= size) {
		const part = days.slice(Math.max(0, end - size), end);
		buckets.unshift({
			from: part[0]!.date,
			to: part.at(-1)!.date,
			values: part.reduce((total, day) => total + day.value, 0),
		});
	}
	return buckets;
}
