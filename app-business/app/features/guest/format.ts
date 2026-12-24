import { guestClock, remainingUntil } from "@shared/domain/guestBooking";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useMemo } from "react";
import { useLocale, useT, type Locale, type Messages, type Translate } from "../../lib/i18n";
import { formatDate } from "../../lib/time";
import { guestMessages } from "./messages";

const moneyOf = (locale: Locale, amountMinor: number, currency: string): string => {
	const format = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" });
	const digits = format.resolvedOptions().maximumFractionDigits ?? 0;
	return format.format(amountMinor / 10 ** digits);
};

export type GuestFormat = {
	locale: Locale;
	/** 1:30 / 翌1:30。25:30 のような店の中の数え方は客に見せない */
	clock: (minute: number) => string;
	date: (date: string) => string;
	/** 店の時刻で «12月25日（金） 19:00» */
	dateTime: (ms: number, timeZone: string) => string;
	/** 締め切り・期限。来店の時刻と違い、夜中の 1 時は «翌1:00» ではなく次の日の 1:00 と書く */
	moment: (ms: number, timeZone: string) => string;
	/** その瞬間の、店の日付と 0 時からの分 */
	split: (ms: number, timeZone: string) => { date: string; minute: number };
	people: (count: number) => string;
	money: (amountMinor: number, currency: string) => string;
	/** 9:41 */
	left: (expiresMs: number, nowMs: number) => string;
};

export function useGuestFormat(): GuestFormat {
	const locale = useLocale();
	const t = useT(guestMessages);
	return useMemo(() => {
		const clock = (minute: number) => {
			const { clock: text, isNextDay } = guestClock(minute);
			return isNextDay ? t("nextDayClock", { clock: text }) : text;
		};
		const split = (ms: number, timeZone: string) => {
			const { serviceDate, minute } = toServiceTime(new Date(ms), timeZone, 29);
			return { date: serviceDate, minute };
		};
		return {
			locale,
			clock,
			split,
			date: (date) => formatDate(date, locale),
			dateTime: (ms, timeZone) => {
				const { date, minute } = split(ms, timeZone);
				return `${formatDate(date, locale)} ${clock(minute)}`;
			},
			moment: (ms, timeZone) => {
				const { serviceDate, minute } = toServiceTime(new Date(ms), timeZone, 24);
				return `${formatDate(serviceDate, locale)} ${clock(minute)}`;
			},
			people: (count) => t("people", { n: count }),
			money: (amountMinor, currency) => moneyOf(locale, amountMinor, currency),
			left: (expiresMs, nowMs) => {
				const { minutes, seconds } = remainingUntil(expiresMs, nowMs);
				return `${minutes}:${String(seconds).padStart(2, "0")}`;
			},
		};
	}, [locale, t]);
}

export const useGuestT = (): Translate<keyof typeof guestMessages.ja> => useT(guestMessages);
export type { Messages };
