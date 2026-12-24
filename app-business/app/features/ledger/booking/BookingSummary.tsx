import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatMinute } from "../../../lib/time";
import { ledgerMessages } from "../messages";
import { tableNames } from "../tableSet";
import { bookingMessages } from "./messages";
import type { NewBooking } from "./useNewBooking";

/** ボタンのすぐ上に置く復唱の 1 行。上へ送らなくても «何を入れるか» が読める */
export function BookingSummary({ booking }: { booking: NewBooking }) {
	const t = useT(bookingMessages);
	const ledger = useT(ledgerMessages);
	const locale = useLocale();
	const { view } = booking;
	if (!view) return null;
	return (
		<p data-testid="booking-summary" className="basis-full px-1 font-semibold">
			{t("summary", {
				date: formatDate(booking.date, locale),
				time: formatMinute(view.draft.minute),
				n: view.draft.partySize,
			})}
			<span className="ml-3">{tableNames(view.state, view.seatedAt) || ledger("unassigned")}</span>
		</p>
	);
}
