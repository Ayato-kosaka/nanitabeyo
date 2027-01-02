import { isBooked } from "@shared/domain/ledger/calendar";
import type { LedgerState, LedgerTable, Reservation, SeatAssignment, TableBlock } from "@shared/domain/ledger/types";
import { formatMinute, toInstant } from "@shared/domain/serviceDate";

/**
 * #2197 タイムラインの位置の計算。画面（React）から切り離して、数字だけで確かめられるようにする。
 */
export const MINUTE = 60_000;
export const SLOT_MINUTES = 15;
/** 15 分の幅。文字の大きさは変えずに、時間の見える長さだけを変える */
export const ZOOMS = [24, 36, 48, 72] as const;
/**
 * 選べる幅。いちばん小さいものは、営業時間が画面の右端までちょうど収まる幅にする（右側に空白を残さない）。
 * 営業時間が長く、収めると札の文字が読めなくなるときは、いちばん小さい倍率のまま横へ送る。
 */
export function zoomsFor(space: number, axis: Pick<Axis, "startMinute" | "endMinute">): number[] {
	const slots = (axis.endMinute - axis.startMinute) / SLOT_MINUTES;
	// 端数を切り捨てる。1px でもはみ出すと、横に送る棒が出る
	const least = Math.max(ZOOMS[0], Math.floor((space / slots) * 100) / 100);
	return [least, ...ZOOMS.filter((zoom) => zoom > least * 1.1)];
}
export const LANE_HEIGHT = 52;
export const CARD_HEIGHT = 44;
/** 時刻の見出し。上の段に «19:00 33名»、下の段に現在時刻を置く。同じ段に置くと、人数に重なって読めない */
export const HEAD_HEIGHT = 40;
export const LABEL_WIDTH = 96;
const UNASSIGNED_ROWS = 2;

export type Axis = {
	/** 0:00 の瞬間。分 → 時刻の足し引きだけで位置を出す（札ごとに時間帯の計算をしない） */
	zeroMs: number;
	startMinute: number;
	endMinute: number;
	slotWidth: number;
};

const floorTo = (value: number, step: number) => Math.floor(value / step) * step;
const ceilTo = (value: number, step: number) => Math.ceil(value / step) * step;

export function buildAxis(state: LedgerState, slotWidth: number): Axis {
	// 夏時間のある地域でも、営業している時間（昼から深夜）の時刻がずれないように、正午から数える
	const zeroMs = toInstant(state.serviceDate, 12 * 60, state.timeZone).getTime() - 12 * 60 * MINUTE;
	const starts: number[] = [];
	const ends: number[] = [];
	for (const period of state.periods) {
		starts.push(period.startMinute);
		ends.push(period.endMinute);
	}
	for (const row of Object.values(state.reservations)) {
		if (row.serviceDate !== state.serviceDate || !isOnTimeline(row)) continue;
		starts.push((row.startMs - zeroMs) / MINUTE);
		ends.push((row.endMs - zeroMs) / MINUTE);
	}
	const startMinute = floorTo(starts.length > 0 ? Math.min(...starts) : 17 * 60, 60);
	const endMinute = ceilTo(ends.length > 0 ? Math.max(...ends) : 24 * 60, 60);
	return { zeroMs, startMinute, endMinute, slotWidth };
}

/** 取り消した予約と誤登録は、卓の上に出さない（リストで見る） */
export const isOnTimeline = (row: Reservation) => row.status !== "cancelled" && row.status !== "deleted";

export const minuteAt = (axis: Axis, ms: number) => (ms - axis.zeroMs) / MINUTE;
/** 時刻の文字。着席の記録には秒とミリ秒があるので、分に切り捨てる */
export const clockAt = (axis: Axis, ms: number) => formatMinute(Math.floor(minuteAt(axis, ms)));
export const xOfMinute = (axis: Axis, minute: number) => ((minute - axis.startMinute) / SLOT_MINUTES) * axis.slotWidth;
export const xOf = (axis: Axis, ms: number) => xOfMinute(axis, minuteAt(axis, ms));
export const axisWidth = (axis: Axis) => xOfMinute(axis, axis.endMinute);
export const msOfMinute = (axis: Axis, minute: number) => axis.zeroMs + minute * MINUTE;
/**
 * 開いたときに左端に置く時刻。必ず正時にする（途中から始めると、見出しの «19:00» が欠ける）。
 * 幅の広い画面では 1 時間前から、狭い画面では現在の時刻を含む 1 時間から見せ、これからの予約の幅を残す。
 */
export const startMinuteFor = (axis: Axis, nowMs: number, space: number): number => {
	const hourWidth = (60 / SLOT_MINUTES) * axis.slotWidth;
	return Math.max(axis.startMinute, floorTo(minuteAt(axis, nowMs) - (space >= hourWidth * 4 ? 60 : 15), 60));
};
/** 指の位置 → 刻みに揃えた分 */
export function minuteOfX(axis: Axis, x: number, step: number): number {
	const minute = axis.startMinute + (x / axis.slotWidth) * SLOT_MINUTES;
	return Math.round(minute / step) * step;
}

export type CardItem = { reservation: Reservation; startMs: number; endMs: number; row: number; tableCount: number };
export type Lane = {
	table: LedgerTable;
	cards: readonly CardItem[];
	blocks: readonly TableBlock[];
	/** 相席・重ねた予約があると 2 段以上になる */
	rows: number;
};
export type UnassignedLane = { cards: readonly CardItem[]; hidden: readonly Reservation[]; rows: number };

/** 時間が重なる札を段に分ける。早い順に、入る段のいちばん上へ */
function stack<T extends { startMs: number; endMs: number }>(items: readonly T[]): { item: T; row: number }[] {
	const rowEnds: number[] = [];
	return [...items]
		.sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs)
		.map((item) => {
			let row = rowEnds.findIndex((end) => end <= item.startMs);
			if (row === -1) row = rowEnds.length;
			rowEnds[row] = item.endMs;
			return { item, row };
		});
}

const seatRange = (reservation: Reservation, seat: SeatAssignment | undefined) => ({
	startMs: seat?.startMs ?? reservation.startMs,
	endMs: seat?.endMs ?? reservation.endMs,
});

/** 時刻の軸を渡すと、前日から続く予約のうち、軸の始まりまでに終わるものを除く。見えない予約を読み上げない */
export function buildLanes(state: LedgerState, axis?: Axis): { lanes: Lane[]; unassigned: UnassignedLane } {
	const isOutside = (range: { startMs: number; endMs: number }) =>
		axis !== undefined &&
		(minuteAt(axis, range.endMs) <= axis.startMinute || minuteAt(axis, range.startMs) >= axis.endMinute);
	const byTable = new Map<string, Omit<CardItem, "row">[]>();
	const waiting: Omit<CardItem, "row">[] = [];
	for (const reservation of Object.values(state.reservations)) {
		if (!isOnTimeline(reservation)) continue;
		const seats = state.seats[reservation.id] ?? [];
		if (seats.length === 0) {
			// 帰った組・来なかった組は、卓が無くても «決めること» ではない
			if (reservation.serviceDate === state.serviceDate && !["left", "no_show"].includes(reservation.status)) {
				waiting.push({ reservation, ...seatRange(reservation, undefined), tableCount: 0 });
			}
			continue;
		}
		for (const seat of seats) {
			if (isOutside(seatRange(reservation, seat))) continue;
			const cards = byTable.get(seat.tableId) ?? [];
			cards.push({ reservation, ...seatRange(reservation, seat), tableCount: seats.length });
			byTable.set(seat.tableId, cards);
		}
	}
	const areaOrder = new Map(state.areas.map((area) => [area.id, area.sortOrder]));
	const lanes = Object.values(state.tables)
		.filter((table) => table.isActive || byTable.has(table.id))
		.sort(
			(a, b) =>
				(areaOrder.get(a.areaId ?? "") ?? 0) - (areaOrder.get(b.areaId ?? "") ?? 0) || a.sortOrder - b.sortOrder,
		)
		.map((table): Lane => {
			const cards = stack(byTable.get(table.id) ?? []).map(({ item, row }) => ({ ...item, row }));
			return {
				table,
				cards,
				blocks: Object.values(state.blocks).filter((block) => block.tableId === table.id || block.tableId === null),
				rows: Math.max(1, ...cards.map((card) => card.row + 1)),
			};
		});
	const stacked = stack(waiting);
	return {
		lanes,
		unassigned: {
			cards: stacked.filter(({ row }) => row < UNASSIGNED_ROWS).map(({ item, row }) => ({ ...item, row })),
			hidden: stacked.filter(({ row }) => row >= UNASSIGNED_ROWS).map(({ item }) => item.reservation),
			rows: Math.min(UNASSIGNED_ROWS, Math.max(0, ...stacked.map(({ row }) => row + 1))),
		},
	};
}

/** 1 時間ごとの来店人数。仮予約は、確定するまで数えない（題の横の人数と合計が一致する）。仕込みと人員の配置は、組数よりも «何時に何名来るか» で決まる */
export function coversByHour(state: LedgerState, axis: Axis): Map<number, number> {
	const found = new Map<number, number>();
	for (const row of Object.values(state.reservations)) {
		if (row.serviceDate !== state.serviceDate || !isBooked(row.status)) continue;
		const hour = floorTo(minuteAt(axis, row.startMs), 60);
		found.set(hour, (found.get(hour) ?? 0) + row.partySize);
	}
	return found;
}

/** 縦の位置 → どの卓の段か */
export function laneAt(tops: readonly number[], y: number): number {
	let low = 0;
	let high = tops.length - 2;
	while (low < high) {
		const middle = (low + high + 1) >> 1;
		if (tops[middle]! <= y) low = middle;
		else high = middle - 1;
	}
	return low;
}
/** 段ごとの上端。最後に全体の高さが入る */
export function laneTops(lanes: readonly Lane[]): number[] {
	const tops = [0];
	for (const lane of lanes) tops.push(tops.at(-1)! + laneHeight(lane.rows));
	return tops;
}
export const laneHeight = (rows: number) => rows * (CARD_HEIGHT + 4) + 4;
