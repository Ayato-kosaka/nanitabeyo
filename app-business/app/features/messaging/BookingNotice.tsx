import type { MessageSettings } from "@shared/contracts/messaging";
import { isTextable } from "@shared/domain/messaging";
import { useT } from "../../lib/i18n";
import { formatPhone, toE164 } from "../../lib/phone";
import { startMsOf } from "../ledger/booking/draft";
import type { NewBooking } from "../ledger/booking/useNewBooking";
import { useRead } from "../guests/request";
import { deliveryMessages } from "./messages";

/** 登録するボタンの上に出す 1 行。登録すると通知を送信するか・どの宛先に送信するかを、登録の前に確認できる */
export function BookingNotice({ booking }: { booking: NewBooking }) {
	const t = useT(deliveryMessages);
	const settings = useRead<MessageSettings>("messages", "/messages/templates");
	const { view, nowMs } = booking;
	if (!view) return null;
	const { phone, minute } = view.draft;
	const phoneE164 = toE164(phone);
	// 店舗の登録画面にはメールアドレスの欄が無いため、宛先は携帯電話だけになる
	const reason =
		startMsOf(view.state, minute) <= nowMs
			? "reasonPast"
			: phoneE164 === null
				? "reasonNoPhone"
				: isTextable(phoneE164)
					? null
					: "reasonNotMobile";
	return (
		<p data-testid="booking-notice" className="basis-full px-1 text-note text-ink-2">
			{reason
				? t("noticeNone", { reason: t(reason) })
				: t(settings.data?.practiceChannels.includes("sms") ? "noticeSmsPractice" : "noticeSms", {
						to: formatPhone(phoneE164!),
					})}
		</p>
	);
}
