import type { Reservation } from "@shared/domain/ledger/types";
import type { ReservationAction } from "@shared/domain/reservationStatus";
import { useCallback, useMemo, useState } from "react";
import {
	countByFilter,
	LIST_FILTERS,
	listMessages,
	needsTable,
	ReservationList,
	SeatPicker,
	useAnotherTable,
	useGuestLabel,
	useLedgerActions,
	useLedgerDate,
	useSelectedReservation,
	type ListFilter,
} from "../../../features/ledger";
import { useUnanswered } from "../../../features/messaging/useUnanswered";
import { useT } from "../../../lib/i18n";
import { useLedgerDay, useNow } from "../../../offline";
import { actionDoneMessages } from "../../../offline/commandText";
import { ChipGroup, SearchField } from "../../../ui";

/** 台帳のリスト。時刻の順に 1 件 1 行 */
export default function ListScreen() {
	const t = useT(listMessages);
	const actionDone = useT(actionDoneMessages);
	const { date, today } = useLedgerDate();
	const { state } = useLedgerDay(date);
	const nowMs = useNow();
	const [selectedId, select] = useSelectedReservation();
	const { run } = useLedgerActions(date);
	const guestLabel = useGuestLabel();
	const anotherTable = useAnotherTable();
	const unanswered = useUnanswered(date);
	const [picked, setFilter] = useState<ListFilter | null>(null);
	// 終わった日は全部が «退店» なので、最初から全部を出す
	const filter = picked ?? (date < today ? "all" : "active");
	const [query, setQuery] = useState("");
	const counts = useMemo(() => (state ? countByFilter(state) : null), [state]);
	const [seating, setSeating] = useState<Reservation | null>(null);
	const onAct = useCallback(
		(row: Reservation, key: ReservationAction) => {
			if (state && key === "seat" && needsTable(state, row)) return setSeating(row);
			void run(
				{ type: "reservation.action", id: row.id, action: key, base: { lockNo: row.lockNo } },
				{
					done: actionDone(key, { name: guestLabel(row) }),
					alternative: anotherTable(key, () => setSeating(row)),
				},
			);
		},
		[state, run, guestLabel, actionDone, anotherTable],
	);
	if (!state || !counts) return null;
	return (
		<div className="flex min-h-full flex-col bg-surface">
			<div className="flex items-center gap-3 border-b border-line px-4 py-2 max-md:flex-col max-md:items-stretch">
				<SearchField label={t("search")} value={query} onChange={setQuery} className="md:w-72" />
				<ChipGroup
					look="filter"
					label={t("filter")}
					value={query.trim() ? null : filter}
					onChange={(next) => {
						setFilter(next);
						setQuery("");
					}}
					options={LIST_FILTERS.map((key) => ({ value: key, label: `${t(key)} ${counts[key]}` }))}
					className="max-md:-mx-4 max-md:flex-nowrap max-md:overflow-x-auto max-md:px-4"
				/>
			</div>
			<ReservationList
				state={state}
				nowMs={date === today ? nowMs : null}
				filter={filter}
				query={query}
				selectedId={selectedId}
				unanswered={unanswered}
				onOpen={select}
				onAct={onAct}
				onReset={() => {
					setFilter("all");
					setQuery("");
				}}
			/>
			{seating && (
				<SeatPicker
					state={state}
					reservation={state.reservations[seating.id] ?? seating}
					isOpen
					onClose={() => setSeating(null)}
				/>
			)}
		</div>
	);
}
