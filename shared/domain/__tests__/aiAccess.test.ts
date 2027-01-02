import test from "node:test";
import assert from "node:assert/strict";
import { AI_SCOPES, AI_SCOPE_PERMISSIONS, DEFAULT_AI_SCOPES, aiPermissions } from "../aiAccess";
import { BUSINESS_PERMISSIONS, PERMISSION_RULES, permissionsOfRole, type BusinessPermission } from "../permissions";

const owner = new Set<BusinessPermission>(BUSINESS_PERMISSIONS);

test("AI サービスが使える操作は、担当者の権限と選択した範囲の両方に含まれるものだけ", () => {
	const viewer = new Set(permissionsOfRole("viewer"));
	assert.ok(aiPermissions(owner, ["reservations:write"]).has("reservation:write"));
	assert.ok(!aiPermissions(viewer, ["reservations:write"]).has("reservation:write"));
	assert.ok(!aiPermissions(owner, ["reservations:read"]).has("reservation:write"));
	assert.equal(aiPermissions(owner, []).size, 0);
	assert.equal(aiPermissions(owner, ["settings:write", "*"]).size, 0);
});

test("連絡先は、最初に選択されている範囲では閲覧できない", () => {
	const usual = aiPermissions(owner, DEFAULT_AI_SCOPES);
	assert.ok(!usual.has("guest:read_contact") && !usual.has("guest:read_sensitive"));
	assert.ok(aiPermissions(owner, [...DEFAULT_AI_SCOPES, "guests:contact"]).has("guest:read_contact"));
});

test("設定・削除・会計・会社の操作は、どの範囲にも含まれない", () => {
	const all = aiPermissions(owner, AI_SCOPES);
	assert.deepEqual([...all].sort(), [...new Set(Object.values(AI_SCOPE_PERMISSIONS).flat())].sort());
	for (const permission of all) {
		assert.notEqual(PERMISSION_RULES[permission].ai, "no", permission);
	}
	for (const denied of ["reservation:delete", "booking_settings:write", "ai_connection:create"] as const) {
		assert.ok(!all.has(denied), denied);
	}
});
