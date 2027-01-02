import { isFull } from "@shared/domain/ledger/calendar";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, useState } from "react";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { formatTime } from "../../lib/time";
import { FilterButton, KeyFigures, Menu, Panel } from "../../ui";
import { ticksOf } from "../analytics/scale";
import { floorAt } from "../ledger/floor";
import { homeMessages } from "./messages";
import { hoursOf, peakOf, periodsOf, summaryOf, type HourLoad, type HourUnit, type OpenTimes } from "./today";
import { USUAL_PARTY, useOpenTimes } from "./useOpenTimes";

/** 受付できる時刻が途切れるときに書く範囲の数。これより多いときは «ほか» とする */
const SHOWN_RANGES = 2;
const SHOWN_SHARED = 2;
const UNITS = { inHouse: "hoursInHouse", people: "hoursPeople", groups: "hoursGroups" } as const;

/**
 * 1 時間ごとの在席人数。営業時間帯では色分けせず、最も多い時間帯だけに値を書く。
 *
 * 【設計】既定は来店人数ではなく在席人数（滞在中の予約を含む）。来店人数だけでは、席がいつ埋まるかが分からない。
 * 人数が席数に届かなくても卓は埋まるので、時刻の下に «だれも使用していない卓の数» を並べる（フロアの空席と同じ数え方）。
 * 空卓があっても、滞在時間を通して使えなければ予約は受けられない。受付できる時刻は、予約の登録と同じ計算で別に書く。
 */
export function HoursPanel({ state, nowMs, today }: { state: LedgerState; nowMs: number; today: string }) {
	const t = useT(homeMessages);
	const [unit, setUnit] = useState<HourUnit>("inHouse");
	const { timeZone, settings, serviceDate } = state;
	const isPast = serviceDate < today;
	const load = useMemo(() => hoursOf(state, isPast ? undefined : nowMs), [state, isPast, nowMs]);
	const periods = useMemo(() => periodsOf(state), [state]);
	const { walkIns } = useMemo(() => summaryOf(state), [state]);
	const openTimes = useOpenTimes(isPast ? null : state, nowMs);
	if (!load) return null;
	const clock = (ms: number) => formatTime(ms, timeZone, settings.dayEndHour);
	const { first, last, hours, seats } = load;
	const peak = peakOf(hours, unit);
	const slot = (hour: number) => t("hourSlot", { n: String(hour) });
	// 過ぎた時間の空席は、案内に使わない
	const isOpen = (hour: HourLoad) => !isPast && hour.endMs > nowMs;
	const openText = (open: OpenTimes) => {
		const n = USUAL_PARTY;
		if (open.kind === "all") return t("openAll", { n });
		if (open.kind === "none") return t("openNone", { n });
		if (open.kind === "from") return t("openFrom", { n, time: clock(open.startMs) });
		const shown = open.ranges
			.slice(0, SHOWN_RANGES)
			.map(({ startMs, endMs }) => (startMs === endMs ? clock(startMs) : `${clock(startMs)}〜${clock(endMs)}`));
		if (open.ranges.length > SHOWN_RANGES) shown.push(t("openMore"));
		return t("openRanges", { n, ranges: shown.join("・") });
	};
	const now = serviceDate === today ? spaceNow(state, nowMs) : null;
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
						{walkIns.groups > 0 && <li className="whitespace-nowrap">{t("walkIns", walkIns)}</li>}
					</ul>
					{now && (
						<p className="w-full">
							{[
								t("freeNow", { n: now.freeTables }),
								...now.shared.map(({ table, n }) => t("sharedLeft", { table, n })),
							].join("・")}
						</p>
					)}
					{openTimes === undefined && (
						<p aria-hidden className="w-full">
							{"\u00a0"}
						</p>
					)}
					{openTimes && (
						<p
							data-testid="open-times"
							className={cx("w-full font-medium", openTimes.kind === "none" ? "text-alert" : "text-ink-2")}>
							{openText(openTimes)}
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
						{
							label: t(isPast ? "lastLeave" : "end"),
							value: clock(last.endMs),
							note: `${t("groups", { n: last.groups })} ${t("people", { n: last.people })}`,
						},
					]}
				/>
			</div>
		</Panel>
	);
}

/** いまの空き。フロアの «空席» と同じ数。一部だけ使用中の相席の卓は、残りの席の数を別に出す */
function spaceNow(state: LedgerState, nowMs: number) {
	const tables = floorAt(state, nowMs);
	const shared = tables.flatMap(({ table, now, blockedUntilMs }) => {
		const n = table.maxParty - now.reduce((sum, seat) => sum + seat.reservation.partySize, 0);
		return table.isShared && now.length > 0 && blockedUntilMs === null && n > 0 ? [{ table: table.name, n }] : [];
	});
	return {
		freeTables: tables.filter(({ now, blockedUntilMs }) => now.length === 0 && blockedUntilMs === null).length,
		// 相席の卓が多い店舗では、卓ごとに並べると長くなる
		shared: shared.slice(0, SHOWN_SHARED),
	};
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
									{isOpen(hour) &&
										(isFull(hour)
											? t("fullTables")
											: [
													t("freeTables", { n: hour.freeTables }),
													hour.freeSeats > 0 && t("freeSeats", { n: hour.freeSeats }),
												]
													.filter(Boolean)
													.join(" "))}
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
							className={cx(cell, "tabular-nums", isFull(hour) ? "font-bold text-alert" : "font-medium text-ink-2")}>
							{isOpen(hour) && (isFull(hour) ? t("fullTables") : hour.freeTables)}
						</span>
					))}
				</div>
			)}
		</div>
	);
}
