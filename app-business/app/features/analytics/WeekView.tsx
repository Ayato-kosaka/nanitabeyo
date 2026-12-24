import type { WeekReport } from "@shared/contracts/analytics";
import type { WeekAction } from "@shared/domain/analytics";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { addDays, dayOfWeek, formatDate, weekdayNames } from "../../lib/time";
import { Button, ErrorState, IconButton, LinkButton, Notice, Page, Section, SkeletonRows } from "../../ui";
import { ColumnChart } from "./charts";
import { Figure, Figures } from "./Figure";
import { useNumbers, useStoreLink } from "./format";
import { analyticsMessages, weekMessages } from "./messages";
import { useReport } from "./useReport";

/** 1 週間の実績を 1 画面で。結論 → 次に行うこと → 根拠の数字、の順に置く */
export function WeekView() {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	/** null は最新の週（昨日まで） */
	const [to, setTo] = useState<string | null>(null);
	const { data: report, error, refetch, isPlaceholderData } = useReport<WeekReport>("week", { to });
	const move = (days: number) => report && setTo(addDays(report.to, days));
	return (
		<Page title={t("title")} lead={t("lead")}>
			{error && !report ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !report ? (
				<SkeletonRows />
			) : (
				<div className={isPlaceholderData ? "opacity-60" : undefined} aria-busy={isPlaceholderData}>
					<div className="flex flex-wrap items-center gap-x-1 gap-y-2 pb-4">
						<IconButton isBordered label={t("previousWeek")} onClick={() => move(-7)}>
							<ChevronLeft aria-hidden className="size-5" />
						</IconButton>
						<p aria-live="polite" className="px-2 text-section font-bold">
							{common("range", { from: formatDate(report.from, locale), to: formatDate(report.to, locale) })}
						</p>
						{!report.isLatest && (
							<>
								<IconButton isBordered label={t("nextWeek")} onClick={() => move(7)}>
									<ChevronRight aria-hidden className="size-5" />
								</IconButton>
								<Button variant="quiet" onClick={() => setTo(null)}>
									{t("latestWeek")}
								</Button>
							</>
						)}
					</div>
					<WeekBody report={report} />
				</div>
			)}
		</Page>
	);
}

function WeekBody({ report }: { report: WeekReport }) {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { number, count, change, percent, average, money } = useNumbers();
	const link = useStoreLink();
	const { visits, upcoming, declined, noShow, discovery, sales } = report;
	const { current, previous, lastYear } = visits;
	const people = count(current.people, "people");
	const difference = previous ? current.people - previous.people : null;
	const headline =
		difference === null
			? t("headOnly", { people })
			: difference === 0
				? t("headSame", { people })
				: t(difference > 0 ? "headMore" : "headLess", { people, diff: count(Math.abs(difference), "people") });
	const range = common("range", { from: formatDate(report.from, locale), to: formatDate(report.to, locale) });
	const versus = (now: number, before: number | null | undefined, unit: "groups" | "times") =>
		typeof before === "number" ? common("versusWeek", { diff: change(now, before, unit) }) : null;
	const reservations = link("analytics/reservations");
	const posts = link("analytics/discovery");
	const hasRecord = report.recordedFrom !== null;
	return (
		<>
			<div className="grid gap-x-10 gap-y-6 pb-8 max-lg:grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
				<div className="flex flex-col gap-6">
					{hasRecord ? (
						<div className="flex flex-col gap-2">
							<h2 className="text-h2 leading-title font-bold">{headline}</h2>
							{current.groups > 0 && (
								<p className="text-body text-ink-2">
									{t("headSub", {
										groups: count(current.groups, "groups"),
										size: average(current.people, current.groups),
									})}
								</p>
							)}
							{lastYear && (
								<p className="text-body text-ink-2">{t("lastYear", { people: count(lastYear.people, "people") })}</p>
							)}
							{report.comparableFrom && (
								<p className="text-note text-ink-3">
									{t("comparableFrom", { date: formatDate(report.comparableFrom, locale) })}
								</p>
							)}
						</div>
					) : (
						<div className="flex flex-col gap-2">
							<h2 className="text-h2 leading-title font-bold">{t("emptyTitle")}</h2>
							<p className="text-body text-ink-2">{t("emptyBody")}</p>
						</div>
					)}
					{report.action && <ActionCard action={report.action} />}
				</div>
				{hasRecord && (
					<div>
						<h3 className="pb-1 text-section font-bold">{t("chartTitle")}</h3>
						<ColumnChart
							showValues
							label={t("chartLabel", { range, people })}
							nameHead={t("date")}
							valueHead={t("thisWeek")}
							pastHead={previous ? t("lastWeek") : undefined}
							format={(value) => count(value, "people")}
							items={report.days.map((day) => ({
								key: day.date,
								label: `${Number(day.date.slice(5, 7))}/${Number(day.date.slice(8))}`,
								subLabel: weekdayNames(locale)[dayOfWeek(day.date)],
								name: formatDate(day.date, locale),
								value: day.people,
								past: day.previousPeople,
							}))}
						/>
					</div>
				)}
			</div>

			<Section
				title={t("figures")}
				aside={
					reservations && (
						<LinkButton to={reservations} variant="quiet" className="-my-2 -mr-3">
							{t("detailReservations")}
						</LinkButton>
					)
				}>
				<Figures>
					{report.isLatest && (
						<Figure
							label={t("upcoming")}
							value={`${count(upcoming.groups, "groups")} ${count(upcoming.people, "people")}`}
							note={
								upcoming.usualPeople === null
									? t("upcomingNoUsual")
									: t("upcomingUsual", { people: count(upcoming.usualPeople, "people") })
							}
						/>
					)}
					<Figure
						label={t("declined")}
						value={count(declined.groups, "groups")}
						change={versus(declined.groups, declined.previousGroups, "groups")}
						trend={declined.groups - (declined.previousGroups ?? declined.groups)}
						note={declined.recovered > 0 && t("declinedRecovered", { groups: count(declined.recovered, "groups") })}
					/>
					<Figure
						label={t("noShow")}
						value={count(noShow.groups, "groups")}
						change={versus(noShow.groups, noShow.previous?.groups, "groups")}
						trend={noShow.groups - (noShow.previous?.groups ?? noShow.groups)}
						note={
							noShow.base === 0
								? t("noShowNone")
								: t("noShowBase", { groups: count(noShow.base, "groups"), rate: percent(noShow.groups, noShow.base) })
						}
					/>
					{discovery ? (
						<Figure
							label={t("discovery")}
							value={count(discovery.impressions, "times")}
							change={versus(discovery.impressions, discovery.previousImpressions, "times")}
							trend={discovery.impressions - (discovery.previousImpressions ?? discovery.impressions)}
							note={
								<>
									{t("discoverySub", { n: number(discovery.pageViews) })}
									{posts && (
										<span className="-ml-4 block">
											<LinkButton to={posts} variant="quiet">
												{t("detailDiscovery")}
											</LinkButton>
										</span>
									)}
								</>
							}
						/>
					) : (
						<Figure label={t("discovery")} value={t("notLinked")} note={t("notLinkedBody")} />
					)}
					{sales ? (
						<Figure
							className="max-lg:col-span-2"
							label={t("sales")}
							value={money(sales.current.amount, sales.current.currency)}
							change={
								sales.previous &&
								common("versusWeek", {
									diff:
										sales.current.amount === sales.previous.amount
											? common("same")
											: common(sales.current.amount > sales.previous.amount ? "more" : "less", {
													diff: money(Math.abs(sales.current.amount - sales.previous.amount), sales.current.currency),
												}),
								})
							}
							trend={sales.previous ? sales.current.amount - sales.previous.amount : 0}
							note={
								sales.current.people > 0 &&
								t("salesSub", {
									amount: money(sales.current.amount / sales.current.people, sales.current.currency),
									groups: count(sales.current.groups, "groups"),
								})
							}
						/>
					) : (
						!report.hidden.includes("sales") && (
							<Figure className="max-lg:col-span-2" label={t("sales")} value={common("none")} note={t("salesNone")} />
						)
					)}
				</Figures>
				{report.hidden.includes("sales") && <p className="text-note text-ink-3">{t("salesHidden")}</p>}
			</Section>
		</>
	);
}

/** 次に行うこと 1 つ。開けない画面へは案内しない */
function ActionCard({ action }: { action: WeekAction }) {
	const t = useT(weekMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { count } = useNumbers();
	const link = useStoreLink();
	const { title, body, path } = describe(action);
	const to = path && link(path);
	return (
		<section aria-labelledby="week-action">
			<h2 id="week-action" className="pb-2 text-section font-bold">
				{t("action")}
			</h2>
			<Notice title={title}>
				<p>{body}</p>
				{to && action.kind !== "none" && (
					<LinkButton to={to} variant="primary" className="mt-2 max-md:w-full md:self-start">
						{t(`go_${action.kind}`)}
					</LinkButton>
				)}
			</Notice>
		</section>
	);

	function describe(item: WeekAction): { title: string; body: string; path: string | null } {
		switch (item.kind) {
			case "reopen_web":
				return { title: t("reopen_web"), body: t("reopen_web_body"), path: "settings/reception" };
			case "open_waitlist":
				return {
					title: t("open_waitlist"),
					body: t("open_waitlist_body", { groups: count(item.groups, "groups") }),
					path: "settings/reception",
				};
			case "add_seats": {
				const when = {
					day: common("weekday", { day: weekdayNames(locale)[item.dayOfWeek]! }),
					hour: common("hour", { n: item.hour }),
				};
				return {
					title: t("add_seats", when),
					body: t("add_seats_body", { ...when, groups: count(item.groups, "groups") }),
					path: "availability",
				};
			}
			case "reduce_no_show":
				return {
					title: t("reduce_no_show"),
					body: t("reduce_no_show_body", { base: count(item.base, "groups"), groups: count(item.groups, "groups") }),
					path: "settings/messages",
				};
			case "fill_day": {
				const date = formatDate(item.date, locale);
				const body = t("fill_day_body", {
					date,
					people: count(item.people, "people"),
					usual: count(item.usualPeople, "people"),
				});
				return {
					title: t("fill_day", { date }),
					body: body + t(item.hasCoupon ? "fill_day_coupon" : "fill_day_no_coupon"),
					path: "coupons",
				};
			}
			case "publish_menu":
				return { title: t("publish_menu"), body: t("publish_menu_body"), path: "menus" };
			case "add_photos":
				return { title: t("add_photos"), body: t("add_photos_body", { n: item.photoCount }), path: "photos" };
			case "none":
				return { title: t("nothing"), body: t("nothing_body"), path: null };
		}
	}
}
