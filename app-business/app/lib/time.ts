import { addDays, dayOfWeek, formatMinute, toServiceTime } from "@shared/domain/serviceDate";
import type { Locale } from "./i18n";

/**
 * #2194 時刻の見せ方。台帳の時刻はすべて «店の時間»。端末の時計の地域では出さない
 * （海外にいるオーナーが開いても 19:00 の予約は 19:00 と出る）。
 */
const WEEKDAYS: Record<Locale, readonly string[]> = {
	ja: ["日", "月", "火", "水", "木", "金", "土"],
	en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
	"zh-Hant": ["日", "一", "二", "三", "四", "五", "六"],
	"zh-Hans": ["日", "一", "二", "三", "四", "五", "六"],
	ko: ["일", "월", "화", "수", "목", "금", "토"],
};
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const parts = (date: string) => {
	const [year, month, day] = date.split("-").map(Number);
	return { year: year!, month: month!, day: day! };
};

/** 12月24日（木） / Thu, Dec 24。today を渡すと、年が違う日付には年も書く（2027年1月5日（火）） */
export function formatDate(date: string, locale: Locale = "ja", today?: string): string {
	const { year, month, day } = parts(date);
	const weekday = WEEKDAYS[locale][dayOfWeek(date)];
	if (today && !today.startsWith(String(year))) {
		const plain = formatDate(date, locale);
		return locale === "en" ? `${plain}, ${year}` : locale === "ko" ? `${year}년 ${plain}` : `${year}年${plain}`;
	}
	switch (locale) {
		case "en":
			return `${weekday}, ${MONTHS_EN[month - 1]} ${day}`;
		case "ko":
			return `${month}월 ${day}일 (${weekday})`;
		case "zh-Hant":
			return `${month}月${day}日（週${weekday}）`;
		case "zh-Hans":
			return `${month}月${day}日（周${weekday}）`;
		case "ja":
			return `${month}月${day}日（${weekday}）`;
	}
}
/** 12/24（木） */
export function formatDateShort(date: string, locale: Locale = "ja"): string {
	const { month, day } = parts(date);
	return locale === "en" ? `${MONTHS_EN[month - 1]} ${day}` : `${month}/${day}（${WEEKDAYS[locale][dayOfWeek(date)]}）`;
}
/** 12/24。曜日を書く幅が無い列（変更履歴の日時など） */
export function formatMonthDay(date: string, locale: Locale = "ja"): string {
	const { month, day } = parts(date);
	return locale === "en" ? `${MONTHS_EN[month - 1]} ${day}` : `${month}/${day}`;
}
export function formatMonth(date: string, locale: Locale = "ja"): string {
	const { year, month } = parts(date);
	if (locale === "en") return `${MONTHS_EN[month - 1]} ${year}`;
	return locale === "ko" ? `${year}년 ${month}월` : `${year}年${month}月`;
}
export const weekdayNames = (locale: Locale = "ja") => WEEKDAYS[locale];

/** その営業日の 0:00 からの分。25:30 のように 24 時を超える */
export function minuteOf(ms: number, serviceDate: string, timeZone: string, dayEndHour: number): number {
	const time = toServiceTime(new Date(ms), timeZone, dayEndHour);
	// 前後の営業日にはみ出す分も、選んだ日を基準にした分で返す（帯の位置を決めるため）
	if (time.serviceDate === serviceDate) return time.minute;
	const days = (Date.parse(`${time.serviceDate}T00:00:00Z`) - Date.parse(`${serviceDate}T00:00:00Z`)) / 86_400_000;
	return time.minute + days * 1440;
}
/** 19:00 / 25:30 */
export const formatTime = (ms: number, timeZone: string, dayEndHour = 29): string =>
	formatMinute(toServiceTime(new Date(ms), timeZone, dayEndHour).minute);
/** 日付と時刻を続けて書く。12/24（木）19:00 / Dec 24 19:00（全角のかっこの後ろは、空けなくても離れて見える） */
export const joinDateTime = (date: string, time: string): string =>
	date.endsWith("）") ? date + time : `${date} ${time}`;
/** いま開いている営業日のことなら 19:00、ほかの日のことなら 12/24（木）19:00 */
export function formatMoment(
	ms: number,
	serviceDate: string,
	shop: { timeZone: string; dayEndHour: number },
	locale: Locale = "ja",
): string {
	const time = toServiceTime(new Date(ms), shop.timeZone, shop.dayEndHour);
	const text = formatMinute(time.minute);
	return time.serviceDate === serviceDate ? text : joinDateTime(formatDateShort(time.serviceDate, locale), text);
}

export { addDays, dayOfWeek, formatMinute };
