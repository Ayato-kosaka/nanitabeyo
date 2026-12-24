import test from "node:test";
import assert from "node:assert/strict";
import { diffSinceReview } from "../select";
import { act, hm, phone, play, staff, store } from "./fixture";

test("食べ終えて帰った組は «変わった所» に出さない。来なかった組は出す", () => {
	const base = play(store(), phone("a", "18:00"), phone("b", "18:30"), { type: "day.freeze" });
	const now = play(
		base,
		[act("a", "seat"), staff({ nowMs: hm("18:00") })],
		[act("a", "leave"), staff({ nowMs: hm("19:30") })],
		[act("b", "no_show"), staff({ nowMs: hm("19:30") })],
	);
	assert.deepEqual(
		diffSinceReview(now).map((change) => [change.reservationId, change.kind]),
		[["b", "removed"]],
	);
});
