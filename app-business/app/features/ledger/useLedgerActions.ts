import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerState, SeatAssignment } from "@shared/domain/ledger/types";
import { useCallback } from "react";
import { useT } from "../../lib/i18n";
import { type RefusalReason, useLedger, useReasonText, useSubmit } from "../../offline";
import { showToast } from "../../ui";
import { ledgerMessages } from "./messages";
import { tableNames } from "./tableSet";
import { useGuestLabel } from "./useGuestLabel";

type Words = {
	/** 終わったときの 1 文。省くと何も出さない（画面が変わったことで分かるとき）。関数なら、終わったあとの台帳から書く */
	done?: string | ((after: LedgerState) => string);
	/** 断られたときに 「確認のうえ実行する」 を出す（canOverride の理由だけ） */
	overrideLabel?: string;
	/** 断られたときの代わりの手。null なら出さない */
	alternative?: (command: LedgerCommand, reason: RefusalReason) => { label: string; onPress: () => void } | null;
	/**
	 * サーバーの答えを待ってから知らせる。手元の台帳だけでは決められない操作（席割りの確定後の登録）に使う。
	 * 返り値は、答えが届いたときに押した画面がまだ開いているか。閉じていたら、断られた操作を一覧に残す
	 */
	waitsForServer?: () => boolean;
	/** 断られた理由を、呼び出した画面が自分で示すとき true を返す（知らせは出さない） */
	onRefused?: (reason: RefusalReason) => boolean;
	/** waitsForServer の間に通信が切れ、受け付けられたかが分からない。画面は未確定であることを示す。答えが届くまで run は続く */
	onUnanswered?: () => void;
};

/** 理由を付けて押し直す形にする。押し直せない操作は null */
export function withOverride(command: LedgerCommand, reason: string): LedgerCommand | null {
	switch (command.type) {
		case "reservation.create":
		case "seating.assign":
		case "seating.swap":
		case "walk_in.seat":
		case "reservation.move_many":
			return { ...command, override: reason };
		case "reservation.update":
			return { ...command, override: reason };
		default:
			return null;
	}
}

const isBooking = ({ type }: LedgerCommand) => type === "reservation.create" || type === "waitlist.book";

/**
 * 台帳を変えて、結果を知らせる（«元に戻す» つき / できない理由と次の一手つき）。
 * 画面から台帳を変えるときは、原則これを使う。返り値は入ったかどうか。
 */
export function useLedgerActions(serviceDate: string) {
	const ledger = useLedger();
	const submit = useSubmit();
	const reasonText = useReasonText();
	const t = useT(ledgerMessages);
	const guestLabel = useGuestLabel();

	/** 席を空けるために動いた予約。«だれがどこへ» を言わないと、勝手に動いたように見える */
	const madeRoomText = useCallback(
		(command: LedgerCommand, mutationId: string, state: LedgerState | null): string =>
			ledger
				.eventsOf(mutationId)
				// 確認して登録した移動はスタッフの操作として残る（#2302）。新しい予約の登録で移るのは、必ずほかの予約
				.filter(({ kind, actor }) => kind === "table_moved" && (actor.kind === "auto_assign" || isBooking(command)))
				.slice(0, 2)
				.map((event) => {
					const row = state?.reservations[event.entityId];
					const change = event.changes.seats as { from: SeatAssignment[]; to: SeatAssignment[] } | undefined;
					if (!state || !row || !change) return "";
					const names = (seats: SeatAssignment[]) =>
						tableNames(
							state,
							seats.map((seat) => seat.tableId),
						) || t("unassigned");
					return t("madeRoom", { name: guestLabel(row), from: names(change.from), to: names(change.to) });
				})
				.filter(Boolean)
				.join("。"),
		[ledger, t, guestLabel],
	);

	const undo = useCallback(
		async (batchId: string) => {
			const result = await submit({ type: "batch.undo", batchId }, serviceDate);
			if (!result) return;
			showToast(
				result.ok
					? { message: t("undone") }
					: { message: reasonText(result.reason, ledger.read(serviceDate).state), tone: "failed" },
			);
		},
		[submit, serviceDate, t, reasonText, ledger],
	);

	const run = useCallback(
		async (command: LedgerCommand, words: Words = {}): Promise<boolean> => {
			const result = await submit(command, serviceDate);
			if (!result) return false;
			const explain = (reason: RefusalReason) => {
				if (words.onRefused?.(reason)) return;
				const forced = reason.canOverride ? withOverride(command, t("overrideReason")) : null;
				const action = forced
					? { label: words.overrideLabel ?? t("forceAnyway"), onPress: () => void run(forced, words) }
					: (words.alternative?.(command, reason) ?? undefined);
				showToast({ message: reasonText(reason, ledger.read(serviceDate).state), tone: "failed", action });
			};
			if (!result.ok) {
				explain(result.reason);
				return false;
			}
			const { waitsForServer: isStillOpen } = words;
			if (isStillOpen) {
				let isLate = false;
				const isRefused = await ledger.isRefused(result.mutationId, {
					tell: ({ outcome }) => {
						if (!outcome?.reason || !isStillOpen()) return false;
						explain(outcome.reason);
						return true;
					},
					onUnanswered: () => {
						isLate = true;
						words.onUnanswered?.();
					},
				});
				if (isRefused) return false;
				// 接続の回復後に席が変わった予約は、台帳の上部の帯が示す。元の内容で完了を通知しない
				const isChanged = ledger.returned.get().some(({ mutationId }) => mutationId === result.mutationId);
				if (isLate && (isChanged || !isStillOpen())) return true;
			}
			const { state } = ledger.read(serviceDate);
			const warning = result.warnings[0];
			const done = typeof words.done === "function" ? state && words.done(state) : words.done;
			const message = [done, madeRoomText(command, result.mutationId, state), warning && reasonText(warning, state)]
				.filter(Boolean)
				.join("。");
			if (message) {
				showToast({ message, action: { label: t("undo"), onPress: () => void undo(result.mutationId) } });
			}
			return true;
		},
		[submit, serviceDate, ledger, reasonText, madeRoomText, t, undo],
	);
	return { run, undo };
}
