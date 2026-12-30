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

/** 席割りを確定する時刻。«120» → «開店の2時間前»（#2298） */
export function beforeOpenText(
	minutes: number,
	t: Translate<"freezeAtOpen" | "freezeMinutes" | "freezeHours" | "freezeDays">,
): string {
	if (minutes === 0) return t("freezeAtOpen");
	if (minutes % 1440 === 0) return t("freezeDays", { n: minutes / 1440 });
	if (minutes % 60 === 0) return t("freezeHours", { n: minutes / 60 });
	return t("freezeMinutes", { n: minutes });
}
export const FREEZE_MINUTES = [0, 30, 60, 90, 120, 180, 240, 360, 1440] as const;

/** 満席のときに案内できる短い滞在時間。通常の滞在時間より短いものだけ（#2298） */
export const shortStaysOf = (durationMinutes: number): number[] =>
	[30, 45, 60, 75, 90, 105, 120, 150, 180, 210].filter((n) => n < durationMinutes);
/** 滞在時間を短くして、満席時の案内のほうが長くなる組み合わせは保存できない。案内を外す */
export const keepShort = (shortMinutes: number | null, durationMinutes: number): number | null =>
	shortMinutes !== null && shortMinutes < durationMinutes ? shortMinutes : null;

/** 選べる値に、いま入っている値（ほかで決めた半端な数）を足す */
export const withCurrent = (values: readonly number[], current: number): number[] =>
	[...new Set([...values, current])].sort((a, b) => a - b);
