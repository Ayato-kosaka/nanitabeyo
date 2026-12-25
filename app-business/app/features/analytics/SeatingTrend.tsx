import type { ReservationReport } from "@shared/contracts/analytics";
import { defineMessages, useLocale, useT } from "../../lib/i18n";
import { formatDate, formatDateShort } from "../../lib/time";
import { Section } from "../../ui";
import { ColumnChart } from "./charts";
import { Figure } from "./Figure";
import { useNumbers } from "./format";
import { analyticsMessages } from "./messages";
import { bucketsOf } from "./period";

const messages = defineMessages(
	{
		title: "満席によるお断りと席の移動の推移",
		note: "お断りした組数と、ほかの予約の席を移して受けた予約の件数です。席の移動で受けられる余地を確認できます。",
		declined: "満席によるお断り",
		moved: "席を移して受けた予約",
		movedSub: "このうち {groups}は、席割りの確定後にスタッフが確認して登録しました",
		chart: "{title}の推移。合計は {total}。",
		date: "期間",
		groupsHead: "組数",
	},
	{
		title: "Turned away and reseated over time",
		note: "Parties turned away because full, and bookings taken by reseating other bookings.",
		declined: "Turned away because full",
		moved: "Bookings taken by reseating",
		movedSub: "Staff confirmed {groups} of them after the seating plan was fixed",
		chart: "{title} over time. {total} in total.",
		date: "Period",
		groupsHead: "Parties",
	},
);

/**
 * #2303 満席で断った組と、席を移して受けた組の、期間ごとの推移。
 * 期間の長さに合わせて 1 日・7 日・28 日ごとにまとめる（ほかのグラフと同じ区切り）
 */
export function SeatingTrend({ report: { moved, seatingDays } }: { report: ReservationReport }) {
	const t = useT(messages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const { count, change } = useNumbers();
	const trends = [
		{ key: "declined", total: seatingDays.reduce((total, day) => total + day.declined, 0), before: null, note: null },
		{
			key: "moved",
			total: moved.groups,
			before: moved.previousGroups,
			note: moved.confirmed > 0 ? t("movedSub", { groups: count(moved.confirmed, "groups") }) : null,
		},
	] as const;
	return (
		<Section title={t("title")} description={t("note")}>
			<div className="grid gap-x-10 gap-y-6 lg:grid-cols-2">
				{trends.map(({ key, total, before, note }) => (
					<div key={key} data-testid={`trend-${key}`} className="flex flex-col gap-3">
						<dl>
							<Figure
								label={t(key)}
								value={count(total, "groups")}
								note={note}
								{...(before === null
									? {}
									: {
											change: common("versusPeriod", { diff: change(total, before, "groups") }),
											trend: total - before,
										})}
							/>
						</dl>
						{/* 注記の行数が違っても、2 つのグラフの高さをそろえる */}
						<div className="mt-auto">
							<ColumnChart
								label={t("chart", { title: t(key), total: count(total, "groups") })}
								nameHead={t("date")}
								valueHead={t("groupsHead")}
								format={(value) => count(value, "groups")}
								items={bucketsOf(seatingDays.map((day) => ({ date: day.date, value: day[key] }))).map(
									({ from, to, values }, index, all) => ({
										key: from,
										label: index % Math.ceil(all.length / 4) === 0 ? formatDateShort(from, locale) : "",
										name:
											from === to
												? formatDate(from, locale)
												: common("range", { from: formatDate(from, locale), to: formatDate(to, locale) }),
										value: values,
									}),
								)}
							/>
						</div>
					</div>
				))}
			</div>
		</Section>
	);
}
