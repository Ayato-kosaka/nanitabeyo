import type { Breakdown, DayReport } from "@shared/contracts/analytics";
import { VISIT_METRICS } from "@shared/domain/analytics";
import { isServiceDate } from "@shared/domain/serviceDate";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { useToday } from "../../offline";
import { useIsPhone } from "../../lib/useMediaQuery";
import { ChannelTable } from "./ChannelTable";
import { ChartPanel } from "./ChartPanel";
import { dayMessages } from "./dayMessages";
import { guestRows, Notes, useDayFacts, useNextFacts } from "./dayParts";
import { DeclinedRecords } from "./DeclinedRecords";
import { CompareMenu, DateStepper, FilterBar, useFilters } from "./Filters";
import { dayText, useFigures, useStamp, useStoreLink, type Figures } from "./format";
import { analyticsMessages } from "./messages";
import { factOf, FACT_STYLES } from "./metrics";
import { MetricStrip } from "./MetricStrip";
import { DayPaper } from "./Paper";
import {
	ActionButton,
	Advice,
	Facts,
	Failure,
	Frame,
	Headline,
	Loading,
	Message,
	Note,
	Panel,
	PanelBody,
	PanelLink,
	SmallLink,
	Split,
	TABLE,
	Thirds,
} from "./parts";
import { compareFrom, type CompareChoice } from "./period";
import type { TrendPoint } from "./series";
import { useReport } from "./useReport";
import { useStrip } from "./useStrip";

const WITH_SALES = ["people", "groups", "sales", "spend"] as const;
const WITHOUT_SALES = ["people", "groups", "booked", "noShowRate"] as const;
const METRICS = [...WITH_SALES, "booked", "noShowRate"] as const;
type Metric = (typeof METRICS)[number];

/** #2242 日報。その日の締めの確認 → 翌営業日の準備 → 内訳と連絡事項、の順に置く */
export function DayReportView() {
	const t = useT(dayMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { can } = useStore();
	const today = useToday();
	const isPhone = useIsPhone();
	const link = useStoreLink();
	const { params, set, pick } = useFilters();
	const wanted = params.get("date") ?? "";
	const compare = compareFrom(params);
	const query = useReport<DayReport>("day", {
		date: isServiceDate(wanted) && wanted <= today ? wanted : null,
		compare,
	});
	const report = query.data;
	const figures = useFigures(report?.currency);
	const strip = useStrip<Metric>(figures);
	const stamp = useStamp();

	const ids: readonly Metric[] = can("analytics:read_sales") ? WITH_SALES : WITHOUT_SALES;
	const chosen = pick("metric", METRICS, "people");
	const metric = ids.includes(chosen) ? chosen : "people";
	const date = report?.date ?? (isServiceDate(wanted) ? wanted : today);
	const names: Record<CompareChoice, string> = {
		previous: common("previousWeekday"),
		last_year: common("lastYearWeekday"),
		none: common("noCompare"),
	};
	const pastName = { previous: common("previousWeek"), last_year: common("lastYear"), none: null }[compare];
	const previous = report?.previous ?? null;
	const facts = report?.facts;
	const isEmpty = !!facts && facts.groups + facts.requested + facts.declined === 0;
	const isLoading = !report && !query.error;
	const failure = query.error && !report ? { error: query.error, onRetry: () => void query.refetch() } : null;
	const label = common(metric);
	const ledger = link("ledger");
	const list = link("ledger/list");
	const notes = link("notes");
	/** 営業時間の長い店舗では、右の «翌営業日の予約» の行が増える。その分だけグラフも高くし、下に空白を残さない */
	const chartHeight = 280 + Math.max(0, (report?.next.hours.length ?? 0) - 6) * 44;
	const goTo = (next: string) => set({ date: next });
	const points = report
		? hourPoints(
				report,
				metric,
				(n) => common("hourShort", { n }),
				(n) => common("hour", { n }),
			)
		: [];
	const items = strip({
		ids,
		styles: FACT_STYLES,
		valueOf: (id) => ({
			current: facts ? factOf(id, [facts]) : null,
			previous: previous && factOf(id, [previous]),
		}),
		pastName,
		hasPast: previous !== null,
		isEmpty: isEmpty || !!failure,
	});
	const past = previous && pastName;
	const body = (rows: number, show: (report: DayReport) => ReactNode) =>
		failure ? <Failure {...failure} height={200} /> : report ? show(report) : <Loading rows={rows} />;
	return (
		<>
			<Frame title={t("title")} lead={t("lead")} updated={!!report && stamp(report.generatedMs)}>
				<FilterBar
					more={
						<CompareMenu
							value={compare}
							names={names}
							shown={
								report?.compareDate && !isPhone
									? t("compareOn", { name: names[compare], date: dayText(report.compareDate, locale) })
									: undefined
							}
							onChange={(next) => set({ compare: next === "previous" ? null : next })}
						/>
					}
					aside={
						<>
							<ActionButton onClick={() => window.print()}>{common("print")}</ActionButton>
						</>
					}>
					<DateStepper
						label={formatDate(date, locale)}
						calendarLabel={t("calendar", { date: formatDate(date, locale) })}
						value={date}
						today={today}
						earlier={t("earlier")}
						later={t("later")}
						onEarlier={() => report && goTo(report.previousOpenDate)}
						onLater={report?.nextOpenDate ? () => goTo(report.nextOpenDate!) : undefined}
						onPick={goTo}
						isDisabled={(day) => day > today}
					/>
				</FilterBar>
				<div aria-busy={query.isPlaceholderData} className={cx(query.isPlaceholderData && "opacity-60")}>
					<Split>
						<Panel>
							<MetricStrip items={items} value={metric} onChange={(id) => set({ metric: id })} isLoading={isLoading} />
							<ChartPanel
								label={label}
								points={points}
								style={FACT_STYLES[metric]}
								figures={figures}
								height={chartHeight}
								legend={{
									current: dayText(date, locale),
									past: previous && report?.compareDate ? dayText(report.compareDate, locale) : null,
								}}
								pastHead={past}
								isTable={params.get("table") === "1"}
								onTable={(isTable) => set({ table: isTable ? "1" : null })}
								about={common("about", { metric: label, text: common(`about_${metric}`) })}
								empty={
									isEmpty
										? { title: t("emptyTitle"), body: t("emptyBody"), to: ledger, action: common("openLedger") }
										: null
								}
								failure={failure}
								isLoading={isLoading}>
								{report && !report.isOver && <Note className="pt-1">{t("running")}</Note>}
								{report?.hidden.includes("sales") && <Note className="pt-1">{common("salesHidden")}</Note>}
								{report?.isOver && report.unsettled.groups > 0 && (
									<Advice
										isBad
										text={t("unsettled", { groups: figures.text("groups", report.unsettled.groups) })}
										action={<SmallLink to={list && `${list}?date=${report.date}`}>{t("unsettledGo")}</SmallLink>}
									/>
								)}
							</ChartPanel>
						</Panel>
						<Panel title={t("next")} aside={<PanelLink to={ledger}>{common("openLedger")}</PanelLink>}>
							<PanelBody>
								{body(8, (ready) => (
									<NextDay next={ready.next} figures={figures} />
								))}
							</PanelBody>
						</Panel>
					</Split>
					<Thirds>
						<Panel title={t("channels")}>
							<PanelBody>
								{body(4, (ready) => (
									<ChannelTable rows={ready.channels} figures={figures} pastName={past} />
								))}
							</PanelBody>
						</Panel>
						<Panel title={t("guests")}>
							<PanelBody>
								{body(6, (ready) => (
									<Guests report={ready} figures={figures} />
								))}
							</PanelBody>
						</Panel>
						<Panel
							title={t("notes")}
							aside={<PanelLink to={notes && `${notes}?date=${date}`}>{t("addNote")}</PanelLink>}>
							<PanelBody>
								{body(4, (ready) => (
									<Notes notes={ready.notes} />
								))}
							</PanelBody>
						</Panel>
					</Thirds>
					{report && report.courses.length > 0 && (
						<Panel title={t("courses")}>
							<PanelBody>
								<table className={TABLE}>
									<thead>
										<tr>
											<th scope="col">{t("course")}</th>
											<th scope="col">{t("quantity")}</th>
											<th scope="col">{common("groups")}</th>
										</tr>
									</thead>
									<tbody>
										{report.courses.map((course) => (
											<tr key={course.name}>
												<td className="!whitespace-normal">{course.name}</td>
												<td>{figures.text("people", course.quantity)}</td>
												<td>{figures.text("groups", course.groups)}</td>
											</tr>
										))}
									</tbody>
								</table>
							</PanelBody>
						</Panel>
					)}
				</div>
			</Frame>
			{report && (
				<DayPaper
					report={report}
					items={items}
					figures={figures}
					pastName={past}
					points={hourPoints(
						report,
						"people",
						(n) => common("hourShort", { n }),
						(n) => common("hour", { n }),
					)}
				/>
			)}
		</>
	);
}

/** 来店の無い時も棒の場所を空ける。詰めると、18 時の隣に 21 時が並ぶ */
function hourPoints(
	{ hours, previous }: DayReport,
	metric: Metric,
	short: (hour: number) => string,
	long: (hour: number) => string,
): TrendPoint[] {
	const rows = new Map<number, Breakdown>(hours.map((row) => [Number(row.key), row]));
	if (rows.size === 0) return [];
	const value = VISIT_METRICS[metric];
	return hoursBetween([...rows.keys()]).map((hour) => {
		const row = rows.get(hour);
		return {
			key: String(hour),
			label: short(hour),
			title: long(hour),
			value: row ? value(row.current) : 0,
			past: previous && (row?.previous ? value(row.previous) : 0),
		};
	});
}
function hoursBetween(hours: readonly number[]): number[] {
	const first = Math.min(...hours);
	return Array.from({ length: Math.max(...hours) - first + 1 }, (_, index) => first + index);
}

function NextDay({ next, figures }: { next: DayReport["next"]; figures: Figures }) {
	const t = useT(dayMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const facts = useNextFacts(next, figures);
	const max = Math.max(1, ...next.hours.map(({ people }) => people));
	return (
		<>
			<Headline {...figures.parts("people", next.people)}>
				<span>{formatDate(next.date, locale)}</span>
				<span>{figures.text("groups", next.groups)}</span>
			</Headline>
			{next.groups === 0 ? (
				<Message body={t("nextNone")} height={160} />
			) : (
				<>
					<ul>
						{next.hours.map(({ hour, people }) => (
							<li
								key={hour}
								className="grid h-11 grid-cols-[84px_minmax(0,1fr)_44px] items-center gap-x-3 border-t border-line first:border-t-0">
								<span>{common("hour", { n: hour })}</span>
								<span aria-hidden className="h-4">
									<span
										className="block h-full rounded-r-[3px] bg-(--chart)"
										style={{ width: `${(people / max) * 100}%` }}
									/>
								</span>
								<span className="text-right">{figures.text("people", people)}</span>
							</li>
						))}
					</ul>
					<Facts className="mt-2 border-t border-line-strong pt-2" rows={facts} />
				</>
			)}
		</>
	);
}
const GUEST_COLORS = { first: "var(--chart)", repeat: "var(--chart-mid)", unknown: "var(--chart-rest)" };
function Guests({ report, figures }: { report: DayReport; figures: Figures }) {
	const t = useT(dayMessages);
	const rows = guestRows(report);
	const facts = useDayFacts(report, figures);
	const total = rows.reduce((sum, { groups }) => sum + groups, 0);
	return (
		<>
			{total > 0 && (
				<div aria-hidden className="mt-1 mb-3 flex h-5 gap-0.5 overflow-hidden rounded-[3px]">
					{rows.map(
						({ kind, groups }) =>
							groups > 0 && (
								<span key={kind} style={{ width: `${(groups / total) * 100}%`, backgroundColor: GUEST_COLORS[kind] }} />
							),
					)}
				</div>
			)}
			<dl>
				{rows.map(({ kind, groups }) => (
					<div key={kind} className="grid min-h-9 grid-cols-[14px_1fr_auto] items-center gap-x-2">
						<span aria-hidden className="size-3 rounded-[2px]" style={{ backgroundColor: GUEST_COLORS[kind] }} />
						<dt>{t(kind)}</dt>
						<dd className="flex text-right">
							{figures.text("groups", groups)}
							<span className="w-14 text-ink-3">{figures.percent(groups, total, 0)}</span>
						</dd>
					</div>
				))}
			</dl>
			<Facts className="mt-3 border-t border-line-strong pt-2" rows={facts} />
			<Seating report={report} figures={figures} />
		</>
	);
}

/** 満席によるお断りと、ほかの予約の席を移して受けた予約（#2303）。記録の確認と取り消しもここから行う */
function Seating({ report: { date, declined, moved }, figures }: { report: DayReport; figures: Figures }) {
	const t = useT(dayMessages);
	const groups = (count: number) => figures.text("groups", count);
	const rows = [
		{
			key: "declined",
			count: declined.groups,
			notes: [
				declined.recovered > 0 && t("recoveredSub", { groups: groups(declined.recovered) }),
				declined.others > 0 && t("declinedOthers", { groups: groups(declined.others) }),
			],
		},
		{
			key: "moved",
			count: moved.groups,
			notes: [moved.confirmed > 0 && t("movedSub", { groups: groups(moved.confirmed) })],
		},
	] as const;
	return (
		<dl className="mt-2 border-t border-line pt-2">
			{rows.map(({ key, count, notes }) => (
				<div key={key} className="grid grid-cols-[1fr_auto] gap-x-3 leading-8">
					<dt>{t(key)}</dt>
					<dd>{groups(count)}</dd>
					{notes.map(
						(note) =>
							note && (
								<dd key={note} className="col-span-2 pb-1 text-sub leading-5 text-ink-3">
									{note}
								</dd>
							),
					)}
					{key === "declined" && (
						<dd className="col-span-2">
							<DeclinedRecords date={date} className="-ml-4 text-left" />
						</dd>
					)}
				</div>
			))}
		</dl>
	);
}
