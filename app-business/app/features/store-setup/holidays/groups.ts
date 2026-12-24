import type { CalendarEntry } from "@shared/contracts/stores";
import { addDays } from "@shared/domain/serviceDate";
import { formatClock } from "@shared/domain/storeHours";
import { formatDateShort } from "../../../lib/time";

/** まとめて入れた休みは 1 行に見せ、1 回で消せるようにする */
export type EntryGroup = {
	key: string;
	kind: CalendarEntry["kind"];
	dates: readonly string[];
	times: readonly string[];
	entries: readonly CalendarEntry[];
	note: string | null;
	publicNote: string | null;
};

export function groupEntries(entries: readonly CalendarEntry[]): EntryGroup[] {
	const groups = new Map<string, CalendarEntry[]>();
	for (const entry of entries) {
		// 1 日だけの休みには seriesId が無い。昼と夜の 2 行に分かれていても 1 つに見せる
		const key = entry.seriesId ?? `${entry.serviceDate}-${entry.kind}`;
		groups.set(key, [...(groups.get(key) ?? []), entry]);
	}
	return [...groups]
		.map(([key, rows]) => ({
			key,
			kind: rows[0]!.kind,
			dates: [...new Set(rows.map((row) => row.serviceDate))].sort(),
			times: [
				...new Set(
					rows.flatMap((row) =>
						row.startMinute === null || row.endMinute === null
							? []
							: [`${formatClock(row.startMinute)}〜${formatClock(row.endMinute)}`],
					),
				),
			],
			entries: rows,
			note: rows[0]!.note,
			publicNote: rows[0]!.publicNote,
		}))
		.sort((a, b) => a.dates[0]!.localeCompare(b.dates[0]!));
}

/** 12/30（水）〜1/3（日） */
export function rangeText(dates: readonly string[]): string {
	const first = dates[0]!;
	const last = dates.at(-1)!;
	if (first === last) return formatDateShort(first);
	const isConsecutive = dates.length === datesBetween(first, last).length;
	return isConsecutive
		? `${formatDateShort(first)}〜${formatDateShort(last)}`
		: `${formatDateShort(first)}〜${formatDateShort(last)} の ${dates.length}日`;
}

export function datesBetween(from: string, to: string): string[] {
	const dates: string[] = [];
	for (let date = from; date <= to && dates.length < 400; date = addDays(date, 1)) dates.push(date);
	return dates;
}
