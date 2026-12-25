import { BREAKDOWN_KEYS, type Breakdown, type BreakdownKey, type DayFacts, type ReservationReport } from "@shared/contracts/analytics";
import { totalFacts, VISIT_METRICS, type VisitCounts } from "@shared/domain/analytics";
import { dayOfWeek } from "@shared/domain/serviceDate";
import { useMemo } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { weekdayNames } from "../../lib/time";
import { Tabs } from "../../ui";
import { sourceMessages } from "../ledger/messages";
import type { Figures } from "./format";
import { analyticsMessages, reservationStatsMessages } from "./messages";
import { factOf, FACT_STYLES } from "./metrics";
import { Delta, Message, Panel, ShareCell, ShareLine, shareOf, TABLE } from "./parts";

const LABELS = {
	lead_time: ["same_day", "one_to_three", "four_to_seven", "eight_to_thirty", "over_thirty", "unknown"],
	guest: ["first", "repeat", "unknown"],
} as const;
/** 月曜から並べる。飲食店の週末は金・土・日が続く */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export function useBreakdownName() {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	return (by: BreakdownKey, key: string): string => {
		switch (by) {
			case "source":
				return source(key as keyof typeof sourceMessages.ja);
			case "day_of_week":
				return common("weekday", { day: weekdayNames(locale)[Number(key)]! });
			case "hour":
				return common("hour", { n: key });
			case "party_size":
				return key === "8" ? t("overEight") : t("sizeOf", { n: key });
			case "lead_time":
				return key === "unknown" ? t("lead_unknown") : t(key as (typeof LABELS.lead_time)[number]);
			case "guest":
				return t(key as (typeof LABELS.guest)[number]);
		}
	};
}

/** 経路は多い順。ほかは、時刻・曜日・人数の順に並べる */
function sorted(by: BreakdownKey, rows: readonly Breakdown[]): Breakdown[] {
	const place = (key: string): number => {
		if (by === "day_of_week") return (Number(key) + 6) % 7;
		if (by === "lead_time" || by === "guest") return (LABELS[by] as readonly string[]).indexOf(key);
		return Number(key);
	};
	return rows
		.filter(({ current, previous }) => current.groups + current.requested + (previous?.groups ?? 0) > 0)
		.toSorted((a, b) => (by === "source" ? b.current.people - a.current.people : place(a.key) - place(b.key)));
}

/** 内訳。合計の行は、指標の帯の値と必ず一致する */
export function BreakdownPanel({
	report,
	figures,
	by,
	onBy,
	pastName,
	picked,
	onPick,
}: {
	report: ReservationReport;
	figures: Figures;
	by: BreakdownKey;
	onBy: (by: BreakdownKey) => void;
	pastName: string | null;
	/** 絞り込んでいる経路 */
	picked: string | null;
	onPick: (source: string | null) => void;
}) {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const nameOf = useBreakdownName();
	const rows = sorted(by, report.breakdowns[by]);
	const total = useMemo(() => totalFacts(report.days), [report.days]);
	const totalPast = report.previous && totalFacts(report.previous);
	const hasSales = !report.hidden.includes("sales");
	const hasPast = pastName !== null && totalPast !== null;
	const occupancy = by === "day_of_week" ? occupancyByWeekday(report.days) : null;
	const everyone = rows.map(({ current }) => current.people);
	const metric = (name: keyof typeof VISIT_METRICS, row: VisitCounts) =>
		figures.text(FACT_STYLES[name].unit, VISIT_METRICS[name](row));
	const change = (row: VisitCounts, past: VisitCounts | null) => (
		<Delta change={figures.change(FACT_STYLES.people, row.people, past?.people ?? null)} className="text-note" />
	);
	const cells = (row: VisitCounts, past: VisitCounts | null, key: string | null) => (
		<>
			<td>{figures.percent(row.people, total.people)}</td>
			{hasPast && <td>{change(row, past)}</td>}
			<td>{metric("groups", row)}</td>
			{hasSales && <td>{metric("spend", row)}</td>}
			<td>{metric("cancelRate", row)}</td>
			<td>{metric("noShowRate", row)}</td>
			{occupancy && (
				<td>{figures.text("percent", key === null ? factOf("occupancy", report.days) : (occupancy[Number(key)] ?? null))}</td>
			)}
		</>
	);
	return (
		<Panel title={t("breakdown")} className="mb-4">
			<Tabs
				label={t("breakdown")}
				items={BREAKDOWN_KEYS.map((key) => ({ value: key, label: t(key) }))}
				value={by}
				onChange={onBy}
				className="mt-2 px-6 max-md:px-4 md:!gap-7">
				{rows.length === 0 ? (
					<Message body={t("breakdownNone")} />
				) : (
					<div className="px-6 pb-5 max-md:px-4">
						<div className="overflow-x-auto max-md:hidden">
							<table className={TABLE}>
								<thead>
									<tr>
										<th scope="col" className="w-[18%]">
											{t(by)}
										</th>
										<th scope="col" className="w-[30%]" aria-sort={by === "source" ? "descending" : undefined}>
											{by === "source" ? (
												<strong className="text-ink">{common("people")}</strong>
											) : (
												common("people")
											)}
										</th>
										<th scope="col">{common("peopleShare")}</th>
										{hasPast && <th scope="col">{common("ratio", { name: pastName })}</th>}
										<th scope="col">{common("groups")}</th>
										{hasSales && <th scope="col">{common("spend")}</th>}
										<th scope="col">{common("cancelRate")}</th>
										<th scope="col">{common("noShowRate")}</th>
										{occupancy && <th scope="col">{common("occupancy")}</th>}
									</tr>
								</thead>
								<tbody>
									<tr className="font-bold [&_td]:!h-11">
										<td>{t("total")}</td>
										<td>{metric("people", total)}</td>
										{cells(total, totalPast, null)}
									</tr>
									{rows.map(({ key, current, previous }) => (
										<tr key={key} className={cx(by === "source" && "hover-fine:bg-quiet")}>
											<td>
												<RowName
													name={nameOf(by, key)}
													isPicked={picked === key}
													onPick={by === "source" ? () => onPick(picked === key ? null : key) : undefined}
												/>
											</td>
											<td>
												<ShareCell share={shareOf(current.people, everyone)}>{metric("people", current)}</ShareCell>
											</td>
											{cells(current, previous, key)}
										</tr>
									))}
								</tbody>
							</table>
						</div>
						<ul className="md:hidden">
							{rows.map(({ key, current, previous }) => (
								<li key={key} className="border-t border-line py-2.5 first:border-t-0">
									<div className="flex items-baseline justify-between gap-3">
										<RowName
											name={nameOf(by, key)}
											isPicked={picked === key}
											onPick={by === "source" ? () => onPick(picked === key ? null : key) : undefined}
										/>
										<span>
											{metric("people", current)}
											{hasPast && (
												<span className="ml-2 inline-block min-w-16 text-right">{change(current, previous)}</span>
											)}
										</span>
									</div>
									<ShareLine share={shareOf(current.people, everyone)} isWide />
									<p className="flex flex-wrap gap-x-3 text-sub text-ink-3">
										<span>{`${common("peopleShare")} ${figures.percent(current.people, total.people)}`}</span>
										<span>{metric("groups", current)}</span>
										{hasSales && <span>{`${common("spend")} ${metric("spend", current)}`}</span>}
										{occupancy && (
											<span>{`${common("occupancy")} ${figures.text("percent", occupancy[Number(key)] ?? null)}`}</span>
										)}
									</p>
								</li>
							))}
						</ul>
					</div>
				)}
			</Tabs>
		</Panel>
	);
}

/** 経路の行だけは、押すと画面全体をその経路に絞り込む */
function RowName({ name, isPicked, onPick }: { name: string; isPicked: boolean; onPick?: () => void }) {
	const t = useT(reservationStatsMessages);
	if (!onPick) return name;
	return (
		<button
			type="button"
			aria-pressed={isPicked}
			aria-label={t(isPicked ? "clearFilter" : "filterBy", { name })}
			onClick={onPick}
			className={cx("min-h-tap text-left hover-fine:underline max-md:-my-2.5", isPicked && "font-bold")}>
			{name}
		</button>
	);
}

/** 曜日ごとの客席稼働率。日ごとの «座席 × 分» を足してから割る */
function occupancyByWeekday(days: readonly DayFacts[]): (number | null)[] {
	return Array.from({ length: 7 }, (_, weekday) =>
		factOf(
			"occupancy",
			days.filter(({ date }) => dayOfWeek(date) === weekday),
		),
	);
}
