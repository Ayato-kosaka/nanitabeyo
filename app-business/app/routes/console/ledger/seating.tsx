import type { LedgerState } from "@shared/domain/ledger/types";
import {
	SeatingAction,
	SeatingBoard,
	seatingMessages,
	useIsPhone,
	useLedgerDate,
	useSeatingLead,
} from "../../../features/ledger";
import { useT } from "../../../lib/i18n";
import { useLedger, useLedgerDay, useNow } from "../../../offline";
import { DateField, ErrorState, Page, SkeletonRows } from "../../../ui";

/** 席割りを確認して確定する。毎晩 «前と後» を見比べていた手間を、変わった所だけにする */
export default function SeatingScreen() {
	const t = useT(seatingMessages);
	const { date, today, setDate } = useLedgerDate();
	const ledger = useLedger();
	const { state, error } = useLedgerDay(date);
	const isPhone = useIsPhone();
	const action = state && <SeatingAction state={state} />;
	return (
		<Page
			title={t("title")}
			lead={state && <Lead state={state} />}
			actions={!isPhone && action}
			toolbar={
				<div className="flex flex-col gap-2 pb-2">
					<div className="-ml-2.5">
						<DateField value={date} today={today} onChange={setDate} />
					</div>
					{isPhone && action}
				</div>
			}>
			{state ? (
				<Board state={state} />
			) : error ? (
				<ErrorState error={error} onRetry={() => void ledger.load(date)} />
			) : (
				<SkeletonRows count={6} />
			)}
		</Page>
	);
}

const Lead = ({ state }: { state: LedgerState }) => useSeatingLead(state);
/** 時計は 1 秒ごとに動く。題や日付まで描き直さない */
const Board = ({ state }: { state: LedgerState }) => <SeatingBoard state={state} nowMs={useNow()} />;
