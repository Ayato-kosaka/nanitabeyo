import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { BookingFields, BookingSummary, ledgerMessages, useLedgerDate, useNewBooking } from "../../../features/ledger";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { Button, Page } from "../../../ui";

/** 1 枚の画面で予約を登録する。ホームと、上部バーの «予約を登録する» から開く */
export default function ReservationNewScreen() {
	const t = useT(ledgerMessages);
	const navigate = useNavigate();
	const { store } = useStore();
	const { date } = useLedgerDate();
	const [params] = useSearchParams();
	// 途中で ?date= が変わっても、打った内容を捨てない
	const [preset] = useState(() => {
		const numberIn = (name: string) => {
			const value = params.get(name);
			return value && /^\d{1,4}$/.test(value) ? Number(value) : null;
		};
		return { date, tableId: params.get("table"), minute: numberIn("at"), partySize: numberIn("party") };
	});
	const booking = useNewBooking(preset);
	const open = (id: string) => void navigate(`/app/${store.id}/ledger?date=${booking.date}&r=${id}`, { replace: true });
	const save = async () => {
		const id = await booking.save();
		if (id) open(id);
	};
	return (
		<Page
			title={t("newTitle")}
			backTo={{ to: `/app/${store.id}/ledger?date=${booking.date}`, label: t("backToLedger") }}>
			<form
				className="pb-24"
				onSubmit={(event) => {
					event.preventDefault();
					void save();
				}}>
				<BookingFields booking={booking} onOpenReservation={open} isWide />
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
