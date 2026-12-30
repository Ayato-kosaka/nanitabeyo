import type { StoreHome } from "@shared/contracts/home";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, type ReactNode } from "react";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate } from "../../lib/time";
import { useIsPhone, useMediaQuery } from "../../lib/useMediaQuery";
import { useNotesOfDay } from "../../offline";
import { EmptyState, LinkButton, MainAndSide, Panel } from "../../ui";
import { useAttention } from "../inbox/useAttention";
import { NotesSection } from "../ledger/notes/NotesStrip";
import { ArrivalsPanel, AttentionPanel, NextArrivals } from "./AttentionPanel";
import { CarePanel, CoursesPanel } from "./CarePanel";
import { ChangesPanel } from "./ChangesPanel";
import { HomeCards } from "./HomeCards";
import { HoursPanel } from "./HoursPanel";
import { homeMessages } from "./messages";
import { SetupPanel } from "./SetupPanel";
import { SuggestionPanel, weakDaysOf } from "./SuggestionPanel";
import { careOf, coursesOf, isClosedDay, summaryOf, upcomingOf, visitsOf } from "./today";
import type { useStoreHome } from "./useStoreHome";
import { useTableOf } from "./useTableOf";

/** 要対応の予約と来店予定を合わせた行数。要対応が少ない日は、残りの行に来店予定を出す */
const ROWS = 8;
const MIN_ROOM = 3;
/** 要対応がこの件数までの日は、表の下に «本日のコース» を置き、副の列と高さをそろえる */
const SHORT_TABLE = 8;
/** 副の列に出す «次の来店» の組数。隣の表の高さに合わせる（9 件の表は、コースも並ぶ副の列より短い） */
const nextCount = (attention: number) => (attention === SHORT_TABLE + 1 ? 3 : 5);

const CHANGES = 8;
/** 変更履歴の件数。副の列に «おすすめの操作» と連絡事項が並ぶ日は、その高さまで件数を増やし、履歴の下に空白を残さない */
const changeRows = (notes: number, isTouch: boolean) =>
	// 指で操作する端末ではボタンが高くなり、副の列が 1 件分ほど伸びる
	CHANGES + Math.min(4, Math.max(0, Math.round((isTouch ? 2 : 1.4) * (notes - 1))));

/**
 * #2242 開店前と営業中に 1 枚で確認する画面。
 * 上から、本日の混み具合（カード）→ 対応すること（要対応の予約）→ 事前に把握すること（アレルギーなど）→ 変わったこと（変更履歴）。
 */
export function HomeBoard({
	state,
	nowMs,
	today,
	remote,
}: {
	state: LedgerState;
	nowMs: number;
	today: string;
	remote: ReturnType<typeof useStoreHome>;
}) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const isToday = state.serviceDate === today;
	const isPast = state.serviceDate < today;
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const { attention, entries } = useAttention(state, minute, isToday);
	const summary = useMemo(() => summaryOf(state), [state]);
	const upcoming = useMemo(() => {
		// 要対応に出した予約を、もう 1 度並べない
		const listed = new Set(attention.map((one) => one.row?.id));
		return (isPast ? visitsOf(state) : upcomingOf(state)).filter((row) => !listed.has(row.id));
	}, [state, attention, isPast]);
	// 要対応に出した予約も、来店の順番には入れる。来店時刻を過ぎた予約と、来店済みで席を待つ予約は、要対応で扱う
	const next = useMemo(() => {
		const past = new Set(attention.filter((one) => one.isOverdue || one.isWaiting).map((one) => one.row?.id));
		return upcomingOf(state)
			.filter((row) => !past.has(row.id))
			.slice(0, nextCount(attention.length));
	}, [state, attention]);
	const tableOf = useTableOf(state, minute, attention);
	const isPhone = useIsPhone();
	const isTouch = useMediaQuery("(pointer: coarse)");
	const room = ROWS - Math.min(ROWS, attention.length);
	const care = useMemo(() => careOf(state), [state]);
	const courses = useMemo(() => coursesOf(state), [state]);
	const noteCount = useNotesOfDay(state.serviceDate).items?.length ?? 0;
	const hasNotes = noteCount > 0;
	const home = remote.home.data;
	const weak = weakDaysOf(home?.upcoming ?? []);
	const hasTables = Object.values(state.tables).some((table) => table.isActive);
	const hasVisits = summary.groups + summary.walkIns.groups > 0;
	/** 1 組も来店していない間は、来店の前に把握すること（注意が必要な予約・コース・連絡事項）を、要対応の直後に置く */
	const isBefore = isToday && summary.arrived + summary.walkIns.groups === 0;
	const isEmpty = !hasVisits && attention.length === 0 && upcoming.length === 0;
	const cards = { state, today, summary, attention, remote };
	const setup = <SetupPanel hasTables={hasTables} isWebOpen={state.settings.webEnabled} />;
	const ahead = isPhone && <HomeCards part="ahead" {...cards} />;
	const carePanel = care.length > 0 && <CarePanel state={state} rows={care} tableOf={tableOf} />;
	const notes = hasNotes && <NotesSection state={state} />;
	const hasNext = isToday && hasVisits && room < MIN_ROOM && next.length > 0;
	const isCoursesInMain = isBefore ? isPhone : hasNext && !isPhone && attention.length <= SHORT_TABLE;
	const coursesPanel = courses.length > 0 && (
		<CoursesPanel courses={courses} isToday={isToday} className={isCoursesInMain ? "last:flex-1" : undefined} />
	);
	return (
		<>
			<HomeCards part={isPhone ? "day" : undefined} {...cards} />
			{!hasTables ? (
				setup
			) : isEmpty && isClosedDay(state) ? (
				<Panel>
					<EmptyState
						title={t("closed", { date: formatDate(state.serviceDate, locale, today) })}
						body={isPast ? undefined : t("closedBody")}
						action={
							!isPast &&
							can("store_profile:write") && (
								<LinkButton to={`/app/${store.id}/page/calendar`}>{t("closedOpen")}</LinkButton>
							)
						}
					/>
				</Panel>
			) : isEmpty ? (
				<Panel>
					<EmptyState
						title={t("none", { date: formatDate(state.serviceDate, locale, today) })}
						body={isPast ? undefined : t("noneBody")}
						action={
							!isPast &&
							can("reservation:write") && (
								<LinkButton to={`/app/${store.id}/reservations/new?date=${state.serviceDate}`}>{t("add")}</LinkButton>
							)
						}
					/>
				</Panel>
			) : (
				<MainAndSide
					main={
						<Stack>
							{attention.length > 0 && (
								<AttentionPanel state={state} nowMs={minute} today={today} attention={attention} entries={entries} />
							)}
							{room >= MIN_ROOM && (
								<ArrivalsPanel
									state={state}
									nowMs={minute}
									today={today}
									rows={upcoming}
									limit={room}
									tableOf={tableOf}
									lead={attention.length === 0 && !isPast ? t("arrivalsLead") : undefined}
								/>
							)}
							{isBefore && carePanel}
							{isCoursesInMain && coursesPanel}
							{isBefore && isPhone && notes}
							{ahead}
						</Stack>
					}
					side={
						hasVisits && (
							<Stack>
								<HoursPanel state={state} nowMs={minute} today={today} />
								{hasNext && <NextArrivals state={state} rows={next} tableOf={tableOf} />}
								{!isCoursesInMain && coursesPanel}
								{isBefore && !isPhone && notes}
							</Stack>
						)
					}
				/>
			)}
			{(!hasTables || isEmpty) && ahead}
			{hasTables && store.status === "unverified" && setup}
			{!isBefore && carePanel}
			<MainAndSide
				main={
					<ChangesPanel
						state={state}
						nowMs={minute}
						changes={changesOf(home, remote.home.isPlaceholderData)}
						limit={weak.length > 0 && !isBefore && !isPhone ? changeRows(noteCount, isTouch) : CHANGES}
						error={home ? null : remote.home.error}
						onRetry={() => void remote.home.refetch()}
					/>
				}
				side={
					(weak.length > 0 || (hasNotes && !isBefore)) && (
						<Stack>
							{weak.length > 0 && <SuggestionPanel days={home!.upcoming} weak={weak} />}
							{!isBefore && notes}
						</Stack>
					)
				}
			/>
		</>
	);
}

/** 面を縦に積む。隣の列の高さに合わせて、伸ばせる面（flex-1）が伸びる */
const Stack = ({ children }: { children: ReactNode }) => <div className="flex min-w-0 flex-col gap-5">{children}</div>;

/** 日付を切り替えた直後は、前の日付の履歴が残っている。読み終えるまでは読み込み中として扱う */
const changesOf = (home: StoreHome | undefined, isPrevious: boolean) => (home && !isPrevious ? home.changes : null);
