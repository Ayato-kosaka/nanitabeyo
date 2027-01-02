import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { targetReservationId } from "@shared/domain/ledger/commands";
import type { LedgerState } from "@shared/domain/ledger/types";
import type { ReservationAction } from "@shared/domain/reservationStatus";
import { useCallback } from "react";
import { defineMessages, useT } from "../lib/i18n";

/** 予約に対して押すボタンの名前。詳細・一覧・フロア・知らせで同じ言葉を使う */
export const actionMessages = defineMessages<ReservationAction>(
	{
		submit: "承認待ちにする",
		confirm: "承認する",
		decline: "お断りする",
		seat: "着席する",
		pay: "会計済みにする",
		leave: "退店する",
		cancel: "予約をキャンセルする",
		no_show: "無断キャンセルにする",
		delete: "誤登録として削除する",
		undo_seat: "着席を取り消す",
		undo_pay: "会計済みを取り消す",
		undo_leave: "退店を取り消す",
		undo_no_show: "無断キャンセルを取り消す",
		restore: "キャンセルを取り消す",
	},
	{
		confirm: "Accept",
		decline: "Decline",
		seat: "Seat",
		pay: "Paid",
		leave: "Left",
		cancel: "Cancel",
		no_show: "No-show",
	},
);

/** 操作が終わったときの知らせ。ボタンの名前のままでは、押す前か終わった後かが分からない */
export const actionDoneMessages = defineMessages<ReservationAction>(
	{
		submit: "{name}の予約を承認待ちに変更しました",
		confirm: "{name}の予約を承認しました",
		decline: "{name}の予約をお断りしました",
		seat: "{name}を着席中に変更しました",
		pay: "{name}を会計済みに変更しました",
		leave: "{name}の退店を登録しました",
		cancel: "{name}の予約をキャンセルしました",
		no_show: "{name}を無断キャンセルとして登録しました",
		delete: "{name}の予約を削除しました",
		undo_seat: "{name}の着席を取り消しました",
		undo_pay: "{name}の会計済みを取り消しました",
		undo_leave: "{name}の退店を取り消しました",
		undo_no_show: "{name}の無断キャンセルを取り消しました",
		restore: "{name}のキャンセルを取り消しました",
	},
	{
		confirm: "Booking for {name} accepted",
		decline: "Booking for {name} declined",
		seat: "{name} seated",
		pay: "{name} marked as paid",
		leave: "{name} marked as left",
		cancel: "Booking for {name} cancelled",
		no_show: "{name} marked as a no-show",
	},
);

const messages = defineMessages(
	{
		create: "{name} {party}名の予約を登録する",
		walkIn: "ウォークイン {party}名を登録する",
		update: "{name} の内容を変更する",
		move: "{name} の卓を変更する",
		unassign: "{name} を未配席に変更する",
		extend: "{name} の滞在時間を変更する",
		moveMany: "{count}組の予約を一括で移動する",
		block: "卓をブロックする",
		unblock: "ブロックを解除する",
		waitlist: "キャンセル待ちを変更する",
		day: "この日の配席の確定を変更する",
		pause: "ネット予約の受付停止・再開",
		inbox: "受付管理を確認済みにする",
		undo: "直前の操作を元に戻す",
		action: "{name}: {action}",
		unnamed: "お名前なし",
	},
	{},
);

/** 操作 1 件を «何をしたか» の 1 文にする */
export function useCommandText(): (command: LedgerCommand, state: LedgerState | null) => string {
	const t = useT(messages);
	const action = useT(actionMessages);
	return useCallback(
		(command, state) => {
			const id = targetReservationId(command);
			const name = (id && state?.reservations[id]?.guestName) || t("unnamed");
			switch (command.type) {
				case "reservation.create":
					return t("create", { name: command.details?.guestName ?? t("unnamed"), party: command.partySize });
				case "walk_in.seat":
					return t("walkIn", { party: command.partySize });
				case "reservation.action":
					return t("action", { name, action: action(command.action) });
				case "reservation.update":
				case "reservation.mark":
					return t("update", { name });
				case "reservation.extend":
					return t("extend", { name });
				case "reservation.move_many":
					return t("moveMany", { count: command.moves.length });
				case "seating.assign":
				case "seating.swap":
				case "seating.lock":
				case "seating.apply_plan":
					return t("move", { name });
				case "seating.unassign":
					return t("unassign", { name });
				case "block.add":
					return t("block");
				case "block.remove":
					return t("unblock");
				case "waitlist.accept":
				case "waitlist.add":
				case "waitlist.book":
				case "waitlist.close":
				case "waitlist.notify":
					return t("waitlist");
				case "reception.pause":
				case "waitlist.reception":
					return t("pause");
				case "inbox.reopen":
				case "inbox.resolve":
					return t("inbox");
				case "batch.undo":
					return t("undo");
				default:
					return t("day");
			}
		},
		[t, action],
	);
}
