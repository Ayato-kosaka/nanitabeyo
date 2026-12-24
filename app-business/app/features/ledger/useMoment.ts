import type { LedgerState } from "@shared/domain/ledger/types";
import { useLocale } from "../../lib/i18n";
import { formatMoment } from "../../lib/time";

/** 締めた・確かめた時刻。先の日を前の晩に締めたときは «12/24（木） 25:50» と日も出す */
export function useMoment(state: LedgerState): (ms: number) => string {
	const locale = useLocale();
	const shop = { timeZone: state.timeZone, dayEndHour: state.settings.dayEndHour };
	return (ms) => formatMoment(ms, state.serviceDate, shop, locale);
}
