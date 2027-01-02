import type { ReservationList } from "@shared/contracts/booking";
import { useEffect, useMemo } from "react";
import { useToday } from "../../offline";
import { useReadPages } from "../guests/request";

const REFETCH_MS = 60_000;

/**
 * 来店前の確認を送信したが、お客様の回答が無い予約の ID（送信できなかったものを含む）。
 * 回答の日時は台帳にあるが、送信したかどうかは台帳に無いため、予約の一覧の API で調べる
 */
export function useUnanswered(date: string): ReadonlySet<string> {
	const isEnabled = date >= useToday();
	const { data, hasNextPage, isFetching, fetchNextPage } = useReadPages<ReservationList>("messages", "/reservations", {
		query: { from: date, to: date, guestConfirmation: "unanswered", limit: 200 },
		isEnabled,
		refetchMs: REFETCH_MS,
	});
	useEffect(() => {
		if (hasNextPage && !isFetching) void fetchNextPage();
	}, [hasNextPage, isFetching, fetchNextPage]);
	return useMemo(() => new Set(data?.pages.flatMap((page) => page.items.map((row) => row.id))), [data]);
}
