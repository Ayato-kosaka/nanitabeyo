import type { FloorTable, StoreFloor, StoreHours, StoreReception } from "@shared/contracts/stores";
import { searchChanges, type SlotDays } from "@shared/domain/hoursImpact";
import { DAY_NAMES } from "../hours/messages";
import type { impactMessages, slotMessages } from "./messages";

type Params = Readonly<Record<string, string | number>>;
/** 保存すると起きること 1 つ。文言の鍵と、差し込む値 */
export type Impact = { key: keyof typeof impactMessages.ja; params?: Params };
type SlotName = (slot: keyof typeof slotMessages.ja) => string;

const dayText = (days: readonly number[]) =>
	days.length === 7 ? "すべての曜日" : `${days.map((day) => DAY_NAMES[day]).join("・")}曜`;
const slotText = (rows: readonly SlotDays[], nameOf: SlotName) =>
	rows.map(({ slot, days }) => `${dayText(days)}の${nameOf(slot)}`).join("、");
const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function hoursImpacts(before: StoreHours, after: StoreHours, nameOf: SlotName): Impact[] {
	const impacts: Impact[] = [];
	const { hidden, shown } = searchChanges(before.week, after.week);
	// 公開していない店舗は、検索に表示されていない
	if (before.isPublic && hidden.length > 0) impacts.push({ key: "hidden", params: { when: slotText(hidden, nameOf) } });
	if (before.isPublic && shown.length > 0) impacts.push({ key: "shown", params: { when: slotText(shown, nameOf) } });
	if (before.holidayRule !== after.holidayRule) impacts.push({ key: `holiday_${after.holidayRule}` });
	if (!isSame(before.week, after.week))
		impacts.push({ key: after.isReceptionSame ? "receptionMoves" : "receptionStays" });
	return impacts;
}

const stayOf = ({ minParty, maxParty, durationMinutes }: StoreReception["durations"][number]) => [
	minParty,
	maxParty,
	durationMinutes,
];
const shortStaysOf = ({ durations }: StoreReception) =>
	durations
		.filter((row) => row.shortMinutes !== null)
		.map(({ minParty, maxParty, shortMinutes }) => [minParty, maxParty, shortMinutes]);

export function receptionImpacts(before: StoreReception, after: StoreReception): Impact[] {
	const impacts: Impact[] = [];
	const add = (isChanged: boolean, key: Impact["key"], params?: Params) => isChanged && impacts.push({ key, params });
	add(before.webEnabled && !after.webEnabled, "webOff");
	add(!before.webEnabled && after.webEnabled, "webOn");
	add(before.webConfirmMode !== after.webConfirmMode, after.webConfirmMode === "request" ? "toRequest" : "toInstant");
	add(after.webMaxParty < before.webMaxParty, "fewerPeople", { n: after.webMaxParty + 1 });
	add(after.webMinParty > before.webMinParty, "noSmallParty", { n: after.webMinParty - 1 });
	add(after.webMaxDaysAhead < before.webMaxDaysAhead, "shorterWindow", { n: after.webMaxDaysAhead });
	add(before.webChangeDeadlineMinutes !== after.webChangeDeadlineMinutes, "changeDeadline");
	add(
		before.defaultDurationMinutes !== after.defaultDurationMinutes ||
			before.turnoverMinutes !== after.turnoverMinutes ||
			!isSame(before.durations.map(stayOf), after.durations.map(stayOf)),
		"stay",
	);
	const shortAfter = shortStaysOf(after);
	add(!isSame(shortStaysOf(before), shortAfter), shortAfter.length > 0 ? "shortStayOn" : "shortStayOff");
	add(after.freezeMinutesBeforeOpen > before.freezeMinutesBeforeOpen, "freezeEarlier");
	add(after.freezeMinutesBeforeOpen < before.freezeMinutesBeforeOpen, "freezeLater");
	add(before.waitlistEnabled && !after.waitlistEnabled, "waitlistOff");
	return impacts;
}

const activeTables = (floor: StoreFloor) => floor.tables.filter((table) => table.isActive);
/** ネット予約でお客様が選べる席の数 */
const webSeats = (floor: StoreFloor) => {
	const visible = new Set(floor.seatTypes.filter((type) => type.isWebVisible).map((type) => type.id));
	return activeTables(floor)
		.filter((table) => table.isWebSellable && visible.has(table.seatTypeId))
		.reduce((sum, table) => sum + table.maxParty, 0);
};
/** 1 組で案内できる最大の人数。卓 1 つか、連結する組み合わせ */
const largestParty = (floor: StoreFloor) => {
	const active = new Set(activeTables(floor).map((table) => table.id));
	const groups = floor.groups.filter((group) => group.tableIds.every((id) => active.has(id)));
	return Math.max(0, ...activeTables(floor).map((table) => table.maxParty), ...groups.map((group) => group.maxParty));
};
const seating = ({ minParty, maxParty, seatTypeId }: FloorTable) => [minParty, maxParty, seatTypeId];

export function floorImpacts(before: StoreFloor, after: StoreFloor): Impact[] {
	const impacts: Impact[] = [];
	const [seatsBefore, seatsAfter] = [webSeats(before), webSeats(after)];
	if (seatsBefore !== seatsAfter) impacts.push({ key: "webSeats", params: { before: seatsBefore, after: seatsAfter } });
	const [partyBefore, partyAfter] = [largestParty(before), largestParty(after)];
	if (partyBefore !== partyAfter)
		impacts.push({ key: "largestParty", params: { before: partyBefore, after: partyAfter } });
	const webTypes = (floor: StoreFloor) =>
		new Set(floor.seatTypes.flatMap((type) => (type.isWebVisible ? type.id : [])));
	const stays = webTypes(after);
	const hiddenTypes = before.seatTypes.filter((type) => type.isWebVisible && !stays.has(type.id));
	if (hiddenTypes.length > 0)
		impacts.push({ key: "typeHidden", params: { names: hiddenTypes.map((type) => type.name).join("・") } });
	const saved = new Map(before.tables.map((table) => [table.id, table]));
	const reserved = activeTables(after).filter((table) => {
		const old = saved.get(table.id);
		return old && (before.upcoming[table.id] ?? 0) > 0 && !isSame(seating(old), seating(table));
	});
	if (reserved.length > 0)
		impacts.push({ key: "reservedTables", params: { names: reserved.map((table) => table.name).join("・") } });
	return impacts;
}
