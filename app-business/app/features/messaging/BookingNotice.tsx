import { useT } from "../../lib/i18n";
import { startMsOf } from "../ledger/booking/draft";
import type { NewBooking } from "../ledger/booking/useNewBooking";
import { deliveryMessages } from "./messages";

/**
 * 登録するボタンの上に出す 1 行。通知を送信しないことと、必要な対応を、登録の前に確認できる。
 *
 * #2267 【設計】店舗の登録画面にはメールアドレスの欄が無いため、ここから登録した予約に自動の通知は送信しない
 */
export function BookingNotice({ booking }: { booking: NewBooking }) {
	const t = useT(deliveryMessages);
	const { view, nowMs } = booking;
	if (!view) return null;
	const isPast = startMsOf(view.state, view.draft.minute) <= nowMs;
	return (
		<p data-testid="booking-notice" className="basis-full px-1 text-note text-ink-2">
			{t(isPast ? "noticePast" : "noticeNoEmail")}
		</p>
	);
}
