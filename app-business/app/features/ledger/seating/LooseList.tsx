import { proposeSeating, shortStayFor } from "@shared/domain/ledger/propose";
import { reservationsOfDay } from "@shared/domain/ledger/select";
import type { LedgerState, Reservation } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import { Button, List, Section } from "../../../ui";
import { ledgerMessages } from "../messages";
import { TablePicker } from "../TablePicker";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import { useLedgerActions } from "../useLedgerActions";
import { seatingMessages } from "./messages";

export const looseOf = (state: LedgerState): Reservation[] =>
	reservationsOfDay(state).filter((row) => row.isUnassigned && ["hold", "requested", "confirmed"].includes(row.status));

/** 卓の決まっていない予約と、自動配席の案。案は «押すまで» 当てない */
export function LooseList({ state, nowMs }: { state: LedgerState; nowMs: number }) {
	const t = useT(seatingMessages);
	const shared = useT(ledgerMessages);
	const { can } = useStore();
	const guestLabel = useGuestLabel();
	const { run } = useLedgerActions(state.serviceDate);
	const [picking, setPicking] = useState<Reservation | null>(null);
	const rows = useMemo(() => looseOf(state), [state]);
	// 案は分ごとに変わらない。毎秒の時計で組み直さない
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const proposal = useMemo(() => proposeSeating(state, minute), [state, minute]);
	if (rows.length === 0) return null;
	const moves = proposal.command?.moves ?? [];
	const placed = new Map(moves.map((move) => [move.reservationId, move.to]));
	const pushed = moves.filter((move) => move.from.length > 0);
	const time = (ms: number) => formatTime(ms, state.timeZone, state.settings.dayEndHour);
	const canWrite = can("seating:write");
	const count = moves.length - pushed.length;
	const noteOf = (row: Reservation) => {
		const to = placed.get(row.id);
		if (to) return t("proposal", { table: tableNames(state, to) });
		if (row.isPrivateHire) return t("proposalPrivate");
		const short = shortStayFor(state, row, minute);
		return [t("proposalNone"), short && t("shortStay", { n: short.durationMinutes })].filter(Boolean).join("・");
	};
	return (
		<Section title={t("loose")} description={count > 0 ? t("looseLead") : undefined}>
			<List label={t("loose")}>
				{rows.map((row) => (
					<li key={row.id} className="flex min-h-14 items-center gap-3 py-1.5 pl-2">
						<span className="w-[52px] shrink-0 font-bold">{time(row.startMs)}</span>
						<span className="min-w-0 flex-1">
							<span className="block truncate font-semibold">
								{guestLabel(row)} {shared("party", { n: row.partySize })}
							</span>
							<span className={placed.has(row.id) ? "text-note text-ink-2" : "text-note font-semibold text-warn"}>
								{noteOf(row)}
							</span>
						</span>
						{canWrite && <Button onClick={() => setPicking(row)}>{t("choose")}</Button>}
					</li>
				))}
			</List>
			{pushed.length > 0 && (
				<div>
					<p className="text-note font-semibold text-ink-3">{t("makeRoom")}</p>
					<ul className="text-note">
						{pushed.map((move) => {
							const row = state.reservations[move.reservationId]!;
							return (
								<li key={move.reservationId}>
									{time(row.startMs)} {guestLabel(row)} {tableNames(state, move.from)} → {tableNames(state, move.to)}
								</li>
							);
						})}
					</ul>
				</div>
			)}
			{canWrite && proposal.command && (
				<Button
					className="self-start max-md:w-full"
					onClick={() => void run(proposal.command!, { done: t("applyDone", { n: count }) })}>
					{t("applyAll", { n: count })}
				</Button>
			)}
			{picking && (
				<TablePicker
					state={state}
					reservation={picking}
					isOpen
					onClose={() => setPicking(null)}
					onPick={(command, picked) => {
						setPicking(null);
						void run(command, { done: shared("moved", { name: guestLabel(picking), to: tableNames(state, picked) }) });
					}}
				/>
			)}
		</Section>
	);
}
