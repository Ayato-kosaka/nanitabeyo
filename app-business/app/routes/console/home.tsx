import type { LedgerState } from "@shared/domain/ledger/types";
import { HomeBoard, homeMessages } from "../../features/home";
import { useLedgerDate } from "../../features/ledger";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedger, useLedgerDay, useNow } from "../../offline";
import { DateField, ErrorState, LinkButton, Page, SkeletonRows } from "../../ui";

export default function HomeScreen() {
	const t = useT(homeMessages);
	const { store } = useStore();
	const { date, today, setDate } = useLedgerDate();
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	return (
		<Page
			title={t("title")}
			actions={<LinkButton to={`/app/${store.id}/ledger?date=${date}`}>{t("openLedger")}</LinkButton>}
			toolbar={
				<div className="-ml-2.5 pb-2">
					<DateField value={date} today={today} onChange={setDate} />
				</div>
			}>
			{state ? (
				<Board state={state} isToday={date === today} />
			) : error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(date)} />
			) : (
				<SkeletonRows count={8} />
			)}
		</Page>
	);
}

/** 時計は 1 秒ごとに動く。題や日付まで描き直さない */
const Board = ({ state, isToday }: { state: LedgerState; isToday: boolean }) => (
	<HomeBoard state={state} nowMs={useNow()} isToday={isToday} />
);
