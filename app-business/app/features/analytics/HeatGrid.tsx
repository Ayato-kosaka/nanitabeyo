import type { ReservationReport } from "@shared/contracts/analytics";
import { useState, type PointerEvent } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { weekdayNames } from "../../lib/time";
import { useIsPhone } from "../../lib/useMediaQuery";
import { WEEK_ORDER } from "./BreakdownTable";
import type { Figures } from "./format";
import { analyticsMessages, reservationStatsMessages } from "./messages";
import { heatLevel, heatStep } from "./scale";

export const HEAT_VALUES = ["people", "declined"] as const;
export type HeatValue = (typeof HEAT_VALUES)[number];
const LEVELS = [1, 2, 3, 4, 5] as const;

/** 1 曜日 × 1 時間。営業時間外は null（«0 名» と区別する） */
type Cell = { hour: number; value: number | null };

function gridOf({ slots, declined, openDays, openHours }: ReservationReport, show: HeatValue) {
	const counts = new Map<string, number>();
	for (const { dayOfWeek, hour, people, groups } of show === "people" ? slots : declined.slots) {
		const key = `${dayOfWeek}-${hour}`;
		counts.set(key, (counts.get(key) ?? 0) + (show === "people" ? people : groups));
	}
	const taken = [...slots, ...declined.slots].map(({ hour }) => hour);
	const hours = [...new Set([...openHours.flat(), ...taken])].toSorted((a, b) => a - b);
	const rows = WEEK_ORDER.filter((weekday) => openDays[weekday]! > 0).map((weekday) => ({
		weekday,
		cells: hours.map((hour): Cell => {
			const count = counts.get(`${weekday}-${hour}`);
			if (count === undefined && !openHours[weekday]!.includes(hour)) return { hour, value: null };
			return { hour, value: show === "people" ? (count ?? 0) / openDays[weekday]! : (count ?? 0) };
		}),
	}));
	return { hours, rows };
}

/** 曜日 × 時間帯の濃淡の表。値の読み上げは表そのものがする。選択した所の値は、凡例の左に書く */
export function HeatGrid({ report, show, figures }: { report: ReservationReport; show: HeatValue; figures: Figures }) {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const isPhone = useIsPhone();
	const [active, setActive] = useState<{ weekday: number; hour: number; value: number } | null>(null);
	const { hours, rows } = gridOf(report, show);
	if (hours.length === 0 || rows.length === 0) {
		return <p className="py-6 text-center text-ink-2">{t("slotsNone")}</p>;
	}
	const unit = show === "people" ? "people" : "groups";
	const digits = show === "people" ? 1 : 0;
	const step = heatStep(Math.max(1, ...rows.flatMap(({ cells }) => cells.map(({ value }) => value ?? 0))));
	const textOf = (value: number) => `${figures.number(value, digits)}${common(`unit_${unit}`)}`;
	// 昼と夜の間など、店舗が閉まっている時間は、列の間を空けて示す
	const gapBefore = (index: number) => index > 0 && hours[index]! - hours[index - 1]! > 1;
	// スマートフォンでは升が指より小さい。升を 1 つずつ押させず、指の下の升の値を続けて示す
	const follow = ({ clientX, clientY }: PointerEvent) => {
		const slot = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-slot]")?.dataset.slot;
		if (!slot) return;
		const [weekday, hour, value] = slot.split(",").map(Number);
		setActive({ weekday: weekday!, hour: hour!, value: value! });
	};
	return (
		<>
			{/* 縦は画面の送りに使い、横のなぞりだけを受け取る。touch-action は tbody には効かない */}
			<table className="w-full table-fixed border-separate border-spacing-[2px] text-sub max-md:touch-pan-y max-md:text-badge max-md:select-none">
				<caption className="sr-only">{t("slots")}</caption>
				<thead>
					<tr>
						<td className="w-14 max-md:w-7" />
						{hours.map((hour, index) => (
							<th
								key={hour}
								scope="col"
								className={cx("h-5.5 text-center font-normal text-ink-3", gapBefore(index) && "pl-3 max-md:pl-1")}>
								<span aria-hidden>{common(isPhone && hours.length > 8 ? "hourTiny" : "hourShort", { n: hour })}</span>
								<span className="sr-only">{common("hour", { n: hour })}</span>
							</th>
						))}
					</tr>
				</thead>
				<tbody
					{...(isPhone ? { onPointerDown: follow, onPointerMove: follow } : { onPointerLeave: () => setActive(null) })}>
					{rows.map(({ weekday, cells }) => {
						const day = weekdayNames(locale)[weekday]!;
						return (
							<tr key={weekday}>
								<th
									scope="row"
									className="text-left text-note font-normal whitespace-nowrap text-ink-2 max-md:text-sub">
									{isPhone ? day : common("weekday", { day })}
								</th>
								{cells.map(({ hour, value }, index) => {
									const gap = gapBefore(index) && "pl-3 max-md:pl-1";
									if (value === null) {
										return (
											<td key={hour} className={cx("p-0", gap)}>
												<span className="block h-10 rounded-[3px] bg-(image:--hatch) max-md:h-7 md:pointer-coarse:h-tap">
													<span className="sr-only">{t("outside")}</span>
												</span>
											</td>
										);
									}
									const level = heatLevel(value, step);
									const isActive = active?.weekday === weekday && active.hour === hour;
									const look = {
										className: cx(
											"relative flex h-10 w-full items-center justify-center rounded-[3px] after:absolute after:-inset-px max-md:h-7 md:pointer-coarse:h-tap",
											level === 5 ? "text-(--on-heat-5)" : level === 4 ? "text-(--on-heat-4)" : "text-ink",
											isActive && "outline-2 -outline-offset-1 outline-ink",
										),
										style: { backgroundColor: `var(--heat-${level})` },
									};
									if (isPhone) {
										return (
											<td key={hour} data-slot={`${weekday},${hour},${value}`} className={cx("p-0", gap)}>
												<span {...look}>
													<span className="sr-only">{textOf(value)}</span>
												</span>
											</td>
										);
									}
									return (
										<td key={hour} className={cx("p-0", gap)}>
											<button
												type="button"
												onPointerEnter={() => setActive({ weekday, hour, value })}
												onFocus={() => setActive({ weekday, hour, value })}
												onBlur={() => setActive(null)}
												onClick={() => setActive({ weekday, hour, value })}
												aria-label={t("slotText", {
													day: common("weekday", { day }),
													hour: common("hour", { n: hour }),
													value: textOf(value),
												})}
												{...look}>
												<span aria-hidden>{value > 0 && value < 0.5 ? t("lessThanOne") : figures.number(value)}</span>
											</button>
										</td>
									);
								})}
							</tr>
						);
					})}
				</tbody>
			</table>
			<div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sub text-ink-2">
				<span aria-live="polite" className={cx(active && "font-bold text-ink")}>
					{active
						? t("slotText", {
								day: common("weekday", { day: weekdayNames(locale)[active.weekday]! }),
								hour: common("hour", { n: active.hour }),
								value: textOf(active.value),
							})
						: t(show === "people" ? "slotsPeopleNote" : "slotsDeclinedNote")}
				</span>
				<span aria-hidden className="flex items-center gap-0.5">
					<span className="mr-1.5">{figures.text(unit, 0)}</span>
					{LEVELS.map((level) => (
						<span key={level} className="h-2.5 w-9 max-md:w-6" style={{ backgroundColor: `var(--heat-${level})` }} />
					))}
					<span className="ml-1.5">
						{figures.number(step * 5, Number.isInteger(Number((step * 5).toFixed(6))) ? 0 : 1)}
						{common(`unit_${unit}`)}
					</span>
					<span className="ml-3 h-2.5 w-4.5 bg-(image:--hatch)" />
					<span className="ml-1.5">{t("outside")}</span>
				</span>
			</div>
		</>
	);
}
