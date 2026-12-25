import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { becomesOutside, searchChanges } from "../hoursImpact";
import type { HoursSlot } from "../storeHours";

const LUNCH = { openMinute: 11 * 60 + 30, closeMinute: 14 * 60 };
const NIGHT = { openMinute: 17 * 60, closeMinute: 23 * 60 };
const week = (slots: HoursSlot[], changed: Record<number, HoursSlot[]> = {}) =>
	Array.from({ length: 7 }, (_, day) => changed[day] ?? slots);

describe("営業時間を変えたときの検索への影響", () => {
	it("木曜の昼を休みにすると、木曜の昼だけが検索から消える", () => {
		assert.deepEqual(searchChanges(week([LUNCH, NIGHT]), week([LUNCH, NIGHT], { 4: [NIGHT] })), {
			hidden: [{ slot: "lunch", days: [4] }],
			shown: [],
		});
	});
	it("深夜まで延ばすと、深夜の検索に現れる。同じ時間帯の中の変更は影響に数えない", () => {
		const later = { openMinute: 18 * 60, closeMinute: 26 * 60 };
		const until22 = { openMinute: 17 * 60, closeMinute: 22 * 60 };
		assert.deepEqual(searchChanges(week([until22]), week([later])), {
			hidden: [],
			shown: [{ slot: "late_night", days: [1, 2, 3, 4, 5, 6, 0] }],
		});
	});
	it("営業時間が未登録の店舗は検索から除外されないため、比べない", () => {
		assert.deepEqual(searchChanges(week([]), week([NIGHT])), { hidden: [], shown: [] });
		assert.deepEqual(searchChanges(week([NIGHT]), week([])), { hidden: [], shown: [] });
	});
});

describe("営業時間外になる予約", () => {
	// 2027-01-07 は木曜、2027-01-11 は祝日（成人の日）の月曜
	const before = { week: week([LUNCH, NIGHT]), holidayRule: "as_weekday" } as const;
	const lunch = (serviceDate: string) => ({ serviceDate, startMinute: 12 * 60 });
	it("休みにした曜日の予約だけを数える", () => {
		const after = { ...before, week: week([LUNCH, NIGHT], { 4: [NIGHT] }) };
		assert.equal(becomesOutside(lunch("2027-01-07"), before, after, []), true);
		assert.equal(becomesOutside(lunch("2027-01-08"), before, after, []), false);
		assert.equal(becomesOutside({ serviceDate: "2027-01-07", startMinute: 19 * 60 }, before, after, []), false);
	});
	it("祝日を休業にすると、祝日の予約を数える", () => {
		const after = { ...before, holidayRule: "closed" } as const;
		assert.equal(becomesOutside(lunch("2027-01-11"), before, after, []), true);
		assert.equal(becomesOutside(lunch("2027-01-12"), before, after, []), false);
	});
	it("もともと時間外の予約と、特別営業日の予約は数えない", () => {
		const after = { ...before, week: week([NIGHT]) };
		assert.equal(becomesOutside({ serviceDate: "2027-01-07", startMinute: 15 * 60 }, before, after, []), false);
		const special = { kind: "special_hours", startMinute: 11 * 60, endMinute: 15 * 60, seatTypeId: null } as const;
		assert.equal(becomesOutside(lunch("2027-01-07"), before, after, [special]), false);
	});
});
