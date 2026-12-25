import type { LedgerCommand } from "@shared/domain/ledger/commands";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useT } from "../../lib/i18n";
import { actionMessages } from "../../offline/commandText";
import { tableNames } from "./tableSet";
import { TablePicker } from "./TablePicker";
import { useGuestLabel } from "./useGuestLabel";
import { useLedgerActions } from "./useLedgerActions";

/** 卓が未定の予約。お通しするには、先に卓の選択が必要 */
export const needsTable = (state: LedgerState, reservation: Reservation) =>
	(state.seats[reservation.id] ?? []).length === 0;

/** 卓が未定の予約をお通しするときに、卓を選択してもらう。選択すると、そのままお通しする */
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
	const action = useT(actionMessages);
	const name = useGuestLabel()(reservation);
	const { run } = useLedgerActions(state.serviceDate);
	const seat = (picked: LedgerCommand, tableIds: readonly string[]) => {
		onClose();
		void run(
			{
				type: "reservation.action",
				id: reservation.id,
				action: "seat",
				tableIds,
				...(picked.type === "seating.assign" && picked.onConflict ? { onConflict: picked.onConflict } : {}),
				base: { lockNo: reservation.lockNo },
			},
			{ done: `${name}: ${action("seat")}（${tableNames(state, tableIds)}）` },
		);
	};
	return <TablePicker state={state} reservation={reservation} isOpen={isOpen} onClose={onClose} onPick={seat} />;
}
