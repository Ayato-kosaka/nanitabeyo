import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { decide, type Decision } from "@shared/domain/ledger/decide";
import { reconcile } from "@shared/domain/ledger/merge";
import type { LedgerActor, LedgerEvent, LedgerState, PatchOp } from "@shared/domain/ledger/types";
import type { MutationOutcome } from "./types";

export { applyChange } from "@shared/domain/ledger/patch";

/**
 * #2197 台帳の規則（shared/domain/ledger）を、端末の列に合わせて呼ぶ所。規則そのものはここに書かない。
 */
export type DecideMeta = {
	nowMs: number;
	actor: LedgerActor;
	/** 1 回の操作の鍵。履歴の batchId も同じ値にするので、そのまま «元に戻す» に渡せる */
	mutationId: string;
	/** この端末が知っている操作の履歴（元に戻すときの材料） */
	history: ReadonlyMap<string, readonly LedgerEvent[]>;
	/** いまサーバーと通信できないか。席割りの確定後の席の移動は、通信が切れている間は行わない（#2302） */
	isOffline?: boolean;
};

/** 重ね直すたびに同じ ID になるように、操作の鍵から順に作る。毎回変わると、一覧の行が作り直される */
function idsFrom(mutationId: string): () => string {
	let count = 0;
	return () => {
		count++;
		return `${mutationId.slice(0, -4)}${count.toString(16).padStart(4, "0")}`;
	};
}

const contextOf = (command: LedgerCommand, meta: DecideMeta) => ({
	nowMs: meta.nowMs,
	occurredMs: meta.nowMs,
	actor: meta.actor,
	channel: "staff" as const,
	isOffline: meta.isOffline,
	batchId: meta.mutationId,
	newId: idsFrom(meta.mutationId),
	batchEvents: command.type === "batch.undo" ? meta.history.get(command.batchId) : undefined,
});

export const decideCommand = (state: LedgerState, command: LedgerCommand, meta: DecideMeta): Decision =>
	decide(state, command, contextOf(command, meta));

/**
 * この日の写しに無い予約の行を、別の日の写しから借りる。日にちを変える操作は «動く先の日» に送るので、
 * 動く先の写しには、まだその予約が無い。
 */
export function borrowReservations(
	state: LedgerState,
	ids: readonly string[],
	find: (id: string) => LedgerState | undefined,
): LedgerState {
	let next = state;
	for (const id of ids) {
		if (next.reservations[id]) continue;
		const source = find(id);
		const row = source?.reservations[id];
		if (!source || !row) continue;
		next = {
			...next,
			reservations: { ...next.reservations, [id]: row },
			seats: { ...next.seats, [id]: source.seats[id] ?? [] },
			courseLines: { ...next.courseLines, [id]: source.courseLines[id] ?? [] },
		};
	}
	return next;
}
/** 操作が触る予約。元に戻すときは、戻す操作が触った予約 */
export function reservationIdsOf(command: LedgerCommand, history: DecideMeta["history"]): string[] {
	if (command.type === "batch.undo") {
		const events = history.get(command.batchId) ?? [];
		return [...new Set(events.filter((event) => event.entity === "reservation").map((event) => event.entityId))];
	}
	return command.type === "reservation.update" ? [command.id] : [];
}

/** この時間より前に押された操作は «後から届いた» とみなす */
const REPLAY_AFTER_MS = 30_000;
type ServerDecision = { decision: Decision; outcome: Omit<MutationOutcome, "mutationId" | "seq"> };

/** お試しのサーバー役の裁定。本物の API と同じ reconcile を通す */
export function decideOnServer(
	state: LedgerState,
	command: LedgerCommand,
	meta: DecideMeta & { serverNowMs: number },
): ServerDecision {
	const { outcome, code, decision } = reconcile(state, command, {
		...contextOf(command, meta),
		nowMs: meta.serverNowMs,
		isReplay: meta.serverNowMs - meta.nowMs > REPLAY_AFTER_MS,
	});
	return {
		decision,
		outcome: {
			outcome,
			code,
			reason: decision.ok ? null : decision.reason,
			warnings: decision.ok ? decision.warnings : [],
		},
	};
}

/**
 * 変更を «行が丸ごと入った形» に直す。別の日へ動いた予約は、動いた先の日の端末がその行を持っていないので、
 * 変わった項目だけを届けても組み立てられない。
 */
export function toFullRows(state: LedgerState, patch: readonly PatchOp[]): PatchOp[] {
	const reservationIds = new Set<string>();
	const rest: PatchOp[] = [];
	for (const op of patch) {
		if (op.op === "replace") reservationIds.add(op.reservationId);
		else if (op.table === "reservations") reservationIds.add(op.op === "insert" ? op.row.id : op.id);
		else if (op.table === "store_settings") rest.push({ ...op, set: state.settings });
		else if (op.op !== "update") rest.push(op);
		else if (op.table === "table_blocks") rest.push({ table: op.table, op: "insert", row: state.blocks[op.id]! });
		else if (op.table === "waitlist") rest.push({ table: op.table, op: "insert", row: state.waitlist[op.id]! });
		else if (op.table === "staff_sections") rest.push({ table: op.table, op: "insert", row: state.sections[op.id]! });
		else if (op.table === "inbox_items") rest.push({ table: op.table, op: "insert", row: state.inbox[op.id]! });
		else rest.push({ table: op.table, op: "insert", row: state.day! });
	}
	for (const id of reservationIds) {
		const row = state.reservations[id];
		if (!row) continue;
		rest.push(
			{ table: "reservations", op: "insert", row },
			{ table: "reservation_tables", op: "replace", reservationId: id, rows: state.seats[id] ?? [] },
			{ table: "reservation_courses", op: "replace", reservationId: id, rows: state.courseLines[id] ?? [] },
		);
	}
	return rest;
}
