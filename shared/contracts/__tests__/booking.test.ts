import test from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import { availabilityInput, reservationListInput } from "../booking";
import { dateSchema, optionalTextSchema, pageInput } from "../common";

/** 通らなければ «どの項目がだめか» を返す */
const failsAt = (schema: z.ZodTypeAny, input: unknown): string[] => {
	const result = schema.safeParse(input);
	return result.success ? [] : result.error.issues.map((issue) => issue.path.join(".") || issue.message);
};

test("日付: 暦に無い日を通さない", () => {
	const pass = ["2026-02-28", "2028-02-29", "2026-12-31"];
	const fail = ["2026-02-30", "2027-02-29", "2026-13-01", "2026-1-1", "20261231", "", "2026-12-31T00:00:00Z"];
	for (const date of pass) assert.equal(dateSchema.safeParse(date).success, true, date);
	for (const date of fail) assert.equal(dateSchema.safeParse(date).success, false, date);
});

test("空欄は null に、件数は URL の文字から数に直す", () => {
	assert.deepEqual(
		["", "  ", null, undefined, " あ "].map((v) => optionalTextSchema(5).parse(v)),
		[null, null, null, null, "あ"],
	);
	assert.deepEqual(
		[pageInput.parse({}), pageInput.parse({ limit: "20", cursor: "x" })],
		[{ limit: 50 }, { limit: 20, cursor: "x" }],
	);
	assert.deepEqual(failsAt(pageInput, { limit: "201" }), ["limit"]);
});

test("一覧の条件: カンマ区切りと繰り返しの両方・日付の幅は 366 日まで", () => {
	const range = { from: "2026-12-01", to: "2026-12-31" };
	const parsed = reservationListInput.parse({
		...range,
		status: "confirmed,seated",
		source: ["phone", "pos"],
		unassigned: "false",
	});
	assert.deepEqual(
		[parsed.status, parsed.source, parsed.unassigned],
		[["confirmed", "seated"], ["phone", "pos"], false],
	);
	assert.deepEqual([parsed.limit, parsed.order], [50, "start_asc"]);
	assert.deepEqual(failsAt(reservationListInput, { ...range, status: "confirmed,unknown" }), ["status.1"]);
	assert.deepEqual(failsAt(reservationListInput, { ...range, status: "" }), ["status.0"]);
	assert.deepEqual(failsAt(reservationListInput, { from: "2026-12-31", to: "2026-12-01" }), ["to"]);
	assert.deepEqual(failsAt(reservationListInput, { from: "2026-01-01", to: "2027-01-03" }), ["to"]);
});

test("空席の条件", () => {
	assert.deepEqual(availabilityInput.parse({ date: "2026-12-25", partySize: "4" }), {
		date: "2026-12-25",
		partySize: 4,
	});
	assert.deepEqual(failsAt(availabilityInput, { date: "2026-12-25", partySize: "0" }), ["partySize"]);
});
