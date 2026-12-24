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
		seat: "お通しする",
		pay: "会計済み",
		leave: "退店",
		cancel: "予約を取り消す",
		no_show: "無断キャンセル",
		delete: "誤登録として削除する",
		undo_seat: "お通しを取り消す",
		undo_pay: "会計済みを取り消す",
		undo_leave: "退店を取り消す",
		undo_no_show: "無断キャンセルを取り消す",
		restore: "取り消した予約を戻す",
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

const messages = defineMessages(
	{
		create: "{name} {party}名の予約を登録する",
		walkIn: "予約なしのお客様 {party}名をお通しする",
		update: "{name} の内容を変更する",
		move: "{name} の卓を変更する",
		unassign: "{name} の卓を未定にする",
		extend: "{name} の滞在時間を変更する",
		moveMany: "{count}組の予約をまとめて移動する",
		block: "卓の利用を停止する",
		unblock: "卓の利用を再開する",
		waitlist: "キャンセル待ちを変更する",
		day: "この日の締めの状態を変更する",
		pause: "ネット受付の停止・再開",
		inbox: "受付箱を確認済みにする",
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
