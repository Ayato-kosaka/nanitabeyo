import type { MoveProposal } from "@shared/domain/availability";
import type { ReservationCreate } from "@shared/domain/ledger/commands";
import type { RefusalReason } from "../../../offline";

/**
 * #2302 席割りの確定後に、ほかの予約の席を移して登録する前の確認。
 *
 * 【設計】
 * - 確認を始めた時点の予約の内容（command）と案（proposal）を持ち、押したときはこの 2 つだけを送る。
 *   台帳が変わるたびに案を差し替えると、押す直前に中身が入れ替わり、見ていない移動を確認したことになる
 * - 状態が変わっていたら台帳の規則が断るので、その答えに入っている新しい案で確認をやり直す
 * - 送信した後に通信が切れたら（unanswered）、席を移したかどうかはサーバーの答えが届くまで分からない。
 *   画面を閉じずに未確定であることを示し、答えが届いたら、その内容で閉じるか確認をやり直す
 */
export type MoveReview = {
	command: ReservationCreate;
	/** 確認してもらう席の移動。席を移す必要が無くなったとき・移しても入らなくなったときは null */
	proposal: MoveProposal | null;
	/** 確認を始めた後に変わったこと。初めて開いたときは null */
	change: "taken" | "updated" | "open" | "gone" | "offline" | "unanswered" | null;
};

/**
 * どの時点で断られたか。
 * - asked: 登録を押したときの、この端末の判定
 * - sent: 席を移さずに入る時刻として送信した後（ほかの端末が、先にその席を使っていた）
 * - reviewed: 席の移動の確認から送信した後
 */
export type ReviewStage = "asked" | "sent" | "reviewed";
const CHANGE_AT = { asked: null, sent: "taken", reviewed: "updated" } as const;

/** 登録が断られた理由から、次に確認してもらう内容を決める。席の移動と関係のない理由なら null */
export function reviewOf(command: ReservationCreate, reason: RefusalReason, stage: ReviewStage): MoveReview | null {
	const plain = { ...command, confirmedMoves: undefined };
	switch (reason.code) {
		case "moves_unconfirmed":
			return { command: plain, proposal: reason.details.moveProposal, change: CHANGE_AT[stage] };
		case "moves_changed": {
			const { moveProposal, isOpen } = reason.details;
			return { command: plain, proposal: moveProposal, change: isOpen ? "open" : moveProposal ? "updated" : "gone" };
		}
		case "moves_offline":
			return { command: plain, proposal: null, change: "offline" };
		// 席を移す必要が無くなって登録し直す間に、別の予約で埋まった
		case "full":
			return stage === "reviewed" ? { command: plain, proposal: null, change: "gone" } : null;
		default:
			return null;
	}
}
