/**
 * #2197 / #2377 口コミへの返信と、店舗情報の修正依頼（店向け）の入出力。
 *
 * 【設計】
 * - 返信は、店舗の公式アカウントの名義で公開する。口コミ 1 件への返信は 1 件とし、口コミに付いたコメントへの返信は、
 *   件数を制限しない。写真・動画の投稿には返信できない。
 * - 店舗は投稿も口コミも消せない。通報を受けて運営が判断する。店舗が消せると、残った口コミを客が信じなくなる。
 * - 投稿した人の情報は、一般向けに出ている名前だけを返す。連絡先や利用者の ID は店舗へ渡さない。
 * - 修正依頼の «だれが» は返さない。答えは «修正した / 今の情報が正しい» の 2 つ。営業時間・メニュー・コースは、店舗の回答で
 *   完了する。店名と閉店は、店舗が認めると変更の申請になり、運営が承認または却下した時点で完了する。
 */
import { z } from "zod";
import { CONTENT_REPORT_REASON_CODES } from "../api/v1/constants/contentReports";
import type { RestaurantReportField, RestaurantReportStatus } from "../api/v1/constants/restaurantReports";
import { COMMENT_MAX, isCommentBody } from "../domain/reviewComment";
import { isStorableText } from "../domain/storableText";
import { idSchema, pageInput, queryBoolean, textSchema, type Page } from "./common";

export const REPLY_MAX = COMMENT_MAX;
export const VOICE_KINDS = ["review", "post"] as const;
/** review: 口コミ（評価と文）/ post: 写真・動画の投稿 */
export type VoiceKind = (typeof VOICE_KINDS)[number];

export type StoreReply = {
	body: string;
	/** お客様に表示しているか。店舗ページが非公開の間と、返信の機能の公開の前は、保存だけを行う */
	isPublished: boolean;
	updatedMs: number;
	lockNo: number;
};
export type Voice = {
	id: string;
	kind: VoiceKind;
	/** 料理の種類 */
	dishName: string | null;
	authorName: string | null;
	rating: number | null;
	comment: string | null;
	thumbnailUrl: string | null;
	/** SNS の投稿なら元の URL */
	url: string | null;
	createdMs: number;
	reply: StoreReply | null;
	/** この店舗が通報して、運営が確認している */
	isFlagged: boolean;
};
/** `GET voices` */
export const voicesInput = pageInput.extend({
	kind: z.enum(VOICE_KINDS).optional(),
	/** true: まだ返信していないものだけ */
	unanswered: queryBoolean.optional(),
	/** この評価以下だけ */
	maxRating: z.coerce.number().int().min(1).max(5).optional(),
});
export type VoicePage = Page<Voice>;
/** `GET voices/summary` */
export type VoiceSummary = {
	reviewCount: number;
	averageRating: number | null;
	postCount: number;
	openReportCount: number;
	canPublish: boolean;
	isLinked: boolean;
};

/** 前後の空白を取り除かない。先頭の字下げと改行は、返信の一部として公開するため */
const replyBody = z.string().refine(isCommentBody);
/** `PUT voices/review/:id/reply`。lockNo は書き直すときだけ */
export const replyInput = z.object({ body: replyBody, lockNo: z.number().int().min(0).optional() });

/** 口コミに付いたコメント 1 件。利用者のコメントと、この店舗の返信 */
export type VoiceComment = {
	id: string;
	/** 返信先のコメント。口コミへの直接のコメントでは null */
	replyToId: string | null;
	/** この店舗の返信。false は利用者のコメント */
	isStore: boolean;
	/** 利用者の表示名。店舗の返信では null */
	authorName: string | null;
	body: string;
	createdMs: number;
	/** この店舗が通報して、運営が確認している */
	isFlagged: boolean;
};
/** `GET voices/review/:id/comments`。古い順 */
export type VoiceCommentPage = Page<VoiceComment>;
/** `POST voices/comment/:id/replies`。利用者のコメントに返信する。id は画面が決めて送る。削除は `DELETE voices/comment/:id` */
export const commentReplyInput = z.object({ id: idSchema, body: replyBody });

/** 通報できる対象。comment は、口コミに付いた利用者のコメント */
export const FLAG_KINDS = [...VOICE_KINDS, "comment"] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];
/** `POST voices/:kind/:id/flag` */
export const flagInput = z.object({
	reason: z.enum(CONTENT_REPORT_REASON_CODES),
	detail: z.string().trim().max(1000).refine(isStorableText, "not_storable").optional(),
});
export type FlagInput = z.input<typeof flagInput>;

export const REPORT_ANSWERS = ["accepted", "disputed"] as const;
export type ReportAnswer = (typeof REPORT_ANSWERS)[number];
export type StoreReport = {
	id: string;
	field: RestaurantReportField;
	/** お客様が入力した «正しい内容» */
	proposedValue: string | null;
	/** 店舗が回答で入力した正しい店名。お客様が店名を書いていない報告を認めた場合だけ */
	answeredName: string | null;
	/** 今、店のページに出ている値（店名だけ。営業時間は画面で見る） */
	currentValue: string | null;
	answer: ReportAnswer | null;
	answeredMs: number | null;
	createdMs: number;
	/** この日時までに答えが無ければ、運営が確認する */
	answerByMs: number;
	/** pending 以外は完了。店舗の回答の前に、運営が完了にする場合がある */
	status: RestaurantReportStatus;
};
/** 店舗が答える期限（日） */
export const REPORT_ANSWER_DAYS = 7;
/** `GET voices/reports`。答えていないものが先、その中は古い順 */
export type StoreReportList = { reports: readonly StoreReport[] };
/** 店名の長さの上限（文字）。店舗ページの店名の変更と同じ */
export const REPORT_NAME_MAX = 100;
/** `POST voices/reports/:reportId/answer`。name は、正しい店名が書かれていない報告を認めるときだけ送る */
export const answerReportInput = z.object({
	answer: z.enum(REPORT_ANSWERS),
	name: textSchema(REPORT_NAME_MAX).optional(),
});
