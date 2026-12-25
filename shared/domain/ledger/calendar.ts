/**
 * #2194 カレンダーの 1 日ぶん。何日も並べて見るので、台帳を 1 日ずつ開かずに数えられる形にしてある。
 *
 * 【設計】«空き» は «いちばん混む時刻に、まるごと空いている卓の数» で出す。1 日の平均の埋まり具合にすると、
 * 19:00 が満席の日も «半分空いている» に見え、電話で «空いています» と答えてしまう。
 * 一部だけ使用中の相席の卓は、フロアと同じく空いている卓に数えず、残りの席の数を別に出す。
 *
 * 【設計】組数と人数は、予約とウォークインを分けて数える。合計だけを «予約» と表示すると、
 * 予約だけを数える集計（今後 7 日間・分析）と、同じ日の数が合わなくなる。
 */
import { periodsFor, type CalendarOverride, type HolidayRule, type ServicePeriod } from "../availability";
import { isOccupying, type ReservationStatus } from "../reservationStatus";
import { toInstant } from "../serviceDate";
import type { LedgerState, Reservation } from "./types";

const MINUTE = 60_000;

/** 相席の残りの席も無い */
export const isFull = ({ freeTables, freeSeats }: FreeSpace) => freeTables === 0 && freeSeats === 0;

/** 組数と人数 */
export type Headcount = { groups: number; covers: number };
/** ある時刻の空き */
export type FreeSpace = {
	/** だれも使用していない卓の数 */
	freeTables: number;
	/** 一部だけ使用中の相席の卓に残っている席の数 */
	freeSeats: number;
};
export type CalendarPeriod = Headcount &
	/** いちばん混む時刻の空き */
	FreeSpace & { id: string; name: string };
/** groups と covers は予約の数。ウォークインは walkIns に分ける */
export type CalendarDay = Headcount & {
	date: string;
	walkIns: Headcount;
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
	reservations: readonly {
		status: ReservationStatus;
		startMs: number;
		partySize: number;
		isUnassigned: boolean;
		isWalkIn: boolean;
	}[];
	/** 卓を使っている時間。前の日から残っている組・使えない時間（partySize は null）も入れる */
	occupied: readonly { tableId: string; startMs: number; endMs: number; partySize: number | null }[];
};

/** «入っている予約» に数えるか。客が入力している途中の仮押さえは、席は塞ぐが予約ではない */
export const isBooked = (status: ReservationStatus) => status !== "hold" && (isOccupying(status) || status === "left");

/** 予約なしで来店した組か */
export const isWalkIn = (row: Pick<Reservation, "source">) => row.source === "walk_in";

export const headcountOf = (rows: readonly { partySize: number }[]): Headcount => ({
	groups: rows.length,
	covers: rows.reduce((sum, row) => sum + row.partySize, 0),
});

/** ある時刻の空きを数える */
function freeCounter({ tables, ...source }: Pick<CalendarSource, "tables" | "occupied">) {
	const known = new Map(tables.map((table) => [table.id, table]));
	const occupied = source.occupied.filter((use) => known.has(use.tableId));
	const freeAt = (ms: number): FreeSpace => {
		const used = new Map<string, number>();
		for (const use of occupied) {
			if (use.startMs > ms || ms >= use.endMs) continue;
			const table = known.get(use.tableId)!;
			const covers = table.isShared ? (use.partySize ?? table.maxParty) : table.maxParty;
			used.set(table.id, (used.get(table.id) ?? 0) + covers);
		}
		return {
			freeTables: tables.filter((table) => !used.has(table.id)).length,
			freeSeats: tables.reduce(
				(sum, table) => sum + (used.has(table.id) ? Math.max(0, table.maxParty - used.get(table.id)!) : 0),
				0,
			),
		};
	};
	/** その時間内で最も空きの少ない時刻の数。空きが減るのは、卓を使い始める時刻だけ */
	const fewestFree = (startMs: number, endMs: number): FreeSpace => {
		const starts = occupied.map((use) => use.startMs).filter((ms) => ms > startMs && ms < endMs);
		return [...new Set([startMs, ...starts])]
			.map(freeAt)
			.reduce((least, one) =>
				one.freeTables < least.freeTables || (one.freeTables === least.freeTables && one.freeSeats < least.freeSeats)
					? one
					: least,
			);
	};
	return { fewestFree };
}

export function calendarDay(source: CalendarSource): CalendarDay {
	const { serviceDate, timeZone, tables } = source;
	const visits = source.reservations.filter((r) => isBooked(r.status));
	const rows = visits.filter((r) => !r.isWalkIn);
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
			...headcountOf(own),
			...fewestFree(startMs, endMs),
		};
	});
	return {
		date: serviceDate,
		...headcountOf(rows),
		walkIns: headcountOf(visits.filter((r) => r.isWalkIn)),
		unassigned: rows.filter((r) => r.isUnassigned && isOccupying(r.status)).length,
		tables: tables.length,
		periods,
	};
}

const activeTables = (state: LedgerState) => Object.values(state.tables).filter((table) => table.isActive);
/** 開いている 1 日の、卓を使っている時間。時刻を渡すと、退店予定を過ぎて着席中の組も、その時刻までは使用中とする */
const occupiedOf = (state: LedgerState, nowMs = -Infinity): CalendarSource["occupied"] => [
	...Object.values(state.reservations)
		.filter((r) => isOccupying(r.status))
		.flatMap((r) => {
			const until = r.status === "seated" || r.status === "paid" ? nowMs + 1 : -Infinity;
			return (state.seats[r.id] ?? []).map((seat) => ({
				...seat,
				endMs: Math.max(seat.endMs, until),
				partySize: r.partySize,
			}));
		}),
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
		reservations: Object.values(state.reservations)
			.filter((r) => r.serviceDate === state.serviceDate)
			.map((r) => ({ ...r, isWalkIn: isWalkIn(r) })),
		occupied: occupiedOf(state),
	});

/** 開いている 1 日の、時間帯ごとの最も少ない空き */
export const fewestFreeOf = (state: LedgerState, nowMs?: number) =>
	freeCounter({ tables: activeTables(state), occupied: occupiedOf(state, nowMs) }).fewestFree;
