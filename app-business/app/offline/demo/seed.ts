import { createDemoLedger, type DemoOptions } from "@shared/domain/ledger/demo";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { decide } from "@shared/domain/ledger/decide";
import { reservationsOfDay, tableIdsOf } from "@shared/domain/ledger/select";
import type { InboxItem, LedgerActor, LedgerState } from "@shared/domain/ledger/types";
import { chooseChannel } from "@shared/domain/messaging/contact";
import { toInstant, toServiceTime } from "@shared/domain/serviceDate";

/**
 * #2197 お試しの店の台帳。中身は shared/domain/ledger/demo（練習用の店と同じもの）で、
 * ここには «卓がとても多い店» だけを足す。
 */
export const DEMO_TIME_ZONE = "Asia/Tokyo";
export const DEMO_DAY_END_HOUR = 29;
/** お試しの «いま»。いつ開いても、混みはじめの時刻から始まる */
export const DEMO_START_MINUTE = 18 * 60 + 50;

/** «開店前に 1 度確かめて、そのあと少し変わった» 所から始める。締めの画面で見比べる物が要るため */
const REVIEWED_MINUTE = 16 * 60 + 30;
const CHANGED_MINUTE = 18 * 60 + 10;

function withChangesAfterReview(state: LedgerState): LedgerState {
	const at = (minute: number) => toInstant(state.serviceDate, minute, state.timeZone).getTime();
	const actor: LedgerActor = { kind: "staff", id: null, name: "田中" };
	const apply = (current: LedgerState, command: LedgerCommand, minute: number): LedgerState | null => {
		const nowMs = at(minute);
		let count = 0;
		const result = decide(current, command, {
			nowMs,
			actor,
			channel: "staff",
			batchId: `demo-review:${state.serviceDate}`,
			newId: () => `demo-review:${state.serviceDate}:${minute}:${count++}`,
		});
		return result.ok ? result.state : null;
	};
	const reviewed = apply(state, { type: "day.freeze", override: "デモ" }, REVIEWED_MINUTE);
	let current = reviewed && apply(reviewed, { type: "day.unfreeze" }, REVIEWED_MINUTE);
	if (!current) return state;
	const rows = reservationsOfDay(state).filter(
		(row) => row.status === "confirmed" && row.startMs > at(DEMO_START_MINUTE),
	);
	const tables = Object.values(state.tables).sort((a, b) => a.sortOrder - b.sortOrder);
	/** 混み具合は日ごとに違う。先頭から順に当てて、通った 1 件だけを使う */
	const applyFirst = (commands: Iterable<LedgerCommand>) => {
		for (const command of commands) {
			const next = apply(current!, command, CHANGED_MINUTE);
			if (next) {
				current = next;
				return;
			}
		}
	};
	const [first, ...rest] = rows;
	if (first) applyFirst([{ type: "reservation.action", id: first.id, action: "cancel", cancelledBy: "guest" }]);
	applyFirst(
		rest.flatMap((row) =>
			tables
				.filter((table) => !tableIdsOf(state, row.id).includes(table.id))
				.map((table): LedgerCommand => ({ type: "seating.assign", reservationId: row.id, tableIds: [table.id] })),
		),
	);
	applyFirst(
		rest.toReversed().map(
			(row): LedgerCommand => ({
				type: "reservation.update",
				id: row.id,
				changes: { partySize: row.partySize + 1 },
			}),
		),
	);
	return current;
}

const HOUR = 60 * 60_000;
/** 来店前の確認への回答と、未達になった通知 1 件。通知の結果の表示を、見本の台帳でも確認できるようにする */
function withReplies(state: LedgerState): LedgerState {
	const start = toInstant(state.serviceDate, DEMO_START_MINUTE, state.timeZone).getTime();
	const reminded = reservationsOfDay(state).filter(
		(row) =>
			row.status === "confirmed" &&
			row.startMs > start &&
			row.createdMs < row.startMs - 24 * HOUR &&
			!["site_controller", "walk_in", "import"].includes(row.source),
	);
	const reservations = { ...state.reservations };
	for (const [index, row] of reminded.entries()) {
		if (index % 3 === 1) continue;
		const repliedMs = row.startMs - 24 * HOUR + (index + 1) * 11 * 60_000;
		if (repliedMs < start) reservations[row.id] = { ...row, guestConfirmedMs: repliedMs };
	}
	const failed = reminded[1];
	if (!failed) return { ...state, reservations };
	// 「圏外」は SMS だけの理由。メールで送信した予約では、メールの不達の理由にする
	const sentBy = chooseChannel({ email: failed.guestEmail, phoneE164: failed.guestPhoneE164 })?.channel;
	const item: InboxItem = {
		id: `demo-message:${failed.id}`,
		kind: "delivery_failed",
		reservationId: failed.id,
		payload: {
			code: "call_guest",
			messageKind: "reminder",
			reason: sentBy === "email" ? "address_unknown" : "unreachable",
		},
		status: "open",
		handledBy: null,
		handledName: null,
		handledMs: null,
		createdMs: failed.startMs - 20 * HOUR,
	};
	return { ...state, reservations, inbox: { ...state.inbox, [item.id]: item } };
}

export type DemoSize = "standard" | "large";
/** 112 卓・300 予約ほど。指に付いてくるか・一覧が重くないかを確かめるための店 */
const COPIES = 8;

export function demoLedger(size: DemoSize, options: DemoOptions): LedgerState {
	const created = createDemoLedger(options);
	const isToday =
		options.nowMs !== undefined &&
		toServiceTime(new Date(options.nowMs), DEMO_TIME_ZONE, DEMO_DAY_END_HOUR).serviceDate === options.serviceDate;
	const day = isToday ? withReplies(withChangesAfterReview(created)) : created;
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
