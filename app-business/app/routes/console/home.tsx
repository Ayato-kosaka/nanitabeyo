import type { LedgerState } from "@shared/domain/ledger/types";
import { Printer } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { HomeBoard, homeMessages, summaryOf, useStoreHome } from "../../features/home";
import { attentionOf } from "../../features/inbox/attention";
import { useLedgerDate } from "../../features/ledger";
import { SeatNowSheet } from "../../features/ledger/walkin/SeatNowSheet";
import { useLocale, useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { formatDate, formatTime } from "../../lib/time";
import { useLedger, useLedgerDay, useNow, useSyncStatus } from "../../offline";
import { Button, DateField, ErrorState, FilterBar, LinkButton, Page, Panel, SkeletonRows } from "../../ui";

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
	return (
		<Page
			title={t("title")}
			crumb={date === today ? t("crumbToday") : t("crumbDate", { date: formatDate(date, locale) })}
			lead={state ? <Lead state={state} today={today} /> : "\u00a0"}
			updated={syncedMs ? formatTime(syncedMs, store.timeZone, 24) : undefined}
			actions={
				canWrite && (
					<>
						{date === today && state && <Button onClick={() => setIsSeating(true)}>{t("addWalkIn")}</Button>}
						<LinkButton to={`/app/${store.id}/reservations/new?date=${date}`} variant="primary">
							{t("add")}
						</LinkButton>
					</>
				)
			}
			toolbar={
				<FilterBar
					aside={
						<LinkButton
							to={`/app/${store.id}/print?date=${date}`}
							size="s"
							icon={<Printer aria-hidden className="size-4 text-ink-3" />}
							className="max-md:hidden">
							{t("print")}
						</LinkButton>
					}>
					<DateField value={date} today={today} onChange={setDate} size="s" />
				</FilterBar>
			}>
			{state ? (
				<Board state={state} today={today} remote={remote} />
			) : error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(date)} />
			) : (
				<Panel>
					<SkeletonRows count={8} />
				</Panel>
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
	const { groups, people } = useMemo(() => summaryOf(state), [state]);
	const count = useMemo(
		() => attentionOf(state, minute, { isToday: state.serviceDate === today, canSeat: can("seating:write") }).length,
		[state, minute, today, can],
	);
	const date = formatDate(state.serviceDate, locale);
	return (
		<>
			{groups > 0 ? t("lead", { date, groups, people }) : t("leadNone", { date })}
			{count > 0 && (
				<>
					{t("leadAttention")}
					<strong className="mx-1 font-bold text-alert">{t("leadAttentionCount", { n: count })}</strong>
					{t("leadAttentionEnd")}
				</>
			)}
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
