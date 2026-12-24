import type { GuestBookingPage } from "@shared/contracts/guestBooking";
import { useGuestFormat, useGuestT } from "./format";
import { CallLink } from "./GuestStates";

/** 予約を受けていない・一時的に止めている店。行き止まりにせず、電話を出す */
export function BookingClosed({ page }: { page: GuestBookingPage }) {
	const t = useGuestT();
	const { dateTime } = useGuestFormat();
	const isPaused = page.state === "paused";
	return (
		<div className="flex flex-col gap-4 pt-6">
			<div className="flex flex-col gap-1">
				<p className="font-semibold text-ink-2">{page.storeName}</p>
				<h1 className="text-title leading-title font-bold">{t(isPaused ? "pausedTitle" : "offTitle")}</h1>
			</div>
			<p className="text-ink-2">
				{!isPaused
					? t("offBody")
					: page.pausedUntilMs !== null
						? t("pausedUntil", { time: dateTime(page.pausedUntilMs, page.timeZone) })
						: t("pausedBody")}
			</p>
			{page.storePhone && <CallLink phone={page.storePhone} isMain />}
		</div>
	);
}
