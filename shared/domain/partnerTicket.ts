/**
 * #2194 POS の伝票の «いまの姿» を、予約（飛び込みも予約 1 件）へ反映する規則（正本）。
 *
 * 【設計】
 * - 出来事（着席した・移動した）ではなく «いまの姿» を受け取る。途中の知らせが抜けても、最後の 1 通で追い付く。
 * - POS の操作を台帳の都合で止めない。卓の対応が無い・予約が 2 件ある・卓が重なるときも受けて、
 *   reviews に入れて人に見せる。
 * - POS が «前に送った値から変えた項目» だけを当てる。台帳で卓を移したあとに会計が届くと古い卓番号も
 *   一緒に来るので、そのまま当てると卓が元に戻ってしまう。
 * - 1 つの予約に伝票が複数あれば、一番遅れている伝票に合わせる（1 枚でも開いていれば来店中）。
 */
import { decideWith, runCommand, type Decision, type LedgerContext } from "./ledger/decide";
import type { LedgerCommand } from "./ledger/commands";
import type { LedgerReason } from "./ledger/reasons";
import { tableIdsOf } from "./ledger/select";
import type { LedgerState } from "./ledger/types";
import { RESERVATION_TRANSITIONS, type ReservationAction, type ReservationStatus } from "./reservationStatus";

export const TICKET_STATUSES = ["open", "paid", "closed", "void"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** POS から届く伝票の姿 */
export type TicketState = {
	/** 伝票ごとに増えていく番号。小さい番号は古い知らせとして捨てる */
	sequence: number;
	/** 店で操作した時刻（送った時刻ではない） */
	occurredMs: number;
	/** 伝票を開いた時刻。分かれば、来店の知らせが抜けていても来店の時刻が正しく残る */
	openedMs?: number | null;
	status: TicketStatus;
	posTableIds: readonly string[];
	partySize?: number | null;
	/** 省く = 台帳が卓と時刻から探す / null = 飛び込みと決まっている */
	reservationId?: string | null;
	/** 会計額。台帳は写しだけを持つ */
	totalAmount?: number | null;
};
/** 前に当てた姿（`booking.pos_tickets.last_state`） */
export type SentState = Pick<TicketState, "status" | "posTableIds" | "partySize" | "reservationId" | "totalAmount">;
export type StoredTicket = {
	lastSequence: number;
	lastHash: string;
	lastState: SentState;
	reservationId: string | null;
};

export type TicketTarget = {
	id: string;
	status: ReservationStatus;
	tableIds: readonly string[];
	partySize: number | null;
	billAmount: number | null;
	isWalkIn: boolean;
};
export type TicketLookup = {
	/** POS の卓 → 台帳の卓 */
	tableMap: Readonly<Record<string, string | undefined>>;
	/** その卓・その時刻に結べる予約。openedMs が null なら、もう帰る頃の時刻しか分からない */
	candidates: (tableIds: readonly string[], openedMs: number | null, occurredMs: number) => readonly string[];
	load: (reservationId: string) => TicketTarget | undefined;
	occupiedByOther: (tableIds: readonly string[], exceptId?: string) => boolean;
	/** 同じ予約に結び付いた、ほかの伝票（団体・分割会計） */
	siblings: (reservationId: string) => readonly SentState[];
};

export type TicketOp =
	| { op: "create_walk_in" }
	/** 結び先が変わった。前の予約を «まだ来ていない» 姿へ戻す（飛び込みなら消す） */
	| { op: "release"; reservationId: string }
	| { op: "action"; action: ReservationAction; billAmount?: number | null }
	| { op: "set_tables"; tableIds: string[]; allowOverlap: boolean }
	| { op: "set_party"; partySize: number }
	| { op: "set_bill"; billAmount: number };

export const TICKET_REVIEWS = [
	"table_not_mapped",
	"reservation_ambiguous",
	"reservation_not_found",
	"table_occupied",
	"reopen_but_table_taken",
	"not_applied",
] as const;
export type TicketReview = (typeof TICKET_REVIEWS)[number];

export type TicketPlan =
	/** 古い知らせ・同じ知らせ。何もせずに受け取ったと返す */
	| { outcome: "stale" | "duplicate" }
	/** 同じ番号で中身が違う。相手の作りの誤りなので 409 */
	| { outcome: "sequence_conflict" }
	| {
			outcome: "applied" | "needs_review";
			reviews: readonly TicketReview[];
			ops: readonly TicketOp[];
			/** 予約 ID。これから作る飛び込みは NEW_RESERVATION */
			ticket: StoredTicket;
	  };
/** これから作る飛び込みの仮の ID。applyTicket が本物に置き換える */
export const NEW_RESERVATION = "new";

type Path = Partial<Record<ReservationStatus, readonly ReservationAction[]>>;
/** 途中の知らせが抜けても、遷移表の上を順に踏んで目的の姿まで進める */
const PATHS: Readonly<Record<TicketStatus, Path>> = {
	open: {
		hold: ["confirm", "seat"],
		requested: ["confirm", "seat"],
		confirmed: ["seat"],
		paid: ["undo_pay"],
		left: ["undo_leave"],
		no_show: ["undo_no_show", "seat"],
		cancelled: ["restore", "seat"],
	},
	// 台帳でもう退店にした予約は、会計が後から届いても戻さない
	paid: {
		hold: ["confirm", "seat", "pay"],
		requested: ["confirm", "seat", "pay"],
		confirmed: ["seat", "pay"],
		seated: ["pay"],
		no_show: ["undo_no_show", "seat", "pay"],
		cancelled: ["restore", "seat", "pay"],
	},
	closed: {
		hold: ["confirm", "seat", "leave"],
		requested: ["confirm", "seat", "leave"],
		confirmed: ["seat", "leave"],
		seated: ["leave"],
		paid: ["leave"],
		no_show: ["undo_no_show", "seat", "leave"],
		cancelled: ["restore", "seat", "leave"],
	},
	void: { seated: ["undo_seat"], paid: ["undo_pay", "undo_seat"], left: ["undo_leave", "undo_seat"] },
};
/** 飛び込みの伝票の取り消しは、来店ごと無かったことにする */
const VOID_WALK_IN: Path = {
	confirmed: ["delete"],
	seated: ["delete"],
	paid: ["undo_pay", "delete"],
	left: ["undo_leave", "delete"],
};

const PROGRESS = { open: 0, paid: 1, closed: 2 } as const;
/** 伝票が複数あれば «一番遅れている伝票»。取り消した伝票は数えない */
function slowest(tickets: readonly SentState[]): TicketStatus | null {
	const live = tickets.map((ticket) => ticket.status).filter((s): s is keyof typeof PROGRESS => s !== "void");
	if (live.length > 0) return live.reduce((a, b) => (PROGRESS[b] < PROGRESS[a] ? b : a));
	return tickets.length > 0 ? "void" : null;
}

const isSameSet = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
const unique = (ids: readonly string[]) => [...new Set(ids)];

const openedMsOf = (ticket: TicketState): number | null =>
	ticket.openedMs ?? (ticket.status === "open" ? ticket.occurredMs : null);

/** 項目の並びに左右されない、伝票の姿の控え */
export function ticketHash(ticket: TicketState): string {
	return JSON.stringify([
		ticket.sequence,
		ticket.occurredMs,
		ticket.openedMs ?? null,
		ticket.status,
		ticket.posTableIds,
		ticket.partySize ?? null,
		ticket.reservationId === undefined ? "auto" : ticket.reservationId,
		ticket.totalAmount ?? null,
	]);
}

function pathFor(target: TicketTarget, now: TicketStatus): readonly ReservationAction[] {
	const path = now === "void" && target.isWalkIn ? VOID_WALK_IN[target.status] : PATHS[now][target.status];
	let at = target.status;
	for (const action of path ?? []) {
		if (!RESERVATION_TRANSITIONS[action].from.includes(at)) throw new Error(`遷移表に無い: ${at} -> ${action}`);
		at = RESERVATION_TRANSITIONS[action].to;
	}
	return path ?? [];
}

export function planTicket(stored: StoredTicket | null, incoming: TicketState, lookup: TicketLookup): TicketPlan {
	const hash = ticketHash(incoming);
	if (stored && incoming.sequence < stored.lastSequence) return { outcome: "stale" };
	if (stored && incoming.sequence === stored.lastSequence) {
		return { outcome: hash === stored.lastHash ? "duplicate" : "sequence_conflict" };
	}

	const reviews: TicketReview[] = [];
	const ops: TicketOp[] = [];
	const last = stored?.lastState;
	const mapOf = (posTableIds: readonly string[]) =>
		posTableIds.flatMap((id) => (lookup.tableMap[id] ? [lookup.tableMap[id]!] : []));
	const tableIds = unique(mapOf(incoming.posTableIds));
	const isMapped = incoming.posTableIds.every((id) => lookup.tableMap[id]);
	if (!isMapped) reviews.push("table_not_mapped");

	// 結び付け: 明示 > 前回の結び付け > 卓と時刻から 1 件に決まるとき
	const previousId = stored?.reservationId ?? null;
	let reservationId = previousId;
	const named = incoming.reservationId;
	if (named && named !== last?.reservationId) {
		if (lookup.load(named)) reservationId = named;
		else reviews.push("reservation_not_found");
	} else if (!stored && named === undefined && isMapped && tableIds.length > 0) {
		const found = lookup.candidates(tableIds, openedMsOf(incoming), incoming.occurredMs);
		if (found.length === 1) reservationId = found[0];
		else if (found.length > 1) reviews.push("reservation_ambiguous");
	}
	const isRelinked = previousId !== null && reservationId !== previousId;
	if (isRelinked) ops.push({ op: "release", reservationId: previousId });
	// 結び先が変わったら、比べる相手は無い = すべての項目を当てる
	const base = isRelinked ? undefined : last;

	let target = reservationId ? lookup.load(reservationId) : undefined;
	if (!target && incoming.status !== "void") {
		ops.push({ op: "create_walk_in" });
		target = {
			id: NEW_RESERVATION,
			status: "seated",
			tableIds: [],
			partySize: null,
			billAmount: null,
			isWalkIn: true,
		};
	}
	if (target) applyTo(target);

	const lastState: SentState = {
		status: incoming.status,
		posTableIds: incoming.posTableIds,
		partySize: incoming.partySize ?? last?.partySize,
		reservationId: named !== undefined ? named : last?.reservationId,
		totalAmount: incoming.totalAmount ?? last?.totalAmount,
	};
	return {
		outcome: reviews.length > 0 ? "needs_review" : "applied",
		reviews,
		ops,
		ticket: { lastSequence: incoming.sequence, lastHash: hash, lastState, reservationId: target?.id ?? null },
	};

	function applyTo(r: TicketTarget): void {
		const others = lookup.siblings(r.id);
		const before = slowest(base ? [...others, base] : others);
		const now = slowest([...others, incoming])!;
		// 台帳でもう退店にした予約の卓と人数は、後から届いた会計で動かさない
		const isOver = now === "void" || (r.status === "left" && now !== "open");
		if (!isOver && tableIds.length > 0 && isMapped && !isSameSet(incoming.posTableIds, base?.posTableIds ?? [])) {
			const kept = mapOf(others.flatMap((ticket) => ticket.posTableIds));
			// 予約の卓の一部で伝票を開いただけなら、残りの卓は空けない。
			// 移した・別の卓に座ったなら、実際の卓に合わせる
			const isPartOfBooking = !base && tableIds.some((id) => r.tableIds.includes(id));
			const next = unique([...(isPartOfBooking ? r.tableIds : kept), ...tableIds]);
			if (!isSameSet(next, r.tableIds)) {
				const allowOverlap = lookup.occupiedByOther(next, r.id);
				if (allowOverlap) reviews.push("table_occupied");
				ops.push({ op: "set_tables", tableIds: next, allowOverlap });
			}
		}
		const { partySize, totalAmount } = incoming;
		// 伝票が複数ある予約では、1 枚の人数が組の人数とは限らない
		if (!isOver && others.length === 0 && partySize && partySize !== base?.partySize && partySize !== r.partySize) {
			ops.push({ op: "set_party", partySize });
		}
		if (incoming.status !== "void" && typeof totalAmount === "number" && totalAmount !== base?.totalAmount) {
			// 分けて会計した組は、全部の伝票の合計
			const billAmount = others
				.filter((ticket) => ticket.status !== "void")
				.reduce((sum, ticket) => sum + (ticket.totalAmount ?? 0), totalAmount);
			if (billAmount !== r.billAmount) ops.push({ op: "set_bill", billAmount });
		}
		if (now === before) return;
		const isReopened = now === "open" && (r.status === "paid" || r.status === "left");
		if (isReopened && lookup.occupiedByOther(r.tableIds, r.id)) reviews.push("reopen_but_table_taken");
		else for (const action of pathFor(r, now)) ops.push({ op: "action", action });
	}
}

// ---- 台帳に当てる ----

/** 予約を自動で探す幅。店ごとに変えたくなったら接続の設定から渡す */
export const DEFAULT_MATCH_WINDOW = { earlyMinutes: 60, lateMinutes: 90 };

export type LedgerLookupOptions = {
	tableMap: TicketLookup["tableMap"];
	/** ほかの伝票がもう結び付いている予約 → その伝票 */
	linked: Readonly<Record<string, readonly SentState[] | undefined>>;
	window?: { earlyMinutes: number; lateMinutes: number };
};

/** 1 日ぶんの台帳から、planTicket が要る問い合わせを作る */
export function lookupOf(state: LedgerState, options: LedgerLookupOptions): TicketLookup {
	const window = options.window ?? DEFAULT_MATCH_WINDOW;
	return {
		tableMap: options.tableMap,
		candidates: (tableIds, openedMs, occurredMs) =>
			Object.values(state.reservations)
				.filter((r) => {
					const isWaiting = r.status === "confirmed" || r.status === "no_show";
					const isSeatedByHand = r.status === "seated" && !options.linked[r.id]?.length;
					const late = window.lateMinutes * 60_000;
					const isInTime =
						openedMs === null
							? r.startMs <= occurredMs && occurredMs <= r.endMs + late
							: r.startMs - window.earlyMinutes * 60_000 <= openedMs && openedMs <= r.startMs + late;
					return (
						(isWaiting || isSeatedByHand) && isInTime && tableIdsOf(state, r.id).some((id) => tableIds.includes(id))
					);
				})
				.map((r) => r.id)
				.sort(),
		load: (id) => {
			const r = state.reservations[id];
			if (!r || r.status === "deleted") return undefined;
			return {
				id,
				status: r.status,
				tableIds: tableIdsOf(state, id),
				partySize: r.partySize,
				billAmount: r.billAmount,
				isWalkIn: r.source === "walk_in" || r.source === "pos",
			};
		},
		// いま座っている客だけを見る。これから来る予約は、台帳が別の卓へ動かす。相席の卓は重なってよい
		occupiedByOther: (tableIds, exceptId) =>
			Object.values(state.reservations).some(
				(r) =>
					(r.status === "seated" || r.status === "paid") &&
					r.id !== exceptId &&
					tableIdsOf(state, r.id).some((id) => tableIds.includes(id) && !state.tables[id]?.isShared),
			),
		siblings: (id) => options.linked[id] ?? [],
	};
}

export type TicketResult =
	| Exclude<TicketPlan, { outcome: "applied" | "needs_review" }>
	| {
			outcome: "applied" | "needs_review";
			reviews: readonly TicketReview[];
			ticket: StoredTicket;
			/** いつも ok。何も変えないときは patch が空 */
			decision: Extract<Decision, { ok: true }>;
			/** 台帳が受けなかったとき（reviews に not_applied が入る） */
			reason: LedgerReason | null;
	  };

/**
 * 伝票を 1 通、台帳に当てる。ctx は actor.kind = "pos"・channel = "staff" で渡す。
 * walkIn は、飛び込みを作るときの ID と予約番号。
 */
export function applyTicket(
	state: LedgerState,
	stored: StoredTicket | null,
	incoming: TicketState,
	options: LedgerLookupOptions,
	ctx: LedgerContext,
	walkIn: { id: string; code: string },
): TicketResult {
	const plan = planTicket(stored, incoming, lookupOf(state, options));
	if (!("ops" in plan)) return plan;
	const id = plan.ticket.reservationId === NEW_RESERVATION ? walkIn.id : plan.ticket.reservationId;
	const reviews = [...plan.reviews];
	// もう起きたこと。満席でも席の種類が違っても、断らずに受けて受信箱で知らせる
	const at = (ms: number): LedgerContext => ({ ...ctx, isReplay: true, occurredMs: Math.min(ms, ctx.nowMs) });
	const report = (draft: Parameters<Parameters<typeof decideWith>[2]>[0]) => {
		if (reviews.length === 0) return;
		draft.notify("pos_match", id, { code: reviews[0], reviews, posTableIds: incoming.posTableIds });
	};
	const { entering, rest } = commandsOf(plan.ops, id, walkIn, incoming, state);
	const enter = (draft: Parameters<typeof report>[0]) => entering.forEach((command) => runCommand(draft, command));
	const finish = (draft: Parameters<typeof report>[0]) => {
		for (const command of rest) runCommand(draft, command);
		report(draft);
	};
	// 来店の知らせが抜けていた。来店は伝票を開いた時刻、会計・退店は知らせの時刻で残す
	const openedMs = incoming.openedMs ?? incoming.occurredMs;
	const decision =
		entering.length > 0 && openedMs < incoming.occurredMs
			? inOrder(decideWith(state, at(openedMs), enter), (next) => decideWith(next, at(incoming.occurredMs), finish))
			: decideWith(state, at(incoming.occurredMs), (draft) => {
					enter(draft);
					finish(draft);
				});
	if (decision.ok) {
		return {
			outcome: plan.outcome,
			reviews,
			ticket: { ...plan.ticket, reservationId: id },
			decision,
			reason: null,
		};
	}
	reviews.push("not_applied");
	const onlyReport = decideWith(state, at(incoming.occurredMs), report);
	if (!onlyReport.ok) throw new Error(`受信箱に入れられない: ${onlyReport.reason.code}`);
	return {
		outcome: "needs_review",
		reviews,
		ticket: { ...plan.ticket, reservationId: stored?.reservationId ?? null },
		decision: onlyReport,
		reason: decision.reason,
	};
}

/** 続けて 2 回判定し、1 回分の結果にまとめる */
function inOrder(first: Decision, next: (state: LedgerState) => Decision): Decision {
	if (!first.ok) return first;
	const second = next(first.state);
	if (!second.ok) return second;
	return {
		ok: true,
		state: second.state,
		patch: [...first.patch, ...second.patch],
		events: [...first.events, ...second.events],
		warnings: [...first.warnings, ...second.warnings],
	};
}

/** 来店までの段。人数や金額は、来店のあと・会計の前に当てる（取り消された予約の人数は変えられない） */
const ENTERING: ReadonlySet<ReservationAction> = new Set([
	"confirm",
	"restore",
	"undo_no_show",
	"undo_pay",
	"undo_leave",
	"seat",
]);

function commandsOf(
	ops: readonly TicketOp[],
	id: string | null,
	walkIn: { id: string; code: string },
	incoming: TicketState,
	state: LedgerState,
): { entering: LedgerCommand[]; rest: LedgerCommand[] } {
	const isNew = ops.some((op) => op.op === "create_walk_in");
	const willSeat = ops.some((op) => op.op === "action" && op.action === "seat");
	const tableIds = ops.flatMap((op) => (op.op === "set_tables" ? [op.tableIds] : []))[0];
	const before: LedgerCommand[] = [];
	const middle: LedgerCommand[] = [];
	const after: LedgerCommand[] = [];
	const action = (reservationId: string, name: ReservationAction): LedgerCommand => ({
		type: "reservation.action",
		id: reservationId,
		action: name,
		// 実際に座った卓を来店と一緒に渡す（予約の卓へ一度入れてから動かすと、空いていない卓で止まる）
		...(name === "seat" ? { tableIds, onConflict: "force" as const } : {}),
	});
	for (const op of ops) {
		if (op.op === "create_walk_in") {
			const partySize = incoming.partySize || 1;
			before.push({ type: "walk_in.seat", ...walkIn, partySize, tableIds: tableIds ?? null, onConflict: "force" });
		} else if (op.op === "release") {
			const r = state.reservations[op.reservationId];
			const isWalkIn = r?.source === "walk_in" || r?.source === "pos";
			const path = r ? ((isWalkIn ? VOID_WALK_IN : PATHS.void)[r.status] ?? []) : [];
			before.push(...path.map((name) => action(r.id, name)));
		} else if (op.op === "set_tables") {
			if (isNew || willSeat) continue;
			const move = { reservationId: id!, tableIds: op.tableIds, onConflict: "force", lock: false } as const;
			middle.push({ type: "seating.assign", ...move });
		} else if (op.op === "set_party") {
			if (!isNew) middle.push({ type: "reservation.update", id: id!, changes: { partySize: op.partySize } });
		} else if (op.op === "set_bill") {
			middle.push({ type: "reservation.update", id: id!, changes: { billAmount: op.billAmount } });
		} else (ENTERING.has(op.action) ? before : after).push(action(id!, op.action));
	}
	return { entering: before, rest: [...middle, ...after] };
}
