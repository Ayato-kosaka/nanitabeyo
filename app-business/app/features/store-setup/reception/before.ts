import type { Translate } from "../../../lib/i18n";

/** «90» → «90分前まで»、«1440» → «1日前まで» */
export function beforeText(
	minutes: number,
	t: Translate<"beforeNone" | "beforeMinutes" | "beforeHours" | "beforeDays">,
): string {
	if (minutes === 0) return t("beforeNone");
	if (minutes % 1440 === 0) return t("beforeDays", { n: minutes / 1440 });
	if (minutes >= 120 && minutes % 60 === 0) return t("beforeHours", { n: minutes / 60 });
	return t("beforeMinutes", { n: minutes });
}
export const LEAD_MINUTES = [0, 15, 30, 60, 90, 120, 180, 360, 720, 1440, 2880, 4320] as const;
export const CHANGE_MINUTES = [0, 60, 120, 180, 360, 720, 1440, 2880, 4320] as const;

/** 選べる値に、いま入っている値（ほかで決めた半端な数）を足す */
export const withCurrent = (values: readonly number[], current: number): number[] =>
	[...new Set([...values, current])].sort((a, b) => a - b);
