import type { DiscoveryReport, PostReport } from "@shared/contracts/analytics";
import { ratePercent } from "@shared/domain/analytics";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatDateShort } from "../../lib/time";
import { toServiceTime } from "@shared/domain/serviceDate";
import { EmptyState, ErrorState, LinkButton, Page, Section, SkeletonRows, Table, type Column } from "../../ui";
import { useMoment } from "../payments/money";
import { ColumnChart } from "./charts";
import { Figure, Figures } from "./Figure";
import { useNumbers, useStoreLink } from "./format";
import { analyticsMessages, discoveryMessages } from "./messages";
import { bucketsOf } from "./period";
import { PeriodBar, usePeriod } from "./PeriodBar";
import { useReport } from "./useReport";

type Ready = Extract<DiscoveryReport, { state: "ready" }>;

/** 投稿と店舗ページが、予約と来店にどれだけつながったか */
export function DiscoveryView() {
	const t = useT(discoveryMessages);
	const period = usePeriod();
	const link = useStoreLink();
	const { data: report, error, refetch, isPlaceholderData } = useReport<DiscoveryReport>("discovery", period.span);
	const verify = link("verify");
	return (
		<Page title={t("title")} lead={t("lead")}>
			{error && !report ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !report ? (
				<SkeletonRows />
			) : report.state === "not_linked" ? (
				<EmptyState
					title={t("notLinkedTitle")}
					body={t("notLinkedBody")}
					action={verify && <LinkButton to={verify}>{t("toVerify")}</LinkButton>}
				/>
			) : (
				<>
					<PeriodBar {...period} />
					<div className={isPlaceholderData ? "opacity-60" : undefined} aria-busy={isPlaceholderData}>
						<ReadyBody report={report} />
					</div>
				</>
			)}
		</Page>
	);
}

function ReadyBody({ report }: { report: Ready }) {
	const t = useT(discoveryMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { store } = useStore();
	const moment = useMoment({ timeZone: store.timeZone, dayEndHour: store.dayEndHour });
	const { number, count, change } = useNumbers();
	const link = useStoreLink();
	const { totals, previous } = report;
	const contacts = totals.mapOpens + totals.phoneCalls + totals.siteOpens;
	const contactsBefore = previous && previous.mapOpens + previous.phoneCalls + previous.siteOpens;
	const versus = (now: number, before: number | null | undefined, unit: "times" | "groups" | "items") =>
		typeof before === "number"
			? { change: common("versusPeriod", { diff: change(now, before, unit) }), trend: now - before }
			: {};
	const isEmpty = totals.impressions + totals.pageViews + contacts + totals.reservations + totals.visits === 0;
	const videos = link("videos");
	const busiest = report.hours.indexOf(Math.max(...report.hours));
	const hourName = (hour: number) => common("hour", { n: hour });
	return (
		<>
			{isEmpty ? (
				<EmptyState
					title={t("emptyTitle")}
					body={t("emptyBody")}
					action={videos && <LinkButton to={videos}>{t("toVideos")}</LinkButton>}
				/>
			) : (
				<>
					<Section title={t("summary")}>
						<Figures>
							<Figure
								label={t("impressions")}
								value={count(totals.impressions, "times")}
								{...versus(totals.impressions, previous?.impressions, "times")}
								note={t("viewers", { n: number(totals.viewers) })}
							/>
							<Figure
								label={t("saves")}
								value={count(totals.saves, "items")}
								{...versus(totals.saves, previous?.saves, "items")}
								note={t("completes", { n: number(totals.completes) })}
							/>
							<Figure
								label={t("pageViews")}
								value={count(totals.pageViews, "times")}
								{...versus(totals.pageViews, previous?.pageViews, "times")}
							/>
							<Figure
								label={t("contacts")}
								value={count(contacts, "times")}
								{...versus(contacts, contactsBefore, "times")}
								note={t("contactsSub", {
									map: number(totals.mapOpens),
									phone: number(totals.phoneCalls),
									site: number(totals.siteOpens),
								})}
							/>
							<Figure
								label={t("reservations")}
								value={count(totals.reservations, "groups")}
								{...versus(totals.reservations, previous?.reservations, "groups")}
							/>
							<Figure
								label={t("visits")}
								value={count(totals.visits, "groups")}
								{...versus(totals.visits, previous?.visits, "groups")}
							/>
						</Figures>
						{!previous && <p className="text-note text-ink-3">{common("previousNone")}</p>}
						{report.updatedMs !== null && (
							<p className="text-note text-ink-3">{t("updated", { at: moment.at(report.updatedMs) })}</p>
						)}
					</Section>
					<div className="grid gap-x-10 lg:grid-cols-2">
						<Section title={t("byDay")}>
							<ColumnChart
								label={t("byDayLabel", { n: number(totals.impressions) })}
								nameHead={t("date")}
								valueHead={t("views")}
								format={(value) => count(value, "times")}
								items={bucketsOf(report.days.map(({ date, impressions }) => ({ date, value: impressions }))).map(
									({ from, to, values }, index, all) => ({
										key: from,
										// 4〜5 か所にだけ日付を書く。全部に書くと重なる
										label: index % Math.ceil(all.length / 4) === 0 ? formatDateShort(from, locale) : "",
										name:
											from === to
												? formatDate(from, locale)
												: common("range", { from: formatDate(from, locale), to: formatDate(to, locale) }),
										value: values,
									}),
								)}
							/>
						</Section>
						<Section title={t("byHour")} description={t("byHourNote")}>
							<ColumnChart
								label={t("byHourLabel", { hour: hourName(busiest) })}
								nameHead={t("hourHead")}
								valueHead={t("views")}
								format={(value) => count(value, "times")}
								items={report.hours.map((value, hour) => ({
									key: String(hour),
									label: hour % 6 === 0 ? `${hour}:00` : "",
									name: hourName(hour),
									value,
								}))}
							/>
						</Section>
					</div>
				</>
			)}
			{(report.postCount > 0 || !isEmpty) && (
				<Section title={t("posts")} description={t("postsNote")}>
					<PostTable posts={report.posts} />
					{report.postCount > report.posts.length && (
						<p className="text-note text-ink-3">
							{t("postsLimit", { total: number(report.postCount), n: number(report.posts.length) })}
						</p>
					)}
				</Section>
			)}
		</>
	);
}

function PostTable({ posts }: { posts: readonly PostReport[] }) {
	const t = useT(discoveryMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { number, count } = useNumbers();
	const postedOn = (ms: number) => toServiceTime(new Date(ms), store.timeZone, 24).serviceDate;
	const from = (pick: (counts: NonNullable<PostReport["counts"]>) => string) => (post: PostReport) =>
		post.counts ? pick(post.counts) : <span className="text-ink-3">{common("none")}</span>;
	const columns: Column<PostReport>[] = [
		{
			key: "post",
			header: t("post"),
			isTitle: true,
			width: "34%",
			cell: (post) => (
				<span className="flex items-center gap-3">
					{post.thumbnailUrl ? (
						<img
							src={post.thumbnailUrl}
							alt=""
							loading="lazy"
							className="size-12 shrink-0 rounded-s bg-surface-3 object-cover"
						/>
					) : (
						<span aria-hidden className="size-12 shrink-0 rounded-s bg-surface-3" />
					)}
					<span className="flex min-w-0 flex-col">
						<span className="font-semibold break-words">{post.dishName ?? t("noDish")}</span>
						<span className="text-note font-normal text-ink-3">
							{t(post.mediaType)}・{t("posted", { date: formatDateShort(postedOn(post.postedMs), locale) })}
						</span>
					</span>
				</span>
			),
		},
		{ key: "visits", header: t("visitCount"), align: "right", cell: (post) => count(post.visits, "groups") },
		{
			key: "reservations",
			header: t("reservationCount"),
			align: "right",
			cell: (post) => count(post.reservations, "groups"),
		},
		{ key: "views", header: t("views"), align: "right", cell: from((counts) => number(counts.impressions)) },
		{
			key: "seen",
			header: t("seen"),
			align: "right",
			cell: (post) =>
				post.counts ? number(post.counts.viewers) : <span className="text-ink-3">{t("hiddenCount")}</span>,
		},
		{
			key: "complete",
			header: t("completeRate"),
			align: "right",
			cell: (post) => {
				if (post.mediaType !== "video") return common("none");
				const rate = post.counts && ratePercent(post.counts.completes, post.counts.impressions);
				return rate === null ? common("none") : common("percent", { n: Math.min(100, Math.round(rate)) });
			},
		},
		{ key: "saves", header: t("saveCount"), align: "right", cell: from((counts) => number(counts.saves)) },
		{ key: "page", header: t("pageCount"), align: "right", cell: from((counts) => number(counts.pageViews)) },
	];
	return (
		<Table
			caption={t("posts")}
			columns={columns}
			rows={posts}
			rowKey={(post) => post.dishMediaId}
			empty={<p className="border-y border-line py-6 text-body text-ink-3">{t("noPosts")}</p>}
		/>
	);
}
