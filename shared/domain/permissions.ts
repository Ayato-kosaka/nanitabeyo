/**
 * #2194 店舗向けの権限表（正本）。
 *
 * 【設計】
 * - 認証（誰か）は一般向けと共通だが、**認可（何をしてよいか）はここだけ**で決める。
 *   一般向けの `roles` / `permissions` テーブルとは混ぜない。
 * - 役割 → 権限の既定はコードで持ち、事業者ごとの差分だけを
 *   `business.role_permission_overrides` に持つ。画面も API も同じこの表を読む。
 * - 役割は «店 / 店のまとまり / 事業者の全店» のどれかに付く（`business.member_roles`）。
 *   ある店でできることは、その店に当てはまる役割の権限をすべて足したもの。
 * - 権限は «画面» ではなく «していいこと» で切る。画面を足しても権限は増やさなくてよい。
 */

export const BUSINESS_ROLES = ["owner", "admin", "manager", "staff", "viewer"] as const;
export type BusinessRole = (typeof BUSINESS_ROLES)[number];

/** 事業者全体に付く役割。店やまとまりを限って付けることはできない */
export const ORGANIZATION_ROLES: readonly BusinessRole[] = ["owner", "admin"];
/** 事業者が権限を足し引きできる役割。owner / admin は常に既定どおり */
export const CUSTOMIZABLE_ROLES: readonly BusinessRole[] = ["manager", "staff", "viewer"];

export const BUSINESS_PERMISSIONS = [
	// 予約
	"reservation:read",
	"reservation:write",
	"reservation:cancel",
	"reservation:delete",
	/** ネット受付を «いまだけ» 止める・戻す。受付の規則そのものは booking_settings:write */
	"reception:pause",
	"seating:write",
	"seating:freeze",
	// 客
	"guest:read",
	"guest:read_contact",
	"guest:write",
	"guest:block",
	"guest:merge",
	"guest:export",
	// 店の設定
	"booking_settings:write",
	"floor:write",
	"menu:write",
	/** 今日の «売り切れ» だけ */
	"menu:sold_out",
	"store_profile:write",
	"post:reply",
	"message_template:write",
	/** 名簿・PIN・共用の端末 */
	"staff:write",
	"integration:write",
	"data:import",
	// 電話の AI
	"voice:read",
	"voice:settings",
	// 分析・集客
	"analytics:read",
	"analytics:read_sales",
	"coupon:write",
	"ads:write",
	"ads:pay",
	// 事業者
	"store:create",
	"store:verify",
	"store:close",
	"member:read",
	"member:write",
	"audit:read",
	"agreement:sign",
	// お金
	"payment_policy:write",
	"guest_payment:charge",
	"guest_payment:refund",
	"payout:read",
	"payout_account:write",
	"billing:read",
	"billing:write",
] as const;
export type BusinessPermission = (typeof BUSINESS_PERMISSIONS)[number];

const VIEWER: readonly BusinessPermission[] = ["reservation:read", "guest:read"];

const STAFF: readonly BusinessPermission[] = [
	...VIEWER,
	"guest:read_contact",
	"reservation:write",
	"reservation:cancel",
	"reception:pause",
	"seating:write",
	"guest:write",
	"menu:sold_out",
];

const MANAGER: readonly BusinessPermission[] = [
	...STAFF,
	"reservation:delete",
	"seating:freeze",
	"guest:block",
	"guest:merge",
	"booking_settings:write",
	"floor:write",
	"menu:write",
	"store_profile:write",
	"post:reply",
	"message_template:write",
	"staff:write",
	"voice:read",
	"analytics:read",
	"analytics:read_sales",
	"coupon:write",
	"ads:write",
	"member:read",
	"audit:read",
	"payment_policy:write",
	"guest_payment:charge",
	"guest_payment:refund",
];

/** 本部。契約・受取口座・規約の同意・閉店だけは owner に残す */
const ADMIN: readonly BusinessPermission[] = [
	...MANAGER,
	"guest:export",
	"integration:write",
	"data:import",
	"voice:settings",
	"ads:pay",
	"store:create",
	"store:verify",
	"member:write",
	"payout:read",
	"billing:read",
];

export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<BusinessRole, readonly BusinessPermission[]>> = {
	owner: BUSINESS_PERMISSIONS,
	admin: ADMIN,
	manager: MANAGER,
	staff: STAFF,
	viewer: VIEWER,
};

export type RolePermissionOverride = { role: BusinessRole; permission: BusinessPermission; allowed: boolean };

/** `business.member_roles` の 1 行。storeId も groupId も null なら «その事業者の全店» */
export type MemberRole = { role: BusinessRole; storeId: string | null; groupId: string | null };

/**
 * 事業者が下の役割へ足してよい権限か。
 *
 * ⚠️ お金の受け取り先・契約・所属の変更は、設定の切り替えで現場の役割へ渡せないようにする。
 * 渡せると «店長アカウントを 1 つ乗っ取る → 受取口座を書き換える» が通ってしまう。
 */
const NEVER_DELEGATED: ReadonlySet<BusinessPermission> = new Set<BusinessPermission>([
	"billing:write",
	"payout_account:write",
	"agreement:sign",
	"member:write",
	"store:create",
	"store:verify",
	"store:close",
]);
export function canDelegate(permission: BusinessPermission): boolean {
	return !NEVER_DELEGATED.has(permission);
}

/** 役割 1 つぶんの権限。共用端末の PIN（`business.staff.role`）と POS の埋め込みもこれで決める */
export function permissionsOfRole(
	role: BusinessRole,
	overrides: readonly RolePermissionOverride[] = [],
): ReadonlySet<BusinessPermission> {
	const granted = new Set<BusinessPermission>(DEFAULT_ROLE_PERMISSIONS[role]);
	if (!CUSTOMIZABLE_ROLES.includes(role)) return granted;
	for (const override of overrides) {
		if (override.role !== role) continue;
		if (!override.allowed) granted.delete(override.permission);
		else if (canDelegate(override.permission)) granted.add(override.permission);
	}
	return granted;
}

/** その店に当てはまる役割か。storeId が null のときは «事業者そのもの» への操作（店を足す・請求など） */
function appliesTo(role: MemberRole, storeId: string | null, groupIdsOfStore: readonly string[]): boolean {
	const isScoped = role.storeId !== null || role.groupId !== null;
	// 壊れた行（店に付いた owner）を «全店の owner» と読まない
	if (isScoped && ORGANIZATION_ROLES.includes(role.role)) return false;
	if (!isScoped) return true;
	if (storeId === null) return false;
	if (role.storeId !== null) return role.storeId === storeId;
	return groupIdsOfStore.includes(role.groupId!);
}

/**
 * ある店で何ができるか。当てはまる役割が無ければ空（= その店は見えない）。
 *
 * ⚠️ 呼ぶ側は先に «storeId がその人の事業者の店か» を確かめること。«全店» の役割は、
 * 渡された storeId がどの事業者の店かを知らない。
 */
export function resolvePermissions(
	memberRoles: readonly MemberRole[],
	overrides: readonly RolePermissionOverride[],
	storeId: string | null,
	groupIdsOfStore: readonly string[] = [],
): ReadonlySet<BusinessPermission> {
	const granted = new Set<BusinessPermission>();
	for (const role of memberRoles) {
		if (!appliesTo(role, storeId, groupIdsOfStore)) continue;
		for (const permission of permissionsOfRole(role.role, overrides)) granted.add(permission);
	}
	return granted;
}

/** その店での一番上の役割（画面の «あなたの役割» の表示用）。判定には使わない */
export function highestRole(
	memberRoles: readonly MemberRole[],
	storeId: string | null,
	groupIdsOfStore: readonly string[] = [],
): BusinessRole | null {
	const roles = memberRoles.filter((role) => appliesTo(role, storeId, groupIdsOfStore)).map((role) => role.role);
	return BUSINESS_ROLES.find((role) => roles.includes(role)) ?? null;
}

/** 人に付けてよい役割。自分より上の役割は渡せない（owner は譲渡の手続きでだけ動く） */
export function assignableRoles(actorRole: BusinessRole | null): readonly BusinessRole[] {
	if (actorRole !== "owner" && actorRole !== "admin") return [];
	return BUSINESS_ROLES.filter((role) => role !== "owner");
}
