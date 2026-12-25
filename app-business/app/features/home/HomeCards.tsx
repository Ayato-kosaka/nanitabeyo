import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, type ReactNode } from "react";
import { cx } from "../../lib/cx";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { addDays, formatDateShort, formatMonthDay } from "../../lib/time";
import { Arrow, MetricCard, MetricCards, Pill } from "../../ui";
import type { Attention } from "../inbox/attention";
import { homeMessages } from "./messages";
import { weakDaysOf } from "./SuggestionPanel";
import { hoursOf, peakOf, type DaySummary } from "./today";
import { firstFull, type useStoreHome } from "./useStoreHome";
import { WeekBars, WeekTrend } from "./WeekBars";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/**
 * その日の予約・要対応・今後 7 日間・掲載の 4 枚。
 *
 * 【設計】スマートフォンでは «その日» の 2 枚と «今後» の 2 枚に分け、間に要対応の予約を置く。
 * 4 枚を先に並べると、対応する予約が最初の画面に 1 件も入らない。
 */
export function HomeCards({
	part,
	state,
	today,
	summary,
	attention,
	remote: { home, calendar },
}: {
	/** 省くと 4 枚とも出す */
	part?: "day" | "ahead";
	state: LedgerState;
	today: string;
	summary: DaySummary;
	attention: readonly Attention[];
	remote: ReturnType<typeof useStoreHome>;
}) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const root = `/app/${store.id}`;
	const day = `?date=${state.serviceDate}`;
	const short = (one: string) => formatDateShort(one, locale);
	// 年は画面の題の下に書いてある。カードの題は、どの日でも 1 行に収める
	const date = short(state.serviceDate);
	const isToday = state.serviceDate === today;
	const isPast = state.serviceDate < today;
	const isOffline = home.fetchStatus === "paused" || !navigator.onLine;
	const missing = isOffline ? t("notLoadedOffline") : <Lines>{[t("notLoaded"), t("loadAgain")]}</Lines>;
	// 読めなかったカードから開く先の画面も読めないことが多い。読み直しを先に出す
	const retry =
		home.isError && !home.data && !isOffline ? { label: t("reload"), onClick: () => void home.refetch() } : null;

	const due = attention.filter((one) => one.isDueToday).length;
	const overdue = isToday ? attention.filter((one) => one.isOverdue).length : 0;
	const load = useMemo(() => hoursOf(state), [state]);
	const peak = load && peakOf(load.hours, "inHouse");
	const upcoming = home.data?.upcoming ?? [];
	const people = sum(upcoming.map((one) => one.people));
	const usual = upcoming.every((one) => one.usualPeople !== null) ? sum(upcoming.map((one) => one.usualPeople!)) : null;
	const full = firstFull(calendar ?? []);
	const weakDays = weakDaysOf(upcoming);
	const [weak] = weakDays;
	const closed = upcoming.find((one) => one.isClosed);
	// 対応を考える日を 1 つだけ示す
	const weekNote = full
		? t("full", { date: short(full) })
		: weak
			? t("weak", { date: short(weak.date) })
			: closed && t("closedOn", { date: short(closed.date) });
	const discovery = home.data?.discovery;
	// 掲載の実績は、昨日までの 7 日間
	const span = home.data
		? t("dates", {
				from: formatMonthDay(addDays(home.data.today, -7), locale),
				to: formatMonthDay(addDays(home.data.today, -1), locale),
			})
		: "";
	const canAnalyze = can("analytics:read");
	const dayCards = (
		<>
			<MetricCard
				label={isToday ? t("booked") : t("bookedOn", { date })}
				value={summary.groups.toLocaleString("en-US")}
				unit={t("groupsUnit")}
				pill={<Pill>{t("people", { n: summary.people })}</Pill>}
				note={
					<>
						<span className="flex flex-wrap gap-x-2.5">
							<span className="whitespace-nowrap">{t("arrived", { n: summary.arrived })}</span>
							{!isPast && (
								<span className={cx("whitespace-nowrap", summary.unassigned > 0 && "font-medium text-alert")}>
									{t("unassigned", { n: summary.unassigned })}
								</span>
							)}
						</span>
						{summary.walkIns.groups > 0 && <span className="block">{t("walkIns", summary.walkIns)}</span>}
						{/* 1024px 以上では、隣の «時間帯別の予約» が最初の画面に入る */}
						{peak && (
							<span className="mt-1 block lg:hidden">
								{t("busiest")}{" "}
								<span className="font-medium whitespace-nowrap text-ink-2">
									{t("busiestAt", { hour: t("hourSlot", { n: String(peak.hour) }), n: peak.inHouse })}
								</span>
							</span>
						)}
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
					) : !isToday ? (
						t("attentionAbout", { date })
					) : due === 0 ? (
						t("dueNone")
					) : (
						<>
							<span className="block">
								{t("dueToday")} <strong className="font-bold text-alert">{t("dueCount", { n: due })}</strong>{" "}
								{t("dueTodayEnd")}
							</span>
							{overdue > 0 && <span className="block font-medium text-alert">{t("overdue", { n: overdue })}</span>}
						</>
					)
				}
				link={{ to: `${root}/inbox`, label: t("openInbox") }}
			/>
		</>
	);
	const weakOnes = new Set(weakDays.map((one) => one.date));
	const aheadCards = (
		<>
			<MetricCard
				label={t("week")}
				isWideOnPhone
				isLoading={home.isPending}
				value={home.data ? people.toLocaleString("en-US") : "—"}
				unit={home.data && t("peopleUnit")}
				pill={home.data && <Change value={people} base={usual} />}
				graph={home.data && <WeekTrend days={upcoming} weak={weakOnes} />}
				detail={home.data && <WeekBars days={upcoming} weak={weakOnes} />}
				note={!home.data ? missing : <Lines>{[t(usual === null ? "usualShort" : "vsUsual"), weekNote]}</Lines>}
				retry={retry}
				link={{ to: `${root}/ledger/calendar`, label: t("openCalendar") }}
			/>
			{canAnalyze &&
				(home.data && !discovery ? (
					<MetricCard
						label={t("shown")}
						isWideOnPhone
						value="—"
						note={t("notLinked")}
						link={can("store_profile:write") ? { to: `${root}/page`, label: t("openPage") } : undefined}
					/>
				) : (
					<MetricCard
						label={t("shown")}
						isWideOnPhone
						isLoading={home.isPending}
						value={discovery ? discovery.impressions.toLocaleString("en-US") : "—"}
						unit={discovery ? t("timesUnit") : undefined}
						pill={discovery && <Change value={discovery.impressions} base={discovery.previousImpressions} />}
						trend={discovery?.days}
						note={
							discovery ? (
								<Lines>
									{[
										[
											discovery.previousImpressions !== null && t("vsLastWeek"),
											t("pageViews", { n: discovery.pageViews }),
										]
											.filter(Boolean)
											.join("・"),
										span,
									]}
								</Lines>
							) : (
								missing
							)
						}
						retry={retry}
						link={{ to: `${root}/analytics/discovery`, label: t("openDiscovery") }}
					/>
				))}
		</>
	);
	return (
		<MetricCards label={t(part === "ahead" ? "metricsAhead" : "metrics")}>
			{part !== "ahead" && dayCards}
			{part !== "day" && aheadCards}
		</MetricCards>
	);
}

const Lines = ({ children }: { children: readonly ReactNode[] }) => (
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
