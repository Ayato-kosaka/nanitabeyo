import test from "node:test";
import assert from "node:assert/strict";
import { completeMemo, readBookingMemo } from "../bookingMemo";
import { toAllergyList } from "../guestBooking";
import { parsePrice } from "../import/amounts";
import { parsePastedMenu } from "../menu";
import { toInstant } from "../serviceDate";
import { cutText, hasUnstorableText, isStorableText } from "../storableText";
import { SAMPLE_STORE } from "../voice/sampleStore";

test("保存できない文字は U+0000 と、途中で切れた絵文字だけ", () => {
	for (const text of ["", "a\nb\tc", "👨‍👩‍👧", "髙橋", "\u200B", "\uFFFD"]) assert.equal(isStorableText(text), true, text);
	for (const text of ["\0", "a\0b", "\uD83D", "a\uDE00", "👶\uD83D"]) assert.equal(isStorableText(text), false);
});

test("入れ子の中の文字列と、項目の名前まで見る", () => {
	const fine = { a: [1, null, undefined, true, { b: "👶" }], file: Buffer.from("\0") };
	assert.equal(hasUnstorableText(fine), false);
	assert.equal(hasUnstorableText(undefined), false);
	for (const value of ["\0", ["\0"], { a: { b: ["ok", "\uD83D"] } }, { "a\0": 1 }])
		assert.equal(hasUnstorableText(value), true);
	let deep: unknown = "\0";
	for (let i = 0; i < 100_000; i++) deep = [deep];
	assert.equal(hasUnstorableText(deep), true);
});

test("上限の長さで切っても、絵文字の半分を残さない", () => {
	assert.equal(cutText("abc", 5), "abc");
	assert.equal(cutText("ab👶", 4), "ab👶");
	assert.equal(cutText("ab👶c", 3), "ab");
	assert.equal(cutText("a\0b\uD83D", 10), "ab");
});

test("上限で切る読み取りは、どれも保存できる文を返す", () => {
	const now = toInstant("2027-01-06", 900, "Asia/Tokyo").getTime();
	const memo = (text: string) => readBookingMemo(text, { store: SAMPLE_STORE, nowMs: now, selectedDate: "2027-01-06" });
	// 👶 は 2 文字。長さを 1 つずつ変え、上限が絵文字の途中に来る場合を必ず含める
	for (let length = 30; length < 210; length++) {
		const text = "あ".repeat(length) + "👶".repeat(5);
		const read = {
			allergies: toAllergyList([], text),
			menu: [parsePastedMenu(text), parsePastedMenu(`${text} 680`), parsePastedMenu(`【${text}】`)],
			prices: [parsePrice(`時価 ${text}`), parsePrice(`大 100 ${text} 200 300`)],
			memo: memo(`アレルギー：${text}`).allergies,
			request: completeMemo(memo("19時"), { request: text }, { today: "2027-01-06", courses: [] }).request,
		};
		assert.equal(hasUnstorableText(read), false, `${length} 文字`);
	}
});
