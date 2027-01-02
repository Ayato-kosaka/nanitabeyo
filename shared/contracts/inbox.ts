/**
 * #2194 受付箱の API（`/v1/business/stores/:storeId/inbox`）の入出力。
 *
 * 【設計】
 * - «確認済みにする»・«受ける / 断る»・«空いた席を知らせる» は台帳の操作なので、`POST .../mutations` に送る
 *   （切断中も押せて、だれが押したかが 1 つの履歴に残る）。ここにあるのは、日をまたいで読む口と担当だけ。
 * - 予約の名前や時刻は、台帳をその日まで開いていなくても読めるように付けて返す。
 */
import { z } from "zod";
import { INBOX_KINDS, type InboxItem, type ReservationSource, type WaitlistStatus } from "../domain/ledger/types";
import type { ReservationStatus } from "../domain/reservationStatus";
import { idSchema, pageInput, queryList, type Page } from "./common";

export const inboxListInput = pageInput.extend({
	status: z.enum(["open", "done"]).default("open"),
	kind: queryList(INBOX_KINDS).optional(),
	/** 自分が担当のものだけ */
	assigneeStaffId: idSchema.optional(),
});
export type InboxListInput = z.output<typeof inboxListInput>;

export type InboxReservation = {
	id: string;
	code: string;
	status: ReservationStatus;
	lockNo: number;
	serviceDate: string;
	startMs: number;
	partySize: number;
	source: ReservationSource;
	/** サイトの名前など */
	sourceMedia: string | null;
	guestName: string | null;
	guestId: string | null;
	/** 発信の 1 タップに使う。見る権限が無ければ null */
	guestPhoneE164: string | null;
	guestRequest: string | null;
	allergies: readonly string[];
	occasion: string | null;
	tables: readonly string[];
	courses: readonly string[];
	/** 返事の期限。過ぎると自動でお断りになる */
	requestExpiresMs: number | null;
};
export type InboxWaiting = {
	id: string;
	status: WaitlistStatus;
	guestName: string;
	partySize: number;
	serviceDate: string;
	desiredFromMs: number | null;
	desiredToMs: number | null;
	offerExpiresMs: number | null;
};
export type InboxEntry = InboxItem & {
	assignee: { id: string; name: string } | null;
	reservation: InboxReservation | null;
	/** payload.reservationIds（二重の疑い・重なり）の相手 */
	others: readonly InboxReservation[];
	waiting: readonly InboxWaiting[];
};
export type InboxList = Page<InboxEntry> & {
	/** 種類ごとの、まだ見ていない件数 */
	openCounts: Readonly<Partial<Record<InboxItem["kind"], number>>>;
};

/** `PUT .../inbox/:id/assignee` */
export const assignInboxInput = z.object({ staffId: idSchema.nullable() });

/**
 * `POST .../inbox/:id/merge`。二重に入った予約を 1 件にする。残すほうに要望・アレルギー・連絡先を足し、コースが無ければ
 * もう一方のコースを引き継ぐ。画面に表示した版（lockNo）の後に店舗が変更していたら、`EDITED_BY_OTHERS`（#2405）
 */
export const mergeReservationsInput = z.object({
	keepId: idSchema,
	keepLockNo: z.number().int().min(0),
	dropId: idSchema,
	dropLockNo: z.number().int().min(0),
	requestId: idSchema,
});
export type MergeReservationsInput = z.output<typeof mergeReservationsInput>;
