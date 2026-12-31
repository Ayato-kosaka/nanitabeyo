import test from "node:test";
import assert from "node:assert/strict";
import { cutText, hasUnstorableText, isStorableText } from "../storableText";

test("保存できない文字は U+0000 と、途中で切れた絵文字だけ", () => {
	for (const text of ["", "a\nb\tc", "👨‍👩‍👧", "髙橋", "\u200B", "\uFFFD"]) assert.equal(isStorableText(text), true, text);
	for (const text of ["\0", "a\0b", "\uD83D", "a\uDE00", "👶\uD83D"]) assert.equal(isStorableText(text), false);
});

test("入れ子の中の文字列と、項目の名前まで見る", () => {
	const fine = { a: [1, null, undefined, true, { b: "👶" }], file: Buffer.from("\0") };
	assert.equal(hasUnstorableText(fine), false);
	assert.equal(hasUnstorableText(undefined), false);
	for (const value of ["\0", ["\0"], { a: { b: ["ok", "\uD83D"] } }, { "a\0": 1 }]) assert.equal(hasUnstorableText(value), true);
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
