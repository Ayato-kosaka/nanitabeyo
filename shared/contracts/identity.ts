/**
 * #2194 事業者・店・人・共用端末の API（`/v1/business/...`）の入出力。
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
	/** 営業日が切り替わる時刻。台帳の設定と DB と同じ 24 時を過ぎた形で、29 なら翌朝 5 時まで前の日 */
	dayEndHour: number;
	/** 要対応の件数。1 組の予約は 1 件と数え、受信の通知（新しい予約・変更・キャンセル）は含めない */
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
/** `GET /v1/business/me/second-factor`。復旧コードそのものは二度と返らない（残りの数だけ） */
export type SecondFactorStatus = { isEnrolled: boolean; enrolledAt: string | null; recoveryCodesLeft: number };
/** `POST .../second-factor/confirm` と `/recovery-codes`（作り直すと、前のコードは全部使えなくなる） */
export type RecoveryCodes = { recoveryCodes: string[] };

/** `GET /v1/business/me/sessions`。`DELETE .../sessions/:id` で 1 つだけ、`DELETE .../sessions` で全部切る */
export type LoginSession = {
	id: string;
	startedAt: string;
	lastSeenAt: string;
	/** ブラウザが名乗った文字。画面が「iPad の Safari」のように短くする */
	userAgent: string | null;
	isCurrent: boolean;
};

/** `GET /v1/business/me/stores-today`。予約を見られる店だけが並ぶ */
export type StoreToday = {
	storeId: string;
	/** その店の「今日」（営業日） */
	serviceDate: string;
	/** 取り消し・来なかった組とウォークインを除いた、今日の予約の組数と人数 */
	groupCount: number;
	coverCount: number;
	/** まだ来ていない組 */
	upcomingCount: number;
	/** 要対応の件数。数え方は StoreSummary と同じ */
	openInboxCount: number;
	webReception: "on" | "paused" | "off";
	webPausedUntil: string | null;
	/** 送れていない操作を抱えた共用端末の数 */
	unsentDeviceCount: number;
};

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
	/** 別の事業者が「この店の人」と確かめられている。選べるが、引き継ぎの手続きになる */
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

/** storeId も groupId も null なら「全店」。1 人に、同じ範囲の役割は 1 つだけ */
export type RoleAssignment = { role: BusinessRole; storeId: string | null; groupId: string | null };
const assignment = z
	.object({
		// オーナーは招待でも役割の変更でも渡せない（移譲の手続きだけ）
		role: z.enum(["admin", "manager", "staff", "viewer"]),
		storeId: z.string().uuid().nullable().default(null),
		groupId: z.string().uuid().nullable().default(null),
	})
	.refine((row) => row.storeId === null || row.groupId === null, {
		path: ["groupId"],
		message: "店かまとまりの一方だけ",
	})
	.refine((row) => row.role !== "admin" || (row.storeId === null && row.groupId === null), {
		path: ["role"],
		message: "本部は全店の役割です",
	});
const assignments = z
	.array(assignment)
	.min(1)
	.max(100)
	.refine((rows) => new Set(rows.map((row) => row.storeId ?? row.groupId)).size === rows.length, {
		message: "同じ範囲に 2 つの役割は付けられません",
	});

/** `GET /v1/business/organizations/:organizationId/members`・`GET /v1/business/stores/:storeId/members`（その店に入れる人） */
export type MemberSummary = {
	id: string;
	name: string;
	email: string | null;
	status: "active" | "suspended" | "removed";
	lastActiveAt: string | null;
	roles: readonly RoleAssignment[];
	isMe: boolean;
	hasSecondFactor: boolean;
	/** この人が作成し、現在も使用できる外部システムの接続キーの数。退職のときに、作り直すかを決めてもらう */
	connectionKeyCount: number;
	/** 見ている人が、この人の役割・停止・削除を変えられるか（自分より強い人・自分は変えられない） */
	canEdit: boolean;
};
/** `PATCH .../members/:memberId` */
export const updateMemberInput = z
	.object({ name: name(100), roles: assignments })
	.partial()
	.refine((input) => Object.values(input).some((value) => value !== undefined), { message: "変える項目がありません" });
export type UpdateMemberInput = z.input<typeof updateMemberInput>;
/** 止める・外す理由。自由に書かせない（消せない履歴に、人の事情が残る） */
export const MEMBER_END_REASONS = ["left", "moved", "suspicious", "mistake", "other"] as const;
export type MemberEndReason = (typeof MEMBER_END_REASONS)[number];
/**
 * `POST .../members/:memberId/suspend`（戻せる）・`/remove`（入れるには招待し直し）。`/resume` は中身なし。
 * どちらも、その人のログインは全部の端末ですぐ切れる
 */
export const endMemberInput = z.object({ reason: z.enum(MEMBER_END_REASONS).default("other") });

/** `GET .../organizations/:organizationId/invitations`・`GET .../stores/:storeId/invitations`。受けた・取り消したものは出ない */
export type InvitationSummary = {
	id: string;
	name: string;
	email: string;
	roles: readonly RoleAssignment[];
	status: "pending" | "expired";
	expiresAt: string;
	sentCount: number;
	lastSentAt: string;
	invitedByName: string | null;
	canEdit: boolean;
};
const email = z.string().trim().toLowerCase().email().max(254);
/** `POST .../organizations/:organizationId/invitations` */
export const createInvitationInput = z.object({ id: newId, name: name(100), email, roles: assignments });
export type CreateInvitationInput = z.input<typeof createInvitationInput>;
/** `POST .../stores/:storeId/invitations`。店長が、自分の店にスタッフと閲覧だけを招く */
export const createStoreInvitationInput = z.object({
	id: newId,
	name: name(100),
	email,
	role: z.enum(["staff", "viewer"]).default("staff"),
});
export type CreateStoreInvitationInput = z.input<typeof createStoreInvitationInput>;
/** 作ったとき・送り直したとき（`POST .../invitations/:invitationId/resend`）の返事。token はこの 1 回しか返らない */
export type InvitationSent = {
	id: string;
	/** `/invite/<token>` で開く。7 日で切れ、送り直すと前のものは使えなくなる */
	token: string;
	expiresAt: string;
	/** practice = メールを送信しない環境。failed = 送信できなかった。どちらも、リンクをコピーして渡す */
	delivery: "sent" | "practice" | "failed";
};
/** `GET /v1/business/invitations/:token`（鍵なし）。見るだけでは受けたことにならない（メールの検査がリンクを開くため） */
export type InvitationPreview = {
	organizationName: string;
	inviterName: string | null;
	/** 伏せた宛先（s•••@example.com）。別のログインで開いていないかを、本人が見て分かるように */
	emailHint: string;
	roles: readonly { role: BusinessRole; /** null は全店 */ scopeName: string | null }[];
	expiresAt: string;
};
/** `POST /v1/business/invitations/:token/accept` */
export type InvitationAccepted = { organizationId: string; storeId: string | null };
/** 合っているかを画面が比べるためにも使う */
export function maskEmail(address: string): string {
	const at = address.lastIndexOf("@");
	return at < 1 ? "•••" : `${address[0]!.toLowerCase()}•••${address.slice(at).toLowerCase()}`;
}

export type RoleSummary = {
	role: BusinessRole;
	permissions: readonly BusinessPermission[];
	/** 既定から足した・外した権限 */
	overrides: readonly { permission: BusinessPermission; allowed: boolean }[];
	isCustomizable: boolean;
	/** いまこの役割の付いている人（共用端末の名簿も含む） */
	memberCount: number;
	staffCount: number;
};
/** `PUT .../organizations/:organizationId/roles/:role`。その役割に持たせる権限の全部を送る */
export const updateRoleInput = z.object({
	permissions: z
		.array(z.custom<BusinessPermission>((value) => BUSINESS_PERMISSIONS.includes(value as BusinessPermission)))
		.max(200),
});

// ---- 店舗グループ ----

/** `GET .../organizations/:organizationId/store-groups` */
export type StoreGroupSummary = {
	id: string;
	name: string;
	/** 満席のとき、この中のほかの店の空きを案内してよい */
	sharesAvailability: boolean;
	storeIds: readonly string[];
	/** この店舗グループに役割を持つ人。店を出し入れすると、この人たちの入れる店が変わる */
	memberCount: number;
};
/** `POST .../store-groups`・`PUT .../store-groups/:groupId` */
export const storeGroupInput = z.object({
	id: newId,
	name: name(100),
	sharesAvailability: z.boolean().default(false),
	storeIds: z.array(z.string().uuid()).max(500).default([]),
});
export type StoreGroupInput = z.input<typeof storeGroupInput>;

// ---- 安全 ----

/** `GET .../organizations/:organizationId/security` */
export type OrganizationSecurity = {
	/** 全員に二段階の確認を求める */
	requireSecondFactor: boolean;
	/** 求めたときに、次に開いたところで設定が要る人 */
	membersWithoutSecondFactor: readonly { id: string; name: string }[];
	stores: readonly ({ storeId: string; name: string } & StorePinPolicy)[];
};
/** `PUT .../organizations/:organizationId/security` */
export const updateSecurityInput = z.object({ requireSecondFactor: z.boolean() });
/** `PUT .../stores/:storeId/pin-policy`。共用端末の 担当者の確認の設定 */
export const storePinPolicyInput = z.object({
	/** 触らないまま何分で 担当者の選択画面に戻すか */
	pinIdleMinutes: z.number().int().min(1).max(60),
	/** manager_only は、スタッフの操作を端末の名前で残し、店長の操作のときだけ番号を求める */
	pinScope: z.enum(["every_write", "manager_only"]),
});
export type StorePinPolicy = z.infer<typeof storePinPolicyInput>;

// ---- 店の名簿と共用端末 ----

/** `GET /v1/business/stores/:storeId/staff-roster`。PIN を決めた人だけが並ぶ */
export type StaffMember = { id: string; name: string; role: BusinessRole; pinLength: 4 | 6 };
/** 店長の PIN は「その場の許可」にも使うので長くする */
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
 * `POST /v1/business/stores/:storeId/step-up`（共用端末から）。店長が PIN で「この 1 回だけ」許す。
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
	/** 自分のログインも持っている人なら、その人。会社から外すと、番号も一緒に止まる */
	memberId: string | null;
	/** 辞めた日。名前は予約の履歴のために残る */
	leftOn: string | null;
};
export const createStaffInput = z.object({
	id: newId,
	name: name(50),
	role: z.enum(["manager", "staff", "viewer"]).default("staff"),
	pin: pin.nullish(),
	memberId: z.string().uuid().nullish(),
});
export type CreateStaffInput = z.input<typeof createStaffInput>;
/**
 * `PATCH .../staff/:staffId`。店長とそれ以外では番号の桁が違うので、またいで変えると番号は消える（決め直す）。
 * 退職した人は `POST .../staff/:staffId/leave`、戻った人は `/return`
 */
export const updateStaffInput = z
	.object({ name: name(50), role: z.enum(["manager", "staff", "viewer"]), memberId: z.string().uuid().nullable() })
	.partial();
export type UpdateStaffInput = z.input<typeof updateStaffInput>;
/** `PUT .../staff-order`。担当者の選択画面に並べる順 */
export const staffOrderInput = z.object({ staffIds: z.array(z.string().uuid()).min(1).max(500) });

/** `POST /v1/business/stores/:storeId/device-codes`。maxRole はこの端末でできることの上限 */
export const createDeviceCodeInput = z.object({
	name: name(50),
	maxRole: z.enum(["manager", "staff", "viewer"]).default("manager"),
});
export type DeviceCode = { code: string; expiresAt: string };
/** `PATCH .../devices/:deviceId` */
export const updateDeviceInput = z
	.object({ name: name(50), maxRole: z.enum(["manager", "staff", "viewer"]) })
	.partial();
/** `DELETE .../devices/:deviceId?reason=`。切り離した端末は、次につながったときに中の控えを消す */
export const DEVICE_END_REASONS = ["lost", "replaced", "broken", "other"] as const;
export type DeviceEndReason = (typeof DEVICE_END_REASONS)[number];
export const revokeDeviceInput = z.object({ reason: z.enum(DEVICE_END_REASONS).default("other") });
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
