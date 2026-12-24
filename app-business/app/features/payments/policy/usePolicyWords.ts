import type { PolicyList, ReservationPolicy } from "@shared/contracts/payments";
import { feeSchedule, type CancelTier } from "@shared/domain/cancellationFee";
import { useLocale, useT } from "../../../lib/i18n";
import { weekdayNames } from "../../../lib/time";
import { formatMinute } from "@shared/domain/serviceDate";
import { useMoney } from "../money";
import { policyMessages } from "./messages";

const VISIT = { startMs: Date.UTC(2026, 0, 31, 19), serviceDate: "2026-01-31", timeZone: "UTC", dayEndHour: 29 };

/** 一覧に出す短い言い方。«コースの予約・5名から・金土» «連絡なし 100%・当日 50%» */
export function usePolicyWords({ courses, currency }: Pick<PolicyList, "courses" | "currency">) {
	const t = useT(policyMessages);
	const locale = useLocale();
	const money = useMoney(currency);
	const names = weekdayNames(locale);

	const whenOf = ({ unit, before }: Pick<CancelTier, "unit" | "before">) =>
		unit === "hour"
			? t("hours_n", { n: before })
			: before === 0
				? t("day0")
				: before === 1
					? t("day1")
					: t("days_n", { n: before });
	const rateOf = ({ unit, before, rateBp, minute }: CancelTier) => {
		const rate = rateBp / 100;
		if (minute != null) return `${whenOf({ unit, before })} ${formatMinute(minute)}〜 ${rate}%`;
		if (unit === "hour") return t("rateHours", { n: before, rate });
		return before === 0
			? t("rateDay0", { rate })
			: before === 1
				? t("rateDay1", { rate })
				: t("rateDays", { n: before, rate });
	};
	const conditionsOf = ({ conditions }: ReservationPolicy): string => {
		const { target, courseIds, minParty, maxParty, daysOfWeek } = conditions;
		const chosen = courses.filter((course) => courseIds.includes(course.id));
		const parts = [
			chosen.length > 1
				? t("courseMore", { name: chosen[0]!.name, n: chosen.length - 1 })
				: (chosen[0]?.name ?? t(target === "any" ? "orderAll" : target === "course" ? "orderCourse" : "orderSeat")),
		];
		if (minParty !== null && maxParty !== null) parts.push(t("partyBetween", { from: minParty, to: maxParty }));
		else if (minParty !== null) parts.push(t("partyFrom", { n: minParty }));
		else if (maxParty !== null) parts.push(t("partyTo", { n: maxParty }));
		if (daysOfWeek.length > 0 && daysOfWeek.length < 7) {
			// 月曜から並べる（店の 1 週間の読み方）
			const order = [1, 2, 3, 4, 5, 6, 0].filter((day) => daysOfWeek.includes(day));
			parts.push(order.map((day) => names[day]).join(locale === "en" ? ", " : ""));
		}
		return parts.join("・");
	};
	const ratesOf = (policy: ReservationPolicy): string | null => {
		if (policy.kind === "none") return null;
		const amount =
			policy.amountMinor && t(policy.amountPer === "party" ? "party" : "each", { amount: money(policy.amountMinor) });
		const steps = feeSchedule(policy, VISIT).reverse();
		return [
			...(amount ? [amount] : []),
			t("rateNoShow", { rate: policy.noShowRateBp / 100 }),
			...steps.map((step) => rateOf(step.tier)),
		].join("・");
	};
	return { whenOf, conditionsOf, ratesOf };
}
