/**
 * #2194 運営管理画面のうち、掲載内容の審査・店舗の設定の確認（画面の共有）・店舗へのお知らせ。
 *
 * 【設計】
 * - 運営が店舗の設定を確認できるのは、店舗が画面の共有を開始している間だけ（最長 60 分。店舗がいつでも終了できる）。
 *   見る専用で、運営から店舗の設定は変更できない。お客様の氏名・連絡先は、店舗が含めたときだけ表示する。
 * - お客様の投稿・口コミは、この画面から削除しない（削除は、通報の手続きで責任者が決める）。口コミへのコメントと
 *   店舗の返信は、通報を確認した上で削除できる。
 * - 対応した担当者の氏名は、運営の画面だけに示す。店舗への通知には含めない。
 */
import { z } from "zod";
import type { ContentReportReasonCode } from "../api/v1/constants/contentReports";
import type { RestaurantReportField } from "../api/v1/constants/restaurantReports";
import { dateSchema, idSchema, pageInput, textSchema } from "./common";
import type { ReceptionPeriodRow, StoreHours, StoreReception } from "./stores";

// ==== 画面の共有 ====

export const SUPPORT_GRANT_MINUTES = [30, 60] as const;
/** `POST /v1/business/stores/:storeId/support-grant`。共有中なら、いまの共有を終了して新しくする */
export const supportGrantInput = z.object({
	minutes: z.union([z.literal(30), z.literal(60)]),
	includesGuests: z.boolean(),
});
export type SupportGrantInput = z.input<typeof supportGrantInput>;
export type SupportGrant = { expiresMs: number; includesGuests: boolean; grantedByName: string | null };
export type SupportGrantState = { grant: SupportGrant | null };

/** `GET /v1/admin/shared-stores` */
export type SharedStore = {
	storeId: string;
	storeName: string;
	organizationName: string;
	expiresMs: number;
	includesGuests: boolean;
};
/** `GET /v1/admin/shared-stores/:storeId?date=` */
export const sharedStoreInput = z.object({ date: dateSchema.optional() });
export type SharedReservation = {
	id: string;
	startMs: number;
	endMs: number;
	partySize: number;
	status: string;
	/** 予約の受付経路 */
	source: string;
	tableNames: readonly string[];
	isUnassigned: boolean;
	/** 店舗がお客様の情報を含めていないときは null */
	guest: { name: string | null; phoneE164: string | null; request: string | null; staffNote: string | null } | null;
};
export type SharedStoreView = SharedStore & {
	timeZone: string;
	status: "active" | "paused" | "closed";
	isVerified: boolean;
	hours: Pick<StoreHours, "week" | "source" | "isReceptionSame">;
	periods: readonly ReceptionPeriodRow[];
	reception: StoreReception;
	seats: { tables: number; capacity: number; bookable: number };
	/** 直近 7 日に送信できなかったお客様への連絡 */
	failedMessages: number;
	devices: readonly { name: string; lastSeenMs: number | null }[];
	/** 店舗の今日の営業日 */
	today: string;
	date: string;
	reservations: readonly SharedReservation[];
};

// ==== 掲載内容の審査 ====

export const OPS_CONTENT_KINDS = ["menu_photo", "post", "photo", "news", "reply"] as const;
export type OpsContentKind = (typeof OPS_CONTENT_KINDS)[number];
/** `GET /v1/admin/contents`。店舗が公開中の料理と店舗の写真・追加した SNS の投稿・お知らせ・口コミへの返信を、新しい順に返す */
export const opsContentInput = pageInput.extend({ kind: z.enum(OPS_CONTENT_KINDS).optional() });
export type OpsContent = {
	kind: OpsContentKind;
	id: string;
	storeId: string;
	storeName: string;
	title: string | null;
	body: string | null;
	imageUrl: string | null;
	/** SNS の投稿のページ。ほかの種類では null */
	url: string | null;
	publishedMs: number;
};
/** `POST /v1/admin/contents/:kind/:id/unpublish`。理由は店舗のオーナーへの通知に表示する */
export const unpublishInput = z.object({ reason: textSchema(300) });
/**
 * `GET /v1/admin/content-stops`。掲載を停止中の料理の写真・動画、店舗の写真、SNS の投稿を、停止した日時の新しい順に返す。
 * 店舗が削除した店舗の写真は、表示に戻せないため含めない。
 * `DELETE /v1/admin/content-stops/:id` で解除する。SNS の投稿は表示に戻る。料理の写真・動画は店舗が料理に登録し直し、
 * 店舗の写真は店舗が公開の設定に変更する
 */
export type OpsContentStop = {
	id: string;
	kind: Extract<OpsContentKind, "menu_photo" | "post" | "photo">;
	/** 登録した店舗。SNS の投稿では、店舗マスターの名称 */
	storeName: string;
	/** 料理の種類の名称。店舗の写真では、店舗が入力した説明 */
	title: string | null;
	imageUrl: string | null;
	/** SNS の投稿のページ。ほかの種類では null */
	url: string | null;
	/** 切り取る前の写真、または動画のファイル。SNS の投稿では null */
	fileUrl: string | null;
	isVideo: boolean;
	reason: string | null;
	stoppedMs: number;
	stoppedByName: string | null;
};

/** `GET /v1/admin/store-reports`・`GET /v1/admin/content-reports` */
export const opsQueueInput = z.object({
	status: z.enum(["pending", "done"]).default("pending"),
	limit: z.coerce.number().int().min(1).max(200).default(100),
});
/**
 * 店舗情報の誤りの報告を、運営が対応する理由。
 * no_store: 担当の店舗が無い（契約の前に届き、店舗がまだ受け取っていない報告を含む） /
 * store_accepted: 店舗が認めた店名・閉店の承認 /
 * reported_again: 店舗が「誤りではない」と回答してから 90 日以内の、同じ項目の報告 / no_answer: 回答の期限を過ぎた /
 * store_closed: 店舗が解約した
 */
export const OPS_REPORT_REASONS = [
	"no_store",
	"store_accepted",
	"reported_again",
	"store_closed",
	"no_answer",
] as const;
export type OpsReportReason = (typeof OPS_REPORT_REASONS)[number];
/** 運営の担当者が対応した記録。店舗の回答だけで完了した報告と、記録が無い行では null */
export type OpsResolved = { resolvedMs: number | null; resolvedByName: string | null };
/** お客様から届いた店舗情報の誤りの報告のうち、運営が対応するもの */
export type OpsStoreReport = {
	id: string;
	/** 対応済みの報告では null */
	reason: OpsReportReason | null;
	storeName: string;
	restaurantId: string;
	field: RestaurantReportField;
	currentValue: string | null;
	proposedValue: string | null;
	storeAnswer: "accepted" | "disputed" | null;
	/** 報告に正しい店名が無い場合に、店舗が入力した店名 */
	storeAnswerValue: string | null;
	createdMs: number;
	storeAnsweredMs: number | null;
	status: "pending" | "actioned" | "rejected";
	/** 店舗が認めた店名・閉店の申請が未処理か。その間は、「店舗の申請」の承認・却下で、この報告も完了する */
	isRequested: boolean;
	/** 同じ利用者による、同じ項目の前回の報告の結果。前回の報告が無ければ null */
	previousStatus: "actioned" | "rejected" | null;
	/** 一般向けの画面で、閉店として表示している */
	isShownClosed: boolean;
	/** 運営のメモ。店舗には見せない */
	note: string | null;
} & OpsResolved;
/** 口コミ・投稿・コメントへの通報。店舗からの確認の依頼と、利用者からの通報 */
export type OpsContentReport = {
	id: string;
	/** comment: 口コミへのコメント。店舗からの返信を含む */
	kind: "review" | "post" | "comment";
	restaurantName: string | null;
	isFromStore: boolean;
	reason: ContentReportReasonCode;
	detail: string | null;
	comment: string | null;
	rating: number | null;
	thumbnailUrl: string | null;
	url: string | null;
	/** 投稿者または運営が、すでに削除している */
	isRemoved: boolean;
	/** 店舗の返信か。削除すると、理由を店舗のオーナーに通知する */
	isStoreReply: boolean;
	createdMs: number;
	status: "pending" | "reviewing" | "actioned" | "rejected";
	note: string | null;
} & OpsResolved;
export const storeReportDecisionInput = z.object({
	decision: z.enum(["actioned", "rejected"]),
	note: textSchema(500).optional(),
});
/**
 * keep = 掲載を継続する / escalate = 削除の要否を責任者が決める / remove = コメントを削除する（口コミと投稿には使えない）。
 * remove では note が必要。店舗の返信を削除した場合は、店舗のオーナーへの通知に表示する。
 * note は、保存済みの運営用メモの後に加える。
 * status は、操作した画面が表示していた状態。ほかの担当者が先に確認を依頼していた場合に、EDITED_BY_OTHERS で断る
 */
export const contentReportDecisionInput = z
	.object({
		decision: z.enum(["keep", "escalate", "remove"]),
		status: z.enum(["pending", "reviewing"]),
		note: textSchema(500).optional(),
	})
	.refine((input) => input.decision !== "remove" || input.note !== undefined, {
		path: ["note"],
		message: "削除する理由が必要です",
	});

// ==== 店舗へのお知らせ ====

/** `POST /v1/admin/announcements`。利用中の会社のオーナーと管理者に、通知の一覧で表示する */
export const announcementInput = z.object({
	/** 画面が作る ID。2 回送信しても 1 件にする */
	id: idSchema,
	title: textSchema(60),
	body: textSchema(1000),
	/** null はすべての会社 */
	organizationIds: z.array(idSchema).min(1).max(100).nullable(),
	sendsEmail: z.boolean(),
});
export type AnnouncementInput = z.input<typeof announcementInput>;
export type Announcement = {
	id: string;
	title: string;
	body: string;
	publishedMs: number;
	organizations: number;
	people: number;
	readPeople: number;
	sendsEmail: boolean;
	/** 送信待ちのメール */
	queuedEmails: number;
};
/** `POST /v1/admin/announcements/audience`。送信の前に、届く会社と人の数を表示する */
export const announcementAudienceInput = announcementInput.pick({ organizationIds: true });
export type AnnouncementAudience = { organizations: number; people: number };
/** `GET /v1/admin/announcements/organizations`。宛先にする会社の検索 */
export const organizationSearchInput = z.object({ q: textSchema(60) });
export type OrganizationHit = { id: string; name: string; storeNames: readonly string[] };
