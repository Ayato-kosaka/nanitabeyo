import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerState, SeatAssignment } from "@shared/domain/ledger/types";
import { useCallback } from "react";
import { useT } from "../../lib/i18n";
import { type RefusalReason, useLedger, useReasonText, useSubmit } from "../../offline";
import { dismissToast, showToast } from "../../ui";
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
	/** サーバーが受け付けるまで待ってから知らせる。手元の台帳だけでは決められない操作（確認した席の移動）に使う */
	waitsForServer?: boolean;
	/** 断られた理由を、呼び出した画面が自分で示すとき true を返す（知らせは出さない） */
	onRefused?: (reason: RefusalReason) => boolean;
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
			const refused = result.ok && words.waitsForServer ? await ledger.refusedBy(result.mutationId) : null;
			if (refused) {
				const reason = refused.outcome?.reason;
				if (!reason || !words.onRefused?.(reason)) return false;
				// 呼び出した画面が理由と次の操作を示すので、送れなかった操作としては残さない
				dismissToast();
				void ledger.dismissRejected(refused.mutationId);
				return false;
			}
			const { state } = ledger.read(serviceDate);
			if (result.ok) {
				const warning = result.warnings[0];
				const done = typeof words.done === "function" ? state && words.done(state) : words.done;
				const message = [done, madeRoomText(command, result.mutationId, state), warning && reasonText(warning, state)]
					.filter(Boolean)
					.join("。");
				if (message) {
					showToast({ message, action: { label: t("undo"), onPress: () => void undo(result.mutationId) } });
				}
				return true;
			}
			if (words.onRefused?.(result.reason)) return false;
			const forced = result.reason.canOverride ? withOverride(command, t("overrideReason")) : null;
			const action = forced
				? { label: words.overrideLabel ?? t("forceAnyway"), onPress: () => void run(forced, words) }
				: (words.alternative?.(command, result.reason) ?? undefined);
			showToast({ message: reasonText(result.reason, state), tone: "failed", action });
			return false;
		},
		[submit, serviceDate, ledger, reasonText, madeRoomText, t, undo],
	);
	return { run, undo };
}
