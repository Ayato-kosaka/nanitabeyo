import type { LedgerState } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import { useMemo, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { formatTime } from "../../lib/time";
import { FilterButton, KeyFigures, Menu, Panel } from "../../ui";
import { ticksOf } from "../analytics/scale";
import { homeMessages } from "./messages";
import { hoursOf, periodsOf, type HourLoad } from "./today";

const UNITS = { people: "hoursPeople", groups: "hoursGroups" } as const;
type Unit = keyof typeof UNITS;

/** 1 時間ごとの来店の予定。営業時間帯では色分けせず、いちばん多い時間帯だけに値を書く */
export function HoursPanel({ state, isToday }: { state: LedgerState; isToday: boolean }) {
	const t = useT(homeMessages);
	const [unit, setUnit] = useState<Unit>("people");
	const { timeZone, settings } = state;
	const load = useMemo(
		() => hoursOf(state, (ms) => Math.floor(toServiceTime(new Date(ms), timeZone, settings.dayEndHour).minute / 60)),
		[state, timeZone, settings.dayEndHour],
	);
	const periods = useMemo(() => periodsOf(state), [state]);
	if (!load) return null;
	const clock = (ms: number) => formatTime(ms, timeZone, settings.dayEndHour);
	const suffix = t(unit === "people" ? "peopleUnit" : "groupsUnit");
	const { peak, first, endMs, hours } = load;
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
							items: (Object.keys(UNITS) as Unit[]).map((key) => ({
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
				<ul className="flex flex-wrap gap-x-4 gap-y-0.5">
					{periods.map((period) => (
						<li key={period.id} className="whitespace-nowrap">
							{period.name}{" "}
							<span className="text-ink-2">
								{t("groups", { n: period.groups })} {t("people", { n: period.people })}
							</span>
							{isToday && period.inHouse + period.toCome === 0 && `（${t("done")}）`}
						</li>
					))}
				</ul>
			}>
			<div className="flex h-full flex-col gap-4 pt-[18px] pb-4">
				<Bars label={`${t("hours")} ${t(UNITS[unit])}`} hours={hours} unit={unit} suffix={suffix} />
				<KeyFigures
					items={[
						{ label: t("firstArrival"), value: clock(first.startMs), note: t("people", { n: first.partySize }) },
						{
							label: t("peak"),
							value: t("hourSlot", { n: String(peak.hour) }),
							note: `${t("groups", { n: peak.groups })} ${t("people", { n: peak.people })}`,
						},
						{ label: t("end"), value: clock(endMs), note: t("endNote") },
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
	suffix,
}: {
	label: string;
	hours: readonly HourLoad[];
	unit: Unit;
	suffix: string;
}) {
	const t = useT(homeMessages);
	const values = hours.map((hour) => hour[unit]);
	const max = Math.max(...values);
	const ticks = ticksOf(max, true);
	const top = ticks.at(-1)!;
	const peak = values.indexOf(max);
	// 時間帯が多い日は、軸の文字を最も混む時間帯から等間隔に間引く。10 件までは 1180px でも全部入る
	const labelStep = Math.ceil(hours.length / 10);
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<table className="sr-only">
				<caption>{label}</caption>
				<tbody>
					{hours.map((hour) => (
						<tr key={hour.hour}>
							<th scope="row">{t("hourSlot", { n: String(hour.hour) })}</th>
							<td>
								{hour[unit]}
								{suffix}
							</td>
						</tr>
					))}
				</tbody>
			</table>
			<div aria-hidden className="relative ml-7 min-h-[200px] flex-1">
				{ticks.map((tick) => (
					<div
						key={tick}
						style={{ bottom: `${(tick / top) * 100}%` }}
						className={cx("absolute inset-x-0 border-t", tick === 0 ? "border-line-strong" : "border-line-row")}>
						<span className="absolute right-full -translate-y-1/2 pr-2 text-badge leading-none whitespace-nowrap text-ink-3 tabular-nums">
							{tick}
						</span>
					</div>
				))}
				<div className="absolute inset-0 flex items-end">
					{hours.map((hour, index) => (
						<div key={hour.hour} className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end">
							<span
								className={cx(
									"mb-1 text-sub leading-none font-bold whitespace-nowrap text-ink-strong",
									index !== peak && "opacity-0 group-hover:opacity-100",
								)}>
								{hour[unit]}
							</span>
							<span
								style={{ height: `${(hour[unit] / top) * 100}%` }}
								// 時間帯が少ない日も棒の間が空きすぎず、多い日も隣と接しない幅
								className="w-[45%] max-w-5 rounded-t-[2px] bg-(--chart)"
							/>
						</div>
					))}
				</div>
			</div>
			<div aria-hidden className="mt-2 ml-7 flex">
				{hours.map((hour, index) => (
					<span
						key={hour.hour}
						className="flex h-4 min-w-0 flex-1 justify-center text-badge leading-4 whitespace-nowrap text-ink-3">
						{(index - peak) % labelStep === 0 && t("hour", { n: String(hour.hour) })}
					</span>
				))}
			</div>
		</div>
	);
}
