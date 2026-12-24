import test from "node:test";
import assert from "node:assert/strict";
import {
	BUSINESS_PERMISSIONS,
	DEFAULT_ROLE_PERMISSIONS,
	assignableRoles,
	canDelegate,
	highestRole,
	permissionsOfRole,
	resolvePermissions,
	type MemberRole,
} from "../permissions";

const role = (r: MemberRole["role"], storeId: string | null = null, groupId: string | null = null): MemberRole => ({
	role: r,
	storeId,
	groupId,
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
		for (const permission of ["billing:write", "payout_account:write", "agreement:sign", "store:close"] as const) {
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
	assert.equal(canDelegate("member:write"), false);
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
