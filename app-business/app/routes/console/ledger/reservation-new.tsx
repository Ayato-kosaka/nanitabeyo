import type { ReservationCreate } from "@shared/domain/ledger/commands";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
	BookingFields,
	BookingSummary,
	DeclineRow,
	ledgerMessages,
	MemoInput,
	useBookingMemo,
	useLedgerDate,
	useNewBooking,
} from "../../../features/ledger";
import { BookingNotice } from "../../../features/messaging/BookingNotice";
import { useExternalStore } from "../../../lib/externalStore";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { useLedger, type QueueItem } from "../../../offline";
import { Button, Page, trackActionBar } from "../../../ui";

/**
 * 1 枚の画面で予約を入れる。ホーム・スマホの下の «予約を入れる» から来る。
 * ?retry= は、サーバーに断られた登録のやり直し。端末に残してある内容を引き継ぐ。
 */
export default function ReservationNewScreen() {
	const [params] = useSearchParams();
	const retryId = params.get("retry");
	const rejected = useExternalStore(useLedger().rejected);
	const found = rejected.find((item) => item.mutationId === retryId) ?? null;
	// 読み直した直後は、端末に残した操作をまだ読み込んでいない。登録し終えると一覧から消えるので、見つけた内容を持ち続ける
	const [retry, setRetry] = useState<QueueItem | null>(found);
	if (found && found.mutationId !== retry?.mutationId) setRetry(found);
	return <BookingScreen key={retry?.mutationId ?? "new"} retry={retry} />;
}

const createOf = (item: QueueItem | null): ReservationCreate | null =>
	item?.command.type === "reservation.create" ? item.command : null;

function BookingScreen({ retry }: { retry: QueueItem | null }) {
	const t = useT(ledgerMessages);
	const navigate = useNavigate();
	const ledger = useLedger();
	const { store } = useStore();
	const { date } = useLedgerDate();
	const [params] = useSearchParams();
	// 途中で ?date= が変わっても、打った内容を捨てない
	const [preset] = useState(() => {
		const command = createOf(retry);
		if (command) {
			const { serviceDate, minute } = toServiceTime(new Date(command.startMs), store.timeZone, store.dayEndHour);
			return { date: serviceDate, tableId: null, minute, retry: command };
		}
		const at = params.get("at");
		return { date, tableId: params.get("table"), minute: at && /^\d+$/.test(at) ? Number(at) : null };
	});
	const ledgerOf = (day: string) => `/app/${store.id}/ledger?date=${day}`;
	const open = (id: string, day: string) => void navigate(`${ledgerOf(day)}&r=${id}`, { replace: true });
	const { booking, memo } = useBookingMemo(
		useNewBooking(preset, {
			onSaved: (id, day) => {
				if (retry) void ledger.dismissRejected(retry.mutationId);
				open(id, day);
			},
		}),
	);
	return (
		<Page title={t("newTitle")} backTo={{ to: ledgerOf(booking.date), label: t("backToLedger") }}>
			<form
				className="pb-[calc(var(--action-bar-h,72px)+24px)]"
				onSubmit={(event) => {
					event.preventDefault();
					void booking.save();
				}}>
				{!booking.needsTables && (
					<div className="mb-5 max-w-3xl">
						<MemoInput memo={memo} booking={booking} />
					</div>
				)}
				<BookingFields booking={booking} onOpenReservation={(id) => open(id, booking.date)} isWide />
				{booking.view && !booking.needsTables && (
					<div
						ref={trackActionBar}
						className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-surface px-gutter py-2.5 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)">
						<DeclineRow booking={booking} />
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
