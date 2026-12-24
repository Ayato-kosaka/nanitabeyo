/**
 * #2194 事業者・店・人・共用端末の口（`/v1/business/...`）の入出力。
 * API の検査・画面のフォーム・型の 3 つで同じ定義を使う。
 */
import { z } from "zod";
import { BUSINESS_PERMISSIONS, type BusinessPermission, type BusinessRole } from "../domain/permissions";

const name = (max: number) => z.string().trim().min(1).max(max);
/** 画面が決めた ID を付けて送る。同じ ID で 2 回送っても 1 つしかできない */
const newId = z.string().uuid().optional();

// ---- 自分 ----

export type StoreStatus = "active" | "unverified" | "practice" | "paused" | "closed";
export type StoreSummary = {
	id: string;
	name: string;
	organizationId: string;
	organizationName: string;
	status: StoreStatus;
	/** この店での一番上の役割（表示用）。判定は permissions */
	role: BusinessRole | null;
	permissions: readonly BusinessPermission[];
	/** この人・この店に開いている、まだ全員に開けていない機能 */
	features: readonly string[];
	timeZone: string;
	/** 営業日が切り替わる時刻。5 なら朝 5 時まで前の日 */
	dayEndHour: number;
	/** 受付箱の «まだ見ていない» 件数 */
	openInboxCount: number;
};
/** `GET /v1/business/me` */
export type Me = {
	user: { id: string; email: string | null; name: string | null };
	/** verifiedAt: このログインで最後に確認した時刻（ISO）。強い操作は 12 時間以内、最も強い操作は 10 分以内を求める */
	secondFactor: { isEnrolled: boolean; isRequired: boolean; verifiedAt: string | null };
	organizations: readonly { id: string; name: string; permissions: readonly BusinessPermission[] }[];
	stores: readonly StoreSummary[];
	/** 運営の人だけ true。/ops を開ける */
	isOperator: boolean;
};

/** `POST /v1/business/me/second-factor`。uri を QR にする。secret は手で打つ人のための同じ値 */
export type SecondFactorEnrollment = { uri: string; secret: string };
/** `POST .../second-factor/confirm`・`/verify`（6 桁）と `/recover`（復旧コード） */
export const secondFactorCodeInput = z.object({ code: z.string().trim().min(6).max(20) });

// ---- 事業者と店 ----

/** `POST /v1/business/organizations`。作った人がオーナーになる */
export const createOrganizationInput = z.object({
	id: newId,
	name: name(200),
	kind: z.enum(["corporation", "sole_proprietor"]).default("corporation"),
	contactEmail: z.string().trim().email().max(254).nullish(),
	contactPhone: z.string().trim().max(30).nullish(),
	/** 台帳の履歴に出る、自分の名前 */
	memberName: name(100),
});
export type CreateOrganizationInput = z.infer<typeof createOrganizationInput>;
export type OrganizationSummary = { id: string; name: string };

/** `GET /v1/business/restaurants?q=`。店舗マスターから自分の店を選ぶ */
export const searchRestaurantsInput = z.object({ q: name(100) });
export type RestaurantCandidate = {
	id: string;
	name: string;
	address: string | null;
	/** 別の事業者が «この店の人» と確かめられている。選べるが、引き継ぎの手続きになる */
	isVerifiedByOther: boolean;
};

/**
 * `POST /v1/business/organizations/:organizationId/stores`
 * - 店舗マスターから選ぶ: restaurantId
 * - マスターに無い店・練習用の店: restaurantId を省いて displayName
 */
export const createStoreInput = z
	.object({
		id: newId,
		restaurantId: z.string().uuid().nullish(),
		displayName: name(100).nullish(),
		phone: z.string().trim().max(30).nullish(),
		timeZone: name(50).default("Asia/Tokyo"),
		isDemo: z.boolean().default(false),
	})
	.refine((store) => store.restaurantId || store.displayName, {
		path: ["displayName"],
		message: "店名が要ります",
	})
	.refine((store) => !(store.isDemo && store.restaurantId), {
		path: ["isDemo"],
		message: "練習用の店は、本物の店に結び付けられません",
	});
export type CreateStoreInput = z.input<typeof createStoreInput>;

// ---- 人と役割 ----

export type MemberSummary = {
	id: string;
	name: string;
	email: string | null;
	status: "active" | "suspended" | "removed";
	lastActiveAt: string | null;
	/** storeId も groupId も null なら «全店» */
	roles: readonly { role: BusinessRole; storeId: string | null; groupId: string | null }[];
	isMe: boolean;
};
export type RoleSummary = {
	role: BusinessRole;
	permissions: readonly BusinessPermission[];
	/** 既定から足した・外した権限 */
	overrides: readonly { permission: BusinessPermission; allowed: boolean }[];
	isCustomizable: boolean;
};

// ---- 店の名簿と共用端末 ----

/** `GET /v1/business/stores/:storeId/staff-roster`。PIN を決めた人だけが並ぶ */
export type StaffMember = { id: string; name: string; role: BusinessRole; pinLength: 4 | 6 };
/** 店長の PIN は «その場の許可» にも使うので長くする */
export const pinLengthOf = (role: BusinessRole): 4 | 6 => (role === "manager" ? 6 : 4);

const pin = z.string().regex(/^(\d{4}|\d{6})$/);
/** `PUT /v1/business/stores/:storeId/staff/:staffId/pin` */
export const setPinInput = z.object({ pin });
/** `POST /v1/business/stores/:storeId/staff-session`（共用端末から） */
export const openStaffSessionInput = z.object({ staffId: z.string().uuid(), pin });
export type StaffSessionResult = {
	/** 次から `x-staff-session` に付ける */
	token: string;
	expiresAt: string;
	member: StaffMember;
};

/**
 * `POST /v1/business/stores/:storeId/step-up`（共用端末から）。店長が PIN で «この 1 回だけ» 許す。
 * method・path・body は、これから送る要求そのもの（path は `/v1/...?...` まで）。返った token を
 * `x-step-up` に付けて同じ要求を送ると通る。1 文字でも違う中身・2 回目・5 分後には通らない。
 * どの操作で要るかは shared/domain/permissions の deviceAccess（`ask_manager`）で先に分かる。
 */
export const stepUpInput = z.object({
	staffId: z.string().uuid(),
	pin,
	permission: z.custom<BusinessPermission>((value) => BUSINESS_PERMISSIONS.includes(value as BusinessPermission)),
	method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
	path: z.string().startsWith("/v1/business/").max(500),
	body: z.unknown(),
});
export type StepUpResult = { token: string; expiresAt: string };

/** 店の名簿（`GET /v1/business/stores/:storeId/staff`）。名簿の編集をする人だけが見る */
export type StaffSummary = {
	id: string;
	name: string;
	role: BusinessRole;
	isActive: boolean;
	hasPin: boolean;
	/** まちがいが続いて止まっている。店長が PIN を決め直すと戻る */
	isPinBlocked: boolean;
	sortOrder: number;
};
export const createStaffInput = z.object({
	id: newId,
	name: name(50),
	role: z.enum(["manager", "staff", "viewer"]).default("staff"),
	pin: pin.nullish(),
});

/** `POST /v1/business/stores/:storeId/device-codes`。maxRole はこの端末でできることの上限 */
export const createDeviceCodeInput = z.object({
	name: name(50),
	maxRole: z.enum(["manager", "staff", "viewer"]).default("manager"),
});
export type DeviceCode = { code: string; expiresAt: string };
/** `POST /v1/business/devices/claim`（鍵なし。コードだけで通る） */
export const claimDeviceInput = z.object({ code: z.string().trim().min(8).max(9) });
/** `key` はこの 1 回しか返らない */
export type DeviceCredential = { deviceId: string; key: string; name: string; storeId: string };
export type DeviceSummary = {
	id: string;
	name: string;
	status: "active" | "revoked";
	maxRole: BusinessRole;
	lastSeenAt: string | null;
	appVersion: string | null;
	pendingCount: number;
	createdAt: string;
};
/** `POST /v1/business/stores/:storeId/device-heartbeat`（共用端末から、60 秒ごと） */
export const deviceHeartbeatInput = z.object({
	appVersion: z.string().max(50).nullish(),
	lastSyncedSeq: z.number().int().min(0).nullish(),
	pendingCount: z.number().int().min(0).max(100_000).default(0),
	/** 鍵の入れ替えを受け取って保存できる端末だけが true を送る。1 日に 1 回、返事に新しい鍵が載る */
	acceptsNewKey: z.boolean().default(false),
});
export type DeviceHeartbeatResult = {
	/** 載っていたら、すぐ保存して次から使う。旧い鍵は 24 時間だけ通り、その後に使うと端末ごと止まる */
	newKey: string | null;
	serverTimeMs: number;
};
