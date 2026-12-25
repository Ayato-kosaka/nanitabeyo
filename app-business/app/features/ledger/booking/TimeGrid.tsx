import type { Slot } from "@shared/domain/availability";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useState } from "react";
import { cx } from "../../../lib/cx";
import { useT } from "../../../lib/i18n";
import { formatMinute } from "../../../lib/time";
import { ChipGroup, Select } from "../../../ui";
import { bookingMessages } from "./messages";
import { fitOf } from "./placement";

/**
 * その日の時刻を、空き・席の移動が必要・短い時間なら・満席 が見える升目で出す。時刻を 1 つずつ当てて確かめなくて済む。
 * 満席の時刻も押せる（店の人は、分かったうえで受けることがある）。
 */
export function TimeGrid({
	state,
	slots,
	value,
	onChange,
	fromMs,
}: {
	state: LedgerState;
	slots: readonly Slot[];
	value: number;
	onChange: (minute: number) => void;
	/** これより前の時刻は出さない（今日の、もう過ぎた時刻） */
	fromMs: number;
}) {
	const t = useT(bookingMessages);
	const upcoming = slots.filter((slot) => slot.startMs >= fromMs);
	const periods = state.periods.filter((period) => upcoming.some((slot) => slot.servicePeriodId === period.id));
	const current = upcoming.find((slot) => slot.minute === value);
	const [picked, setPicked] = useState<string | null>(null);
	const periodId =
		periods.find((period) => period.id === (picked ?? current?.servicePeriodId))?.id ?? periods.at(-1)?.id ?? null;
	const shown = upcoming.filter((slot) => slot.servicePeriodId === periodId);
	const step = state.settings.slotMinutes;
	const others = Array.from({ length: Math.floor((state.settings.dayEndHour * 60) / step) }, (_, i) => i * step);
	// 刻みに合わない時刻の予約を直すときも、別の時刻に化けさせない
	if (!others.includes(value)) others.push(value);
	const isListed = shown.some((slot) => slot.minute === value);
	return (
		<div className="flex flex-col gap-2">
			{periods.length > 1 && (
				<ChipGroup
					label={t("times")}
					value={periodId}
					onChange={setPicked}
					options={periods.map((period) => ({ value: period.id, label: period.name }))}
				/>
			)}
			{shown.length > 0 ? (
				<div role="group" aria-label={t("times")} className="grid grid-cols-4 gap-1.5">
					{shown.map((slot) => {
						const fit = fitOf(slot);
						const isOn = slot.minute === value;
						const note =
							fit === "open"
								? ""
								: fit === "move"
									? t("timeMove")
									: fit === "short"
										? t("timeShort", { n: slot.shortStay!.durationMinutes })
										: t("timeFull");
						const spoken = fit === "open" ? t("timeOpen") : note;
						return (
							<button
								key={slot.minute}
								type="button"
								data-fit={fit}
								aria-pressed={isOn}
								aria-label={t("timeChoice", { time: formatMinute(slot.minute), state: spoken })}
								onClick={() => onChange(slot.minute)}
								className={cx(
									"flex min-h-12 flex-col items-center justify-center rounded-m border py-1 leading-tight tabular-nums",
									isOn
										? "border-ink bg-ink text-canvas"
										: fit === "open"
											? "border-line-input bg-surface text-ink hover-fine:bg-surface-2"
											: fit === "move"
												? "border-warn-line bg-warn-tint text-ink"
												: "border-line bg-surface-2 text-ink-3 hover-fine:bg-surface-3",
								)}>
								<span className={cx(fit === "open" || fit === "move" || isOn ? "font-bold" : "font-normal")}>
									{formatMinute(slot.minute)}
								</span>
								{/* 幅の狭い画面では 2 行になる。1 文字だけの行を作らない */}
								{note && <span className="px-0.5 text-center text-sub text-balance">{note}</span>}
							</button>
						);
					})}
				</div>
			) : (
				<p className="text-note text-ink-2">{t(slots.length > 0 ? "allPast" : "dayClosed")}</p>
			)}
			<div className="flex items-center gap-2">
				<span className="text-note text-ink-3">{t("timeOther")}</span>
				<Select
					aria-label={t("timeOther")}
					className="min-w-28"
					placeholder={t("choose")}
					value={isListed ? null : String(value)}
					onChange={(next) => onChange(Number(next))}
					options={others.map((minute) => ({ value: String(minute), label: formatMinute(minute) }))}
				/>
			</div>
		</div>
	);
}
