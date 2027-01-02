import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerReasonCode } from "@shared/domain/ledger/reasons";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { ReservationAction } from "@shared/domain/reservationStatus";
import { useCallback, useMemo } from "react";
import { useT } from "../../lib/i18n";
import { type RefusalReason, useNow } from "../../offline";
import { actionDoneMessages } from "../../offline/commandText";
import { ledgerMessages } from "./messages";
import { tableNames } from "./tableSet";
import { TablePicker, type TablePlan } from "./TablePicker";
import { useGuestLabel } from "./useGuestLabel";
import { useLedgerActions } from "./useLedgerActions";

/** 卓が未定の予約。着席させるには、先に卓の選択が必要 */
export const needsTable = (state: LedgerState, reservation: Reservation) =>
	(state.seats[reservation.id] ?? []).length === 0;

/**
 * 予約の卓では着席にできず、別の卓を選択すると解決する理由（前のお客様が着席中、使用を終了した卓）。
 * 使用不可の時間帯・定員・卓の組み合わせは、お客様が目の前にいるので断らず、着席にした後の通知で警告する
 */
const TABLE_REASONS: ReadonlySet<RefusalReason["code"]> = new Set<LedgerReasonCode>([
	"table_occupied",
	"table_inactive",
]);

/** 着席にできなかったときの通知に、別の卓の選択へ進むボタンを付ける */
export function useAnotherTable() {
	const t = useT(ledgerMessages);
	return useCallback(
		(key: ReservationAction, onPress: () => void) => (_: LedgerCommand, reason: RefusalReason) =>
			key === "seat" && TABLE_REASONS.has(reason.code) ? { label: t("pickTable"), onPress } : null,
		[t],
	);
}

/** 着席する卓を選択する。選択すると、そのまま着席中に変わる */
export function SeatPicker({
	state,
	reservation,
	isOpen,
	onClose,
}: {
	state: LedgerState;
	reservation: Reservation;
	isOpen: boolean;
	onClose: () => void;
}) {
	const actionDone = useT(actionDoneMessages);
	const name = useGuestLabel()(reservation);
	const { run } = useLedgerActions(state.serviceDate);
	const nowMs = useNow();
	// 着席中に変えると、現在の時刻から卓を使用する。予約の時刻の空きで判定すると、滞在中のお客様と重なる卓を案内する
	const plan = useMemo<TablePlan>(
		() => ({
			range: {
				startMs: Math.min(nowMs, reservation.startMs),
				endMs: nowMs < reservation.endMs ? reservation.endMs : nowMs + reservation.endMs - reservation.startMs,
			},
			commandFor: (tableIds) => ({
				type: "reservation.action",
				id: reservation.id,
				action: "seat",
				tableIds,
				base: { lockNo: reservation.lockNo },
			}),
		}),
		[nowMs, reservation],
	);
	const seat = (command: LedgerCommand, tableIds: readonly string[]) => {
		onClose();
		void run(command, { done: actionDone("seat", { name: `${name}（${tableNames(state, tableIds)}）` }) });
	};
	return (
		<TablePicker state={state} reservation={reservation} plan={plan} isOpen={isOpen} onClose={onClose} onPick={seat} />
	);
}
