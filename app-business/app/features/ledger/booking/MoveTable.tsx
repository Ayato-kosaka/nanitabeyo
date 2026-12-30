import type { ProposedMove } from "@shared/domain/availability";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useT } from "../../../lib/i18n";
import { formatTime } from "../../../lib/time";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { useGuestLabel } from "../useGuestLabel";
import { bookingMessages } from "./messages";

/** 席を移す予約と、移す前後の卓。来店の早い順（#2302） */
export function MoveTable({ state, moves }: { state: LedgerState; moves: readonly ProposedMove[] }) {
	const t = useT(bookingMessages);
	const shared = useT(ledgerMessages);
	const guestLabel = useGuestLabel();
	return (
		<table data-testid="moves" className="w-full text-left text-body text-ink tabular-nums">
			<thead className="text-sub text-ink-2">
				<tr>
					{(["moveTime", "moveGuest", "moveFrom", "moveTo"] as const).map((key) => (
						<th key={key} scope="col" className="py-1 pr-3 font-semibold whitespace-nowrap last:pr-0">
							{t(key)}
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				{[...moves]
					.sort((a, b) => a.startMs - b.startMs)
					.map(({ reservationId, startMs, partySize, from, to }) => (
						<tr key={reservationId} className="border-t border-line-strong align-top">
							<td className="py-1.5 pr-3 whitespace-nowrap">
								{formatTime(startMs, state.timeZone, state.settings.dayEndHour)}
							</td>
							<td className="w-full py-1.5 pr-3">
								{guestLabel(state.reservations[reservationId] ?? { guestName: null })}{" "}
								<span className="whitespace-nowrap">{shared("party", { n: partySize })}</span>
							</td>
							<td className="py-1.5 pr-3 whitespace-nowrap">{tableNames(state, from)}</td>
							<td className="py-1.5 font-bold whitespace-nowrap">{tableNames(state, to)}</td>
						</tr>
					))}
			</tbody>
		</table>
	);
}
