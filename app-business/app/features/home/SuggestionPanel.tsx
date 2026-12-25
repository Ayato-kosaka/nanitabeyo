import type { UpcomingDay } from "@shared/contracts/analytics";
import { weakDays } from "@shared/domain/analytics";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDateShort } from "../../lib/time";
import { LinkButton, Suggestion } from "../../ui";
import { homeMessages } from "./messages";

const SHOWN = 3;
export type WeakDay = UpcomingDay & { usualPeople: number };

/** 予約が平均より少ない日。差の大きい順。休業日と、比べる記録が無い日は入れない */
export const weakDaysOf = (days: readonly UpcomingDay[]): WeakDay[] =>
	weakDays(days.filter((day): day is WeakDay => day.usualPeople !== null && !day.isClosed));

/** 計算で示せる事実と、次の操作。該当する日が無いときは、この面を出さない */
export function SuggestionPanel({ days }: { days: readonly WeakDay[] }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const [worst] = days as readonly [WeakDay];
	const root = `/app/${store.id}`;
	const rest = days.length - SHOWN;
	return (
		<Suggestion
			title={t("suggestion")}
			lead={t("suggestionLead", { date: formatDateShort(worst.date, locale) })}
			figure={t("people", { n: worst.people })}
			items={days.slice(0, SHOWN).map((day) => ({
				key: day.date,
				label: formatDateShort(day.date, locale),
				value: t("suggestionDay", { people: day.people, usual: day.usualPeople }),
			}))}
			more={rest > 0 ? t("suggestionMore", { n: rest }) : undefined}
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
