import { createDemoLedger, type DemoOptions } from "@shared/domain/ledger/demo";
import type { LedgerState } from "@shared/domain/ledger/types";

/**
 * #2197 お試しの店の台帳。中身は shared/domain/ledger/demo（練習用の店と同じもの）で、
 * ここには «卓がとても多い店» だけを足す。
 */
export const DEMO_TIME_ZONE = "Asia/Tokyo";
export const DEMO_DAY_END_HOUR = 29;
/** お試しの «いま»。いつ開いても、混みはじめの時刻から始まる */
export const DEMO_START_MINUTE = 18 * 60 + 50;

export type DemoSize = "standard" | "large";
/** 112 卓・300 予約ほど。指に付いてくるか・一覧が重くないかを確かめるための店 */
const COPIES = 8;

export function demoLedger(size: DemoSize, options: DemoOptions): LedgerState {
	const day = createDemoLedger(options);
	if (size === "standard") return day;
	const other = createDemoLedger({ ...options, seed: 2 });
	const halls = Array.from({ length: COPIES }, (_, index) => copyOf(index % 2 === 0 ? day : other, index));
	const mergeRows = <T>(pick: (state: LedgerState) => Readonly<Record<string, T>>): Record<string, T> =>
		Object.assign({}, ...halls.map(pick)) as Record<string, T>;
	return {
		...day,
		areas: halls.flatMap((hall) => hall.areas),
		groups: halls.flatMap((hall) => hall.groups),
		tables: mergeRows((hall) => hall.tables),
		reservations: mergeRows((hall) => hall.reservations),
		seats: mergeRows((hall) => hall.seats),
		courseLines: mergeRows((hall) => hall.courseLines),
		blocks: mergeRows((hall) => hall.blocks),
		waitlist: mergeRows((hall) => hall.waitlist),
		sections: mergeRows((hall) => hall.sections),
		inbox: mergeRows((hall) => hall.inbox),
	};
}

/** 1 店ぶんを «別の階» として写す。卓と予約の ID がほかの階と重ならないようにする */
function copyOf(state: LedgerState, index: number): LedgerState {
	const floor = index + 1;
	const idOf = (id: string) => `${id}-${floor}`;
	const orNull = (id: string | null) => (id === null ? null : idOf(id));
	const rows = <T>(items: Readonly<Record<string, T>>, change: (row: T) => T): Record<string, T> =>
		Object.fromEntries(Object.entries(items).map(([id, row]) => [idOf(id), change(row)]));
	return {
		...state,
		areas: state.areas.map((area) => ({
			...area,
			id: idOf(area.id),
			name: `${floor} 階 ${area.name}`,
			sortOrder: area.sortOrder + index * 10,
		})),
		groups: state.groups.map((group) => ({ ...group, id: idOf(group.id), tableIds: group.tableIds.map(idOf) })),
		tables: rows(state.tables, (row) => ({
			...row,
			id: idOf(row.id),
			areaId: orNull(row.areaId),
			name: `${floor}-${row.name}`,
		})),
		reservations: rows(state.reservations, (row) => ({ ...row, id: idOf(row.id), code: `${row.code}${floor}` })),
		seats: rows(state.seats, (seats) => seats.map((seat) => ({ ...seat, tableId: idOf(seat.tableId) }))),
		courseLines: rows(state.courseLines, (lines) => lines),
		blocks: rows(state.blocks, (row) => ({ ...row, id: idOf(row.id), tableId: orNull(row.tableId) })),
		waitlist: rows(state.waitlist, (row) => ({ ...row, id: idOf(row.id) })),
		sections: rows(state.sections, (row) => ({ ...row, id: idOf(row.id), tableIds: row.tableIds.map(idOf) })),
		inbox: rows(state.inbox, (row) => ({ ...row, id: idOf(row.id), reservationId: orNull(row.reservationId) })),
	};
}
