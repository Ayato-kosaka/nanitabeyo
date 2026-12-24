import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUSINESS_PERMISSIONS, PERMISSION_RULES } from "../permissions";
import { PARTNER_SCOPES, SCOPE_PERMISSIONS, permissionsOfScopes } from "../partnerScopes";

test("鍵の範囲の語は、DB が受け付ける語と同じ", () => {
	const sql = readFileSync(
		join(__dirname, "../../../infra/supabase/migrations/20261224T0000_create_business_schema.sql"),
		"utf8",
	);
	const list = /scopes <@ ARRAY\[([^\]]*)\]/.exec(sql);
	assert.ok(list, "api_keys.scopes の CHECK が無い");
	assert.deepEqual([...list[1].matchAll(/'([^']+)'/g)].map((match) => match[1]).sort(), [...PARTNER_SCOPES].sort());
});

test("鍵で渡せる権限は、権限の表で «POS の鍵» に開けたものとちょうど同じ", () => {
	const open = BUSINESS_PERMISSIONS.filter((permission) => PERMISSION_RULES[permission].pos !== "no");
	assert.deepEqual([...new Set(Object.values(SCOPE_PERMISSIONS).flat())].sort(), [...open].sort());
});

test("知らない語・書いていない語では何も開かない", () => {
	assert.deepEqual([...permissionsOfScopes(["reservation:write", "toString", "tickets:write"])], []);
	assert.deepEqual([...permissionsOfScopes(["reservations:read"])].sort(), ["guest:read", "reservation:read"]);
});
