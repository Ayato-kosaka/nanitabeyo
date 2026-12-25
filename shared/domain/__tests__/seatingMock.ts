import {
	SeatingPlan,
	type SeatingBooking,
	type SeatingLimits,
	type SeatingTable,
	type SeatingTableGroup,
} from "../seating";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type MockStore = { tables: SeatingTable[]; groups: SeatingTableGroup[] };
/** 2 名卓・4 名卓・カウンター（席数）でできた店舗。4 名卓は 2 卓ずつつなげる */
export function mockStore(twos: number, fours: number, counterSeats = 0): MockStore {
	const table = (id: string, maxParty: number, extra: Partial<SeatingTable> = {}): SeatingTable => ({
		id,
		seatTypeId: "table",
		minParty: 1,
		maxParty,
		priority: 100,
		isShared: false,
		...extra,
	});
	const name = (kind: string, i: number) => `${kind}${String(i + 1).padStart(3, "0")}`;
	return {
		tables: [
			...Array.from({ length: twos }, (_, i) => table(name("A", i), 2)),
			...Array.from({ length: fours }, (_, i) => table(name("B", i), 4)),
			...(counterSeats > 0 ? [table("C", counterSeats, { seatTypeId: "counter", isShared: true, priority: 200 })] : []),
		],
		groups: Array.from({ length: Math.floor(fours / 2) }, (_, i) => ({
			id: name("G", i),
			tableIds: [name("B", i * 2), name("B", i * 2 + 1)],
			minParty: 5,
			maxParty: 8,
			priority: 100,
		})),
	};
}

/** 同じ種からは、いつも同じ数の並びが出る乱数 */
export function randomOf(seed: number): (n: number) => number {
	let state = (seed * 7_919 + 104_729) % 2_147_483_647;
	const next = (n: number) => {
		state = (state * 48_271) % 2_147_483_647;
		return state % n;
	};
	for (let i = 0; i < 5; i++) next(2);
	return next;
}

export type MockRequest = {
	id: string;
	partySize: number;
	startMs: number;
	endMs: number;
	seatTypeId: null;
	/** 申込みの時刻。予約なしの来店は、来店の時刻と同じ */
	askedMs: number;
};
/**
 * 1 日分の申込み（申込みの早い順）。17 時から 21 時半までの、30 分ごとの来店。
 * 人数・時刻・時期の割合は、試験のために決めた切りのよい値で、実在する店舗の値ではない。
 */
export function mockDay(count: number, walkInPercent: number, seed: number): MockRequest[] {
	const next = randomOf(seed);
	const sizes = [1, 2, 2, 2, 2, 3, 3, 4, 4, 6];
	const requests = Array.from({ length: count }, (_, i): MockRequest => {
		const partySize = sizes[next(sizes.length)];
		const startMs = 17 * HOUR + (next(2) ? 2 + next(4) : next(10)) * 30 * MINUTE;
		const minutes = partySize >= 5 ? 150 : [90, 120, 120][next(3)];
		const daysAhead = next(3);
		const askedMs =
			daysAhead === 0 ? startMs - (1 + next(8)) * HOUR : startMs - daysAhead * 24 * HOUR - next(12) * HOUR;
		const isWalkIn = next(100) < walkInPercent;
		return {
			id: `r${String(i).padStart(4, "0")}`,
			partySize,
			startMs,
			endMs: startMs + minutes * MINUTE,
			seatTypeId: null,
			askedMs: isWalkIn ? startMs : askedMs,
		};
	});
	return requests.sort((a, b) => a.askedMs - b.askedMs || (a.id < b.id ? -1 : 1));
}

export type MockResult = { groups: number; covers: number; moves: number; bookings: SeatingBooking[] };
/**
 * 申込みを順に判定し、入る組だけを受ける。15 時（開店の 2 時間前）に席割りを確定し、
 * それまでも来店 60 分前からは動かさない。
 */
export function receive(
	store: MockStore,
	requests: readonly MockRequest[],
	Plan: typeof SeatingPlan = SeatingPlan,
	limits?: SeatingLimits,
): MockResult {
	const bookings = new Map<string, SeatingBooking>();
	let moves = 0;
	for (const request of requests) {
		const now = request.askedMs;
		const isFrozen = now >= 15 * HOUR;
		const plan = new Plan({
			...store,
			bookings: [...bookings.values()].map((booking) => ({
				...booking,
				isFixed: isFrozen || booking.startMs - now <= HOUR,
			})),
		});
		const result = plan.tryPlace(request, limits);
		if (!result.ok) continue;
		moves += result.moves.length;
		for (const move of result.moves) {
			bookings.set(move.bookingId, { ...bookings.get(move.bookingId)!, tableIds: move.to });
		}
		bookings.set(request.id, { ...request, tableIds: result.tableIds, isFixed: false });
	}
	const accepted = [...bookings.values()];
	return {
		groups: accepted.length,
		covers: accepted.reduce((sum, b) => sum + b.partySize, 0),
		moves,
		bookings: accepted,
	};
}
