import { useT } from "../../../lib/i18n";
import { formatMinute } from "../../../lib/time";
import { Button } from "../../../ui";
import { bookingMessages } from "./messages";
import type { NewBooking } from "./useNewBooking";

/**
 * 受けられる時刻が無い・案内した時刻を断られたとき、1 回の操作でお断りとして記録する（#2303）。
 * 登録のボタンと同じ固定欄に置く。満席の時刻が並ぶ日は入力欄が長くなり、入力欄の中では画面の外に出る。
 */
export function DeclineRow({ booking: { decline } }: { booking: NewBooking }) {
	const t = useT(bookingMessages);
	const { target, recorded, isBusy, failure, disabledReason, record, cancel } = decline;
	const shown = recorded ?? target;
	if (!shown) return null;
	const words = { time: formatMinute(shown.minute), n: shown.partySize };
	return (
		<div
			data-testid="decline"
			className="flex min-w-0 basis-full flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line pb-2.5">
			<div role="status" className="min-w-0 flex-1 basis-32 text-note text-ink-2">
				{recorded && <p className="font-semibold text-ink">{t("declined", words)}</p>}
				{failure ? (
					<p className="font-semibold text-danger">{t(failure)}</p>
				) : (
					<p>{t(recorded ? (recorded.isFull ? "declinedNext" : "declinedOther") : "declineNote")}</p>
				)}
			</div>
			{recorded ? (
				<Button variant="quiet" isBusy={isBusy} disabledReason={disabledReason} onClick={() => void cancel()}>
					{t("declineCancel")}
				</Button>
			) : (
				<Button isBusy={isBusy} disabledReason={disabledReason} onClick={() => void record()}>
					{t("decline", words)}
				</Button>
			)}
		</div>
	);
}
