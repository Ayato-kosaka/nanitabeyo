import type { UpcomingDay } from "@shared/contracts/analytics";
import { weakDays } from "@shared/domain/analytics";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort } from "../../lib/time";
import { LinkButton, Suggestion } from "../../ui";
import { homeMessages } from "./messages";

export type WeakDay = UpcomingDay & { usualPeople: number };

/** 予約が平均より少ない日。差の大きい順。休業日と、比べる記録が無い日は入れない */
export const weakDaysOf = (days: readonly UpcomingDay[]): WeakDay[] =>
	weakDays(days.filter((day): day is WeakDay => day.usualPeople !== null && !day.isClosed));

/**
 * 計算で示せる事実と、次の操作。平均より少ない日が無いときは、この面を出さない。
 * 一覧には 7 日分の人数を並べる。少ない日だけでは、最も多い日と休業日が分からない。
 */
export function SuggestionPanel({ days, weak }: { days: readonly UpcomingDay[]; weak: readonly WeakDay[] }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const [worst] = weak as readonly [WeakDay];
	const root = `/app/${store.id}`;
	const most = Math.max(...days.map((day) => day.people));
	const marked = new Set(weak.map((day) => day.date));
	return (
		<Suggestion
			title={t("suggestion")}
			description={t("suggestionWhen", { date: formatDateShort(worst.date, locale) })}
			lead={t("suggestionLead", { date: formatDateShort(worst.date, locale) })}
			figure={t("people", { n: worst.people })}
			listLabel={t("suggestionWeek")}
			items={days.map((day) => ({
				key: day.date,
				label: formatDateShort(day.date, locale),
				isMarked: marked.has(day.date),
				value: day.isClosed ? (
					<span className="font-normal text-ink-3">{t("closedShort")}</span>
				) : (
					<>
						<span className="mr-2.5 text-sub font-normal text-ink-3">
							{day.usualPeople !== null && t("suggestionUsual", { n: day.usualPeople })}
							{day.people === most && `・${t("suggestionMost")}`}
						</span>
						{t("people", { n: day.people })}
					</>
				),
			}))}
			actions={
				<>
					{can("coupon:write") && (
						<LinkButton to={`${root}/coupons`} variant="action">
							{t("addCoupon")}
						</LinkButton>
					)}
					{can("analytics:read") && <LinkButton to={`${root}/analytics/reservations`}>{t("openAnalytics")}</LinkButton>}
				</>
			}>
			{t("suggestionThan")}{" "}
			<strong className="font-bold text-ink-strong">{t("people", { n: worst.usualPeople - worst.people })}</strong>{" "}
			{t("suggestionLess")}
		</Suggestion>
	);
}
