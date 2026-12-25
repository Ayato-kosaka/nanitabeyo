/**
 * #2194 カレンダーの 1 日ぶん。何日も並べて見るので、台帳を 1 日ずつ開かずに数えられる形にしてある。
 *
 * 【設計】«空き» は «いちばん混む時刻に、まるごと空いている卓の数» で出す。1 日の平均の埋まり具合にすると、
 * 19:00 が満席の日も «半分空いている» に見え、電話で «空いています» と答えてしまう。
 */
import { periodsFor, type CalendarOverride, type HolidayRule, type ServicePeriod } from "../availability";
import { isOccupying, type ReservationStatus } from "../reservationStatus";
import { toInstant } from "../serviceDate";
import type { LedgerState } from "./types";

const MINUTE = 60_000;

export type CalendarPeriod = {
	id: string;
	name: string;
	groups: number;
	covers: number;
	/** いちばん混む時刻に空いている卓の数 */
	freeTables: number;
};
export type CalendarDay = {
	date: string;
	groups: number;
	covers: number;
	/** 卓が決まっていない予約 */
	unassigned: number;
	/** 使える卓の数 */
	tables: number;
	/** 休みの日は空 */
	periods: readonly CalendarPeriod[];
};

export type CalendarSource = {
	serviceDate: string;
	timeZone: string;
	isHoliday: boolean;
	holidayRule: HolidayRule;
	periods: readonly ServicePeriod[];
	overrides: readonly CalendarOverride[];
	tables: readonly { id: string; maxParty: number; isShared: boolean }[];
	reservations: readonly { status: ReservationStatus; startMs: number; partySize: number; isUnassigned: boolean }[];
	/** 卓を使っている時間。前の日から残っている組・使えない時間（partySize は null）も入れる */
	occupied: readonly { tableId: string; startMs: number; endMs: number; partySize: number | null }[];
};

/** «入っている予約» に数えるか。客が入力している途中の仮押さえは、席は塞ぐが予約ではない */
export const isBooked = (status: ReservationStatus) => status !== "hold" && (isOccupying(status) || status === "left");

/** ある時刻に空いている卓の数を数える */
function freeCounter({ tables, ...source }: Pick<CalendarSource, "tables" | "occupied">) {
	const known = new Map(tables.map((table) => [table.id, table]));
	const occupied = source.occupied.filter((use) => known.has(use.tableId));
	const freeAt = (ms: number) => {
		const used = new Map<string, number>();
		for (const use of occupied) {
			if (use.startMs > ms || ms >= use.endMs) continue;
			const table = known.get(use.tableId)!;
			// 相席の席は、埋まりきるまで空いている
			const covers = table.isShared ? (use.partySize ?? table.maxParty) : table.maxParty;
			used.set(table.id, (used.get(table.id) ?? 0) + covers);
		}
		return tables.filter((table) => (used.get(table.id) ?? 0) < table.maxParty).length;
	};
	/** その時間内で最も少ない数。数が減るのは、卓を使い始める時刻だけ */
	const fewestFree = (startMs: number, endMs: number) => {
		const starts = occupied.map((use) => use.startMs).filter((ms) => ms > startMs && ms < endMs);
		return Math.min(...[...new Set([startMs, ...starts])].map(freeAt));
	};
	return { fewestFree };
}

export function calendarDay(source: CalendarSource): CalendarDay {
	const { serviceDate, timeZone, tables } = source;
	const rows = source.reservations.filter((r) => isBooked(r.status));
	const sum = (list: typeof rows) => ({
		groups: list.length,
		covers: list.reduce((total, r) => total + r.partySize, 0),
	});
	const { fewestFree } = freeCounter(source);
	const periods = periodsFor(source.periods, serviceDate, source.overrides, {
		isHoliday: source.isHoliday,
		rule: source.holidayRule,
	}).map((period, index, all) => {
		const startMs = toInstant(serviceDate, period.startMinute, timeZone).getTime();
		const endMs = startMs + (period.endMinute - period.startMinute) * MINUTE;
		// 営業時間の前から入れた予約も、近いほうの時間帯に数える（合計と合わなくなるため）
		const nextMs = all[index + 1] ? toInstant(serviceDate, all[index + 1]!.startMinute, timeZone).getTime() : Infinity;
		const own = rows.filter((r) => (index === 0 || r.startMs >= startMs) && r.startMs < nextMs);
		return {
			id: period.id,
			name: period.name,
			...sum(own),
			freeTables: fewestFree(startMs, endMs),
		};
	});
	return {
		date: serviceDate,
		...sum(rows),
		unassigned: rows.filter((r) => r.isUnassigned && isOccupying(r.status)).length,
		tables: tables.length,
		periods,
	};
}

const activeTables = (state: LedgerState) => Object.values(state.tables).filter((table) => table.isActive);
/** 開いている 1 日の、卓を使っている時間 */
const occupiedOf = (state: LedgerState): CalendarSource["occupied"] => [
	...Object.values(state.reservations)
		.filter((r) => isOccupying(r.status))
		.flatMap((r) => (state.seats[r.id] ?? []).map((seat) => ({ ...seat, partySize: r.partySize }))),
	...Object.values(state.blocks).flatMap((block) =>
		(block.tableId === null ? activeTables(state).map((table) => table.id) : [block.tableId]).map((tableId) => ({
			tableId,
			startMs: block.startMs,
			endMs: block.endMs,
			partySize: null,
		})),
	),
];

/** 開いている 1 日から同じ形を作る */
export const calendarDayOf = (state: LedgerState): CalendarDay =>
	calendarDay({
		serviceDate: state.serviceDate,
		timeZone: state.timeZone,
		isHoliday: state.isHoliday,
		holidayRule: state.settings.holidayRule,
		periods: state.periods,
		overrides: state.overrides,
		tables: activeTables(state),
		reservations: Object.values(state.reservations).filter((r) => r.serviceDate === state.serviceDate),
		occupied: occupiedOf(state),
	});

/** 開いている 1 日の、時間帯ごとに最も少ない空席の卓の数 */
export const fewestFreeOf = (state: LedgerState) =>
	freeCounter({ tables: activeTables(state), occupied: occupiedOf(state) }).fewestFree;
