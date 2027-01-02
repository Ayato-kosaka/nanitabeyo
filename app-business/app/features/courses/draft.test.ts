import type { StoreCourse } from "@shared/contracts/courses";
import { describe, expect, it } from "vitest";
import { format, type Translate } from "../../lib/i18n";
import { courseChange, courseDraftOf, deadlineOf, draftProblems, emptyCourse, withDeadline } from "./draft";
import { courseMessages } from "./messages";
import { courseFacts, deadlineText, paymentText, priceText } from "./text";

const course: StoreCourse = {
	...emptyCourse,
	id: "c1",
	name: "おまかせ",
	description: null,
	priceAmount: 5500,
	priceCurrency: "JPY",
	durationMinutes: 120,
	isActive: true,
	sortOrder: 0,
	lockNo: 3,
	upcomingCount: 0,
	dishNames: [],
	payment: null,
};
const t: Translate<keyof (typeof courseMessages)["ja"]> = (key, vars) => format(courseMessages, "ja", key, vars);

describe("コースの直し", () => {
	it("変えた項目だけを送る", () => {
		const before = courseDraftOf(course);
		expect(courseChange(before, before)).toEqual({});
		expect(courseChange(before, { ...before, maxParty: 8, description: " 全 8 品 " })).toEqual({
			maxParty: 8,
			description: "全 8 品",
		});
	});
	it("締め切りの決め方を変えると、前の決め方の値を残さない", () => {
		expect(deadlineOf(course)).toBe("days");
		const hours = { ...courseDraftOf(course), ...withDeadline("hours") };
		expect(deadlineOf(hours)).toBe("hours");
		expect(hours).toMatchObject({ cutoffDays: null, cutoffMinute: null });
		expect(deadlineOf({ ...hours, ...withDeadline("none") })).toBe("none");
	});
	it("名前が無い・人数と日付が逆、は保存の前に言う", () => {
		const draft = courseDraftOf(course);
		expect(draftProblems(draft)).toEqual({});
		expect(draftProblems({ ...draft, name: " ", minParty: 5, maxParty: 4 })).toEqual({ name: true, maxParty: true });
		expect(draftProblems({ ...draft, availableFrom: "2026-12-31", availableUntil: "2026-12-01" })).toEqual({
			availableUntil: true,
		});
	});
});

describe("コースの 1 行", () => {
	it("締め切りを、店の人の言い方で書く", () => {
		const at = (cutoffDays: number | null, cutoffMinute: number | null, leadMinutes = 0) =>
			deadlineText({ cutoffDays, cutoffMinute, leadMinutes }, t);
		expect(at(0, 900)).toBe("当日の 15:00 まで");
		expect(at(1, 1260)).toBe("前日の 21:00 まで");
		expect(at(3, null)).toBe("3日前まで");
		expect(at(null, null, 180)).toBe("3時間前まで");
		expect(at(null, null, 45)).toBe("45分前まで");
		expect(at(null, null)).toBe("");
	});
	it("決めていないことは書かない", () => {
		expect(courseFacts({ ...course, cutoffDays: null }, t)).toEqual(["2〜10名", "120分"]);
		expect(priceText({ ...course, priceAmount: null }, t)).toBe("価格は店舗にお問い合わせください");
		expect(paymentText(course, t)).toBe("なし");
	});
});
