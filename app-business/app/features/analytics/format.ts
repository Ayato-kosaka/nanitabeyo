import type { Span } from "@shared/domain/analytics";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useMemo } from "react";
import { useLocale, useT, type Locale } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { findScreen, isVisible, type Access } from "../../nav/screens";
import { analyticsMessages } from "./messages";

export type Unit = "people" | "groups" | "times" | "money" | "percent";
/** 指標 1 つの見せ方。良否は «増えると店舗にとって良いか» で決める */
export type MetricStyle = { unit: Unit; isGoodUp: boolean };
export type Change = {
	/** 増減の大きさ。向きは direction（▲▼）で示す */
	text: string;
	direction: 1 | -1 | 0;
	tone: "good" | "bad" | "flat";
};

/** 比べる値がこれより少ない件数は、割合にすると «2 組 → 4 組» が 100% になるので、差を実数で書く */
const FEW = 20;
/** 偶然の範囲の差に色を付けない（率はポイント、件数の少ないものは実数、ほかは割合） */
const FLAT = { points: 0.5, count: 2, share: 0.03 };

export type Figures = ReturnType<typeof useFigures>;
/** 数と単位・増減の書き方。どの画面でも同じ桁区切りと言い方にする */
export function useFigures(currency: string | null = null) {
	const t = useT(analyticsMessages);
	const locale = useLocale();
	return useMemo(() => {
		const number = (value: number, digits = 0) =>
			value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
		const isYen = currency === null || currency === "JPY";
		const money = (minor: number) => formatMoney(Math.round(minor), currency ?? "JPY", locale);
		/** 値と単位を分ける（指標の帯では、単位を小さく書く） */
		const parts = (unit: Unit, value: number | null): { value: string; unit: string } => {
			if (value === null) return { value: t("none"), unit: "" };
			if (unit === "percent") return { value: number(value, 1), unit: "%" };
			if (unit === "money") {
				return isYen && locale === "ja"
					? { value: number(Math.round(value)), unit: t("unit_yen") }
					: { value: money(value), unit: "" };
			}
			return { value: number(value), unit: t(`unit_${unit}`) };
		};
		const text = (unit: Unit, value: number | null) => {
			const { value: figure, unit: suffix } = parts(unit, value);
			return `${figure}${suffix}`;
		};
		return {
			number,
			money,
			parts,
			text,
			percent: (part: number, whole: number, digits = 1) =>
				whole === 0 ? t("none") : `${number((part / whole) * 100, digits)}%`,
			/** 縦の目盛り。1 万円以上は «万» */
			axis: (unit: Unit, value: number) => {
				if (unit === "percent") return `${number(value, Number.isInteger(value) ? 0 : 1)}%`;
				if (unit !== "money") return number(value);
				if (!isYen || locale !== "ja") {
					const style = new Intl.NumberFormat("en-US", {
						style: "currency",
						currency: currency ?? "JPY",
						notation: "compact",
					});
					return style.format(value / (isYen ? 1 : 100));
				}
				return value >= 10_000 ? t("man", { n: number(value / 10_000, value % 10_000 ? 1 : 0) }) : number(value);
			},
			change: ({ unit, isGoodUp }: MetricStyle, current: number | null, previous: number | null): Change | null => {
				if (current === null || previous === null) return null;
				const difference = current - previous;
				const size = Math.abs(difference);
				const isShare = unit !== "percent" && (unit === "money" || previous >= FEW);
				if (previous === 0 && unit === "money") return null;
				const share = isShare ? size / previous : 0;
				const [body, isSame, isFlat] =
					unit === "percent"
						? [t("points", { n: number(size, 1) }), size < 0.05, size < FLAT.points]
						: isShare
							? [`${number(share * 100, 1)}%`, share < 0.0005, share < FLAT.share]
							: [text(unit, size), size === 0, size < FLAT.count];
				if (isSame) return { text: t("same"), direction: 0, tone: "flat" };
				const direction = difference > 0 ? 1 : -1;
				return { text: body, direction, tone: isFlat ? "flat" : direction > 0 === isGoodUp ? "good" : "bad" };
			},
		};
	}, [t, locale, currency]);
}

const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 12月24日 */
export function dayText(date: string, locale: Locale): string {
	const [month, day] = [Number(date.slice(5, 7)), Number(date.slice(8))];
	return locale === "ja" ? `${month}月${day}日` : `${MONTHS_EN[month - 1]} ${day}`;
}
/** 12月17日〜23日 / 11月26日〜12月23日 */
export function spanText({ from, to }: Span, locale: Locale): string {
	if (from === to) return dayText(from, locale);
	const isSameMonth = from.slice(0, 7) === to.slice(0, 7);
	const end = isSameMonth ? `${Number(to.slice(8))}${locale === "ja" ? "日" : ""}` : dayText(to, locale);
	return locale === "ja" ? `${dayText(from, locale)}〜${end}` : `${dayText(from, locale)} – ${end}`;
}
/** 12/24 */
export const shortDay = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
/** 11/27〜12/24。スマートフォンの凡例を 1 行に収める */
export const shortSpan = ({ from, to }: Span, locale: Locale) =>
	`${shortDay(from)}${locale === "ja" ? "〜" : " – "}${shortDay(to)}`;

/** 12月24日 5:02。店舗の時刻で書く */
export function useStamp(): (ms: number) => string {
	const { store } = useStore();
	const locale = useLocale();
	return (ms) => {
		const [date, time] = new Date(ms).toLocaleString("sv-SE", { timeZone: store.timeZone }).split(" ");
		return `${dayText(date!, locale)} ${Number(time!.slice(0, 2))}${time!.slice(2, 5)}`;
	};
}

/** その人が開ける画面の URL。開けないなら null（押すと «権限がありません» になる案内を出さない） */
export function useStoreLink(): (path: string) => string | null {
	const { store, can, isSharedDevice, isDemo } = useStore();
	return (path) => {
		const to = `/app/${store.id}/${path}`;
		const screen = findScreen(to);
		const access: Access = { can, isSharedDevice, isDemo, features: store.features };
		return screen && isVisible(screen, access) ? to : null;
	};
}
