import type { StoreHome } from "@shared/contracts/home";
import type { CalendarDay } from "@shared/domain/ledger/calendar";
import { addDays } from "@shared/domain/serviceDate";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { useLedger, useLedgerReads, useToday } from "../../offline";

const DAYS = 7;
const REFRESH_MS = 5 * 60_000;
/** 続けて操作したときに、1 件ごとに読み直さない */
const SETTLE_MS = 1500;
/** 既定では、切れている間は読みに行かずに «読み込み中» のまま止まる。すぐ失敗させて «表示できない» と伝える */
const always = { networkMode: "always", retry: false, refetchInterval: REFRESH_MS } as const;

/** #2242 ホームのうち、その日の台帳に入っていない値（7 日間の予約・掲載の実績・変更の履歴） */
export function useStoreHome(date: string, seq: number | undefined) {
	const { store, isDemo } = useStore();
	const reads = useLedgerReads();
	const ledger = useLedger();
	const today = useToday();
	const client = useQueryClient();
	const to = addDays(today, DAYS - 1);
	const calendar = useQuery({
		...always,
		queryKey: ["ledger", store.id, "calendar", today, to],
		queryFn: ({ signal }) => reads.calendar(today, to, signal),
		staleTime: 30_000,
	});
	const home = useQuery({
		...always,
		queryKey: ["ledger", store.id, "home", date === today ? null : date],
		// 日付を変えても、7 日間の予約と掲載の実績は変わらない。カードを消さない
		placeholderData: keepPreviousData,
		queryFn: async ({ signal }) =>
			isDemo
				? demoHome(today, await reads.calendar(today, to, signal), ledger.nowMs())
				: apiFetch<StoreHome>(storePath(store.id, "/home"), { query: date === today ? {} : { date }, signal }),
	});
	const lastSeq = useRef(seq);
	useEffect(() => {
		if (seq === undefined || lastSeq.current === seq) return;
		const isFirst = lastSeq.current === undefined;
		lastSeq.current = seq;
		if (isFirst) return;
		const timer = setTimeout(() => {
			for (const name of ["home", "calendar"]) {
				void client.invalidateQueries({ queryKey: ["ledger", store.id, name] });
			}
		}, SETTLE_MS);
		return () => clearTimeout(timer);
	}, [seq, client, store.id]);
	return { home, calendar: calendar.data ?? null };
}

/** お試しの店舗には、掲載の実績と過去の記録が無い */
const demoHome = (today: string, days: readonly CalendarDay[], generatedMs: number): StoreHome => ({
	today,
	upcoming: days.map((day) => ({
		date: day.date,
		isClosed: day.periods.length === 0,
		groups: day.groups,
		people: day.covers,
		usualPeople: null,
	})),
	discovery: null,
	changes: [],
	generatedMs,
});

/** 満席の時間帯がある日のうち、いちばん近いもの */
export const firstFull = (days: readonly CalendarDay[]): string | null =>
	days.find(({ tables, periods }) => tables > 0 && periods.some((period) => period.freeTables === 0))?.date ?? null;
