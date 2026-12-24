import type { ReservationGuest, ReservationHistory } from "@shared/contracts/booking";
import type { LedgerCalendar } from "@shared/contracts/ledger";
import type { CalendarDay } from "@shared/domain/ledger/calendar";
import { apiFetch, storePath } from "../lib/api";

/**
 * #2197 台帳の «その日の写し» に入っていない物の読み口（何十日ぶんの入り・変更の記録・客の名簿）。
 *
 * 【設計】本物とお試しが同じ形を持つ（LedgerTransport と同じ考え）。画面は useLedgerReads だけを使い、
 * お試しかどうかで分かれない。写しに入れないのは、量が多いのと、客の名簿を端末に残さないため。
 */
export type LedgerReads = {
	calendar: (from: string, to: string, signal?: AbortSignal) => Promise<readonly CalendarDay[]>;
	/** 予約 1 件の変更の記録。新しい順 */
	history: (reservationId: string, cursor: string | null, signal?: AbortSignal) => Promise<ReservationHistory>;
	/** 電話の一部か名前で客を引く。多くても 5 人 */
	findGuests: (query: string, signal?: AbortSignal) => Promise<readonly GuestMatch[]>;
	/** この予約の客が、これまでに何回来たか。名簿とつながっていなければ null */
	guestOf: (reservationId: string, signal?: AbortSignal) => Promise<ReservationGuest | null>;
};
export type GuestMatch = ReservationGuest & { phoneE164: string | null };

export const GUEST_LIMIT = 5;

export const httpReads = (storeId: string): LedgerReads => ({
	calendar: async (from, to, signal) =>
		(await apiFetch<LedgerCalendar>(storePath(storeId, "/calendar"), { query: { from, to }, signal })).days,
	history: (id, cursor, signal) =>
		apiFetch<ReservationHistory>(storePath(storeId, `/reservations/${id}/events`), {
			query: { limit: 50, ...(cursor ? { cursor } : {}) },
			signal,
		}),
	findGuests: async (q, signal) =>
		(
			await apiFetch<{ items: readonly GuestMatch[] }>(storePath(storeId, "/guests"), {
				query: { q, limit: GUEST_LIMIT },
				signal,
			})
		).items,
	guestOf: async (id, signal) =>
		(await apiFetch<{ guest: ReservationGuest | null }>(storePath(storeId, `/reservations/${id}`), { signal })).guest,
});
