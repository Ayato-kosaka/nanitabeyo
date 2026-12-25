import { Plus, X } from "lucide-react";
import { formatClock, LATEST_CLOSE_MINUTE, MAX_SLOTS_PER_DAY } from "@shared/domain/storeHours";
import { useT } from "../../../lib/i18n";
import { Button, IconButton, TimeField } from "../../../ui";
import { holidayMessages } from "./messages";

export type Window = { startMinute: number; endMinute: number };
const FROM = 5 * 60;

export function hasBadWindow(slots: readonly Window[]): boolean {
	const sorted = [...slots].sort((a, b) => a.startMinute - b.startMinute);
	return sorted.some(
		(slot, index) =>
			slot.startMinute >= slot.endMinute || (index > 0 && slot.startMinute < sorted[index - 1]!.endMinute),
	);
}

/** その日だけの時間。昼夜の 2 コマまでが多いが、深夜まで分ける店のために 3 つまで */
export function SlotList({
	slots,
	hasError,
	onChange,
}: {
	slots: readonly Window[];
	hasError: boolean;
	onChange: (slots: Window[]) => void;
}) {
	const t = useT(holidayMessages);
	const last = slots.at(-1);
	return (
		<div tabIndex={-1} data-invalid={hasError} className="flex flex-col gap-2 outline-none">
			{slots.map((slot, index) => (
				<div key={index} className="flex items-center gap-1.5">
					<TimeField
						aria-label={t("slotStart", { n: index + 1 })}
						value={slot.startMinute}
						from={FROM}
						to={LATEST_CLOSE_MINUTE - 15}
						onChange={(startMinute) =>
							onChange(slots.map((item, at) => (at === index ? { ...item, startMinute } : item)))
						}
					/>
					<span aria-hidden>〜</span>
					<TimeField
						aria-label={t("slotEnd", { n: index + 1 })}
						value={slot.endMinute}
						from={FROM + 15}
						to={LATEST_CLOSE_MINUTE}
						onChange={(endMinute) => onChange(slots.map((item, at) => (at === index ? { ...item, endMinute } : item)))}
					/>
					{slots.length > 1 && (
						<IconButton
							label={t("removeSlot", { slot: `${formatClock(slot.startMinute)}〜${formatClock(slot.endMinute)}` })}
							onClick={() => onChange(slots.filter((_, at) => at !== index))}>
							<X aria-hidden className="size-5" />
						</IconButton>
					)}
				</div>
			))}
			{hasError && (
				<p role="alert" className="text-note font-semibold text-danger">
					{t("badSlot")}
				</p>
			)}
			{slots.length < MAX_SLOTS_PER_DAY && last && last.endMinute <= LATEST_CLOSE_MINUTE - 60 && (
				<Button
					variant="quiet"
					className="-ml-3 self-start !px-3"
					icon={<Plus aria-hidden className="size-4" />}
					onClick={() =>
						onChange([
							...slots,
							{
								startMinute: Math.min(last.endMinute + 60, LATEST_CLOSE_MINUTE - 60),
								endMinute: Math.min(last.endMinute + 240, LATEST_CLOSE_MINUTE),
							},
						])
					}>
					{t("addSlot")}
				</Button>
			)}
		</div>
	);
}
