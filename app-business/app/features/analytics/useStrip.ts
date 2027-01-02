import { useT } from "../../lib/i18n";
import type { Figures, MetricStyle } from "./format";
import { analyticsMessages } from "./messages";
import type { StripItem } from "./MetricStrip";

/** 指標の帯の中身。記録が無い期間は、値を «—» にして比較も出さない */
export function useStrip<T extends keyof typeof analyticsMessages.ja>(figures: Figures) {
	const t = useT(analyticsMessages);
	return ({
		ids,
		styles,
		valueOf,
		pastName,
		hasPast,
		isEmpty,
	}: {
		ids: readonly T[];
		styles: Record<T, MetricStyle>;
		valueOf: (id: T) => { current: number | null; previous: number | null };
		/** 比べる期間の短い名前。比べないなら null */
		pastName: string | null;
		/** 比べる期間の記録がそろっているか */
		hasPast: boolean;
		isEmpty: boolean;
	}): StripItem<T>[] =>
		ids.map((id) => {
			const { current, previous } = valueOf(id);
			const { value, unit } = figures.parts(styles[id].unit, isEmpty ? null : current);
			const isCompared = hasPast && pastName !== null && !isEmpty;
			return {
				id,
				label: t(id),
				value,
				unit,
				change: isCompared ? figures.change(styles[id], current, previous) : null,
				versus: isEmpty
					? null
					: pastName === null
						? t("withoutCompare")
						: hasPast
							? t("versus", { name: pastName, value: figures.text(styles[id].unit, previous) })
							: t("notComparable"),
			};
		});
}
