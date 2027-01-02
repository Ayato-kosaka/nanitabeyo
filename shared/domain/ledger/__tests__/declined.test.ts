import assert from "node:assert/strict";
import { test } from "node:test";
import { declinedReasonOf } from "../declined";
import { emptyDemoStore } from "../demo";
import { toInstant } from "../../serviceDate";

const DAY = "2026-12-24";
const state = emptyDemoStore({ serviceDate: DAY });
const NOON = toInstant(DAY, 12 * 60, state.timeZone).getTime();

test("お断りの理由は台帳から決め、席があれば受けられた場合だけを «満席» に数える（#2303）", () => {
	const at = (minute: number, partySize: number) => declinedReasonOf(state, { minute, partySize }, NOON);
	assert.deepEqual(at(19 * 60, 99), { reason: "no_table_for_party", isFull: true });
	assert.deepEqual(at(5 * 60, 2), { reason: "outside_hours", isFull: false });
	// 台帳では空きがある（ご希望の席種やコースに合わなかった）ときは «満席» に数える
	assert.deepEqual(at(19 * 60, 2), { reason: "full", isFull: true });
});
