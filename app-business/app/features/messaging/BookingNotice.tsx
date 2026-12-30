import type { MessageList } from "@shared/contracts/messaging";
import type { Reservation } from "@shared/domain/ledger/types";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useSyncStatus } from "../../offline";
import { useRead } from "../guests/request";
import { emailOf, isEmailOk, startMsOf } from "../ledger/booking/draft";
import type { NewBooking } from "../ledger/booking/useNewBooking";
import type { ReservationEdit } from "../ledger/detail/useReservationEdit";
import { deliveryMessages } from "./messages";
import { isAppGuestOf, NONE_OF } from "./resendable";

/** 登録するボタンの上に出す 1 行。通知を送信するか・どこへ送信するかを、登録の前に確認できる（#2267） */
export function BookingNotice({ booking }: { booking: NewBooking }) {
	const t = useT(deliveryMessages);
	const { connection } = useSyncStatus();
	const { view, nowMs } = booking;
	if (!view) return null;
	const isPast = startMsOf(view.state, view.draft.minute) <= nowMs;
	const to = isEmailOk(view.draft) ? emailOf(view.draft) : null;
	return (
		<Line testId="booking-notice">
			{isPast
				? t("noticePast")
				: !isEmailOk(view.draft)
					? t("noticeBadEmail")
					: to === null
						? t("noticeNoEmail")
						: t(connection === "online" ? "noticeTo" : "noticeToLater", { to })}
		</Line>
	);
}

/** 登録済みの予約の、変更を保存するボタンの上に出す 1 行。確定した予約だけ（ほかの状態では、変更の通知を送信しない） */
export function EditNotice({ row, edit, nowMs }: { row: Reservation; edit: ReservationEdit; nowMs: number }) {
	const t = useT(deliveryMessages);
	const { can } = useStore();
	const { connection } = useSyncStatus();
	const isOurs = row.source !== "walk_in" && !NONE_OF[row.source];
	const isShown = edit.isDirty && row.status === "confirmed" && isOurs;
	const messages = useRead<MessageList>("messages", "/messages", {
		query: { reservationId: row.id, limit: 50 },
		isEnabled: isShown,
	});
	if (!isShown) return null;
	const { state } = edit.target;
	const isPast = state !== null && startMsOf(state, edit.draft.minute) <= nowMs;
	const to = isEmailOk(edit.draft) ? emailOf(edit.draft) : null;
	const text = () => {
		if (isPast) return t("noticePast");
		if (!edit.isToldChange) return t("noticeSame");
		if (!can("guest:read_contact")) return t("noticeUnknown");
		if (!isEmailOk(edit.draft)) return t("noticeBadEmail");
		if (to !== null) return t(connection === "online" ? "noticeTo" : "noticeToLater", { to });
		const isAppGuest = isAppGuestOf(row, messages.data?.isAppGuest);
		return t(isAppGuest === null ? "noticeMaybeInApp" : isAppGuest ? "noticeInApp" : "noticeNoEmail");
	};
	return <Line testId="edit-notice">{text()}</Line>;
}

const Line = ({ testId, children }: { testId: string; children: string }) => (
	<p data-testid={testId} className="basis-full text-note text-ink-2 [overflow-wrap:anywhere]">
		{children}
	</p>
);
