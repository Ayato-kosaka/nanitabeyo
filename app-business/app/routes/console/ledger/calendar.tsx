import { CalendarBoard, useLedgerDate } from "../../../features/ledger";
import { useLedgerDay } from "../../../offline";

export default function CalendarScreen() {
	const { date, today } = useLedgerDate();
	const { state } = useLedgerDay(date);
	return state && <CalendarBoard key={date} state={state} date={date} today={today} />;
}
