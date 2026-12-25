import { isBooked } from "@shared/domain/ledger/calendar";
import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";

/** ホームに出す «その日» の数。端末にある台帳だけから計算する（オフラインでも同じ値になる） */
const LARGE_PARTY = 8;
const isToCome = (row: Reservation) => row.status === "confirmed" || row.status === "requested";
const isInHouse = (row: Reservation) => row.status === "seated" || row.status === "paid";
const isArrived = (row: Reservation) => isInHouse(row) || row.status === "left";
const booked = (state: LedgerState) => reservationsOfDay(state).filter((row) => isBooked(row.status));
const peopleIn = (rows: readonly Reservation[]) => rows.reduce((sum, row) => sum + row.partySize, 0);

export type DaySummary = {
	groups: number;
	people: number;
	/** 来店済みの組数。退店した組も含む */
	arrived: number;
	unassigned: number;
};
export function summaryOf(state: LedgerState): DaySummary {
	const rows = booked(state);
	return {
		groups: rows.length,
		people: peopleIn(rows),
		arrived: rows.filter(isArrived).length,
		unassigned: rows.filter((row) => row.isUnassigned && isToCome(row)).length,
	};
}

/** 先に把握しておく必要があるお客様。退店した組は出さない */
export function careOf(state: LedgerState): Reservation[] {
	return reservationsOfDay(state)
		.filter((row) => isToCome(row) || row.status === "seated")
		.filter(
			(row) =>
				row.allergies.length > 0 ||
				row.occasion !== null ||
				row.partySize >= LARGE_PARTY ||
				row.isPrivateHire ||
				Boolean(row.staffNote),
		)
		.sort((a, b) => a.startMs - b.startMs);
}
export const isLargeParty = (row: Reservation) => row.partySize >= LARGE_PARTY;

/** 来店前の予約。時刻順。予定の時刻を過ぎた組も含む */
export const upcomingOf = (state: LedgerState): Reservation[] =>
	reservationsOfDay(state)
		.filter(isToCome)
		.sort((a, b) => a.startMs - b.startMs);

/** その日に受け付けた予約のすべて。時刻順。過ぎた日の記録を見るときに使う */
export const visitsOf = (state: LedgerState): Reservation[] => booked(state).sort((a, b) => a.startMs - b.startMs);

export type HourLoad = { hour: number; groups: number; people: number };
export type DayHours = {
	/** 最初の来店から最後の来店まで。予約の無い時間も 0 で入れる */
	hours: HourLoad[];
	/** 来店する人数がいちばん多い 1 時間 */
	peak: HourLoad;
	first: Reservation;
	/** 最後の予約が終わる時刻 */
	endMs: number;
};
/** 1 時間ごとに来店する組数と人数（仕込みと人員の配置に使う）。予約が無い日は null */
export function hoursOf(state: LedgerState, hourOf: (ms: number) => number): DayHours | null {
	const rows = booked(state).sort((a, b) => a.startMs - b.startMs);
	const [first] = rows;
	if (!first) return null;
	const from = hourOf(first.startMs);
	const hours = Array.from({ length: hourOf(rows.at(-1)!.startMs) - from + 1 }, (_, index): HourLoad => {
		const own = rows.filter((row) => hourOf(row.startMs) === from + index);
		return { hour: from + index, groups: own.length, people: peopleIn(own) };
	});
	return {
		hours,
		peak: hours.reduce((best, hour) => (hour.people > best.people ? hour : best)),
		first,
		endMs: Math.max(...rows.map((row) => row.endMs)),
	};
}

export type PeriodLoad = {
	id: string;
	name: string;
	groups: number;
	people: number;
	inHouse: number;
	toCome: number;
};
/** 営業時間帯（ランチ・ディナーなど）ごとの予約 */
export function periodsOf(state: LedgerState): PeriodLoad[] {
	const rows = booked(state);
	return state.periods
		.map(({ id, name }) => {
			const own = rows.filter((row) => row.servicePeriodId === id);
			return {
				id,
				name,
				groups: own.length,
				people: peopleIn(own),
				inHouse: own.filter(isInHouse).length,
				toCome: own.filter(isToCome).length,
			};
		})
		.filter((period) => period.groups > 0);
}

export function coursesOf(state: LedgerState): { name: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const row of booked(state)) {
		for (const line of state.courseLines[row.id] ?? []) {
			counts.set(line.name, (counts.get(line.name) ?? 0) + line.quantity);
		}
	}
	return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}
