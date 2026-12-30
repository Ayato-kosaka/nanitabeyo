import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
	BookingFields,
	BookingSummary,
	ledgerMessages,
	MemoInput,
	useBookingMemo,
	useLedgerDate,
	useNewBooking,
} from "../../../features/ledger";
import { BookingNotice } from "../../../features/messaging/BookingNotice";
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
	const { booking, memo } = useBookingMemo(useNewBooking(preset));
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
				{!booking.needsTables && (
					<div className="mb-5 max-w-3xl">
						<MemoInput memo={memo} booking={booking} />
					</div>
				)}
				<BookingFields booking={booking} onOpenReservation={open} isWide />
				{booking.view && !booking.needsTables && (
					<div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface px-gutter py-2.5 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)">
						<div className="min-w-0 flex-1 max-md:basis-full">
							<BookingSummary booking={booking} />
							<BookingNotice booking={booking} />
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
