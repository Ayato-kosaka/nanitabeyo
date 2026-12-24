import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as types from "../types";

const sql = readFileSync(
	join(__dirname, "../../../../infra/supabase/migrations/20261224T0200_create_booking_schema.sql"),
	"utf8",
);
/** `col text ... CHECK (col IN ('a','b'))` の値 */
function allowed(table: string, column: string): string[] {
	const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS booking.${table} (`);
	const at = sql.indexOf(`\n  ${column} `, start);
	assert.ok(start >= 0 && at > start, `${table}.${column} が migration に無い`);
	const list = /\bIN \(([^)]*)\)/.exec(sql.slice(at, at + 1200));
	assert.ok(list, `${table}.${column} の CHECK が無い`);
	return [...list[1].matchAll(/'([^']+)'/g)].map((match) => match[1]).sort();
}
test("決まった値の一覧が、DB の CHECK と同じ", () => {
	const pairs: [readonly string[], string, string][] = [
		[types.RESERVATION_SOURCES, "reservations", "source"],
		[types.PAYMENT_STATUSES, "reservations", "payment_status"],
		[types.CANCELLED_BY, "reservations", "cancelled_by"],
		[types.LOCK_KINDS, "reservations", "lock_kind"],
		[types.LOCK_REASONS, "reservations", "lock_reason"],
		[types.WAITLIST_STATUSES, "waitlist", "status"],
		[types.DAY_STATES, "service_days", "state"],
		[types.INBOX_KINDS, "inbox_items", "kind"],
		[types.ACTOR_KINDS, "reservation_events", "actor_kind"],
		[types.ACTOR_KINDS, "reservations", "created_by_kind"],
		[
			["reservation", "table_block", "waitlist", "service_day", "staff_section", "inbox", "settings"],
			"reservation_events",
			"entity",
		],
	];
	for (const [values, table, column] of pairs) {
		assert.deepEqual([...values].sort(), allowed(table, column), `${table}.${column}`);
	}
});
