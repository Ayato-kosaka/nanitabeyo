import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { formatTime } from "../../lib/time";
import { FilterButton, KeyFigures, Menu, Panel } from "../../ui";
import { ticksOf } from "../analytics/scale";
import { homeMessages } from "./messages";
import { hoursOf, peakOf, periodsOf, type HourLoad, type HourUnit } from "./today";

const UNITS = { inHouse: "hoursInHouse", people: "hoursPeople", groups: "hoursGroups" } as const;

/**
 * 1 時間ごとの在席人数。営業時間帯では色分けせず、最も多い時間帯だけに値を書く。
 *
 * 【設計】既定は来店人数ではなく在席人数（滞在中の予約を含む）。来店人数だけでは、席がいつ埋まるかが分からない。
 * 人数が席数に届かなくても卓は埋まるので、時刻の下に «空いている卓の数» を並べる。
 */
export function HoursPanel({ state, nowMs, today }: { state: LedgerState; nowMs: number; today: string }) {
	const t = useT(homeMessages);
	const [unit, setUnit] = useState<HourUnit>("inHouse");
	const { timeZone, settings, serviceDate } = state;
	const load = useMemo(() => hoursOf(state), [state]);
	const periods = useMemo(() => periodsOf(state), [state]);
	if (!load) return null;
	const isPast = serviceDate < today;
	const clock = (ms: number) => formatTime(ms, timeZone, settings.dayEndHour);
	const { first, endMs, hours, seats } = load;
	const peak = peakOf(hours, unit);
	const slot = (hour: number) => t("hourSlot", { n: String(hour) });
	// 過ぎた時間の空席は、案内に使わない
	const isOpen = (hour: HourLoad) => !isPast && hour.endMs > nowMs;
	const ahead = hours.filter(isOpen);
	const free = ahead.filter((hour) => hour.freeTables > 0);
	return (
		<Panel
			className="flex-1"
			title={t("hours")}
			aside={
				<Menu
					label={t("hoursUnit")}
					align="end"
					trigger={<FilterButton aria-label={t("hoursUnit")} value={t(UNITS[unit])} />}
					groups={[
						{
							items: (Object.keys(UNITS) as HourUnit[]).map((key) => ({
								key,
								label: t(UNITS[key]),
								isChecked: key === unit,
								onSelect: () => setUnit(key),
							})),
						},
					]}
				/>
			}
			footer={
				<>
					<ul className="flex flex-wrap gap-x-4 gap-y-0.5">
						{periods.map((period) => (
							<li key={period.id} className="whitespace-nowrap">
								{period.name}{" "}
								<span className="text-ink-2">
									{t("groups", { n: period.groups })} {t("people", { n: period.people })}
								</span>
								{serviceDate === today && period.inHouse + period.toCome === 0 && `（${t("done")}）`}
							</li>
						))}
					</ul>
					{ahead.length > 0 && (
						<p>
							{free.length === ahead.length ? (
								t("neverFull")
							) : free.length === 0 ? (
								t("alwaysFull")
							) : (
								<>
									{t("freeHours")} <span className="text-ink-2">{free.map((hour) => slot(hour.hour)).join("・")}</span>
								</>
							)}
						</p>
					)}
				</>
			}>
			<div className="flex h-full flex-col gap-4 pt-[18px] pb-4">
				<Bars label={`${t("hours")} ${t(UNITS[unit])}`} hours={hours} unit={unit} seats={seats} isOpen={isOpen} />
				<KeyFigures
					items={[
						{
							label: t("firstArrival"),
							value: clock(first.startMs),
							note: `${t("groups", { n: first.groups })} ${t("people", { n: first.people })}`,
						},
						unit === "inHouse"
							? {
									label: t("peak"),
									value: slot(peak.hour),
									note: t("inHouseOf", { n: peak.inHouse, seats }),
								}
							: {
									label: t("peakArrival"),
									value: slot(peak.hour),
									note: `${t("groups", { n: peak.groups })} ${t("people", { n: peak.people })}`,
								},
						{ label: t(isPast ? "lastLeave" : "end"), value: clock(endMs), note: t("endNote") },
					]}
				/>
			</div>
		</Panel>
	);
}

/** 棒グラフ。目盛線は横だけ。値は最大の棒と、指した棒に出す。読み上げには表を渡す */
function Bars({
	label,
	hours,
	unit,
	seats,
	isOpen,
}: {
	label: string;
	hours: readonly HourLoad[];
	unit: HourUnit;
	seats: number;
	isOpen: (hour: HourLoad) => boolean;
}) {
	const t = useT(homeMessages);
	const values = hours.map((hour) => hour[unit]);
	const max = Math.max(...values);
	const hasSeats = unit === "inHouse" && seats > 0;
	const ticks = ticksOf(Math.max(max, hasSeats ? seats : 0), true);
	const top = ticks.at(-1)!;
	const peak = values.indexOf(max);
	const hasFree = hasSeats && hours.some(isOpen);
	// 時間帯が多い日は、軸の文字を最も混む時間帯から等間隔に間引く。10 件までは 1180px でも全部入る
	const labelStep = Math.ceil(hours.length / 10);
	const percent = (value: number) => `${(value / top) * 100}%`;
	const cell = "flex h-4 min-w-0 flex-1 justify-center text-badge leading-4 whitespace-nowrap";
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<table className="sr-only">
				<caption>{hasSeats ? `${label}（${t("seats", { n: seats })}）` : label}</caption>
				<tbody>
					{hours.map((hour) => (
						<tr key={hour.hour}>
							<th scope="row">{t("hourSlot", { n: String(hour.hour) })}</th>
							<td>{t(unit === "groups" ? "groups" : "people", { n: hour[unit] })}</td>
							{hasFree && (
								<td>
									{isOpen(hour) && (hour.freeTables > 0 ? t("freeTables", { n: hour.freeTables }) : t("fullTables"))}
								</td>
							)}
						</tr>
					))}
				</tbody>
			</table>
			<div aria-hidden className="relative ml-8 min-h-[200px] flex-1">
				{ticks.map((tick) => (
					<div
						key={tick}
						style={{ bottom: percent(tick) }}
						className={cx("absolute inset-x-0 border-t", tick === 0 ? "border-line-strong" : "border-line-row")}>
						<span className="absolute right-full -translate-y-1/2 pr-2 text-badge leading-none whitespace-nowrap text-ink-3 tabular-nums">
							{tick}
						</span>
					</div>
				))}
				{hasSeats && (
					<div style={{ bottom: percent(seats) }} className="absolute inset-x-0 border-t border-ink-4">
						<span className="absolute right-0 bottom-1 bg-surface pl-1 text-badge leading-none text-ink-2">
							{t("seats", { n: seats })}
						</span>
					</div>
				)}
				<div className="absolute inset-0 flex">
					{hours.map((hour, index) => {
						const value = hour[unit];
						const over = hasSeats ? Math.max(0, value - seats) : 0;
						return (
							<div key={hour.hour} className="group relative h-full min-w-0 flex-1">
								{/* 時間帯が少ない日も棒の間が空きすぎず、多い日も隣と接しない幅。高さは値と軸の最大の比だけで決める */}
								<span
									style={{ height: percent(value) }}
									className="absolute bottom-0 left-1/2 flex w-[45%] max-w-5 -translate-x-1/2 flex-col overflow-hidden rounded-t-[2px] bg-(--chart)">
									{over > 0 && <span style={{ height: `${(over / value) * 100}%` }} className="bg-alert" />}
								</span>
								<span
									style={{ bottom: `calc(${percent(value)} + 5px)` }}
									className={cx(
										"absolute left-1/2 -translate-x-1/2 bg-surface text-sub leading-none font-bold whitespace-nowrap",
										over > 0 ? "text-alert" : "text-ink-strong",
										index !== peak && over === 0 && "opacity-0 group-hover:opacity-100",
									)}>
									{over > 0 ? t("over", { n: over }) : value}
								</span>
							</div>
						);
					})}
				</div>
			</div>
			<div aria-hidden className="mt-2 ml-8 flex">
				{hours.map((hour, index) => (
					<span key={hour.hour} className={cx(cell, "text-ink-3")}>
						{(index - peak) % labelStep === 0 && t("hour", { n: String(hour.hour) })}
					</span>
				))}
			</div>
			{hasFree && (
				<div aria-hidden className="mt-1 flex">
					<span className="w-8 text-badge leading-4 whitespace-nowrap text-ink-3">{t("freeRow")}</span>
					{hours.map((hour) => (
						<span
							key={hour.hour}
							className={cx(
								cell,
								"tabular-nums",
								!isOpen(hour)
									? "text-ink-4"
									: hour.freeTables === 0
										? "font-bold text-alert"
										: "font-medium text-ink-2",
							)}>
							{!isOpen(hour) ? "—" : hour.freeTables === 0 ? t("fullTables") : hour.freeTables}
						</span>
					))}
				</div>
			)}
		</div>
	);
}
