/**
 * #2194 予約の一覧・詳細・履歴・空席・申し送り（店向け）の入出力。客の口は `guestBooking.ts`。
 *
 * 【設計】店の予約の作成・変更・状態の操作は、すべて `ledger.ts` の `POST .../mutations` に台帳の操作として送る。
 * ここに «店の人の作成» の口は無い。入口が 2 つあると、履歴・取り消し・オフラインの扱いがずれる。
 */
import { z } from "zod";
import {
	RESERVATION_SOURCES,
	type CourseLine,
	type LedgerEvent,
	type Reservation,
	type SeatAssignment,
} from "../domain/ledger/types";
import { RESERVATION_STATUSES } from "../domain/reservationStatus";
import { addDays } from "../domain/serviceDate";
import { dateSchema, idSchema, pageInput, queryBoolean, queryInt, queryList, textSchema, type Page } from "./common";

export const isWithin = (from: string, to: string, days: number) => from <= to && to <= addDays(from, days);
export const rangeProblem = { message: "date_range", path: ["to"] };

// ==== 店向け ====

/** `GET /v1/business/stores/:storeId/reservations`。その日の台帳は snapshot を使う。ここは日をまたぐ検索 */
export const reservationListInput = pageInput
	.extend({
		from: dateSchema,
		to: dateSchema,
		status: queryList(RESERVATION_STATUSES).optional(),
		source: queryList(RESERVATION_SOURCES).optional(),
		/** 氏名・電話の一部・予約の番号 */
		q: textSchema(100).optional(),
		guestId: idSchema.optional(),
		unassigned: queryBoolean.optional(),
		order: z.enum(["start_asc", "start_desc", "created_desc"]).default("start_asc"),
	})
	.refine((input) => isWithin(input.from, input.to, 366), rangeProblem);
export type ReservationListInput = z.output<typeof reservationListInput>;

export type ReservationListItem = Pick<
	Reservation,
	| "id"
	| "code"
	| "status"
	| "partySize"
	| "childCount"
	| "startMs"
	| "endMs"
	| "serviceDate"
	| "source"
	| "sourceMedia"
	| "guestId"
	| "guestName"
	| "guestPhoneE164"
	| "allergies"
	| "occasion"
	| "tags"
	| "isPrivateHire"
	| "isUnassigned"
	| "paymentStatus"
	| "createdMs"
> & {
	/** その日の台帳を開いていなくても読めるように、名前まで付ける */
	tables: readonly { id: string; name: string }[];
	courseNames: readonly string[];
};
export type ReservationList = Page<ReservationListItem>;

/** `GET .../reservations/:id` */
export type ReservationDetail = {
	reservation: Reservation;
	seats: readonly SeatAssignment[];
	tables: readonly { id: string; name: string }[];
	courses: readonly CourseLine[];
	/** 顧客とつながっていて、見る権限があるときだけ */
	guest: ReservationGuest | null;
	takenByName: string | null;
	/** この詳細を読んだ時点の `change_log` の番号。これより古い変更の知らせは捨ててよい */
	seq: number;
};
export type ReservationGuest = {
	id: string;
	name: string;
	/** 乗り換えの前の来店も足した回数 */
	visitCount: number;
	noShowCount: number;
	cancelCount: number;
	lastVisitMs: number | null;
	isVip: boolean;
	isBlocked: boolean;
	tags: readonly string[];
	allergies: readonly string[];
	note: string | null;
};

/** `GET .../reservations/:id/events`。新しい順。同じ batchId は 1 回の操作で、まとめて元に戻せる */
export const reservationEventsInput = pageInput;
export type ReservationHistoryItem = LedgerEvent & {
	id: string;
	/** 共用端末からの操作なら、その端末の名前 */
	deviceName: string | null;
	/** サーバーに届いた時刻。occurredMs と離れていれば «切れている間の操作» */
	recordedMs: number;
};
export type ReservationHistory = Page<ReservationHistoryItem>;

export const partyQuery = {
	partySize: queryInt(1, 1000),
	childCount: queryInt(0, 1000).optional(),
	courseId: idSchema.optional(),
	seatTypeId: idSchema.optional(),
};
const slotQuery = { date: dateSchema, ...partyQuery };
/**
 * `GET .../availability`。返事は `AvailabilityResult`（shared/domain/availability）。
 * 開いている日の空席は、画面が手元の台帳で `slotsOf` を呼ぶ。ここは台帳を持っていない日・AI・電話のため
 */
export const availabilityInput = z.object({
	...slotQuery,
	durationMinutes: queryInt(5, 1440).optional(),
	/** 日時を変える予約。自分の席を «埋まっている» と数えない */
	exceptReservationId: idSchema.optional(),
});
export type AvailabilityInput = z.output<typeof availabilityInput>;
