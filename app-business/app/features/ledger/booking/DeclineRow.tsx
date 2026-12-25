import { useT } from "../../../lib/i18n";
import { formatMinute } from "../../../lib/time";
import { Button } from "../../../ui";
import { bookingMessages } from "./messages";
import type { NewBooking } from "./useNewBooking";

/** 受けられる時刻が無い・案内した時刻を断られたとき、1 回の操作でお断りとして記録する（#2303） */
export function DeclineRow({ decline }: { decline: NewBooking["decline"] }) {
	const t = useT(bookingMessages);
	const { target, isBusy, disabledReason, record } = decline;
	if (!target) return null;
	return (
		<div
			data-testid="decline"
			className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-y border-line py-2.5">
			<p className="min-w-0 flex-1 basis-32 text-note text-ink-2">
				{t("declineFor", { time: formatMinute(target.minute), n: target.partySize })}
			</p>
			<Button isBusy={isBusy} disabledReason={disabledReason} onClick={() => void record()}>
				{t("decline")}
			</Button>
		</div>
	);
}
