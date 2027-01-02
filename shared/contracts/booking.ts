/**
 * #2194 予約の一覧・詳細・履歴・空席・申し送り（店向け）の入出力。客の口は `guestBooking.ts`。
 *
 * 【設計】店の予約の作成・変更・状態の操作は、すべて `ledger.ts` の `POST .../mutations` に台帳の操作として送る。
 * ここに «店の人の作成» の口は無い。入口が 2 つあると、履歴・取り消し・オフラインの扱いがずれる。
 */
import { z } from "zod";
import type { AttendanceBasis } from "../domain/attendance";
import type { AvailabilityResult } from "../domain/availability";
import { MAX_MOVE_MANY, type MoveManyPlan } from "../domain/ledger/bulk";
import type { LedgerReasonCode } from "../domain/ledger/reasons";
import {
	RESERVATION_SOURCES,
	type CourseLine,
	type LedgerEvent,
	type Reservation,
	type SeatAssignment,
} from "../domain/ledger/types";
import { RESERVATION_STATUSES } from "../domain/reservationStatus";
import { addDays } from "../domain/serviceDate";
import type { MessageSummary } from "./messaging";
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
		/**
		 * 来店前の確認へのお客様の回答。confirmed: 回答あり / unanswered: 確認を送信したが、回答が無い確定済みの予約
		 * （送信できなかった場合と未達の場合を含む。電話で連絡する対象）
		 */
		guestConfirmation: z.enum(["confirmed", "unanswered"]).optional(),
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
	/** 来店前の確認に、お客様が回答した日時。回答が無ければ null */
	| "guestConfirmedMs"
> & {
	/** その日の台帳を開いていなくても読めるように、名前まで付ける */
	tables: readonly { id: string; name: string }[];
	courseNames: readonly string[];
	/** 最後にお客様へ送った通知。1 通も無ければ null */
	lastMessage: MessageSummary | null;
	/** 最後に送った「来店前の確認」。まだ送っていなければ null */
	reminder: MessageSummary | null;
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
	/** お客様への通知の種類・日時・結果。新しい順（50 件まで） */
	messages: readonly MessageSummary[];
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

/** `GET .../reservations/attendance?date=`。その日の予約ごとに、来店の見込みの材料 */
export const attendanceInput = z.object({ date: dateSchema });
export type AttendanceOutlook = {
	/** 何日さかのぼって数えたか */
	historyDays: number;
	items: readonly {
		reservationId: string;
		/** この客の、これまでの来店・無断・取消。顧客とつながっていない・見る権限が無ければ null */
		guest: { visitCount: number; noShowCount: number; cancelCount: number } | null;
		/** 条件の近い、過去の予約の結果 */
		basis: AttendanceBasis;
	}[];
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
 * `GET .../availability`。
 * 開いている日の空席は、画面が手元の台帳で `slotsOf` を呼ぶ。ここは台帳を持っていない日・ほかの店・AI・電話のため
 */
export const availabilityInput = z.object({
	...slotQuery,
	/** 希望の時刻（その日の 0 時からの分）。渡すと、席の種類ごとの空きと、入らないときの案も返す */
	minute: queryInt(0, 2880).optional(),
	durationMinutes: queryInt(5, 1440).optional(),
	/** 日時を変える予約。自分の席を «埋まっている» と数えない */
	exceptReservationId: idSchema.optional(),
});
export type AvailabilityInput = z.output<typeof availabilityInput>;
export type StoreAvailability = AvailabilityResult & {
	/** 希望の時刻に、席の種類ごとに何卓使えるか */
	seatTypes: readonly { id: string; name: string; isAvailable: boolean; remainingTables: number }[];
	/** 希望の時刻に入らないときだけ */
	alternatives: StoreAlternatives | null;
};
export type StoreAlternatives = {
	times: readonly { startMs: number; minute: number }[];
	days: readonly { date: string; startMs: number; minute: number }[];
	/** «ほかの店も案内する» を選んだ、同じ事業者の店。ネットに出している席だけを見る。key は予約ページの鍵 */
	stores: readonly { key: string; name: string; startMs: number; minute: number }[];
	canWait: boolean;
};

// ==== まとめて動かす ====

/**
 * `POST .../reservations/move-plan`。台帳は変えず、動かした結果の一覧だけを返す（`planMoveMany`）。
 * 当てるときは、返した `command` を `POST .../mutations` に送る。1 回の操作なので、元に戻すのも 1 回。
 */
export const movePlanInput = z
	.object({
		date: dateSchema,
		ids: z.array(idSchema).min(1).max(MAX_MOVE_MANY).optional(),
		shiftMinutes: z.number().int().min(-720).max(720).optional(),
		avoidTableIds: z.array(idSchema).min(1).max(300).optional(),
	})
	.refine((input) => Boolean(input.shiftMinutes || input.avoidTableIds), { message: "nothing_to_move" })
	.refine((input) => Boolean(input.ids || input.avoidTableIds), { message: "nothing_to_move", path: ["ids"] });
export type MovePlanInput = z.output<typeof movePlanInput>;
export type MovePlan = MoveManyPlan;

// ==== 申し送り ====

export const handoverListInput = z.object({ date: dateSchema });
const handover = {
	body: textSchema(1000),
	/** この日まで出し続ける。省くとその日だけ */
	showUntil: dateSchema.nullable(),
	servicePeriodId: idSchema.nullable(),
	isPinned: z.boolean(),
};
export const createHandoverInput = z
	.object({
		/** 画面が決めて送る。同じ ID の送り直しは 2 件にならない */
		id: idSchema,
		serviceDate: dateSchema,
		body: handover.body,
		showUntil: handover.showUntil.default(null),
		servicePeriodId: handover.servicePeriodId.default(null),
		isPinned: handover.isPinned.default(false),
	})
	.refine((input) => !input.showUntil || isWithin(input.serviceDate, input.showUntil, 366), {
		message: "date_range",
		path: ["showUntil"],
	});
export type CreateHandoverInput = z.output<typeof createHandoverInput>;
export const updateHandoverInput = z.object(handover).partial();
export type UpdateHandoverInput = z.output<typeof updateHandoverInput>;
export type HandoverNote = {
	id: string;
	serviceDate: string;
	showUntil: string | null;
	servicePeriodId: string | null;
	/** 客のことが書かれるので、見る権限が無い人（名前を選ぶ前の共用端末など）には null */
	body: string | null;
	isPinned: boolean;
	authorName: string | null;
	createdMs: number;
	updatedMs: number;
	isReadByMe: boolean;
	readBy: readonly { name: string; readMs: number }[];
};
/** 固定したものが先、そのあと新しい順 */
export type HandoverNotes = { items: readonly HandoverNote[] };

// ==== 断った数 ====

/**
 * `POST .../declined-requests`。電話や店頭で、店の人が断ったとき。客が誰かは受け取らない。
 * 取り消しは `DELETE .../declined-requests/:id`（無い ID でも成功）。
 *
 * #2303 【設計】1 組のお客様への対応を 1 件に数える条件は、id が同じこと。
 * - id には、予約の登録画面が新しい予約に付ける ID（`reservation.create` の id）を渡す。登録画面を 1 回開いて
 *   閉じるまでを 1 組への対応とみなし、時刻や人数を変えて記録し直しても、最後の内容の 1 件だけが残る
 * - 記録した後に、同じ登録画面で別の時刻に予約できたら、«その後に予約できた組»（recovered）に数える
 * - 客が誰かは持たないので、電話を切ってかけ直した場合と、ネット予約と電話の両方の場合は、別の組に数える
 */
export const recordDeclinedInput = z.object({
	id: idSchema,
	date: dateSchema,
	minute: z.number().int().min(0).max(2880),
	partySize: z.number().int().min(1).max(1000),
	source: z.enum(["phone", "walk_in", "staff"]),
});
export type RecordDeclinedInput = z.output<typeof recordDeclinedInput>;
export type DeclinedRecord = {
	id: string;
	/** 記録した時点の台帳から決めた理由 */
	reason: LedgerReasonCode;
	/** 日報と分析の «満席によるお断り» に数えるか。営業時間の外などの理由では数えない */
	isFull: boolean;
};
/**
 * `GET .../declined-requests/records?date=`。日報から開く、その日のお断りの記録（#2303）。
 * 店舗で記録したもの（requestId がある）が先、そのあとネット予約などの自動の記録。それぞれ新しい順
 */
export const declinedEntriesInput = z.object({ date: dateSchema });
export type DeclinedEntry = {
	id: string;
	/** 店舗で記録したものだけにある。取り消し（`DELETE .../declined-requests/:id`）に使う */
	requestId: string | null;
	/** その日の 0 時からの分。時刻を聞く前に断ったものは null */
	minute: number | null;
	partySize: number;
	source: Reservation["source"];
	reason: LedgerReasonCode;
	/** 日報と分析の «満席によるお断り» に数えているか */
	isFull: boolean;
	/** そのあと、別の時刻・別の店で予約できた */
	isRecovered: boolean;
	recordedMs: number;
};
export type DeclinedEntries = {
	items: readonly DeclinedEntry[];
	/** 自動の記録が多く、古いものを省いた */
	hasMore: boolean;
};
export const declinedInput = z
	.object({ from: dateSchema, to: dateSchema })
	.refine((input) => isWithin(input.from, input.to, 366), rangeProblem);
export type DeclinedSummary = {
	/** 断った組と人数 */
	count: number;
	covers: number;
	/** そのあと、別の時刻・別の店で予約できた組 */
	recoveredCount: number;
	byDate: readonly { date: string; count: number; covers: number }[];
	/** 1 時間ごと。hour は営業日の時（25 = 翌 1 時） */
	byHour: readonly { hour: number; count: number; covers: number }[];
	byReason: readonly { reason: LedgerReasonCode; count: number }[];
	bySource: readonly { source: Reservation["source"]; count: number }[];
};
