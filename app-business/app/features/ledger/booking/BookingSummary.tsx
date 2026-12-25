import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatMinute } from "../../../lib/time";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { bookingMessages } from "./messages";
import { proposalOf } from "./placement";
import type { NewBooking } from "./useNewBooking";

/** ボタンのすぐ上に置く復唱の 1 行。上へ送らなくても «何を入れるか» が読める */
export function BookingSummary({ booking }: { booking: NewBooking }) {
	const t = useT(bookingMessages);
	const ledger = useT(ledgerMessages);
	const locale = useLocale();
	const { view } = booking;
	if (!view) return null;
	const proposal = proposalOf(view.preview);
	return (
		<p data-testid="booking-summary" className="flex basis-full flex-wrap gap-x-3 px-1 font-semibold">
			<span>
				{t("summary", {
					date: formatDate(booking.date, locale),
					time: formatMinute(view.draft.minute),
					n: view.draft.partySize,
				})}
			</span>
			<span>
				{proposal
					? t("summaryMoves", { table: tableNames(view.state, proposal.tableIds) })
					: tableNames(view.state, view.seatedAt) || ledger("unassigned")}
			</span>
		</p>
	);
}
