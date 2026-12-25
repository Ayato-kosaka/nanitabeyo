import type { Slot } from "@shared/domain/availability";
import { calendarDayOf, fewestFreeOf, headcountOf, isBooked, isWalkIn } from "@shared/domain/ledger/calendar";
import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { toInstant, toServiceTime } from "@shared/domain/serviceDate";

/** ホームに出す «その日» の数。端末にある台帳だけから計算する（オフラインでも同じ値になる） */
const LARGE_PARTY = 8;
const isToCome = (row: Reservation) => row.status === "confirmed" || row.status === "requested";
const isInHouse = (row: Reservation) => row.status === "seated" || row.status === "paid";
const isArrived = (row: Reservation) => isInHouse(row) || row.status === "left";
const booked = (state: LedgerState) => reservationsOfDay(state).filter((row) => isBooked(row.status));
const peopleIn = (rows: readonly Reservation[]) => headcountOf(rows).covers;

export type DaySummary = {
	/** 予約の組数と人数。今後 7 日間の予約と同じく、ウォークインを含めない */
	groups: number;
	people: number;
	/** 予約のうち、来店済みの組数。退店した組も含む */
	arrived: number;
	unassigned: number;
	walkIns: { groups: number; people: number };
};
export function summaryOf(state: LedgerState): DaySummary {
	const rows = booked(state);
	const reserved = rows.filter((row) => !isWalkIn(row));
	const walkIns = rows.filter(isWalkIn);
	return {
		groups: reserved.length,
		people: peopleIn(reserved),
		arrived: reserved.filter(isArrived).length,
		unassigned: reserved.filter((row) => row.isUnassigned && isToCome(row)).length,
		walkIns: { groups: walkIns.length, people: peopleIn(walkIns) },
	};
}

/** 営業する時間帯が 1 つも無い日（定期の休業日・臨時の休業日） */
export const isClosedDay = (state: LedgerState): boolean => calendarDayOf(state).periods.length === 0;

/** 来店の登録がある。まだ着席していない組も含む */
export const hasCome = (row: Reservation) => isArrived(row) || row.arrivedMs !== null;

/** 先に把握しておく必要があるお客様。来店前の組を時刻順に並べ、来店済みの組を後に置く。退店した組は出さない */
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
		.sort((a, b) => Number(hasCome(a)) - Number(hasCome(b)) || a.startMs - b.startMs);
}
export const isLargeParty = (row: Reservation) => row.partySize >= LARGE_PARTY;

/** 来店前の予約。時刻順。予定の時刻を過ぎた組も含む */
export const upcomingOf = (state: LedgerState): Reservation[] =>
	reservationsOfDay(state)
		.filter(isToCome)
		.sort((a, b) => a.startMs - b.startMs);

/** その日に来店した組と、来店の登録が無い予約のすべて。時刻順。過ぎた日の記録を見るときに使う */
export const visitsOf = (state: LedgerState): Reservation[] => booked(state).sort((a, b) => a.startMs - b.startMs);

export type HourLoad = {
	hour: number;
	/** この 1 時間に来店する組数と人数 */
	groups: number;
	people: number;
	/** この 1 時間のうち、店内にいる人数が最も多い時刻の人数（滞在中の予約を含む） */
	inHouse: number;
	/** この 1 時間のうち、空きが最も少ない時刻の、だれも使用していない卓の数と、使用中の相席の卓に残っている席の数 */
	freeTables: number;
	freeSeats: number;
	/** この 1 時間が終わる時刻 */
	endMs: number;
};
export type HourUnit = "inHouse" | "people" | "groups";
export type DayHours = {
	/** 最初の来店から最後の退店まで。予約の無い時間も 0 で入れる */
	hours: HourLoad[];
	/** 最初の時刻に来店する予約の合計 */
	first: { startMs: number; groups: number; people: number };
	/** 最後に退店する予定の時刻と、その時刻に退店する組の合計 */
	last: { endMs: number; groups: number; people: number };
	/** 使用できる卓の定員の合計 */
	seats: number;
};
/**
 * 1 時間ごとの在席人数と来店人数（席の案内・仕込み・人員の配置に使う）。予約が無い日は null。
 * いまの時刻を含む 1 時間の空きは、いまから後だけを数える（過ぎた時刻の空きは案内に使えない）。
 */
export function hoursOf(state: LedgerState, nowMs = -Infinity): DayHours | null {
	const { serviceDate, timeZone, settings } = state;
	const hourOf = (ms: number) => Math.floor(toServiceTime(new Date(ms), timeZone, settings.dayEndHour).minute / 60);
	const startOf = (hour: number) => toInstant(serviceDate, hour * 60, timeZone).getTime();
	const rows = booked(state).sort((a, b) => a.startMs - b.startMs);
	const [first] = rows;
	if (!first) return null;
	const fewestFree = fewestFreeOf(state, nowMs);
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
			...fewestFree(Math.min(Math.max(startMs, nowMs), nextMs - 1), nextMs),
			endMs: nextMs,
		};
	});
	const opening = rows.filter((row) => row.startMs === first.startMs);
	const closing = rows.filter((row) => row.endMs === endMs);
	return {
		hours,
		first: { startMs: first.startMs, groups: opening.length, people: peopleIn(opening) },
		last: { endMs, groups: closing.length, people: peopleIn(closing) },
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
/** 営業時間帯（ランチ・ディナーなど）ごとの予約。ウォークインは含めない */
export function periodsOf(state: LedgerState): PeriodLoad[] {
	const rows = booked(state).filter((row) => !isWalkIn(row));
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

/** コースごとの数。toCome は、まだ来店していない組の分 */
export type CourseCount = { name: string; count: number; toCome: number };
export function coursesOf(state: LedgerState): CourseCount[] {
	const courses = new Map<string, CourseCount>();
	for (const row of booked(state)) {
		for (const { name, quantity } of state.courseLines[row.id] ?? []) {
			const { count, toCome } = courses.get(name) ?? { count: 0, toCome: 0 };
			courses.set(name, { name, count: count + quantity, toCome: toCome + (isToCome(row) ? quantity : 0) });
		}
	}
	return [...courses.values()].sort((a, b) => b.count - a.count);
}

/** これから予約を受けられる時刻。from は、その時刻から最後まで続けて受けられること */
export type OpenTimes =
	| { kind: "all" }
	| { kind: "none" }
	| { kind: "from"; startMs: number }
	/** 受けられる時刻が途切れるとき。最初と最後の時刻の組 */
	| { kind: "ranges"; ranges: { startMs: number; endMs: number }[] };
/** 予約の登録と同じ判定の結果（slotsOf）を、受けられる時刻の範囲にまとめる。受付の時刻が残っていなければ null */
export function openTimesOf(slots: readonly Slot[], nowMs: number): OpenTimes | null {
	const ahead = slots.filter((slot) => slot.startMs > nowMs);
	if (ahead.length === 0) return null;
	const ranges: { startMs: number; endMs: number }[] = [];
	for (const [index, slot] of ahead.entries()) {
		if (!slot.isAvailable) continue;
		if (index > 0 && ahead[index - 1]!.isAvailable) ranges.at(-1)!.endMs = slot.startMs;
		else ranges.push({ startMs: slot.startMs, endMs: slot.startMs });
	}
	if (ranges.length === 0) return { kind: "none" };
	const [first] = ranges;
	if (ranges.length > 1 || first!.endMs !== ahead.at(-1)!.startMs) return { kind: "ranges", ranges };
	return first!.startMs === ahead[0]!.startMs ? { kind: "all" } : { kind: "from", startMs: first!.startMs };
}
