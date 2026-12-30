import type { LedgerState } from "@shared/domain/ledger/types";
import { Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { HomeBoard, homeMessages, HomeSkeleton, isClosedDay, summaryOf, useStoreHome } from "../../features/home";
import { attentionOf } from "../../features/inbox/attention";
import { useLedgerDate } from "../../features/ledger";
import { SeatNowSheet } from "../../features/ledger/walkin/SeatNowSheet";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useIsPhone } from "../../lib/useMediaQuery";
import { formatDate, formatTime } from "../../lib/time";
import { useLedger, useLedgerDay, useNow, useSyncStatus } from "../../offline";
import { Badge, Button, DateField, ErrorState, FilterBar, LinkButton, Page } from "../../ui";

/** #2242 店舗のホーム（本日の状況） */
export default function HomeScreen() {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { store, can } = useStore();
	const { date, today, setDate } = useLedgerDate();
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	const remote = useStoreHome(date, state?.seq);
	const { syncedMs } = useSyncStatus();
	const [isSeating, setIsSeating] = useState(false);
	const canWrite = can("reservation:write");
	const isPhone = useIsPhone();
	const isClosed = useMemo(() => state !== null && state !== undefined && isClosedDay(state), [state]);
	return (
		<Page
			title={t("title")}
			crumb={date === today ? t("crumbToday") : t("crumbDate", { date: formatDate(date, locale, today) })}
			lead={
				state ? (
					<Lead state={state} today={today} />
				) : error ? undefined : (
					t("leadLoading", { date: formatDate(date, locale, today) })
				)
			}
			updated={state && syncedMs ? formatTime(syncedMs, store.timeZone, 24) : undefined}
			actions={
				canWrite && (
					<>
						{date === today && (
							// 読み込みを待つ間も場所を空けておく。後から足すと、隣のボタンが動いて押し間違える
							<Button
								disabledReason={state ? undefined : t(error ? "cannotAdd" : "notReady")}
								hideReason
								onClick={() => setIsSeating(true)}
								className="max-md:flex-1">
								{t("addWalkIn")}
							</Button>
						)}
						{/* スマートフォンでは、画面の下の «予約登録» が同じ操作になる。休業日を表示しているときは、本日の日付で開く */}
						{!state && error ? (
							<Button variant="primary" disabledReason={t("cannotAdd")} hideReason className="max-md:hidden">
								{t("add")}
							</Button>
						) : (
							<LinkButton
								to={`/app/${store.id}/reservations/new${isClosed ? "" : `?date=${date}`}`}
								variant="primary"
								className="max-md:hidden">
								{t("add")}
							</LinkButton>
						)}
					</>
				)
			}
			toolbar={
				<FilterBar
					aside={
						!isPhone && (
							<LinkButton
								to={`/app/${store.id}/print?date=${date}`}
								size="s"
								icon={<Printer aria-hidden className="size-4 text-ink-3" />}>
								{t("print")}
							</LinkButton>
						)
					}>
					<DateField value={date} today={today} onChange={setDate} size="s" />
					{isClosed && <Badge>{t("closedLabel")}</Badge>}
				</FilterBar>
			}>
			{state ? (
				<Board state={state} today={today} remote={remote} />
			) : error ? (
				<ErrorState title={t("cannotLoad")} error={error} onRetry={() => void ledger.load(date)} />
			) : (
				<HomeSkeleton date={date} today={today} />
			)}
			{isSeating && state && <WalkIn state={state} onClose={() => setIsSeating(false)} />}
		</Page>
	);
}

/** 題の下の 1 文。要対応があるときだけ、件数を赤で続ける */
function Lead({ state, today }: { state: LedgerState; today: string }) {
	const t = useT(homeMessages);
	const locale = useLocale();
	const { can } = useStore();
	const minute = Math.floor(useNow() / 60_000) * 60_000;
	const { groups, people, walkIns } = useMemo(() => summaryOf(state), [state]);
	const count = useMemo(
		() => attentionOf(state, minute, { isToday: state.serviceDate === today }).length,
		[state, minute, today],
	);
	const date = formatDate(state.serviceDate, locale, today);
	const walkIn = { walkGroups: walkIns.groups, walkPeople: walkIns.people };
	const isClosed = useMemo(() => isClosedDay(state), [state]);
	return (
		<>
			{isClosed ? (
				<>
					{t("leadClosed", { date })}
					{groups > 0 ? t("leadClosedBooked", { groups, people }) : t("leadClosedNone")}
				</>
			) : groups > 0 ? (
				t(walkIns.groups > 0 ? "leadBoth" : "lead", { date, groups, people, ...walkIn })
			) : (
				t("leadNone", { date })
			)}
			{walkIns.groups > 0 && (isClosed || groups === 0) && t("leadWalkIns", walkIn)}
			{count > 0 && (
				<>
					{t("leadAttention")}
					<strong className="mx-1 font-bold text-alert">{t("leadAttentionCount", { n: count })}</strong>
					{t("leadAttentionEnd")}
				</>
			)}
			{!can("reservation:write") && <span className="block">{t("leadReadOnly")}</span>}
		</>
	);
}

/** 時計は 1 秒ごとに動く。題や日付まで描き直さない */
const Board = ({
	state,
	today,
	remote,
}: {
	state: LedgerState;
	today: string;
	remote: ReturnType<typeof useStoreHome>;
}) => <HomeBoard state={state} nowMs={useNow()} today={today} remote={remote} />;

function WalkIn({ state, onClose }: { state: LedgerState; onClose: () => void }) {
	const { store } = useStore();
	const navigate = useNavigate();
	return (
		<SeatNowSheet
			state={state}
			nowMs={useNow()}
			onClose={onClose}
			onQueue={(partySize) =>
				void navigate(`/app/${store.id}/waitlist?date=${state.serviceDate}&tab=walk_in&add=${partySize}`)
			}
		/>
	);
}
