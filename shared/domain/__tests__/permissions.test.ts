import test from "node:test";
import assert from "node:assert/strict";
import { BUSINESS_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS, canDelegate, resolvePermissions } from "../permissions";

test("上の役割は、下の役割ができることを全部できる", () => {
	const order = ["viewer", "staff", "manager", "admin", "owner"] as const;
	for (let i = 1; i < order.length; i++) {
		const upper = new Set(DEFAULT_ROLE_PERMISSIONS[order[i]]);
		for (const permission of DEFAULT_ROLE_PERMISSIONS[order[i - 1]]) {
			assert.ok(upper.has(permission), `${order[i]} に ${permission} が無い`);
		}
	}
});

test("お金と契約の変更は owner だけが既定で持つ", () => {
	for (const role of ["admin", "manager", "staff", "viewer"] as const) {
		assert.ok(!DEFAULT_ROLE_PERMISSIONS[role].includes("billing:write"));
		assert.ok(!DEFAULT_ROLE_PERMISSIONS[role].includes("payout_account:write"));
	}
});

test("差分で足せる・外せるが、受取口座などは現場の役割へ渡せない", () => {
	const granted = resolvePermissions("staff", [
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
	const granted = resolvePermissions("owner", [{ role: "owner", permission: "member:write", allowed: false }]);
	assert.equal(granted.size, BUSINESS_PERMISSIONS.length);
});
