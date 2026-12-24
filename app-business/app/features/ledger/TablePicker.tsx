import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import type { LedgerCommand } from "@shared/domain/ledger/commands";
import { useMemo } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { useLedger, useReasonText } from "../../offline";
import { Dialog } from "../../ui";
import { ledgerMessages } from "./messages";
import { tableNames, tableSetFor } from "./tableSet";
import { useGuestLabel } from "./useGuestLabel";

/** 指で動かす代わりに、一覧から卓を選ぶ。キーボード・読み上げ・手袋の手でも同じことができる */
export function TablePicker({
	state,
	reservation,
	isOpen,
	onClose,
	onPick,
}: {
	state: LedgerState;
	reservation: Reservation;
	isOpen: boolean;
	onClose: () => void;
	onPick: (command: LedgerCommand, tableIds: readonly string[]) => void;
}) {
	const t = useT(ledgerMessages);
	const name = useGuestLabel()(reservation);
	return (
		<Dialog isOpen={isOpen} onClose={onClose} title={t("chooseTable", { name })}>
			{isOpen && <Choices state={state} reservation={reservation} onPick={onPick} />}
		</Dialog>
	);
}

function Choices({
	state,
	reservation,
	onPick,
}: {
	state: LedgerState;
	reservation: Reservation;
	onPick: (command: LedgerCommand, tableIds: readonly string[]) => void;
}) {
	const t = useT(ledgerMessages);
	const reasonText = useReasonText();
	const ledger = useLedger();
	const current = useMemo(
		() => (state.seats[reservation.id] ?? []).map((seat) => seat.tableId),
		[state, reservation.id],
	);
	const choices = useMemo(() => {
		const range = { startMs: reservation.startMs, endMs: reservation.endMs };
		const seen = new Set<string>();
		return Object.values(state.tables)
			.filter((table) => table.isActive)
			.sort((a, b) => a.sortOrder - b.sortOrder)
			.flatMap((table) => {
				const tableIds = tableSetFor(state, table.id, reservation.partySize, range, reservation.id);
				const key = [...tableIds].sort().join("|");
				if (seen.has(key)) return [];
				seen.add(key);
				const isCurrent = key === [...current].sort().join("|");
				const command: LedgerCommand = {
					type: "seating.assign",
					reservationId: reservation.id,
					tableIds,
					base: { lockNo: reservation.lockNo },
				};
				const result = ledger.preview(command, state.serviceDate);
				return [{ key, tableIds, command, isCurrent, isOpen: result.ok, reason: result.ok ? null : result.reason }];
			})
			.sort((a, b) => Number(b.isOpen) - Number(a.isOpen));
	}, [state, reservation, current, ledger]);
	return (
		<ul className="-mx-2 divide-y divide-line">
			{choices.map((choice) => (
				<li key={choice.key}>
					<button
						type="button"
						disabled={choice.isCurrent}
						onClick={() => onPick(choice.command, choice.tableIds)}
						className={cx(
							"flex min-h-14 w-full items-center gap-3 px-2 py-2 text-left hover-fine:bg-surface-2",
							choice.isCurrent && "bg-surface-2",
						)}>
						<span className={cx("w-24 shrink-0 font-bold", !choice.isOpen && "font-normal text-ink-3")}>
							{tableNames(state, choice.tableIds)}
						</span>
						<span className="min-w-0 flex-1 text-note text-ink-3">
							{choice.isCurrent
								? t("current")
								: choice.reason
									? reasonText(choice.reason, state, { omitsTables: true })
									: t("party", {
											n: choice.tableIds.reduce((sum, id) => sum + (state.tables[id]?.maxParty ?? 0), 0),
										})}
						</span>
					</button>
				</li>
			))}
		</ul>
	);
}
