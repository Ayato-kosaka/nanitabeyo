import type { LedgerState } from "@shared/domain/ledger/types";
import { toServiceTime } from "@shared/domain/serviceDate";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatDateShort } from "../../lib/time";
import { Arrow, MetricCard, MetricCards, Pill } from "../../ui";
import type { Attention } from "../inbox/attention";
import { homeMessages } from "./messages";
import { weakDaysOf } from "./SuggestionPanel";
import type { DaySummary } from "./today";
import { firstFull, type useStoreHome } from "./useStoreHome";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function HomeCards({
	state,
	nowMs,
	isToday,
	summary,
	attention,
	remote: { home, calendar },
}: {
	state: LedgerState;
	nowMs: number;
	isToday: boolean;
	summary: DaySummary;
	attention: readonly Attention[];
	remote: ReturnType<typeof useStoreHome>;
}) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const root = `/app/${store.id}`;
	const day = `?date=${state.serviceDate}`;
	const date = formatDate(state.serviceDate, locale);
	const missing = t(home.fetchStatus === "paused" || !navigator.onLine ? "notLoadedOffline" : "notLoaded");

	const due = attention.filter((one) => isDueToday(one, state)).length;
	const upcoming = home.data?.upcoming ?? [];
	const people = sum(upcoming.map((one) => one.people));
	const usual = upcoming.every((one) => one.usualPeople !== null) ? sum(upcoming.map((one) => one.usualPeople!)) : null;
	const full = firstFull(calendar ?? []);
	const [weak] = weakDaysOf(upcoming);
	const discovery = home.data?.discovery;
	const canAnalyze = can("analytics:read");
	return (
		<MetricCards label={t("metrics")}>
			<MetricCard
				label={isToday ? t("booked") : t("bookedOn", { date })}
				value={summary.groups.toLocaleString("en-US")}
				unit={t("groupsUnit")}
				pill={<Pill>{t("people", { n: summary.people })}</Pill>}
				note={
					<>
						<span className="whitespace-nowrap">{t("arrived", { n: summary.arrived })}</span>・
						<span className={cx("whitespace-nowrap", summary.unassigned > 0 && "font-medium text-alert")}>
							{t("unassigned", { n: summary.unassigned })}
						</span>
					</>
				}
				link={{ to: `${root}/ledger${day}`, label: t("openLedger") }}
			/>
			<MetricCard
				label={isToday ? t("attention") : t("attentionOn", { date })}
				value={attention.length.toLocaleString("en-US")}
				unit={t("casesUnit")}
				tone={attention.length > 0 ? "alert" : "neutral"}
				pill={
					<Pill tone={attention.length > 0 ? "alert" : "neutral"}>
						{t(attention.length > 0 ? "attention" : "attentionNone")}
					</Pill>
				}
				note={
					attention.length === 0 ? (
						t("attentionZero")
					) : due === 0 ? (
						t("dueNone")
					) : (
						<>
							{t("dueToday")} <strong className="font-bold text-alert">{t("dueCount", { n: due })}</strong>{" "}
							{t("dueTodayEnd")}
						</>
					)
				}
				link={{ to: `${root}/inbox`, label: t("openInbox") }}
			/>
			<MetricCard
				label={t("week")}
				isLoading={home.isPending}
				value={home.data ? people.toLocaleString("en-US") : "—"}
				unit={home.data && t("peopleUnit")}
				pill={home.data && <Change value={people} base={usual} />}
				trend={upcoming.map((one) => one.people)}
				note={
					!home.data ? (
						missing
					) : (
						<Lines>
							{t(usual === null ? "usualShort" : "vsUsual")}
							{full
								? t("full", { date: formatDateShort(full, locale) })
								: weak && t("weak", { date: formatDateShort(weak.date, locale) })}
						</Lines>
					)
				}
				link={{ to: `${root}/ledger/calendar`, label: t("openCalendar") }}
			/>
			{canAnalyze &&
				(home.data && !discovery ? (
					<MetricCard
						label={t("shown")}
						value="—"
						note={t("notLinked")}
						link={can("store_profile:write") ? { to: `${root}/page`, label: t("openPage") } : undefined}
					/>
				) : (
					<MetricCard
						label={t("shown")}
						isLoading={home.isPending}
						value={discovery ? discovery.impressions.toLocaleString("en-US") : "—"}
						unit={discovery ? t("timesUnit") : undefined}
						pill={discovery && <Change value={discovery.impressions} base={discovery.previousImpressions} />}
						trend={discovery?.days}
						note={
							discovery ? (
								<Lines>
									{discovery.previousImpressions !== null && t("vsLastWeek")}
									{t("pageViews", { n: discovery.pageViews })}
								</Lines>
							) : (
								missing
							)
						}
						link={{ to: `${root}/analytics/discovery`, label: t("openDiscovery") }}
					/>
				))}
		</MetricCards>
	);

	function isDueToday({ item, row }: Attention, { serviceDate }: LedgerState): boolean {
		if (!isToday) return true;
		if (row?.serviceDate === serviceDate) return true;
		const expires = row?.requestExpiresMs ?? item?.payload.expiresMs;
		return (
			typeof expires === "number" &&
			expires >= nowMs &&
			toServiceTime(new Date(expires), state.timeZone, state.settings.dayEndHour).serviceDate === serviceDate
		);
	}
}

const Lines = ({ children }: { children: ReactNode[] }) => (
	<>
		{children.filter(Boolean).map((line, index) => (
			<span key={index} className="block">
				{line}
			</span>
		))}
	</>
);

/** 比べた結果。向きは三角で示し、読み上げでは言葉にする。通常の増減に色を付けない */
function Change({ value, base }: { value: number; base: number | null }) {
	const t = useT(homeMessages);
	if (!base) return null;
	const percent = Math.round(((value - base) / base) * 1000) / 10;
	const size = Math.abs(percent).toFixed(1);
	return (
		<Pill>
			{percent !== 0 && <Arrow isUp={percent > 0} />}
			<span aria-hidden>{size}%</span>
			<span className="sr-only">{percent === 0 ? t("same") : t(percent > 0 ? "up" : "down", { n: size })}</span>
		</Pill>
	);
}
