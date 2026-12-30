import type { DayReport, WeekReport } from "@shared/contracts/analytics";
import { FACT_METRICS, type FactMetric } from "@shared/domain/analytics";
import { useEffect, type ReactNode } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { useBreakdownName } from "./BreakdownTable";
import { dayMessages } from "./dayMessages";
import { guestRows, Notes, useDayFacts, useNextFacts, useSeatingFacts } from "./dayParts";
import { spanText, useStamp, type Figures } from "./format";
import { analyticsMessages, weekMessages } from "./messages";
import { FACT_STYLES } from "./metrics";
import type { StripItem } from "./MetricStrip";
import { Delta, Facts, TABLE } from "./parts";
import type { TrendPoint } from "./series";
import { TrendChart } from "./TrendChart";

/**
 * #2242 印刷する 1 枚（A4 縦）。画面では出さない。
 *
 * 【設計】値は、画面と同じ応答と同じ計算式から作る。並びだけを紙に合わせ、白黒でも読めるように棒へ数値を書く。
 */
function Sheet({ title, at, children }: { title: string; at: number; children: ReactNode }) {
	const t = useT(dayMessages);
	const { store } = useStore();
	const stamp = useStamp();
	useLightWhilePrinting();
	return (
		<article data-paper className="hidden text-data text-ink [print-color-adjust:exact] print:block">
			<div className="[zoom:0.86]">
				<header className="flex items-end justify-between gap-4 border-b border-line-strong pb-2">
					<div className="min-w-0">
						<p className="text-note text-ink-2">{store.name}</p>
						<h2 className="text-title leading-title font-bold">{title}</h2>
					</div>
					<p className="shrink-0 text-sub text-ink-3">{t("printed", { at: stamp(at) })}</p>
				</header>
				{children}
				<p className="mt-6 flex justify-end text-note">
					<span className="w-56 border-b border-line-strong pb-1">{t("signature")}</span>
				</p>
			</div>
		</article>
	);
}
const Part = ({ title, children }: { title: string; children: ReactNode }) => (
	<section className="break-inside-avoid pt-4">
		<h3 className="pb-1 text-section font-bold">{title}</h3>
		{children}
	</section>
);
const PAPER_TABLE = `${TABLE} [&_td]:!h-7 [&_th]:!h-7`;

const Metrics = ({ items }: { items: readonly StripItem<string>[] }) => (
	<dl className="flex border-b border-line-strong py-3">
		{items.map((item) => (
			<div key={item.id} className="min-w-0 flex-1 border-l border-line pl-3 first:border-l-0 first:pl-0">
				<dt className="text-sub text-ink-2">{item.label}</dt>
				<dd className="text-value-m leading-title whitespace-nowrap">
					{item.value}
					<small className="ml-0.5 text-data">{item.unit}</small>
				</dd>
				<dd className="flex flex-col text-sub text-ink-3">
					<Delta change={item.change} />
					{item.versus}
				</dd>
			</div>
		))}
	</dl>
);

function Channels({
	rows,
	figures,
	pastName,
}: {
	rows: DayReport["channels"];
	figures: Figures;
	pastName: string | null;
}) {
	const t = useT(dayMessages);
	const common = useT(analyticsMessages);
	const nameOf = useBreakdownName();
	return (
		<table className={PAPER_TABLE}>
			<thead>
				<tr>
					<th scope="col">{t("channel")}</th>
					<th scope="col">{common("people")}</th>
					{pastName && <th scope="col">{pastName}</th>}
				</tr>
			</thead>
			<tbody>
				{rows
					.filter(({ current }) => current.people > 0)
					.toSorted((a, b) => b.current.people - a.current.people)
					.map(({ key, current, previous }) => (
						<tr key={key}>
							<td>{nameOf("source", key)}</td>
							<td>{figures.text("people", current.people)}</td>
							{pastName && <td>{figures.text("people", previous?.people ?? 0)}</td>}
						</tr>
					))}
			</tbody>
		</table>
	);
}

type PaperProps<R> = {
	report: R;
	items: readonly StripItem<string>[];
	figures: Figures;
	pastName: string | null;
};

export function DayPaper({
	report,
	items,
	figures,
	pastName,
	points,
}: PaperProps<DayReport> & { points: readonly TrendPoint[] }) {
	const t = useT(dayMessages);
	const locale = useLocale();
	const { next } = report;
	const dayFacts = [...useDayFacts(report, figures), ...useSeatingFacts(report, figures)];
	const nextFacts = useNextFacts(next, figures);
	return (
		<Sheet title={t("sheetTitle", { date: formatDate(report.date, locale) })} at={report.generatedMs}>
			<Metrics items={items} />
			{points.length > 0 && (
				<Part title={t("hours")}>
					<TrendChart
						label={t("hours")}
						points={points}
						style={FACT_STYLES.people}
						figures={figures}
						height={180}
						isBar
						hasPast={pastName !== null}
						showAllValues
					/>
				</Part>
			)}
			<div className="grid grid-cols-2 gap-x-8">
				<Part title={t("channels")}>
					<Channels rows={report.channels} figures={figures} pastName={pastName} />
				</Part>
				<Part title={t("guests")}>
					<Facts
						rows={[
							...guestRows(report).map(({ kind, groups }) => ({ name: t(kind), value: figures.text("groups", groups) })),
							...dayFacts,
						]}
					/>
				</Part>
			</div>
			<Part title={t("notes")}>
				<Notes notes={report.notes} />
			</Part>
			<Part title={t("next")}>
				<Facts
					rows={[
						{
							name: formatDate(next.date, locale),
							value: next.groups === 0 ? t("nextNone") : `${figures.text("groups", next.groups)} ${figures.text("people", next.people)}`,
						},
						...(next.groups === 0 ? [] : nextFacts),
					]}
				/>
			</Part>
		</Sheet>
	);
}

export function WeekPaper({ report, items, figures, pastName }: PaperProps<WeekReport>) {
	const t = useT(weekMessages);
	const day = useT(dayMessages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const columns = items.map(({ id }) => id as FactMetric);
	return (
		<Sheet title={day("weekSheetTitle", { range: spanText(report, locale) })} at={report.generatedMs}>
			<Metrics items={items} />
			<Part title={common("date")}>
				<table className={PAPER_TABLE}>
					<thead>
						<tr>
							<th scope="col">{common("date")}</th>
							{columns.map((id) => (
								<th key={id} scope="col">
									{common(id)}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{report.days.map((row) => (
							<tr key={row.date}>
								<td>{formatDate(row.date, locale)}</td>
								{row.isClosed ? (
									<td colSpan={columns.length}>{common("closed")}</td>
								) : (
									columns.map((id) => <td key={id}>{figures.text(FACT_STYLES[id].unit, FACT_METRICS[id](row))}</td>)
								)}
							</tr>
						))}
					</tbody>
				</table>
			</Part>
			<div className="grid grid-cols-2 gap-x-8">
				<Part title={t("channels")}>
					<Channels rows={report.channels} figures={figures} pastName={pastName} />
				</Part>
				<Part title={t("upcoming")}>
					<Facts
						rows={report.upcoming.map(({ date, people, isClosed }) => ({
							name: formatDate(date, locale),
							value: isClosed && people === 0 ? common("closed") : figures.text("people", people),
						}))}
					/>
				</Part>
			</div>
		</Sheet>
	);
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
