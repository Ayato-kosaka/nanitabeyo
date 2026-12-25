import { type ReservationReport, type SlotCount } from "@shared/contracts/analytics";
import type { LedgerReasonCode } from "@shared/domain/ledger/reasons";
import { useState } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { weekdayNames } from "../../lib/time";
import { ChipGroup, EmptyState, ErrorState, Page, Section, SkeletonRows, Table } from "../../ui";
import { sourceMessages } from "../ledger/messages";
import { BarList, ColumnChart, HeatTable } from "./charts";
import { Figure, Figures } from "./Figure";
import { useNumbers } from "./format";
import { analyticsMessages, reservationStatsMessages } from "./messages";
import { PeriodBar, usePeriod } from "./PeriodBar";
import { SeatingTrend } from "./SeatingTrend";
import { useReport } from "./useReport";

/** 月曜から並べる。飲食店の 1 週間は、土日を続けて見る */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

export function ReservationStatsView() {
	const t = useT(reservationStatsMessages);
	const period = usePeriod();
	const { data, error, refetch, isPlaceholderData } = useReport<ReservationReport>("reservations", period.span);
	return (
		<Page title={t("title")} lead={t("lead")}>
			{error && !data ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !data ? (
				<SkeletonRows />
			) : (
				<>
					<PeriodBar {...period} />
					<div className={isPlaceholderData ? "opacity-60" : undefined} aria-busy={isPlaceholderData}>
						{data.totals.booked.groups + data.declined.groups === 0 ? (
							<EmptyState title={t("emptyTitle")} body={t("emptyBody")} />
						) : (
							<Body report={data} />
						)}
					</div>
				</>
			)}
		</Page>
	);
}

function Body({ report }: { report: ReservationReport }) {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const source = useT(sourceMessages);
	const { count, change, percent, average, money } = useNumbers();
	const { totals, previous, declined, sales, stay, guests } = report;
	const { booked, visited } = totals;
	const versus = (now: number, before: number | undefined) =>
		before === undefined
			? {}
			: { change: common("versusPeriod", { diff: change(now, before, "groups") }), trend: now - before };
	const partyName = (size: number) => (size >= 8 ? t("overEight") : count(size, "people"));
	return (
		<>
			<Section title={t("summary")}>
				<Figures>
					<Figure
						label={t("booked")}
						value={`${count(booked.groups, "groups")} ${count(booked.people, "people")}`}
						{...versus(booked.groups, previous?.booked.groups)}
					/>
					<Figure
						label={t("visited")}
						value={`${count(visited.groups, "groups")} ${count(visited.people, "people")}`}
						{...versus(visited.groups, previous?.visited.groups)}
						note={visited.groups > 0 && t("visitedSub", { size: average(visited.people, visited.groups) })}
					/>
					<Figure
						label={t("cancelRate")}
						value={count(totals.cancelled, "groups")}
						{...versus(totals.cancelled, previous?.cancelled)}
						note={
							booked.groups > 0 &&
							t("cancelSub", {
								groups: count(booked.groups, "groups"),
								rate: percent(totals.cancelled, booked.groups),
							})
						}
					/>
					<Figure
						label={t("noShow")}
						value={count(totals.noShow, "groups")}
						{...versus(totals.noShow, previous?.noShow)}
						note={
							totals.noShowBase > 0 &&
							t("noShowSub", {
								groups: count(totals.noShowBase, "groups"),
								rate: percent(totals.noShow, totals.noShowBase),
							})
						}
					/>
					<Figure
						label={t("declined")}
						value={count(declined.groups, "groups")}
						{...versus(declined.groups, declined.previousGroups ?? undefined)}
						note={declined.recovered > 0 && t("declinedSub", { groups: count(declined.recovered, "groups") })}
					/>
					{sales ? (
						<Figure
							label={t("sales")}
							value={money(sales.amount, sales.currency)}
							note={
								sales.people > 0 &&
								t("salesSub", {
									amount: money(sales.amount / sales.people, sales.currency),
									groups: count(sales.groups, "groups"),
								})
							}
						/>
					) : (
						!report.hidden.includes("sales") && (
							<Figure label={t("sales")} value={common("none")} note={t("salesNone")} />
						)
					)}
				</Figures>
				{report.hidden.includes("sales") && <p className="text-note text-ink-3">{t("salesHidden")}</p>}
				{!previous && <p className="text-note text-ink-3">{common("previousNone")}</p>}
			</Section>

			<Slots report={report} />
			<SeatingTrend report={report} />

			<Section title={t("channels")} description={t("channelsNote")}>
				<Table
					caption={t("channels")}
					rowKey={(row) => row.source}
					rows={report.channels}
					columns={[
						{ key: "source", header: t("channel"), isTitle: true, cell: (row) => source(row.source) },
						{
							key: "groups",
							header: t("groupsHead"),
							align: "right",
							cell: (row) => <strong className="font-bold">{count(row.groups, "groups")}</strong>,
						},
						{ key: "share", header: t("share"), align: "right", cell: (row) => percent(row.groups, booked.groups) },
						{ key: "people", header: t("peopleHead"), align: "right", cell: (row) => count(row.people, "people") },
						{
							key: "cancelled",
							header: t("cancelled"),
							align: "right",
							cell: (row) => count(row.cancelled, "groups"),
						},
						{ key: "noShow", header: t("noShowHead"), align: "right", cell: (row) => count(row.noShow, "groups") },
					]}
				/>
			</Section>

			<div className="grid gap-x-10 lg:grid-cols-2">
				<Occupancy report={report} />
				<Section title={t("reasons")} description={t("reasonsNote")}>
					{declined.groups === 0 ? (
						<p className="border-y border-line py-6 text-body text-ink-3">{t("reasonsNone")}</p>
					) : (
						<BarList
							label={t("reasons")}
							items={reasonGroups(declined.reasons).map(({ key, groups }) => ({
								key,
								name: t(key),
								value: groups,
								text: count(groups, "groups"),
							}))}
						/>
					)}
				</Section>
				<Section title={t("partySizes")}>
					<ColumnChart
						showValues
						label={t("partySizesLabel")}
						nameHead={t("partySizes")}
						valueHead={t("groupsHead")}
						format={(value) => count(value, "groups")}
						items={report.partySizes.map(({ size, groups }) => ({
							key: String(size),
							label: partyName(size),
							name: partyName(size),
							value: groups,
						}))}
					/>
				</Section>
				<Section title={t("leadTimes")} description={t("leadNote")}>
					<BarList
						label={t("leadTimes")}
						items={report.leadTimes.map(({ lead, groups }) => ({
							key: lead,
							name: t(lead),
							value: groups,
							text: count(groups, "groups"),
						}))}
					/>
				</Section>
				<Section title={t("guests")} description={t("guestsNote")}>
					<BarList
						label={t("guests")}
						items={(["first", "repeat", "unknown"] as const).map((key) => ({
							key,
							name: t(key),
							value: guests[key],
							text: `${count(guests[key], "groups")}（${percent(guests[key], visited.groups)}）`,
						}))}
					/>
				</Section>
				<Section title={t("stay")}>
					<p className="text-figure font-bold">
						{stay ? count(Math.round(stay.averageMinutes), "minutes") : common("none")}
					</p>
					{stay && (
						<p className="-mt-2 text-note text-ink-3">
							{t("stayValue", {
								groups: count(stay.groups, "groups"),
							})}
						</p>
					)}
				</Section>
			</div>
		</>
	);
}

/** 曜日 × 時。来店・予約は «1 営業日あたりの人数»、お断りは期間の合計 */
function Slots({ report }: { report: ReservationReport }) {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { number } = useNumbers();
	const [mode, setMode] = useState<"booked" | "declined">("booked");
	const isBooked = mode === "booked";
	const cells = isBooked ? report.slots : report.declined.slots;
	const valueOf = (day: number, hour: number) => {
		const cell = cells.find((slot: SlotCount) => slot.dayOfWeek === day && slot.hour === hour);
		if (!cell) return 0;
		return isBooked ? cell.people / Math.max(1, report.openDays[day] ?? 0) : cell.groups;
	};
	// 切り替えても列が動かないよう、両方の時刻を通した幅にする
	const hours = [...report.slots, ...report.declined.slots].map((slot) => slot.hour);
	const from = Math.min(...hours);
	const columns = hours.length === 0 ? [] : Array.from({ length: Math.max(...hours) - from + 1 }, (_, i) => from + i);
	const names = weekdayNames(locale);
	return (
		<Section title={t("slots")} description={t(isBooked ? "slotsNote" : "slotsDeclinedNote")} className="max-w-[960px]">
			<ChipGroup
				label={t("showing")}
				options={[
					{ value: "booked", label: t("slotsBooked") },
					{ value: "declined", label: t("slotsDeclined") },
				]}
				value={mode}
				onChange={setMode}
			/>
			{cells.length === 0 ? (
				<p className="border-y border-line py-6 text-body text-ink-3">{t("slotsNone")}</p>
			) : (
				<HeatTable
					label={t(isBooked ? "slotsBooked" : "slotsDeclined")}
					corner={t("dayOfWeek")}
					columnUnit={t("hourUnit")}
					columns={columns.map((hour) => ({
						key: String(hour),
						label: String(hour),
						name: common("hour", { n: hour }),
					}))}
					rows={WEEK.map((day) => ({
						key: String(day),
						label: names[day]!,
						values: columns.map((hour) => valueOf(day, hour)),
					}))}
					// 1 名に満たない平均を 0 と書かない
					format={(value) => (value < 1 ? "<1" : number(value))}
				/>
			)}
		</Section>
	);
}

function Occupancy({ report }: { report: ReservationReport }) {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const { percent } = useNumbers();
	const names = weekdayNames(useLocale());
	const days = WEEK.map((day) => report.occupancy.find((row) => row.dayOfWeek === day)).filter(
		(row) => row !== undefined,
	);
	return (
		<Section title={t("occupancy")} description={t("occupancyNote")}>
			<BarList
				label={t("occupancy")}
				items={days.map(({ dayOfWeek, usedSeatMinutes, openSeatMinutes }) => ({
					key: String(dayOfWeek),
					name: common("weekday", { day: names[dayOfWeek]! }),
					value: openSeatMinutes === 0 ? 0 : usedSeatMinutes / openSeatMinutes,
					text: percent(usedSeatMinutes, openSeatMinutes),
				}))}
				max={1}
			/>
		</Section>
	);
}

/** 画面で分ける理由。席の数で断ったものは «満席» と «人数に合う席がない» だけを分ける */
const REASONS = {
	web_closed: "web_closed",
	party_out_of_range: "party_out_of_range",
	too_far: "too_far",
	closed_day: "closed_day",
	outside_hours: "outside_hours",
	course_unavailable: "course_unavailable",
	course_cutoff: "course_cutoff",
	course_sold_out: "course_sold_out",
	too_late: "too_late",
	full: "full",
	no_table_for_party: "no_table",
	early_min_party: "no_table",
	arrival_limit: "limits",
	concurrent_limit: "limits",
	kept_for_store: "held",
	private_hire: "held",
	private_hire_conflict: "held",
} as const satisfies Partial<Record<LedgerReasonCode, string>>;
type ReasonKey = (typeof REASONS)[keyof typeof REASONS] | "other";

function reasonGroups(reasons: ReservationReport["declined"]["reasons"]): { key: ReasonKey; groups: number }[] {
	const totals = new Map<ReasonKey, number>();
	for (const { reason, groups } of reasons) {
		const key: ReasonKey = reason in REASONS ? REASONS[reason as keyof typeof REASONS] : "other";
		totals.set(key, (totals.get(key) ?? 0) + groups);
	}
	return [...totals].map(([key, groups]) => ({ key, groups })).sort((a, b) => b.groups - a.groups);
}
