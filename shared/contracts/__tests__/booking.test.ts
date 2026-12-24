import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import {
	QUESTION_KINDS,
	availabilityInput,
	checkAnswers,
	guestCalendarInput,
	guestCancelInput,
	guestChangeInput,
	guestCreateInput,
	reservationListInput,
	type GuestQuestion,
} from "../booking";
import { dateSchema, optionalTextSchema, pageInput } from "../common";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const START = Date.UTC(2026, 11, 25, 10);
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
	const month = { from: "2026-12-01", to: "2027-01-31", partySize: "2" };
	assert.deepEqual(
		[failsAt(guestCalendarInput, month), failsAt(guestCalendarInput, { ...month, to: "2027-02-02" })],
		[[], ["to"]],
	);
});

const guest = { id: ID, startMs: START, partySize: 2, name: " 山田 ", phoneE164: "+819000000000" };
test("客の予約: 省いた項目の既定・連絡先が無い予約は受けない", () => {
	const parsed = guestCreateInput.parse({ ...guest, request: "  " });
	assert.deepEqual(
		[parsed.name, parsed.childCount, parsed.language, parsed.request, parsed.marketingOptIn, parsed.answers],
		["山田", 0, "ja", null, false, {}],
	);
	assert.deepEqual(failsAt(guestCreateInput, { ...guest, phoneE164: null }), ["phoneE164"]);
	assert.deepEqual(failsAt(guestCreateInput, { ...guest, phoneE164: null, email: "a@example.com" }), []);
	assert.deepEqual(failsAt(guestCreateInput, { ...guest, phoneE164: "09000000000" }), ["phoneE164"]);
	assert.deepEqual(failsAt(guestCreateInput, { ...guest, childCount: 3 }), ["childCount"]);
	assert.deepEqual(failsAt(guestCreateInput, { ...guest, entryCode: "A" }), ["entryCode"]);
	// 店のメモや状態を、客の口から書けない
	const extra = guestCreateInput.parse({ ...guest, staffNote: "x", status: "seated", overrideReason: "x" });
	assert.deepEqual(
		["staffNote", "status", "overrideReason"].filter((key) => key in extra),
		[],
	);
});

test("客の変更と取り消し", () => {
	assert.deepEqual(guestChangeInput.parse({ partySize: 3 }), { partySize: 3 });
	assert.deepEqual(failsAt(guestChangeInput, { agreedPolicyId: ID }), ["empty"]);
	assert.deepEqual(guestCancelInput.parse({ shownFeeMinor: 0 }), { reason: null, shownFeeMinor: 0 });
	assert.deepEqual(failsAt(guestCancelInput, {}), ["shownFeeMinor"]);
});

test("店が決めた質問への答え", () => {
	const options = [
		{ value: "a", label: "A" },
		{ value: "b", label: "B" },
	];
	const question = (kind: GuestQuestion["kind"], isRequired = false): GuestQuestion[] => [
		{ id: ID, label: "?", kind, options, isRequired },
	];
	const check = (kind: GuestQuestion["kind"], answer: unknown, isRequired?: boolean) =>
		checkAnswers(question(kind, isRequired), answer === undefined ? {} : { [ID]: answer }).map((p) => p.problem);
	assert.deepEqual([check("select", "a"), check("select", "c"), check("select", undefined)], [[], ["invalid"], []]);
	assert.deepEqual([check("multi_select", ["a", "b"]), check("multi_select", ["a", "a"])], [[], ["invalid"]]);
	assert.deepEqual([check("yes_no", false, true), check("yes_no", "yes")], [[], ["invalid"]]);
	assert.deepEqual(
		[check("text", " ", true), check("multi_select", [], true), check("text", "x", true)],
		[["required"], ["required"], []],
	);
	assert.deepEqual(checkAnswers([], { [OTHER]: "x" }), [{ questionId: OTHER, problem: "unknown_question" }]);
});

test("DB の CHECK と同じ", () => {
	const dir = join(__dirname, "../../../infra/supabase/migrations");
	const sql = readFileSync(join(dir, "20261224T0200_create_booking_schema.sql"), "utf8");
	assert.ok(sql.includes(`CHECK (kind IN (${QUESTION_KINDS.map((kind) => `'${kind}'`).join(", ")}))`));
	assert.ok(sql.includes("char_length(guest_request) <= 2000"));
	assert.ok(sql.includes("char_length(occasion) <= 100"));
	assert.ok(sql.includes("char_length(cancel_reason) <= 500"));
	assert.ok(sql.includes("late_minutes BETWEEN 1 AND 480"));
	assert.ok(sql.includes("code ~ '^[a-z0-9]{4,20}$'"));
});
