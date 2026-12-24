/**
 * #2194 変更（PatchOp）を 1 日ぶんの台帳へ当てる。
 *
 * 【設計】元の state は書き換えない（画面は «端末の写し + まだ送れていない操作» を何度も重ね直す）。
 * insert は «置く»。サーバーから届く続きは行が丸ごと入っていて、もう持っている行のこともあるため。
 */
import { toInstant } from "../serviceDate";
import type {
	CourseLine,
	LedgerRowTable,
	LedgerState,
	PatchOp,
	Reservation,
	SeatAssignment,
	TableBlock,
	WaitlistEntry,
	StaffSection,
	InboxItem,
	ServiceDay,
} from "./types";

const STATE_KEY = {
	reservations: "reservations",
	table_blocks: "blocks",
	waitlist: "waitlist",
	staff_sections: "sections",
	inbox_items: "inbox",
} as const satisfies Record<Exclude<LedgerRowTable, "service_days">, keyof LedgerState>;

type Rows = Record<string, unknown>;

export function applyPatch(state: LedgerState, patch: readonly PatchOp[]): LedgerState {
	if (patch.length === 0) return state;
	const next: { -readonly [K in keyof LedgerState]: LedgerState[K] } = { ...state };
	// 触った表だけを 1 回写す
	const copied = new Set<string>();
	const writable = (field: (typeof STATE_KEY)[keyof typeof STATE_KEY] | "seats" | "courseLines"): Rows => {
		if (!copied.has(field)) {
			copied.add(field);
			(next as Rows)[field] = { ...(state[field] as Rows) };
		}
		return (next as Rows)[field] as Rows;
	};
	for (const op of patch) {
		if (op.op === "replace") {
			const rows = writable(op.table === "reservation_tables" ? "seats" : "courseLines");
			if (op.rows.length === 0) delete rows[op.reservationId];
			else rows[op.reservationId] = op.rows;
		} else if (op.table === "store_settings") {
			next.settings = { ...next.settings, ...op.set };
		} else if (op.table === "service_days") {
			if (op.op === "insert") next.day = op.row;
			else if (next.day?.id === op.id) next.day = op.op === "delete" ? null : { ...next.day, ...op.set };
		} else {
			const rows = writable(STATE_KEY[op.table]);
			if (op.op === "insert") rows[op.row.id] = op.row;
			else if (op.op === "delete") delete rows[op.id];
			// この日の写しに無い行の変更は、この日には関係が無い
			else if (rows[op.id]) rows[op.id] = { ...(rows[op.id] as object), ...op.set };
		}
	}
	return next;
}

const dayRanges = new Map<string, { startMs: number; endMs: number }>();
/** その営業日の卓が使われうる時間 */
export function dayRange(state: Pick<LedgerState, "serviceDate" | "timeZone" | "settings">): {
	startMs: number;
	endMs: number;
} {
	const key = `${state.serviceDate}|${state.timeZone}|${state.settings.dayEndHour}`;
	let range = dayRanges.get(key);
	if (!range) {
		range = {
			startMs: toInstant(state.serviceDate, 0, state.timeZone).getTime(),
			endMs: toInstant(state.serviceDate, state.settings.dayEndHour * 60, state.timeZone).getTime(),
		};
		if (dayRanges.size > 500) dayRanges.clear();
		dayRanges.set(key, range);
	}
	return range;
}

/** この日の台帳が持っておく予約か（前後の日でも、時間が重なれば卓を使っている） */
export function belongsToDay(state: LedgerState, row: Pick<Reservation, "serviceDate" | "startMs" | "endMs">): boolean {
	if (row.serviceDate === state.serviceDate) return true;
	const range = dayRange(state);
	return row.startMs < range.endMs && range.startMs < row.endMs;
}

/**
 * サーバーから届いた続き 1 件を当てる。ほかの日の変更も同じ列で届くので、
 * この日に関係の無くなった行は外す（別の日へ動いた予約が、元の日に残らないように）。
 */
export function applyChange(state: LedgerState, patch: readonly PatchOp[], seq: number): LedgerState {
	const next = applyPatch(state, patch);
	const range = dayRange(state);
	const drop: { reservations: string[]; blocks: string[]; waitlist: string[]; sections: string[] } = {
		reservations: [],
		blocks: [],
		waitlist: [],
		sections: [],
	};
	for (const op of patch) {
		if (op.op === "replace") {
			if (!next.reservations[op.reservationId]) drop.reservations.push(op.reservationId);
			continue;
		}
		if (op.table === "store_settings" || op.op === "delete") continue;
		const id = op.op === "insert" ? op.row.id : op.id;
		if (op.table === "reservations") {
			const row = next.reservations[id];
			if (row && !belongsToDay(state, row)) drop.reservations.push(id);
		} else if (op.table === "table_blocks") {
			const row = next.blocks[id];
			if (row && !(row.startMs < range.endMs && range.startMs < row.endMs)) drop.blocks.push(id);
		} else if (op.table === "waitlist") {
			if (next.waitlist[id] && next.waitlist[id].serviceDate !== state.serviceDate) drop.waitlist.push(id);
		} else if (op.table === "staff_sections") {
			if (next.sections[id] && next.sections[id].serviceDate !== state.serviceDate) drop.sections.push(id);
		}
	}
	return {
		...next,
		seq: Math.max(state.seq, seq),
		reservations: without(next.reservations, drop.reservations),
		seats: without(next.seats, drop.reservations),
		courseLines: without(next.courseLines, drop.reservations),
		blocks: without(next.blocks, drop.blocks),
		waitlist: without(next.waitlist, drop.waitlist),
		sections: without(next.sections, drop.sections),
		day: next.day && next.day.serviceDate !== state.serviceDate ? state.day : next.day,
	};
}

function without<T>(rows: Readonly<Record<string, T>>, ids: readonly string[]): Readonly<Record<string, T>> {
	if (ids.length === 0) return rows;
	const next = { ...rows };
	for (const id of ids) delete next[id];
	return next;
}

const byId = <T extends { id: string }>(rows: readonly T[]) => {
	const map: Record<string, T> = {};
	for (const row of rows) map[row.id] = row;
	return map;
};

/** DB から読んだ行（配列）から 1 日ぶんの台帳を組む */
export type LedgerStateInput = Omit<
	LedgerState,
	"tables" | "courses" | "reservations" | "seats" | "courseLines" | "blocks" | "waitlist" | "sections" | "inbox"
> & {
	tables: readonly LedgerState["tables"][string][];
	courses: readonly LedgerState["courses"][string][];
	reservations: readonly Reservation[];
	seats: readonly (SeatAssignment & { reservationId: string })[];
	courseLines: readonly (CourseLine & { reservationId: string })[];
	blocks: readonly TableBlock[];
	waitlist: readonly WaitlistEntry[];
	sections: readonly StaffSection[];
	inbox: readonly InboxItem[];
	day: ServiceDay | null;
};

export function buildLedgerState(input: LedgerStateInput): LedgerState {
	const grouped = <T extends { reservationId: string }>(rows: readonly T[]) => {
		const map: Record<string, Omit<T, "reservationId">[]> = {};
		for (const { reservationId, ...row } of rows) (map[reservationId] ??= []).push(row);
		return map;
	};
	return {
		...input,
		tables: byId(input.tables),
		courses: byId(input.courses),
		reservations: byId(input.reservations),
		seats: grouped(input.seats) as LedgerState["seats"],
		courseLines: grouped(input.courseLines) as LedgerState["courseLines"],
		blocks: byId(input.blocks),
		waitlist: byId(input.waitlist),
		sections: byId(input.sections),
		inbox: byId(input.inbox),
	};
}

/**
 * 別の日の予約を、この日へ動かす前に足す。
 * «日にちを変える» 操作は動かす先の日の台帳で判定するので、動かす予約の行だけを持ってくる
 */
export function withReservation(
	state: LedgerState,
	reservation: Reservation,
	seats: readonly SeatAssignment[] = [],
	courseLines: readonly CourseLine[] = [],
): LedgerState {
	return {
		...state,
		reservations: { ...state.reservations, [reservation.id]: reservation },
		seats: seats.length > 0 ? { ...state.seats, [reservation.id]: seats } : state.seats,
		courseLines: courseLines.length > 0 ? { ...state.courseLines, [reservation.id]: courseLines } : state.courseLines,
	};
}

/** `booking.change_log` に書く 1 行 */
export type ChangeLogEntry = {
	entity: "reservation" | "table_block" | "settings" | "day" | "inbox" | "waitlist";
	entityId: string;
	op: "upsert" | "delete";
	serviceDate: string | null;
};

/**
 * 変更から、端末へ知らせる «変わった物» の一覧を作る（同じ物は 1 行）。
 * 別の日へ動かした予約は、元の日と新しい日の 2 行になる（元の日の端末から消すため）。
 */
export function changeLogOf(before: LedgerState, after: LedgerState, patch: readonly PatchOp[]): ChangeLogEntry[] {
	const entries = new Map<string, ChangeLogEntry>();
	const add = (entry: ChangeLogEntry) => {
		entries.set(`${entry.entity}|${entry.entityId}|${entry.serviceDate}`, entry);
	};
	for (const op of patch) {
		if (op.op === "replace" || op.table === "reservations") {
			const id = op.op === "replace" ? op.reservationId : op.op === "insert" ? op.row.id : op.id;
			for (const row of [before.reservations[id], after.reservations[id]]) {
				if (row) add({ entity: "reservation", entityId: id, op: "upsert", serviceDate: row.serviceDate });
			}
		} else if (op.table === "store_settings") {
			add({ entity: "settings", entityId: before.storeId, op: "upsert", serviceDate: null });
		} else {
			const id = op.op === "insert" ? op.row.id : op.id;
			const base = { entityId: id, op: op.op === "delete" ? ("delete" as const) : ("upsert" as const) };
			if (op.table === "table_blocks") add({ ...base, entity: "table_block", serviceDate: before.serviceDate });
			else if (op.table === "waitlist") add({ ...base, entity: "waitlist", serviceDate: before.serviceDate });
			else if (op.table === "inbox_items") add({ ...base, entity: "inbox", serviceDate: null });
			// 担当の卓は «その日の締め・担当» として、日の変更と同じ合図で運ぶ
			else add({ ...base, entity: "day", serviceDate: before.serviceDate });
		}
	}
	return [...entries.values()];
}
