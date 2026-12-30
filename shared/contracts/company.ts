/**
 * #2194 会社の情報・規約・オーナーの移譲・店舗の設定のコピー・解約・SSO の API の入出力。
 * 人と役割は identity.ts。
 */
import { z } from "zod";
import type { BusinessPermission } from "../domain/permissions";
import { idSchema, optionalTextSchema, textSchema } from "./common";

// ---- 会社の情報 ----

/** `GET /v1/business/organizations/:organizationId/profile` */
export type OrganizationProfile = {
	name: string;
	kind: "corporation" | "sole_proprietor";
	representativeName: string | null;
	postalCode: string | null;
	address: string | null;
	contactEmail: string | null;
	contactPhone: string | null;
	/** 適格請求書発行事業者の登録番号（T + 13 桁） */
	invoiceRegistrationNumber: string | null;
	/** 最後の来店からこの月数を過ぎたお客様の情報を削除する。null は削除しない */
	guestRetentionMonths: number | null;
	/** 開いてから今までに、ほかの人が変更していないかを見る */
	revision: number;
	agreements: readonly OrganizationAgreement[];
};
export type OrganizationAgreement = {
	kind: string;
	title: string;
	body: string;
	version: string;
	/** いまの版に同意した記録。null は未同意 */
	agreedAt: string | null;
	signerName: string | null;
	/** 前の版に同意していて、内容が新しくなった */
	isUpdated: boolean;
};
const digits = (value: unknown) =>
	typeof value === "string" ? value.normalize("NFKC").replace(/[-\s]/g, "") || null : value;
/** `PUT .../profile` */
export const organizationProfileInput = z.object({
	revision: z.number().int().min(0),
	name: textSchema(200),
	kind: z.enum(["corporation", "sole_proprietor"]),
	representativeName: optionalTextSchema(100),
	postalCode: z.preprocess(
		digits,
		z
			.string()
			.regex(/^\d{7}$/, "postal_code")
			.nullish()
			.transform((value) => value ?? null),
	),
	address: optionalTextSchema(300),
	contactEmail: z.preprocess(
		(value) => (value === "" ? null : value),
		z
			.string()
			.trim()
			.email()
			.max(254)
			.nullish()
			.transform((value) => value ?? null),
	),
	contactPhone: z.preprocess(
		(value) => (value === "" ? null : value),
		z
			.string()
			.trim()
			.regex(/^[\d()+\- ]{9,20}$/, "phone")
			.nullish()
			.transform((value) => value ?? null),
	),
	invoiceRegistrationNumber: z.preprocess(
		(value) => {
			const text = digits(value);
			return typeof text === "string" ? text.toUpperCase() : text;
		},
		z
			.string()
			.regex(/^T\d{13}$/, "invoice_number")
			.nullish()
			.transform((value) => value ?? null),
	),
});
export type OrganizationProfileInput = z.input<typeof organizationProfileInput>;
/** `PUT .../guest-retention`。短くすると、次の夜から古い情報が削除される */
export const guestRetentionInput = z.object({ months: z.number().int().min(1).max(120).nullable() });
/** `POST .../agreements`（オーナーのみ） */
export const organizationAgreementInput = z.object({
	signerName: textSchema(100),
	documents: z
		.array(z.object({ kind: textSchema(50), version: textSchema(50) }))
		.min(1)
		.max(10),
});

// ---- オーナーの移譲 ----

/** 承諾してから成立するまで。間違い・乗っ取りに気づいて取り消すための時間 */
export const OWNER_TRANSFER_WAIT_HOURS = 72;
/** 申請に返事が無いまま、この日数で無効になる */
export const OWNER_TRANSFER_EXPIRE_DAYS = 7;
/** 成立から、受取口座の変更を受け付けない日数 */
export const OWNER_TRANSFER_PAYOUT_LOCK_DAYS = 7;

export type OwnerTransfer = {
	id: string;
	organizationId: string;
	organizationName: string;
	status: "requested" | "accepted";
	from: { memberId: string; name: string };
	to: { memberId: string; name: string };
	/** 移譲したあとの、もとのオーナーの役割。null は会社から外れる */
	keepRole: "owner" | "admin" | null;
	requestedAt: string;
	expiresAt: string;
	/** 承諾済みのとき、成立する日時 */
	effectiveAt: string | null;
	/** 当社が本人を確認して進めている（オーナーが利用できなくなったとき） */
	isByOperator: boolean;
};
/** `GET .../organizations/:organizationId/ownership`（member:read） */
export type OwnershipStatus = {
	owners: readonly { memberId: string; name: string; lastActiveAt: string | null }[];
	transfer: OwnerTransfer | null;
	/** この日時まで、受取口座を変更できない */
	payoutLockedUntil: string | null;
};
/** `POST .../owner-transfers` */
export const ownerTransferInput = z.object({
	toMemberId: idSchema,
	keepRole: z.enum(["owner", "admin"]).nullable(),
});
/** `POST /v1/business/me/owner-transfers/:id/answer`。受ける人が返事をする */
export const ownerTransferAnswerInput = z.object({ accept: z.boolean() });

// ---- 店舗の設定のコピー ----

export const STORE_COPY_PARTS = ["reception", "hours", "messages", "courses", "menus"] as const;
export type StoreCopyPart = (typeof STORE_COPY_PARTS)[number];
const copyBase = z.object({
	fromStoreId: idSchema,
	toStoreId: idSchema,
	parts: z
		.array(z.enum(STORE_COPY_PARTS))
		.min(1)
		.transform((parts) => STORE_COPY_PARTS.filter((part) => parts.includes(part))),
});
const isTwoStores = (input: { fromStoreId: string; toStoreId: string }) => input.fromStoreId !== input.toStoreId;
const sameStore = { path: ["toStoreId"], message: "same_store" };
/** `POST .../store-copies/preview`。何も変更しない */
export const storeCopyPreviewInput = copyBase.refine(isTwoStores, sameStore);
/** `POST .../store-copies`。revision は確認の画面で見た内容。変わっていたら 409 */
export const storeCopyInput = copyBase.extend({ revision: textSchema(100) }).refine(isTwoStores, sameStore);
export type StoreCopyChange = {
	part: StoreCopyPart;
	/** 項目の名前（受付人数の上限 / コース名 / メニュー名） */
	label: string;
	/** add: 追加 / replace: 上書き / same: 変更なし / skip: 同じ名前があるためコピーしない */
	kind: "add" | "replace" | "same" | "skip";
	before: string | null;
	after: string | null;
};
export type StoreCopyPreview = { revision: string; changes: readonly StoreCopyChange[] };

// ---- データの書き出し ----

export const DATA_EXPORT_FILES = ["stores", "reservations", "guests", "menus", "courses", "staff", "payments"] as const;
export type DataExportFile = (typeof DATA_EXPORT_FILES)[number];
/** `POST .../exports`・`POST /v1/business/me/closed-organizations/:id/export` */
export const dataExportInput = z.object({ reason: textSchema(500) });
export type DataExport = {
	exportedAt: string;
	organizationName: string;
	files: readonly { name: DataExportFile; rowCount: number; csv: string }[];
};

// ---- 解約 ----

/** 解約から、データを削除するまでの日数。この間は、書き出しと利用の再開ができる。画面・メール・操作履歴の文も、この値から作る */
export const CLOSING_GRACE_DAYS = 90;
export const CLOSE_REASONS = ["cost", "features", "other_service", "closing_business", "other"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];
/** `GET .../organizations/:organizationId/closing`（organization:close の人） */
export type ClosingStatus = {
	stores: readonly {
		id: string;
		name: string;
		status: string;
		/** 今日以降の、まだ来店していない予約。0 件になるまで解約できない */
		upcomingCount: number;
		lastServiceDate: string | null;
	}[];
	hasPayoutAccount: boolean;
};
/** `POST .../close` */
export const closeOrganizationInput = z.object({
	/** 打ち間違いで解約しないよう、会社名を入力してもらう */
	confirmName: textSchema(200),
	reason: z.enum(CLOSE_REASONS).nullish(),
	note: optionalTextSchema(400),
});
/** `GET /v1/business/me/closed-organizations`（オーナーだった人のみ） */
export type ClosedOrganization = {
	id: string;
	name: string;
	closedAt: string;
	/** この日時に、お客様の情報を削除する */
	purgeAfter: string;
	storeCount: number;
};

// ---- SSO ----

/** `GET .../organizations/:organizationId/sso` */
export type SsoStatus = {
	connection: { domains: readonly string[]; status: "testing" | "active" | "disabled"; trustsIdpMfa: boolean } | null;
	/** 設定のお申し込み（問い合わせ）が進んでいる */
	request: { threadId: string; code: string; requestedAt: string } | null;
};
const domain = z
	.string()
	.trim()
	.toLowerCase()
	.regex(/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/, "domain");
/** `POST .../sso/requests`（security:write） */
export const ssoRequestInput = z.object({
	provider: z.enum(["entra", "google", "okta", "other"]),
	domains: z.array(domain).min(1).max(10),
	note: optionalTextSchema(1000),
});
/** `PUT /v1/admin/organizations/:organizationId/sso`（運営） */
export const ssoConnectionInput = z.object({
	providerId: idSchema,
	domains: z.array(domain).min(1).max(20),
	trustsIdpMfa: z.boolean().default(false),
	status: z.enum(["testing", "active", "disabled"]),
});

/** 会社の画面で使う権限の並び（画面の出し分け） */
export const COMPANY_PERMISSIONS = [
	"organization:write",
	"agreement:sign",
	"owner:transfer",
	"organization:close",
	"security:write",
	"store:create",
] as const satisfies readonly BusinessPermission[];
