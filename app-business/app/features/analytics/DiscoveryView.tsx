import {
	POST_SORTS,
	type DiscoveryReport,
	type PostReport,
	type PostSort,
} from "@shared/contracts/analytics";
import { daysIn } from "@shared/domain/analytics";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useToday } from "../../offline";
import { useIsPhone } from "../../lib/useMediaQuery";
import { ChartPanel } from "./ChartPanel";
import { CompareMenu, FilterBar, FilterMenu, PeriodMenu, useFilters } from "./Filters";
import { shortDay, shortSpan, spanText, useFigures, useStamp, useStoreLink, type Figures } from "./format";
import { analyticsMessages, discoveryMessages } from "./messages";
import { DISCOVERY_METRICS, DISCOVERY_STYLES, discoveryOf, sumOf, type DiscoveryMetric } from "./metrics";
import { MetricStrip } from "./MetricStrip";
import {
	ActionLink,
	Failure,
	Frame,
	Loading,
	Message,
	Note,
	Panel,
	PanelBody,
	PanelLink,
	Segment,
	ShareCell,
	ShareLine,
	shareOf,
	Split,
	Stack,
	TABLE,
} from "./parts";
import { CHART_UNITS, compareFor, compareFrom, defaultUnit, periodFrom, type ChartUnit, type CompareChoice } from "./period";
import { Photo } from "./Photo";
import { discoveryPoints, type TrendPoint } from "./series";
import { TrendChart, type ChartMark } from "./TrendChart";
import { useReport } from "./useReport";
import { useStrip } from "./useStrip";

type Ready = Extract<DiscoveryReport, { state: "ready" }>;

/** #2242 掲載実績。料理の投稿の表示が、店舗ページの閲覧・予約・来店にどうつながったかを見る */
export function DiscoveryView() {
	const t = useT(discoveryMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { store } = useStore();
	const today = useToday();
	const link = useStoreLink();
	const { params, set, pick } = useFilters();
	const period = periodFrom(params, today);
	const choice = compareFrom(params);
	const sort = pick("sort", POST_SORTS, "impressions");
	const query = useReport<DiscoveryReport>("discovery", {
		from: period.from,
		to: period.to,
		compare: compareFor(choice, period.preset),
		sort,
	});
	const figures = useFigures();
	const strip = useStrip<DiscoveryMetric>(figures);
	const stamp = useStamp();

	const legendText = useIsPhone() ? shortSpan : spanText;
	const report = query.data?.state === "ready" ? query.data : undefined;
	const metric = pick("metric", DISCOVERY_METRICS, "impressions");
	const unit = pick("unit", CHART_UNITS, defaultUnit(daysIn(period), false));
	const names: Record<CompareChoice, string> = {
		previous: common("previousPeriod"),
		last_year: common("lastYearWeekday"),
		none: common("noCompare"),
	};
	const pastName = { previous: common("previousPeriod"), last_year: common("lastYear"), none: null }[choice];
	const days = report?.days ?? [];
	const previous = report?.previous ?? null;
	const isEmpty =
		!!report && days.every((day) => day.impressions + day.pageViews + day.reservations + day.visits === 0);
	const isLoading = !query.data && !query.error;
	const failure = query.error && !query.data ? { error: query.error, onRetry: () => void query.refetch() } : null;
	const videos = link("videos");
	const exports = link("exports");
	const verify = link("verify");
	const label = common(metric);
	const marks: ChartMark[] =
		report?.posts.map((post) => ({
			key: post.dishMediaId,
			date: new Date(post.postedMs).toLocaleDateString("sv-SE", { timeZone: store.timeZone }),
			name: post.dishName ?? t("noDish"),
			imageUrl: post.thumbnailUrl,
		})) ?? [];
	const posted = marks.filter(({ date }) => date >= period.from && date <= period.to);
	return (
		<Frame title={t("title")} lead={t("lead")} updated={!!report?.updatedMs && stamp(report.updatedMs)}>
			<FilterBar
				more={
					<CompareMenu value={choice} names={names} onChange={(next) => set({ compare: next === "previous" ? null : next })} />
				}
				aside={
					<>
						{exports && (
							<ActionLink to={`${exports}?from=${period.from}&to=${period.to}`}>{common("export")}</ActionLink>
						)}
					</>
				}>
				<PeriodMenu today={today} value={period} onChange={set} />
			</FilterBar>
			{query.data?.state === "not_linked" ? (
				<Panel>
					<PanelBody>
						<Message
							height={360}
							title={t("notLinkedTitle")}
							body={t("notLinkedBody")}
							action={verify && <ActionLink to={verify}>{t("toVerify")}</ActionLink>}
						/>
					</PanelBody>
				</Panel>
			) : (
				<div aria-busy={query.isPlaceholderData} className={cx(query.isPlaceholderData && "opacity-60")}>
					<Split>
						<Panel>
							<MetricStrip
								items={strip({
									ids: DISCOVERY_METRICS,
									styles: DISCOVERY_STYLES,
									valueOf: (id) => ({ current: discoveryOf(id, days), previous: previous && discoveryOf(id, previous) }),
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
								points={discoveryPoints(metric, days, previous, unit, locale, {
									month: (n) => common("monthName", { n }),
									week: (date) => common("fromDay", { date }),
								})}
								style={DISCOVERY_STYLES[metric]}
								figures={figures}
								height={396}
								phoneHeight={276}
								marks={unit === "day" && posted.length > 0 ? posted : undefined}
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
										? { title: t("emptyTitle"), body: t("emptyBody"), to: videos, action: t("addPost") }
										: null
								}
								failure={failure}
								isLoading={isLoading}>
								{metric === "impressions" && (
									<Note className="pt-1">
										{t("impressionsDetail", {
											viewers: figures.number(sumOf(days, "viewers")),
											saves: figures.number(sumOf(days, "saves")),
											completes: figures.number(sumOf(days, "completes")),
										})}
									</Note>
								)}
								{metric === "contacts" && (
									<Note className="pt-1">
										{t("contactsDetail", {
											map: figures.number(sumOf(days, "mapOpens")),
											phone: figures.number(sumOf(days, "phoneCalls")),
											site: figures.number(sumOf(days, "siteOpens")),
										})}
									</Note>
								)}
							</ChartPanel>
						</Panel>
						<Stack>
							<Panel title={t("funnel")}>
								<PanelBody>
									{failure ? (
										<Failure {...failure} height={200} />
									) : isEmpty ? (
										<Message height={200} body={common("noRecord")} />
									) : report ? (
										<Funnel report={report} figures={figures} pastName={previous && pastName} />
									) : (
										<Loading rows={5} />
									)}
								</PanelBody>
							</Panel>
							<Panel title={t("hours")}>
								<PanelBody>
									{failure ? (
										<Failure {...failure} height={184} />
									) : report ? (
										<Hours report={report} figures={figures} />
									) : (
										<Loading rows={4} />
									)}
								</PanelBody>
							</Panel>
						</Stack>
					</Split>
					<Panel title={t("posts")} aside={<PanelLink to={videos}>{t("addPost")}</PanelLink>}>
						<PanelBody>
							{failure ? (
								<Failure {...failure} height={240} />
							) : report ? (
								<Posts report={report} figures={figures} sort={sort} onSort={(next) => set({ sort: next })} />
							) : (
								<Loading rows={6} />
							)}
						</PanelBody>
					</Panel>
				</div>
			)}
		</Frame>
	);
}

/** 表示 → 閲覧 → 予約 → 来店。予約と来店は対象の期間の数え方が違うので、来店の割合は出さない */
function Funnel({ report, figures, pastName }: { report: Ready; figures: Figures; pastName: string | null }) {
	const t = useT(discoveryMessages);
	const common = useT(analyticsMessages);
	const { days, previous } = report;
	const rate = (part: "pageViews" | "reservations", whole: "impressions" | "pageViews") => ({
		value: figures.percent(sumOf(days, part), sumOf(days, whole)),
		past: previous && figures.percent(sumOf(previous, part), sumOf(previous, whole)),
	});
	const steps = [
		{ name: t("viewed"), value: figures.text("times", sumOf(days, "impressions")) },
		{ name: t("viewRate"), rate: rate("pageViews", "impressions") },
		{ name: t("opened"), value: figures.text("times", sumOf(days, "pageViews")) },
		{ name: t("bookRate"), rate: rate("reservations", "pageViews") },
		{ name: t("booked"), value: figures.text("groups", sumOf(days, "reservations")) },
		{ name: t("visited"), value: figures.text("groups", sumOf(days, "visits")) },
	];
	return (
		<dl>
			{steps.map(({ name, value, rate: share }) =>
				share ? (
					<div key={name} className="ml-1 flex items-baseline gap-3 border-l-2 border-line-strong py-[3px] pl-4 text-sub text-ink-3">
						<dt>{name}</dt>
						<dd className="flex items-baseline gap-3">
							<strong className="text-data text-ink">{share.value}</strong>
							{pastName && share.past && <span>{common("versus", { name: pastName, value: share.past })}</span>}
						</dd>
					</div>
				) : (
					<div key={name} className="flex items-baseline justify-between gap-3 py-1.5">
						<dt>{name}</dt>
						<dd className="text-title leading-title">{value}</dd>
					</div>
				),
			)}
		</dl>
	);
}

function Hours({ report, figures }: { report: Ready; figures: Figures }) {
	const t = useT(discoveryMessages);
	const common = useT(analyticsMessages);
	const points: TrendPoint[] = report.hours.map((value, hour) => ({
		key: String(hour),
		label: common("hourShort", { n: hour }),
		title: common("hour", { n: hour }),
		value,
		past: null,
	}));
	if (report.hours.every((value) => value === 0)) return <Message height={184} body={common("noRecord")} />;
	return (
		<TrendChart
			label={t("hours")}
			points={points}
			style={DISCOVERY_STYLES.impressions}
			figures={figures}
			height={184}
			labelEvery={6}
			isBar
			hasPast={false}
		/>
	);
}

/** 動画を最後まで再生した割合。写真には無い */
const completion = (post: PostReport, figures: Figures) =>
	post.mediaType === "image" || post.counts === null
		? figures.text("times", null)
		: figures.percent(post.counts.completes, post.counts.impressions);

function Posts({
	report,
	figures,
	sort,
	onSort,
}: {
	report: Ready;
	figures: Figures;
	sort: PostSort;
	onSort: (sort: PostSort) => void;
}) {
	const t = useT(discoveryMessages);
	const { store } = useStore();
	const { posts, postCount } = report;
	if (posts.length === 0) return <Message body={t("noPosts")} />;
	const views = posts.map(({ counts }) => counts?.impressions ?? 0);
	const kind = (post: PostReport) => t(post.mediaType);
	const name = (post: PostReport) => post.dishName ?? t("noDish");
	const day = (post: PostReport) =>
		shortDay(new Date(post.postedMs).toLocaleDateString("sv-SE", { timeZone: store.timeZone }));
	const none = figures.text("times", null);
	const count = (value: number | undefined) => (value === undefined ? none : figures.number(value));
	return (
		<>
			<div className="overflow-x-auto max-md:hidden">
				{/* タブレットの縦置きでは、料理の名前の幅を確保するため、列の間隔を詰め、表示回数の棒を名前の下に置く */}
				<table className={cx(TABLE, "[&_td]:!h-20 [&_td]:py-1.5 max-lg:[&_td]:px-2 max-lg:[&_th]:px-2")}>
					<thead>
						<tr>
							<th scope="col" className="w-[27%] max-lg:w-2/5">
								{t("dish")}
							</th>
							<th scope="col">{t("postedOn")}</th>
							{POST_SORTS.map((column) => (
								<th
									key={column}
									scope="col"
									aria-sort={column === sort ? "descending" : "none"}
									className={cx(column === "impressions" && "lg:w-1/4")}>
									<button
										type="button"
										aria-label={t("sortBy", { column: t(column) })}
										onClick={() => onSort(column)}
										className={cx(
											"relative inline-flex min-h-9 items-center gap-1 after:absolute after:-inset-x-2.5 after:-inset-y-1 hover-fine:text-ink",
											column === sort && "font-bold text-ink",
										)}>
										{t(column)}
										{column === sort && (
											<svg aria-hidden viewBox="0 0 8 6" className="h-1.5 w-2">
												<path d="M4 6 0 0h8z" fill="currentColor" />
											</svg>
										)}
									</button>
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{posts.map((post, index) => (
							<tr key={post.dishMediaId} className="hover-fine:bg-quiet">
								<td>
									<span className="flex items-center gap-3">
										<span className="w-5 shrink-0 text-right text-ink-3">{index + 1}</span>
										<Photo dish={post} className="h-16 w-12 rounded-s" />
										<span className="min-w-0 flex-1 whitespace-normal">
											{name(post)}
											<small className="block text-sub text-ink-3">{kind(post)}</small>
											<span className="lg:hidden">
												<ShareLine share={shareOf(post.counts?.impressions ?? 0, views)} />
											</span>
										</span>
									</span>
								</td>
								<td className="text-ink-3">{day(post)}</td>
								<td>
									{post.counts ? (
										<>
											<span className="max-lg:hidden">
												<ShareCell share={shareOf(post.counts.impressions, views)}>{count(post.counts.impressions)}</ShareCell>
											</span>
											<span className="lg:hidden">{count(post.counts.impressions)}</span>
										</>
									) : (
										<span className="text-ink-3">{t("few")}</span>
									)}
								</td>
								<td>{completion(post, figures)}</td>
								<td>{count(post.counts?.saves)}</td>
								<td>{count(post.counts?.pageViews)}</td>
								<td>{count(post.reservations)}</td>
								<td>{count(post.visits)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			<div className="md:hidden">
				<div className="pb-2">
					<FilterMenu
						label={t("sort")}
						value={sort}
						choices={POST_SORTS.map((column) => ({ value: column, label: t(column) }))}
						onChange={onSort}
					/>
				</div>
				<ul>
					{posts.map((post) => (
						<li key={post.dishMediaId} className="flex items-center gap-3 border-t border-line py-2">
							<Photo dish={post} className="h-16 w-12 rounded-s" />
							<span className="min-w-0 flex-1">
								{name(post)}
								<small className="block text-sub text-ink-3">
									{post.counts ? t("viewsOf", { n: count(post.counts.impressions) }) : t("few")}
								</small>
								<ShareLine share={shareOf(post.counts?.impressions ?? 0, views)} />
							</span>
							<PostFigure post={post} sort={sort} figures={figures} />
						</li>
					))}
				</ul>
			</div>
			{postCount > posts.length && (
				<Note className="pt-3">{t("postsLimit", { total: figures.number(postCount), n: posts.length })}</Note>
			)}
		</>
	);
}

/** スマートフォンの右端の値。並べ替えに使っている値を出す（表示回数のときは予約） */
function PostFigure({ post, sort, figures }: { post: PostReport; sort: PostSort; figures: Figures }) {
	const t = useT(discoveryMessages);
	const [name, value] = {
		impressions: [t("reservations"), figures.text("groups", post.reservations)],
		reservations: [t("reservations"), figures.text("groups", post.reservations)],
		visits: [t("visits"), figures.text("groups", post.visits)],
		completes: [t("completes"), completion(post, figures)],
		saves: [t("saves"), figures.text("times", post.counts?.saves ?? null)],
		page_views: [t("page_views"), figures.text("times", post.counts?.pageViews ?? null)],
	}[sort];
	return (
		<span className="shrink-0 text-right">
			{value}
			<small className="block text-sub text-ink-3">{name}</small>
		</span>
	);
}
