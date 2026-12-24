/** 受付時間の案内。電話で聞いて 1 度で分かる長さにする */
import test from "node:test";
import assert from "node:assert/strict";
import { SAMPLE_STORE } from "../sampleStore";
import { hoursWords } from "../say.ja";

const [PERIOD] = SAMPLE_STORE.periods;
const opening = (...days: number[][]) =>
	hoursWords({
		...SAMPLE_STORE,
		periods: days.map((daysOfWeek, index) => ({
			...PERIOD!,
			id: `p${index}`,
			isWebOpen: true,
			daysOfWeek,
			startMinute: (17 + index) * 60,
			endMinute: 22 * 60,
			lastEntryMinute: 21 * 60,
		})),
	});

test("毎日同じ時間なら、曜日を並べない", () => {
	const { text, speech } = opening([0, 1, 2, 3, 4, 5, 6]);
	assert.match(text, /^受付は、毎日、夕方の5時から/);
	assert.doesNotMatch(text + speech, /曜日|ようび/);
});

test("3 日以上続く曜日は «から» でまとめ、時間の違う日と定休日は分けて言う", () => {
	const { text } = opening([2, 3, 4, 5], [6, 0]);
	assert.match(text, /^受付は、火曜日から金曜日は夕方の5時から.+。土曜日、日曜日は夜の6時から/);
	assert.match(text, /定休日は月曜日です。$/);
});

test("続いていない曜日は、つなげない", () => {
	assert.match(opening([1, 3, 5]).text, /^受付は、月曜日、水曜日、金曜日は/);
	assert.match(opening([5, 6, 0, 1]).text, /^受付は、月曜日、金曜日から日曜日は/);
});
