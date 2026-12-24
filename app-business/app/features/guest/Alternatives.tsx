import type { GuestAlternatives } from "@shared/contracts/guestBooking";
import { bookingLinkPath } from "@shared/domain/guestBooking";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useGuestFormat, useGuestT } from "./format";
import { SlotButton, slotGridClass } from "./TimePicker";

function Group({ title, children }: { title: string; children: ReactNode }) {
	return (
		<div role="group" aria-label={title} className="flex flex-col gap-2">
			<p className="font-semibold">{title}</p>
			{children}
		</div>
	);
}

/** 選んだ時刻に入れないときの案。近いものから: 同じ日 → 席を変える → ほかの日 → 系列の店 */
export function Alternatives({
	alternatives,
	busyMs,
	date,
	partySize,
	fromStoreId,
	onPickTime,
	onPickDay,
	onPickSeat,
}: {
	alternatives: GuestAlternatives;
	busyMs: number | null;
	/** いま見ている日。系列の店も同じ日で開く */
	date: string;
	partySize: number;
	fromStoreId: string;
	onPickTime: (startMs: number) => void;
	onPickDay: (day: { date: string; startMs: number }) => void;
	onPickSeat: (seatTypeId: string) => void;
}) {
	const t = useGuestT();
	const format = useGuestFormat();
	const { times, days, seatTypes, stores } = alternatives;
	return (
		<>
			{times.length > 0 && (
				<Group title={t("altTimes")}>
					<div className={slotGridClass}>
						{times.map((time) => (
							<SlotButton
								key={time.startMs}
								clock={format.clock(time.minute)}
								note={time.isFew ? t("slotFew") : undefined}
								isBusy={busyMs === time.startMs}
								isDisabled={busyMs !== null}
								onClick={() => onPickTime(time.startMs)}
							/>
						))}
					</div>
				</Group>
			)}
			{seatTypes.length > 0 && (
				<Group title={t("altSeats")}>
					<div className="flex flex-wrap gap-2">
						{seatTypes.map((seat) => (
							<button
								key={seat.id}
								type="button"
								onClick={() => onPickSeat(seat.id)}
								className="min-h-tap rounded-m border border-line-input bg-surface px-4 font-semibold hover-fine:bg-surface-2 active:bg-surface-2">
								{seat.name}
							</button>
						))}
					</div>
				</Group>
			)}
			{days.length > 0 && (
				<Group title={t("altDays")}>
					<div className="flex flex-wrap gap-2">
						{days.map((day) => (
							<button
								key={day.startMs}
								type="button"
								disabled={busyMs !== null}
								onClick={() => onPickDay(day)}
								className="min-h-tap rounded-m border border-line-input bg-surface px-4 font-semibold hover-fine:bg-surface-2 active:bg-surface-2">
								{format.date(day.date)} {format.clock(day.minute)}
							</button>
						))}
					</div>
				</Group>
			)}
			{stores.length > 0 && (
				<Group title={t("altStores")}>
					<ul className="divide-y divide-line border-y border-line">
						{stores.map(({ key, name, startMs, minute }) => (
							<li key={`${key}-${startMs}`}>
								<Link
									to={bookingLinkPath(key, { date, minute, partySize, fromStoreId })}
									className="flex min-h-14 items-center justify-between gap-3 py-2 no-underline hover-fine:bg-surface-2">
									<span className="min-w-0 font-semibold">{name}</span>
									<span className="shrink-0">{format.clock(minute)}</span>
								</Link>
							</li>
						))}
					</ul>
				</Group>
			)}
		</>
	);
}
