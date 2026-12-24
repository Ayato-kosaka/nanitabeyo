import { toServiceTime } from "@shared/domain/serviceDate";
import { useCallback } from "react";
import { useLocale } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatDateShort } from "../../lib/time";

/** 日付を店の時間で書く。今年でなければ年も書く（«3月5日» だけだと、去年か今年か分からない） */
export function useDateText() {
	const locale = useLocale();
	const { store } = useStore();
	const dateOf = useCallback(
		(ms: number) => toServiceTime(new Date(ms), store.timeZone, store.dayEndHour).serviceDate,
		[store.timeZone, store.dayEndHour],
	);
	const text = useCallback(
		(date: string, isShort = false) => {
			const year = date.slice(0, 4);
			const day = isShort ? formatDateShort(date, locale) : formatDate(date, locale);
			if (year === dateOf(Date.now()).slice(0, 4)) return day;
			if (locale === "en") return `${day}, ${year}`;
			return isShort ? `${year}/${day}` : `${year}年${day}`;
		},
		[locale, dateOf],
	);
	return {
		dateOf,
		text,
		ofMs: useCallback((ms: number, isShort = false) => text(dateOf(ms), isShort), [text, dateOf]),
	};
}

export const useMoney = () => {
	const locale = useLocale();
	return (amount: number, currency: string) =>
		new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(amount);
};

/** 年の分からない誕生日は 1900 年で入っている。年を見せない */
export const UNKNOWN_YEAR = "1900";

/** 誕生日に曜日は付けない */
export const useBirthdayText = () => {
	const locale = useLocale();
	return (birthday: string | null) =>
		birthday &&
		new Intl.DateTimeFormat(locale, {
			timeZone: "UTC",
			year: birthday.startsWith(UNKNOWN_YEAR) ? undefined : "numeric",
			month: "long",
			day: "numeric",
		}).format(new Date(`${birthday}T00:00:00Z`));
};
