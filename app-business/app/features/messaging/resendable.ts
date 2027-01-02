import type { MessageError, MessageSummary } from "@shared/contracts/messaging";
import type { Reservation } from "@shared/domain/ledger/types";
import type { MessageKind } from "@shared/domain/messaging";

/** 再送は «いまの予約の姿» を送り直すので、予約の内容を伝える種類だけ。支払いのリンクや順番の知らせは別の用件になる */
const RESENDABLE: readonly MessageKind[] = [
	"confirmed",
	"requested",
	"request_declined",
	"changed",
	"cancelled",
	"reminder",
];
export const isResendable = (kind: unknown): boolean => RESENDABLE.includes(kind as MessageKind);
/** 再送する種類の指定（`POST .../messages/send`）。来店前の確認だけは、予約の状態から決まらないため指定する */
export const resendKindOf = (kind: unknown): { kind?: "reminder" } => (kind === "reminder" ? { kind } : {});

const SENDABLE: readonly Reservation["status"][] = ["requested", "confirmed", "cancelled"];
/** 通知を送信できる予約か。来店の時刻を過ぎた予約と、来店済みの予約には送信しない（API と同じ条件） */
export const isSendable = (row: Pick<Reservation, "status" | "startMs">, nowMs: number) =>
	row.startMs > nowMs && SENDABLE.includes(row.status);

/** 通知をサイトや取り込み元が行う入口（API の isOurGuest と同じ区分） */
export const NONE_OF: Partial<Record<Reservation["source"], "noneMedia" | "noneImport">> = {
	site_controller: "noneMedia",
	import: "noneImport",
};
/**
 * #2267 メールアドレスの登録が無く、通知を送信できない予約か。店舗が電話で連絡する。
 * 連絡先を閲覧する権限が無い人には、登録の有無が分からないため、送信の記録で判断する
 */
export const isWithoutEmail = (
	row: Pick<Reservation, "source" | "guestEmail">,
	last: Pick<MessageSummary, "error"> | null,
	canReadContact: boolean,
): boolean =>
	row.source !== "walk_in" &&
	!NONE_OF[row.source] &&
	(canReadContact ? row.guestEmail === null : last?.error === "no_contact");

/** お客様が、店舗ページ・アプリ・AI サービスから自分で入れた予約（API の isBookedOnline と同じ区分） */
const BOOKED_ONLINE: readonly Reservation["source"][] = ["store_page", "store_site", "ai_chat"];
/**
 * アプリ内通知で知らせる予約か。`isAppGuest` は API の返却値（MessageList）で、届くまでと、通信が切れている間は無い。
 * 分からない間は null を返し、画面は電話での連絡を案内しない（実際にはアプリ内通知が届く場合がある）
 */
export const isAppGuestOf = (
	{ source }: Pick<Reservation, "source">,
	isAppGuest: boolean | undefined,
): boolean | null => (BOOKED_ONLINE.includes(source) ? (isAppGuest ?? null) : false);

/**
 * 店舗が電話で連絡する予約か。アプリ内通知で知らせる予約と、店舗の承認を待っている予約（伝える結果がまだ無い）には、
 * メールアドレスの登録が無くても、電話での連絡を案内しない
 */
export const isCallNeeded = (
	row: Pick<Reservation, "source" | "guestEmail" | "status">,
	last: Pick<MessageSummary, "error"> | null,
	canReadContact: boolean,
	isAppGuest: boolean | undefined,
): boolean =>
	row.status !== "requested" && isAppGuestOf(row, isAppGuest) === false && isWithoutEmail(row, last, canReadContact);

/** 直前の通知。まだ 1 通も無ければ null */
export type PreviousMessage = Pick<MessageSummary, "kind" | "status" | "error"> &
	Partial<Pick<MessageSummary, "recipient" | "isToldInApp">>;
/** お客様にまだメールを送信していない（1 通も無いか、メールアドレスの登録が無かった） */
export const isFirstMail = (previous: Pick<MessageSummary, "error"> | null) =>
	previous === null || previous.error === "no_contact";
/** 受付箱の「未達」の項目から、未達になった通知を読む */
export const failedMessageOf = (payload: Readonly<Record<string, unknown>>): PreviousMessage => ({
	kind: payload.messageKind as MessageKind,
	status: "bounced",
	error: (payload.reason as MessageError | undefined) ?? null,
	isToldInApp: payload.code === "check_contact",
});

/** 未達のときに案内する対応。アプリ内通知でも知らせたか、電話番号の有無、再送信できるかで変わる */
export const nextStepOf = (hasPhone: boolean, canFix: boolean, isToldInApp = false) =>
	isToldInApp
		? canFix
			? "failedInAppFix"
			: "failedInApp"
		: hasPhone
			? canFix
				? "failedCallOrFix"
				: "failedCall"
			: canFix
				? "failedFix"
				: "failedNone";
