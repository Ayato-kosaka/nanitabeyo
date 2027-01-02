import type { ReservationDetail, ReservationGuest, ReservationHistory } from "@shared/contracts/booking";
import type { GuestLookup, GuestMatch as GuestLookupMatch } from "@shared/contracts/guests";
import type { LedgerCalendar } from "@shared/contracts/ledger";
import type { CalendarDay } from "@shared/domain/ledger/calendar";
import { apiFetch, storePath } from "../lib/api";
import { toE164 } from "../lib/phone";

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
	/** 電話か名前で客を引く。多くても 5 人。電話は全部か下 4 桁 */
	findGuests: (query: string, signal?: AbortSignal) => Promise<readonly GuestMatch[]>;
	/** 予約 1 件の «どの日か» と名簿の客。ほかの画面から日の分からないまま開いたときと、来店の回数を出すのに使う */
	detailOf: (reservationId: string, signal?: AbortSignal) => Promise<ReservationLookup | null>;
};
/** 予約の入力に写す分だけ。連絡先を見る権限が無い人には、電話が下 4 桁だけで返り、メールアドレスは返らない */
export type GuestMatch = Pick<
	GuestLookupMatch,
	| "id"
	| "name"
	| "phoneE164"
	| "phoneLast4"
	| "email"
	| "visitCount"
	| "noShowCount"
	| "lastVisitMs"
	| "allergies"
	| "tags"
	| "isVip"
	| "isBlocked"
	| "preferences"
	| "note"
>;

export type ReservationLookup = { serviceDate: string; guest: ReservationGuest | null };

export const GUEST_LIMIT = 5;

export const httpReads = (storeId: string): LedgerReads => ({
	calendar: async (from, to, signal) =>
		(await apiFetch<LedgerCalendar>(storePath(storeId, "/calendar"), { query: { from, to }, signal })).days,
	history: (id, cursor, signal) =>
		apiFetch<ReservationHistory>(storePath(storeId, `/reservations/${id}/events`), {
			query: { limit: 50, ...(cursor ? { cursor } : {}) },
			signal,
		}),
	findGuests: async (text, signal) => {
		const phone = toE164(text);
		const query = phone ? { phone } : { q: text.trim() };
		return (await apiFetch<GuestLookup>(storePath(storeId, "/guests/lookup"), { query, signal })).items;
	},
	detailOf: async (id, signal) => {
		const detail = await apiFetch<ReservationDetail>(storePath(storeId, `/reservations/${id}`), { signal });
		return { serviceDate: detail.reservation.serviceDate, guest: detail.guest };
	},
});
