import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthProvider";
import type { BookingApi } from "@/features/booking/hooks/useBookingApi";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useBookingsStore } from "@/features/booking/stores/useBookingsStore";

/**
 * 自分の予約。まず端末の控えを出し、つながったら API の一覧で置き換える。
 * 取れなかったときも控えは見せる（店の前で電波が無い人が、予約の番号を出せるように）。
 */
export function useMyBookings(api: BookingApi) {
	const { user } = useAuth();
	const userId = user?.id;
	const { items, waits, isRestored, restore, setItems } = useBookingsStore();
	const [isFresh, setIsFresh] = useState(false);
	useEffect(() => {
		if (userId) void restore(userId);
	}, [restore, userId]);
	const { data, error, reload } = useLoad(userId && isRestored ? userId : null, api.mine);
	useEffect(() => {
		if (!data) return;
		setItems(data.items);
		setIsFresh(true);
	}, [data, setItems]);
	const refresh = useCallback(() => {
		setIsFresh(false);
		reload();
	}, [reload]);
	return { items, waits, isLoading: !isFresh && error === null, error, refresh };
}
