import type { GuestCalendar } from "@shared/contracts/guestBooking";
import { addDays } from "@shared/domain/serviceDate";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BookingApi, PartyChoice } from "@/features/booking/hooks/useBookingApi";
import { isAborted } from "@/features/booking/lib/problem";

export type DayState = GuestCalendar["days"][number]["state"];
/** 1 回に聞く日数。先の日は、そこまで送った人の分だけ聞く */
export const SPAN = 21;
/** API が 1 回に返す日数の上限 */
const LONGEST = 62;

const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** 予約を受け付けている日と、その空き状況。横に並べる日付と月のカレンダーで、同じ取得結果を使う */
export function useDayStates({
	api,
	storeKey,
	party,
	firstDate,
	lastDate,
}: {
	api: BookingApi;
	storeKey: string;
	party: PartyChoice;
	firstDate: string;
	lastDate: string;
}) {
	const total = Math.min(daysBetween(firstDate, lastDate) + 1, 400);
	const dates = useMemo(
		() => Array.from({ length: total }, (_, index) => addDays(firstDate, index)),
		[firstDate, total],
	);
	const partyKey = JSON.stringify(party);
	const [states, setStates] = useState<{ key: string; days: ReadonlyMap<string, DayState> }>({
		key: "",
		days: new Map(),
	});
	const [wanted, setWanted] = useState(SPAN);
	/** 先頭からこの日数までを取得する */
	const want = useCallback((count: number) => setWanted((before) => Math.max(before, Math.min(count, total))), [total]);
	const latest = useRef(party);
	latest.current = party;
	useEffect(() => {
		const known = states.key === partyKey ? states.days : new Map<string, DayState>();
		const missing = dates.slice(0, wanted).filter((date) => !known.has(date));
		const from = missing[0];
		if (!from) return;
		const controller = new AbortController();
		const to = missing[Math.min(missing.length, LONGEST) - 1]!;
		api
			.calendar(storeKey, latest.current, { from, to }, controller.signal)
			.then(({ days }) => {
				setStates((before) => {
					const next = new Map(before.key === partyKey ? before.days : []);
					for (const date of missing.slice(0, LONGEST)) next.set(date, "available");
					for (const day of days) next.set(day.date, day.state);
					return { key: partyKey, days: next };
				});
			})
			.catch((error: unknown) => {
				// «満席» の表示が出ないだけで、日は選べる。時刻の一覧がその日の答えを出す
				if (isAborted(error)) return;
			});
		return () => controller.abort();
	}, [api, dates, partyKey, states, storeKey, wanted]);
	return { dates, states: states.key === partyKey ? states.days : NO_STATES, want };
}
const NO_STATES: ReadonlyMap<string, DayState> = new Map();
