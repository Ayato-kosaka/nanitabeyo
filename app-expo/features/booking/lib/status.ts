import type { GuestReservation } from "@shared/contracts/guestBooking";
import type { MyBooking } from "@/features/booking/stores/useBookingsStore";

const HOUR = 3_600_000;
type Status = Pick<GuestReservation, "status" | "startMs">;

/** 来店の 2 時間後までは «これから»。遅れて着いた人が、店の前で予約を探せるように */
export const isUpcoming = ({ status, startMs }: Status, nowMs: number): boolean =>
	(status === "confirmed" || status === "requested" || status === "hold") && nowMs < startMs + 2 * HOUR;
export const canSayLate = ({ status, startMs }: Status, nowMs: number): boolean =>
	status === "confirmed" && startMs - nowMs < 12 * HOUR && nowMs < startMs + HOUR;

/** 一覧のカードに添える 1 語。決まっている予約には何も付けない（ふつうの状態を強調しない） */
export function noteKeyOf({ status }: MyBooking): string | null {
	switch (status) {
		case "hold":
			return "hold";
		case "requested":
			return "requestedShort";
		case "cancelled":
			return "cancelledShort";
		case "no_show":
			return "noShowShort";
		default:
			return null;
	}
}

export function headingOf(
	{ status, cancelledBy, hasEmail }: Pick<GuestReservation, "status" | "cancelledBy" | "hasEmail">,
	isNew: boolean,
	/** アプリの通知が届く（ログインしている）利用者か */
	isToldInApp: boolean,
): { title: string; body?: string } {
	switch (status) {
		case "hold":
			return { title: "hold" };
		case "requested":
			return {
				title: "requested",
				body: isToldInApp ? "requestedBodyApp" : hasEmail ? "requestedBody" : "requestedBodyNoEmail",
			};
		case "cancelled":
			if (cancelledBy === "guest") return { title: "cancelledByGuest" };
			return { title: cancelledBy === "store" ? "cancelledByStore" : "cancelled" };
		case "no_show":
			return { title: "noShow" };
		case "confirmed":
			return { title: isNew ? "confirmedNew" : "confirmed" };
		default:
			return { title: "visited" };
	}
}
export const byStart =
	<T extends { startMs: number }>(direction: 1 | -1) =>
	(a: T, b: T): number =>
		(a.startMs - b.startMs) * direction;
/** 来店の確認を出す期間。前日の通知より早く開いた人にも、来店の 2 日前から見せる */
export const canConfirmVisit = (
	{ status, startMs, isGuestConfirmed }: Status & Pick<GuestReservation, "isGuestConfirmed">,
	nowMs: number,
): boolean => status === "confirmed" && !isGuestConfirmed && nowMs < startMs && startMs - nowMs <= 48 * HOUR;
/** 店が来店を記録した予約 */
export const isVisited = ({ status }: Pick<GuestReservation, "status">): boolean =>
	status === "seated" || status === "paid" || status === "left";
