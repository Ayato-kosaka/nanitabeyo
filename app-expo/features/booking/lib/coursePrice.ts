import type { GuestCourse, GuestReservation } from "@shared/contracts/guestBooking";

export type CoursePrice = { unitAmount: number; quantity: number; total: number; currency: string };

/** 選んだコースの料金。価格の登録が無いコースは null */
export function coursePrice(
	{ priceAmount, priceCurrency, priceUnit }: Pick<GuestCourse, "priceAmount" | "priceCurrency" | "priceUnit">,
	partySize: number,
): CoursePrice | null {
	if (priceAmount === null) return null;
	const quantity = quantityOf(priceUnit, partySize);
	return { unitAmount: priceAmount, quantity, total: priceAmount * quantity, currency: priceCurrency };
}
/** 1 名単位のコースは人数分、1 組単位のコースは 1 つ */
export const quantityOf = (unit: GuestCourse["priceUnit"], partySize: number): number =>
	unit === "person" ? partySize : 1;

/** 予約に付いているコースの料金の合計。価格の無いコースが混ざる場合は、合計を示せないため null */
export function bookedTotal(courses: GuestReservation["courses"]): { total: number; currency: string } | null {
	const [first] = courses;
	if (!first || courses.some(({ unitAmount, currency }) => unitAmount === null || currency !== first.currency))
		return null;
	return {
		total: courses.reduce((sum, { unitAmount, quantity }) => sum + (unitAmount ?? 0) * quantity, 0),
		currency: first.currency,
	};
}
