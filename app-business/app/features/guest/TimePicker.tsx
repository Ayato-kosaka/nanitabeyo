import type { GuestSlot } from "@shared/contracts/guestBooking";
import { openSlotsByMeal } from "@shared/domain/guestBooking";
import { cx } from "../../lib/cx";
import { Skeleton } from "../../ui";
import { useGuestFormat, useGuestT } from "./format";

const canTake = (slot: GuestSlot) => slot.isAvailable || slot.shortStay !== null;
export const hasOpenSlot = (slots: readonly GuestSlot[]) => slots.some(canTake);

export const slotGridClass = "grid grid-cols-[repeat(auto-fill,minmax(78px,1fr))] gap-2";

/** 押すとその場で席を押さえて次へ進む。«選ぶ → 決める» の 2 回押しにしない */
export function SlotButton({
	clock,
	note,
	isChosen,
	isBusy,
	isDisabled,
	onClick,
}: {
	clock: string;
	note?: string;
	isChosen?: boolean;
	isBusy?: boolean;
	isDisabled?: boolean;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			aria-pressed={isChosen}
			aria-busy={isBusy || undefined}
			disabled={isDisabled}
			onClick={onClick}
			className={cx(
				"relative flex min-h-12 flex-col items-center justify-center rounded-m border bg-surface px-1 leading-tight",
				isChosen || isBusy
					? "border-2 border-ink bg-surface-2 font-bold"
					: "border-line-input font-semibold hover-fine:bg-surface-2 active:bg-surface-2",
				isDisabled && !isBusy && "opacity-60",
			)}>
			<span className="text-section">{clock}</span>
			{(note || isBusy) && <span className="text-badge font-normal text-ink-3">{isBusy ? "…" : note}</span>}
		</button>
	);
}

export function TimePicker({
	slots,
	chosenMs,
	busyMs,
	onPick,
}: {
	slots: readonly GuestSlot[];
	chosenMs: number | null;
	busyMs: number | null;
	onPick: (slot: GuestSlot) => void;
}) {
	const t = useGuestT();
	const { clock } = useGuestFormat();
	const meals = openSlotsByMeal(slots.map((slot) => ({ ...slot, isAvailable: canTake(slot) })));
	const byStart = new Map(slots.map((slot) => [slot.startMs, slot]));
	return (
		<div className="flex flex-col gap-4">
			{meals.map(({ meal, slots: open }) => (
				<div key={meal} role="group" aria-label={t(meal)} className="flex flex-col gap-2">
					{meals.length > 1 && <p className="text-note font-semibold text-ink-3">{t(meal)}</p>}
					<div className={slotGridClass}>
						{open.map(({ startMs }) => {
							const slot = byStart.get(startMs)!;
							return (
								<SlotButton
									key={startMs}
									clock={clock(slot.minute)}
									note={
										!slot.isAvailable && slot.shortStay
											? t("slotShort", { n: slot.shortStay.durationMinutes })
											: slot.isFew
												? t("slotFew")
												: undefined
									}
									isChosen={startMs === chosenMs}
									isBusy={startMs === busyMs}
									isDisabled={busyMs !== null}
									onClick={() => onPick(slot)}
								/>
							);
						})}
					</div>
				</div>
			))}
		</div>
	);
}

export function SlotGridSkeleton() {
	const t = useGuestT();
	return (
		<div role="status" aria-label={t("loading")} className={slotGridClass}>
			{Array.from({ length: 12 }, (_, index) => (
				<Skeleton key={index} className="h-12" />
			))}
		</div>
	);
}
