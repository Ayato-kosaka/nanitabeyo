/**
 * #2194 予約台帳への操作の判定（正本）。
 *
 *   decide(state, command, ctx) → { ok: true, patch, events, warnings, state } | { ok: false, reason }
 *
 * 【設計】
 * - サーバーも画面もお試しも、この関数の答えだけで台帳を変える。DB・時計・乱数・通信に触らない。
 * - 途中で断るときは例外（LedgerRejection）で抜け、ここで 1 回だけ返り値に直す。
 *   断った操作の変更が一部だけ残ることは、途中の台帳（Draft）を捨てるので起きない。
 */
import type { LedgerCommand } from "./commands";
import {
	acceptWaitlist,
	addToWaitlist,
	awaitDayConfirm,
	bookWaitlist,
	closeDay,
	closeWaitlist,
	freezeDay,
	notifyWaitlist,
	pauseReception,
	reopenDay,
	reopenInboxItem,
	reviewDay,
	setFreezeMode,
	setWaitlistReception,
	resolveInboxItem,
	unfreezeDay,
} from "./day";
import { moveMany } from "./bulk";
import { Draft, type LedgerContext } from "./draft";
import {
	addBlocks,
	applyPlan,
	assignTables,
	lockTables,
	removeBlocks,
	setSection,
	swapTables,
	unassignTables,
} from "./floor";
import { LedgerRejection, reject, type LedgerReason, type LedgerWarning } from "./reasons";
import {
	actOnReservation,
	createReservation,
	extendReservation,
	markReservation,
	seatWalkIn,
	updateReservation,
} from "./reservation";
import { closeSettled } from "./settled";
import type { LedgerEvent, LedgerState, PatchOp } from "./types";
import { undoBatch } from "./undo";

export type { LedgerContext } from "./draft";

export type Accepted = {
	ok: true;
	/** サーバーはこの順に SQL へ、画面は applyPatch で手元の台帳へ当てる */
	patch: readonly PatchOp[];
	/** 履歴。まとめて元に戻すときの材料にもなる */
	events: readonly LedgerEvent[];
	/** 通ったが、店の人に知らせること */
	warnings: readonly LedgerWarning[];
	/** 当てた後の台帳（applyPatch(state, patch) と同じ） */
	state: LedgerState;
};
export type Decision = Accepted | { ok: false; reason: LedgerReason };

function run(draft: Draft, command: LedgerCommand): void {
	switch (command.type) {
		case "reservation.create":
			return createReservation(draft, command);
		case "reservation.update":
			return updateReservation(draft, command);
		case "reservation.action":
			return actOnReservation(draft, command);
		case "reservation.mark":
			return markReservation(draft, command);
		case "reservation.extend":
			return extendReservation(draft, command);
		case "reservation.move_many":
			return moveMany(draft, command);
		case "seating.assign":
			return assignTables(draft, command);
		case "seating.swap":
			return swapTables(draft, command);
		case "seating.unassign":
			return unassignTables(draft, command);
		case "seating.lock":
			return lockTables(draft, command);
		case "seating.apply_plan":
			return applyPlan(draft, command);
		case "block.add":
			return addBlocks(draft, command);
		case "block.remove":
			return removeBlocks(draft, command);
		case "walk_in.seat":
			return seatWalkIn(draft, command);
		case "waitlist.add":
			return addToWaitlist(draft, command);
		case "waitlist.notify":
			return notifyWaitlist(draft, command);
		case "waitlist.accept":
			return acceptWaitlist(draft, command);
		case "waitlist.book":
			return bookWaitlist(draft, command);
		case "waitlist.close":
			return closeWaitlist(draft, command);
		case "waitlist.reception":
			return setWaitlistReception(draft, command);
		case "day.freeze":
			return freezeDay(draft, command);
		case "day.await_confirm":
			return awaitDayConfirm(draft);
		case "day.unfreeze":
			return unfreezeDay(draft);
		case "day.close":
			return closeDay(draft, command);
		case "day.reopen":
			return reopenDay(draft);
		case "day.review":
			return reviewDay(draft);
		case "day.freeze_mode":
			return setFreezeMode(draft, command);
		case "section.set":
			return setSection(draft, command);
		case "reception.pause":
			return pauseReception(draft, command);
		case "inbox.resolve":
			return resolveInboxItem(draft, command);
		case "inbox.reopen":
			return reopenInboxItem(draft, command);
		case "batch.undo":
			return undoBatch(draft, command);
		default: {
			// 型の上では来ない。新しい画面が古いサーバーへ知らない操作を送ったとき
			const unknown: never = command;
			return reject("invalid_input", { field: `type:${String((unknown as { type?: unknown }).type)}` });
		}
	}
}

/** 店の外の入口（客のページ・AI・提携サイト）から来てよい操作 */
const GUEST_COMMANDS: ReadonlySet<LedgerCommand["type"]> = new Set([
	"reservation.create",
	"reservation.update",
	"reservation.action",
	"reservation.mark",
	"waitlist.add",
	"waitlist.accept",
	"waitlist.book",
	"waitlist.close",
]);

/** 決まった操作を途中の台帳に当てる。merge.ts が «合わせてから当てる» ときにも使う */
export function decideWith(state: LedgerState, ctx: LedgerContext, work: (draft: Draft) => void): Decision {
	const draft = new Draft(state, ctx);
	try {
		work(draft);
		closeSettled(draft);
	} catch (error) {
		if (error instanceof LedgerRejection) return { ok: false, reason: error.reason };
		throw error;
	}
	return { ok: true, ...draft.finish(), warnings: draft.warnings };
}

export function decide(state: LedgerState, command: LedgerCommand, ctx: LedgerContext): Decision {
	return decideWith(state, ctx, (draft) => runCommand(draft, command));
}
export function runCommand(draft: Draft, command: LedgerCommand): void {
	if (draft.ctx.channel !== "staff" && !GUEST_COMMANDS.has(command.type)) {
		reject("invalid_input", { field: "type" });
	}
	run(draft, command);
}
