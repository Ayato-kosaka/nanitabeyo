import type { WeekDish, WeekReport } from "@shared/contracts/analytics";
import { daysIn, type WeekAction } from "@shared/domain/analytics";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { addDays, formatDate, formatDateShort, weekdayNames } from "../../lib/time";
import { useToday } from "../../offline";
import { useIsPhone } from "../../lib/useMediaQuery";
import { Pill } from "../../ui";
import { ChannelTable } from "./ChannelTable";
import { ChartPanel, Key } from "./ChartPanel";
import { CompareMenu, DateStepper, FilterBar, useFilters } from "./Filters";
import { spanText, useFigures, useStamp, useStoreLink } from "./format";
import { analyticsMessages, weekMessages } from "./messages";
import { factOf, FACT_STYLES } from "./metrics";
import { MetricStrip } from "./MetricStrip";
import {
	ActionButton,
	ActionLink,
	Advice,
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
	SmallLink,
	Split,
} from "./parts";
import { WeekPaper } from "./Paper";
import { compareFrom, type CompareChoice } from "./period";
import { Photo } from "./Photo";
import { factPoints, spanOf } from "./series";
import { useReport } from "./useReport";
import { useStrip } from "./useStrip";

const WITH_SALES = ["people", "sales", "spend", "noShowRate", "declined"] as const;
const WITHOUT_SALES = ["people", "groups", "noShowRate", "declined"] as const;
const METRICS = [...WITH_SALES, "groups"] as const;
type Metric = (typeof METRICS)[number];

/**
 * #2242 週間レポート。日ごとの実績 → これからの 7 日 → 料理と経路、の順に置く。
 * PC では、指標・グラフ・今後 7 日間がスクロールなしで見える。
 */
export function WeekView() {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const today = useToday();
	const isPhone = useIsPhone();
	const link = useStoreLink();
	const filters = useFilters();
	const { params, set, pick } = filters;
	const yesterday = addDays(today, -1);
	const wanted = params.get("week");
	/** null は最新の週（昨日まで）。昨日より後の週は、まだ終わっていない */
	const to = wanted && /^\d{4}-\d{2}-\d{2}$/.test(wanted) && wanted < yesterday ? wanted : null;
	const compare = compareFrom(params);
	const query = useReport<WeekReport>("week", { to, compare });
	const report = query.data;
	const figures = useFigures(report?.currency);
	const strip = useStrip<Metric>(figures);
	const stamp = useStamp();

	const ids: readonly Metric[] = can("analytics:read_sales") ? WITH_SALES : WITHOUT_SALES;
	const chosen = pick("metric", METRICS, "people");
	const metric = ids.includes(chosen) ? chosen : "people";
	const end = report?.to ?? to ?? yesterday;
	const span = { from: addDays(end, -6), to: end };
	const goTo = (date: string) => set({ week: date < yesterday ? date : null });
	const names: Record<CompareChoice, string> = {
		previous: common("previousWeek"),
		last_year: common("lastYearWeek"),
		none: common("noCompare"),
	};
	const pastName = { previous: common("previousWeek"), last_year: common("lastYear"), none: null }[compare];
	const days = report?.days ?? [];
	const previous = report?.previous ?? null;
	const isEmpty = !!report && days.every((day) => day.groups + day.requested + day.declined === 0);
	const isLoading = !report && !query.error;
	const failure = query.error && !report ? { error: query.error, onRetry: () => void query.refetch() } : null;
	const ledger = link("ledger");
	const actionOf = (...kinds: WeekAction["kind"][]) => report?.actions.find(({ kind }) => kinds.includes(kind));
	const label = common(metric);
	const items = strip({
		ids,
		styles: FACT_STYLES,
		valueOf: (id) => ({ current: factOf(id, days), previous: previous && factOf(id, previous) }),
		pastName,
		hasPast: previous !== null,
		isEmpty: isEmpty || !!failure,
	});
	return (
		<>
			<Frame title={t("title")} lead={t("lead")} updated={!!report && stamp(report.generatedMs)}>
				<FilterBar
					more={
						<CompareMenu
							value={compare}
							names={names}
							onChange={(next) => set({ compare: next === "previous" ? null : next })}
						/>
					}
					aside={
						<>
							<ActionButton onClick={() => window.print()}>{common("print")}</ActionButton>
						</>
					}>
					<DateStepper
						label={
							isPhone
								? `${formatDateShort(span.from, locale)}〜${formatDateShort(span.to, locale)}`
								: `${formatDate(span.from, locale)}〜${formatDate(span.to, locale)}`
						}
						calendarLabel={t("calendar", { range: spanText(span, locale) })}
						value={span.to}
						today={today}
						earlier={t("earlier")}
						later={t("later")}
						onEarlier={() => goTo(addDays(end, -7))}
						onLater={end < yesterday ? () => goTo(addDays(end, 7)) : undefined}
						// 週の区切りは «昨日まで» から 7 日ずつ。選んだ日を含む週を開く
						onPick={(date) =>
							goTo(addDays(yesterday, -7 * Math.floor((daysIn({ from: date, to: yesterday }) - 1) / 7)))
						}
						isDisabled={(date) => date >= today}
					/>
				</FilterBar>
				<div aria-busy={query.isPlaceholderData} className={cx(query.isPlaceholderData && "opacity-60")}>
					<Split>
						<Panel>
							<MetricStrip items={items} value={metric} onChange={(id) => set({ metric: id })} isLoading={isLoading} />
							<ChartPanel
								label={label}
								points={factPoints(
									metric,
									days,
									previous,
									"day",
									locale,
									{ month: String, week: String },
									report?.recordedFrom ?? null,
								)}
								style={FACT_STYLES[metric]}
								figures={figures}
								height={300}
								legend={{ current: spanText(span, locale), past: previous && spanText(spanOf(previous), locale) }}
								pastHead={previous && pastName}
								isTable={params.get("table") === "1"}
								onTable={(isTable) => set({ table: isTable ? "1" : null })}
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
								{metric === "declined" && <MetricAdvice action={actionOf("open_waitlist", "add_seats")} />}
								{metric === "noShowRate" && <MetricAdvice action={actionOf("reduce_no_show")} />}
								{compare === "previous" && report?.comparableFrom && (
									<Note className="pt-1">
										{t("comparableFrom", { date: formatDate(report.comparableFrom, locale) })}
									</Note>
								)}
								{report?.hidden.includes("sales") && <Note className="pt-1">{common("salesHidden")}</Note>}
							</ChartPanel>
						</Panel>
						<Panel title={t("upcoming")} aside={<PanelLink to={ledger}>{common("openLedger")}</PanelLink>}>
							<PanelBody>
								{failure ? (
									<Failure {...failure} height={360} />
								) : report ? (
									<Upcoming days={report.upcoming} weak={actionOf("fill_day")} />
								) : (
									<Loading rows={8} />
								)}
							</PanelBody>
						</Panel>
					</Split>
					<Split>
						{report?.dishes === null ? null : (
							<Panel
								title={t("dishes")}
								aside={<PanelLink to={link("analytics/discovery")}>{t("openDiscovery")}</PanelLink>}>
								<PanelBody>
									{failure ? (
										<Failure {...failure} height={240} />
									) : report ? (
										<Dishes dishes={report.dishes!} advice={actionOf("publish_menu", "add_photos")} />
									) : (
										<Loading rows={5} />
									)}
								</PanelBody>
							</Panel>
						)}
						<Panel
							title={t("channels")}
							aside={<PanelLink to={link("analytics/reservations")}>{t("openReservations")}</PanelLink>}>
							<PanelBody>
								{failure ? (
									<Failure {...failure} height={240} />
								) : report ? (
									<ChannelTable rows={report.channels} figures={figures} limit={5} pastName={previous && pastName} />
								) : (
									<Loading rows={6} />
								)}
							</PanelBody>
						</Panel>
					</Split>
				</div>
			</Frame>
			{report && <WeekPaper report={report} items={items} figures={figures} pastName={previous && pastName} />}
		</>
	);
}

/** 指標の根拠になる数値の下に置く助言。1 件だけ */
function MetricAdvice({ action }: { action: WeekAction | undefined }) {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const link = useStoreLink();
	const groups = (count: number) => `${count}${common("unit_groups")}`;
	switch (action?.kind) {
		case "add_seats":
			return (
				<Advice
					isBad
					text={t("add_seats", {
						day: common("weekday", { day: weekdayNames(locale)[action.dayOfWeek]! }),
						hour: common("hour", { n: action.hour }),
						groups: groups(action.peakGroups),
					})}
					action={<SmallLink to={link("availability")}>{t("add_seats_go")}</SmallLink>}
				/>
			);
		case "open_waitlist":
			return (
				<Advice
					text={t("open_waitlist")}
					action={<SmallLink to={link("settings/reception")}>{t("open_waitlist_go")}</SmallLink>}
				/>
			);
		case "reduce_no_show":
			return (
				<Advice
					isBad
					text={t("reduce_no_show", { groups: groups(action.groups) })}
					action={<SmallLink to={link("settings/messages")}>{t("reduce_no_show_go")}</SmallLink>}
				/>
			);
		default:
			return null;
	}
}

/** 今後 7 日間。受付済みの人数と、過去 4 週の同じ時点の平均を、同じ物差しで並べる */
function Upcoming({ days, weak }: { days: WeekReport["upcoming"]; weak: WeekAction | undefined }) {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const figures = useFigures();
	const link = useStoreLink();
	const total = days.reduce((sum, { people }) => sum + people, 0);
	const known = days.flatMap(({ usualPeople }) => (usualPeople === null ? [] : [usualPeople]));
	const usual = known.length === days.length ? known.reduce((sum, people) => sum + people, 0) : null;
	const max = Math.max(1, ...days.flatMap(({ people, usualPeople }) => [people, usualPeople ?? 0]));
	const people = (count: number) => figures.text("people", count);
	const width = (count: number) => `${(count / max) * 100}%`;
	return (
		<>
			<Headline {...figures.parts("people", total)}>
				{usual === null ? (
					t("noUsual")
				) : (
					<>
						<Pill>
							<Delta change={figures.change(FACT_STYLES.people, total, usual)} />
						</Pill>
						<span>{t("vsUsual")}</span>
						<span>{t("usual", { people: people(usual) })}</span>
					</>
				)}
			</Headline>
			<ul className="@container">
				{days.map((day) => {
					const date = formatDateShort(day.date, locale);
					const isWeak = weak?.kind === "fill_day" && weak.date === day.date;
					return (
						<li
							key={day.date}
							className="grid grid-cols-[84px_minmax(0,1fr)_44px] grid-rows-[44px] items-center gap-x-3 border-t border-line first:border-t-0">
							<span>{date}</span>
							{day.isClosed && day.people === 0 ? (
								<span className="col-span-2 text-note text-ink-3">{common("closed")}</span>
							) : (
								<>
									<span aria-hidden className="relative h-4">
										<span
											className="absolute inset-y-0 left-0 rounded-r-[3px] bg-(--chart)"
											style={{ width: width(day.people) }}
										/>
										{day.usualPeople !== null && (
											<span
												className="absolute -top-[3px] h-[22px] w-0.5 bg-ink-2"
												style={{ left: `min(${width(day.usualPeople)}, calc(100% - 2px))` }}
											/>
										)}
									</span>
									<span className="text-right">
										<span aria-hidden>{people(day.people)}</span>
										<span className="sr-only">
											{day.usualPeople === null
												? people(day.people)
												: t("upcomingRowUsual", { date, people: people(day.people), usual: people(day.usualPeople) })}
										</span>
									</span>
								</>
							)}
							{isWeak && (
								<span className="col-span-2 col-start-2 -mt-1.5 mb-2.5 flex items-center justify-between gap-2 text-sub whitespace-nowrap @max-[370px]:col-span-3 @max-[370px]:col-start-1">
									<span className="text-bad">{t("fill_day", { people: people(weak.usualPeople - weak.people) })}</span>
									<SmallLink to={link("coupons")}>{t("fill_day_go")}</SmallLink>
								</span>
							)}
						</li>
					);
				})}
			</ul>
			<ul className="mt-3 flex flex-wrap gap-x-4 text-sub text-ink-2">
				<Key className="size-3 rounded-[2px]" color="var(--chart)">
					{t("legendBooked")}
				</Key>
				{known.length > 0 && (
					<Key className="h-3.5 w-0.5" color="var(--ink-2)">
						{t("legendUsual")}
					</Key>
				)}
			</ul>
		</>
	);
}

function Dishes({ dishes, advice }: { dishes: readonly WeekDish[]; advice: WeekAction | undefined }) {
	const t = useT(weekMessages);
	const figures = useFigures();
	const link = useStoreLink();
	const posts = link("analytics/discovery");
	const videos = link("videos");
	return (
		<>
			{dishes.length === 0 ? (
				<Message
					title={t("noDishes")}
					body={t("noDishesBody")}
					action={videos && <ActionLink to={videos}>{t("toVideos")}</ActionLink>}
				/>
			) : (
				<ul className="grid grid-cols-5 gap-4 max-md:-mx-4 max-md:flex max-md:gap-3 max-md:overflow-x-auto max-md:px-4 max-md:[scrollbar-width:none]">
					{dishes.map((dish) => (
						<li key={dish.dishMediaId} className="min-w-0 max-md:w-[132px] max-md:shrink-0">
							<DishCard to={posts}>
								<Photo dish={dish} className="aspect-3/4 w-full rounded-m" isLarge />
								{/* 料理の名前が 1 行に収まらない場合も、表示回数と予約の位置をほかの料理とそろえる */}
								<span className="mt-2 mb-auto">
									<strong className="line-clamp-2 text-data [overflow-wrap:anywhere]">
										{dish.dishName ?? t("video")}
									</strong>
								</span>
								<span className="flex justify-between text-sub leading-5 text-ink-2">
									{t("views")}
									<span>{dish.impressions === null ? t("few") : figures.text("times", dish.impressions)}</span>
								</span>
								<span className="flex justify-between text-sub leading-5 text-ink-2">
									{t("reservations")}
									<span>{figures.text("groups", dish.reservations)}</span>
								</span>
							</DishCard>
						</li>
					))}
				</ul>
			)}
			{advice?.kind === "publish_menu" && (
				<Advice text={t("publish_menu")} action={<SmallLink to={link("menus")}>{t("publish_menu_go")}</SmallLink>} />
			)}
			{advice?.kind === "add_photos" && (
				<Advice
					text={t("add_photos", { n: advice.photoCount })}
					action={<SmallLink to={link("menus")}>{t("add_photos_go")}</SmallLink>}
				/>
			)}
		</>
	);
}
const DishCard = ({ to, children }: { to: string | null; children: ReactNode }) =>
	to ? (
		<Link to={to} className="flex h-full flex-col rounded-m">
			{children}
		</Link>
	) : (
		<div className="flex h-full flex-col">{children}</div>
	);
