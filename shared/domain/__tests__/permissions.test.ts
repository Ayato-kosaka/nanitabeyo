import test from "node:test";
import assert from "node:assert/strict";
import {
	BUSINESS_PERMISSIONS,
	DEFAULT_ROLE_PERMISSIONS,
	PERMISSION_RULES,
	assignableRoles,
	canChangeOverride,
	canDelegate,
	canGiveRole,
	deviceAccess,
	hasActiveOwner,
	highestRole,
	needsSecondFactor,
	permissionsAfterClosing,
	permissionsOfRole,
	resolvePermissions,
	type BusinessPermission,
	type MemberRole,
} from "../permissions";

const role = (r: MemberRole["role"], storeId: string | null = null, groupId: string | null = null): MemberRole => ({
	role: r,
	storeId,
	groupId,
});

/**
 * 決めた表そのもの。権限を足す・渡せる範囲を変えるときは、ここも直して差分で見えるようにする。
 * 役割（閲覧・スタッフ・店長・本部・オーナー）: ● 既定で持つ / ○ 事業者が足せる / − 渡せない
 * 二段階: 強 12 時間 / 最強 10 分。端末: ○ 本人の PIN / 長 店長の PIN で 1 回 / × 不可
 * AI: ○ / 確 確認つき / 下 下書きまで / 選 つなぐときに選んだときだけ / ×。POS: ○ / 選 / ×
 */
const EXPECTED = `
reservation:read        ●●●●● ・   ○ ○ ○
reservation:write       ○●●●● ・   ○ ○ ×
reservation:cancel      ○●●●● ・   ○ 確 ×
reservation:delete      ○○●●● ・   長 × ×
reception:pause         ○●●●● ・   ○ 確 ×
seating:write           ○●●●● ・   ○ ○ 選
seating:freeze          ○○●●● ・   長 下 ×
guest:read              ●●●●● ・   ○ ○ ○
guest:read_contact      ○●●●● ・   ○ 選 選
guest:read_sensitive    ○●●●● ・   ○ 選 選
guest:write             ○●●●● ・   ○ ○ ×
guest:block             ○○●●● ・   長 × ×
guest:merge             ○○●●● ・   長 下 ×
guest:export            ○○○●● 強   × × ×
guest:erase             −−○●● 強   × × ×
booking_settings:write  ○○●●● ・   長 下 ×
store:publish           ○○●●● ・   長 下 ×
floor:write             ○○●●● ・   長 × ×
menu:write              ○○●●● ・   長 下 ×
menu:sold_out           ○●●●● ・   ○ 確 ×
store_profile:write     ○○●●● ・   長 下 ×
post:reply              −○●●● ・   × 下 ×
message_template:write  ○○●●● ・   × 下 ×
staff:write             −−●●● ・   × × ×
device:write            −−●●● ・   × × ×
integration:write       ○○○●● 強   × × ×
data:import             −−○●● ・   × × ×
voice:read              ○○●●● ・   ○ 選 ×
voice:listen            −○●●● 強   × × ×
voice:settings          −−○●● ・   × × ×
analytics:read          ○○●●● ・   長 ○ ×
analytics:read_sales    ○○●●● ・   × 選 ×
coupon:write            −○●●● ・   × 下 ×
ads:write               −○●●● ・   × 下 ×
ads:pay                 −−○●● 強   × × ×
store:create            −−−●● ・   × × ×
store:verify            −−−●● ・   × × ×
store:close             −−−●● 最強 × × ×
member:read             ○○●●● ・   × × ×
member:invite           −−●●● 強   × × ×
member:write            −−−●● 強   × × ×
organization:write      −−−●● 強   × × ×
security:write          −−−●● 最強 × × ×
audit:read              −○●●● ・   × × ×
ai_connection:create    −−●●● 強   × × ×
ai_connection:manage    −−−●● ・   × × ×
agreement:sign          −−−−● 最強 × × ×
owner:transfer          −−−−● 最強 × × ×
organization:close      −−−−● 最強 × × ×
payment_policy:write    −−●●● 強   × × ×
guest_payment:read      ○●●●● ・   ○ ○ ×
guest_payment:charge    −○●●● ・   長 × ×
guest_payment:refund    −○●●● 強   長 × ×
payout:read             −−○●● ・   × × ×
payout_account:write    −−−−● 最強 × × ×
billing:read            −−○●● ・   × × ×
billing:write           −−−−● 最強 × × ×
`;

test("権限の表が、決めたとおりになっている", () => {
	const roles = ["viewer", "staff", "manager", "admin", "owner"] as const;
	const factor = { strong: "強", strongest: "最強" };
	const device = { own: "○", manager: "長", no: "×" };
	const ai = { yes: "○", confirm: "確", draft: "下", consent: "選", no: "×" };
	const pos = { yes: "○", consent: "選", no: "×" };
	const actual = BUSINESS_PERMISSIONS.map((permission) => {
		const rule = PERMISSION_RULES[permission];
		const marks = roles.map((r) => {
			if (permissionsOfRole(r).has(permission)) return "●";
			return permissionsOfRole(r, [{ role: r, permission, allowed: true }]).has(permission) ? "○" : "−";
		});
		return [
			permission,
			marks.join(""),
			rule.secondFactor ? factor[rule.secondFactor] : "・",
			device[rule.device],
			ai[rule.ai],
			pos[rule.pos],
		].join(" ");
	});
	const expected = EXPECTED.trim()
		.split("\n")
		.map((line) => line.split(/\s+/).join(" "));
	assert.deepEqual(actual, expected);
});

test("上の役割は、下の役割ができることを全部できる", () => {
	const order = ["viewer", "staff", "manager", "admin", "owner"] as const;
	for (let i = 1; i < order.length; i++) {
		const upper = new Set(DEFAULT_ROLE_PERMISSIONS[order[i]]);
		for (const permission of DEFAULT_ROLE_PERMISSIONS[order[i - 1]]) {
			assert.ok(upper.has(permission), `${order[i]} に ${permission} が無い`);
		}
	}
	for (const r of order) assert.equal(new Set(DEFAULT_ROLE_PERMISSIONS[r]).size, DEFAULT_ROLE_PERMISSIONS[r].length, r);
});

test("お金と契約の変更は owner だけが既定で持つ", () => {
	for (const r of ["admin", "manager", "staff", "viewer"] as const) {
		for (const permission of [
			"billing:write",
			"payout_account:write",
			"agreement:sign",
			"owner:transfer",
			"organization:close",
		] as const) {
			assert.ok(!DEFAULT_ROLE_PERMISSIONS[r].includes(permission), `${r} ${permission}`);
		}
	}
});

test("電話の記録は店長から、電話の設定は本部から", () => {
	assert.ok(!DEFAULT_ROLE_PERMISSIONS.staff.includes("voice:read"));
	assert.ok(DEFAULT_ROLE_PERMISSIONS.manager.includes("voice:read"));
	assert.ok(!DEFAULT_ROLE_PERMISSIONS.manager.includes("voice:settings"));
	assert.ok(DEFAULT_ROLE_PERMISSIONS.admin.includes("voice:settings"));
});

test("差分で足せる・外せるが、受取口座などは現場の役割へ渡せない", () => {
	const granted = permissionsOfRole("staff", [
		{ role: "staff", permission: "analytics:read", allowed: true },
		{ role: "staff", permission: "reservation:cancel", allowed: false },
		{ role: "staff", permission: "payout_account:write", allowed: true },
		{ role: "manager", permission: "guest:export", allowed: true },
	]);
	assert.ok(granted.has("analytics:read"));
	assert.ok(!granted.has("reservation:cancel"));
	assert.ok(!granted.has("payout_account:write"));
	assert.ok(!granted.has("guest:export"));
	assert.equal(canDelegate("member:write", "manager"), false);
	// 返金はスタッフまで。見るだけの人へは渡せない
	assert.equal(canDelegate("guest_payment:refund", "staff"), true);
	assert.equal(canDelegate("guest_payment:refund", "viewer"), false);
});

test("owner / admin は差分で権限を失わない（事業者が自分を締め出さない）", () => {
	const granted = permissionsOfRole("owner", [{ role: "owner", permission: "member:write", allowed: false }]);
	assert.equal(granted.size, BUSINESS_PERMISSIONS.length);
});

test("店・まとまり・全店の役割のうち、その店に当てはまるものを足し合わせる", () => {
	const roles = [role("manager", null, "kanto"), role("staff", "umeda"), role("viewer", "kyoto")];
	const can = (storeId: string | null, groups: string[]) => resolvePermissions(roles, [], storeId, groups);
	assert.ok(can("shibuya", ["kanto"]).has("booking_settings:write"));
	assert.ok(can("umeda", ["kansai"]).has("reservation:write"));
	assert.ok(!can("umeda", ["kansai"]).has("booking_settings:write"));
	assert.ok(!can("kyoto", ["kansai"]).has("reservation:write"));
	// どの役割も当てはまらない店は、見ることもできない
	assert.equal(can("sapporo", ["hokkaido"]).size, 0);
	// 店やまとまりの役割は、事業者そのものへの操作には効かない
	assert.equal(can(null, []).size, 0);
	// 同じ店に 2 つ当てはまれば、上のほう
	assert.equal(highestRole([role("staff", "umeda"), role("manager", null, "kansai")], "umeda", ["kansai"]), "manager");
	assert.equal(highestRole(roles, "sapporo", []), null);
});

test("全店の店長は全部の店で効く。店に付いた owner（壊れた行）は効かない", () => {
	assert.ok(resolvePermissions([role("manager")], [], "any", []).has("menu:write"));
	assert.equal(resolvePermissions([role("owner", "umeda")], [], "umeda", []).size, 0);
	assert.ok(resolvePermissions([role("owner")], [], null).has("store:create"));
});

test("人に付けてよい役割は、本部以上だけが選べて、owner は選べない", () => {
	assert.deepEqual(assignableRoles("admin"), ["admin", "manager", "staff", "viewer"]);
	assert.deepEqual(assignableRoles("manager"), []);
	assert.deepEqual(assignableRoles(null), []);
});

test("自分に無い権限は人に渡せない", () => {
	const owner = resolvePermissions([role("owner")], [], null);
	const admin = resolvePermissions([role("admin")], [], null);
	const managerOfUmeda = [role("manager", "umeda")];
	const inUmeda = resolvePermissions(managerOfUmeda, [], "umeda");
	assert.ok(canGiveRole(admin, "admin") && canGiveRole(admin, "manager"));
	// オーナーは招待でも変更でも付けられない
	assert.ok(!canGiveRole(owner, "owner"));
	// 店長は自分の店にスタッフと閲覧だけ。店長・ほかの店・全店には付けられない
	assert.ok(canGiveRole(inUmeda, "staff") && canGiveRole(inUmeda, "viewer"));
	assert.ok(!canGiveRole(inUmeda, "manager"));
	assert.ok(!canGiveRole(resolvePermissions(managerOfUmeda, [], "kyoto"), "viewer"));
	assert.ok(!canGiveRole(resolvePermissions(managerOfUmeda, [], null), "viewer"));
	// 店長から外した権限をスタッフが持つ事業者では、店長はそのスタッフを招けない
	const overrides = [{ role: "manager", permission: "guest:read_contact", allowed: false }] as const;
	assert.ok(!canGiveRole(resolvePermissions(managerOfUmeda, overrides, "umeda"), "staff", overrides));
	// スタッフは、だれも招けない
	assert.ok(!canGiveRole(permissionsOfRole("staff"), "viewer"));
});

test("役割の設定を変えられるのは本部以上で、渡せる範囲だけ", () => {
	const admin = permissionsOfRole("admin");
	const change = (r: MemberRole["role"], permission: BusinessPermission, allowed = true) =>
		canChangeOverride(admin, { role: r, permission, allowed });
	assert.ok(change("staff", "analytics:read"));
	assert.ok(change("staff", "reservation:cancel", false));
	assert.ok(!change("viewer", "guest_payment:refund"));
	assert.ok(!change("manager", "store:close"));
	assert.ok(!change("admin", "guest:export", false));
	assert.ok(
		!canChangeOverride(permissionsOfRole("manager"), { role: "staff", permission: "analytics:read", allowed: true }),
	);
});

test("動けるオーナーが 1 人は残る", () => {
	const owner = [{ role: "owner" }] as const;
	assert.ok(hasActiveOwner([{ status: "active", roles: owner }]));
	assert.ok(!hasActiveOwner([{ status: "suspended", roles: owner }]));
	assert.ok(!hasActiveOwner([{ status: "active", roles: [{ role: "admin" }] }]));
});

test("二段階の確認は、強で 12 時間・最強で 10 分まで", () => {
	const now = Date.UTC(2027, 0, 1);
	const minutes = (n: number) => now - n * 60_000;
	assert.ok(!needsSecondFactor("reservation:write", null, now));
	assert.ok(needsSecondFactor("guest:export", null, now));
	assert.ok(!needsSecondFactor("guest:export", minutes(720), now));
	assert.ok(needsSecondFactor("guest:export", minutes(721), now));
	assert.ok(!needsSecondFactor("payout_account:write", minutes(10), now));
	assert.ok(needsSecondFactor("payout_account:write", minutes(11), now));
});

test("共用端末は、本人の PIN・店長の PIN で 1 回・自分のログイン の 3 通りに分かれる", () => {
	assert.equal(deviceAccess("reservation:write", "staff", "manager"), "allow");
	assert.equal(deviceAccess("reservation:write", null, "manager"), "ask_operator");
	assert.equal(deviceAccess("reservation:read", null, "manager"), "allow");
	assert.equal(deviceAccess("reservation:delete", "staff", "manager"), "ask_manager");
	// 店長が操作していても、その 1 回は PIN を入れ直す
	assert.equal(deviceAccess("guest_payment:refund", "manager", "manager"), "ask_manager");
	assert.equal(deviceAccess("guest:export", "manager", "manager"), "deny");
	// 厨房の端末（上限がスタッフ）では、店長の PIN でも店長の操作はできない
	assert.equal(deviceAccess("reservation:delete", "manager", "staff"), "deny");
	assert.equal(deviceAccess("reservation:write", "manager", "staff"), "allow");
	assert.equal(deviceAccess("reservation:write", "staff", "viewer"), "deny");
});

test("閉店した店舗では、台帳と店舗の設定を変更する操作を除き、閲覧・ダウンロード・会社の設定を残す", () => {
	const left = permissionsAfterClosing(permissionsOfRole("owner"));
	for (const kept of ["reservation:read", "guest:read_contact", "guest:export", "store_profile:write"] as const) {
		assert.ok(left.has(kept), kept);
	}
	for (const kept of ["store:close", "store:create", "organization:close", "billing:write"] as const) {
		assert.ok(left.has(kept), kept);
	}
	for (const gone of ["reservation:write", "reception:pause", "store:publish", "menu:write", "ads:pay"] as const) {
		assert.ok(!left.has(gone), gone);
	}
	assert.ok(!permissionsAfterClosing(permissionsOfRole("viewer")).has("guest:export"));
});
