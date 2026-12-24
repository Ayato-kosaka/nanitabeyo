import test from "node:test";
import assert from "node:assert/strict";
import { autoTagsOf, daysToBirthday, findSameGuest } from "../guest";

const NOW = Date.parse("2026-12-24T09:00:00Z");
const DAY = 86_400_000;
const numbers = { visitCount: 0, noShowCount: 0, lastVisitMs: null, birthday: null };
const tags = (extra: Partial<Parameters<typeof autoTagsOf>[0]>) =>
	autoTagsOf({ ...numbers, ...extra }, NOW, "2026-12-24");

test("回数と日付から印を決める。半年来ていない常連は «常連» ではなく «しばらく» と出す", () => {
	assert.deepEqual(tags({}), ["first"]);
	assert.deepEqual(tags({ visitCount: 5, lastVisitMs: NOW - 10 * DAY }), ["regular"]);
	assert.deepEqual(tags({ visitCount: 9, lastVisitMs: NOW - 181 * DAY }), ["lapsed"]);
	assert.deepEqual(tags({ visitCount: 1, lastVisitMs: NOW - 400 * DAY }), []);
	assert.deepEqual(tags({ visitCount: 2, lastVisitMs: NOW - DAY, noShowCount: 2 }), ["no_show"]);
});

test("誕生日は年をまたいで数え、うるう日の人も毎年 1 回来る", () => {
	assert.equal(daysToBirthday("1990-01-03", "2026-12-24"), 10);
	assert.equal(daysToBirthday("1990-12-24", "2026-12-24"), 0);
	assert.equal(daysToBirthday("1996-02-29", "2027-02-20"), 8);
	assert.deepEqual(tags({ visitCount: 1, lastVisitMs: NOW, birthday: "1990-01-20" }), ["birthday"]);
});

test("同じ電話でも、名前の違う家族には結び付けない。かなだけの予約は読みで見つける", () => {
	const family = [
		{ id: "a", name: "見本 太郎", nameKana: "ミホン タロウ" },
		{ id: "b", name: "見本 花子", nameKana: "ミホン ハナコ" },
	];
	assert.equal(findSameGuest(family, "見本花子")?.id, "b");
	assert.equal(findSameGuest(family, "ミホン ハナコ")?.id, "b");
	assert.equal(findSameGuest(family, "佐々木 一"), null);
	assert.equal(findSameGuest(family, null), null);
	assert.equal(findSameGuest(family.slice(0, 1), null)?.id, "a");
	assert.equal(findSameGuest([], "見本 太郎"), null);
	const merged = family.map((guest) => ({ ...guest, id: "a" }));
	assert.equal(findSameGuest(merged, null)?.id, "a");
});
