import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	OCCUPYING_STATUSES,
	RESERVATION_STATUSES,
	RESERVATION_TRANSITIONS,
	availableActions,
	rejectAction,
} from "../reservationStatus";

const base = { startAtMs: 1_000_000, nowMs: 2_000_000, isFromMedia: false } as const;

test("POS の無い店は 来店 → 退店、POS のある店は 来店 → 会計済み → 退店", () => {
	assert.equal(rejectAction("leave", { ...base, status: "seated" }), null);
	assert.equal(rejectAction("pay", { ...base, status: "seated" }), null);
	assert.equal(rejectAction("leave", { ...base, status: "paid" }), null);
	assert.equal(rejectAction("pay", { ...base, status: "confirmed" }), "invalid_transition");
});

test("予約の時刻より前にノーショーにできない", () => {
	assert.equal(rejectAction("no_show", { ...base, status: "confirmed", nowMs: 999_999 }), "before_start");
	assert.equal(rejectAction("no_show", { ...base, status: "confirmed" }), null);
});

test("サイトが原本の予約は削除できない（取消はできる）", () => {
	const ctx = { ...base, status: "confirmed", isFromMedia: true } as const;
	assert.equal(rejectAction("delete", ctx), "media_owned");
	assert.equal(rejectAction("cancel", ctx), null);
});

test("削除済みからは動かせない。来店・会計・退店・ノーショー・取消は押し間違いを戻せる", () => {
	assert.deepEqual(availableActions({ ...base, status: "deleted" }), []);
	for (const status of ["seated", "paid", "left", "no_show", "cancelled"] as const) {
		const undo = availableActions({ ...base, status }).filter((a) => a.startsWith("undo_") || a === "restore");
		assert.equal(undo.length, 1, status);
	}
});

test("ステータスの集合が migration の CHECK・部分索引と一致している", () => {
	const sql = readFileSync(
		join(__dirname, "../../../infra/supabase/migrations/20261224T0200_create_booking_schema.sql"),
		"utf8",
	);
	const values = (source: string) => (source.match(/[a-z_]+(?=')/g) ?? []).sort();
	const check = /status\s+text NOT NULL CHECK \(status IN \(([^)]+)\)\),\n\s+party_size/.exec(sql);
	assert.ok(check, "reservations.status の CHECK が見つからない");
	assert.deepEqual(values(check[1]), [...RESERVATION_STATUSES].sort());
	const partial = /idx_booking_reservations_active_range[\s\S]*?WHERE status IN \(([^)]+)\)/.exec(sql);
	assert.ok(partial, "卓を押さえている予約の部分索引が見つからない");
	assert.deepEqual(values(partial[1]), [...OCCUPYING_STATUSES].sort());
	for (const { from, to } of Object.values(RESERVATION_TRANSITIONS)) assert.ok(!from.includes(to));
});
