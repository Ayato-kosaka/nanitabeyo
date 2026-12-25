import { guestClock, remainingUntil } from "@shared/domain/guestBooking";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useMemo } from "react";
import { getMinorUnitDigits, resolveCurrencySymbol } from "@/lib/googlePlaces";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/**
 * #2194 予約の日付と時刻の見せ方。すべて «店の時刻»（海外から開いても 19:00 の予約は 19:00）。
 *
 * 【設計】アラビア語は、何も指定しないと暦がヒジュラ暦、数字がアラビア文字になり、店の人が話す
 * 日付と合わなくなる。どの言語でも西暦と 0〜9 に固定する。
 */
const tagOf = (locale: string) => `${locale}-u-ca-gregory-nu-latn`;

const utcOf = (date: string) => Date.parse(`${date}T00:00:00Z`);
function formatOf(date: string, locale: string, options: Intl.DateTimeFormatOptions, fallback: string): string {
	try {
		return new Intl.DateTimeFormat(tagOf(locale), { ...options, timeZone: "UTC" }).format(utcOf(date));
	} catch {
		return fallback;
	}
}

export type BookingFormat = {
	/** 12月25日(金) */
	date: (date: string) => string;
	/** 12/31。狭い所で日付だけを示す */
	monthDay: (date: string) => string;
	/** 2027年1月 */
	month: (date: string) => string;
	/** 金 */
	weekday: (date: string) => string;
	/** 25。月の変わり目と先頭だけ 12/25 */
	day: (date: string, withMonth: boolean) => string;
	/** 19:00 / 翌1:30 */
	clock: (minute: number) => string;
	/** 来店の日時 */
	dateTime: (ms: number, timeZone: string) => string;
	/** 締め切り・期限。夜中の 1 時は次の日の 1:00 と書く */
	moment: (ms: number, timeZone: string) => string;
	split: (ms: number, timeZone: string) => { date: string; minute: number };
	people: (count: number) => string;
	money: (amountMinor: number, currency: string) => string;
	/** 9:41 */
	left: (expiresMs: number, nowMs: number) => string;
};

export function bookingFormat(locale: string): BookingFormat {
	const clock = (minute: number) => {
		const { clock: text, isNextDay } = guestClock(minute);
		return isNextDay ? i18n.t("Booking.nextDayClock", { clock: text }) : text;
	};
	const date = (value: string) =>
		formatOf(value, locale, { month: "short", day: "numeric", weekday: "short" }, value.slice(5).replace("-", "/"));
	const split = (ms: number, timeZone: string) => {
		const { serviceDate, minute } = toServiceTime(new Date(ms), timeZone, 29);
		return { date: serviceDate, minute };
	};
	return {
		date,
		clock,
		split,
		monthDay: (value) =>
			formatOf(value, locale, { month: "numeric", day: "numeric" }, value.slice(5).replace("-", "/")),
		month: (value) => formatOf(value, locale, { year: "numeric", month: "long" }, value.slice(0, 7).replace("-", "/")),
		weekday: (value) => formatOf(value, locale, { weekday: "short" }, ""),
		day: (value, withMonth) => {
			const [, month, day] = value.split("-").map(Number);
			return withMonth ? `${month}/${day}` : String(day);
		},
		dateTime: (ms, timeZone) => {
			const at = split(ms, timeZone);
			return `${date(at.date)} ${clock(at.minute)}`;
		},
		moment: (ms, timeZone) => {
			const { serviceDate, minute } = toServiceTime(new Date(ms), timeZone, 24);
			return `${date(serviceDate)} ${clock(minute)}`;
		},
		people: (count) => (count === 1 ? i18n.t("Booking.personOne") : i18n.t("Booking.people", { n: count })),
		money: (amountMinor, currency) => {
			const digits = getMinorUnitDigits(currency);
			const symbol = resolveCurrencySymbol(currency, locale) ?? currency;
			const amount = amountMinor / 10 ** digits;
			try {
				const text = new Intl.NumberFormat(tagOf(locale), {
					minimumFractionDigits: digits,
					maximumFractionDigits: digits,
				}).format(amount);
				return `${symbol}${text}`;
			} catch {
				return `${symbol}${amount}`;
			}
		},
		left: (expiresMs, nowMs) => {
			const { minutes, seconds } = remainingUntil(expiresMs, nowMs);
			return `${minutes}:${String(seconds).padStart(2, "0")}`;
		},
	};
}
export function useBookingFormat(): BookingFormat {
	const { locale } = useLocale();
	return useMemo(() => bookingFormat(locale), [locale]);
}
