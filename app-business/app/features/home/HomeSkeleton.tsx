import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { MainAndSide, MetricCard, MetricCards, Panel, Skeleton, SkeletonRows } from "../../ui";
import { homeMessages } from "./messages";

/** 台帳を読む間の配置。読み終えたあとと同じ位置に面を置き、内容が入っても動かないようにする */
export function HomeSkeleton({ date, today }: { date: string; today: string }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { can } = useStore();
	const on = { date: formatDate(date, locale, today) };
	const booked = date === today ? t("booked") : t(date < today ? "visitedOn" : "bookedOn", on);
	const labels = [booked, date === today ? t("attention") : t("attentionOn", on), t("week")];
	return (
		<>
			<MetricCards label={t("metrics")}>
				{[...labels, ...(can("analytics:read") ? [t("shown")] : [])].map((label) => (
					<MetricCard key={label} label={label} value="" isLoading />
				))}
			</MetricCards>
			<MainAndSide
				main={
					<Panel title={t("todo")}>
						<SkeletonRows count={9} />
					</Panel>
				}
				side={
					<Panel title={t("hours")}>
						<Skeleton className="h-[270px] w-full" />
					</Panel>
				}
			/>
		</>
	);
}
