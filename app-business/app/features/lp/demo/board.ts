import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { decide } from "@shared/domain/ledger/decide";
import { demoId, emptyDemoStore } from "@shared/domain/ledger/demo";
import type { LedgerEvent, LedgerState, LedgerTable } from "@shared/domain/ledger/types";
import { toInstant } from "@shared/domain/serviceDate";

/**
 * #2194 店舗向けサイトの «見本の台帳»。金曜日の夜・8 卓の店舗。
 *
 * 【設計】席割りは製品と同じ decide が決める。ここに «移動したように見せる» 処理を書かない。
 * 紹介だけの別の計算を持つと、製品の規則を変えた日から、できないことを見せるページになる。
 */
const SERVICE_DATE = "2027-01-15";
export const at = (time: string) => {
	const [hour, minute] = time.split(":").map(Number);
	return toInstant(SERVICE_DATE, hour! * 60 + minute!, "Asia/Tokyo").getTime();
};
export const NOW_MS = at("15:00");

const tableId = (name: string) => demoId(`lp:table:${name}`);
export const reservationId = (name: string) => demoId(`lp:reservation:${name}`);
const TABLES = [
	["T1", 2],
	["T2", 2],
	["T3", 2],
	["T4", 4],
	["T5", 4],
	["T6", 4],
	["T7", 6],
	["T8", 6],
] as const;
const BOOKINGS = [
	["佐藤 陽子", 2, "18:00", "T1"],
	["山本 直樹", 2, "20:15", "T1"],
	["中村 美咲", 2, "18:30", "T2"],
	["加藤 健一", 4, "18:30", "T4"],
	["吉田 彩香", 3, "20:30", "T4"],
	["山口 翔太", 4, "19:00", "T5"],
	["井上 恵子", 3, "18:00", "T6"],
	["林 浩二", 2, "19:00", "T7"],
	["石川 真由美", 6, "18:30", "T8"],
] as const;
/** 席を固定した予約。どの操作でも移動しない */
export const LOCKED_NAME = "石川 真由美";
export const NEW_NAME = "新しい予約";

export type DemoAction = "book" | "delay";
export type DemoStep = { action: DemoAction; before: LedgerState; state: LedgerState; events: readonly LedgerEvent[] };
export type DemoMove = { reservationId: string; name: string; partySize: number; from: string; to: string };

const batchOf = (action: string, turn: number) => demoId(`lp:batch:${action}:${turn}`);
function run(state: LedgerState, command: LedgerCommand, batchId: string, batchEvents?: readonly LedgerEvent[]) {
	let rows = 0;
	const decision = decide(state, command, {
		nowMs: NOW_MS,
		actor: { kind: "staff", id: demoId("lp:staff"), name: "見本" },
		channel: "staff",
		batchId,
		newId: () => demoId(`lp:row:${batchId}:${rows++}`),
		batchEvents,
	});
	// 見本は決まった順の操作だけなので、断られるのは製品の規則が変わったとき（board.test.ts で気づく）
	if (!decision.ok) throw new Error(`lp demo: ${command.type} ${decision.reason.code}`);
	return decision;
}
const create = (name: string, partySize: number, time: string, turn: number, table?: string): LedgerCommand => ({
	type: "reservation.create",
	id: reservationId(turn === 0 ? name : `${name}:${turn}`),
	code: String(100_000 + turn),
	source: "phone",
	startMs: at(time),
	partySize,
	details: { guestName: name },
	...(table ? { tableIds: [tableId(table)], lockTable: name === LOCKED_NAME } : {}),
});

export function initialBoard(): LedgerState {
	const store = emptyDemoStore({ serviceDate: SERVICE_DATE });
	const sample = Object.values(store.tables)[0]!;
	const tables = Object.fromEntries(
		TABLES.map(([name, maxParty], sortOrder): [string, LedgerTable] => [
			tableId(name),
			{ ...sample, id: tableId(name), name, maxParty, sortOrder, priority: 100 + maxParty },
		]),
	);
	const periods = store.periods
		.filter((period) => period.name === "ディナー")
		.map((period) => ({ ...period, startMinute: 18 * 60, endMinute: 23 * 60 }));
	return BOOKINGS.reduce<LedgerState>(
		(state, [name, partySize, time, table]) => run(state, create(name, partySize, time, 0, table), "seed").state,
		{ ...store, tables, periods, groups: [] },
	);
}

/** turn は操作の通し番号。元に戻した後に同じ操作をしても、別の予約として登録する */
export function apply(state: LedgerState, action: DemoAction, turn: number): DemoStep {
	const late = state.reservations[reservationId("加藤 健一")]!;
	const command: LedgerCommand =
		action === "book"
			? create(NEW_NAME, 6, "19:00", turn)
			: {
					type: "reservation.update",
					id: late.id,
					changes: { startMs: at("19:00") },
					base: { lockNo: late.lockNo },
				};
	const { state: next, events } = run(state, command, batchOf(action, turn));
	return { action, before: state, state: next, events };
}
export function undo(step: DemoStep, turn: number): LedgerState {
	const batchId = step.events[0]!.batchId;
	return run(step.state, { type: "batch.undo", batchId }, batchOf("undo", turn), step.events).state;
}

const tablesOf = (state: LedgerState, id: string) =>
	(state.seats[id] ?? []).map((seat) => state.tables[seat.tableId]!.name).join("+");
/** 前から入っていた予約のうち、卓が変わったもの */
export function movesBetween(before: LedgerState, after: LedgerState): DemoMove[] {
	return Object.values(before.reservations).flatMap((row) => {
		const [from, to] = [tablesOf(before, row.id), tablesOf(after, row.id)];
		return from === to || !from || !to
			? []
			: [{ reservationId: row.id, name: row.guestName ?? "", partySize: row.partySize, from, to }];
	});
}
