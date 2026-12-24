import type { StoreCourse } from "@shared/contracts/courses";
import { getLocale, type Translate } from "../../lib/i18n";
import { formatMinute, weekdayNames } from "../../lib/time";
import { money } from "../menus/text";
import type { courseMessages } from "./messages";

type T = Translate<keyof (typeof courseMessages)["ja"]>;

export function deadlineText(course: Pick<StoreCourse, "cutoffDays" | "cutoffMinute" | "leadMinutes">, t: T): string {
	const { cutoffDays: n, cutoffMinute, leadMinutes } = course;
	if (n !== null) {
		const time = cutoffMinute === null || cutoffMinute === 1440 ? null : formatMinute(cutoffMinute);
		if (n === 0) return time ? t("sameDayAt", { time }) : t("sameDay");
		if (n === 1) return time ? t("dayBeforeAt", { time }) : t("dayBefore");
		return time ? t("daysBeforeAt", { n, time }) : t("daysBefore", { n });
	}
	if (leadMinutes <= 0) return "";
	return leadMinutes % 60 === 0 ? t("hoursBefore", { n: leadMinutes / 60 }) : t("minutesBefore", { n: leadMinutes });
}
export function priceText({ priceAmount, priceCurrency, priceUnit }: StoreCourse, t: T): string {
	if (priceAmount === null) return t("askPrice");
	return t(priceUnit === "person" ? "perPerson" : "perGroup", { price: money(priceAmount, priceCurrency) });
}
export function paymentText({ payment }: Pick<StoreCourse, "payment">, t: T): string {
	const kind = t(`payment_${payment?.kind ?? "none"}`);
	return payment?.isConditional ? t("paymentConditional", { kind }) : kind;
}
/** 一覧の 1 行に並べる «決めたこと»。決めていないものは書かない */
export function courseFacts(course: StoreCourse, t: T): string[] {
	const { minParty, maxParty, durationMinutes, dailyLimit, daysOfWeek } = course;
	const names = weekdayNames(getLocale());
	return [
		minParty === maxParty ? t("partyExact", { n: minParty }) : t("party", { min: minParty, max: maxParty }),
		durationMinutes === null ? "" : t("minutes", { n: durationMinutes }),
		deadlineText(course, t),
		dailyLimit === null ? "" : t("perDay", { n: dailyLimit }),
		daysOfWeek.length === 0 || daysOfWeek.length === 7
			? ""
			: t("onDays", { days: daysOfWeek.map((day) => names[day]).join("・") }),
		course.payment && course.payment.kind !== "none" ? paymentText(course, t) : "",
	].filter(Boolean);
}
