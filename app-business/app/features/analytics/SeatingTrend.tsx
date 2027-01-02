import type { ReservationReport } from "@shared/contracts/analytics";
import { defineMessages, useLocale, useT } from "../../lib/i18n";
import type { Figures } from "./format";
import { analyticsMessages } from "./messages";
import { FACT_STYLES } from "./metrics";
import { Delta, Headline, Note, Panel } from "./parts";
import type { ChartUnit } from "./period";
import { seatingPoints } from "./series";
import { TrendChart } from "./TrendChart";

const messages = defineMessages(
	{
		title: "満席によるお断りと席の移動の推移",
		note: "席を移して受けた予約は、ほかの予約の席を移動して登録した予約の件数です。お断りの件数と比較できます。",
		declined: "満席によるお断り",
		moved: "席を移して受けた予約",
		movedSub: "このうち {groups}は、配席の確定後にスタッフが確認して登録しました",
		chart: "{title}の推移。合計は {total}。",
	},
	{
		title: "Turned away and reseated over time",
		note: "Bookings taken by reseating are those accepted by moving the seats of other bookings.",
		declined: "Turned away because full",
		moved: "Bookings taken by reseating",
		movedSub: "Staff confirmed {groups} of them after the seating plan was fixed",
		chart: "{title} over time. {total} in total.",
	},
);
const STYLES = { declined: FACT_STYLES.declined, moved: { unit: "groups", isGoodUp: true } } as const;

/** #2303 満席で断った組と、席を移して受けた組の、期間ごとの推移 */
export function SeatingTrend({
	report: { declined, moved, seatingDays, recordedFrom },
	figures,
	unit,
}: {
	report: ReservationReport;
	figures: Figures;
	unit: ChartUnit;
}) {
	const t = useT(messages);
	const common = useT(analyticsMessages);
	const locale = useLocale();
	const labels = {
		month: (n: number) => common("monthName", { n }),
		week: (date: string) => common("fromDay", { date }),
	};
	const trends = [
		{ key: "declined", total: declined.groups, before: declined.previousGroups, confirmed: 0 },
		{ key: "moved", total: moved.groups, before: moved.previousGroups, confirmed: moved.confirmed },
	] as const;
	return (
		<Panel title={t("title")} className="mb-4">
			<div className="grid gap-x-8 gap-y-6 px-[18px] pt-3.5 pb-4 max-md:px-4 lg:grid-cols-2">
				{trends.map(({ key, total, before, confirmed }) => (
					<div key={key} data-testid={`trend-${key}`} className="min-w-0">
						<h3 className="text-note font-semibold text-ink-2">{t(key)}</h3>
						<Headline {...figures.parts("groups", total)}>
							{before !== null && (
								<>
									<span>{common("previousPeriod")}</span>
									<Delta change={figures.change(STYLES[key], total, before)} />
								</>
							)}
						</Headline>
						<TrendChart
							label={t("chart", { title: t(key), total: figures.text("groups", total) })}
							points={seatingPoints(key, seatingDays, unit, locale, labels, recordedFrom)}
							style={STYLES[key]}
							figures={figures}
							height={220}
							hasPast={false}
						/>
						{confirmed > 0 && <Note>{t("movedSub", { groups: figures.text("groups", confirmed) })}</Note>}
					</div>
				))}
			</div>
			<Note className="px-[18px] pb-4 max-md:px-4">{t("note")}</Note>
		</Panel>
	);
}
