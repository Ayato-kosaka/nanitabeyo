/**
 * #2194 古い台帳を見て押された操作を、いまの台帳に合わせる（正本）。
 *
 * 【設計】
 * - サーバーは届いた操作を必ず reconcile に通す。結果は 4 つ:
 *   applied  … そのまま入った
 *   merged   … 別の人の変更と両方を生かした（または、もう同じことが済んでいた）
 *   conflict … 入れられる形で入れたうえで、人が確かめることを受信箱に 1 件作った
 *   rejected … 入らなかった
 * - 原則は 3 つ。**どちらの予約も消さない**／**動かせるほうを自動で動かす**／
 *   **現実が勝つ**（いま座っている客は、データの上でも座っている）。
 * - 版（lockNo）が古いだけでは «ぶつかった» にしない。項目ごとに «直す前の値» と比べ、
 *   同じ項目を 2 人が別の値に直したときだけ人に聞く。
 */
import type { ReservationAction, ReservationStatus } from "../reservationStatus";
import {
	targetReservationId,
	type LedgerCommand,
	type ReservationChanges,
	type ReservationCreate,
	type ReservationField,
	type ReservationStatusCommand,
	type ReservationUpdate,
	type SeatingAssign,
	type WalkInSeat,
} from "./commands";
import { decide, decideWith, type Decision, type LedgerContext } from "./decide";
import { AUTO_ASSIGN_ACTOR, isSame, type Draft } from "./draft";
import { assignTables } from "./floor";
import { readMerged } from "./merged";
import { reject, type LedgerReasonCode } from "./reasons";
import { DETAIL_FIELDS, actOnReservation, updateReservation } from "./reservation";
import { tableIdsOf } from "./select";
import {
	GUEST_LINK_JOB,
	LOST_FIELD,
	PERSONAL_FIELDS,
	type InboxItem,
	type InboxKind,
	type LedgerEvent,
	type LedgerState,
	type Reservation,
} from "./types";

export const MERGE_OUTCOMES = ["applied", "merged", "conflict", "rejected"] as const;
export type MergeOutcome = (typeof MERGE_OUTCOMES)[number];

/** 何が起きたか。conflict のときは受信箱の payload.code と同じ */
export const MERGE_CODES = [
	"ok",
	"already_done",
	"not_needed",
	"fields_merged",
	"table_moved",
	"arrival_wins",
	"field_conflict",
	"table_taken",
	"table_blocked",
	"unassigned",
	"overlapped",
	"seated_without_table",
	"arrived_after_cancel",
	"arrived_after_delete",
	"fee_after_arrival",
	"cancel_after_arrival",
	"cancel_after_no_show",
	"confirm_after_cancel",
	"decline_after_confirm",
	"delete_after_arrival",
	"changed_after_end",
	"same_phone",
] as const;
export type MergeCode = (typeof MERGE_CODES)[number];

export type Reconciled = {
	outcome: MergeOutcome;
	/** 断ったときは断った理由の code */
	code: MergeCode | LedgerReasonCode;
	decision: Decision;
};

/** 受信箱に入ったら «人が確かめること» になる種類（新しい予約の知らせなどは含めない） */
const ASKS: ReadonlySet<InboxKind> = new Set(["offline_conflict", "overlap", "payment", "duplicate"]);

function settle(decision: Decision, code: MergeCode = "ok"): Reconciled {
	if (!decision.ok) return { outcome: "rejected", code: decision.reason.code, decision };
	const asked = decision.patch.flatMap((op) =>
		op.table === "inbox_items" && op.op === "insert" && ASKS.has(op.row.kind) && op.row.status === "open"
			? [op.row]
			: [],
	);
	if (asked.length > 0) {
		// 食い違いそのものを、その後始末（卓が無い等）より先に伝える
		const first: InboxItem = asked.find((item) => item.kind === "offline_conflict") ?? asked[0];
		return { outcome: "conflict", code: first.payload.code as MergeCode, decision };
	}
	return { outcome: code === "ok" ? "applied" : "merged", code, decision };
}

const nothing = (state: LedgerState, ctx: LedgerContext, code: MergeCode): Reconciled =>
	settle(
		decideWith(state, ctx, () => {}),
		code,
	);

const occurredOf = (ctx: LedgerContext) => ctx.occurredMs ?? ctx.nowMs;

export function reconcile(state: LedgerState, command: LedgerCommand, ctx: LedgerContext): Reconciled {
	const targetId = targetReservationId(command);
	const r = targetId ? state.reservations[targetId] : undefined;
	const base = "base" in command ? command.base : undefined;
	const isStale = ctx.isReplay === true || (!!r && !!base && base.lockNo !== r.lockNo);
	// 店の外で起きたことは、こちらの都合で «無かった» にできない
	const isOutside = ctx.channel !== "staff";
	const refused = r && refuseMerged(state, r, command, ctx);
	if (refused) return refused;

	switch (command.type) {
		case "reservation.update":
			return r && (isStale || isOutside) ? mergeUpdate(state, r, command, ctx) : settle(decide(state, command, ctx));
		case "reservation.action":
			return r && (isStale || isOutside) ? mergeAction(state, r, command, ctx) : settle(decide(state, command, ctx));
		case "seating.assign":
			return r && isStale ? mergeAssign(state, r, command, ctx) : settle(decide(state, command, ctx));
		case "reservation.create":
			return mergeCreate(state, command, ctx);
		case "walk_in.seat":
			return mergeWalkIn(state, command, ctx);
		default: {
			const decision = decide(state, command, ctx);
			if (decision.ok || !isStale) return settle(decision);
			const done = isAlreadyDone(command, decision.reason.code, r);
			return done ? nothing(state, ctx, done) : settle(decision);
		}
	}
}

/**
 * #2405 重複した予約の統合でキャンセルした予約に、担当者がその後の変更を保存しようとした。保存すると、残した予約に
 * 反映されないまま «保存した» と見えるので断り、残した予約を案内する。来店は «現実が勝つ» のでこれまでどおり受け、
 * 復元と誤登録の削除は、この予約そのものへの操作なので受ける
 */
function refuseMerged(
	state: LedgerState,
	r: Reservation,
	command: LedgerCommand,
	ctx: LedgerContext,
): Reconciled | null {
	const isPerson = ctx.channel === "staff" && ctx.actor.kind !== "system" && ctx.actor.kind !== AUTO_ASSIGN_ACTOR.kind;
	let kept = mergedInto(r);
	if (!kept || !isPerson) return null;
	if (command.type === "reservation.action" && OWN_ACTIONS.has(command.action)) return null;
	// 残した予約も、後で別の予約に統合していることがある
	for (let next = state.reservations[kept.id ?? ""]; next; next = state.reservations[kept.id ?? ""]) {
		const further = mergedInto(next);
		if (!further) break;
		kept = further;
	}
	const { id, code } = kept;
	return settle(decideWith(state, ctx, () => reject("merged_away", { reservationIds: id === null ? [] : [id], code })));
}
const mergedInto = (r: Reservation) => (r.status === "cancelled" ? readMerged(r.cancelReason) : null);
const OWN_ACTIONS: ReadonlySet<ReservationAction> = new Set(["seat", "pay", "leave", "restore", "delete"]);

/**
 * 続きの操作を、まとめて 1 回で当てる（連絡先を書いて、そのまま確定する）。
 * どれかが断られたら全部を断る。人に確かめることが出たら、そこで止める。
 * 操作の形に無い書き込みは、台帳の下書きを受け取る関数で渡す。
 */
export function reconcileAll(
	state: LedgerState,
	steps: readonly (LedgerCommand | ((draft: Draft) => void))[],
	ctx: LedgerContext,
): Reconciled {
	let done = nothing(state, ctx, "ok");
	for (const step of steps) {
		if (!done.decision.ok || done.outcome === "conflict") break;
		const before = done.decision;
		const next =
			typeof step === "function" ? settle(decideWith(before.state, ctx, step)) : reconcile(before.state, step, ctx);
		if (!next.decision.ok) return next;
		done = {
			outcome: next.outcome === "applied" ? done.outcome : next.outcome,
			code: next.code === "ok" ? done.code : next.code,
			decision: {
				...next.decision,
				patch: [...before.patch, ...next.decision.patch],
				events: [...before.events, ...next.decision.events],
				warnings: [...before.warnings, ...next.decision.warnings],
			},
		};
	}
	return done;
}

/** 別の端末がもう同じことを済ませていたか、もう要らなくなったか */
function isAlreadyDone(command: LedgerCommand, reason: LedgerReasonCode, r: Reservation | undefined): MergeCode | null {
	if (reason === "already_exists") return "already_done";
	if (command.type === "block.remove" && reason === "not_found") return "already_done";
	if (command.type === "waitlist.close" && reason === "waitlist_closed") return "already_done";
	if (command.type === "reservation.mark" && r && ARRIVED.has(r.status)) return "already_done";
	const isSeatOnly = command.type === "seating.unassign" || command.type === "seating.lock";
	if ((isSeatOnly || command.type === "reservation.extend") && r && reason === "not_editable") return "not_needed";
	return null;
}

// ---- 作成 ----

function mergeCreate(state: LedgerState, command: ReservationCreate, ctx: LedgerContext): Reconciled {
	if (state.reservations[command.id] && ctx.isReplay) return nothing(state, ctx, "already_done");
	const decision = decide(state, command, ctx);
	if (decision.ok || !ctx.isReplay || !TABLE_REASONS.has(decision.reason.code)) return settle(decision);
	// 先に届いたほうが卓を持つ。口で約束した予約なので、別の卓を探し、無ければ未配置で残す
	const elsewhere: ReservationCreate = { ...command, tableIds: null, lockTable: false };
	return settle(decide(state, elsewhere, ctx), "table_moved");
}
/** 選んだ卓が使えないだけで、予約そのものは受けられる理由 */
const TABLE_REASONS: ReadonlySet<LedgerReasonCode> = new Set([
	"table_occupied",
	"table_blocked",
	"table_inactive",
	"not_movable",
	"over_capacity",
	"tables_not_joinable",
]);

function mergeWalkIn(state: LedgerState, command: WalkInSeat, ctx: LedgerContext): Reconciled {
	if (state.reservations[command.id] && ctx.isReplay) return nothing(state, ctx, "already_done");
	const decision = decide(state, command, ctx);
	if (decision.ok || !ctx.isReplay || decision.reason.code !== "waitlist_closed") return settle(decision);
	return settle(decide(state, { ...command, waitlistId: null }, ctx), "fields_merged");
}

// ---- 席 ----

function mergeAssign(state: LedgerState, r: Reservation, command: SeatingAssign, ctx: LedgerContext): Reconciled {
	if (ENDED.has(r.status)) return nothing(state, ctx, "not_needed");
	const current = tableIdsOf(state, r.id);
	const seen = command.base?.values?.tableIds;
	const key = (ids: readonly string[]) => [...ids].sort().join("|");
	if (key(current) === key(command.tableIds) && (command.startMs ?? r.startMs) === r.startMs) {
		return nothing(state, ctx, "already_done");
	}
	const isBothMoved = seen !== undefined && key(seen) !== key(current);
	if (isBothMoved && isOnlyAutoMoved(r, ctx)) {
		// 選んだ卓が空いているときだけ採る。ほかの予約と重ねず、動かしもしない
		const free = decideWith(state, ctx, (draft) => assignTables(draft, { ...command, onConflict: "reject" }));
		if (free.ok) return settle(free, "fields_merged");
	}
	if (isBothMoved && !isMineLater(r, "seats", ctx)) {
		return settle(
			decideWith(state, ctx, (draft) => {
				draft.note(r.id, LOST_FIELD, { from: null, to: { tableIds: command.tableIds } });
				reportFields(draft, r.id, [{ field: "tableIds", kept: "theirs", mine: command.tableIds, theirs: current }]);
			}),
		);
	}
	const isSeated = r.status === "seated" || r.status === "paid";
	// 座っている客が移った卓は、もうその客が使っている
	const onConflict = command.onConflict ?? (isSeated && ctx.isReplay ? "force" : undefined);
	const decision = decideWith(state, ctx, (draft) => {
		assignTables(draft, { ...command, onConflict });
		if (isBothMoved) {
			reportFields(draft, r.id, [{ field: "tableIds", kept: "mine", mine: command.tableIds, theirs: current }]);
		}
	});
	const code = command.base && command.base.lockNo !== r.lockNo ? "fields_merged" : "ok";
	if (decision.ok || !ctx.isReplay || !TABLE_REASONS.has(decision.reason.code)) return settle(decision, code);
	// 移そうとした卓は、もう別の予約が持っている。いまの卓のまま、時刻だけを合わせる
	return settle(
		decideWith(state, ctx, (draft) => {
			if (command.startMs !== undefined && command.startMs !== r.startMs) {
				updateReservation(draft, { type: "reservation.update", id: r.id, changes: { startMs: command.startMs } });
			}
			draft.notify("offline_conflict", r.id, { code: "table_taken", tableIds: command.tableIds });
		}),
	);
}

// ---- 項目 ----

type FieldClash = {
	field: ReservationField | "tableIds";
	kept: "mine" | "theirs";
	mine: unknown;
	theirs: unknown;
};
const PERSONAL: ReadonlySet<string> = new Set(PERSONAL_FIELDS);

/** どちらを採ったかを受信箱に並べる。個人情報の値は入れない（値は予約と履歴のほうにある） */
function reportFields(draft: Draft, id: string, clashes: readonly FieldClash[]): void {
	draft.notify("offline_conflict", id, {
		code: "field_conflict",
		fields: clashes.map((clash) => (PERSONAL.has(clash.field) ? { field: clash.field, kept: clash.kept } : clash)),
	});
}

const touchesOf = (ctx: LedgerContext, r: Reservation, field: string) =>
	(ctx.history ?? []).filter((event) => event.entityId === r.id && event.changes[field]);

/**
 * #2364 顧客の自動の結び付けは、連絡先から推した仮の値で、だれかの選択ではない。人の変更と同じに数えると、
 * 保存が届く前に結び付けが済んだだけで、担当者が選んだ顧客を捨ててしまう
 */
const isAutoLink = ({ actor }: LedgerEvent) => actor.kind === "system" && actor.name === GUEST_LINK_JOB;

/**
 * #2393 卓を動かしたのが自動配席だけか。自動配席は、空いている卓から選んだ仮の置き場所で、だれかの選択ではない。
 * 人の変更と同じに数えると、保存が届く前に自動配席が動いただけで、担当者が選んだ卓を捨ててしまう
 */
function isOnlyAutoMoved(r: Reservation, ctx: LedgerContext): boolean {
	// 登録のときの卓は、担当者が画面で見た元の卓で、後からの変更ではない
	const touched = touchesOf(ctx, r, "seats").filter((event) => !event.changes.row);
	return touched.length > 0 && touched.every(({ actor }) => actor.kind === AUTO_ASSIGN_ACTOR.kind);
}

/** 同じ項目を直した 2 人のうち、こちらが後か */
function isMineLater(r: Reservation, field: string, ctx: LedgerContext): boolean {
	const touched = touchesOf(ctx, r, field).filter((event) => !isAutoLink(event));
	const theirs = touched.length > 0 ? Math.max(...touched.map((event) => event.occurredMs)) : r.updatedMs;
	return occurredOf(ctx) >= theirs;
}

const FIELD_IN_HISTORY: Partial<Record<ReservationField, string>> = {
	durationMinutes: "endMs",
	courses: "courseLines",
};

function currentValue(state: LedgerState, r: Reservation, field: ReservationField): unknown {
	if (field === "durationMinutes") return Math.round((r.endMs - r.startMs) / 60_000);
	if (field === "courses") return courseKeys(state.courseLines[r.id] ?? []);
	return r[field];
}
const courseKeys = (lines: readonly { courseId: string | null; quantity: number }[]) =>
	lines.map((line) => ({ courseId: line.courseId, quantity: line.quantity }));

const asList = (value: unknown): readonly string[] => (Array.isArray(value) ? (value as string[]) : []);
const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])];
const MAX_NOTE = 2000;

export type FieldMerge = { value: unknown; clash: "mine" | "theirs" | null; isDropped: boolean };

/**
 * 1 つの項目を «直す前 / いま / こちらの値» から決める。
 *
 * - アレルギー: 両方を合わせる。食い違ったときに消すほうへは倒さない
 * - メモ: 両方を続けて残す
 * - タグ: 足した分を足し、外した分だけを外す
 * - それ以外: 後の操作を採り、採らなかった値を人に見せる
 */
export function mergeField(
	field: ReservationField,
	seen: unknown,
	theirs: unknown,
	mine: unknown,
	isLater: boolean,
): FieldMerge {
	const keep = (value: unknown): FieldMerge => ({ value, clash: null, isDropped: isSame(value, theirs) });
	if (isSame(mine, theirs)) return keep(theirs);
	if (isSame(seen, theirs)) return keep(mine);
	if (field === "allergies") return keep(union(asList(theirs), asList(mine)));
	if (field === "tags") {
		const before = asList(seen);
		const kept = asList(theirs).filter((tag) => !before.includes(tag) || asList(mine).includes(tag));
		return keep(
			union(
				kept,
				asList(mine).filter((tag) => !before.includes(tag)),
			),
		);
	}
	if ((field === "staffNote" || field === "guestRequest") && theirs && mine) {
		const [a, b] = [String(theirs), String(mine)];
		const joined = a.includes(b) ? a : b.includes(a) ? b : `${a}\n${b}`;
		if (joined.length <= MAX_NOTE) return keep(joined);
	}
	if (field === "answers" && theirs && mine) {
		const [before, now, next] = [seen ?? {}, theirs, mine] as Record<string, unknown>[];
		const merged = { ...now };
		let hasClash = false;
		for (const key of Object.keys({ ...before, ...next })) {
			if (isSame(next[key], before[key])) continue;
			if (!isSame(now[key], before[key]) && !isSame(now[key], next[key])) hasClash = true;
			if (hasClash && !isLater) continue;
			if (next[key] === undefined) delete merged[key];
			else merged[key] = next[key];
		}
		if (!hasClash) return keep(merged);
		return { value: merged, clash: isLater ? "mine" : "theirs", isDropped: false };
	}
	return isLater
		? { value: mine, clash: "mine", isDropped: false }
		: { value: theirs, clash: "theirs", isDropped: true };
}

function mergeUpdate(state: LedgerState, r: Reservation, command: ReservationUpdate, ctx: LedgerContext): Reconciled {
	const isBehind = !!command.base && command.base.lockNo !== r.lockNo;
	const changes: Record<string, unknown> = {};
	const clashes: FieldClash[] = [];
	const lost: Record<string, unknown> = {};
	for (const field of Object.keys(command.changes) as ReservationField[]) {
		const mine = command.changes[field];
		if (mine === undefined) continue;
		const theirs = currentValue(state, r, field);
		const historyField = FIELD_IN_HISTORY[field] ?? field;
		const touched = touchesOf(ctx, r, historyField);
		const seenValue = command.base?.values?.[field];
		// 直す前の値が送られて来なければ履歴から補う。履歴にも無ければ «ほかの人は触っていない»
		const known =
			seenValue !== undefined
				? field === "courses"
					? courseKeys(seenValue as { courseId: string; quantity: number }[])
					: seenValue
				: touched.length > 0 && historyField === field
					? touched[0].changes[historyField].from
					: theirs;
		const seen = touched.length > 0 && touched.every(isAutoLink) ? theirs : known;
		const comparable = field === "courses" ? courseKeys(mine as { courseId: string; quantity: number }[]) : mine;
		const merged = mergeField(field, seen, theirs, comparable, isMineLater(r, historyField, ctx));
		if (merged.clash) clashes.push({ field, kept: merged.clash, mine: comparable, theirs });
		if (merged.clash === "theirs") lost[field] = comparable;
		if (!merged.isDropped) changes[field] = field === "courses" ? mine : merged.value;
	}
	const isEnded = ENDED.has(r.status);
	const scheduleFields = Object.keys(changes).filter((field) => !DETAILS.has(field));
	const isLateSchedule = isEnded && scheduleFields.length > 0;
	if (isLateSchedule) {
		for (const field of scheduleFields) {
			lost[field] = changes[field];
			delete changes[field];
		}
	}
	if (r.status === "deleted") for (const field of Object.keys(changes)) delete changes[field];
	const decision = decideWith(state, ctx, (draft) => {
		// 仮押さえは、中身が変わらなくても «まだ入力中» の知らせとして延ばす
		if (Object.keys(changes).length > 0 || r.status === "hold") {
			updateReservation(draft, { ...command, base: undefined, changes: changes as ReservationChanges });
		}
		if (Object.keys(lost).length > 0) draft.note(r.id, LOST_FIELD, { from: null, to: lost });
		if (clashes.length > 0) reportFields(draft, r.id, clashes);
		if (isLateSchedule) {
			// 取り消された・帰った予約の日時は動かさない。電話で «変えたい» と言った客かもしれないので人に渡す
			draft.notify("offline_conflict", r.id, { code: "changed_after_end", fields: scheduleFields, status: r.status });
		}
	});
	return settle(decision, isBehind ? "fields_merged" : "ok");
}
const DETAILS: ReadonlySet<string> = new Set(DETAIL_FIELDS);

// ---- 状態 ----

const ARRIVED: ReadonlySet<ReservationStatus> = new Set(["seated", "paid", "left"]);
const ENDED: ReadonlySet<ReservationStatus> = new Set(["left", "cancelled", "no_show", "deleted"]);
const RANK: Readonly<Record<ReservationStatus, number>> = {
	hold: 0,
	requested: 1,
	confirmed: 2,
	seated: 3,
	paid: 4,
	left: 5,
	cancelled: -1,
	no_show: -1,
	deleted: -1,
};
/** 来店・会計・退店。抜けている途中の段は、同じ時刻で埋める */
const STEPS: Partial<Record<ReservationAction, readonly ReservationAction[]>> = {
	seat: ["confirm", "seat"],
	pay: ["confirm", "seat", "pay"],
	leave: ["confirm", "seat", "leave"],
};
const STEP_FROM: Partial<Record<ReservationAction, ReadonlySet<ReservationStatus>>> = {
	confirm: new Set(["hold", "requested"]),
	seat: new Set(["confirmed"]),
	pay: new Set(["seated"]),
	leave: new Set(["seated", "paid"]),
};

function mergeAction(
	state: LedgerState,
	r: Reservation,
	command: ReservationStatusCommand,
	ctx: LedgerContext,
): Reconciled {
	const { action } = command;
	const { status } = r;
	const plain = () => settle(decide(state, command, ctx));
	const ask = (code: MergeCode): Reconciled =>
		settle(
			decideWith(state, ctx, (draft) =>
				draft.notify("offline_conflict", r.id, { code, by: command.cancelledBy ?? ctx.actor.kind, status }),
			),
		);

	switch (action) {
		case "seat":
		case "pay":
		case "leave":
			return arrive(state, r, command, ctx);
		case "cancel":
			if (ARRIVED.has(status)) return ask("cancel_after_arrival");
			if (status === "no_show") return ask("cancel_after_no_show");
			if (status === "cancelled" || status === "deleted") return nothing(state, ctx, "already_done");
			return plain();
		case "no_show":
			if (ARRIVED.has(status)) return nothing(state, ctx, "arrival_wins");
			if (ENDED.has(status)) return nothing(state, ctx, "already_done");
			return plain();
		case "delete":
			if (status === "deleted") return nothing(state, ctx, "already_done");
			return ARRIVED.has(status) ? ask("delete_after_arrival") : plain();
		case "submit":
			return status !== "hold" && RANK[status] > 0 ? nothing(state, ctx, "already_done") : plain();
		case "confirm":
			if (RANK[status] >= RANK.confirmed) return nothing(state, ctx, "already_done");
			return status === "cancelled" && ctx.channel === "staff" ? ask("confirm_after_cancel") : plain();
		case "decline":
			if (status === "cancelled" || status === "deleted") return nothing(state, ctx, "already_done");
			return RANK[status] >= RANK.confirmed ? ask("decline_after_confirm") : plain();
		case "restore":
		case "undo_no_show":
			return RANK[status] >= RANK.confirmed ? nothing(state, ctx, "already_done") : plain();
		case "undo_seat":
			return status === "confirmed" ? nothing(state, ctx, "already_done") : plain();
		case "undo_pay":
		case "undo_leave":
			return status === "seated" ? nothing(state, ctx, "already_done") : plain();
	}
}

/** 来店・会計・退店。目の前に客がいるので、取消済みでも «来なかった» でも来店を採る */
function arrive(state: LedgerState, r: Reservation, command: ReservationStatusCommand, ctx: LedgerContext): Reconciled {
	// 予約した本人やサイトが «来店» を送ることは無い
	if (ctx.channel !== "staff") return settle(decide(state, command, ctx));
	const target = command.action === "seat" ? "seated" : command.action === "pay" ? "paid" : "left";
	if (RANK[r.status] >= RANK[target]) return alreadyArrived(state, r, command, ctx);

	const isRevived = RANK[r.status] < 0;
	const decision = decideWith(state, ctx, (draft) => {
		if (isRevived) revive(draft, r);
		for (const step of STEPS[command.action]!) {
			const current = draft.reservation(r.id);
			if (!STEP_FROM[step]!.has(current.status)) continue;
			const isLast = step === command.action;
			actOnReservation(draft, {
				type: "reservation.action",
				id: r.id,
				action: step,
				tableIds: step === "seat" ? command.tableIds : undefined,
				onConflict: command.onConflict ?? (isRevived ? "force" : undefined),
				billAmount: isLast ? command.billAmount : undefined,
			});
		}
	});
	const isBehind = !!command.base && command.base.lockNo !== r.lockNo;
	return settle(decision, r.status === "no_show" ? "arrival_wins" : isBehind ? "fields_merged" : "ok");
}

/** 取消・来なかった・誤登録になっていた予約を、来店できる姿に戻す */
function revive(draft: Draft, r: Reservation): void {
	draft.update("reservations", r.id, {
		status: "confirmed",
		confirmedMs: r.confirmedMs ?? draft.occurredMs,
		cancelledMs: null,
		cancelledBy: null,
		cancelReason: null,
	});
	if (r.status !== "no_show") {
		const code = r.status === "deleted" ? "arrived_after_delete" : "arrived_after_cancel";
		draft.notify("offline_conflict", r.id, { code, by: r.cancelledBy, cancelledMs: r.cancelledMs });
	}
	const { paymentStatus } = r;
	if (paymentStatus !== "none" && paymentStatus !== "card_saved" && paymentStatus !== "authorized") {
		// もうキャンセル料を取った・返金した。来店したので、お金の扱いを人が決める
		draft.notify("payment", r.id, { code: "fee_after_arrival", paymentStatus });
	}
}

/** もう来店・会計・退店になっている。早いほうの時刻と、まだ無い金額だけを合わせる */
function alreadyArrived(
	state: LedgerState,
	r: Reservation,
	command: ReservationStatusCommand,
	ctx: LedgerContext,
): Reconciled {
	const at = occurredOf(ctx);
	const set: Partial<Reservation> = {};
	const clashes: FieldClash[] = [];
	if (command.action === "seat" && r.seatedMs !== null && at < r.seatedMs) {
		set.seatedMs = at;
		set.arrivedMs = Math.min(at, r.arrivedMs ?? at);
	}
	if (command.action === "pay" && r.paidMs === null) set.paidMs = Math.min(at, r.leftMs ?? at);
	const bill = command.billAmount;
	if (bill !== undefined && bill !== null && bill !== r.billAmount) {
		const isLater = r.billAmount === null || isMineLater(r, "billAmount", ctx);
		if (isLater) set.billAmount = bill;
		if (r.billAmount !== null) {
			clashes.push({ field: "billAmount", kept: isLater ? "mine" : "theirs", mine: bill, theirs: r.billAmount });
		}
	}
	const wanted = command.action === "seat" && r.status === "seated" ? command.tableIds : null;
	const current = tableIdsOf(state, r.id);
	const isElsewhere = !!wanted && wanted.length > 0 && [...wanted].sort().join() !== [...current].sort().join();
	if (isElsewhere) {
		clashes.push({ field: "tableIds", kept: "theirs", mine: wanted, theirs: current });
	}
	return settle(
		decideWith(state, ctx, (draft) => {
			if (Object.keys(set).length > 0) draft.update("reservations", r.id, set);
			if (clashes.length > 0) reportFields(draft, r.id, clashes);
		}),
		"already_done",
	);
}
