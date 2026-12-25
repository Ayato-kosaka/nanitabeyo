import type { PublicCouponList, ReservationCoupon } from "@shared/contracts/coupons";
import type {
	GuestBookingPage,
	GuestBookingSummary,
	GuestCalendar,
	GuestCancelPreview,
	GuestChangeInput,
	GuestConfirmInput,
	GuestCreateResult,
	GuestHold,
	GuestHoldInput,
	GuestReservation,
	GuestReservationList,
	GuestSlots,
	GuestWait,
	GuestWaitInput,
} from "@shared/contracts/guestBooking";
import type { QueryRestaurantDishMediaResponse } from "@shared/api/v1/res";
import { useMemo } from "react";
import { useAPICall } from "@/hooks/useAPICall";
import { asApiList } from "@/lib/apiList";

export type PartyChoice = {
	partySize: number;
	childCount: number;
	seatTypeId?: string | null;
	courseId?: string | null;
};
/** 断られることが普通に起きる（満席・締め切り・無い予約）。障害として数えない */
const REFUSALS = [400, 404, 409, 410, 422, 429] as const;

const store = (key: string, rest = "") => `v1/restaurants/${encodeURIComponent(key)}/booking${rest}`;
const booking = (token: string, rest = "") => `v1/booking/${encodeURIComponent(token)}${rest}`;
const wait = (token: string, rest = "") => `v1/booking/waitlist/${encodeURIComponent(token)}${rest}`;

/** 予約の API（shared/contracts/guestBooking.ts）を呼ぶ所。ここ以外で予約の URL を組み立てない */
export function useBookingApi() {
	const { callBackend } = useAPICall();
	return useMemo(() => {
		const get = <R>(endpoint: string, query: object = {}, signal?: AbortSignal) =>
			callBackend<Record<string, unknown>, R>(endpoint, {
				method: "GET",
				requestPayload: { ...query },
				signal,
				expectedStatuses: REFUSALS,
			});
		const send = <R>(method: "POST" | "PATCH" | "DELETE", endpoint: string, body: object = {}) =>
			callBackend<Record<string, unknown>, R>(endpoint, {
				method,
				requestPayload: { ...body },
				expectedStatuses: REFUSALS,
			});
		return {
			summary: (key: string, query: { partySize?: number; date?: string }, signal?: AbortSignal) =>
				get<GuestBookingSummary>(store(key), query, signal),
			page: (key: string, signal?: AbortSignal) => get<GuestBookingPage>(store(key, "/page"), {}, signal),
			calendar: (key: string, party: PartyChoice, range: { from: string; to: string }, signal?: AbortSignal) =>
				get<GuestCalendar>(store(key, "/calendar"), { ...party, ...range }, signal),
			/** minute を付けると、その時刻に入れないときの案も返る */
			slots: (key: string, party: PartyChoice, date: string, minute: number | null, signal?: AbortSignal) =>
				get<GuestSlots>(store(key, "/slots"), { ...party, date, minute }, signal),
			/** 期間が終わっていないクーポン。始まる前のものも入る */
			coupons: (key: string, signal?: AbortSignal) =>
				get<PublicCouponList>(`v1/restaurants/${encodeURIComponent(key)}/coupons`, {}, signal),
			/** 店舗のサムネイル。店舗詳細と同じく、料理の投稿の 1 件目を使う */
			thumbnail: async (restaurantId: string, signal?: AbortSignal): Promise<string | null> => {
				const { data } = await get<QueryRestaurantDishMediaResponse>(
					`v1/restaurants/${encodeURIComponent(restaurantId)}/dish-media`,
					{},
					signal,
				);
				return (
					asApiList(data).find(({ dish_media }) => dish_media.thumbnailImageUrl)?.dish_media.thumbnailImageUrl ?? null
				);
			},
			hold: (key: string, body: GuestHoldInput) => send<GuestHold>("POST", store(key, "/holds"), body),
			changeHold: (token: string, body: object) => send<GuestHold>("PATCH", booking(token, "/hold"), body),
			releaseHold: (token: string) => send<unknown>("DELETE", booking(token, "/hold")),
			confirm: (token: string, body: GuestConfirmInput) =>
				send<GuestCreateResult>("POST", booking(token, "/confirm"), body),
			reservation: (token: string, signal?: AbortSignal) => get<GuestReservation>(booking(token), {}, signal),
			/** 予約に付いているクーポン */
			coupon: (token: string, signal?: AbortSignal) => get<ReservationCoupon>(booking(token, "/coupon"), {}, signal),
			changeSlots: (
				token: string,
				query: { partySize: number; date: string; minute: number | null },
				signal?: AbortSignal,
			) => get<GuestSlots>(booking(token, "/slots"), query, signal),
			change: (token: string, body: GuestChangeInput) => send<unknown>("PATCH", booking(token), body),
			cancelPreview: (token: string, signal?: AbortSignal) =>
				get<GuestCancelPreview>(booking(token, "/cancel-preview"), {}, signal),
			cancel: (token: string, body: { reason: string | null; shownFeeMinor: number }) =>
				send<unknown>("POST", booking(token, "/cancel"), body),
			late: (token: string, minutes: number) => send<unknown>("POST", booking(token, "/late"), { minutes }),
			/** 来店の予定に変わりがないことを、店へ伝える */
			reconfirm: (token: string) => send<unknown>("POST", booking(token, "/reconfirm")),
			mine: (signal?: AbortSignal) => get<GuestReservationList>("v1/booking/mine", {}, signal),
			joinWaitlist: (key: string, body: GuestWaitInput) => send<GuestWait>("POST", store(key, "/waitlist"), body),
			wait: (token: string, signal?: AbortSignal) => get<GuestWait>(wait(token), {}, signal),
			acceptWait: (token: string, body: { id: string; startMs: number }) =>
				send<GuestCreateResult>("POST", wait(token, "/accept"), body),
			leaveWait: (token: string) => send<unknown>("POST", wait(token, "/leave")),
		};
	}, [callBackend]);
}
export type BookingApi = ReturnType<typeof useBookingApi>;
