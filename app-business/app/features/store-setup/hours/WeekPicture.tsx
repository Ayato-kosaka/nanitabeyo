import { formatClock, formatSlot, type WeekHours } from "@shared/domain/storeHours";
import { useT } from "../../../lib/i18n";
import { DAY_NAMES, DAY_ORDER, hoursMessages } from "./messages";

const HOUR = 60;

/** 入れ終わった 1 週間を、帯の絵で確かめる。打ち間違い（夜が朝になっている等）は数字より絵で気づく */
export function WeekPicture({ week }: { week: WeekHours }) {
	const t = useT(hoursMessages);
	const slots = week.flat();
	const from = Math.min(10 * HOUR, ...slots.map((slot) => Math.floor(slot.openMinute / HOUR) * HOUR));
	const to = Math.max(24 * HOUR, ...slots.map((slot) => Math.ceil(slot.closeMinute / HOUR) * HOUR));
	const at = (minute: number) => `${((minute - from) / (to - from)) * 100}%`;
	const marks: number[] = [];
	for (let minute = from; minute <= to; minute += 3 * HOUR) marks.push(minute);
	return (
		<figure className="flex flex-col gap-1.5">
			<figcaption className="text-note text-ink-3">{t("pictureNote")}</figcaption>
			<div aria-hidden className="ml-7 relative h-5 text-sub text-ink-3">
				{marks.map((minute) => (
					<span key={minute} className="absolute -translate-x-1/2 first:translate-x-0" style={{ left: at(minute) }}>
						{(minute / HOUR) % 24}
					</span>
				))}
			</div>
			<ul className="flex flex-col gap-1">
				{DAY_ORDER.map((day) => (
					<li key={day} className="flex items-center gap-2">
						<span className="w-5 shrink-0 text-note font-semibold">{DAY_NAMES[day]}</span>
						<span className="relative h-7 flex-1 overflow-hidden rounded-s bg-surface-2">
							{week[day]!.length === 0 && (
								<span className="absolute inset-y-0 left-2 flex items-center text-sub text-ink-3">{t("closed")}</span>
							)}
							{week[day]!.map((slot) => (
								<span
									key={slot.openMinute}
									className="@container absolute inset-y-0 flex items-center justify-center overflow-hidden rounded-s border border-line-input bg-brand-tint text-sub font-semibold whitespace-nowrap text-ink"
									style={{ left: at(slot.openMinute), right: `calc(100% - ${at(slot.closeMinute)})` }}>
									<span className="sr-only">{formatSlot(slot)}</span>
									{/* 昼の営業のように幅が足りない帯は、開始時刻のみを表示する。両端が切れた時刻は読み違える */}
									<span aria-hidden className="hidden @min-[6.5rem]:inline">
										{formatSlot(slot)}
									</span>
									<span aria-hidden className="@min-[6.5rem]:hidden">
										{formatClock(slot.openMinute)}〜
									</span>
								</span>
							))}
						</span>
					</li>
				))}
			</ul>
		</figure>
	);
}
