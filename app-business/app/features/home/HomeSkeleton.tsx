import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { useIsPhone } from "../../lib/useMediaQuery";
import { MainAndSide, MetricCard, MetricCards, Panel, Skeleton, SkeletonRows } from "../../ui";
import { homeMessages } from "./messages";

/** 台帳を読む間の配置。読み終えたあとと同じ位置に面を置き、内容が入っても動かないようにする */
export function HomeSkeleton({ date, today }: { date: string; today: string }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const on = { date: formatDate(date, locale, today) };
	const isPhone = useIsPhone();
	const root = `/app/${store.id}`;
	const isToday = date === today;
	// リンクは読み込みの前から使える。カードの高さも、読み終えたあとと同じになる
	const cards = [
		{ label: isToday ? t("booked") : t("bookedOn", on), to: `${root}/ledger?date=${date}`, open: t("openLedger") },
		{ label: isToday ? t("attention") : t("attentionOn", on), to: `${root}/inbox`, open: t("openInbox") },
		// スマートフォンでは、要対応の予約の下に置く
		...(isPhone ? [] : [{ label: t("week"), to: `${root}/ledger/calendar`, open: t("openCalendar") }]),
		...(isPhone || !can("analytics:read")
			? []
			: [{ label: t("shown"), to: `${root}/analytics/discovery`, open: t("openDiscovery") }]),
	];
	return (
		<>
			<MetricCards label={t("metrics")}>
				{cards.map(({ label, to, open }) => (
					<MetricCard key={label} label={label} value="" isLoading link={{ to, label: open }} />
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
