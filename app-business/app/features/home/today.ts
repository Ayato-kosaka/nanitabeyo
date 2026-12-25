import { calendarDayOf, fewestFreeOf, isBooked } from "@shared/domain/ledger/calendar";
import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { toInstant, toServiceTime } from "@shared/domain/serviceDate";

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
	/** 組数のうち、予約なしで来店した組 */
	walkIns: number;
};
export function summaryOf(state: LedgerState): DaySummary {
	const rows = booked(state);
	return {
		groups: rows.length,
		people: peopleIn(rows),
		arrived: rows.filter(isArrived).length,
		unassigned: rows.filter((row) => row.isUnassigned && isToCome(row)).length,
		walkIns: rows.filter((row) => row.source === "walk_in").length,
	};
}

/** 営業する時間帯が 1 つも無い日（定期の休業日・臨時の休業日） */
export const isClosedDay = (state: LedgerState): boolean => calendarDayOf(state).periods.length === 0;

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

export type HourLoad = {
	hour: number;
	/** この 1 時間に来店する組数と人数 */
	groups: number;
	people: number;
	/** この 1 時間のうち、店内にいる人数が最も多い時刻の人数（滞在中の予約を含む） */
	inHouse: number;
	/** この 1 時間のうち、空いている卓が最も少ない時刻の卓の数 */
	freeTables: number;
	/** この 1 時間が終わる時刻 */
	endMs: number;
};
export type HourUnit = "inHouse" | "people" | "groups";
export type DayHours = {
	/** 最初の来店から最後の退店まで。予約の無い時間も 0 で入れる */
	hours: HourLoad[];
	/** 最初の時刻に来店する予約の合計 */
	first: { startMs: number; groups: number; people: number };
	/** 最後の予約が終わる時刻 */
	endMs: number;
	/** 使用できる卓の定員の合計 */
	seats: number;
};
/** 1 時間ごとの在席人数と来店人数（席の案内・仕込み・人員の配置に使う）。予約が無い日は null */
export function hoursOf(state: LedgerState): DayHours | null {
	const { serviceDate, timeZone, settings } = state;
	const hourOf = (ms: number) => Math.floor(toServiceTime(new Date(ms), timeZone, settings.dayEndHour).minute / 60);
	const startOf = (hour: number) => toInstant(serviceDate, hour * 60, timeZone).getTime();
	const rows = booked(state).sort((a, b) => a.startMs - b.startMs);
	const [first] = rows;
	if (!first) return null;
	const fewestFree = fewestFreeOf(state);
	const endMs = Math.max(...rows.map((row) => row.endMs));
	const from = hourOf(first.startMs);
	const count = Math.ceil((endMs - startOf(from)) / 3_600_000);
	const hours = Array.from({ length: Math.max(1, count) }, (_, index): HourLoad => {
		const [startMs, nextMs] = [startOf(from + index), startOf(from + index + 1)];
		const own = rows.filter((row) => row.startMs >= startMs && row.startMs < nextMs);
		const at = (ms: number) => peopleIn(rows.filter((row) => row.startMs <= ms && ms < row.endMs));
		return {
			hour: from + index,
			groups: own.length,
			people: peopleIn(own),
			inHouse: Math.max(...[startMs, ...own.map((row) => row.startMs)].map(at)),
			freeTables: fewestFree(startMs, nextMs),
			endMs: nextMs,
		};
	});
	const opening = rows.filter((row) => row.startMs === first.startMs);
	return {
		hours,
		first: { startMs: first.startMs, groups: opening.length, people: peopleIn(opening) },
		endMs,
		seats: Object.values(state.tables)
			.filter((table) => table.isActive)
			.reduce((sum, table) => sum + table.maxParty, 0),
	};
}
/** 最も多い 1 時間。同じ値が続くときは、早いほう */
export const peakOf = (hours: readonly HourLoad[], unit: HourUnit): HourLoad =>
	hours.reduce((best, hour) => (hour[unit] > best[unit] ? hour : best));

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
