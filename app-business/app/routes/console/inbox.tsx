import { useMemo } from "react";
import { AttentionPanel } from "../../features/home";
import { attentionOf } from "../../features/inbox/attention";
import { InboxView } from "../../features/inbox/InboxView";
import { inboxMessages } from "../../features/inbox/messages";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useLedgerDay, useNow, useToday } from "../../offline";

export default function InboxScreen() {
	const t = useT(inboxMessages);
	const { can } = useStore();
	const today = useToday();
	const { state } = useLedgerDay(today);
	const minute = Math.floor(useNow() / 60_000) * 60_000;
	// 受信した項目は一覧に出る。ここには、本日の台帳から分かるもの（未到着・使用中・未配席）だけを出す
	const found = useMemo(
		() =>
			state
				? attentionOf(state, minute, { isToday: true, canSeat: can("seating:write") }).filter((one) => !one.item)
				: [],
		[state, minute, can],
	);
	return (
		<InboxView
			ledgerCount={found.length}
			ledger={
				state &&
				found.length > 0 && (
					<AttentionPanel state={state} nowMs={minute} today={today} attention={found} title={t("fromLedger")} />
				)
			}
		/>
	);
}
