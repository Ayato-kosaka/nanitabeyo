import { isOccupying } from "@shared/domain/reservationStatus";
import type { LedgerState, LedgerTable, Reservation } from "@shared/domain/ledger/types";

const MINUTE = 60_000;
/** 次の予約までこれを切ったら、数字を濃くする */
export const SOON_MINUTES = 30;

export type FloorSeat = {
	reservation: Reservation;
	startMs: number;
	endMs: number;
};
/** ある時刻の卓 1 つ */
export type FloorTable = {
	table: LedgerTable;
	/** いまいる組、または «その時刻にいるはず» の組。相席の席だけ 2 組以上になる */
	now: readonly FloorSeat[];
	/** 次に来る組 */
	next: FloorSeat | null;
	/** 使えない時間なら、その終わり */
	blockedUntilMs: number | null;
	blockReason: string | null;
};

/** `atMs` の時点の、卓ごとの様子。予約 1 件ずつを卓に割り振ってから数えるので、100 卓でも 1 回なめるだけ */
export function floorAt(state: LedgerState, atMs: number): FloorTable[] {
	const byTable = new Map<string, FloorSeat[]>();
	for (const [id, seats] of Object.entries(state.seats)) {
		const reservation = state.reservations[id];
		if (!reservation || !isOccupying(reservation.status)) continue;
		for (const { tableId, startMs, endMs } of seats) {
			const list = byTable.get(tableId) ?? [];
			list.push({ reservation, startMs, endMs });
			byTable.set(tableId, list);
		}
	}
	const blocks = Object.values(state.blocks).filter((block) => block.startMs <= atMs && atMs < block.endMs);
	return Object.values(state.tables)
		.filter((table) => table.isActive)
		.sort((a, b) => a.sortOrder - b.sortOrder)
		.map((table) => {
			const seats = (byTable.get(table.id) ?? []).sort((a, b) => a.startMs - b.startMs);
			const isHere = (seat: FloorSeat) =>
				seat.startMs <= atMs &&
				// 予定の時刻を過ぎても、まだ退店を押していない組は «いる»
				(atMs < seat.endMs || seat.reservation.status === "seated" || seat.reservation.status === "paid");
			const block = blocks.find((item) => item.tableId === table.id || item.tableId === null);
			return {
				table,
				now: seats.filter(isHere),
				next: seats.find((seat) => seat.startMs > atMs) ?? null,
				blockedUntilMs: block?.endMs ?? null,
				blockReason: block?.reason ?? null,
			};
		});
}

export const minutesUntil = (ms: number, atMs: number) => Math.round((ms - atMs) / MINUTE);

/** 卓が並んでいる範囲。店の外形の広い余白をそのまま出すと、卓の字が小さくなる */
export function boundsOf(tables: readonly LedgerTable[], margin = 20) {
	if (tables.length === 0) return { left: 0, top: 0, width: 400, height: 300 };
	const left = Math.min(...tables.map((table) => table.posX)) - margin;
	const top = Math.min(...tables.map((table) => table.posY)) - margin;
	return {
		left,
		top,
		width: Math.max(...tables.map((table) => table.posX + table.width)) + margin - left,
		height: Math.max(...tables.map((table) => table.posY + table.height)) + margin - top,
	};
}

/** 卓の中の 3 行が読める大きさ。これより小さくなるなら、縮めずに送って見せる */
const MIN_TABLE_WIDTH = 96;
const MIN_TABLE_HEIGHT = 66;
/** 横に長いカウンターは、全員のお名前が 1 行に入り、2 行で足りる。この高さに合わせて図の全体を大きくしない */
const MIN_COUNTER_HEIGHT = 48;
const isCounter = (table: LedgerTable) => table.width >= table.height * 4;
/** 卓の数が少ない場所で、卓だけが大きくなるのを防ぐ上限 */
const MAX_SCALE = 1.2;

/**
 * 配置図の倍率。表示領域の幅と高さの両方に合わせる。
 *
 * 【設計】縦横は必ず同じ倍率にする。別々に伸ばすと、卓の形と間隔が端末ごとに変わり、実際の配置と見比べられない。
 * 余った領域は右と下に残す。
 */
export function scaleFor(tables: readonly LedgerTable[], box: { width: number; height: number }): number {
	const bounds = boundsOf(tables);
	const fit = Math.min(box.width / bounds.width, box.height / bounds.height, MAX_SCALE);
	const readable = Math.max(
		0,
		...tables.map((table) =>
			Math.min(
				Math.max(
					MIN_TABLE_WIDTH / table.width,
					(isCounter(table) ? MIN_COUNTER_HEIGHT : MIN_TABLE_HEIGHT) / table.height,
				),
				MAX_SCALE,
			),
		),
	);
	return Math.max(fit, readable);
}

/** 卓 1 台を描く位置と大きさ */
export const placeOf = (table: LedgerTable, bounds: { left: number; top: number }, scale: number) => ({
	left: (table.posX - bounds.left) * scale,
	top: (table.posY - bounds.top) * scale,
	width: table.width * scale,
	height: table.height * scale,
});
