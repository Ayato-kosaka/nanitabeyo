import {
	isGuestNoticeKind,
	REMINDER_REPLIES,
	type GuestNoticeData,
	type GuestNoticeKind,
	type ReminderReply,
} from "@shared/domain/guestNotice";
import { COMMENT_NOTICE } from "@shared/domain/reviewComment";
import type { Href } from "expo-router";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const idOf = (value: unknown): string | null => (typeof value === "string" && UUID.test(value) ? value : null);

/** 予約の通知から開く画面。プッシュ通知と «お知らせ» の一覧で同じ所を開く */
export function noticeHref(
	{ kind, reservationId, restaurantId }: Omit<GuestNoticeData, "type">,
	locale: string,
	reply?: ReminderReply | null,
): Href {
	if (kind === "visit_followup" && restaurantId) {
		return { pathname: "/[locale]/restaurant/[restaurantId]/review", params: { locale, restaurantId } };
	}
	if (!reservationId) return { pathname: "/[locale]/bookings", params: { locale } };
	return {
		pathname: "/[locale]/bookings/[bookingId]",
		params: { locale, bookingId: reservationId, ...(reply ? { reply } : {}) },
	};
}

/** プッシュ通知の data と、押されたボタンを読む。予約の通知でなければ null */
export function readNoticePush(
	data: unknown,
	actionIdentifier: string,
): { notice: Omit<GuestNoticeData, "type">; reply: ReminderReply | null } | null {
	const { type, kind, reservationId, restaurantId } = (data ?? {}) as Partial<Record<keyof GuestNoticeData, unknown>>;
	if (type !== "booking" || typeof kind !== "string" || !isGuestNoticeKind(kind)) return null;
	return {
		notice: { kind: kind as GuestNoticeKind, reservationId: idOf(reservationId), restaurantId: idOf(restaurantId) },
		reply: REMINDER_REPLIES.find((reply) => reply === actionIdentifier) ?? null,
	};
}

/** #2403 コメント・返信の通知の data から、コメントの ID を読む。コメントの通知でなければ null */
export function readCommentPush(data: unknown): string | null {
	const { type, commentId } = (data ?? {}) as { type?: unknown; commentId?: unknown };
	return type === COMMENT_NOTICE ? idOf(commentId) : null;
}

export const readReply = (value: unknown): ReminderReply | null =>
	REMINDER_REPLIES.find((reply) => reply === value) ?? null;
