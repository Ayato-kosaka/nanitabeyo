import type { DayReport } from "@shared/contracts/analytics";
import { Printer } from "lucide-react";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatDateShort } from "../../lib/time";
import { useNow, useToday } from "../../offline";
import { Button, DateField, EmptyState, ErrorState, LinkButton, Notice, Page, Section, SkeletonRows } from "../../ui";
import { sourceMessages } from "../ledger/messages";
import { BarList, ColumnChart } from "./charts";
import { dayMessages } from "./dayMessages";
import { DeclinedRecords } from "./DeclinedRecords";
import { Figure, Figures } from "./Figure";
import { useNumbers, useStoreLink } from "./format";
import { useReport } from "./useReport";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 日報。画面と印刷で同じ物を使う（別々に作ると、印刷した数値だけが古くなる） */
export function DayReportView() {
	const t = useT(dayMessages);
	const today = useToday();
	const [params, setParams] = useSearchParams();
	const wanted = params.get("date") ?? "";
	const date = DATE.test(wanted) && wanted <= today ? wanted : today;
	const { data, error, refetch, isPlaceholderData } = useReport<DayReport>("day", { date });
	useLightWhilePrinting();
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			actions={
				data &&
				!isEmpty(data) && (
					<Button variant="primary" icon={<Printer aria-hidden className="size-4" />} onClick={() => window.print()}>
						{t("print")}
					</Button>
				)
			}
			toolbar={
				<div className="-ml-2.5 pb-2">
					<DateField
						value={date}
						today={today}
						isDisabled={(day) => day > today}
						onChange={(next) => next <= today && setParams({ date: next }, { replace: true })}
					/>
				</div>
			}>
			{error && !data ? (
				<ErrorState error={error} onRetry={() => void refetch()} />
			) : !data ? (
				<SkeletonRows />
			) : (
				<div className={isPlaceholderData ? "opacity-60" : undefined} aria-busy={isPlaceholderData}>
					{isEmpty(data) ? (
						// 先の来店日のお断りの記録も、ここから確認する
						<EmptyState title={t("emptyTitle")} body={t("emptyBody")} action={<DeclinedRecords date={date} />} />
					) : (
						<Sheet report={data} />
					)}
				</div>
			)}
		</Page>
	);
}

const isEmpty = ({ totals, declined, notes, next }: DayReport) =>
	totals.booked.groups + declined.groups + declined.others + notes.length + next.groups === 0;

function Sheet({ report }: { report: DayReport }) {
	const t = useT(dayMessages);
	const source = useT(sourceMessages);
	const locale = useLocale();
	const { store } = useStore();
	const { count, change, percent, average, money } = useNumbers();
	const link = useStoreLink();
	const nowMs = Math.floor(useNow() / 60_000) * 60_000;
	const { totals, lastWeek, sales, declined, moved, unsettled, next, stay, guests } = report;
	const { visited, noShow, noShowBase, booked, cancelled } = totals;
	const printedAt = new Date(nowMs).toLocaleString(locale === "ja" ? "ja-JP" : "en-GB", {
		timeZone: store.timeZone,
		month: "numeric",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
	const pair = (value: { groups: number; people: number }) =>
		`${count(value.groups, "groups")} ${count(value.people, "people")}`;
	const list = link("ledger/list");
	const notes = link("notes");
	return (
		<article data-paper>
			{/* 縮めて、通常の 1 日分を A4 用紙 1 枚に収める */}
			<div className="flex [print-color-adjust:exact] max-w-[960px] flex-col gap-6 print:max-w-none print:gap-3.5 print:[zoom:0.8]">
				<header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 border-b border-line-strong pb-3 print:pb-2">
					<div className="min-w-0">
						<p className="text-note break-words text-ink-2">{store.name}</p>
						<h2 className="text-h2 leading-title font-bold">
							{t("sheetTitle", { date: formatDate(report.date, locale) })}
						</h2>
					</div>
					<p className="text-note text-ink-3">
						{t("printed", { at: printedAt })}
						{!report.isOver && <span className="block">{t("running")}</span>}
					</p>
				</header>
				{report.isOver && unsettled.groups > 0 && (
					<Notice
						tone="warn"
						title={t("unsettledTitle", { groups: count(unsettled.groups, "groups") })}
						action={
							list && (
								<LinkButton to={`${list}?date=${report.date}`} className="no-print">
									{t("toLedger")}
								</LinkButton>
							)
						}>
						<p>{t("unsettledBody")}</p>
					</Notice>
				)}
				<Section title={t("figures")} className={SECTION}>
					<Figures className="sm:grid-cols-3">
						<Figure
							label={t("visited")}
							value={pair(visited)}
							change={
								lastWeek && t("versusLastWeek", { diff: change(visited.people, lastWeek.visited.people, "people") })
							}
							trend={lastWeek ? visited.people - lastWeek.visited.people : undefined}
							note={visited.groups > 0 && t("perParty", { size: average(visited.people, visited.groups) })}
						/>
						{!report.hidden.includes("sales") && (
							<Figure
								label={t("sales")}
								value={sales ? money(sales.amount, sales.currency) : "—"}
								note={
									sales
										? sales.people > 0 &&
											t("salesSub", {
												amount: money(sales.amount / sales.people, sales.currency),
												groups: count(sales.groups, "groups"),
											})
										: t("salesNone")
								}
							/>
						)}
						<Figure label={t("cancelled")} value={count(cancelled, "groups")} />
						<Figure
							label={t("noShow")}
							value={count(noShow, "groups")}
							note={
								noShowBase > 0 &&
								t("noShowSub", { groups: count(noShowBase, "groups"), rate: percent(noShow, noShowBase) })
							}
						/>
						<Figure
							label={t("declined")}
							value={count(declined.groups, "groups")}
							note={
								<>
									{declined.recovered > 0 && (
										<span className="block">{t("declinedSub", { groups: count(declined.recovered, "groups") })}</span>
									)}
									{declined.others > 0 && (
										<span className="block">{t("declinedOthers", { groups: count(declined.others, "groups") })}</span>
									)}
									<DeclinedRecords date={report.date} className="-ml-4 text-left" />
								</>
							}
						/>
						<Figure
							label={t("moved")}
							value={count(moved.groups, "groups")}
							note={moved.confirmed > 0 && t("movedSub", { groups: count(moved.confirmed, "groups") })}
						/>
						<Figure
							label={t("stay")}
							value={stay ? count(Math.round(stay.averageMinutes), "minutes") : "—"}
							note={!stay && t("stayNone")}
						/>
					</Figures>
					{report.hidden.includes("sales") && <p className="text-note text-ink-3">{t("salesHidden")}</p>}
				</Section>
				<div className="grid gap-x-10 gap-y-6 sm:grid-cols-2 print:gap-y-4">
					<Section title={t("hours")} className={SECTION}>
						{report.hours.length === 0 ? (
							<p className={NONE}>{t("hoursNone")}</p>
						) : (
							<ColumnChart
								showValues
								label={t("hoursLabel", { people: count(visited.people, "people") })}
								nameHead={t("hourHead")}
								valueHead={t("peopleHead")}
								format={(value) => count(value, "people")}
								items={hoursBetween(report.hours).map(({ hour, people }) => ({
									key: String(hour),
									label: String(hour),
									name: t("hourOf", { n: hour }),
									value: people,
								}))}
							/>
						)}
					</Section>
					<Section title={t("channels")} className={SECTION}>
						{booked.groups === 0 ? (
							<p className={NONE}>{t("hoursNone")}</p>
						) : (
							<BarList
								label={t("channels")}
								items={report.channels.map((row) => ({
									key: row.source,
									name: source(row.source),
									value: row.groups,
									text: pair(row),
								}))}
							/>
						)}
						<p className="text-note text-ink-3">{t("channelsNote")}</p>
					</Section>
					<Section title={t("courses")} className={SECTION}>
						{report.courses.length === 0 ? (
							<p className={NONE}>{t("coursesNone")}</p>
						) : (
							<Rows
								rows={report.courses.map((course) => ({
									name: course.name,
									text: t("coursesText", {
										quantity: count(course.quantity, "people"),
										groups: count(course.groups, "groups"),
									}),
								}))}
							/>
						)}
					</Section>
					<Section title={t("guests")} className={SECTION}>
						<Rows
							rows={(["first", "repeat", "unknown"] as const).map((key) => ({
								name: t(key),
								text: count(guests[key], "groups"),
							}))}
						/>
					</Section>
				</div>
				<Section title={t("next")} className={SECTION}>
					<p className="text-body">
						<span className="text-ink-2">{formatDateShort(next.date, locale)}</span>{" "}
						<strong className="font-bold">{next.groups > 0 ? pair(next) : t("nextNone")}</strong>
					</p>
				</Section>
				<Section
					title={t("notes")}
					className={SECTION}
					aside={
						notes && (
							<LinkButton variant="quiet" to={`${notes}?date=${report.date}`} className="no-print -my-2 max-md:-ml-4">
								{t("toNotes")}
							</LinkButton>
						)
					}>
					{report.notes.length === 0 ? (
						<p className={NONE}>{t("notesNone")}</p>
					) : (
						<ul className="divide-y divide-line border-y border-line">
							{report.notes.map((note) => (
								<li key={note.id} className="py-2 text-body break-words whitespace-pre-wrap">
									{note.body}
									{note.authorName && <span className="block text-note text-ink-3">{note.authorName}</span>}
								</li>
							))}
						</ul>
					)}
				</Section>
				{/* 印刷した用紙にだけ、確認した担当者の記入欄を付ける */}
				<p className="hidden justify-end text-note print:flex">
					<span className="w-56 border-b border-line-strong pb-1">{t("signature")}</span>
				</p>
			</div>
		</article>
	);
}

const SECTION = "break-inside-avoid !pb-0";
const NONE = "border-y border-line py-3 text-body text-ink-3";

const Rows = ({ rows }: { rows: readonly { name: string; text: string }[] }) => (
	<ul className="divide-y divide-line border-y border-line text-body">
		{rows.map((row) => (
			<li key={row.name} className="flex items-baseline justify-between gap-3 py-1.5">
				<span className="min-w-0 break-words">{row.name}</span>
				<strong className="shrink-0 font-semibold">{row.text}</strong>
			</li>
		))}
	</ul>
);

/** 来店の無い時も棒の場所を空ける。詰めると、18 時の隣に 21 時が並ぶ */
function hoursBetween(hours: DayReport["hours"]) {
	const people = new Map(hours.map((row) => [row.hour, row.people]));
	const first = hours[0]!.hour;
	const last = hours.at(-1)!.hour;
	return Array.from({ length: last - first + 1 }, (_, index) => ({
		hour: first + index,
		people: people.get(first + index) ?? 0,
	}));
}

/** 暗い配色のまま印刷すると、白い紙に薄い字で出る。印刷の間だけ明るい配色にする */
function useLightWhilePrinting(): void {
	useEffect(() => {
		const root = document.documentElement;
		let before: string | undefined;
		const start = () => {
			before = root.dataset.theme;
			root.dataset.theme = "light";
		};
		const end = () => {
			if (before) root.dataset.theme = before;
		};
		addEventListener("beforeprint", start);
		addEventListener("afterprint", end);
		return () => {
			removeEventListener("beforeprint", start);
			removeEventListener("afterprint", end);
		};
	}, []);
}
