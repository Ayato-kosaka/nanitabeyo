/**
 * #2194 運営管理画面のうち、掲載内容の審査・店舗の設定の確認（画面の共有）・店舗へのお知らせ。
 *
 * 【設計】
 * - 運営が店舗の設定を確認できるのは、店舗が画面の共有を開始している間だけ（最長 60 分。店舗がいつでも終了できる）。
 *   見る専用で、運営から店舗の設定は変更できない。お客様の氏名・連絡先は、店舗が含めたときだけ表示する。
 * - お客様の投稿・口コミは、この画面から削除しない（削除は、通報の手続きで責任者が決める）。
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
 * `GET /v1/admin/content-stops`。掲載を停止中の料理の写真・動画と、SNS の投稿を、停止した日時の新しい順に返す。
 * `DELETE /v1/admin/content-stops/:id` で解除する。SNS の投稿は表示に戻る。写真・動画は、店舗が料理に登録し直す
 */
export type OpsContentStop = {
	id: string;
	kind: Extract<OpsContentKind, "menu_photo" | "post">;
	/** 登録した店舗。SNS の投稿では、店舗マスターの名称 */
	storeName: string;
	imageUrl: string | null;
	url: string | null;
	reason: string | null;
	stoppedMs: number;
};

/** `GET /v1/admin/store-reports`・`GET /v1/admin/content-reports` */
export const opsQueueInput = z.object({
	status: z.enum(["pending", "done"]).default("pending"),
	limit: z.coerce.number().int().min(1).max(200).default(100),
});
/** お客様から届いた店舗情報の誤りの報告。店舗が回答したものと、期限までに回答が無いもの */
export type OpsStoreReport = {
	id: string;
	storeName: string;
	restaurantId: string;
	field: RestaurantReportField;
	currentValue: string | null;
	proposedValue: string | null;
	storeAnswer: "accepted" | "disputed" | null;
	createdMs: number;
	storeAnsweredMs: number | null;
	status: "pending" | "actioned" | "rejected";
	note: string | null;
};
/** 口コミ・投稿への通報。店舗からの確認の依頼と、利用者からの通報 */
export type OpsContentReport = {
	id: string;
	kind: "review" | "post";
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
	createdMs: number;
	status: "pending" | "reviewing" | "actioned" | "rejected";
	note: string | null;
};
export const storeReportDecisionInput = z.object({
	decision: z.enum(["actioned", "rejected"]),
	note: textSchema(500).optional(),
});
/** keep = 掲載を継続する / escalate = 削除の要否を責任者が決める */
export const contentReportDecisionInput = z.object({
	decision: z.enum(["keep", "escalate"]),
	note: textSchema(500).optional(),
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
