import { AttentionPanel } from "../../features/home";
import { InboxView } from "../../features/inbox/InboxView";
import { inboxMessages } from "../../features/inbox/messages";
import { useAttention } from "../../features/inbox/useAttention";
import { useT } from "../../lib/i18n";
import { useLedgerDay, useNow, useToday } from "../../offline";

export default function InboxScreen() {
	const t = useT(inboxMessages);
	const today = useToday();
	const { state } = useLedgerDay(today);
	const minute = Math.floor(useNow() / 60_000) * 60_000;
	const { attention, entries } = useAttention(state, minute, true);
	// 受信した項目は一覧に出る。表には、本日の台帳から分かるもの（未到着・使用中・未配席）だけを出す
	const fromLedger = attention.filter((one) => one.items.length === 0);
	return (
		<InboxView
			attention={attention}
			ledger={
				state &&
				fromLedger.length > 0 && (
					<AttentionPanel
						state={state}
						nowMs={minute}
						today={today}
						attention={fromLedger}
						entries={entries}
						title={t("fromLedger")}
					/>
				)
			}
		/>
	);
}
