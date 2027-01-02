/**
 * #2242 対応が不要になった受付管理の項目を、台帳の操作と同時に閉じる。
 *
 * 【設計】
 * - 要対応の件数は、画面（app-business の attentionOf）と API（attention-count.ts）が、どちらも未対応の項目から数える。
 *   原因が解消した項目を操作ごとに閉じる処理を書くと、閉じ忘れた操作（退店など）の後に件数が残る。
 *   そのため «まだ対応が必要か» を操作の後の台帳からここで 1 回だけ判定し、すべての操作に適用する。
 * - 閉じた記録は操作と同じまとまり（batch）に入る。操作を元に戻すと、項目も未対応に戻る。
 * - 判定に必要な予約がこの日の台帳に無い項目（ほかの日の予約）には触れない。席の重複の相手を別の日へ移す操作では、
 *   残った側の予約も API が読み込む（ledger.repository.ts の readOverlapMates、#2393）。
 */
import type { MessageKind } from "../messaging/types";
import { isOccupying } from "../reservationStatus";
import type { Draft } from "./draft";
import { conflictsAt, seatsOf, tableIdsOf } from "./select";
import type { InboxItem, LedgerState, Reservation } from "./types";

/** 来店の前に内容を伝えるための通知。来店したか取り消された後は、改めて連絡する必要が無い */
const BEFORE_VISIT: ReadonlySet<string> = new Set<MessageKind>(["confirmed", "requested", "changed", "reminder"]);

/** これから来店する予約 */
const isExpected = (r: Pick<Reservation, "status" | "arrivedMs">) =>
	r.arrivedMs === null && (r.status === "hold" || r.status === "requested" || r.status === "confirmed");

/** 来店の前の通知が未達でも、もう連絡しなくてよい */
export const isNoticeOver = (messageKind: unknown, r: Pick<Reservation, "status" | "arrivedMs">): boolean =>
	BEFORE_VISIT.has(String(messageKind)) && !isExpected(r);

/** 折り返しの電話をお約束した予約（#2368）。通知の未達ではなく、通知を送っていないお客様に店舗から連絡する */
export const CALLBACK = "callback";
/** 折り返しの電話がもう要らない。店舗の都合で取り消した予約は、お客様がまだ返事を待っているため残す */
const isCallbackOver = (r: Reservation): boolean =>
	r.arrivedMs !== null ||
	r.status === "no_show" ||
	r.status === "deleted" ||
	(r.status === "cancelled" && (r.cancelledBy === "guest" || r.cancelledBy === "media"));

const idsOf = (item: InboxItem): readonly string[] =>
	Array.isArray(item.payload.reservationIds) ? (item.payload.reservationIds as string[]) : [];

/** 席の重複・ブロックした卓・未配席。原因が残っているかを、いまの卓割りから判定する */
function isSeatingSettled(state: LedgerState, item: InboxItem, r: Reservation): boolean {
	if (!isOccupying(r.status)) return true;
	const tableIds = tableIdsOf(state, r.id);
	const { code } = item.payload;
	if (code === "unassigned" || code === "seated_without_table") return tableIds.length > 0;
	const [seat] = seatsOf(state, r.id);
	// 卓を外した予約は «未配席» として知らせるため、席の重複としては閉じる
	if (!seat) return true;
	const others = idsOf(item);
	// ほかの日の予約は、その日の予約とブロックの全部は読み込んでいない。相手がそろっている席の重複だけを判定する
	const isWhole = r.serviceDate === state.serviceDate;
	if (!isWhole && (code !== "overlapped" || others.some((id) => !state.reservations[id]))) return false;
	return (code === "table_blocked" || code === "overlapped") && !isClashing(state, item, r);
}

/** 知らせの原因になった重複・ブロックが、いまの卓割りに残っているか */
function isClashing(state: LedgerState, item: InboxItem, r: Reservation): boolean {
	const [seat] = seatsOf(state, r.id);
	if (!seat) return false;
	const found = conflictsAt(state, tableIdsOf(state, r.id), seat, r.partySize, new Set([r.id]));
	const { code } = item.payload;
	if (code === "table_blocked") return found.blockIds.length > 0;
	return code === "overlapped" && found.reservationIds.some((id) => idsOf(item).includes(id));
}

/** 同じお客様の予約が、もう 1 件しか残っていない */
function isDuplicateSettled(state: LedgerState, item: InboxItem, r: Reservation): boolean {
	if (!isOccupying(r.status)) return true;
	const others = idsOf(item).map((id) => state.reservations[id]);
	return others.length > 0 && others.every((other) => other !== undefined && !isOccupying(other.status));
}

/** 原因が解消し、対応が不要になったか */
export function isSettled(state: LedgerState, item: InboxItem): boolean {
	const r = item.reservationId === null ? undefined : state.reservations[item.reservationId];
	if (!r) return false;
	switch (item.kind) {
		case "overlap":
			return isSeatingSettled(state, item, r);
		case "duplicate":
			return isDuplicateSettled(state, item, r);
		case "delivery_failed":
			return item.payload.code === CALLBACK ? isCallbackOver(r) : isNoticeOver(item.payload.messageKind, r);
		case "risk":
			return !isExpected(r);
		default:
			return false;
	}
}

/**
 * #2405 卓を選び直した予約の、席の知らせを閉じる。重ねる指定で選び直した後など、重複・ブロックが残っている知らせは、
 * まだ対応が必要なので残す。別の日から移した予約の知らせは、相手がこの日の台帳に無く、残った重複も無いので閉じる
 */
export function closeReseated(draft: Draft, reservationId: string): void {
	const r = draft.reservation(reservationId);
	for (const item of Object.values(draft.state.inbox)) {
		if (item.status !== "open" || item.reservationId !== reservationId || item.kind !== "overlap") continue;
		if (!isClashing(draft.state, item, r)) draft.closeInbox(item.id);
	}
}

/** この操作の前から未対応だった項目だけを見る。操作で元に戻した項目を、その場で閉じ直さない */
export function closeSettled(draft: Draft): void {
	for (const { id, status } of Object.values(draft.original.inbox)) {
		const item = draft.state.inbox[id];
		if (status === "open" && item?.status === "open" && isSettled(draft.state, item)) draft.closeInbox(id);
	}
}
