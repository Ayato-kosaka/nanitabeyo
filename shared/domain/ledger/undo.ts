/**
 * #2194 1 回の操作をまとめて元に戻す。
 *
 * 【設計】
 * - 履歴（events）の «変える前の値» を使って戻す。古い写しを丸ごと書き戻すと、その後に別の人が
 *   直した項目まで消える。
 * - いまの値が «その操作で変えた後の値» のままの項目だけを戻す。1 つでも別の人が変えていれば
 *   既定では何もせずに、変わった所を返す（partial なら戻せる所だけ戻す）。
 * - 作った予約は消さずに «誤登録»（deleted）にする。履歴とお金の記録が予約の行を指しているため。
 */
import { isOccupying } from "../reservationStatus";
import type { BatchUndo } from "./commands";
import { isSame, type Draft } from "./draft";
import { keptOf } from "./merged";
import { reject } from "./reasons";
import { DETAIL_FIELDS, checkPayment } from "./reservation";
import { conflictsAt, isReleasable, seatsOf, tableIdsOf } from "./select";
import {
	LOST_FIELD,
	type CourseLine,
	type LedgerEntity,
	type LedgerEvent,
	type LedgerRowTable,
	type LedgerSettings,
	type Reservation,
	type SeatAssignment,
	type StaffSection,
	type TableBlock,
} from "./types";

const TABLE_OF: Partial<Record<LedgerEntity, LedgerRowTable>> = {
	reservation: "reservations",
	table_block: "table_blocks",
	waitlist: "waitlist",
	service_day: "service_days",
	staff_section: "staff_sections",
	inbox: "inbox_items",
};
const DETAILS: ReadonlySet<string> = new Set(DETAIL_FIELDS);

type Changed = { entity: LedgerEntity; id: string; fields: readonly string[] };

export function undoBatch(draft: Draft, command: BatchUndo): void {
	const events = (draft.ctx.batchEvents ?? []).filter((event) => event.batchId === command.batchId);
	if (events.length === 0) reject("batch_not_found", { batchId: command.batchId });
	const changed: Changed[] = [];
	const reservationIds = new Set<string>();
	// 統合そのものの操作は、キャンセルにした予約を含めて戻せる
	const cancelled = new Set(events.filter(({ changes }) => changes.status?.to === "cancelled").map((e) => e.entityId));
	// 同じ行を何度か変えた操作は、後ろから 1 つずつ戻す
	for (const event of [...events].reverse()) {
		draft.mark(event.entity, event.entityId, "undone");
		// #2405 統合の前の変更を、取り消した側の予約にだけ戻すと、残した予約に反映されないまま «戻した» と見える
		const r = event.entity === "reservation" ? draft.state.reservations[event.entityId] : undefined;
		const kept = r && !cancelled.has(r.id) ? keptOf(draft.state, r) : null;
		if (kept) {
			const { id, code } = kept;
			if (!command.partial) reject("merged_away", { reservationIds: id === null ? [] : [id], code });
			changed.push({ entity: event.entity, id: event.entityId, fields: Object.keys(event.changes) });
			continue;
		}
		if (r) reservationIds.add(r.id);
		const fields = undoEvent(draft, event, isMadeRoom(event, events));
		if (fields.length > 0) changed.push({ entity: event.entity, id: event.entityId, fields });
	}
	if (changed.length > 0 && !command.partial) reject("batch_changed", { items: changed });
	if (changed.length > 0) draft.warn("batch_changed", { items: changed });
	for (const id of reservationIds) settle(draft, id, command.partial === true);
}

/** 別の予約のために席を空けた移動か。自動の配席と、登録の前にスタッフが確認した移動（#2302）の両方 */
const isMadeRoom = (event: LedgerEvent, batch: readonly LedgerEvent[]): boolean =>
	event.kind === "table_moved" &&
	(event.actor.kind === "auto_assign" ||
		batch.some(({ entity, entityId, changes }) => {
			return entity === "reservation" && entityId !== event.entityId && changes.row?.from === null;
		}));

/** 1 件戻す。別の人が変えていて戻せなかった項目を返す */
function undoEvent(draft: Draft, event: LedgerEvent, madeRoom: boolean): string[] {
	if (event.entity === "settings") {
		return restore(draft.state.settings as unknown as Record<string, unknown>, event, (set) =>
			draft.setSettings(set as Partial<LedgerSettings>),
		);
	}
	const { entityId: id } = event;
	const table = TABLE_OF[event.entity]!;
	const created = event.changes.row?.from === null;
	if (created) return undoInsert(draft, event);
	if (event.changes.row) return undoDelete(draft, event);
	if (event.entity === "reservation") return undoReservation(draft, event, madeRoom);
	if (event.entity === "inbox") return undoInbox(draft, event);
	const current = table === "service_days" ? draft.state.day : rowsOf(draft, event.entity)[id];
	if (!current) return ["row"];
	return restore(current as unknown as Record<string, unknown>, event, (set) => draft.update(table, id, set as never));
}

/**
 * 片付けた知らせを、未対応に戻す。
 *
 * 【設計】食い違いは状態だけで見る。担当者の氏名と時刻は、端末の写しと API の行で値が異なることがあり、
 * 含めると «だれも変えていない» のに元に戻せなくなる。写しに無い知らせは、API が自分の行で戻す。
 */
function undoInbox(draft: Draft, event: LedgerEvent): string[] {
	const item = draft.state.inbox[event.entityId];
	if (!item) return [];
	const { status } = event.changes;
	if (status && item.status !== status.to) return ["status"];
	const before = Object.entries(event.changes).map(([field, change]) => [field, change.from]);
	draft.update("inbox_items", item.id, Object.fromEntries(before));
	return [];
}

function rowsOf(draft: Draft, entity: LedgerEntity): Readonly<Record<string, object | undefined>> {
	if (entity === "table_block") return draft.state.blocks;
	if (entity === "waitlist") return draft.state.waitlist;
	return draft.state.sections;
}

function restore(
	current: Record<string, unknown>,
	event: LedgerEvent,
	write: (set: Record<string, unknown>) => void,
): string[] {
	const fields = Object.keys(event.changes);
	const conflicting = fields.filter((field) => !isSame(current[field], event.changes[field].to));
	if (conflicting.length > 0) return conflicting;
	write(Object.fromEntries(fields.map((field) => [field, event.changes[field].from])));
	return [];
}

function undoInsert(draft: Draft, event: LedgerEvent): string[] {
	const { state } = draft;
	const { entityId: id } = event;
	switch (event.entity) {
		case "reservation": {
			const r = state.reservations[id];
			if (!r || r.status === "deleted") return ["row"];
			// 作ったあとに客が座った・お金が動いた予約は、無かったことにできない
			const status = (event.changes.row.to as Partial<Reservation>).status;
			if (r.status !== status) return ["status"];
			checkPayment(draft, r, "delete");
			draft.update("reservations", id, { status: "deleted" });
			return [];
		}
		case "table_block":
			if (!state.blocks[id]) return ["row"];
			draft.remove("table_blocks", id);
			return [];
		case "staff_section":
			if (!state.sections[id]) return ["row"];
			draft.remove("staff_sections", id);
			return [];
		case "waitlist": {
			const entry = state.waitlist[id];
			if (!entry || (entry.status !== "waiting" && entry.status !== "notified")) return ["status"];
			draft.update("waitlist", id, { status: "left" });
			return [];
		}
		case "inbox":
			if (state.inbox[id]?.status === "open") draft.closeInbox(id);
			return [];
		case "service_day":
			// 解除と同じく «人が開けた時刻» を残す（day.ts の unfreezeDay）
			draft.update("service_days", id, {
				state: "open",
				frozenMs: null,
				frozenBy: null,
				reviewedMs: draft.occurredMs,
				closedMs: null,
				report: null,
			});
			return [];
		default:
			return [];
	}
}

function undoDelete(draft: Draft, event: LedgerEvent): string[] {
	const row = event.changes.row.from;
	if (event.entity === "table_block") draft.insert("table_blocks", row as TableBlock);
	else if (event.entity === "staff_section") draft.insert("staff_sections", row as StaffSection);
	return [];
}

function undoReservation(draft: Draft, event: LedgerEvent, madeRoom: boolean): string[] {
	const { state } = draft;
	const { entityId: id } = event;
	const changes = Object.fromEntries(Object.entries(event.changes).filter(([field]) => field !== LOST_FIELD));
	const r = state.reservations[id];
	if (!r) return ["row"];
	const current = { ...r, seats: seatsOf(state, id), courseLines: state.courseLines[id] ?? [] } as Record<
		string,
		unknown
	>;
	const conflicting = Object.keys(changes).filter((field) => !isSame(current[field], changes[field].to));
	// 席を空けるために移した後で、固定・着席・到着した客は、いまの卓で案内している。別の予約を取り消すために戻さない
	const isSettled = !isReleasable(state, r) || (r.arrivedMs !== null && r.arrivedMs >= event.occurredMs);
	if (madeRoom && isSettled && conflicting.length === 0) conflicting.push("seats");
	// メモなどの項目は 1 つずつ、時刻・人数・卓・状態は «ひとまとまり» で戻す（片方だけ戻すと辻褄が合わない）
	const isCoreBlocked = conflicting.some((field) => !DETAILS.has(field));
	const set: Record<string, unknown> = {};
	for (const [field, change] of Object.entries(changes)) {
		if (field === "seats" || field === "courseLines") continue;
		if (DETAILS.has(field) ? conflicting.includes(field) : isCoreBlocked) continue;
		set[field] = change.from;
	}
	if (set.status !== undefined && r.status === "no_show") checkPayment(draft, r, "undo_no_show");
	if (set.status !== undefined && r.status === "cancelled") checkPayment(draft, r, "restore");
	draft.update("reservations", id, set as Partial<Reservation>);
	if (!isCoreBlocked) {
		if (changes.courseLines) draft.setCourseLines(id, changes.courseLines.from as CourseLine[]);
		if (changes.seats) {
			const seats = changes.seats.from as SeatAssignment[];
			const first = seats[0];
			draft.setSeats(
				id,
				seats.map((seat) => seat.tableId),
				first && { startMs: first.startMs, endMs: first.endMs },
				first?.allowOverlap,
			);
		}
	}
	return conflicting;
}

/** 全部を戻し終えた姿で、卓の重なりを確かめる（途中の姿では、戻す途中の相手とぶつかって見える） */
function settle(draft: Draft, id: string, isPartial: boolean): void {
	const r = draft.state.reservations[id];
	if (!r) return;
	draft.refreshSeats(id);
	const seats = seatsOf(draft.state, id);
	if (!isOccupying(r.status) || seats.length === 0 || seats[0].allowOverlap) return;
	const tableIds = tableIdsOf(draft.state, id);
	const found = conflictsAt(draft.state, tableIds, seats[0], r.partySize, new Set([id]));
	const isInactive = tableIds.some((tableId) => !draft.state.tables[tableId]?.isActive);
	if (found.reservationIds.length === 0 && !isInactive) return;
	if (!isPartial) {
		if (isInactive) reject("table_inactive", { tableIds });
		reject("table_occupied", { tableIds, reservationIds: found.reservationIds, suggestion: null });
	}
	draft.setSeats(id, []);
	draft.warn("table_occupied", { tableIds, reservationIds: found.reservationIds, suggestion: null });
}
