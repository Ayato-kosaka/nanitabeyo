import { formatMoney } from "@shared/domain/paymentPolicy";
import { formatMinute, toServiceTime } from "@shared/domain/serviceDate";
import { useCallback, useMemo } from "react";
import { useLocale } from "../../lib/i18n";
import { formatDate } from "../../lib/time";

/** 10,000円 / ¥10,000。金額は最小単位の整数で持つ */
export function useMoney(currency: string) {
	const locale = useLocale();
	return useCallback((minor: number) => formatMoney(minor, currency, locale), [currency, locale]);
}

/** 店の時刻。来店は店の日の数え方（25:30）で、期限や記録は暦の日で出す（«25:30 まで» は期限に見えない） */
export function useMoment({ timeZone, dayEndHour }: { timeZone: string; dayEndHour: number }) {
	const locale = useLocale();
	return useMemo(() => {
		const split = (ms: number, endHour: number) => toServiceTime(new Date(ms), timeZone, endHour);
		const say = (ms: number, endHour: number) => {
			const { serviceDate, minute } = split(ms, endHour);
			return `${formatDate(serviceDate, locale)} ${formatMinute(minute)}`;
		};
		return {
			// 店の設定は «朝 5 時まで前の日» の 5。計算の側は 29 で数える
			visit: (ms: number) => say(ms, dayEndHour + 24),
			at: (ms: number) => say(ms, 24),
			date: (ms: number) => formatDate(split(ms, 24).serviceDate, locale),
		};
	}, [locale, timeZone, dayEndHour]);
}
const digitsOf = (currency: string) =>
	new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 0;

/** 最小単位の数 → 欄に出す字。12345 → «12,345»、ドルなら «123.45» */
export function toAmountText(minor: number | null, currency: string): string {
	if (minor === null) return "";
	const digits = digitsOf(currency);
	return (minor / 10 ** digits).toLocaleString("en-US", {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	});
}
/** 欄の字 → 最小単位の数。全角の数字とカンマも受ける。空なら null、読めなければ undefined */
export function parseAmount(text: string, currency: string): number | null | undefined {
	const plain = text.normalize("NFKC").replace(/[,\s¥$円]/g, "");
	if (plain === "") return null;
	if (!/^\d+(\.\d+)?$/.test(plain)) return undefined;
	const minor = Math.round(Number(plain) * 10 ** digitsOf(currency));
	return Number.isSafeInteger(minor) ? minor : undefined;
}
