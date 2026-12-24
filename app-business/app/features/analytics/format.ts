import { changePercent, ratePercent } from "@shared/domain/analytics";
import { formatMoney } from "@shared/domain/paymentPolicy";
import { useMemo } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { findScreen, isVisible, type Access } from "../../nav/screens";
import { useStore } from "../../lib/store";
import { analyticsMessages } from "./messages";

type Unit = "people" | "groups" | "times" | "items" | "viewers" | "minutes";

/** 数と単位・増減の書き方。どの画面でも同じ桁区切りと言い方にする */
export function useNumbers() {
	const t = useT(analyticsMessages);
	const locale = useLocale();
	return useMemo(() => {
		const number = (value: number, digits = 0) =>
			value.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
		const count = (value: number, unit: Unit) => t(unit, { n: number(value) });
		const change = (current: number, previous: number, unit: Unit) => {
			if (current === previous) return t("same");
			const percent = changePercent(current, previous);
			const size = `${count(Math.abs(current - previous), unit)}${percent === null ? "" : `（${t("percent", { n: Math.abs(percent) })}）`}`;
			return t(current > previous ? "more" : "less", { diff: size });
		};
		return {
			number,
			count,
			change,
			percent: (part: number, whole: number) => {
				const rate = ratePercent(part, whole);
				return rate === null ? t("none") : t("percent", { n: rate.toFixed(1) });
			},
			average: (total: number, by: number, digits = 1) => (by === 0 ? t("none") : number(total / by, digits)),
			money: (minor: number, currency: string) => formatMoney(Math.round(minor), currency, locale),
		};
	}, [t, locale]);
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
