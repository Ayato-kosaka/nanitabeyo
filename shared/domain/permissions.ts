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

/** 二段階の確認が «どれだけ新しければよいか»。strong = 12 時間、strongest = 10 分 */
export type SecondFactorLevel = "strong" | "strongest";
export const SECOND_FACTOR_MINUTES: Readonly<Record<SecondFactorLevel, number>> = { strong: 12 * 60, strongest: 10 };

export type PermissionRule = {
	/** 既定で持つ、いちばん下の役割 */
	from: BusinessRole;
	/** 事業者が «役割の設定» で渡してよい、いちばん下の役割。null は渡せない */
	delegableTo: BusinessRole | null;
	/** 二段階の確認 */
	secondFactor: SecondFactorLevel | null;
	/** 共用端末で: own = 本人の PIN / manager = 店長の PIN で 1 回だけ / no = 自分のログインが要る */
	device: "own" | "manager" | "no";
	/** 外部の AI で: yes / confirm = 確認の合言葉つき / draft = 下書きまでで人が押す / consent = つなぐときに本人が選んだときだけ / no */
	ai: "yes" | "confirm" | "draft" | "consent" | "no";
	/** POS の鍵で: yes / consent = 鍵を作るときに選んだときだけ / no */
	pos: "yes" | "consent" | "no";
};
const rule = (
	from: BusinessRole,
	delegableTo: PermissionRule["delegableTo"],
	secondFactor: PermissionRule["secondFactor"],
	device: PermissionRule["device"],
	ai: PermissionRule["ai"],
	pos: PermissionRule["pos"],
): PermissionRule => ({ from, delegableTo, secondFactor, device, ai, pos });

/**
 * 権限の表。役割・二段階・共用端末・AI・POS の鍵を 1 行で決める。画面も API も AI の口もここを読む。
 *
 * 【設計】お金の受け取り先・契約・所属・閉店は、設定の切り替えで下の役割へ渡せない（delegableTo = null）。
 * 渡せると «店長アカウントを 1 つ乗っ取る → 受取口座を書き換える» が通ってしまう。
 */
export const PERMISSION_RULES = {
	// 権限                        既定で持つ  渡せる     二段階       共用端末   AI         POS
	// 予約
	"reservation:read": rule("viewer", "viewer", null, "own", "yes", "yes"),
	"reservation:write": rule("staff", "viewer", null, "own", "yes", "no"),
	"reservation:cancel": rule("staff", "viewer", null, "own", "confirm", "no"),
	"reservation:delete": rule("manager", "viewer", null, "manager", "no", "no"),
	/** ネット受付を «いまだけ» 止める・戻す。日や期間で止めるのは store:publish */
	"reception:pause": rule("staff", "viewer", null, "own", "confirm", "no"),
	"seating:write": rule("staff", "viewer", null, "own", "yes", "consent"),
	"seating:freeze": rule("manager", "viewer", null, "manager", "draft", "no"),
	// 客
	"guest:read": rule("viewer", "viewer", null, "own", "yes", "yes"),
	"guest:read_contact": rule("staff", "viewer", null, "own", "consent", "consent"),
	/** アレルギー・メモ・要注意 */
	"guest:read_sensitive": rule("staff", "viewer", null, "own", "consent", "consent"),
	"guest:write": rule("staff", "viewer", null, "own", "yes", "no"),
	"guest:block": rule("manager", "viewer", null, "manager", "no", "no"),
	"guest:merge": rule("manager", "viewer", null, "manager", "draft", "no"),
	"guest:export": rule("admin", "viewer", "strong", "no", "no", "no"),
	/** 本人の求めで消す。戻せない */
	"guest:erase": rule("admin", "manager", "strong", "no", "no", "no"),
	// 店の設定
	"booking_settings:write": rule("manager", "viewer", null, "manager", "draft", "no"),
	/** 予約受付の開始・停止と、臨時休業 */
	"store:publish": rule("manager", "viewer", null, "manager", "draft", "no"),
	"floor:write": rule("manager", "viewer", null, "manager", "no", "no"),
	"menu:write": rule("manager", "viewer", null, "manager", "draft", "no"),
	/** 今日の «売り切れ» だけ */
	"menu:sold_out": rule("staff", "viewer", null, "own", "confirm", "no"),
	"store_profile:write": rule("manager", "viewer", null, "manager", "draft", "no"),
	"post:reply": rule("manager", "staff", null, "no", "draft", "no"),
	"message_template:write": rule("manager", "viewer", null, "no", "draft", "no"),
	/** 名簿と PIN。店長の PIN も決められるので、店長より下へは渡せない */
	"staff:write": rule("manager", null, null, "no", "no", "no"),
	/** 共用の端末の登録と失効 */
	"device:write": rule("manager", null, null, "no", "no", "no"),
	"integration:write": rule("admin", "viewer", "strong", "no", "no", "no"),
	"data:import": rule("admin", "manager", null, "no", "no", "no"),
	// 電話の AI
	/** 通話の一覧と要約 */
	"voice:read": rule("manager", "viewer", null, "own", "consent", "no"),
	/** 録音と全文 */
	"voice:listen": rule("manager", "staff", "strong", "no", "no", "no"),
	"voice:settings": rule("admin", "manager", null, "no", "no", "no"),
	// 分析・集客
	"analytics:read": rule("manager", "viewer", null, "manager", "yes", "no"),
	"analytics:read_sales": rule("manager", "viewer", null, "no", "consent", "no"),
	"coupon:write": rule("manager", "staff", null, "no", "draft", "no"),
	/** 募集の下書きと停止。お金が動くのは ads:pay */
	"ads:write": rule("manager", "staff", null, "no", "draft", "no"),
	"ads:pay": rule("admin", "manager", "strong", "no", "no", "no"),
	// 事業者
	"store:create": rule("admin", null, null, "no", "no", "no"),
	"store:verify": rule("admin", null, null, "no", "no", "no"),
	"store:close": rule("admin", null, "strongest", "no", "no", "no"),
	"member:read": rule("manager", "viewer", null, "no", "no", "no"),
	/** 自分の店に、スタッフと閲覧だけを招く */
	"member:invite": rule("manager", null, "strong", "no", "no", "no"),
	/** 全員の招待・役割・停止と、役割の設定 */
	"member:write": rule("admin", null, "strong", "no", "no", "no"),
	/** 事業者名・連絡先・客の情報の保存期間 */
	"organization:write": rule("admin", null, "strong", "no", "no", "no"),
	/** 二段階の必須化・自動ロック・SSO */
	"security:write": rule("admin", null, "strongest", "no", "no", "no"),
	"audit:read": rule("manager", "staff", null, "no", "no", "no"),
	/** 自分の AI をつなぐ */
	"ai_connection:create": rule("manager", null, "strong", "no", "no", "no"),
	/** 全員の AI の接続を見る・切る */
	"ai_connection:manage": rule("admin", null, null, "no", "no", "no"),
	/** 規約への同意。契約になる */
	"agreement:sign": rule("owner", null, "strongest", "no", "no", "no"),
	"owner:transfer": rule("owner", null, "strongest", "no", "no", "no"),
	"organization:close": rule("owner", null, "strongest", "no", "no", "no"),
	// お金
	/** 取消料・前払いの決まり */
	"payment_policy:write": rule("manager", null, "strong", "no", "no", "no"),
	/** 支払い済みか・預かりがあるか */
	"guest_payment:read": rule("staff", "viewer", null, "own", "yes", "no"),
	"guest_payment:charge": rule("manager", "staff", null, "manager", "no", "no"),
	"guest_payment:refund": rule("manager", "staff", "strong", "manager", "no", "no"),
	"payout:read": rule("admin", "manager", null, "no", "no", "no"),
	"payout_account:write": rule("owner", null, "strongest", "no", "no", "no"),
	"billing:read": rule("admin", "manager", null, "no", "no", "no"),
	"billing:write": rule("owner", null, "strongest", "no", "no", "no"),
};
export type BusinessPermission = keyof typeof PERMISSION_RULES;
export const BUSINESS_PERMISSIONS = Object.keys(PERMISSION_RULES) as readonly BusinessPermission[];

/** 閉店した店舗でも行える操作か。読み取りと、保存した情報のダウンロードだけを認める（API の判定） */
export const isAllowedAfterClosing = (permission: BusinessPermission): boolean =>
	/:(read|export)(_|$)/.test(permission);

/** 店舗ではなく会社に対する操作。閉店した店舗を開いていても、会社の設定・契約は変更できる */
const COMPANY_SCOPES: ReadonlySet<string> = new Set([
	"store",
	"member",
	"organization",
	"security",
	"ai_connection",
	"agreement",
	"owner",
	"payout_account",
	"billing",
]);
/**
 * 閉店した店舗の画面に表示する操作。API が必ず STORE_CLOSED で拒否する操作を、ボタンとして表示しない。
 * 店舗ページだけは、登録内容の確認と営業再開の申請のために開ける（書き込みは画面側で止める）。
 */
export function permissionsAfterClosing(permissions: Iterable<BusinessPermission>): ReadonlySet<BusinessPermission> {
	return new Set(
		[...permissions].filter(
			(permission) =>
				isAllowedAfterClosing(permission) ||
				permission === "store_profile:write" ||
				(permission !== "store:publish" && COMPANY_SCOPES.has(permission.split(":")[0])),
		),
	);
}

/** 上の役割か、同じ役割か（BUSINESS_ROLES は上から順） */
const isAtLeast = (role: BusinessRole, floor: BusinessRole) =>
	BUSINESS_ROLES.indexOf(role) <= BUSINESS_ROLES.indexOf(floor);

const defaultsOf = (role: BusinessRole) =>
	BUSINESS_PERMISSIONS.filter((permission) => isAtLeast(role, PERMISSION_RULES[permission].from));
export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<BusinessRole, readonly BusinessPermission[]>> = {
	owner: defaultsOf("owner"),
	admin: defaultsOf("admin"),
	manager: defaultsOf("manager"),
	staff: defaultsOf("staff"),
	viewer: defaultsOf("viewer"),
};

export type RolePermissionOverride = { role: BusinessRole; permission: BusinessPermission; allowed: boolean };

/** `business.member_roles` の 1 行。storeId も groupId も null なら «その事業者の全店» */
export type MemberRole = { role: BusinessRole; storeId: string | null; groupId: string | null };

/** 事業者が «役割の設定» で、この役割にこの権限を足してよいか */
export function canDelegate(permission: BusinessPermission, role: BusinessRole): boolean {
	const { delegableTo } = PERMISSION_RULES[permission];
	return delegableTo !== null && isAtLeast(role, delegableTo);
}

/** 役割 1 つぶんの権限。共用端末では、さらに deviceAccess で絞る */
export function permissionsOfRole(
	role: BusinessRole,
	overrides: readonly RolePermissionOverride[] = [],
): ReadonlySet<BusinessPermission> {
	const granted = new Set<BusinessPermission>(DEFAULT_ROLE_PERMISSIONS[role]);
	if (!CUSTOMIZABLE_ROLES.includes(role)) return granted;
	for (const override of overrides) {
		if (override.role !== role) continue;
		if (!override.allowed) granted.delete(override.permission);
		else if (canDelegate(override.permission, role)) granted.add(override.permission);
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

/** 人に付けてよい役割。自分より上の役割は渡せない（owner は移譲の手続きでだけ動く） */
export function assignableRoles(actorRole: BusinessRole | null): readonly BusinessRole[] {
	if (actorRole !== "owner" && actorRole !== "admin") return [];
	return BUSINESS_ROLES.filter((role) => role !== "owner");
}

/**
 * 決まり 1: 自分に無い権限は、人に渡せない。招待と役割の変更の両方で通す。
 *
 * `actorGranted` は **付ける先の範囲で** 求めたもの（1 店なら resolvePermissions(…, storeId)、
 * 全店なら storeId = null）。全店の役割を、1 店の店長が付けられないのはこれで決まる。
 */
export function canGiveRole(
	actorGranted: ReadonlySet<BusinessPermission>,
	role: BusinessRole,
	overrides: readonly RolePermissionOverride[] = [],
): boolean {
	if (role === "owner") return false;
	const isWithinReach =
		actorGranted.has("member:write") || (actorGranted.has("member:invite") && (role === "staff" || role === "viewer"));
	return isWithinReach && [...permissionsOfRole(role, overrides)].every((permission) => actorGranted.has(permission));
}

/** 決まり 1（役割の設定の側）。外すのは誰にでも、足すのは自分が持っていて渡せるものだけ */
export function canChangeOverride(
	actorGranted: ReadonlySet<BusinessPermission>,
	{ role, permission, allowed }: RolePermissionOverride,
): boolean {
	if (!actorGranted.has("member:write") || !CUSTOMIZABLE_ROLES.includes(role)) return false;
	return !allowed || (actorGranted.has(permission) && canDelegate(permission, role));
}

/**
 * 決まり 2: 動けるオーナーが 1 人は残るか。変えた **あとの** 並びを渡す。
 * 同時に外し合う場合は DB（`business_last_owner`）が止める。これは先に断って理由を見せるためのもの。
 */
export function hasActiveOwner(
	members: readonly { status: string; roles: readonly Pick<MemberRole, "role">[] }[],
): boolean {
	return members.some((member) => member.status === "active" && member.roles.some(({ role }) => role === "owner"));
}

/** 決まり 3: もう一度本人を確かめる必要があるか。verifiedAt は最後に二段階を通した時刻（通していなければ null） */
export function needsSecondFactor(permission: BusinessPermission, verifiedAt: number | null, now: number): boolean {
	const level = PERMISSION_RULES[permission].secondFactor;
	if (level === null) return false;
	return verifiedAt === null || now - verifiedAt > SECOND_FACTOR_MINUTES[level] * 60_000;
}

/**
 * 共用端末でこの操作をしてよいか。だれも PIN を入れていないときは operatorRole = null（見るだけ）。
 * - allow: そのまま通す
 * - ask_operator: まだだれも名乗っていない。先に «だれ？» と PIN を聞く
 * - ask_manager: 店長の PIN で 1 回だけ通す（`business.step_up_approvals`）。二段階の代わりにもなる
 * - deny: 端末ではできない。自分のログインで開く
 *
 * `maxRole` は端末の上限（`business.devices.max_role`）。厨房の端末を staff にしておけば、
 * 店長の PIN を入れても店長の操作はできない。
 */
export function deviceAccess(
	permission: BusinessPermission,
	operatorRole: BusinessRole | null,
	maxRole: BusinessRole,
	overrides: readonly RolePermissionOverride[] = [],
): "allow" | "ask_operator" | "ask_manager" | "deny" {
	const { device } = PERMISSION_RULES[permission];
	const has = (role: BusinessRole) => permissionsOfRole(role, overrides).has(permission);
	if (device === "no" || !has(maxRole)) return "deny";
	if (device === "own" && has(operatorRole ?? "viewer")) return "allow";
	if (operatorRole === null) return "ask_operator";
	// 店長に頼めるのは、店長が持っている権限を、店長まで許した端末で使うときだけ
	return isAtLeast(maxRole, "manager") && has("manager") ? "ask_manager" : "deny";
}
