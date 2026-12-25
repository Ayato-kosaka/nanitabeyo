import type { StoreHome } from "@shared/contracts/home";
import type { LedgerState } from "@shared/domain/ledger/types";
import { useMemo, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useNotesOfDay } from "../../offline";
import { EmptyState, LinkButton, MainAndSide, Panel } from "../../ui";
import { attentionOf } from "../inbox/attention";
import { NotesSection } from "../ledger/notes/NotesStrip";
import { ArrivalsPanel, AttentionPanel } from "./AttentionPanel";
import { CarePanel, CoursesPanel } from "./CarePanel";
import { ChangesPanel } from "./ChangesPanel";
import { HomeCards } from "./HomeCards";
import { HoursPanel } from "./HoursPanel";
import { homeMessages } from "./messages";
import { SuggestionPanel, weakDaysOf } from "./SuggestionPanel";
import { careOf, coursesOf, summaryOf, upcomingOf, visitsOf } from "./today";
import type { useStoreHome } from "./useStoreHome";

/** 要対応の予約と来店予定を合わせた行数。要対応が少ない日は、残りの行に来店予定を出す */
const ROWS = 8;
const MIN_ROOM = 3;

/**
 * #2242 開店前と営業中に 1 枚で確認する画面。
 * 上から、本日の混み具合（カード）→ 対応すること（要対応の予約）→ 変わったこと（変更履歴）→ 事前に把握すること。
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
	const { store, can } = useStore();
	const isToday = state.serviceDate === today;
	const isPast = state.serviceDate < today;
	const minute = Math.floor(nowMs / 60_000) * 60_000;
	const attention = useMemo(
		() => attentionOf(state, minute, { isToday, canSeat: can("seating:write") }),
		[state, minute, isToday, can],
	);
	const summary = useMemo(() => summaryOf(state), [state]);
	const upcoming = useMemo(() => {
		// 要対応に出した予約を、もう 1 度並べない
		const listed = new Set(attention.map((one) => one.row?.id));
		return (isPast ? visitsOf(state) : upcomingOf(state)).filter((row) => !listed.has(row.id));
	}, [state, attention, isPast]);
	const room = ROWS - Math.min(ROWS, attention.length);
	const care = useMemo(() => careOf(state), [state]);
	const courses = useMemo(() => coursesOf(state), [state]);
	const hasNotes = Boolean(useNotesOfDay(state.serviceDate).items?.length);
	const notes = hasNotes && <NotesSection state={state} />;
	const home = remote.home.data;
	const weak = weakDaysOf(home?.upcoming ?? []);
	const hasTables = Object.values(state.tables).some((table) => table.isActive);
	const isEmpty = summary.groups === 0 && attention.length === 0 && upcoming.length === 0;
	return (
		<>
			<HomeCards
				state={state}
				nowMs={minute}
				isToday={isToday}
				summary={summary}
				attention={attention}
				remote={remote}
			/>
			{!hasTables ? (
				<Panel>
					<EmptyState
						title={t("tables")}
						body={t("tablesBody")}
						action={
							can("floor:write") && (
								<LinkButton to={`/app/${store.id}/settings/floor`} variant="action">
									{t("tablesAdd")}
								</LinkButton>
							)
						}
					/>
				</Panel>
			) : isEmpty ? (
				<Panel>
					<EmptyState
						title={t("none")}
						body={t("noneBody")}
						action={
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
								<AttentionPanel state={state} nowMs={minute} today={today} attention={attention} />
							)}
							{room >= MIN_ROOM && (
								<ArrivalsPanel
									state={state}
									nowMs={minute}
									today={today}
									rows={upcoming}
									limit={room}
									lead={attention.length === 0 && !isPast ? t("arrivalsLead") : undefined}
								/>
							)}
						</Stack>
					}
					side={
						summary.groups > 0 && (
							<Stack>
								<HoursPanel state={state} isToday={isToday} />
								{courses.length > 0 && <CoursesPanel courses={courses} />}
							</Stack>
						)
					}
				/>
			)}
			<MainAndSide
				main={
					<ChangesPanel
						state={state}
						nowMs={minute}
						changes={changesOf(home, remote.home.isPlaceholderData)}
						error={home ? null : remote.home.error}
						onRetry={() => void remote.home.refetch()}
					/>
				}
				side={
					weak.length > 0 && (
						<Stack>
							<SuggestionPanel days={weak} />
							{notes}
						</Stack>
					)
				}
			/>
			{care.length > 0 ? (
				<MainAndSide main={<CarePanel state={state} rows={care} />} side={weak.length === 0 && notes} />
			) : (
				weak.length === 0 && notes
			)}
		</>
	);
}

/** 面を縦に積む。隣の列の高さに合わせて、伸ばせる面（flex-1）が伸びる */
const Stack = ({ children }: { children: ReactNode }) => <div className="flex min-w-0 flex-col gap-5">{children}</div>;

/** 日付を切り替えた直後は、前の日付の履歴が残っている。読み終えるまでは読み込み中として扱う */
const changesOf = (home: StoreHome | undefined, isPrevious: boolean) => (home && !isPrevious ? home.changes : null);
