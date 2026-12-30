import type { StoreFloor, StoreHours, StoreReception } from "@shared/contracts/stores";
import { describe, expect, it } from "vitest";
import { slotMessages } from "./messages";
import { floorImpacts, hoursImpacts, receptionImpacts } from "./rules";

const nameOf = (slot: keyof typeof slotMessages.ja) => slotMessages.ja[slot];
const LUNCH = { openMinute: 690, closeMinute: 840 };
const NIGHT = { openMinute: 1020, closeMinute: 1380 };
const hours = (patch: Partial<StoreHours> = {}) =>
	({
		week: Array.from({ length: 7 }, () => [LUNCH, NIGHT]),
		holidayRule: "as_weekday",
		isReceptionSame: true,
		isPublic: true,
		...patch,
	}) as StoreHours;

describe("営業時間の変更による影響", () => {
	it("検索に表示されなくなる曜日と時間帯を示す", () => {
		const week = Array.from({ length: 7 }, (_, day) => (day === 4 ? [NIGHT] : [LUNCH, NIGHT]));
		expect(hoursImpacts(hours(), hours({ week }), nameOf)).toEqual([
			{ key: "hidden", params: { when: "木曜の昼（10:00〜15:00）" } },
			{ key: "receptionMoves" },
		]);
		// 公開していない店舗は検索に表示されていないため、検索の影響は書かない
		expect(hoursImpacts(hours({ isPublic: false }), hours({ week }), nameOf)).toEqual([{ key: "receptionMoves" }]);
	});
	it("変更がなければ何も示さない", () => expect(hoursImpacts(hours(), hours(), nameOf)).toEqual([]));
});

describe("ネット予約の条件の変更による影響", () => {
	const rules = {
		webEnabled: true,
		webConfirmMode: "instant",
		webMinParty: 1,
		webMaxParty: 8,
		webMaxDaysAhead: 60,
		durations: [],
	} as unknown as StoreReception;
	it("お客様ができなくなることを示し、増える分は空席の表示に任せる", () => {
		expect(receptionImpacts(rules, { ...rules, webMaxParty: 6, webConfirmMode: "request" })).toEqual([
			{ key: "toRequest" },
			{ key: "fewerPeople", params: { n: 7 } },
		]);
		expect(receptionImpacts(rules, { ...rules, webMaxParty: 10, webMaxDaysAhead: 90 })).toEqual([]);
		expect(receptionImpacts(rules, { ...rules, webEnabled: false })).toEqual([{ key: "webOff", params: undefined }]);
	});
});

describe("席割りに関わる設定の変更による影響", () => {
	const row = (shortMinutes: number | null, durationMinutes = 120) => ({
		minParty: 1,
		maxParty: 4,
		durationMinutes,
		shortMinutes,
	});
	const rules = { durations: [row(null)], freezeMinutesBeforeOpen: 120 } as unknown as StoreReception;
	it("短い滞在時間の案内の開始と終了を示し、滞在時間の変更とは区別する", () => {
		const isShort = { ...rules, durations: [row(90)] };
		expect(receptionImpacts(rules, isShort)).toEqual([{ key: "shortStayOn" }]);
		expect(receptionImpacts(isShort, rules)).toEqual([{ key: "shortStayOff" }]);
		expect(receptionImpacts(isShort, { ...rules, durations: [row(60)] })).toEqual([{ key: "shortStayOn" }]);
		expect(receptionImpacts(rules, { ...rules, durations: [row(null, 90)] })).toEqual([{ key: "stay" }]);
	});
	it("席割りの確定を早めた場合と遅くした場合の影響を分けて示す", () => {
		expect(receptionImpacts(rules, { ...rules, freezeMinutesBeforeOpen: 240 })).toEqual([{ key: "freezeEarlier" }]);
		expect(receptionImpacts(rules, { ...rules, freezeMinutesBeforeOpen: 0 })).toEqual([{ key: "freezeLater" }]);
	});
});

describe("卓の変更による影響", () => {
	const table = (id: string, patch: object = {}) => ({
		id,
		name: id,
		seatTypeId: "table",
		minParty: 1,
		maxParty: 4,
		isActive: true,
		isWebSellable: true,
		...patch,
	});
	const floor = (tables: object[], patch: object = {}) =>
		({
			tables,
			groups: [],
			seatTypes: [{ id: "table", name: "テーブル", isWebVisible: true }],
			upcoming: { A: 2 },
			...patch,
		}) as unknown as StoreFloor;
	it("ネット予約の席・最大の人数・予約のある卓の条件の変更を示す", () => {
		expect(floorImpacts(floor([table("A"), table("B")]), floor([table("A", { maxParty: 2 }), table("B")]))).toEqual([
			{ key: "webSeats", params: { before: 8, after: 6 } },
			{ key: "reservedTables", params: { names: "A" } },
		]);
	});
	it("位置だけの変更は影響に数えない。使わなくした卓を含む連結は案内できない", () => {
		expect(floorImpacts(floor([table("A")]), floor([table("A", { posX: 50 })]))).toEqual([]);
		const groups = [{ id: "g", tableIds: ["A", "B"], minParty: 5, maxParty: 8 }];
		expect(
			floorImpacts(
				floor([table("A"), table("B")], { groups }),
				floor([table("A"), table("B", { isActive: false })], { groups }),
			),
		).toContainEqual({ key: "largestParty", params: { before: 8, after: 4 } });
	});
});
