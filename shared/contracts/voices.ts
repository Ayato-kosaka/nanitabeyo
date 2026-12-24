/**
 * #2197 口コミ・投稿への返信と、店舗情報の修正依頼（店向け）の入出力。
 *
 * 【設計】
 * - 店舗は投稿も口コミも消せない。通報を受けて運営が判断する。店舗が消せると、残った口コミを客が信じなくなる。
 * - 投稿した人の情報は、一般向けに出ている名前だけを返す。連絡先や利用者の ID は店舗へ渡さない。
 * - 修正依頼の «だれが» は返さない。答えは «修正した / 今の情報が正しい» の 2 つで、最後に決めるのは運営。
 */
import { z } from "zod";
import { CONTENT_REPORT_REASON_CODES } from "../api/v1/constants/contentReports";
import type { RestaurantReportField } from "../api/v1/constants/restaurantReports";
import { pageInput, queryBoolean, textSchema, type Page } from "./common";

export const REPLY_MAX = 1000;
export const VOICE_KINDS = ["review", "post"] as const;
/** review: 口コミ（評価と文）/ post: 写真・動画の投稿 */
export type VoiceKind = (typeof VOICE_KINDS)[number];

export type StoreReply = { body: string; isPublished: boolean; updatedMs: number; lockNo: number };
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

/** `PUT voices/:kind/:id/reply`。lockNo は書き直すときだけ */
export const replyInput = z.object({ body: textSchema(REPLY_MAX), lockNo: z.number().int().min(0).optional() });
/** `POST voices/:kind/:id/flag` */
export const flagInput = z.object({
	reason: z.enum(CONTENT_REPORT_REASON_CODES),
	detail: z.string().trim().max(1000).optional(),
});
export type FlagInput = z.input<typeof flagInput>;

export const REPORT_ANSWERS = ["accepted", "disputed"] as const;
export type ReportAnswer = (typeof REPORT_ANSWERS)[number];
export type StoreReport = {
	id: string;
	field: RestaurantReportField;
	/** お客様が入力した «正しい内容» */
	proposedValue: string | null;
	/** 今、店のページに出ている値（店名だけ。営業時間は画面で見る） */
	currentValue: string | null;
	answer: ReportAnswer | null;
	answeredMs: number | null;
	createdMs: number;
	/** この日時までに答えが無ければ、運営が確認する */
	answerByMs: number;
};
/** 店舗が答える期限（日） */
export const REPORT_ANSWER_DAYS = 7;
/** `GET voices/reports`。答えていないものが先、その中は古い順 */
export type StoreReportList = { reports: readonly StoreReport[] };
/** `POST voices/reports/:reportId/answer` */
export const answerReportInput = z.object({ answer: z.enum(REPORT_ANSWERS) });
