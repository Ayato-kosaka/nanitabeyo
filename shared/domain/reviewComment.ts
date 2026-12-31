/**
 * #2377 レビューへのコメントと、店舗からの返信（`dish_review_comments`）の規則と、通知の文。
 *
 * 【設計】
 * - 通知の文は、API（プッシュ通知）だけが使う。「お知らせ」の一覧の文は、app-expo の locales にある（いいねと同じ分け方）。
 * - 本文は、プッシュ通知に入れない。端末のロック画面に表示され、配信の会社も通るため。
 */
import type { NoticeLanguage } from "./guestNotice";

export const COMMENT_MAX = 1000;

/** 空白以外の文字。DB の CHECK 制約の空白（半角・全角の空白、改行、U+00A0、U+200B）を、すべて含む */
const NOT_BLANK = /[^\s\u200B]/;
/** DB に保存できない文字: U+0000 と、対になっていないサロゲート（途中で切れた絵文字） */
const NOT_STORABLE = /[\0\p{Surrogate}]/u;

/** 登録できる本文か。先頭の字下げと改行は、本文の一部として保存する。文字数は DB と同じ数え方（絵文字は 1 文字）とする */
export const isCommentBody = (value: unknown): value is string =>
	typeof value === "string" &&
	NOT_BLANK.test(value) &&
	!NOT_STORABLE.test(value) &&
	Array.from(value).length <= COMMENT_MAX;

/** `notifications.target_table`。target_id は、通知の元になったコメント */
export const COMMENT_NOTICE = "dish_review_comments";
/**
 * `notifications.action_type`。相手は、利用者（actor）または店舗。
 * comment: 自分のレビューに、コメントが付いた / store_reply: 自分のレビューに、店舗が返信した / reply: 自分のコメントに、返信が付いた
 */
export const COMMENT_NOTICE_KINDS = ["comment", "store_reply", "reply"] as const;
export type CommentNoticeKind = (typeof COMMENT_NOTICE_KINDS)[number];

/** プッシュ通知の本文。題名には、相手の名前または店舗の名前を入れる */
export const COMMENT_NOTICE_TEXTS: Readonly<Record<CommentNoticeKind, Readonly<Record<NoticeLanguage, string>>>> = {
	comment: {
		ar: "علّق على تقييمك",
		en: "Commented on your review",
		es: "Comentó tu reseña",
		fr: "A commenté votre avis",
		hi: "आपकी समीक्षा पर टिप्पणी की",
		ja: "あなたのレビューにコメントしました",
		ko: "귀하의 리뷰에 댓글을 남겼습니다",
		zh: "评论了你的评价",
	},
	store_reply: {
		ar: "رد على تقييمك",
		en: "Replied to your review",
		es: "Respondió a tu reseña",
		fr: "A répondu à votre avis",
		hi: "आपकी समीक्षा का जवाब दिया",
		ja: "あなたのレビューに返信しました",
		ko: "귀하의 리뷰에 답글을 남겼습니다",
		zh: "回复了你的评价",
	},
	reply: {
		ar: "رد على تعليقك",
		en: "Replied to your comment",
		es: "Respondió a tu comentario",
		fr: "A répondu à votre commentaire",
		hi: "आपकी टिप्पणी का जवाब दिया",
		ja: "あなたのコメントに返信しました",
		ko: "귀하의 댓글에 답글을 남겼습니다",
		zh: "回复了你的评论",
	},
};
