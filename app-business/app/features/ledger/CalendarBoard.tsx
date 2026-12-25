import { calendarDayOf, isFull, type CalendarDay, type FreeSpace } from "@shared/domain/ledger/calendar";
import type { LedgerState } from "@shared/domain/ledger/types";
import { japaneseHolidayName } from "@shared/domain/holidays";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { cx } from "../../lib/cx";
import { defineMessages, useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { addDays, dayOfWeek, formatDate, formatMonth, weekdayNames } from "../../lib/time";
import { useLedgerReads } from "../../offline";
import { Button, ErrorState, IconButton, Skeleton } from "../../ui";
import { useIsPhone } from "../../lib/useMediaQuery";

const messages = defineMessages(
	{
		previous: "前月を表示する",
		next: "翌月を表示する",
		thisMonth: "今月",
		groups: "{n}組",
		covers: "{n}名",
		none: "予約なし",
		closed: "休業",
		full: "満席",
		almost: "残り {n}卓",
		almostSeats: "残り {n}席",
		walkIns: "ウォークイン {n}組",
		walkInsOf: "ウォークイン {n}組 {people}名",
		loose: "未配席 {n}",
		today: "本日",
		total: "この月 {groups}組 {covers}名",
		legend: "残りの卓は、最も混雑する時刻の数です",
	},
	{
		thisMonth: "This month",
		today: "Today",
		closed: "Closed",
		full: "Full",
		none: "None",
		walkIns: "{n} walk-in",
		walkInsOf: "Walk-ins {n}, {people} guests",
	},
);

/** «残り» を文字で出しはじめる卓の割合。これより空いている日は、数を並べても読む物が増えるだけ */
const ALMOST = 0.2;
type Tightness = 0 | 1 | 2;

/** いちばん混む時間帯の埋まり具合。地の濃さは 3 段だけ */
function tightnessOf(day: CalendarDay): Tightness {
	if (day.tables === 0 || day.periods.length === 0) return 0;
	if (day.periods.some(isFull)) return 2;
	return Math.min(...day.periods.map((period) => period.freeTables)) / day.tables <= ALMOST ? 1 : 0;
}

/** 1 か月の入り。日を押すと、その日の台帳へ */
export function CalendarBoard({ state, date, today }: { state: LedgerState; date: string; today: string }) {
	const t = useT(messages);
	const locale = useLocale();
	const { store } = useStore();
	const reads = useLedgerReads();
	const isPhone = useIsPhone();
	const [month, setMonth] = useState(`${date.slice(0, 7)}-01`);
	const from = addDays(month, -dayOfWeek(month));
	const lastDay = addDays(monthAfter(month, 1), -1);
	const to = addDays(lastDay, 6 - dayOfWeek(lastDay));
	const query = useQuery({
		queryKey: ["ledger", store.id, "calendar", from, to],
		queryFn: ({ signal }) => reads.calendar(from, to, signal),
		staleTime: 30_000,
		refetchInterval: 60_000,
		retry: false,
	});
	const days = useMemo(() => {
		const known = new Map((query.data ?? []).map((day) => [day.date, day]));
		// 開いている日は端末の台帳のほうが新しい（送っていない予約も入っている）
		known.set(state.serviceDate, calendarDayOf(state));
		return known;
	}, [query.data, state]);
	const inMonth = [...days.values()].filter((day) => day.date.startsWith(month.slice(0, 7)));
	const cells = Array.from({ length: Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 }, (_, index) =>
		addDays(from, index),
	);
	return (
		<div className="flex min-h-full flex-col bg-surface">
			<div className="flex items-center gap-1 px-2 py-2">
				<IconButton label={t("previous")} onClick={() => setMonth(monthAfter(month, -1))}>
					<ChevronLeft aria-hidden className="size-5" />
				</IconButton>
				<h2 aria-live="polite" className="min-w-28 text-center text-title font-bold">
					{formatMonth(month, locale)}
				</h2>
				<IconButton label={t("next")} onClick={() => setMonth(monthAfter(month, 1))}>
					<ChevronRight aria-hidden className="size-5" />
				</IconButton>
				{!today.startsWith(month.slice(0, 7)) && (
					<Button variant="quiet" onClick={() => setMonth(`${today.slice(0, 7)}-01`)}>
						{t("thisMonth")}
					</Button>
				)}
				{query.data && !isPhone && (
					<p className="ml-auto px-2 text-note text-ink-3">
						{t("total", {
							groups: inMonth.reduce((sum, day) => sum + day.groups, 0),
							covers: inMonth.reduce((sum, day) => sum + day.covers, 0),
						})}
						<span className="ml-4">{t("legend")}</span>
					</p>
				)}
			</div>
			<div aria-hidden className="grid grid-cols-7 border-y border-line text-center text-sub font-semibold text-ink-3">
				{weekdayNames(locale).map((name) => (
					<span key={name} className="py-1.5">
						{name}
					</span>
				))}
			</div>
			{query.error && !query.data ? (
				<ErrorState error={query.error} onRetry={() => void query.refetch()} />
			) : (
				<ol data-testid="calendar" className="grid flex-1 auto-rows-fr grid-cols-7">
					{cells.map((cell) => (
						<DayCell
							key={cell}
							date={cell}
							day={days.get(cell) ?? null}
							to={`/app/${store.id}/ledger${isPhone ? "/list" : ""}?date=${cell}`}
							isLoading={query.isPending}
							isOutside={!cell.startsWith(month.slice(0, 7))}
							isToday={cell === today}
							isPast={cell < today}
							isPhone={isPhone}
						/>
					))}
				</ol>
			)}
		</div>
	);
}

function monthAfter(month: string, count: number): string {
	const [year, index] = month.split("-").map(Number);
	return new Date(Date.UTC(year!, index! - 1 + count, 1)).toISOString().slice(0, 10);
}

function DayCell({
	date,
	day,
	to,
	isLoading,
	isOutside,
	isToday,
	isPast,
	isPhone,
}: {
	date: string;
	day: CalendarDay | null;
	to: string;
	isLoading: boolean;
	isOutside: boolean;
	isToday: boolean;
	isPast: boolean;
	isPhone: boolean;
}) {
	const t = useT(messages);
	const locale = useLocale();
	const isClosed = day !== null && day.periods.length === 0;
	const tightness = day && !isPast ? tightnessOf(day) : 0;
	const tight =
		day && !isPast ? day.periods.filter((period) => day.tables > 0 && period.freeTables / day.tables <= ALMOST) : [];
	const spaceText = (space: FreeSpace) =>
		isFull(space)
			? t("full")
			: space.freeTables > 0
				? t("almost", { n: space.freeTables })
				: t("almostSeats", { n: space.freeSeats });
	const [worst] = tight.toSorted((a, b) => a.freeTables - b.freeTables || a.freeSeats - b.freeSeats);
	const walkIns = day?.walkIns.groups ?? 0;
	const words =
		day === null
			? []
			: isClosed
				? [t("closed")]
				: [
						day.groups > 0 ? `${t("groups", { n: day.groups })} ${t("covers", { n: day.covers })}` : t("none"),
						...tight.map((period) => `${period.name} ${spaceText(period)}`),
						...(day.unassigned > 0 && !isPast ? [t("loose", { n: day.unassigned })] : []),
					];
	const holiday = japaneseHolidayName(date);
	return (
		<li className="border-r border-b border-line nth-[7n]:border-r-0">
			<Link
				to={to}
				data-date={date}
				aria-label={[
					formatDate(date, locale),
					isToday && t("today"),
					holiday,
					...words,
					day && walkIns > 0 && t("walkInsOf", { n: walkIns, people: day.walkIns.covers }),
				]
					.filter(Boolean)
					.join(" ")}
				aria-current={isToday ? "date" : undefined}
				className={cx(
					"flex h-full min-h-[72px] flex-col gap-0.5 px-1 py-1.5 hover-fine:bg-surface-2 md:min-h-[104px] md:px-2.5",
					["bg-surface", "bg-surface-2", "bg-surface-3"][tightness],
					(isOutside || isPast) && "text-ink-3",
				)}>
				<span className="flex items-center gap-1.5 max-md:justify-center">
					<span
						className={cx(
							"text-body font-bold",
							isToday && "flex size-7 items-center justify-center rounded-full bg-pick text-on-pick",
						)}>
						{Number(date.slice(8))}
					</span>
					{holiday && !isPhone && <span className="truncate text-sub text-ink-3">{holiday}</span>}
				</span>
				{day === null ? (
					isLoading && <Skeleton className="h-4 w-full" />
				) : isClosed ? (
					<span className="text-note text-ink-3 max-md:text-center">{t("closed")}</span>
				) : isPhone ? (
					<span className="flex flex-col items-center text-sub leading-tight">
						{day.groups > 0 && <span className="font-bold">{t("groups", { n: day.groups })}</span>}
						{worst && <span className="font-semibold whitespace-nowrap text-warn">{spaceText(worst)}</span>}
					</span>
				) : (
					<>
						{day.groups > 0 && (
							<span className="whitespace-nowrap">
								<span className="text-section font-bold">{t("groups", { n: day.groups })}</span>{" "}
								<span className="text-note">{t("covers", { n: day.covers })}</span>
							</span>
						)}
						{walkIns > 0 && (
							<span className="text-sub leading-tight whitespace-nowrap text-ink-3">
								{t("walkIns", { n: walkIns })}
							</span>
						)}
						{words.slice(1).map((word) => (
							<span key={word} className="text-note leading-tight font-semibold text-balance text-warn">
								{word}
							</span>
						))}
					</>
				)}
			</Link>
		</li>
	);
}
