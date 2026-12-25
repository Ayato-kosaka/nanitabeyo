import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { BookingFields, BookingSummary, ledgerMessages, useLedgerDate, useNewBooking } from "../../../features/ledger";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, Page } from "../../../ui";

/** 1 枚の画面で予約を入れる。ホーム・スマホの下の «予約を入れる» から来る */
export default function ReservationNewScreen() {
	const t = useT(ledgerMessages);
	const navigate = useNavigate();
	const { store } = useStore();
	const { date } = useLedgerDate();
	const [params] = useSearchParams();
	// 途中で ?date= が変わっても、打った内容を捨てない
	const [preset] = useState(() => {
		const at = params.get("at");
		return { date, tableId: params.get("table"), minute: at && /^\d+$/.test(at) ? Number(at) : null };
	});
	const ledgerOf = (day: string) => `/app/${store.id}/ledger?date=${day}`;
	const open = (id: string, day: string) => void navigate(`${ledgerOf(day)}&r=${id}`, { replace: true });
	const booking = useNewBooking(preset, {
		onSaved: open,
		onDeclined: (day) => void navigate(ledgerOf(day), { replace: true }),
	});
	return (
		<Page title={t("newTitle")} backTo={{ to: ledgerOf(booking.date), label: t("backToLedger") }}>
			<form
				className="pb-24"
				onSubmit={(event) => {
					event.preventDefault();
					void booking.save();
				}}>
				<BookingFields booking={booking} onOpenReservation={(id) => open(id, booking.date)} isWide />
				{booking.view && !booking.needsTables && (
					<div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface px-gutter py-2.5 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)">
						<div className="min-w-0 flex-1 max-md:basis-full">
							<BookingSummary booking={booking} />
						</div>
						<Button
							type="submit"
							size="l"
							variant="primary"
							className="max-md:w-full"
							isBusy={booking.isBusy}
							disabledReason={booking.blockedReason}>
							{booking.saveLabel}
						</Button>
					</div>
				)}
			</form>
		</Page>
	);
}
