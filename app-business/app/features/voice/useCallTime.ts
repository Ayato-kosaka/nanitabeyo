import { toServiceTime } from "@shared/domain/serviceDate";
import { useStore } from "../../lib/store";
import { formatDateShort, formatTime, joinDateTime } from "../../lib/time";

/** 店の時間で «12/24（木） 19:05» */
export function useCallTime() {
	const { store } = useStore();
	return (ms: number) => {
		const { serviceDate } = toServiceTime(new Date(ms), store.timeZone, store.dayEndHour);
		return joinDateTime(formatDateShort(serviceDate), formatTime(ms, store.timeZone, store.dayEndHour));
	};
}
