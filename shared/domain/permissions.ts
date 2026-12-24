/**
 * #2194 店舗向けの権限表（正本）。
 *
 * 【設計】
 * - 認証（誰か）は一般向けと共通だが、**認可（何をしてよいか）はここだけ**で決める。
 *   一般向けの `roles` / `permissions` テーブルとは混ぜない。
 * - 役割 → 権限の既定はコードで持ち、事業者ごとの差分だけを
 *   `business.role_permission_overrides` に持つ。画面も API も同じこの表を読む。
 * - 権限は «画面» ではなく «していいこと» で切る。画面を足しても権限は増やさなくてよい。
 */

export const BUSINESS_ROLES = ["owner", "admin", "manager", "staff", "viewer"] as const;
export type BusinessRole = (typeof BUSINESS_ROLES)[number];

/** 事業者全体に付く役割。店を限って付けることはできない */
export const ORGANIZATION_ROLES: readonly BusinessRole[] = ["owner", "admin"];
/** 事業者が権限を足し引きできる役割。owner / admin は常に既定どおり */
export const CUSTOMIZABLE_ROLES: readonly BusinessRole[] = ["manager", "staff", "viewer"];

export const BUSINESS_PERMISSIONS = [
	// 予約
	"reservation:read",
	"reservation:write",
	"reservation:cancel",
	"reservation:delete",
	"seating:write",
	"seating:freeze",
	// 客
	"guest:read",
	"guest:read_contact",
	"guest:write",
	"guest:merge",
	"guest:export",
	// 店の設定
	"booking_settings:write",
	"floor:write",
	"menu:write",
	"store_profile:write",
	"message_template:write",
	"integration:write",
	// 分析・広告
	"analytics:read",
	"analytics:read_sales",
	"promotion:write",
	// 事業者
	"store:create",
	"member:read",
	"member:write",
	"audit:read",
	// お金
	"billing:read",
	"billing:write",
	"guest_payment:refund",
	"payout_account:write",
] as const;
export type BusinessPermission = (typeof BUSINESS_PERMISSIONS)[number];

const VIEWER: readonly BusinessPermission[] = ["reservation:read", "guest:read"];

const STAFF: readonly BusinessPermission[] = [
	...VIEWER,
	"guest:read_contact",
	"reservation:write",
	"reservation:cancel",
	"seating:write",
	"guest:write",
];

const MANAGER: readonly BusinessPermission[] = [
	...STAFF,
	"reservation:delete",
	"seating:freeze",
	"guest:merge",
	"booking_settings:write",
	"floor:write",
	"menu:write",
	"store_profile:write",
	"message_template:write",
	"analytics:read",
	"analytics:read_sales",
	"promotion:write",
	"member:read",
	"audit:read",
	"guest_payment:refund",
];

/** 本部。契約の変更・受取口座の変更だけは owner に残す */
const ADMIN: readonly BusinessPermission[] = [
	...MANAGER,
	"guest:export",
	"integration:write",
	"store:create",
	"member:write",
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

/**
 * 事業者が下の役割へ足してよい権限か。
 *
 * ⚠️ お金の受け取り先・契約・所属の変更は、設定の切り替えで現場の役割へ渡せないようにする。
 * 渡せると «店長アカウントを 1 つ乗っ取る → 受取口座を書き換える» が通ってしまう。
 */
const NEVER_DELEGATED: ReadonlySet<BusinessPermission> = new Set<BusinessPermission>([
	"billing:write",
	"payout_account:write",
	"member:write",
	"store:create",
]);
export function canDelegate(permission: BusinessPermission): boolean {
	return !NEVER_DELEGATED.has(permission);
}

export function resolvePermissions(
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
