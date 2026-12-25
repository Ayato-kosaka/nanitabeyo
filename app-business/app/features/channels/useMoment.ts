import { useCallback } from "react";
import { useStore } from "../../lib/store";
import { formatTime } from "../../lib/time";
import { useDateText } from "../guests/format";

/** «12/24(木) 18:30»。店の時間で書く */
export function useMoment(): (ms: number) => string {
	const { store } = useStore();
	const { ofMs } = useDateText();
	return useCallback(
		(ms: number) => `${ofMs(ms, true)} ${formatTime(ms, store.timeZone, store.dayEndHour)}`,
		[ofMs, store.timeZone, store.dayEndHour],
	);
}
