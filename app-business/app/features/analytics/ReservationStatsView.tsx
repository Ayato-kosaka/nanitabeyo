import {
	BREAKDOWN_KEYS,
	type BreakdownKey,
	type ReservationReport,
	type SlotCount,
} from "@shared/contracts/analytics";
import { daysIn } from "@shared/domain/analytics";
import type { LedgerReasonCode } from "@shared/domain/ledger/reasons";
import { RESERVATION_SOURCES } from "@shared/domain/ledger/types";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatMinute, weekdayNames } from "../../lib/time";
import { useToday } from "../../offline";
import { useIsPhone } from "../ledger/useMediaQuery";
import { sourceMessages } from "../ledger/messages";
import { BreakdownPanel } from "./BreakdownTable";
import { ChartPanel } from "./ChartPanel";
import { CompareMenu, FilterBar, FilterMenu, PeriodMenu, Updated, useFilters } from "./Filters";
import { shortSpan, spanText, useFigures, useStamp, useStoreLink, type Figures } from "./format";
import { HEAT_VALUES, HeatGrid } from "./HeatGrid";
import { analyticsMessages, reservationStatsMessages } from "./messages";
import { factOf, FACT_STYLES } from "./metrics";
import { MetricStrip } from "./MetricStrip";
import {
	ActionLink,
	Delta,
	Failure,
	Frame,
	Headline,
	Loading,
	Message,
	Note,
	Panel,
	PanelBody,
	PanelLink,
	Segment,
	ShareLine,
	shareOf,
	Split,
	TABLE,
} from "./parts";
import { CHART_UNITS, compareFor, compareFrom, defaultUnit, periodFrom, type ChartUnit, type CompareChoice } from "./period";
import { factPoints } from "./series";
import { useReport } from "./useReport";
import { useStrip } from "./useStrip";

const METRICS = ["people", "booked", "cancelRate", "noShowRate", "declined", "occupancy"] as const;
type Metric = (typeof METRICS)[number];
const ALL = "all";

/** #2242 予約の分析。指標と推移 → 内訳 → 曜日と時間帯・満席によるお断り、の順に置く */
export function ReservationStatsView() {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const sources = useT(sourceMessages);
	const locale = useLocale();
	const { store } = useStore();
	const today = useToday();
	const legendText = useIsPhone() ? shortSpan : spanText;
	const link = useStoreLink();
	const { params, set, pick } = useFilters();
	const period = periodFrom(params, today);
	const choice = compareFrom(params);
	const source = RESERVATION_SOURCES.find((one) => one === params.get("source")) ?? null;
	const service = params.get("service");
	const query = useReport<ReservationReport>("reservations", {
		from: period.from,
		to: period.to,
		compare: compareFor(choice, period.preset),
		source,
		period: service,
	});
	const report = query.data;
	const figures = useFigures(report?.currency);
	const strip = useStrip<Metric>(figures);
	const stamp = useStamp();

	const metric = pick("metric", METRICS, "people");
	const unit = pick("unit", CHART_UNITS, defaultUnit(daysIn(period), !!FACT_STYLES[metric].isSparse));
	const names: Record<CompareChoice, string> = {
		previous: common("previousPeriod"),
		last_year: common("lastYearWeekday"),
		none: common("noCompare"),
	};
	const pastName = { previous: common("previousPeriod"), last_year: common("lastYear"), none: null }[choice];
	const days = report?.days ?? [];
	const previous = report?.previous ?? null;
	const isEmpty = !!report && days.every((day) => day.groups + day.requested + day.declined === 0);
	const isLoading = !report && !query.error;
	const failure = query.error && !report ? { error: query.error, onRetry: () => void query.refetch() } : null;
	const ledger = link("ledger");
	const exports = link("exports");
	const label = common(metric);
	const heat = pick("heat", HEAT_VALUES, "people");
	const services = report?.periods ?? [];
	const body = (rows: number, height: number, show: (report: ReservationReport) => ReactNode) =>
		failure ? <Failure {...failure} height={height} /> : report ? show(report) : <Loading rows={rows} />;
	return (
		<Frame title={t("title")}>
			<FilterBar
				more={
					<>
						<CompareMenu value={choice} names={names} onChange={(next) => set({ compare: next === "previous" ? null : next })} />
						<FilterMenu
							label={t("source")}
							value={source ?? ALL}
							choices={[
								{ value: ALL, label: common("all") },
								...RESERVATION_SOURCES.map((value) => ({ value, label: sources(value) })),
							]}
							isSet={source !== null}
							onChange={(next) => set({ source: next === ALL ? null : next })}
						/>
						<FilterMenu
							label={t("servicePeriod")}
							value={service ?? ALL}
							choices={[
								{ value: ALL, label: common("all") },
								...services.map(({ id, name, startMinute, endMinute }) => ({
									value: id,
									label: name,
									note: `${formatMinute(startMinute)}〜${formatMinute(endMinute)}`,
								})),
							]}
							isSet={service !== null}
							onChange={(next) => set({ service: next === ALL ? null : next })}
						/>
					</>
				}
				aside={
					<>
						{report && <Updated>{common("updated", { at: stamp(report.generatedMs) })}</Updated>}
						{exports && (
							<ActionLink to={`${exports}?from=${period.from}&to=${period.to}`}>{common("export")}</ActionLink>
						)}
					</>
				}>
				<PeriodMenu today={today} value={period} onChange={set} />
			</FilterBar>
			<div aria-busy={query.isPlaceholderData} className={cx(query.isPlaceholderData && "opacity-60")}>
				<Panel className="mb-4">
					<MetricStrip
						items={strip({
							ids: METRICS,
							styles: FACT_STYLES,
							valueOf: (id) => ({ current: factOf(id, days), previous: previous && factOf(id, previous) }),
							pastName,
							hasPast: previous !== null,
							isEmpty: isEmpty || !!failure,
						})}
						value={metric}
						onChange={(id) => set({ metric: id })}
						isLoading={isLoading}
					/>
					<ChartPanel
						label={label}
						points={factPoints(metric, days, previous, unit, locale, {
							month: (n) => common("monthName", { n }),
							week: (date) => common("fromDay", { date }),
						}, report?.recordedFrom ?? null)}
						style={FACT_STYLES[metric]}
						figures={figures}
						height={320}
						legend={{
							current: legendText(period, locale),
							past: previous && report!.compare && legendText(report!.compare, locale),
							hasWeekend: unit === "day",
						}}
						pastHead={previous && pastName}
						isTable={params.get("table") === "1"}
						onTable={(isTable) => set({ table: isTable ? "1" : null })}
						tools={
							<Segment<ChartUnit>
								label={common("bucket")}
								options={CHART_UNITS.map((value) => ({ value, label: common(value) }))}
								value={unit}
								onChange={(next) => set({ unit: next })}
							/>
						}
						about={common("about", { metric: label, text: common(`about_${metric}`) })}
						empty={
							isEmpty
								? {
										title: common("emptyTitle"),
										body: common("emptyBody", { hour: store.dayEndHour % 24 }),
										to: ledger,
										action: common("openLedger"),
									}
								: null
						}
						failure={failure}
						isLoading={isLoading}>
						{metric === "occupancy" && report?.stay && (
							<Note className="pt-1">
								{t("stay", {
									minutes: common("minutes", { n: Math.round(report.stay.averageMinutes) }),
									groups: figures.text("groups", report.stay.groups),
								})}
							</Note>
						)}
						{report?.hidden.includes("sales") && <Note className="pt-1">{common("salesHidden")}</Note>}
					</ChartPanel>
				</Panel>
				{report ? (
					<BreakdownPanel
						report={report}
						figures={figures}
						by={pick<BreakdownKey>("dim", BREAKDOWN_KEYS, "source")}
						onBy={(by) => set({ dim: by })}
						pastName={previous && pastName}
						picked={source}
						onPick={(next) => set({ source: next })}
					/>
				) : (
					<Panel title={t("breakdown")} className="mb-4">
						<PanelBody>{body(6, 240, () => null)}</PanelBody>
					</Panel>
				)}
				<Split>
					<Panel
						title={t("slots")}
						aside={
							<Segment
								label={t("slotsShow")}
								options={[
									{ value: "people", label: t("slotsPeople") },
									{ value: "declined", label: t("slotsDeclined") },
								]}
								value={heat}
								onChange={(next) => set({ heat: next })}
							/>
						}>
						<PanelBody className="pt-4">
							{body(7, 320, (ready) => (
								<HeatGrid report={ready} show={heat} figures={figures} />
							))}
						</PanelBody>
					</Panel>
					<Panel title={t("declinedTitle")} aside={<PanelLink to={link("availability")}>{t("changeSlots")}</PanelLink>}>
						<PanelBody>
							{body(6, 320, (ready) => (
								<Declined report={ready} figures={figures} pastName={previous && pastName} />
							))}
						</PanelBody>
					</Panel>
				</Split>
			</div>
		</Frame>
	);
}

function Declined({
	report: { declined, previous },
	figures,
	pastName,
}: {
	report: ReservationReport;
	figures: Figures;
	pastName: string | null;
}) {
	const t = useT(reservationStatsMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const groups = (count: number) => figures.text("groups", count);
	const reasons = reasonGroups(declined.reasons);
	const before = previous && factOf("declined", previous);
	return (
		<>
			<Headline {...figures.parts("groups", declined.groups)}>
				<Delta change={figures.change(FACT_STYLES.declined, declined.groups, before)} />
				<span>{t("declinedPeople", { people: figures.text("people", declined.people) })}</span>
			</Headline>
			{reasons.length === 0 ? (
				<Message body={t("declinedNone")} />
			) : (
				<table className={TABLE}>
					<thead>
						<tr>
							<th scope="col">{t("reason")}</th>
							<th scope="col">{t("groupsHead")}</th>
							{pastName && <th scope="col">{pastName}</th>}
						</tr>
					</thead>
					<tbody>
						{reasons.map((row) => (
							<tr key={row.key}>
								<td className="!whitespace-normal">
									{t(row.key)}
									<ShareLine
										share={shareOf(
											row.groups,
											reasons.map((one) => one.groups),
										)}
									/>
								</td>
								<td>{groups(row.groups)}</td>
								{pastName && <td className="text-ink-3">{groups(row.previousGroups ?? 0)}</td>}
							</tr>
						))}
					</tbody>
				</table>
			)}
			{declined.groups > 0 && (
				<dl className="border-t border-line-strong pt-3 leading-7">
					{declined.slots.length > 0 && <dt className="text-sub text-ink-3">{t("peaks")}</dt>}
					{busiest(declined.slots).map((slot) => (
						<dd key={`${slot.dayOfWeek}-${slot.hour}`} className="flex justify-between gap-3">
							<span>
								{common("weekday", { day: weekdayNames(locale)[slot.dayOfWeek]! })} {common("hour", { n: slot.hour })}
							</span>
							<span>{groups(slot.groups)}</span>
						</dd>
					))}
					<div className="mt-2 flex justify-between gap-3 border-t border-line pt-2">
						<dt>{t("recovered")}</dt>
						<dd>{groups(declined.recovered)}</dd>
					</div>
				</dl>
			)}
		</>
	);
}

const busiest = (slots: readonly SlotCount[]) =>
	slots.toSorted((a, b) => b.groups - a.groups || a.dayOfWeek - b.dayOfWeek || a.hour - b.hour).slice(0, 3);

/** 店舗にとっての対応が同じ理由は、1 行にまとめる */
const REASONS = {
	full: "full",
	no_table_for_party: "no_table",
	early_min_party: "no_table",
	arrival_limit: "limits",
	concurrent_limit: "limits",
	kept_for_store: "held",
	private_hire: "held",
	private_hire_conflict: "held",
} as const satisfies Partial<Record<LedgerReasonCode, string>>;
type ReasonRow = { key: (typeof REASONS)[keyof typeof REASONS] | "other"; groups: number; previousGroups: number | null };

function reasonGroups(reasons: ReservationReport["declined"]["reasons"]): ReasonRow[] {
	const rows = new Map<ReasonRow["key"], ReasonRow>();
	for (const { reason, groups, previousGroups } of reasons) {
		const key = reason in REASONS ? REASONS[reason as keyof typeof REASONS] : "other";
		const row = rows.get(key);
		rows.set(key, {
			key,
			groups: (row?.groups ?? 0) + groups,
			previousGroups: (row?.previousGroups ?? 0) + (previousGroups ?? 0),
		});
	}
	return [...rows.values()].toSorted((a, b) => b.groups - a.groups);
}
