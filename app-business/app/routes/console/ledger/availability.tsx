import type { LedgerState } from "@shared/domain/ledger/types";
import { useIsPhone, useLedgerDate } from "../../../features/ledger";
import { AvailabilityBoard } from "../../../features/ledger/availability/AvailabilityBoard";
import { availabilityMessages } from "../../../features/ledger/availability/messages";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { navMessages } from "../../../nav/messages";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { DateField, ErrorState, Page, SkeletonRows } from "../../../ui";

/** ネット予約が «いまどう見えているか» と、その日だけの受付の停止 */
export default function AvailabilityScreen() {
	const t = useT(availabilityMessages);
	const nav = useT(navMessages);
	const { store } = useStore();
	const { date, today, setDate } = useLedgerDate();
	const isPhone = useIsPhone();
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	return (
		<Page
			title={t("title")}
			// スマートフォンでは、一覧を最初の画面に収めるため説明を省く
			lead={isPhone ? undefined : t("lead")}
			backTo={{ to: `/app/${store.id}/ledger?date=${date}`, label: nav("ledger") }}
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

/** 時計は 15 秒ごとに進む。題や日付まで描き直さない */
const Board = ({ state, isToday }: { state: LedgerState; isToday: boolean }) => (
	<AvailabilityBoard state={state} nowMs={useNow()} isToday={isToday} />
);
