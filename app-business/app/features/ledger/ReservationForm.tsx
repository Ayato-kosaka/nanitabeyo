import { useT } from "../../lib/i18n";
import { Button, Sheet } from "../../ui";
import { uiMessages } from "../../ui/messages";
import { BookingFields } from "./booking/BookingFields";
import { BookingSummary } from "./booking/BookingSummary";
import { DeclineRow } from "./booking/DeclineRow";
import { bookingMessages } from "./booking/messages";
import { useNewBooking } from "./booking/useNewBooking";
import { BookingNotice } from "../messaging/BookingNotice";
import { MemoInput } from "./memo/MemoInput";
import { useBookingMemo } from "./memo/useBookingMemo";
import type { NewReservationDraft } from "./useLedgerDate";

/**
 * 電話を受けながら入れる。人数と時刻を決めた時点で «入る卓» が出て、入らないときは入れる方法をその場で出す。
 */
export function ReservationForm({
	date,
	draft,
	onClose,
	onCreated,
	onOpenReservation,
}: {
	date: string;
	draft: NewReservationDraft;
	onClose: () => void;
	onCreated: (id: string, date: string) => void;
	onOpenReservation: (id: string, date: string) => void;
}) {
	const t = useT(bookingMessages);
	const ui = useT(uiMessages);
	const { booking, memo } = useBookingMemo(useNewBooking({ ...draft, date }, { onSaved: onCreated }));
	const canSave = booking.view !== null && !booking.needsTables;
	return (
		<Sheet
			isOpen
			onClose={onClose}
			title={t("title")}
			footer={
				<>
					{canSave && <DeclineRow booking={booking} />}
					{canSave && <BookingSummary booking={booking} />}
					{canSave && <BookingNotice booking={booking} />}
					<Button size="l" onClick={onClose}>
						{ui(booking.decline.recorded ? "close" : "back")}
					</Button>
					{canSave && (
						<Button
							size="l"
							variant="primary"
							className="flex-1"
							isBusy={booking.isBusy}
							disabledReason={booking.blockedReason}
							onClick={() => void booking.save()}>
							{booking.saveLabel}
						</Button>
					)}
				</>
			}>
			<form
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					void booking.save();
				}}>
				<div className="flex flex-col gap-5">
					{!booking.needsTables && <MemoInput memo={memo} booking={booking} />}
					<BookingFields
						booking={booking}
						onOpenReservation={(id) => onOpenReservation(id, booking.date)}
						isMoreOpen={memo.result !== null}
					/>
				</div>
				{/* Enter で送れるように。見えるボタンは下に固定してある */}
				<button type="submit" className="sr-only" tabIndex={-1} aria-hidden="true">
					{booking.saveLabel}
				</button>
			</form>
		</Sheet>
	);
}
